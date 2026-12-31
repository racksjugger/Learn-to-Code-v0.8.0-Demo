// The controller (src/controller.ts) with a pretend VS Code and a pretend pipeline: which screen shows, popups, and what
// happens when things overlap, fail, or come too late.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Lesson } from '../shared/lesson';
import type { BuildOptions, BuildStatus, Dialog, FromWebview, SetupItem, ToWebview } from '../shared/messages';
import type { PipelineOptions } from '../src/pipeline';

/** One webview panel: what it was sent, and what a screen would send back. */
type Panel = { type: string; title: string; sent: ToWebview[]; open: boolean; webview: { html: string }; say(message: unknown): void; dispose(): void };

const vs = vi.hoisted(() => {
  const it = {
    panels: [] as Panel[],
    toasts: [] as string[],
    settings: {} as Record<string, unknown>,
    settingsLocked: false, // like a settings.json with a mistake in it
    slow: 0, // how many milliseconds VS Code takes to save something, or to move something to the Recycle Bin
    commands: [] as unknown[][],
    pick: undefined as string | undefined, // the choice made in VS Code's own list
    onSettings: [] as ((e: { affectsConfiguration(name: string): boolean }) => void)[],
  };
  const uri = (fsPath: string) => ({ fsPath, toString: () => fsPath });
  const late = () => new Promise((done) => (it.slow ? setTimeout(done, it.slow) : done(undefined)));
  const toast = async (text: string) => void it.toasts.push(text);
  const module = {
    Uri: { file: uri, parse: uri, joinPath: (base: { fsPath: string }, ...parts: string[]) => uri([base.fsPath, ...parts].join('/')) },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    ViewColumn: { Active: -1, Beside: -2 },
    ConfigurationTarget: { Global: 1 },
    ProgressLocation: { Notification: 15 },
    TerminalExitReason: { Process: 2 },
    commands: { executeCommand: async (...args: unknown[]) => void it.commands.push(args) },
    env: { openExternal: async () => true },
    workspace: {
      fs: { delete: async (target: { fsPath: string }) => (await late(), rmSync(target.fsPath, { recursive: true })) },
      getConfiguration: () => ({
        get: (name: string) => it.settings[name],
        update: async (name: string, value: unknown) => {
          await late();
          if (it.settingsLocked) throw new Error('Unable to write into user settings.');
          it.settings[name] = value;
          it.onSettings.forEach((f) => f({ affectsConfiguration: (changed) => changed === `learnToCode.${name}` }));
        },
      }),
      onDidChangeConfiguration: (f: (typeof it.onSettings)[number]) => (it.onSettings.push(f), { dispose: () => void it.onSettings.splice(it.onSettings.indexOf(f), 1) }),
    },
    window: {
      tabGroups: { all: [] },
      activeColorTheme: { kind: 2 },
      onDidChangeActiveColorTheme: () => ({ dispose: () => {} }),
      showErrorMessage: toast,
      showWarningMessage: toast,
      showInformationMessage: toast,
      showQuickPick: async (items: { id: string }[]) => items.find((i) => i.id === it.pick),
      withProgress: (_: unknown, task: () => Promise<void>) => task(),
      createWebviewPanel(type: string, title: string) {
        const heard: ((m: unknown) => void)[] = [];
        const closed: (() => void)[] = [];
        const panel = {
          type,
          title,
          sent: [] as ToWebview[],
          open: true,
          say: (message: unknown) => heard.forEach((f) => f(message)),
          reveal: () => {},
          dispose() {
            if (!panel.open) return;
            panel.open = false;
            closed.forEach((f) => f());
          },
          onDidChangeViewState: () => {},
          onDidDispose: (f: () => void) => void closed.push(f),
          webview: { html: '', cspSource: 'self', asWebviewUri: String, onDidReceiveMessage: (f: (m: unknown) => void) => void heard.push(f), postMessage: async (m: ToWebview) => void panel.sent.push(structuredClone(m)) },
        };
        it.panels.push(panel);
        return panel;
      },
    },
  };
  return { ...it, it, late, module };
});
vi.mock('vscode', () => vs.module);
vi.mock('../src/pipeline', () => ({ buildLesson: vi.fn() }));
vi.mock('../src/claude/client', async (original) => ({ ...(await original<object>()), checkModel: vi.fn() }));
vi.mock('../src/setup', () => ({ checkSetup: vi.fn(async () => []) }));
vi.mock('../src/install', async (original) => ({ ...(await original<object>()), refreshPath: vi.fn(async () => {}) }));

vi.setConfig({ testTimeout: 20_000 });
const LINK = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
const OPTIONS: BuildOptions = { model: 'opus', minimum: null, screenCheck: true, request: '', tries: 2, hints: true };
let home: string;
let app: InstanceType<typeof import('../src/controller').Controller>;
let buildLesson: typeof import('../src/pipeline').buildLesson;
let checkSetup: typeof import('../src/setup').checkSetup;
let checkModel: typeof import('../src/claude/client').checkModel;
let { CancelledError, UserError } = {} as typeof import('../src/proc');

beforeEach(async () => {
  vi.resetModules(); // each test has a panel of its own, where nothing that's left of the one before can show up
  const { Controller } = await import('../src/controller');
  ({ buildLesson } = await import('../src/pipeline'));
  ({ checkModel } = await import('../src/claude/client'));
  ({ checkSetup } = await import('../src/setup'));
  ({ CancelledError, UserError } = await import('../src/proc'));
  home = mkdtempSync(path.join(os.tmpdir(), 'controller-test-'));
  Object.assign(vs.it, { settingsLocked: false, slow: 0 });
  vs.it.panels.length = vs.it.toasts.length = vs.it.commands.length = 0;
  for (const name of Object.keys(vs.it.settings)) delete vs.it.settings[name];
  vs.it.settings.projectsFolder = path.join(home, 'lessons');
  vi.mocked(checkModel).mockResolvedValue({ fullName: 'claude-opus-5-5' });
  const state = new Map<string, unknown>();
  const context = {
    subscriptions: [],
    globalStorageUri: vs.module.Uri.file(path.join(home, 'storage')),
    extensionUri: vs.module.Uri.file(process.cwd()),
    globalState: { get: (key: string) => state.get(key), update: async (key: string, value: unknown) => (await vs.late(), void state.set(key, value)) },
  };
  app = new Controller(context as never, { appendLine: () => {}, show: () => {} } as never);
  await app.openHome();
  say({ type: 'ready' });
  await screen('home');
});
afterEach(async () => {
  for (const panel of vs.it.panels) panel.dispose();
  await app.dispose();
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The newest panel of a kind that's open. */
const panel = (type = 'learnToCode.lesson') => vs.it.panels.filter((p) => p.open && p.type === type).at(-1);
/** Sends a message as the panel's screens do. */
const say = (message: FromWebview) => panel()!.say(message);
/** The messages that show a screen, oldest first. */
const screens = () => panel()!.sent.filter((m) => ['home', 'progress', 'intro', 'lesson', 'error', 'modelError'].includes(m.type));
/** The popups that are open. */
const popups = () => panel()!.sent.reduce<Dialog[]>((open, m) => (m.type === 'dialog' ? [...open.filter((d) => d.id !== m.dialog.id), m.dialog] : m.type === 'closeDialog' ? open.filter((d) => d.id !== m.id) : open), []);
/** Waits until a kind of screen is the last one that was shown, and returns its message. */
async function screen<T extends ToWebview['type']>(type: T): Promise<Extract<ToWebview, { type: T }>> {
  await waitFor(() => expect(screens().at(-1)?.type).toBe(type));
  return screens().at(-1) as Extract<ToWebview, { type: T }>;
}
/** Waits until something is as expected; for longer than vi.waitFor does by itself, because a PC can be busy. */
const waitFor = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 5000 });
/** Waits long enough for anything that's still on its way. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 260));

/** Opens the type-along sample and starts it; returns its lesson screen's message. */
async function startSample() {
  say({ type: 'trySample' });
  const { lesson } = await screen('intro');
  say({ type: 'start', skipping: true, projectId: lesson.projects[0].id });
  return screen('lesson');
}

const status: BuildStatus = { stages: [], stage: 'source', percent: 1, message: 'Getting the video details…', tokens: { in: 0, out: 0 }, attempts: [], startedAt: 0 };
/** Starts a build whose pipeline goes on until it's stopped, or `finish` or `fail` is called; returns those, and what the pipeline was given. */
async function build(): Promise<{ o: PipelineOptions; finish(lesson: Lesson): void; fail(e: unknown): void }> {
  const calls = vi.mocked(buildLesson).mock.calls.length;
  let finish!: (lesson: Lesson) => void;
  let fail!: (e: unknown) => void;
  vi.mocked(buildLesson).mockImplementationOnce((_, o) => {
    o.status(status);
    return new Promise((resolve, reject) => {
      [finish, fail] = [resolve, reject];
      o.signal.addEventListener('abort', () => setTimeout(() => reject(new CancelledError()), 50)); // its programs take a moment to stop
    });
  });
  say({ type: 'build', url: LINK, options: OPTIONS });
  await waitFor(() => expect(vi.mocked(buildLesson).mock.calls.length).toBe(calls + 1));
  await screen('progress');
  return { o: vi.mocked(buildLesson).mock.lastCall![1], finish, fail };
}

/** The sample lesson as mini lessons of a video: the first `ready` of three. */
function miniLessons(ready: number): Lesson {
  const sample = JSON.parse(readFileSync('fixtures/lessons/sample-concepts.json', 'utf8')) as Lesson;
  const source = { kind: 'youtube' as const, videoId: 'aaaaaaaaaaa', url: LINK };
  return { ...sample, id: 'mini', title: 'Three projects', source, projects: Array.from({ length: ready }, (_, i) => ({ ...sample.projects[0], id: `p${i + 1}`, folder: `Project ${i + 1}`, title: `Project ${i + 1}` })) };
}

describe('what’s on screen', () => {
  it('comes back when the panel is loaded again: after Reload Webviews, or a move to another window', async () => {
    const started = await startSample();
    say({ type: 'saveProgress', progress: { ...started.progress, projects: { p1: { ...started.progress.projects.p1, index: 3, reached: 3 } } } });
    await waitFor(() => expect(existsSync(path.join(home, 'lessons', readdirSync(path.join(home, 'lessons'))[0], 'index.html'))).toBe(true));
    const before = screens().length;
    say({ type: 'ready' });
    await waitFor(() => expect(screens().length).toBe(before + 1));
    expect((await screen('lesson')).progress.projects.p1.index).toBe(3);

    say({ type: 'home' });
    await screen('home');
    const { fail } = await build();
    const popup = { id: 'long-video', title: 'Long', choices: [], dismiss: 'cancel' };
    void vi.mocked(buildLesson).mock.lastCall![1].ask(popup);
    say({ type: 'ready' });
    expect((await screen('progress')).status.message).toBe(status.message);
    expect(panel()!.sent.filter((m) => m.type === 'dialog')).toHaveLength(2);
    fail(new UserError('Too little speech.'));
    say({ type: 'ready' });
    expect((await screen('error')).message).toBe('Too little speech.');
  });

  it('keeps the theme that was chosen since the panel opened when it’s loaded again', async () => {
    vs.it.settings.theme = 'light';
    vs.it.onSettings.forEach((f) => f({ affectsConfiguration: () => true }));
    const { length } = panel()!.sent;
    say({ type: 'ready' }); // its page still says what the theme was at first
    await waitFor(() => expect(panel()!.sent.slice(length)).toContainEqual({ type: 'theme', theme: 'light' }));
  });

  it('stays with the lesson when Home’s data comes late', async () => {
    const { lesson } = await startSample();
    say({ type: 'removeFromList', path: 'C:\\somewhere' }); // sent just before, and slow
    await settle();
    expect((await screen('lesson')).lesson.id).toBe(lesson.id);
  });

  it('closes everything with the tab, which stays closed', async () => {
    const { o } = await build();
    let answer: string | undefined;
    void o.ask({ id: 'long-video', title: 'Long', choices: [], dismiss: 'cancel' }).then((choice) => (answer = choice));
    panel()!.dispose();
    expect(o.signal.aborted).toBe(true);
    await settle();
    expect(answer).toBe('cancel');
    expect(panel()).toBeUndefined();
  });

  it('closes the preview with its lesson', async () => {
    const { progress } = await startSample();
    const at = (index: number) => ({ ...progress, projects: { p1: { ...progress.projects.p1, index, reached: index } } });
    say({ type: 'saveProgress', progress: at(8) });
    await waitFor(() => expect(panel('learnToCode.preview')).toBeDefined());
    await app.openHome(); // the New Lesson command
    await screen('home');
    expect(panel('learnToCode.preview')).toBeUndefined();
  });
});

describe('building', () => {
  it('stays on screen when a command opens Home', async () => {
    await build();
    const before = screens().length;
    await app.openHome();
    await app.openLesson();
    await settle();
    expect(screens().slice(before).map((m) => m.type)).not.toContain('home');
    await app.openVideoFile();
    expect(vs.it.toasts.at(-1)).toMatch(/still building/);
  });

  it('is left at once with Cancel, also while the pipeline is still stopping', async () => {
    const { o } = await build();
    const answer = o.ask({ id: 'long-video', title: 'Long', choices: [], dismiss: 'cancel' });
    o.status({ ...status, percent: 2 }); // queued
    say({ type: 'cancel' });
    await screen('home');
    o.status({ ...status, percent: 3 });
    await settle();
    expect(screens().at(-1)?.type).toBe('home');
    expect(await answer).toBe('cancel');
    expect(popups()).toEqual([]);
    expect(o.signal.aborted).toBe(true);
  });

  it('goes Home when the learner cancels in one of its popups', async () => {
    (await build()).fail(new CancelledError());
    await screen('home');
  });

  it('checks the model first, and says why when it can’t be used', async () => {
    vi.mocked(checkModel).mockRejectedValue(new UserError('That model doesn’t exist.'));
    vi.mocked(buildLesson).mockImplementationOnce(async (_, o) => {
      o.status(status);
      await o.checkModel!();
      throw new Error('not reached');
    });
    say({ type: 'build', url: LINK, options: OPTIONS });
    expect(await screen('modelError')).toMatchObject({ model: 'opus', reason: 'That model doesn’t exist.', fallback: 'sonnet' });
    say({ type: 'useModel', model: 'sonnet' });
    expect((await screen('home')).data.options.model).toBe('sonnet');
  });

  it('uses the chosen model when VS Code can’t write its settings', async () => {
    vs.it.settingsLocked = true;
    vi.mocked(buildLesson).mockImplementation((_, o) => new Promise((_done, reject) => o.signal.addEventListener('abort', () => reject(new CancelledError()))));
    say({ type: 'build', url: LINK, options: { ...OPTIONS, model: 'haiku' } });
    await waitFor(() => expect(vi.mocked(buildLesson).mock.lastCall?.[0].model).toBe('haiku'));
    expect(vs.it.toasts).toEqual([expect.stringMatching(/couldn’t be saved.*Unable to write/)]);
  });

  it('doesn’t throw the learner out of a lesson when the setup turns out to be incomplete', async () => {
    panel()!.dispose(); // the setup is checked again when the panel opens
    let found!: (items: SetupItem[]) => void;
    vi.mocked(checkSetup).mockReturnValueOnce(new Promise((resolve) => (found = resolve)));
    await app.openHome();
    say({ type: 'ready' });
    await screen('home');
    say({ type: 'build', url: LINK, options: OPTIONS });
    await settle();
    await startSample();
    found([{ id: 'ffmpeg', name: 'ffmpeg', use: '', ok: false, required: true, commands: [] }]);
    await waitFor(() => expect(vs.it.toasts).toEqual([expect.stringMatching(/requirements not met/)]));
    await settle();
    expect(screens().at(-1)?.type).toBe('lesson');
  });

  it('shows the lesson as soon as it’s done, so that Cancel can’t come in between', async () => {
    let finish!: (lesson: Lesson) => void;
    vi.mocked(buildLesson).mockImplementationOnce((_, o) => (o.status(status), new Promise((resolve) => (finish = resolve))));
    say({ type: 'build', url: LINK, options: { ...OPTIONS, request: 'Shorter' } });
    await screen('progress');
    vs.it.slow = 500; // the request is taken off Home
    finish(miniLessons(1));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screens().at(-1)?.type).toBe('intro');
  });

  it('only closes its own popups when it ends', async () => {
    const { o, finish } = await build();
    o.onPartial!(miniLessons(1), ['Project 2', 'Project 3']);
    const intro = await screen('intro');
    expect(intro.pending).toEqual(['Project 2', 'Project 3']);
    say({ type: 'start', skipping: false, projectId: 'p1' });
    await screen('lesson');
    void o.ask({ id: 'unlikely', title: 'A higher score is highly unlikely.', choices: [], dismiss: 'no' });
    say({ type: 'home' });
    await screen('home');
    say({ type: 'build', url: LINK, options: OPTIONS });
    await waitFor(() => expect(popups().map((d) => d.id)).toEqual(['unlikely', 'unfinished']));
    finish(miniLessons(3));
    await waitFor(() => expect(popups().map((d) => d.id)).toEqual(['unfinished']));
    await settle();
    expect(popups()).toHaveLength(1);
  });
});

describe('a model picked on Home', () => {
  it('is only reported while Home is still on screen', async () => {
    let fail!: (e: Error) => void;
    vi.mocked(checkModel).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    say({ type: 'setOptions', options: { ...OPTIONS, model: 'nope' } });
    say({ type: 'checkModel', model: 'nope' });
    await startSample();
    fail(new UserError('That model doesn’t exist.'));
    await settle();
    expect(screens().at(-1)?.type).toBe('lesson');

    say({ type: 'home' });
    await screen('home');
    vi.mocked(checkModel).mockRejectedValueOnce(new UserError('That model doesn’t exist.'));
    say({ type: 'checkModel', model: 'nope' });
    expect((await screen('modelError')).model).toBe('nope');
  });
});

describe('lessons', () => {
  it('get one folder, also after a double click on Start', async () => {
    say({ type: 'trySample' });
    const { lesson } = await screen('intro');
    for (let i = 0; i < 2; i++) say({ type: 'start', skipping: false, projectId: lesson.projects[0].id });
    await screen('lesson');
    await settle();
    expect(readdirSync(path.join(home, 'lessons'))).toHaveLength(1);
  });

  it('go on when Start is clicked twice while VS Code can’t save the settings', async () => {
    Object.assign(vs.it, { settingsLocked: true, slow: 200 });
    vs.it.settings.lessonModel = 'haiku';
    say({ type: 'setOptions', options: OPTIONS });
    await waitFor(() => expect(vs.it.toasts).toHaveLength(1));
    say({ type: 'trySample' });
    const { lesson } = await screen('intro');
    for (let i = 0; i < 2; i++) say({ type: 'start', skipping: false, projectId: lesson.projects[0].id });
    await screen('lesson');
    for (let i = 0; i < 3; i++) await settle();
    expect(screens().filter((m) => m.type === 'lesson')).toHaveLength(1);
  });

  it('can be left while the preview is still being made', async () => {
    const { PreviewPanel } = await import('../src/preview');
    vi.spyOn(PreviewPanel, 'show').mockReturnValue(new Promise(() => {})); // pictures that OneDrive has to download first
    const { progress } = await startSample();
    say({ type: 'saveExit', progress: { ...progress, projects: { p1: { ...progress.projects.p1, index: 8, reached: 8 } } } });
    await screen('home');
    expect(PreviewPanel.show).toHaveBeenCalled();
  });

  it('don’t open any more when the learner went Home meanwhile', async () => {
    say({ type: 'trySample' });
    const { lesson } = await screen('intro');
    say({ type: 'start', skipping: false, projectId: lesson.projects[0].id });
    say({ type: 'home' });
    await settle();
    expect(screens().at(-1)?.type).toBe('home');
  });

  it('open also when they can’t be saved, and say so', async () => {
    await startSample();
    const folder = path.join(home, 'lessons', readdirSync(path.join(home, 'lessons'))[0]);
    say({ type: 'home' });
    await screen('home');
    // A folder in the place of a file of the lesson can't be written.
    rmSync(path.join(folder, 'index.html'), { force: true });
    mkdirSync(path.join(folder, 'index.html', 'x'), { recursive: true });
    say({ type: 'continue', path: folder });
    await screen('lesson');
    await waitFor(() => expect(vs.it.toasts.at(-1)).toMatch(/^Couldn’t save your progress/));
  });

  it('that were finished just before Home was opened are under Completed Projects', async () => {
    const { lesson, progress } = await startSample();
    const end = lesson.projects[0].steps.length;
    say({ type: 'saveProgress', progress: { ...progress, projects: { p1: { ...progress.projects.p1, index: end, reached: end, completedAt: '2026-12-31T10:00:00Z' } } } });
    say({ type: 'home' });
    const { data } = await screen('home');
    expect([data.active.length, data.completed.length]).toEqual([0, 1]);
  });

  it('count as saved when only Home’s list of them can’t be', async () => {
    const { progress } = await startSample();
    const list = path.join(home, 'storage', 'projects.json');
    rmSync(list, { force: true });
    mkdirSync(path.join(list, 'x'), { recursive: true }); // a folder in the place of the file
    say({ type: 'saveExit', progress: { ...progress, projects: { p1: { ...progress.projects.p1, index: 2, reached: 2 } } } });
    expect((await screen('home')).data.active[0]).toMatchObject({ step: 2 });
    expect(vs.it.toasts).toEqual([]);
  });

  it('that are finished open again at a step that was skipped', async () => {
    const { lesson, progress } = await startSample();
    const { steps } = lesson.projects[0];
    say({ type: 'saveExit', progress: { ...progress, projects: { p1: { ...progress.projects.p1, index: steps.length, reached: steps.length, skipped: [steps[4].id], completedAt: '2026-12-31T10:00:00Z' } } } });
    const [card] = (await screen('home')).data.completed;
    expect(card.skipped).toBe(1);
    say({ type: 'continue', path: card.path, skipped: true });
    expect((await screen('lesson')).progress.projects.p1.index).toBe(4);
    expect(popups()).toEqual([]);
    say({ type: 'home' });
    expect((await screen('home')).data.completed).toHaveLength(1); // still finished
  });

  it('that are gone are taken off Home, with a message', async () => {
    await startSample();
    const folder = path.join(home, 'lessons', readdirSync(path.join(home, 'lessons'))[0]);
    say({ type: 'home' });
    expect((await screen('home')).data.active).toHaveLength(1);
    rmSync(folder, { recursive: true });
    for (const type of ['continue', 'showFolder', 'openFolder', 'duplicate'] as const) {
      vs.it.toasts.length = 0;
      say({ type, path: folder });
      await waitFor(() => expect(vs.it.toasts).toEqual([expect.stringMatching(/couldn’t be opened/)]));
    }
    await waitFor(async () => expect((await screen('home')).data.active).toEqual([]));
    expect(vs.it.commands).toEqual([]);
  });

  it('open under their new name when they’re clicked right after it was typed', async () => {
    const { progress } = await startSample();
    say({ type: 'saveExit', progress: { ...progress, projects: { p1: { ...progress.projects.p1, index: 2, reached: 2 } } } });
    const [{ path: folder }] = (await screen('home')).data.active;
    say({ type: 'rename', path: folder, title: 'My list' }); // leaving the box saves the name
    say({ type: 'continue', path: folder });
    const at = await screen('lesson');
    expect(at.lesson.title).toBe('My list');
    say({ type: 'saveExit', progress: { ...at.progress, projects: { p1: { ...at.progress.projects.p1, index: 3, reached: 3 } } } });
    expect((await screen('home')).data.active).toMatchObject([{ title: 'My list', step: 3 }]);
    expect(readdirSync(path.join(home, 'lessons'))).toEqual(['My list']);
    expect(vs.it.toasts).toEqual([]);
  });

  it('that are damaged say so', async () => {
    await startSample();
    const folder = path.join(home, 'lessons', readdirSync(path.join(home, 'lessons'))[0]);
    say({ type: 'home' });
    await screen('home');
    writeFileSync(path.join(folder, '.learn-to-code', 'lesson.json'), '{ "schemaVersion": 4, "projects": 1 }');
    say({ type: 'continue', path: folder });
    await waitFor(() => expect(popups()).toMatchObject([{ id: 'open-error', title: 'This lesson file is damaged.' }]));
    expect(vs.it.toasts).toEqual([]);
  });
});

describe('settings', () => {
  it('end with the last choice, also when VS Code is still saving the one before', async () => {
    vs.it.settings.theme = 'dark';
    vs.it.slow = 40;
    for (const theme of ['light', 'contrast', 'dark'] as const) {
      say({ type: 'setTheme', theme });
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await settle();
    expect(vs.it.settings.theme).toBe('dark');
    expect(panel()!.sent.flatMap((m) => (m.type === 'theme' ? [m.theme] : [])).at(-1)).toBe('dark');
  });

  it('of the wrong kind, written by hand, count as not set', async () => {
    Object.assign(vs.it.settings, { lessonModel: 5, claudePath: ['claude'], whisperPath: true });
    await app.openHome();
    expect((await screen('home')).data.options.model).toBe('opus');
    await build();
    expect(vi.mocked(buildLesson).mock.lastCall![1].tools).toMatchObject({ claudePath: 'claude', whisperPath: undefined });
  });

  it('can be a path with quotes around it, as Explorer copies it', async () => {
    Object.assign(vs.it.settings, { claudePath: ' "C:\\Program Files\\claude.exe" ', whisperPath: '""' });
    await build();
    expect(vi.mocked(buildLesson).mock.lastCall![1].tools).toMatchObject({ claudePath: 'C:\\Program Files\\claude.exe', whisperPath: undefined });
  });
});

describe('the theme', () => {
  const themes = () => panel()!.sent.flatMap((m) => (m.type === 'theme' ? [m.theme] : []));

  it('is chosen on Home, with the command, or in VS Code’s settings, and the panel starts with it', async () => {
    expect(panel()!.webview.html).toContain('<html lang="en" data-theme="dark">');
    say({ type: 'setTheme', theme: 'light' });
    await waitFor(() => expect(vs.it.settings.theme).toBe('light'));
    vs.it.pick = 'contrast';
    await app.changeTheme();
    expect(vs.it.settings.theme).toBe('contrast');
    await vs.module.workspace.getConfiguration().update('theme', 'vscode');
    expect([...new Set(themes())]).toEqual(['dark', 'light', 'contrast', 'vscode']);
    vs.it.pick = undefined; // the list was closed with Esc
    await app.changeTheme();
    expect(vs.it.settings.theme).toBe('vscode');
    panel()!.dispose();
    await app.openHome();
    expect(panel()!.webview.html).toContain('data-theme="vscode"');
  });

  it('counts until VS Code closes when VS Code can’t save it, and a wrong one in the settings counts as Dark', async () => {
    vs.it.settings.theme = 'pink"><script>';
    vs.it.settingsLocked = true;
    panel()!.dispose();
    await app.openHome();
    expect(panel()!.webview.html).toContain('<html lang="en" data-theme="dark">');
    say({ type: 'setTheme', theme: 'light' });
    await waitFor(() => expect(vs.it.toasts).toEqual([expect.stringMatching(/theme couldn’t be saved/)]));
    panel()!.dispose();
    await app.openHome();
    expect(panel()!.webview.html).toContain('data-theme="light"');
  });
});

describe('closing VS Code', () => {
  it('waits until a build that’s stopped has cleaned up', async () => {
    const { o } = await build();
    let cleanedUp = false;
    o.signal.addEventListener('abort', () => setTimeout(() => (cleanedUp = true), 40));
    await app.dispose();
    expect(cleanedUp).toBe(true);
  });
});

describe('mini lessons', () => {
  /** Reads the lesson in a folder. */
  const lessonIn = (folder: string) => JSON.parse(readFileSync(path.join(home, 'lessons', folder, '.learn-to-code', 'lesson.json'), 'utf8')) as Lesson;

  it('that are ready later get into every folder of the lesson, on screen or not', async () => {
    const { o, finish } = await build();
    o.onPartial!(miniLessons(1), ['Project 2', 'Project 3']);
    await screen('intro');
    say({ type: 'start', skipping: false, projectId: 'p1' });
    await screen('lesson');
    say({ type: 'home' });
    const [first] = (await screen('home')).data.active;
    // Start over: a second folder of the same lesson.
    say({ type: 'build', url: LINK, options: OPTIONS });
    await waitFor(() => expect(popups().map((d) => d.id)).toEqual(['unfinished']));
    say({ type: 'dialogAnswer', id: 'unfinished', choice: 'over' });
    expect((await screen('intro')).pending).toEqual(['Project 2', 'Project 3']); // still being built
    say({ type: 'start', skipping: false, projectId: 'p1' });
    await screen('lesson');
    expect(o.signal.aborted).toBe(false);
    o.onPartial!(miniLessons(2), ['Project 3']);
    await waitFor(() => expect(panel()!.sent.at(-1)).toMatchObject({ type: 'lessonUpdated', pending: ['Project 3'] }));
    finish(miniLessons(3));
    await waitFor(() => expect(panel()!.sent.filter((m) => m.type === 'lessonUpdated').at(-1)).toMatchObject({ pending: [], lesson: { projects: { length: 3 } } }));
    const folders = readdirSync(path.join(home, 'lessons'));
    expect(folders).toHaveLength(2);
    expect(folders).toContain(path.basename(first.path));
    await waitFor(() => expect(folders.map((f) => lessonIn(f).projects.length)).toEqual([3, 3]));
  });

  /** Starts the first mini lesson while two are still being built, and goes Home; returns the build and the lesson's folder. */
  async function startFirst() {
    const { o } = await build();
    o.onPartial!(miniLessons(1), ['Project 2', 'Project 3']);
    await screen('intro');
    say({ type: 'start', skipping: false, projectId: 'p1' });
    await screen('lesson');
    say({ type: 'home' });
    return { o, folder: (await screen('home')).data.active[0].path };
  }

  it('that are ready later don’t bring back a lesson that was just deleted, or taken off Home', async () => {
    const { o, folder } = await startFirst();
    say({ type: 'removeFromList', path: folder });
    o.onPartial!(miniLessons(2), ['Project 3']);
    await waitFor(() => expect(lessonIn(path.basename(folder)).projects).toHaveLength(2));
    await settle();
    say({ type: 'home' });
    await settle();
    expect((await screen('home')).data.active).toEqual([]);

    vs.it.slow = 30;
    say({ type: 'delete', path: folder });
    await waitFor(() => expect(popups().map((d) => d.id)).toEqual(['delete']));
    say({ type: 'dialogAnswer', id: 'delete', choice: 'delete' });
    for (let i = 0; i < 20; i++) {
      o.onPartial!(miniLessons(2 + (i % 2)), []);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await settle();
    expect(existsSync(folder)).toBe(false);
    expect(vs.it.toasts).toEqual([]);
  });

  it('that are ready later don’t change when a copy without progress was last opened', async () => {
    const { o, folder } = await startFirst();
    say({ type: 'duplicate', path: folder });
    await waitFor(() => expect(popups().map((d) => d.id)).toEqual(['duplicate']));
    say({ type: 'dialogAnswer', id: 'duplicate', choice: 'duplicate', checked: false });
    await waitFor(async () => expect((await screen('home')).data.active).toHaveLength(2));
    o.onPartial!(miniLessons(2), ['Project 3']);
    await waitFor(() => expect(readdirSync(path.join(home, 'lessons')).map((f) => lessonIn(f).projects.length)).toEqual([2, 2]));
    say({ type: 'home' });
    await settle();
    const opened = (await screen('home')).data.active.map((c) => Date.now() - Date.parse(c.lastOpenedAt) < 60_000);
    expect(opened).toEqual([true, true]); // not 1970
  });

  it('get into the other folders when one can’t be written to', async () => {
    const { o, folder } = await startFirst();
    say({ type: 'duplicate', path: folder });
    await waitFor(() => expect(popups().map((d) => d.id)).toEqual(['duplicate']));
    say({ type: 'dialogAnswer', id: 'duplicate', choice: 'duplicate', checked: true });
    await waitFor(async () => expect((await screen('home')).data.active).toHaveLength(2));
    const [first, second] = (await screen('home')).data.active.map((c) => c.path);
    const data = path.join(first, '.learn-to-code');
    renameSync(data, path.join(home, 'elsewhere'));
    symlinkSync(path.join(home, 'elsewhere'), data, 'junction'); // nothing is saved through a link
    o.onPartial!(miniLessons(3), []);
    await waitFor(() => expect(lessonIn(path.basename(second)).projects).toHaveLength(3));
    await waitFor(() => expect(vs.it.toasts).toEqual([expect.stringMatching(/new mini lessons couldn’t be saved/)]));
  });

  it('know the ones that were built since their folder was saved', async () => {
    const { o } = await build();
    o.onPartial!(miniLessons(1), ['Project 2', 'Project 3']);
    await screen('intro');
    say({ type: 'start', skipping: false, projectId: 'p1' });
    await screen('lesson');
    say({ type: 'home' });
    const [{ path: folder }] = (await screen('home')).data.active;
    o.onPartial!(miniLessons(2), ['Project 3']);
    await waitFor(() => expect(lessonIn(path.basename(folder)).projects).toHaveLength(2));
    writeFileSync(path.join(folder, '.learn-to-code', 'lesson.json'), JSON.stringify(miniLessons(1))); // as if it were opened just before
    say({ type: 'continue', path: folder });
    const at = await screen('lesson');
    expect([at.lesson.projects.length, at.pending]).toEqual([2, ['Project 3']]);
  });

  it('are all in a copy, or a repeat, that was asked for before the last ones were ready', async () => {
    const { o, finish } = await build();
    o.onPartial!(miniLessons(1), ['Project 2', 'Project 3']);
    await screen('intro');
    say({ type: 'start', skipping: true, projectId: 'p1' });
    const { progress } = await screen('lesson');
    const end = miniLessons(1).projects[0].steps.length;
    say({ type: 'saveExit', progress: { ...progress, projects: { p1: { ...progress.projects.p1, index: end, reached: end, completedAt: '2026-12-30T10:00:00Z' } } } });
    const [{ path: folder }] = (await screen('home')).data.completed;
    say({ type: 'duplicate', path: folder });
    await waitFor(() => expect(popups().map((d) => d.id)).toEqual(['duplicate']));
    say({ type: 'repeat', path: folder });
    await waitFor(() => expect(popups().map((d) => d.id)).toEqual(['duplicate', 'repeat']));
    finish(miniLessons(3));
    await waitFor(() => expect(lessonIn(path.basename(folder)).projects).toHaveLength(3));
    say({ type: 'dialogAnswer', id: 'duplicate', choice: 'duplicate', checked: true });
    await waitFor(() => expect(readdirSync(path.join(home, 'lessons'))).toHaveLength(2));
    await waitFor(() => expect(readdirSync(path.join(home, 'lessons')).map((f) => lessonIn(f).projects.length)).toEqual([3, 3]));
    say({ type: 'dialogAnswer', id: 'repeat', choice: 'copy' });
    expect((await screen('intro')).lesson.projects).toHaveLength(3);
  });
});
