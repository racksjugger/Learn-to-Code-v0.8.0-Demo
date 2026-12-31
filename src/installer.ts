// Runs resources/install.ps1 in a VS Code terminal, for Install all and for a lesson's language
//: one run at a time, followed through its progress file, because VS Code doesn't say what happens in a
// terminal.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import type { InstallStep } from '../shared/messages';
import { powershellPath, readProgress, scriptArgs } from './install';

/**
 * How a run ended: the steps it did, and the step that failed, or that its terminal closed first ('blocked': the script
 * never started).
 */
export type InstallResult = { done: number; failed?: { step: string; why: string }; closed?: 'early' | 'blocked' };

const OPENING_MS = 60_000; // how long VS Code gets to open a terminal: it can still be starting
export const NO_TERMINAL = 'VS Code didn’t open a terminal. Restart VS Code, then try again.';
export const RESTRICTED = 'VS Code doesn’t start programs in this window, because you haven’t trusted its folder (Restricted Mode). Use Learn to Code! in a new window (File › New Window), or trust the folder.';

/**
 * Opens a terminal that runs one of the extension's scripts with Windows PowerShell. `cwd` keeps it on this PC when the
 * window is connected to a server (only a Uri does that), and out of the open folder, where programs could find settings.
 * isTransient: it closes when the window is reloaded, because nothing follows its script after that.
 */
export function openTerminal(name: string, shellArgs: string, icon?: string): vscode.Terminal {
  return vscode.window.createTerminal({ name, iconPath: icon ? new vscode.ThemeIcon(icon) : undefined, isTransient: true, cwd: vscode.Uri.file(homedir()), shellPath: powershellPath(), shellArgs });
}

/** Waits until VS Code has opened a terminal or closed it again. Returns false when it does neither: it doesn't say so itself. */
export async function opens(terminal: vscode.Terminal, signal?: AbortSignal): Promise<boolean> {
  const listening: vscode.Disposable[] = [];
  let late: ReturnType<typeof setTimeout> | undefined;
  const opened = await new Promise<boolean>((resolve) => {
    const hear = (t: vscode.Terminal) => t === terminal && resolve(true);
    listening.push(vscode.window.onDidOpenTerminal(hear), vscode.window.onDidCloseTerminal(hear));
    late = setTimeout(() => resolve(false), OPENING_MS);
    signal?.addEventListener('abort', () => resolve(true), { once: true });
    if (signal?.aborted) resolve(true);
  });
  clearTimeout(late);
  for (const l of listening) l.dispose();
  return opened;
}

/** Installs programs in a terminal, one run at a time. */
export class Installer {
  private terminal: vscode.Terminal | undefined; // the last run's: a failed one stays open, waiting for Enter
  running = false;

  /** Creates the installer for the extension's install script. */
  constructor(
    private readonly script: string,
    private readonly log: (line: string) => void,
  ) {}

  /** Shows the terminal of the run that's going on. */
  show(): void {
    this.terminal?.show();
  }

  /**
   * Installs some steps and waits for the end. `onProgress` hears how many are done. Aborting `signal` closes the terminal.
   * It never throws: Home would go on showing that it's installing.
   */
  async run(steps: InstallStep[], name: string, onProgress: (done: number) => void, signal?: AbortSignal): Promise<InstallResult> {
    this.running = true;
    let folder: string | undefined;
    try {
      folder = await mkdtemp(path.join(tmpdir(), 'learn-to-code-install-'));
      const progress = path.join(folder, 'progress.txt');
      await writeFile(progress, '');
      return await this.follow(steps, name, progress, onProgress, signal);
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      this.log(`${name}: ${message}`);
      return { done: 0, failed: { step: '', why: code ? `Windows couldn’t make a temporary file for it (${code}). Is the disk full?` : `VS Code couldn’t open a terminal (${message}).` } };
    } finally {
      this.running = false;
      if (folder) void rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => undefined); // a stopped download may still be closing
    }
  }

  /** Runs the script in a terminal, and follows its progress file to the end. */
  private async follow(steps: InstallStep[], name: string, progress: string, onProgress: (done: number) => void, signal?: AbortSignal): Promise<InstallResult> {
    this.terminal?.dispose();
    const terminal = openTerminal(name, scriptArgs(this.script, steps, progress, process.env.LEARN_TO_CODE_INSTALL_DRY_RUN));
    this.terminal = terminal;
    this.log(`${name}: ${steps.join(', ')}`);
    terminal.show();
    const opened = await opens(terminal, signal);
    while (opened && !signal?.aborted) {
      const ended = terminal.exitStatus; // read before the file, which may still get its last lines
      const p = readProgress(await readFile(progress, 'utf8').catch(() => ''));
      if (p.ended || p.failed) return { done: p.done.length, failed: p.failed };
      if (ended) {
        if (p.done.length || p.running || ended.reason === vscode.TerminalExitReason.User) return { done: p.done.length, closed: 'early' };
        return vscode.workspace.isTrusted ? { done: 0, closed: 'blocked' } : { done: 0, failed: { step: '', why: RESTRICTED } };
      }
      onProgress(p.done.length);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    terminal.dispose();
    this.terminal = undefined;
    return opened ? { done: 0, closed: 'early' } : { done: 0, failed: { step: '', why: NO_TERMINAL } };
  }
}
