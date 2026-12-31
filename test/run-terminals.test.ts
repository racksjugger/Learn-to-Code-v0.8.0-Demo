// The terminals that install programs (src/installer.ts) and run the learner's (src/programs.ts), with a pretend VS Code:
// each one has to end with a clear message, whatever happens to its terminal, and be ready for the next try.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readLesson, type Lesson } from '../shared/lesson';
import type { Dialog } from '../shared/messages';
import { findToolchain, tryProgram } from '../src/code/check';
import { languagesFolder } from '../src/code/common';
import { toolchainOf } from '../src/code/toolchains';
import { Installer } from '../src/installer';
import { Programs } from '../src/programs';

type Options = { name: string; shellArgs: string; isTransient?: boolean; cwd?: unknown };
type Terminal = { options: Options; exitStatus?: { reason: number }; shown: boolean; show(): void; dispose(): void; close(reason: number): void };

const vs = vi.hoisted(() => {
  const Reason = { Unknown: 0, Shutdown: 1, Process: 2, User: 3, Extension: 4 };
  const listeners = { open: new Set<(t: unknown) => void>(), close: new Set<(t: unknown) => void>() };
  const on = (list: Set<(t: unknown) => void>) => (f: (t: unknown) => void) => (list.add(f), { dispose: () => void list.delete(f) });
  const it = {
    Reason,
    listeners,
    terminals: [] as unknown[],
    toasts: [] as string[],
    settings: {} as Record<string, unknown>,
    trusted: true,
    never: false, // VS Code doesn't open the terminal, and doesn't say so either
    picked: undefined as string | undefined,
    broken: undefined as string | undefined, // what VS Code says when it can't write settings.json
  };
  /** A terminal the way VS Code makes one: it opens and closes a moment after it's asked to. */
  const createTerminal = (options: unknown) => {
    const terminal = {
      options,
      shown: false,
      exitStatus: undefined as { reason: number } | undefined,
      show: () => void (terminal.shown = true),
      dispose: () => void setTimeout(() => it.never || terminal.close(Reason.Extension)),
      close(reason: number) {
        if (terminal.exitStatus) return;
        terminal.exitStatus = { reason };
        for (const f of [...listeners.close]) f(terminal);
      },
    };
    it.terminals.push(terminal);
    if (!it.never) setTimeout(() => listeners.open.forEach((f) => f(terminal)));
    return terminal;
  };
  const toast = async (text: string) => void it.toasts.push(text);
  const module = {
    TerminalExitReason: Reason,
    ConfigurationTarget: { Global: 1 },
    Uri: { file: (fsPath: string) => ({ scheme: 'file', fsPath }) },
    ThemeIcon: class {},
    window: { createTerminal: vi.fn(createTerminal), onDidOpenTerminal: on(listeners.open), onDidCloseTerminal: on(listeners.close), showErrorMessage: toast, showInformationMessage: toast, showOpenDialog: async () => it.picked && [{ fsPath: it.picked }] },
    workspace: {
      get isTrusted() {
        return it.trusted;
      },
      getConfiguration: () => ({
        get: (name: string) => it.settings[name],
        update: async (name: string, value: unknown) => {
          if (it.broken) throw new Error(it.broken);
          it.settings[name] = value;
        },
      }),
    },
  };
  return { it, module };
});
vi.mock('vscode', () => vs.module);
vi.mock('../src/code/check', async (original) => ({ ...(await original<object>()), findToolchain: vi.fn(), tryProgram: vi.fn() })); // whatever this PC has

const { Reason } = vs.it;
let temp: string;

beforeEach(() => {
  temp = mkdtempSync(path.join(os.tmpdir(), 'terminals-test-'));
  Object.assign(vs.it, { terminals: [], toasts: [], settings: {}, trusted: true, never: false, picked: undefined, broken: undefined });
  for (const name of ['TEMP', 'TMP']) vi.stubEnv(name, temp);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** Waits for the newest terminal, once there are this many. */
const terminal = (count = 1) => vi.waitFor(() => (expect(vs.it.terminals).toHaveLength(count), vs.it.terminals[count - 1] as Terminal));
/** The file that a script's terminal was started with. */
const fileOf = (t: Terminal, option: '-Progress' | '-Job') => new RegExp(`${option} "([^"]+)"`).exec(t.options.shellArgs)![1];
/** Waits until nothing of the extension is left in the temporary folder. */
const tidy = () => vi.waitFor(() => expect(readdirSync(temp).filter((n) => n.startsWith('learn-to-code-'))).toEqual([]), { timeout: 10_000, interval: 100 });

describe('installing in a terminal', () => {
  const installer = () => new Installer('install.ps1', () => {});

  it('follows the script to its end, and tidies up', async () => {
    const seen: number[] = [];
    const it = installer();
    const result = it.run(['uv', 'deno'], 'Install', (done) => seen.push(done));
    const t = await terminal();
    expect(t).toMatchObject({ shown: true, options: { name: 'Install' } });
    writeFileSync(fileOf(t, '-Progress'), 'start uv\ndone uv\nstart deno\n');
    await vi.waitFor(() => expect(seen).toContain(1));
    expect(it.running).toBe(true);
    writeFileSync(fileOf(t, '-Progress'), 'start uv\ndone uv\nstart deno\ndone deno\nend\n');
    expect(await result).toEqual({ done: 2, failed: undefined });
    expect(it.running).toBe(false);
    await tidy();
  });

  it('runs on this PC, outside the open folder, and stops when the window is reloaded', async () => {
    const stop = new AbortController();
    const result = installer().run(['go'], 'Install', () => {}, stop.signal);
    // A window that's connected to a server opens a terminal there, unless `cwd` is the Uri of a folder on this PC.
    expect((await terminal()).options).toMatchObject({ isTransient: true, cwd: { scheme: 'file', fsPath: os.homedir() } });
    stop.abort();
    expect(await result).toMatchObject({ closed: 'early' });
  });

  it('can try again after it couldn’t even start', async () => {
    const it = installer();
    for (const name of ['TEMP', 'TMP']) vi.stubEnv(name, path.join(temp, 'gone'));
    expect(await it.run(['go'], 'Install', () => {})).toMatchObject({ done: 0, failed: { step: '', why: expect.stringMatching(/temporary file/) } });
    expect(it.running).toBe(false);
    for (const name of ['TEMP', 'TMP']) vi.stubEnv(name, temp);
    vs.module.window.createTerminal.mockImplementationOnce(() => {
      throw new Error('No more terminals');
    });
    expect(await it.run(['go'], 'Install', () => {})).toMatchObject({ done: 0, failed: { step: '', why: expect.stringMatching(/No more terminals/) } });
    expect(it.running).toBe(false);
    await tidy();
  });

  it('gives up on a terminal that never comes, and stops waiting for it when the build is cancelled', async () => {
    vs.it.never = true;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const result = installer().run(['go'], 'Install', () => {});
    await vi.waitFor(() => expect(vs.it.terminals).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await result).toEqual({ done: 0, failed: { step: '', why: expect.stringMatching(/didn’t open a terminal/) } });
    const stop = new AbortController();
    const cancelled = installer().run(['go'], 'Install', () => {}, stop.signal);
    await vi.waitFor(() => expect(vs.it.terminals).toHaveLength(2));
    stop.abort();
    expect(await cancelled).toEqual({ done: 0, closed: 'early' });
  });

  it('says why its terminal closed: the learner, a script that was blocked, or a folder that isn’t trusted', async () => {
    /** Installs something in a terminal that closes at once. */
    const closed = async (reason: number) => {
      const result = installer().run(['go'], 'Install', () => {});
      (await terminal(vs.it.terminals.length + 1)).close(reason);
      return result;
    };
    expect(await closed(Reason.User)).toEqual({ done: 0, closed: 'early' });
    expect(await closed(Reason.Process)).toEqual({ done: 0, closed: 'blocked' });
    vs.it.trusted = false;
    expect(await closed(Reason.Process)).toEqual({ done: 0, failed: { step: '', why: expect.stringMatching(/Restricted Mode/) } });
  });

  it('removes a stopped download, also when a program of it is still closing', async () => {
    const stop = new AbortController();
    const result = installer().run(['go'], 'Install', () => {}, stop.signal);
    const folder = path.dirname(fileOf(await terminal(), '-Progress'));
    writeFileSync(path.join(folder, 'go.zip'), 'half of it');
    const holding = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 1500)'], { cwd: folder, stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise((resolve) => holding.stdout.once('data', resolve));
    stop.abort();
    await result;
    await tidy();
  }, 20_000);
});

describe('running programs', () => {
  const sample = readLesson(JSON.parse(readFileSync('fixtures/lessons/sample-todo.json', 'utf8')));
  let folder: string;
  let state: Map<string, unknown>;
  let answers: string[]; // to the popups, in their order
  let asked: Dialog[];

  beforeEach(() => {
    folder = mkdtempSync(path.join(os.tmpdir(), 'lesson-test-'));
    [state, answers, asked] = [new Map(), [], []];
    vi.stubEnv('LOCALAPPDATA', path.join(temp, 'local'));
    vi.mocked(findToolchain).mockReset().mockResolvedValue({ program: 'C:\\p\\program.exe', version: [99, 0] });
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  /** A lesson that types these files, one after the other. */
  function lessonOf(language: string, files: Record<string, string>): Lesson {
    const steps = Object.entries(files).map(([file, code], i) => ({ id: i + 1, type: 'new_file' as const, file, code, explanation: 'Type it.' }));
    return { ...sample, projects: [{ ...sample.projects[0], title: 'My program', languages: [language], files: Object.keys(files).map((name) => ({ path: name, language })), steps, finalProject: files, firstVisibleStep: undefined }] };
  }

  /** The languages' part of the controller, whose popups get the test's answers. */
  function programs(installer: Partial<Installer> = {}): Programs {
    return new Programs({
      state: { get: (key: string) => state.get(key), update: async (key: string, value: unknown) => void state.set(key, value) },
      cache: { loadLesson: async () => undefined },
      installer,
      tools: () => ({ languagePaths: () => ({}), resources: 'C:\\ext\\resources' }),
      ask: async (dialog: Dialog) => (asked.push(dialog), answers.shift() ?? dialog.dismiss),
      log: () => {},
    } as never);
  }

  /** Clicks Run with the files of the first steps in the lesson's folder. */
  async function run(lesson: Lesson, at: { index?: number; typed?: number; unfinished?: boolean } = {}, app = programs()): Promise<void> {
    const [project] = lesson.projects;
    const { index = project.steps.length, typed = index, unfinished = false } = at;
    for (const { file, code } of project.steps.slice(0, typed)) writeFileSync(path.join(folder, file!), `${code}\n`);
    await app.run(folder, lesson, project, index, unfinished);
  }

  /** The commands that the newest terminal was started for. */
  const commands = () => JSON.parse(readFileSync(fileOf(vs.it.terminals.at(-1) as Terminal, '-Job'), 'utf8')).commands.map((c: { show: string }) => c.show);

  it('starts the program in a terminal on this PC, and tidies up once that closes', async () => {
    await run(lessonOf('sql', { 'main.sql': 'SELECT 1;' }));
    const t = vs.it.terminals[0] as Terminal;
    expect(t).toMatchObject({ shown: true, options: { name: 'Run: My program', isTransient: true, cwd: { scheme: 'file' } } });
    expect(commands()).toEqual(['sqlite main.sql']);
    rmSync(fileOf(t, '-Job')); // the script does that first
    t.close(Reason.Process);
    await tidy();
    expect(vs.it.toasts).toEqual([]);
  });

  it('says why a program couldn’t start: a script that was blocked, a folder that isn’t trusted, or no terminal at all', async () => {
    const lesson = lessonOf('sql', { 'main.sql': 'SELECT 1;' });
    await run(lesson);
    (vs.it.terminals[0] as Terminal).close(Reason.Process);
    vs.it.trusted = false;
    await run(lesson);
    (vs.it.terminals[1] as Terminal).close(Reason.Process);
    vs.it.never = true;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const waiting = run(lesson);
    await vi.waitFor(() => expect(vs.it.terminals).toHaveLength(3));
    await vi.advanceTimersByTimeAsync(61_000);
    await waiting;
    vi.useRealTimers();
    expect(vs.it.toasts).toEqual([expect.stringMatching(/turned scripts off/), expect.stringMatching(/Restricted Mode/), expect.stringMatching(/didn’t open a terminal/)]);
    await tidy();
  });

  it('asks once before it runs a lesson from elsewhere, unless its program can’t leave the lesson’s folder', async () => {
    const python = lessonOf('python', { 'main.py': 'print("hi")' });
    await run(python);
    expect(asked.splice(0).map((d) => d.id)).toEqual(['run']);
    expect(vs.it.terminals).toEqual([]); // the popup was closed
    answers = ['run'];
    await run(python);
    await run(python);
    expect(asked.splice(0)).toHaveLength(1); // the answer counts for this code from now on
    expect(vs.it.terminals).toHaveLength(2);

    await run(lessonOf('sql', { 'main.sql': 'SELECT 1;' }));
    expect(asked).toEqual([]);
    // Deno opens the files that an import or a source map names anywhere, also on other people's servers.
    await run(lessonOf('typescript', { 'main.ts': 'throw new Error("a");\n//# sourceMappingURL=file://server/x.map' }));
    expect(asked.map((d) => d.id)).toEqual(['run']);
    expect(vs.it.terminals).toHaveLength(3);
  });

  it('knows a lesson that was built here after a restart, also when its building stopped halfway', async () => {
    const lesson = lessonOf('python', { 'main.py': 'print("hi")' });
    programs().addBuilt(lesson); // it never got into the cache
    await run(lesson);
    expect(asked).toEqual([]);
    await run(lessonOf('python', { 'main.py': 'print("other")' }));
    expect(asked.map((d) => d.id)).toEqual(['run']);
  });

  it('runs the file of the step the learner is at, in a finished lesson too', async () => {
    answers = ['run'];
    const app = programs();
    const lesson = lessonOf('python', { 'loops.py': 'for i in range(3): print(i)', 'lists.py': 'print([1, 2])', 'helper.py': 'def hi(): print("hi")', 'greet.py': 'import helper\nhelper.hi()' });
    await run(lesson, { index: 1, unfinished: true }, app);
    expect(commands()).toEqual(['python loops.py']);
    await run(lesson, { index: 2, unfinished: true }, app);
    expect(commands()).toEqual(['python lists.py']);
    await run(lesson, {}, app);
    expect(commands()).toEqual(['python greet.py']);
    // Going back to an earlier step of a finished lesson keeps the whole code in the folder.
    await run(lesson, { index: 1, typed: 4 }, app);
    expect(commands()).toEqual(['python loops.py']);
    await run(lesson, { index: 3, typed: 4 }, app); // helper.py isn't a program of its own
    expect(commands()).toEqual(['python loops.py']);
  });

  it('deletes what was left by a run or a download that was cut off, but only after a day', async () => {
    const old = [path.join(temp, 'learn-to-code-aB3dE6'), path.join(temp, 'learn-to-code-install-aB3dE6'), path.join(temp, 'learn-to-code-run-aB3dE6'), languagesFolder('go.new')];
    const kept = [path.join(temp, 'learn-to-code-notes'), languagesFolder('go'), path.join(temp, 'learn-to-code-run-fresh1')];
    for (const f of [...old, ...kept]) {
      mkdirSync(f, { recursive: true });
      writeFileSync(path.join(f, 'a.txt'), '');
      if (!f.endsWith('fresh1')) utimesSync(f, new Date(2020, 1), new Date(2020, 1));
    }
    programs();
    await vi.waitFor(() => expect(old.filter((f) => existsSync(f))).toEqual([]));
    expect(kept.filter((f) => !existsSync(f))).toEqual([]);
  });

  it('asks again with the reason when a language can’t be gotten', async () => {
    const go = toolchainOf('go')!;
    vi.mocked(findToolchain).mockResolvedValue(undefined);
    vi.mocked(tryProgram).mockResolvedValue({ program: 'C:\\go\\go.exe', version: [1, 27] });
    vs.it.picked = 'C:\\go\\go.exe';
    vs.it.broken = 'Unable to write into user settings';
    const show = vi.fn();
    answers = ['connect', 'download', 'cancel'];
    await expect(programs({ running: true, show }).get(go, 'Go', 'run')).rejects.toThrow('Cancelled.');
    const said = asked.map((d) => JSON.stringify(d));
    expect(said).toHaveLength(3);
    expect(said[1]).toContain('couldn’t save where it is in your settings: Unable to write');
    expect(said[2]).toContain('Something else is still being installed');
    expect(show).toHaveBeenCalled();
  });

  it('says when there’s nothing to run', async () => {
    answers = ['run', 'run'];
    await run(lessonOf('java', { 'Dog.java': 'class Dog {}' }), { unfinished: true });
    await run(lessonOf('java', { 'Dog.java': 'class Dog {}' }));
    expect(vs.it.toasts).toEqual(['There’s no program to run yet. Try again after the next steps.', 'This code has no program that can start by itself.']);
    await tidy();
  });
});
