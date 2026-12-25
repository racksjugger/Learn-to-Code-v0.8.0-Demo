// Ties the panel to everything else: Home, the popups, building, project folders and progress,
// the preview, and opening lessons and video files.
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import { readLesson, type Lesson, type Project } from '../shared/lesson';
import {
  lessonVideoId,
  MAX_REQUEST,
  missingSetup,
  NOT_READY,
  type BuildOptions,
  type BuildStatus,
  type Dialog,
  type ErrorAction,
  type FromWebview,
  type HomeData,
  type InstallState,
  type InstallStep,
  type SetupItem,
  type ToWebview,
} from '../shared/messages';
import { lessonComplete, newProgress, projectProgress, type Progress, type QuestionSettings } from '../shared/progress';
import { parseVideoId, watchUrl } from '../shared/videoId';
import { mainHtmlFile } from '../shared/visible';
import { checkShortAnswer } from './answerCheck';
import { checkModel, ClaudeError } from './claude/client';
import { INSTALL_STEPS, installSteps, powershellPath, readProgress, refreshPath, scriptArgs } from './install';
import { LessonPanel } from './panel';
import { buildLesson, type BuildInput, type BuildRequest } from './pipeline';
import type { Tools } from './pipeline/evidence';
import { PreviewPanel } from './preview';
import { CancelledError, UserError } from './proc';
import {
  checkDeletable,
  checkOwnFolder,
  copyTitle,
  createFolder,
  duplicateFolder,
  emptyFolder,
  generatedTitle,
  indexEntry,
  isUnstarted,
  openLessonPath,
  ProgressSchema,
  projectFolder,
  ProjectIndex,
  projectsRoot,
  renameFolder,
  saveLessonFile,
  saveProgress,
  withTitle,
  type IndexEntry,
} from './projects';
import { checkSetup } from './setup';
import { fingerprintFile, VIDEO_EXTENSIONS } from './sources/file';
import { YouTubeError } from './sources/youtube';
import { Cache } from './store';
import { Throttle } from './throttle';
import { startScript, VideoWindow } from './videoWindow';

// reset: Start Over on a finished lesson; the folder is emptied when the learner presses Start.
type Session = { lesson: Lesson; folder?: string; progress?: Progress; note?: string; pending: string[]; reset?: boolean };
type Running = { controller: AbortController; stopRetries: AbortController; req: BuildRequest; shown: boolean };
// Install all's terminal, the folder with its progress file and downloads, and what follows it.
type Installing = { terminal: vscode.Terminal; folder: string; steps: InstallStep[]; timer: NodeJS.Timeout; closed: vscode.Disposable };

const OPTIONS_KEY = 'learnToCode.buildOptions';
// Popups about Home that a build ending in the background shouldn't close.
const KEEP_OPEN = new Set(['open-error', 'delete', 'delete-error', 'repeat', 'repeat-sure', 'rename-error', 'duplicate', 'duplicate-error']);
const NARROW = 1000; // in a VS Code window under this many pixels wide, a lesson and its preview don't fit side by side
const NEW_FOLDER_NOTE = 'Your saved progress couldn’t be read, so the lesson starts from the beginning in a new folder (your old folder isn’t changed).';

/** Runs Learn to Code inside VS Code: one controller per window. */
export class Controller {
  private readonly cache: Cache;
  private readonly index: ProjectIndex;
  private running: Running | undefined;
  private lastBuild: BuildRequest | undefined;
  private session: Session | undefined;
  private readonly dialogs = new Map<string, { resolve: (choice: string, checked?: boolean) => void; dismiss: string }>();
  private readonly checkedModels = new Map<string, string>();
  private lastGoodModel = 'sonnet';
  private readonly previewOpened = new Set<string>();
  private saving: Promise<void> = Promise.resolve(); // the save that's running, if any
  private readonly status = new Throttle<BuildStatus>(200, (status) => this.post({ type: 'progress', status }));
  private readonly video: VideoWindow;
  private setupReady = false; // everything needed was found, so Home needn't check again until the panel is reopened
  private setupCheck: Promise<void> | undefined; // the setup check that's running
  private setupItems: SetupItem[] = []; // its last results
  private installing: Installing | undefined; // Install all, while its script runs
  private installState: InstallState | undefined; // what Setup shows about Install all
  private installTerminal: vscode.Terminal | undefined; // the last Install all's terminal, closed when it starts again
  private narrow = false; // VS Code has half a screen, beside the video
  private previewWas: string | undefined; // the lesson folder whose preview was closed for that

  /** Creates the controller with the extension's storage. */
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
  ) {
    this.cache = new Cache(vscode.Uri.joinPath(context.globalStorageUri, 'cache').fsPath);
    this.index = new ProjectIndex(vscode.Uri.joinPath(context.globalStorageUri, 'projects.json').fsPath);
    PreviewPanel.onOpenChange = (open) => {
      this.post({ type: 'preview', open });
      if (open && this.narrow) void movePreview('under');
    };
    const script = vscode.Uri.joinPath(context.extensionUri, 'resources', 'video-window.ps1').fsPath;
    this.video = new VideoWindow(() => startScript(script), (restored) => this.videoClosed(restored), (line) => this.output.appendLine(line));
  }

  /** Stops a lesson that's still being built. */
  dispose(): void {
    this.running?.controller.abort();
    if (this.installing) clearInterval(this.installing.timer);
  }

  // ---- Entry points (commands and the status bar) ----

  /** Opens the panel on Home. */
  async openHome(url?: string): Promise<void> {
    this.panel();
    await this.showHome(url);
  }

  /** Shows the panel where it was if it's open (so a lesson isn't left), or opens it on Home: for the Activity Bar and startup. */
  async revealOrOpenHome(): Promise<void> {
    if (LessonPanel.open) return void this.panel();
    await this.openHome();
  }

  /** Open Lesson: shows Home scrolled to Continue Lesson, where Upload Lesson is. */
  async openLesson(): Promise<void> {
    if (this.running && !this.running.shown) return void this.panel(); // don't cancel a build from the command
    this.session = undefined;
    PreviewPanel.close();
    this.panel();
    await this.showHome(undefined, 'continue');
  }

  /** Upload Lesson: asks for a lesson folder that isn't listed, adds it to Home's list and opens it. */
  async uploadLesson(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      canSelectFolders: true,
      canSelectFiles: false,
      title: 'Upload a lesson: pick its folder (the one with a .learn-to-code folder inside)',
      openLabel: 'Upload Lesson',
      defaultUri: vscode.Uri.file(await this.root()),
    });
    if (picked?.[0]) await this.openPicked(picked[0].fsPath);
  }

  /** Asks for a lesson.json (a shared lesson, or one from an older version) and opens it. */
  async openLessonFile(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      canSelectFiles: true,
      canSelectFolders: false,
      filters: { 'Lesson JSON': ['json'] },
      title: 'Open a lesson.json',
      defaultUri: vscode.Uri.file(await this.root()),
    });
    if (picked?.[0]) await this.openPicked(picked[0].fsPath);
  }

  /** Opens a picked folder or lesson.json after checking it; a folder with progress joins Home's list. */
  private async openPicked(target: string): Promise<void> {
    this.panel();
    try {
      const opened = await openLessonPath(target);
      if (opened.folder && opened.progress) {
        await checkOwnFolder(opened.folder, await this.root());
        await this.index.upsert(indexEntry(opened.folder, opened.lesson, opened.progress)); // listed again, even if it was removed
        return void (await this.resume(opened.folder, opened.lesson, opened.progress));
      }
      // Without readable progress, Start makes a new folder, so code in the old one is never removed.
      this.showIntro({ lesson: opened.lesson, note: opened.note && NEW_FOLDER_NOTE, pending: [] });
    } catch (e) {
      const details = e instanceof Error && 'details' in e ? String((e as { details?: string }).details ?? '') : undefined;
      void this.ask({ id: 'open-error', title: e instanceof Error ? e.message : String(e), details, choices: [{ id: 'ok', label: 'OK', primary: true }], dismiss: 'ok' });
    }
  }

  /** Asks for a video file (and an optional YouTube link for credit), then builds a lesson from it. */
  async openVideoFile(): Promise<void> {
    if (!(await this.readyToBuild(true))) return;
    const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Videos: VIDEO_EXTENSIONS }, title: 'Open a coding tutorial video' });
    if (!picked?.[0]) return;
    const link = await vscode.window.showInputBox({
      title: 'Credit the creator (optional)',
      prompt: 'If this video is on YouTube, paste its link to credit the creator and to jump to moments in it. Leave empty to skip.',
      placeHolder: 'https://www.youtube.com/watch?v=…',
      ignoreFocusOut: true,
      validateInput: (v) => (!v.trim() || parseVideoId(v) ? undefined : 'That doesn’t look like a YouTube video link.'),
    });
    if (link === undefined) return;
    const videoId = parseVideoId(link);
    this.panel();
    await this.start({ kind: 'file', path: picked[0].fsPath, youtubeUrl: videoId ? watchUrl(videoId) : undefined }, this.options());
  }

  // ---- Messages from the panel ----

  /** Handles a message from the webview. */
  private async handle(m: FromWebview): Promise<void> {
    switch (m.type) {
      case 'ready':
        if (!this.running && !this.session) await this.showHome();
        return;
      case 'home':
        return this.goHome();
      case 'build': {
        await this.saveOptions(m.options);
        const videoId = parseVideoId(String(m.url ?? ''));
        if (!videoId) return void vscode.window.showWarningMessage('That doesn’t look like a YouTube video link.');
        if (!(await this.readyToBuild(false))) return;
        return this.start({ kind: 'youtube', videoId }, this.options());
      }
      case 'setOptions':
        return this.saveOptions(m.options);
      case 'checkModel':
        return void (await this.ensureModel(String(m.model)));
      case 'useModel':
        await this.saveOptions({ ...this.options(), model: String(m.model) });
        return this.showHome();
      case 'checkSetup':
        return this.postSetup();
      case 'installAll':
        return this.installAll();
      case 'uploadLesson':
        return this.uploadLesson();
      case 'openLessonFile':
        return this.openLessonFile();
      case 'openVideoFile':
        return this.openVideoFile();
      case 'trySample': {
        const file = m.sample === 'concepts' ? 'sample-concepts.json' : 'sample-todo.json';
        const text = await readFile(vscode.Uri.joinPath(this.context.extensionUri, 'fixtures', 'lessons', file).fsPath, 'utf8');
        return this.showIntro({ lesson: readLesson(JSON.parse(text)), pending: [] });
      }
      case 'continue': {
        const entry = await this.known(m.path);
        if (!entry) return;
        const opened = await openLessonPath(entry.path).catch(() => undefined);
        if (!opened) return void vscode.window.showErrorMessage('That lesson folder couldn’t be opened.');
        if (opened.progress) return this.resume(entry.path, opened.lesson, opened.progress);
        // A duplicate without progress holds only its lesson, so Start uses its folder; otherwise Start makes a new one.
        if (await isUnstarted(entry.path)) return this.showIntro({ lesson: opened.lesson, folder: entry.path, pending: [] });
        return this.showIntro({ lesson: opened.lesson, note: NEW_FOLDER_NOTE, pending: [] });
      }
      case 'repeat': {
        const entry = await this.known(m.path);
        const opened = entry && (await openLessonPath(entry.path).catch(() => undefined));
        if (opened) return this.repeat(entry.path, opened.lesson);
        return;
      }
      case 'removeFromList': {
        const entry = await this.known(m.path);
        if (entry) await this.index.hide(entry.path);
        return this.showHome();
      }
      case 'delete':
        return this.deleteLesson(m.path);
      case 'rename':
        return this.renameLesson(m.path, m.title);
      case 'duplicate':
        return this.duplicateLesson(m.path);
      case 'showFolder': {
        const entry = await this.known(m.path);
        if (entry) void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(entry.path));
        return;
      }
      case 'openFolder': {
        const folder = m.path ? (await this.known(m.path))?.path : this.session?.folder;
        if (folder) void vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: true });
        return;
      }
      case 'openInBrowser':
        return this.openInBrowser(m.path);
      case 'cancel':
        // With nothing building, Cancel still leaves the Building screen.
        if (this.running) this.running.controller.abort();
        else await this.goHome();
        return;
      case 'useBest':
        this.running?.stopRetries.abort();
        return;
      case 'retry':
        if (!this.lastBuild) return this.showHome();
        if (!(await this.readyToBuild(true))) return;
        return this.runBuild(this.lastBuild);
      case 'rebuild': {
        const lesson = this.session?.lesson;
        if (lesson?.source.kind !== 'youtube') return;
        if (!(await this.readyToBuild(true))) return;
        const options = { ...this.options(), request: cleanRequest(lesson.request) }; // the lesson's own request, not the one in Home's box
        return this.start({ kind: 'youtube', videoId: lesson.source.videoId }, options, { fresh: true, useAudio: !!m.useAudio, skipPopup: true });
      }
      case 'start':
        return this.startLesson(!!m.skipping, String(m.projectId), m.settings);
      case 'saveProgress':
        return this.saveProgress(m.progress);
      case 'saveExit':
        await this.saveProgress(m.progress);
        return this.goHome();
      case 'showPreview':
        return this.showPreview(true);
      case 'closePreview':
        return PreviewPanel.close();
      case 'openVideo': {
        // The video beside VS Code, or in an ordinary browser tab where that doesn't work.
        const videoId = this.session && lessonVideoId(this.session.lesson);
        if (!videoId) return;
        const seconds = Math.max(0, Number(m.seconds) || 0);
        const width = await this.video.show(videoId, seconds);
        if (width === undefined) void vscode.env.openExternal(vscode.Uri.parse(watchUrl(videoId, seconds)));
        else if (width && width < NARROW) await this.makeRoom();
        return;
      }
      case 'dialogAnswer': {
        const waiting = this.dialogs.get(m.id);
        this.dialogs.delete(m.id);
        waiting?.resolve(String(m.choice), typeof m.checked === 'boolean' ? m.checked : undefined);
        return;
      }
      case 'checkAnswer':
        return this.checkAnswer(Number(m.requestId), Number(m.stepId), String(m.answer ?? ''));
    }
  }

  /** Has Claude check a short answer and sends the verdict back to the question that asked. */
  private async checkAnswer(requestId: number, stepId: number, answer: string): Promise<void> {
    const s = this.session;
    const project = s?.progress && s.lesson.projects.find((p) => p.id === s.progress!.currentProject);
    const step = project?.steps.find((x) => x.id === stepId);
    const question = step?.question;
    if (!project || !step || question?.kind !== 'short') {
      return this.post({ type: 'answerChecked', requestId, right: false, feedback: 'This answer couldn’t be checked.', offline: 'the question wasn’t found' });
    }
    const verdict = await checkShortAnswer(
      { question, explanation: step.explanation, answer: answer.slice(0, 2000), language: question.language ?? project.languages[0] ?? 'javascript' },
      this.setting('verifyModel') || 'haiku',
      { claudePath: this.setting('claudePath') || 'claude', log: (l) => this.output.appendLine(l) },
    );
    this.output.appendLine(`Answer to question ${stepId}: ${verdict.right ? 'right' : 'wrong'}${verdict.offline ? ` (checked on this computer: ${verdict.offline})` : ''}.`);
    this.post({ type: 'answerChecked', requestId, ...verdict });
  }

  // ---- Home ----

  /** Leaves the current screen for Home; a lesson still building is cancelled unless mini lessons are building in the background. */
  private async goHome(): Promise<void> {
    if (this.running && !this.running.shown) this.running.controller.abort();
    this.session = undefined;
    PreviewPanel.close();
    await this.showHome();
  }

  /** Sends Home's data: build options and the lesson folders, split into unfinished and completed. */
  private async showHome(url?: string, scrollTo?: 'continue'): Promise<void> {
    const root = await this.root();
    const entries = (await this.index.list(root)).filter((e) => !e.hidden);
    const card = ({ lessonId: _l, sourceKey: _s, hidden: _h, ...c }: IndexEntry) => c;
    const data: HomeData = {
      options: this.options(),
      active: entries.filter((e) => e.status === 'active').map(card),
      completed: entries.filter((e) => e.status === 'completed').map(card),
      projectsFolder: root,
      checkedModels: Object.fromEntries(this.checkedModels),
    };
    this.panel().setTitle('Learn to Code!');
    this.post({ type: 'home', data, url, scrollTo });
    if (this.installState) this.post({ type: 'install', state: this.installState });
    if (!this.setupReady) void this.postSetup();
  }

  /** Checks the programs that building needs and sends the results to Home; a check already running is shared. */
  private postSetup(): Promise<void> {
    this.setupCheck ??= (async () => {
      try {
        await refreshPath(); // finds programs installed since VS Code started, by Install all or by hand
        const items = await checkSetup(this.tools());
        this.setupItems = items;
        this.setupReady = !missingSetup(items).length;
        this.post({ type: 'setup', items });
        if (this.setupReady && this.installState && !this.installState.running) this.setInstallState(undefined); // an old error
      } finally {
        this.setupCheck = undefined;
      }
    })();
    return this.setupCheck;
  }

  /**
   * True if every program building needs is ready. Otherwise says so, and shows Home with its
   * setup when `showHome` is set (for builds started away from Home).
   */
  private async readyToBuild(showHome: boolean): Promise<boolean> {
    if (!this.setupReady) await this.postSetup();
    if (this.setupReady) return true;
    void vscode.window.showWarningMessage(`${NOT_READY}. See Setup on Learn to Code’s Home.`);
    if (showHome) await this.openHome();
    return false;
  }

  /**
   * Install all: asks first, then runs resources/install.ps1 in a terminal with the steps for
   * what's missing, and follows its progress file until it ends.
   */
  private async installAll(): Promise<void> {
    if (this.installing) return void this.installing.terminal.show();
    await this.postSetup();
    const steps = installSteps(this.setupItems);
    if (!steps.length) return;
    const choice = await this.ask({
      id: 'install-all',
      title: 'Install what’s missing?',
      body: 'A terminal opens in VS Code and installs these into your Windows account, one after the other. Administrator rights aren’t needed. Keep VS Code open until it’s done.',
      items: steps.map((s) => ({ title: INSTALL_STEPS[s].label, detail: INSTALL_STEPS[s].detail })),
      choices: [
        { id: 'install', label: 'Install', primary: true },
        { id: 'cancel', label: 'Cancel' },
      ],
      dismiss: 'cancel',
    });
    if (choice !== 'install' || this.installing) return;
    const folder = await mkdtemp(path.join(tmpdir(), 'learn-to-code-install-'));
    const progress = path.join(folder, 'progress.txt');
    await writeFile(progress, '');
    const script = vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'install.ps1').fsPath;
    this.installTerminal?.dispose(); // one left open by a failed run, waiting for Enter
    const terminal = vscode.window.createTerminal({
      name: 'Learn to Code: Install all',
      shellPath: powershellPath(),
      shellArgs: scriptArgs(script, steps, progress, process.env.LEARN_TO_CODE_INSTALL_DRY_RUN),
    });
    const installing: Installing = {
      terminal,
      folder,
      steps,
      timer: setInterval(() => void this.followInstall(installing, false), 500),
      closed: vscode.window.onDidCloseTerminal((t) => {
        if (t === terminal) void this.followInstall(installing, true);
      }),
    };
    this.installing = installing;
    this.installTerminal = terminal;
    this.output.appendLine(`Install all: ${steps.join(', ')}`);
    this.setInstallState({ steps: steps.map((s) => INSTALL_STEPS[s].label), done: 0, running: true });
    terminal.show();
  }

  /** Reads Install all's progress file and shows it on Home; when the script ends or its terminal closes, checks the setup again. */
  private async followInstall(installing: Installing, closed: boolean): Promise<void> {
    if (this.installing !== installing) return;
    const p = readProgress(await readFile(path.join(installing.folder, 'progress.txt'), 'utf8').catch(() => ''));
    if (this.installing !== installing) return; // the other caller finished it meanwhile
    const steps = installing.steps.map((s) => INSTALL_STEPS[s].label);
    const started = p.done.length > 0 || !!p.running || !!p.failed;
    let error: string | undefined;
    if (p.failed) {
      const step = INSTALL_STEPS[p.failed.step as InstallStep]?.label ?? 'the start';
      error = `Install all stopped at ${step}: ${p.failed.why} You can run the commands below by hand, then click Check again.`;
    } else if (closed && !p.ended) {
      error =
        started || installing.terminal.exitStatus?.reason === vscode.TerminalExitReason.User
          ? 'Install all’s terminal was closed before it finished. Click Install all to go on.'
          : 'Install all couldn’t start: PowerShell didn’t run its script. An administrator or an antivirus may have turned scripts off on this PC. You can paste the commands below into PowerShell instead.';
    }
    if (!p.ended && !error) return this.setInstallState({ steps, done: p.done.length, running: true });
    clearInterval(installing.timer);
    installing.closed.dispose();
    this.installing = undefined;
    this.output.appendLine(`Install all: ${error ?? 'done'}`);
    void rm(installing.folder, { recursive: true, force: true }).catch(() => undefined);
    this.setInstallState(error ? { steps, done: p.done.length, running: false, error } : undefined);
    await this.setupCheck; // a check that started before the end (Check again) can't see the last steps
    await this.postSetup();
    if (error) return;
    // Installed, but not found: running the same steps again wouldn't help.
    const left = missingSetup(this.setupItems).filter((i) => i.steps?.some((s) => installing.steps.includes(s)));
    if (left.length) {
      error = `Install all finished, but these still aren’t ready: ${left.map((i) => i.name).join(', ')}. Restart VS Code, then click Check again.`;
      this.output.appendLine(`Install all: ${error}`);
      this.setInstallState({ steps, done: p.done.length, running: false, error });
    }
  }

  /** Keeps what Setup shows about Install all, and sends it to Home. */
  private setInstallState(state: InstallState | undefined): void {
    this.installState = state;
    this.post({ type: 'install', state });
  }

  /** The programs to build with, from the settings. */
  private tools(): Tools {
    return {
      claudePath: this.setting('claudePath') || 'claude',
      agentReachPath: this.setting('agentReachPath') || 'agent-reach',
      ytDlpPath: this.setting('ytDlpPath'),
      ffmpegPath: this.setting('ffmpegPath'),
      whisperPath: this.setting('whisperPath'),
      whisperModel: this.setting('whisperModel'),
      ytDlpConfigDir: vscode.Uri.joinPath(this.context.globalStorageUri, 'yt-dlp-config').fsPath,
    };
  }

  /** Asks before moving a lesson folder to the Recycle Bin, then drops it from Home's lists. */
  private async deleteLesson(folder: string): Promise<void> {
    const entry = await this.known(folder);
    if (!entry) return;
    try {
      await checkDeletable(entry.path, await this.root());
    } catch (e) {
      return void this.ask({ id: 'delete-error', title: `Couldn’t delete “${entry.title}”.`, body: (e as Error).message, choices: [{ id: 'ok', label: 'OK', primary: true }], dismiss: 'ok' });
    }
    const choice = await this.ask({
      id: 'delete',
      title: `Delete “${entry.title}”?`,
      body: 'The lesson’s folder, with your code and progress, goes to the Recycle Bin.',
      details: entry.path,
      choices: [
        { id: 'delete', label: 'Delete', danger: true },
        { id: 'cancel', label: 'Cancel' },
      ],
      dismiss: 'cancel',
    });
    if (choice !== 'delete') return;
    try {
      await this.trash(entry.path);
    } catch (e) {
      this.output.appendLine(`Couldn’t delete ${entry.path}: ${(e as Error).message}`);
      await this.showHome();
      return void this.ask({
        id: 'delete-error',
        title: `Couldn’t delete “${entry.title}”.`,
        body: 'Windows didn’t let Learn to Code move it to the Recycle Bin. Close any program or VS Code window using files from this folder, then try again.',
        details: (e as Error).message,
        choices: [{ id: 'ok', label: 'OK', primary: true }],
        dismiss: 'ok',
      });
    }
    await this.index.remove(entry.path);
    this.output.appendLine(`Moved ${entry.path} to the Recycle Bin.`);
    await this.showHome();
  }

  /**
   * Rename: the lesson's name in lesson.json, and its folder to match when Windows allows it. An
   * empty name brings back the one the lesson was generated with.
   */
  private async renameLesson(folder: string, raw: unknown): Promise<void> {
    const entry = await this.known(folder);
    const opened = entry && (await openLessonPath(entry.path).catch(() => undefined));
    if (!entry || !opened) return this.showHome();
    const generated = generatedTitle(opened.lesson, await this.cache.loadLesson(opened.lesson.id));
    const title = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || generated;
    if (title === opened.lesson.title) return this.showHome();
    const lesson = withTitle(opened.lesson, title, generated);
    let at = entry.path;
    for (;;) {
      const moved = await renameFolder(at, title);
      try {
        await saveLessonFile(moved.folder, lesson);
      } catch (e) {
        this.output.appendLine(`Couldn’t rename ${at}: ${(e as Error).message}`);
        await this.showHome();
        return void this.ask({ id: 'rename-error', title: `Couldn’t rename “${entry.title}”.`, body: (e as Error).message, choices: [{ id: 'ok', label: 'OK', primary: true }], dismiss: 'ok' });
      }
      await this.index.remove(at);
      await this.index.upsert({ ...indexEntry(moved.folder, lesson, opened.progress), hidden: entry.hidden, lastOpenedAt: entry.lastOpenedAt });
      this.output.appendLine(moved.folder === at ? `Renamed “${entry.title}” to “${title}” in ${at}.` : `Renamed “${entry.title}” to “${title}”, and its folder to ${moved.folder}.`);
      at = moved.folder;
      await this.showHome();
      if (!moved.error) return;
      this.output.appendLine(`Couldn’t rename the folder ${at}: ${moved.error}`);
      const choice = await this.ask({
        id: 'rename-error',
        title: `Renamed to “${title}”, but its folder kept its old name.`,
        body: 'Windows didn’t let Learn to Code rename the folder. A file in it may be open in another program or VS Code window, or OneDrive may be syncing it. Close those, then try again.',
        details: `${at}\n\n${moved.error}`,
        choices: [
          { id: 'retry', label: 'Try Again', primary: true },
          { id: 'ok', label: 'OK' },
        ],
        dismiss: 'ok',
      });
      if (choice !== 'retry') return;
    }
  }

  /** Duplicate: asks whether to include progress (ticked to start with), then copies the folder as "Name (copy)". */
  private async duplicateLesson(folder: string): Promise<void> {
    const entry = await this.known(folder);
    const opened = entry && (await openLessonPath(entry.path).catch(() => undefined));
    if (!entry || !opened) return;
    const root = await this.root();
    const title = copyTitle(entry.title, (await this.index.list(root)).map((e) => e.title));
    const answer = await this.askWithCheckbox({
      id: 'duplicate',
      title: `Duplicate “${entry.title}”?`,
      body: `The copy, “${title}”, gets a folder of its own. Without your progress, it starts again from step 1.`,
      checkbox: { label: 'Include my progress', checked: true },
      choices: [
        { id: 'duplicate', label: 'Duplicate', primary: true },
        { id: 'cancel', label: 'Cancel' },
      ],
      dismiss: 'cancel',
    });
    if (answer.choice !== 'duplicate') return;
    const withProgress = answer.checked && !!opened.progress;
    const lesson = withTitle(opened.lesson, title, generatedTitle(opened.lesson, await this.cache.loadLesson(opened.lesson.id)));
    try {
      const target = await duplicateFolder(entry.path, root, lesson, withProgress);
      // Listed first, so the new copy is easy to find.
      await this.index.upsert({ ...indexEntry(target, lesson, withProgress ? opened.progress : undefined), lastOpenedAt: new Date().toISOString() });
      this.output.appendLine(`Duplicated ${entry.path} as ${target}${withProgress ? ', with its progress' : ', without progress'}.`);
    } catch (e) {
      this.output.appendLine(`Couldn’t duplicate ${entry.path}: ${(e as Error).message}`);
      await this.showHome();
      return void this.ask({ id: 'duplicate-error', title: `Couldn’t duplicate “${entry.title}”.`, body: (e as Error).message, choices: [{ id: 'ok', label: 'OK', primary: true }], dismiss: 'ok' });
    }
    await this.showHome();
  }

  /**
   * Repeat for a finished lesson: Make a Copy starts again in a new folder; Start Over asks
   * "Are you sure?", then restarts in the same folder, which is emptied when the learner presses Start.
   */
  private async repeat(folder: string, lesson: Lesson): Promise<void> {
    const choice = await this.ask({
      id: 'repeat',
      title: `Repeat “${lesson.title}”?`,
      items: [
        { title: 'Make a Copy:', detail: 'keeps your finished project and starts the lesson again in a new folder.' },
        { title: 'Start Over:', detail: 'erases this folder’s code and progress, and starts again from step 1.' },
      ],
      choices: [
        { id: 'copy', label: 'Make a Copy', primary: true },
        { id: 'over', label: 'Start Over' },
        { id: 'cancel', label: 'Cancel' },
      ],
      dismiss: 'cancel',
    });
    if (choice === 'copy') return this.showIntro({ lesson, pending: [] }); // a new folder is made at Start
    if (choice !== 'over') return;
    const sure = await this.ask({
      id: 'repeat-sure',
      title: 'Are you sure?',
      body: `Your progress in “${lesson.title}” will be reset, and the code in its folder will be moved to the Recycle Bin.`,
      choices: [
        { id: 'yes', label: 'Yes, Start Over', danger: true },
        { id: 'cancel', label: 'Cancel' },
      ],
      dismiss: 'cancel',
    });
    if (sure !== 'yes') return;
    this.showIntro({ lesson, folder, reset: true, note: 'Pressing Start moves this folder’s code to the Recycle Bin and starts the lesson over from step 1.', pending: [] });
  }

  /** Moves a file or folder to the Recycle Bin. */
  private async trash(target: string): Promise<void> {
    await vscode.workspace.fs.delete(vscode.Uri.file(target), { recursive: true, useTrash: true });
  }

  /** Returns the build options: the lesson model from settings, the rest from Home's last choices. */
  private options(): BuildOptions {
    const saved = this.context.globalState.get<Partial<BuildOptions>>(OPTIONS_KEY) ?? {};
    const model = vscode.workspace.getConfiguration('learnToCode').get<string>('lessonModel') || 'opus';
    return {
      model,
      minimum: typeof saved.minimum === 'number' ? saved.minimum : null,
      screenCheck: saved.screenCheck ?? true,
      request: cleanRequest(saved.request),
      tries: validTries(saved.tries) ?? 2,
      hints: saved.hints ?? true,
    };
  }

  /** Returns the question settings chosen last: the next intro starts with them. */
  private questionSettings(): QuestionSettings {
    const { tries, hints } = this.options();
    return { tries, hints };
  }

  /** Saves Home's build options; the model also goes into the learnToCode.lessonModel setting. */
  private async saveOptions(o: BuildOptions): Promise<void> {
    const minimum = typeof o.minimum === 'number' && o.minimum >= 1 && o.minimum <= 100 ? Math.round(o.minimum) : null;
    await this.context.globalState.update(OPTIONS_KEY, { minimum, screenCheck: o.screenCheck !== false, request: cleanRequest(o.request), tries: validTries(o.tries) ?? 2, hints: o.hints !== false });
    const model = String(o.model || 'opus').trim();
    const cfg = vscode.workspace.getConfiguration('learnToCode');
    if (cfg.get<string>('lessonModel') !== model) await cfg.update('lessonModel', model, vscode.ConfigurationTarget.Global);
  }

  /** Returns the index entry for a folder the webview names, so it can only act on folders Learn to Code knows. */
  private async known(folder: string): Promise<IndexEntry | undefined> {
    return typeof folder === 'string' ? this.index.find(folder) : undefined;
  }

  // ---- Building ----

  /**
   * Starts a lesson for a link or a file: first the "already done" or "unfinished" popup if a folder exists for it,
   * then the model check (only when Claude is needed), then the build.
   */
  private async start(input: BuildInput, options: BuildOptions, extra: { fresh?: boolean; useAudio?: boolean; skipPopup?: boolean } = {}): Promise<void> {
    let key: string;
    try {
      key = input.kind === 'youtube' ? input.videoId : `file-${await fingerprintFile(input.path)}`;
    } catch (e) {
      return void vscode.window.showErrorMessage(withReason('Couldn’t read that video file.', e));
    }
    let fresh = !!extra.fresh;
    if (!extra.skipPopup) {
      const entries = (await this.index.list(await this.root())).filter((e) => !e.hidden && e.sourceKey === key);
      const unfinished = entries.find((e) => e.status === 'active');
      const done = entries.find((e) => e.status === 'completed');
      if (unfinished || done) {
        const entry = (unfinished ?? done)!;
        const body = options.request ? 'Your lesson request is only used if you choose Generate New Lesson.' : undefined;
        const choice = await this.ask(
          unfinished
            ? {
                id: 'unfinished',
                title: `You’re on step ${unfinished.step + 1} of ${unfinished.steps} in “${unfinished.title}”.`,
                body,
                choices: [
                  { id: 'continue', label: 'Continue', primary: true },
                  { id: 'over', label: 'Start over' },
                  { id: 'new', label: 'Generate New Lesson' },
                  { id: 'url', label: 'Type in New URL' },
                ],
                dismiss: 'url',
              }
            : {
                id: 'completed',
                title: `You’ve already completed “${entry.title}”.`,
                body,
                choices: [
                  { id: 'over', label: 'Repeat the Lesson', primary: true },
                  { id: 'new', label: 'Generate New Lesson' },
                  { id: 'url', label: 'Type in New URL' },
                ],
                dismiss: 'url',
              },
        );
        if (choice === 'url') return this.showHome('');
        if (choice === 'continue') return this.handle({ type: 'continue', path: entry.path });
        if (choice === 'over' && !unfinished) return this.handle({ type: 'repeat', path: entry.path }); // Make a Copy or Start Over
        if (choice === 'over') {
          // Start over on an unfinished lesson: same lesson, new folder at Start (the old folder is kept).
          const opened = await openLessonPath(entry.path).catch(() => undefined);
          if (opened) this.showIntro({ lesson: opened.lesson, pending: [] });
          return;
        }
        fresh = true;
      }
    }
    const needsClaude = fresh || !(await this.cache.latestLessonFor(key, options.request));
    if (needsClaude && !(await this.ensureModel(options.model))) return;
    await this.runBuild({ input, model: options.model, minimum: options.minimum ?? undefined, screenCheck: options.screenCheck, useAudio: extra.useAudio, fresh, request: options.request || undefined });
  }

  /** Checks a model once per session; on failure shows the model error screen and returns false. */
  private async ensureModel(model: string): Promise<boolean> {
    if (this.checkedModels.has(model)) {
      this.post({ type: 'modelChecked', model, fullName: this.checkedModels.get(model)! });
      return true;
    }
    try {
      const { fullName, maxOutputTokens } = await checkModel(model, { claudePath: this.setting('claudePath') || 'claude', log: (l) => this.output.appendLine(l) });
      this.output.appendLine(`Model check: ${model} → ${fullName}${maxOutputTokens ? `, up to ${maxOutputTokens} output tokens` : ''}.`);
      this.checkedModels.set(model, fullName);
      this.lastGoodModel = model;
      this.post({ type: 'modelChecked', model, fullName });
      return true;
    } catch (e) {
      const reason = e instanceof UserError ? e.message : `Claude Code failed: ${(e as Error).message}`;
      this.output.appendLine(`Model check failed for ${model}: ${reason}`);
      const fallback = this.lastGoodModel !== model ? this.lastGoodModel : model === 'sonnet' ? undefined : 'sonnet';
      this.post({ type: 'modelError', model, reason, fallback });
      return false;
    }
  }

  /** Runs the pipeline, streaming status and popups to the panel, then shows the lesson's intro or a friendly error. */
  private async runBuild(req: BuildRequest): Promise<void> {
    this.running?.controller.abort();
    const run: Running = { controller: new AbortController(), stopRetries: new AbortController(), req, shown: false };
    this.running = run;
    this.lastBuild = req;
    this.session = undefined;
    this.panel().setTitle('Learn to Code!');
    const what = req.input.kind === 'youtube' ? watchUrl(req.input.videoId) : req.input.path;
    this.output.appendLine(`\n${new Date().toISOString()} Building a lesson for ${what} (${req.model}${req.minimum ? `, minimum ${req.minimum}%` : ''}${req.screenCheck ? ', screen check' : ''})`);
    const cfg = vscode.workspace.getConfiguration('learnToCode');
    try {
      const lesson = await buildLesson(req, {
        cache: this.cache,
        tools: this.tools(),
        verifyModel: cfg.get<string>('verifyModel') || 'haiku',
        screenModel: cfg.get<string>('screenModel') || 'haiku',
        signal: run.controller.signal,
        stopRetries: run.stopRetries.signal,
        log: (line) => this.output.appendLine(line),
        status: (status) => this.running === run && this.status.push(status),
        ask: (dialog) => (this.running === run ? this.ask(dialog) : Promise.resolve(dialog.dismiss)),
        closeDialog: (id) => this.closeDialog(id),
        onPartial: (partial, pending) => {
          if (this.running !== run) return;
          if (!run.shown) {
            run.shown = true;
            void this.clearRequest(req);
            this.showIntro({ lesson: partial, pending });
          } else void this.updateLesson(partial, pending);
        },
      });
      if (this.running !== run) return;
      this.status.flush();
      this.status.cancel();
      await this.clearRequest(req);
      if (run.shown) await this.updateLesson(lesson, []); // on screen, or saved into its folders
      else this.showIntro({ lesson, pending: [] });
    } catch (e) {
      if (this.running !== run) return; // replaced by a newer request
      // A status queued just before the failure would otherwise arrive after the error and bring back Building.
      this.status.cancel();
      this.output.appendLine(`Error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      if (run.shown) {
        // Mini lessons were already playable; keep them and say the rest didn't build.
        if (!(e instanceof CancelledError)) void vscode.window.showWarningMessage(withReason('The remaining mini lessons couldn’t be built.', e));
        const shown = this.current();
        if (shown) await this.updateLesson(shown.lesson, []);
        return;
      }
      if (e instanceof CancelledError) return void (await this.showHome());
      this.post(errorMessage(e, req.model));
    } finally {
      if (this.running === run) this.running = undefined;
      this.closeAllDialogs();
    }
  }

  /** Empties Home's lesson request once a lesson was made with it, so it doesn't slip into the next video. */
  private async clearRequest(req: BuildRequest): Promise<void> {
    const options = this.options();
    if (req.request && options.request === req.request) await this.saveOptions({ ...options, request: '' });
  }

  // ---- Lessons, folders and progress ----

  /** Shows a lesson's intro (the learner picks Enable skipping and presses Start). */
  private showIntro(session: Session): void {
    this.session = session;
    this.panel().setTitle(session.lesson.title);
    this.post({ type: 'intro', lesson: session.lesson, note: session.note, pending: session.pending, settings: this.questionSettings() });
  }

  /** Replaces the lesson with a newer version (more mini lessons built), saving it into the folder if there is one. */
  private async updateLesson(newer: Lesson, pending: string[]): Promise<void> {
    if (!this.session || this.session.lesson.id !== newer.id) return this.syncLessonFolders(newer);
    const lesson = keepTitle(newer, this.session.lesson); // a renamed lesson keeps its name
    this.session.lesson = lesson;
    this.session.pending = pending;
    if (this.session.folder) await saveLessonFile(this.session.folder, lesson);
    this.post({ type: 'lessonUpdated', lesson, pending });
  }

  /** Saves a newer version of a lesson (more mini lessons built) into every folder made for it, when it isn't on screen. */
  private async syncLessonFolders(lesson: Lesson): Promise<void> {
    for (const entry of await this.index.list(await this.root())) {
      if (entry.lessonId !== lesson.id) continue;
      const opened = await openLessonPath(entry.path).catch(() => undefined);
      const own = opened ? keepTitle(lesson, opened.lesson) : lesson; // each folder keeps its own name (renamed, a copy)
      await saveLessonFile(entry.path, own);
      if (opened) await this.index.upsert({ ...indexEntry(entry.path, own, opened.progress), hidden: entry.hidden });
    }
  }

  /** Creates a new project folder (or reuses the session's) and starts the lesson with the intro's question settings. */
  private async startLesson(skipping: boolean, projectId: string, chosen: unknown): Promise<void> {
    const s = this.session;
    if (!s || !s.lesson.projects.some((p) => p.id === projectId)) return;
    const raw = (chosen ?? {}) as Partial<QuestionSettings>;
    const settings: QuestionSettings = { tries: validTries(raw.tries) ?? this.questionSettings().tries, hints: typeof raw.hints === 'boolean' ? raw.hints : this.questionSettings().hints };
    await this.saveOptions({ ...this.options(), ...settings }); // the next intro starts with these
    const now = new Date().toISOString();
    try {
      if (s.reset && s.folder) {
        await checkDeletable(s.folder, await this.root());
        await emptyFolder(s.folder, (target) => this.trash(target));
        for (const key of [...this.previewOpened]) if (key.startsWith(`${s.folder}|`)) this.previewOpened.delete(key);
        s.reset = false;
        this.output.appendLine(`Moved the code in ${s.folder} to the Recycle Bin to start over.`);
      }
      s.folder ??= await createFolder(await this.root(), s.lesson.title);
      s.progress = newProgress(s.lesson, skipping, projectId, now, settings);
      await saveLessonFile(s.folder, s.lesson);
      await this.persist(s);
    } catch (e) {
      const what = s.reset ? 'Couldn’t empty the project folder to start over.' : 'Couldn’t create the project folder.';
      return void vscode.window.showErrorMessage(withReason(what, e));
    }
    this.output.appendLine(`Started “${s.lesson.title}” in ${s.folder}${skipping ? ' with skipping on' : ''}.`);
    this.post({ type: 'lesson', lesson: s.lesson, progress: s.progress, pending: s.pending });
  }

  /** Opens a saved lesson at the learner's step. */
  private async resume(folder: string, lesson: Lesson, progress: Progress): Promise<void> {
    if (lessonComplete(lesson, progress)) {
      const choice = await this.ask({
        id: 'completed',
        title: `You’ve already completed “${lesson.title}”.`,
        choices: [{ id: 'over', label: 'Repeat the Lesson', primary: true }, { id: 'folder', label: 'Open folder' }, { id: 'home', label: 'Home' }],
        dismiss: 'home',
      });
      if (choice === 'over') return this.repeat(folder, lesson);
      if (choice === 'folder') void vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: true });
      return this.showHome();
    }
    const now = new Date().toISOString();
    const current = projectProgress(progress, progress.currentProject, now);
    progress.projects[progress.currentProject] = { ...current, lastOpenedAt: now };
    this.session = { lesson, folder, progress, pending: [] };
    await this.persist(this.session);
    this.panel().setTitle(lesson.title);
    this.post({ type: 'lesson', lesson, progress, pending: [] });
    await this.showPreview(false);
  }

  /** Validates progress from the webview, saves it with the code files, updates Home's index and the preview. */
  private async saveProgress(raw: unknown): Promise<void> {
    const s = this.session;
    const parsed = ProgressSchema.safeParse(raw);
    if (!s?.folder || !parsed.success || parsed.data.lessonId !== s.lesson.id) return;
    const progress = parsed.data;
    if (!s.lesson.projects.some((p) => p.id === progress.currentProject)) return;
    if (s.progress) Object.assign(progress, { skipping: s.progress.skipping, tries: s.progress.tries, hints: s.progress.hints }); // fixed after Start
    s.progress = progress;
    try {
      await this.persist(s);
    } catch (e) {
      return void vscode.window.showErrorMessage(withReason('Couldn’t save your progress.', e));
    }
    await this.showPreview(false);
  }

  /** Writes progress.json and the code files, and updates the folder's index entry, after any save that's still running. */
  private persist(s: Session): Promise<void> {
    const save = async () => {
      if (!s.folder || !s.progress) return;
      await saveProgress(s.folder, s.lesson, s.progress);
      await this.index.upsert(indexEntry(s.folder, s.lesson, s.progress));
    };
    const saved = this.saving.then(save);
    this.saving = saved.catch(() => undefined);
    return saved;
  }

  /**
   * Opens or refreshes the preview. Asked for (Show preview): always opens. Otherwise it opens by itself once per
   * project after its first visible step (not while the video leaves no room), and refreshes if it's already open.
   */
  private async showPreview(asked: boolean): Promise<void> {
    const s = this.session;
    if (!s?.folder || !s.progress) return;
    const project = s.lesson.projects.find((p) => p.id === s.progress!.currentProject);
    const at = project && s.progress.projects[project.id];
    if (!project || !at || !mainHtmlFile(project.files)) return;
    const key = `${s.folder}|${project.id}`;
    const title = s.lesson.projects.length > 1 ? project.title : s.lesson.title;
    if (asked || (!this.narrow && !this.previewOpened.has(key) && pastFirstVisible(project, at.index))) {
      this.previewOpened.add(key);
      await PreviewPanel.show(s.folder, project, title, at.index);
    } else await PreviewPanel.refresh(s.folder, project, at.index);
  }

  /** Fits the lesson into a VS Code window that's half a screen wide: closes the side bars, and the preview until it's asked for. */
  private async makeRoom(): Promise<void> {
    this.narrow = true;
    if (PreviewPanel.isOpen) this.previewWas = this.session?.folder;
    PreviewPanel.close();
    await vscode.commands.executeCommand('workbench.action.closeSidebar');
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
  }

  /** After the video is closed, shows the preview beside the lesson again if VS Code got its old size back. */
  private videoClosed(restored: boolean): void {
    const reopen = this.previewWas !== undefined && this.previewWas === this.session?.folder;
    const wider = this.narrow && restored;
    this.narrow = false;
    this.previewWas = undefined;
    if (wider && PreviewPanel.isOpen) void movePreview('beside');
    else if (wider && reopen) void this.showPreview(true);
  }

  /** Opens a project's page in the default browser: a folder from Home, or the current lesson's project. */
  private async openInBrowser(folderFromHome?: string): Promise<void> {
    let folder = this.session?.folder;
    let lesson = this.session?.lesson;
    let projectId = this.session?.progress?.currentProject;
    if (folderFromHome) {
      const entry = await this.known(folderFromHome);
      const opened = entry && (await openLessonPath(entry.path).catch(() => undefined));
      if (!opened) return;
      [folder, lesson, projectId] = [entry.path, opened.lesson, opened.progress?.currentProject];
    }
    if (!folder || !lesson) return;
    const project = lesson.projects.find((p) => p.id === projectId && mainHtmlFile(p.files)) ?? lesson.projects.find((p) => mainHtmlFile(p.files));
    if (!project) return;
    const file = path.join(projectFolder(folder, project), ...mainHtmlFile(project.files)!.split('/'));
    if (await stat(file).catch(() => undefined)) void vscode.env.openExternal(vscode.Uri.file(file));
  }

  // ---- Popups ----

  /** Shows a popup in the panel and waits for the answer (the dialog's `dismiss` answer if the panel closes). */
  private async ask(dialog: Dialog): Promise<string> {
    return (await this.askWithCheckbox(dialog)).choice;
  }

  /** Shows a popup and waits for the answer and its tick box (as the popup started when it's closed without a choice). */
  private askWithCheckbox(dialog: Dialog): Promise<{ choice: string; checked: boolean }> {
    this.panel();
    return new Promise((resolve) => {
      this.dialogs.get(dialog.id)?.resolve(this.dialogs.get(dialog.id)!.dismiss);
      this.dialogs.set(dialog.id, { resolve: (choice, checked) => resolve({ choice, checked: checked ?? dialog.checkbox?.checked ?? false }), dismiss: dialog.dismiss });
      this.post({ type: 'dialog', dialog });
    });
  }

  /** Closes a popup that's no longer needed. */
  private closeDialog(id: string): void {
    const waiting = this.dialogs.get(id);
    this.dialogs.delete(id);
    waiting?.resolve(waiting.dismiss);
    this.post({ type: 'closeDialog', id });
  }

  /** Answers every open popup with its dismiss answer. */
  private closeAllDialogs(): void {
    for (const id of [...this.dialogs.keys()]) if (!KEEP_OPEN.has(id)) this.closeDialog(id);
  }

  // ---- Helpers ----

  /** The lesson on screen (read through a method so TypeScript doesn't narrow it across awaits). */
  private current(): Session | undefined {
    return this.session;
  }

  /** Shows the panel, wiring its messages to this controller. */
  private panel(): LessonPanel {
    return LessonPanel.show(this.context.extensionUri, {
      onMessage: (m) => void this.handle(m).catch((e) => this.output.appendLine(`Error handling ${m?.type}: ${(e as Error).stack ?? e}`)),
      onDispose: () => {
        this.setupReady = false;
        this.running?.controller.abort();
        this.session = undefined;
        for (const id of [...this.dialogs.keys()]) this.closeDialog(id);
      },
    });
  }

  /** Sends a message to the panel if it's open. */
  private post(message: ToWebview): void {
    LessonPanel.open?.post(message);
  }

  /** Returns the folder new projects go in. */
  private root(): Promise<string> {
    return projectsRoot(this.setting('projectsFolder'));
  }

  /** Reads a learnToCode setting. */
  private setting(name: string): string | undefined {
    return vscode.workspace.getConfiguration('learnToCode').get<string>(name) || undefined;
  }
}

/** Returns a newer version of a lesson under the name its folder has now, with the generated name kept if it was renamed. */
function keepTitle(newer: Lesson, current: Lesson): Lesson {
  return { ...newer, title: current.title, ...(current.originalTitle ? { originalTitle: current.originalTitle } : {}) };
}

/** Tidies a lesson request: no spaces around it, and at most MAX_REQUEST characters. */
function cleanRequest(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_REQUEST) : '';
}

/** Returns a valid number of tries (a whole number from 1 to 99, or 'unlimited'), or undefined. */
function validTries(value: unknown): number | 'unlimited' | undefined {
  if (value === 'unlimited') return value;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 99 ? value : undefined;
}

/** Returns true once the learner has passed the project's first visible step. */
function pastFirstVisible(project: Project, index: number): boolean {
  if (project.firstVisibleStep === undefined) return false;
  const at = project.steps.findIndex((s) => s.id === project.firstVisibleStep);
  return at >= 0 && index > at;
}

/** Moves the preview under the lesson, or back beside it, unless the learner has other editors open next to them. */
async function movePreview(to: 'under' | 'beside'): Promise<void> {
  const groups = vscode.window.tabGroups;
  for (let i = 0; i < 20 && groups.all.length < 2; i++) await new Promise((done) => setTimeout(done, 50)); // it may still be opening
  if (groups.all.length !== 2) return;
  await vscode.commands.executeCommand('vscode.setEditorLayout', { orientation: to === 'under' ? 1 : 0, groups: [{}, {}] });
}

/** Adds an error's message to a notification's text, without the links that notifications make of [text](command:…). */
function withReason(text: string, e: unknown): string {
  return `${text} ${e instanceof Error ? e.message.replace(/\]\(/g, '] (') : ''}`;
}

/** Turns a build failure into the error screen's message and buttons. */
function errorMessage(e: unknown, model: string): ToWebview {
  if (e instanceof ClaudeError && e.kind === 'limit') {
    const when = e.resetsAt ? ` It resets at ${new Date(e.resetsAt * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : '';
    return { type: 'error', title: 'Usage limit reached', message: `${e.message}${when}`, actions: ['home'] };
  }
  if (e instanceof ClaudeError && e.kind === 'model') return { type: 'modelError', model, reason: e.message, fallback: model === 'sonnet' ? undefined : 'sonnet' };
  const actions: ErrorAction[] = e instanceof YouTubeError ? ['retry', 'videoFile', 'home'] : ['retry', 'home'];
  if (e instanceof UserError) return { type: 'error', message: e.message, actions };
  const message = `Something went wrong: ${e instanceof Error ? e.message : String(e)} (details are in the “Learn to Code!” output panel).`;
  return { type: 'error', message, details: e instanceof Error ? e.stack : undefined, actions };
}

