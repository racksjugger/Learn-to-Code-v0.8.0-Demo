// The languages of lessons on this PC: getting one that's missing, and running the learner's
// program in a VS Code terminal.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { languageName, languageNames, runLanguage } from '../shared/languages';
import { ProjectSchema, type Lesson, type Project } from '../shared/lesson';
import type { Dialog } from '../shared/messages';
import { isCodeStep } from '../shared/replay';
import { downloadsFor, findToolchain, tryProgram, type FindOptions } from './code/check';
import { isTakenIn, languagesFolder, withOwnFolder, type Download, type Found, type Job, type Toolchain } from './code/common';
import { languageDialog, runDialog, withoutDialog } from './code/popups';
import { toolchainOf } from './code/toolchains';
import { refreshPath } from './install';
import { NO_TERMINAL, opens, openTerminal, RESTRICTED, type Installer } from './installer';
import type { Tools } from './pipeline/evidence';
import type { ProjectFile } from './pipeline/steps';
import { CancelledError, UserError } from './proc';
import type { Cache } from './store';

const ALLOWED_KEY = 'learnToCode.allowedPrograms'; // programs (codeKey) that may run: from lessons whose building began here, and those the learner said yes to

type Host = {
  state: vscode.Memento;
  cache: Cache;
  installer: Installer;
  tools: () => Tools;
  ask: (dialog: Dialog, signal?: AbortSignal) => Promise<string>; // closes the popup and answers with its `dismiss` when the signal aborts
  log: (line: string) => void;
};

/** Gets the languages of lessons, and runs the learner's programs. */
export class Programs {
  private terminal: vscode.Terminal | undefined; // the last run's, closed when the next one starts
  private busy = false; // Run was clicked, and its program hasn't started yet
  private cleaning = Promise.resolve(); // deleting what a stopped download left

  /** Creates the languages' part of the controller. */
  constructor(private readonly host: Host) {
    void removeLeftovers();
  }

  /**
   * Gets a language that isn't on this PC: asks how, then downloads it or connects the program that the learner picks,
   * and asks again with the reason when that didn't work. Returns false for "Build without it", which only its warning's
   * red button does. Throws CancelledError when the learner cancels.
   */
  async get(chain: Toolchain, name: string, use: 'lesson' | 'run', say: (message: string) => void = () => {}, signal?: AbortSignal): Promise<boolean> {
    let problem: string | undefined;
    for (;;) {
      if (signal?.aborted) throw new CancelledError();
      const downloads = await downloadsFor(chain, this.finding(signal));
      say(`Waiting for your answer about ${name}…`);
      let choice = await this.host.ask(languageDialog(chain, downloads, name, use, problem), signal);
      if (choice === 'without') choice = await this.host.ask(withoutDialog(downloads, name), signal);
      if (signal?.aborted || choice === 'cancel') throw new CancelledError();
      if (choice === 'anyway') return false;
      if (choice === 'back') continue;
      problem = choice === 'download' ? await this.download(chain, downloads, name, say, signal) : choice === 'connect' ? await this.connect(chain, name) : undefined;
      if (problem) this.host.log(`${name}: ${problem}`);
      else if (await this.find(chain, signal)) return true;
    }
  }

  /** Downloads a language in a terminal. Returns what went wrong, or undefined once it works. */
  private async download(chain: Toolchain, downloads: Download[], name: string, say: (message: string) => void, signal?: AbortSignal): Promise<string | undefined> {
    const { installer } = this.host;
    say(`Downloading ${name}. The terminal shows how far it is.`);
    await this.cleaning;
    if (installer.running) {
      installer.show();
      return 'Something else is still being installed. Try again when its terminal is done.';
    }
    const { failed, closed } = await installer.run(downloads.map((d) => d.step), `Learn to Code: get ${languageNames(chain.languages)}`, () => {}, signal);
    if (failed || closed) this.cleaning = removeHalfDone();
    if (failed) return `The download didn’t work: ${failed.why}`;
    if (closed === 'early') return 'The terminal was closed before the download was done.';
    if (closed) return 'The download couldn’t start: PowerShell didn’t run its script. An administrator or an antivirus may have turned scripts off on this PC.';
    await refreshPath();
    return (await this.find(chain, signal)) ? undefined : `${name} was downloaded, but it doesn’t work. An antivirus may have blocked it. Output › Learn to Code! says more.`;
  }

  /** "I already have it…": has the learner pick the language's program, tries it and remembers it. Returns why it can't be used, if so. */
  private async connect(chain: Toolchain, name: string): Promise<string | undefined> {
    const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Programs: [...new Set(chain.programs.map((p) => path.extname(p).slice(1)))] }, title: `Choose the program of ${name}: ${chain.programs.join(' or ')}`, openLabel: `Use for ${name}` });
    if (!picked?.[0]) return undefined;
    const found = await tryProgram(chain, picked[0].fsPath, this.finding());
    if (typeof found === 'string') return found;
    const settings = vscode.workspace.getConfiguration('learnToCode');
    try {
      await settings.update('languagePaths', { ...settings.get<Record<string, string>>('languagePaths'), [chain.id]: found.program }, vscode.ConfigurationTarget.Global);
    } catch (e) {
      return `VS Code couldn’t save where it is in your settings: ${(e as Error).message}`; // settings.json has a mistake in it
    }
    return undefined;
  }

  /**
   * Runs a project's program as the learner has typed it before step `index`, in a terminal, so that it can ask questions.
   * Asks first when its lesson comes from elsewhere, unless the language keeps programs inside the lesson's folder.
   */
  async run(folder: string, lesson: Lesson, project: Project, index: number, unfinished: boolean): Promise<void> {
    const language = runLanguage(project);
    const chain = language && toolchainOf(language);
    if (!chain || this.busy) return;
    this.busy = true;
    try {
      if (!chain.sealed && !(await this.mayRun(lesson, project))) return;
      const found = (await this.find(chain)) ?? ((await this.get(chain, languageName(language), 'run')) ? await this.find(chain) : undefined);
      if (!found) return;
      const files = await typedFiles(folder, project);
      await this.start(chain, { ...found, files, last: lastProgram(project, index), folder }, project.title, unfinished);
    } catch (e) {
      if (e instanceof UserError) void vscode.window.showInformationMessage(e.message);
      else if (!(e instanceof CancelledError)) throw e;
    } finally {
      this.busy = false;
    }
  }

  /** Starts a program's commands in a terminal, through resources/run.ps1. */
  private async start(chain: Toolchain, program: Omit<Job, 'temp' | 'resources'>, title: string, unfinished: boolean): Promise<void> {
    const { resources } = this.host.tools();
    const temp = await mkdtemp(path.join(tmpdir(), 'learn-to-code-run-'));
    const clean = () => void rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => undefined); // the program may still be closing
    const job = path.join(temp, 'job.json');
    let terminal: vscode.Terminal;
    try {
      const commands = chain.run({ ...program, temp, resources });
      if (!commands.length) throw new UserError(unfinished ? 'There’s no program to run yet. Try again after the next steps.' : 'This code has no program that can start by itself.');
      await writeFile(job, JSON.stringify({ folder: program.folder, unfinished, commands: commands.map((c) => ({ ...c, env: { PATH: withOwnFolder(program.program), ...c.env } })) }));
      this.host.log(`Run: ${commands.map((c) => c.show).join(' && ')} (${program.program}) in ${program.folder}`);
      this.terminal?.dispose();
      terminal = openTerminal(`Run: ${title}`, `-NoProfile -ExecutionPolicy Bypass -File "${path.join(resources, 'run.ps1')}" -Job "${job}"`, 'play');
    } catch (e) {
      clean();
      throw e;
    }
    this.terminal = terminal;
    const closed = vscode.window.onDidCloseTerminal((t) => {
      if (t !== terminal) return;
      closed.dispose();
      if (this.terminal === terminal) this.terminal = undefined;
      const blocked = existsSync(job) && t.exitStatus?.reason === vscode.TerminalExitReason.Process; // run.ps1 deletes the job first
      if (blocked) void vscode.window.showErrorMessage(`Your program couldn’t start: ${vscode.workspace.isTrusted ? 'PowerShell didn’t run Learn to Code’s script. An administrator or an antivirus may have turned scripts off on this PC.' : RESTRICTED}`);
      clean();
    });
    terminal.show();
    if (await opens(terminal)) return;
    closed.dispose();
    terminal.dispose();
    this.terminal = undefined;
    clean();
    throw new UserError(`Your program couldn’t start: ${NO_TERMINAL}`);
  }

  /** Remembers a lesson that's being built here: it gets into the cache only when all its mini lessons are done, and that can be never. */
  addBuilt(lesson: Lesson): void {
    void this.allow(lesson.projects.map(codeKey)).catch((e) => this.host.log(`Couldn’t remember a lesson’s code: ${(e as Error).message}`));
  }

  /** Remembers that programs may run. */
  private async allow(keys: string[]): Promise<void> {
    await this.host.state.update(ALLOWED_KEY, [...new Set([...(this.host.state.get<string[]>(ALLOWED_KEY) ?? []), ...keys])].slice(-500));
  }

  /** True if a program may start: its lesson was (partly) built on this PC, or the learner says yes, which is remembered for this exact code. */
  private async mayRun(lesson: Lesson, project: Project): Promise<boolean> {
    const key = codeKey(project);
    const cached = await this.host.cache.loadLesson(lesson.id);
    if (cached?.projects.some((p) => codeKey(p) === key) || this.host.state.get<string[]>(ALLOWED_KEY)?.includes(key)) return true;
    if ((await this.host.ask(runDialog())) !== 'run') return false;
    await this.allow([key]);
    return true;
  }

  /** Finds a language's program on this PC. */
  private find(chain: Toolchain, signal?: AbortSignal): Promise<Found | undefined> {
    return findToolchain(chain, this.finding(signal));
  }

  /** Where to look for languages, and where to log it. */
  private finding(signal?: AbortSignal): FindOptions {
    return { ...this.host.tools(), signal, log: this.host.log };
  }
}

/** Deletes what a language's stopped or failed download had unpacked so far, which can be hundreds of MB. */
async function removeHalfDone(): Promise<void> {
  const folders = await readdir(languagesFolder()).catch(() => []);
  for (const name of folders.filter((n) => n.endsWith('.new'))) await rm(languagesFolder(name), { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => undefined); // tar may still be closing
}

/**
 * Deletes what's left when VS Code was closed in the middle of an install, a build or a run, which can be hundreds of MB:
 * temporary folders, and languages that aren't unpacked completely. Only after a day, because another window may use them.
 */
async function removeLeftovers(): Promise<void> {
  const ours = /^learn-to-code-(?:(?:install|audio|video|frames|check|out|run)-)?\w{6}$/; // mkdtemp adds six characters
  for (const [parent, names] of [[tmpdir(), ours], [languagesFolder(), /\.new$/]] as const) {
    for (const folder of (await readdir(parent).catch(() => [])).filter((n) => names.test(n)).map((n) => path.join(parent, n))) {
      const made = (await stat(folder).catch(() => undefined))?.mtimeMs ?? Date.now();
      if (Date.now() - made > 24 * 3600_000) await rm(folder, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/** Reads the files of a project that the learner has typed so far. */
async function typedFiles(folder: string, project: Project): Promise<ProjectFile[]> {
  const read = project.files.map(async (f) => ({ ...f, text: await readFile(path.join(folder, ...f.path.split('/')), 'utf8').catch(() => undefined) }));
  return (await Promise.all(read)).flatMap(({ text, ...f }) => (text === undefined ? [] : [{ ...f, lines: text.replace(/^\uFEFF/, '').split(/\r?\n/) }]));
}

/** Returns the file of the last code before step `index`, unless another file of the finished project takes it in. */
function lastProgram(project: Project, index: number): string | undefined {
  const last = project.steps.slice(0, index).filter(isCodeStep).pop()?.file;
  const finished = project.files.map((f) => ({ ...f, lines: (project.finalProject[f.path] ?? '').split('\n') }));
  return finished.find((f) => f.path === last && !isTakenIn(f, finished))?.path;
}

/** Returns a fingerprint of a project's code: the same for every copy of its lesson, and different when any step's code is. */
function codeKey(project: Project): string {
  const { files, steps, finalProject } = ProjectSchema.parse(project); // puts the fields in the same order every time
  return createHash('sha256').update(JSON.stringify([files, steps, finalProject])).digest('hex');
}
