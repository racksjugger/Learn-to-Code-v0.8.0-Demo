// The video beside VS Code: a ▶ link opens the YouTube video in the user's own browser, signed in,
// on the right half of the screen. resources/video-window.ps1 opens and moves the windows; this starts it and talks to it.
// A YouTube player can't play inside a VS Code panel, so the video gets its own window.
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { watchUrl } from '../shared/videoId';

type Answer = { did?: string; width?: number; error?: string; closed?: boolean; restored?: boolean };

const GIVE_UP_MS = 30_000; // the browser may have to start first

/** Starts the script for the VS Code window this runs in (this process's parent owns it); undefined on other systems than Windows. */
export function startScript(script: string): ChildProcess | undefined {
  if (process.platform !== 'win32') return undefined;
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-VSCode', String(process.ppid)], { windowsHide: true });
}

/** The one video window, with the script that runs while it's open. */
export class VideoWindow {
  private script: ChildProcess | undefined;
  private answer: ((answer: Answer) => void) | undefined; // takes the script's answer to the last link

  /** Sets up the window; nothing starts until `show`. */
  constructor(
    private readonly start: () => ChildProcess | undefined,
    private readonly onClosed: (restored: boolean) => void, // the video was closed, and whether VS Code got its old place back
    private readonly log: (line: string) => void,
  ) {}

  /**
   * Shows a video at a time, beside VS Code. Returns VS Code's width if it was moved for that, 0 if it wasn't, or
   * undefined if the video couldn't be shown this way.
   */
  async show(videoId: string, seconds: number): Promise<number | undefined> {
    if (this.answer) return 0; // another link is still opening
    const script = (this.script ??= this.begin());
    if (!script) return undefined;
    const url = watchUrl(videoId, seconds);
    const giveUp = setTimeout(() => script.kill(), GIVE_UP_MS);
    const { did, width, error } = await new Promise<Answer>((resolve) => {
      this.answer = resolve;
      script.stdin!.write(`${JSON.stringify({ videoId, url, seconds })}\n`);
    });
    clearTimeout(giveUp);
    this.answer = undefined;
    this.log(`Video window: ${error ? `couldn’t open ${url} (${error})` : `${did} ${url}`}.`);
    return error ? undefined : (width ?? 0);
  }

  /** Starts the script and listens to it; undefined if it can't be started. */
  private begin(): ChildProcess | undefined {
    let script: ChildProcess | undefined;
    try {
      script = this.start();
    } catch (e) {
      this.log(`Video window: couldn’t start PowerShell (${(e as Error).message}).`); // a rule on this computer can forbid it
    }
    if (!script) return undefined;
    /** Forgets the script, so the next link starts it again. */
    const end = (why: string) => {
      if (this.script !== script) return;
      this.script = undefined;
      this.answer?.({ error: why });
    };
    createInterface({ input: script.stdout! }).on('line', (line) => {
      if (!line.startsWith('{')) return;
      let said: Answer;
      try {
        said = JSON.parse(line);
      } catch {
        return; // the script was ended in the middle of an answer
      }
      if (!said.closed) return this.answer?.(said);
      end('it was just closed');
      this.onClosed(!!said.restored);
    });
    script.stderr!.on('data', (text) => this.log(`Video window: ${String(text).trim()}`));
    script.stdin!.on('error', () => undefined); // it has ended, which 'close' reports
    script.on('error', (e) => end(e.message));
    script.on('close', () => end('the script stopped'));
    return script;
  }
}
