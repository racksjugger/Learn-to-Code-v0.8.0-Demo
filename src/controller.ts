// Ties the panel to everything else: Home, the popups, building, project folders and progress,
// the preview, and opening lessons and video files.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { mainLanguage } from '../shared/languages';
import { LessonFileError, readLesson, type Lesson, type Project } from '../shared/lesson';
import {
  lessonVideoId,
  MAX_REQUEST,
  missingSetup,
  NOT_READY,
  resetTime,
  THEMES,
  validTheme,
  type BuildOptions,
  type BuildStatus,
  type Dialog,
  type ErrorAction,
  type FromWebview,
  type HomeData,
  type InstallState,
  type InstallStep,
  type SetupItem,
  type Theme,
  type ToWebview,
} from '../shared/messages';
import { lessonComplete, newProgress, projectProgress, toSkipped, type Progress, type QuestionSettings } from '../shared/progress';
import { parseVideoId, watchUrl } from '../shared/videoId';
import { mainHtmlFile } from '../shared/visible';
import { checkShortAnswer } from './answerCheck';
import { checkModel, ClaudeError } from './claude/client';
import { INSTALL_STEPS, installSteps, refreshPath } from './install';
import { Installer } from './installer';
import { LessonPanel } from './panel';
import { buildLesson, type BuildInput, type BuildRequest } from './pipeline';
import type { Tools } from './pipeline/evidence';
import { PreviewPanel } from './preview';
import { CancelledError, UserError } from './proc';
import { Programs } from './programs';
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

// pending: the names of mini lessons that are still being built; reset: Start Over on a finished lesson, whose folder is
// emptied when the learner presses Start; starting: Start was pressed, and its folder is being made.
type Session = { lesson: Lesson; folder?: string; progress?: Progress; note?: string; pending?: string[]; reset?: boolean; starting?: boolean };
// shown: a mini lesson is ready, so the others go on building in the background; latest: that lesson, as far as it's built.
type Running = { controller: AbortController; stopRetries: AbortController; shown: boolean; latest?: { lesson: Lesson; pending: string[] } };
type Waiting = { dialog: Dialog; resolve: (choice: string, checked?: boolean) => void };

const OPTIONS_KEY = 'learnToCode.buildOptions';
const NARROW = 1000; // in a VS Code window under this many pixels wide, a lesson and its preview don't fit side by side
const NEW_FOLDER_NOTE = 'Your saved progress couldn’t be read, so the lesson starts from the beginning in a new folder (your old folder isn’t changed).';

/** Runs Learn to Code inside VS Code: one controller per window. */
export class Controller {
  private readonly cache: Cache;
  private readonly index: ProjectIndex;
  private running: Running | undefined;
  private lastBuild: BuildRequest | undefined;
  private session: Session | undefined;
  private screen: (() => ToWebview) | undefined; // makes the message for what's on screen; undefined for Home
  private background: ToWebview | undefined; // the last status of mini lessons that are building in the background
  private visit = 0; // goes up whenever the learner goes somewhere, so that something slow can tell it's too late
  private readonly dialogs = new Map<string, Waiting>();
  private readonly checkedModels = new Map<string, string>(); // the full names of the models that can be used
  private readonly modelChecks = new Map<string, Promise<void>>(); // done or running
  private lastGoodModel = 'sonnet';
  private readonly unsaved = new Map<string, string>(); // settings chosen here that aren't in VS Code's settings yet
  private readonly previewOpened = new Set<string>();
  private savingSetting: Promise<unknown> = Promise.resolve(); // the last change of VS Code's settings, which waits for the ones before it
  private readonly renamed = new Map<string, string>(); // where folders renamed here are now, by their old path
  private saving: Promise<unknown> = Promise.resolve(); // the last save, which waits for the ones before it
  private pipeline: Promise<unknown> = Promise.resolve(); // the last build, which takes a moment to clean up when it's stopped
  private readonly status = new Throttle<BuildStatus>(200, (status) => this.showStatus(status));
  private readonly video: VideoWindow;
  private setupReady = false; // everything needed was found, so Home needn't check again until the panel is reopened
  private setupCheck: Promise<void> | undefined; // the setup check that's running
  private setupItems: SetupItem[] = []; // its last results
  private readonly installer: Installer; // for Install all and languages
  private installState: InstallState | undefined; // what Setup shows about Install all
  private readonly programs: Programs; // the languages of lessons, and Run
  private narrow = false; // VS Code has half a screen, beside the video
  private previewWas: string | undefined; // the lesson folder whose preview was closed for that

  /** Creates the controller with the extension's storage. */
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
  ) {
    this.cache = new Cache(vscode.Uri.joinPath(context.globalStorageUri, 'cache').fsPath);
    this.index = new ProjectIndex(vscode.Uri.joinPath(context.globalStorageUri, 'projects.json').fsPath);
    PreviewPanel.icon = vscode.Uri.joinPath(context.extensionUri, 'resources', 'icon.png');
    PreviewPanel.onOpenChange = (open) => {
      this.post({ type: 'preview', open });
      if (open && this.narrow) void movePreview('under');
    };
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('learnToCode.theme') && this.showTheme(this.theme)));
    PreviewPanel.setTheme(this.theme);
    const script = (name: string) => vscode.Uri.joinPath(context.extensionUri, 'resources', name).fsPath;
    const log = (line: string) => this.output.appendLine(line);
    this.video = new VideoWindow(() => startScript(script('video-window.ps1')), (restored) => this.videoClosed(restored), log);
    this.installer = new Installer(script('install.ps1'), log);
    this.programs = new Programs({ state: context.globalState, cache: this.cache, installer: this.installer, tools: () => this.tools(), ask: (dialog, signal) => this.ask(dialog, signal), log });
  }

  /** Stops a lesson that's still being built, and waits until that's done and progress is saved. */
  async dispose(): Promise<void> {
    this.stopBuild();
    await Promise.all([this.saving, this.pipeline]);
  }

  // ---- Entry points (commands and the status bar) ----

  /** Opens the panel on Home; a lesson that's still being built stays on screen, so that a command doesn't cancel it. */
  async openHome(scrollTo?: 'continue'): Promise<void> {
    this.panel();
    if (!this.building) await this.showHome({ scrollTo });
  }

  /** Shows the panel where it was if it's open (so a lesson isn't left), or opens it on Home: for the Activity Bar and startup. */
  async revealOrOpenHome(): Promise<void> {
    if (LessonPanel.open) return void this.panel();
    await this.openHome();
  }

  /** Open Lesson: shows Home scrolled to Continue Lesson, where Upload Lesson is. */
  async openLesson(): Promise<void> {
    await this.openHome('continue');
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
    const left = this.going();
    try {
      const opened = await openLessonPath(target);
      if (opened.folder && opened.progress) {
        await checkOwnFolder(opened.folder, await this.root());
        await this.index.upsert(indexEntry(opened.folder, opened.lesson, opened.progress)); // listed again, even if it was removed
        if (!left()) await this.resume(opened.folder, opened.lesson, opened.progress);
        return;
      }
      // Without readable progress, Start makes a new folder, so code in the old one is never removed.
      if (!left()) this.showIntro({ lesson: opened.lesson, note: opened.note && NEW_FOLDER_NOTE });
    } catch (e) {
      this.openError(e);
    }
  }

  /** Says in a popup why a lesson can't be opened. */
  private openError(e: unknown): void {
    const details = e instanceof LessonFileError ? e.details : undefined;
    void this.ask({ id: 'open-error', title: e instanceof Error ? e.message : String(e), details, choices: [{ id: 'ok', label: 'OK', primary: true }], dismiss: 'ok' });
  }

  /** Change Theme: asks for the colors of Learn to Code's screens. They can be chosen on Home too. */
  async changeTheme(): Promise<void> {
    const themes = Object.entries(THEMES).map(([id, label]) => ({ id, label, description: id === this.theme ? 'current' : undefined }));
    const picked = await vscode.window.showQuickPick(themes, { title: 'Learn to Code!: Change Theme', placeHolder: 'Pick the colors of Learn to Code’s screens' });
    if (picked) await this.setTheme(picked.id);
  }

  /** Asks for a video file (and an optional YouTube link for credit), then builds a lesson from it. */
  async openVideoFile(): Promise<void> {
    if (this.building) {
      this.panel();
      return void vscode.window.showInformationMessage('Learn to Code! is still building a lesson. Cancel it first, or wait until it’s done.');
    }
    if (!(await this.readyToBuild())) return;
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

  // ---- What's on screen ----

  /** True while the Building screen is up: a lesson is being built, and no part of it can be started yet. */
  private get building(): boolean {
    return !!this.running && !this.running.shown;
  }

  /** Shows a screen; `screen` makes its message, now and whenever the panel has to be filled again. */
  private show(screen: () => ToWebview): void {
    this.visit++;
    this.screen = screen;
    this.post(screen());
  }

  /**
   * Leaves what's on screen, for a lesson if one is given: a lesson that's still being built is cancelled, unless one of
   * its mini lessons is ready, and the preview closes.
   */
  private leave(next?: Session): void {
    this.visit++;
    if (this.building) this.stopBuild();
    this.session = next;
    PreviewPanel.close();
  }

  /** Starts going somewhere that takes a moment. The function it returns says if the learner has gone elsewhere meanwhile. */
  private going(): () => boolean {
    const visit = ++this.visit;
    return () => visit !== this.visit;
  }

  /** Fills the panel: it asks when it has loaded, which it does again after Reload Webviews or a move to another window. */
  private async fillPanel(): Promise<void> {
    this.showTheme(this.theme); // its page still has the one that it was made with
    if (this.screen) this.post(this.screen());
    else await this.postHome();
    if (this.background) this.post(this.background);
    this.post({ type: 'preview', open: PreviewPanel.isOpen });
    for (const { dialog } of this.dialogs.values()) this.post({ type: 'dialog', dialog });
  }

  // ---- Messages from the panel ----

  /** Handles a message from the webview. */
  private async handle(m: FromWebview): Promise<void> {
    switch (m.type) {
      case 'ready':
        return this.fillPanel();
      case 'crashed':
        return this.output.appendLine(`A screen couldn’t be drawn: ${String(m.details).slice(0, 5000)}`);
      case 'home':
        return this.showHome();
      case 'build': {
        const videoId = parseVideoId(String(m.url ?? ''));
        if (!videoId) return void vscode.window.showWarningMessage('That doesn’t look like a YouTube video link.');
        await this.saveOptions(m.options);
        return this.start({ kind: 'youtube', videoId }, this.options());
      }
      case 'setOptions':
        return this.saveOptions(m.options);
      case 'setTheme':
        return this.setTheme(m.theme);
      case 'checkModel':
        return this.tryModel(String(m.model));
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
        const left = this.going();
        const text = await readFile(vscode.Uri.joinPath(this.context.extensionUri, 'fixtures', 'lessons', file).fsPath, 'utf8');
        if (!left()) this.showIntro({ lesson: readLesson(JSON.parse(text)) });
        return;
      }
      case 'continue': {
        const left = this.going();
        const opened = await this.openKnown(m.path);
        if (!opened) return;
        const { folder, lesson, progress } = opened;
        // A duplicate without progress holds only its lesson, so Start uses its folder; otherwise Start makes a new one.
        const unstarted = !progress && (await isUnstarted(folder));
        if (left()) return;
        const back = progress && m.skipped ? toSkipped(lesson, progress, new Date().toISOString()) : undefined;
        if (progress) return this.resume(folder, lesson, back ?? progress, !!back);
        return this.showIntro(unstarted ? { lesson, folder } : { lesson, note: NEW_FOLDER_NOTE });
      }
      case 'repeat': {
        const opened = await this.openKnown(m.path);
        if (opened) await this.repeat(opened.folder, opened.lesson);
        return;
      }
      case 'removeFromList': {
        const entry = await this.known(m.path);
        if (entry) await this.inOrder(() => this.index.hide(entry.path));
        return this.postHome();
      }
      case 'delete':
        return this.deleteLesson(m.path);
      case 'rename':
        return this.renameLesson(m.path, m.title);
      case 'duplicate':
        return this.duplicateLesson(m.path);
      case 'showFolder':
      case 'openFolder': {
        const folder = m.path ? (await this.known(m.path))?.path : this.session?.folder;
        if (!folder || !(await stat(folder).catch(() => undefined))) return this.folderGone();
        if (m.type === 'showFolder') void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(folder));
        else openWindow(folder);
        return;
      }
      case 'openInBrowser':
        return this.openInBrowser(m.path);
      case 'cancel':
        this.stopBuild();
        return this.showHome();
      case 'useBest':
        this.running?.stopRetries.abort();
        return;
      case 'retry': {
        const left = this.going();
        if (!this.lastBuild) return this.showHome();
        if (!(await this.readyToBuild()) || left()) return;
        return this.runBuild(this.lastBuild);
      }
      case 'rebuild': {
        const lesson = this.session?.lesson;
        if (lesson?.source.kind !== 'youtube') return;
        const options = { ...this.options(), request: cleanRequest(lesson.request) }; // the lesson's own request, not the one in Home's box
        return this.start({ kind: 'youtube', videoId: lesson.source.videoId }, options, { fresh: true, useAudio: !!m.useAudio, skipPopup: true });
      }
      case 'start':
        return this.startLesson(!!m.skipping, String(m.projectId), m.settings);
      case 'saveProgress':
        return this.saveProgress(m.progress);
      case 'saveExit':
        await this.saveProgress(m.progress);
        return this.showHome();
      case 'showPreview':
        return this.showPreview(true);
      case 'closePreview':
        return PreviewPanel.close();
      case 'run':
        return this.runProgram();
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
      { question, explanation: step.explanation, answer: answer.slice(0, 2000), language: question.language ?? mainLanguage(project) },
      this.setting('verifyModel') || 'haiku',
      { claudePath: this.setting('claudePath') || 'claude', log: (l) => this.output.appendLine(l) },
    );
    this.output.appendLine(`Answer to question ${stepId}: ${verdict.right ? 'right' : 'wrong'}${verdict.offline ? ` (checked on this computer: ${verdict.offline})` : ''}.`);
    this.post({ type: 'answerChecked', requestId, ...verdict });
  }

  // ---- Home ----

  /** Leaves the current screen for Home; see `leave` for what that stops. */
  private async showHome(open: { url?: string; scrollTo?: 'continue' } = {}): Promise<void> {
    this.leave();
    this.screen = undefined;
    LessonPanel.open?.setTitle('Learn to Code!');
    await this.postHome(open);
  }

  /**
   * Sends Home's data, if Home is on screen: build options and the lesson folders, split into unfinished and completed.
   * Also after a change to a folder, which can take so long that the learner has opened a lesson by then.
   */
  private async postHome({ url, scrollTo }: { url?: string; scrollTo?: 'continue' } = {}): Promise<void> {
    if (this.screen) return;
    await this.saving; // a step that was finished just now counts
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
    if (this.screen) return;
    this.post({ type: 'home', data, url, scrollTo });
    if (this.installState) this.post({ type: 'install', state: this.installState });
    if (this.setupReady) this.post({ type: 'setup', items: this.setupItems });
    else this.postSetup().catch((e) => this.unexpected(e, 'checking the setup'));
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
   * True if every program that building needs is ready. Otherwise says so, and shows Home with its
   * setup, unless the learner has gone elsewhere during the check.
   */
  private async readyToBuild(): Promise<boolean> {
    const { visit } = this;
    if (!this.setupReady) await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Learn to Code! is checking its setup…' }, () => this.postSetup());
    if (this.setupReady) return true;
    void vscode.window.showWarningMessage(`${NOT_READY}. See Setup on Learn to Code’s Home.`);
    if (visit === this.visit) await this.openHome();
    return false;
  }

  /**
   * Install all: asks first, then runs the steps for what's missing, showing their progress on
   * Home, and checks the setup again when they end.
   */
  private async installAll(): Promise<void> {
    if (this.installer.running) return void this.installer.show();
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
    if (choice !== 'install') return;
    if (this.installer.running) return void this.installer.show(); // a language's download started meanwhile
    const labels = steps.map((s) => INSTALL_STEPS[s].label);
    const show = (done: number) => this.setInstallState({ steps: labels, done, running: true });
    show(0);
    const { done, failed, closed } = await this.installer.run(steps, 'Learn to Code: Install all', show);
    let error: string | undefined;
    if (failed) {
      const step = INSTALL_STEPS[failed.step as InstallStep]?.label ?? 'the start';
      error = `Install all stopped at ${step}: ${failed.why} You can run the commands below by hand, then click Check again.`;
    } else if (closed) {
      error =
        closed === 'early'
          ? 'Install all’s terminal was closed before it finished. Click Install all to go on.'
          : 'Install all couldn’t start: PowerShell didn’t run its script. An administrator or an antivirus may have turned scripts off on this PC. You can paste the commands below into PowerShell instead.';
    }
    this.output.appendLine(`Install all: ${error ?? 'done'}`);
    this.setInstallState(error ? { steps: labels, done, running: false, error } : undefined);
    await this.setupCheck; // a check that started before the end (Check again) can't see the last steps
    await this.postSetup();
    if (error) return;
    // Installed, but not found: running the same steps again wouldn't help.
    const left = missingSetup(this.setupItems).filter((i) => i.steps?.some((s) => steps.includes(s)));
    if (left.length) {
      error = `Install all finished, but these still aren’t ready: ${left.map((i) => i.name).join(', ')}. Restart VS Code, then click Check again.`;
      this.output.appendLine(`Install all: ${error}`);
      this.setInstallState({ steps: labels, done, running: false, error });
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
      languagePaths: () => vscode.workspace.getConfiguration('learnToCode').get<Record<string, string>>('languagePaths') ?? {},
      resources: vscode.Uri.joinPath(this.context.extensionUri, 'resources').fsPath,
    };
  }

  /** Asks before moving a lesson folder to the Recycle Bin, then drops it from Home's lists. */
  private async deleteLesson(folder: string): Promise<void> {
    const entry = await this.known(folder);
    if (!entry) return this.folderGone();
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
      await this.inOrder(async () => {
        await this.trash(entry.path);
        await this.index.remove(entry.path);
      });
    } catch (e) {
      this.output.appendLine(`Couldn’t delete ${entry.path}: ${(e as Error).message}`);
      await this.postHome();
      return void this.ask({
        id: 'delete-error',
        title: `Couldn’t delete “${entry.title}”.`,
        body: 'Windows didn’t let Learn to Code move it to the Recycle Bin. Close any program or VS Code window using files from this folder, then try again.',
        details: (e as Error).message,
        choices: [{ id: 'ok', label: 'OK', primary: true }],
        dismiss: 'ok',
      });
    }
    this.output.appendLine(`Moved ${entry.path} to the Recycle Bin.`);
    await this.postHome();
  }

  /**
   * Rename: the lesson's name in lesson.json, and its folder to match when Windows allows it. An
   * empty name brings back the one the lesson was generated with.
   */
  private async renameLesson(folder: string, raw: unknown): Promise<void> {
    const typed = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    let at = folder;
    let before = ''; // the lesson's name until now
    let title = typed;
    /** Renames the lesson as it is by now (more mini lessons may be ready), then its folder. Returns undefined if it has that name already. */
    const rename = async () => {
      const entry = await this.find(at);
      if (!entry) throw new Error('It isn’t in Home’s list any more.');
      at = entry.path;
      const now = await openLessonPath(at);
      const generated = generatedTitle(now.lesson, await this.cache.loadLesson(now.lesson.id));
      title = typed || generated;
      if (!before && title === now.lesson.title) return undefined;
      before ||= now.lesson.title;
      const lesson = withTitle(now.lesson, title, generated);
      await saveLessonFile(at, lesson);
      const moved = await renameFolder(at, title);
      if (moved.folder !== at) this.renamed.set(at, moved.folder);
      await this.index.remove(at);
      await this.index.upsert({ ...indexEntry(moved.folder, lesson, now.progress), hidden: entry.hidden, lastOpenedAt: entry.lastOpenedAt });
      return moved;
    };
    for (;;) {
      let moved: Awaited<ReturnType<typeof rename>>;
      try {
        moved = await this.inOrder(rename); // nothing comes before this: clicks on the card that follow have to wait for it
      } catch (e) {
        this.output.appendLine(`Couldn’t rename ${at}: ${(e as Error).message}`);
        if (!(await this.openKnown(at))) return; // says what's wrong with it
        await this.postHome();
        return void this.ask({ id: 'rename-error', title: `Couldn’t rename “${before || typed}”.`, body: (e as Error).message, choices: [{ id: 'ok', label: 'OK', primary: true }], dismiss: 'ok' });
      }
      if (!moved) return this.postHome();
      this.output.appendLine(moved.folder === at ? `Renamed “${before}” to “${title}” in ${at}.` : `Renamed “${before}” to “${title}”, and its folder to ${moved.folder}.`);
      at = moved.folder;
      await this.postHome();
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
    const opened = await this.openKnown(folder);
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
    try {
      await this.inOrder(async () => {
        const now = await openLessonPath(entry.path); // more mini lessons may be ready by now
        const withProgress = answer.checked && !!now.progress;
        const lesson = withTitle(now.lesson, title, generatedTitle(now.lesson, await this.cache.loadLesson(now.lesson.id)));
        const target = await duplicateFolder(entry.path, root, lesson, withProgress);
        // Listed first, so the new copy is easy to find.
        await this.index.upsert({ ...indexEntry(target, lesson, withProgress ? now.progress : undefined), lastOpenedAt: new Date().toISOString() });
        this.output.appendLine(`Duplicated ${entry.path} as ${target}${withProgress ? ', with its progress' : ', without progress'}.`);
      });
    } catch (e) {
      this.output.appendLine(`Couldn’t duplicate ${entry.path}: ${(e as Error).message}`);
      await this.postHome();
      return void this.ask({ id: 'duplicate-error', title: `Couldn’t duplicate “${entry.title}”.`, body: (e as Error).message, choices: [{ id: 'ok', label: 'OK', primary: true }], dismiss: 'ok' });
    }
    await this.postHome();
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
    /** Shows the intro of the lesson as it is by now (more mini lessons may be ready). */
    const intro = async (s: Partial<Session> = {}) => {
      const now = await this.openKnown(folder);
      if (now) this.showIntro({ lesson: now.lesson, ...s });
    };
    if (choice === 'copy') return intro(); // a new folder is made at Start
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
    await intro({ folder, reset: true, note: 'Pressing Start moves this folder’s code to the Recycle Bin and starts the lesson over from step 1.' });
  }

  /** Moves a file or folder to the Recycle Bin. */
  private async trash(target: string): Promise<void> {
    await vscode.workspace.fs.delete(vscode.Uri.file(target), { recursive: true, useTrash: true });
  }

  /** Returns the build options: the lesson model from settings, the rest from Home's last choices. */
  private options(): BuildOptions {
    const saved = this.context.globalState.get<Partial<BuildOptions>>(OPTIONS_KEY) ?? {};
    return {
      model: this.setting('lessonModel') ?? 'opus',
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
    await this.saveSetting('lessonModel', String(o.model ?? '').trim() || 'opus', 'model');
  }

  /** The colors of Learn to Code's screens. */
  private get theme(): Theme {
    return validTheme(this.setting('theme'));
  }

  /** Shows a theme's colors: in the panel, and in the preview's Console strip. */
  private showTheme(theme: Theme): void {
    this.post({ type: 'theme', theme });
    PreviewPanel.setTheme(theme);
  }

  /** Changes the theme, on screen and in VS Code's settings. */
  private async setTheme(chosen: unknown): Promise<void> {
    const theme = validTheme(chosen);
    this.showTheme(theme);
    await this.saveSetting('theme', theme, 'theme');
  }

  /** Saves a choice of the learner in VS Code's settings. If VS Code can't (there's a mistake in settings.json), it counts until VS Code closes. */
  private saveSetting(name: 'lessonModel' | 'theme', value: string, what: string): Promise<void> {
    const told = this.unsaved.get(name) === value;
    this.unsaved.set(name, value);
    const saved = this.savingSetting.then(async () => {
      if (this.unsaved.get(name) !== value) return; // something else was chosen meanwhile
      const cfg = vscode.workspace.getConfiguration('learnToCode');
      try {
        if (cfg.get<string>(name) !== value) await cfg.update(name, value, vscode.ConfigurationTarget.Global);
        if (this.unsaved.get(name) === value) this.unsaved.delete(name);
      } catch (e) {
        if (!told) void vscode.window.showWarningMessage(withReason(`Your choice of ${what} couldn’t be saved in VS Code’s settings, so it only lasts until you close VS Code.`, e));
      }
    });
    this.savingSetting = saved;
    return saved;
  }

  /** Returns the index entry for a folder the webview names, so it can only act on folders Learn to Code knows. */
  private async known(folder: string): Promise<IndexEntry | undefined> {
    if (typeof folder !== 'string') return undefined;
    await this.saving; // it may be getting a new name, which Home doesn't have yet
    return this.find(folder);
  }

  /** Finds a folder in the index, also by the path that it had before it was renamed here. */
  private async find(folder: string): Promise<IndexEntry | undefined> {
    return (await this.index.find(folder)) ?? this.index.find(this.renamed.get(folder) ?? folder);
  }

  /** Opens a lesson from Home's lists. If that doesn't work any more, says why and updates the lists. */
  private async openKnown(from: string): Promise<{ folder: string; lesson: Lesson; progress?: Progress } | undefined> {
    const entry = await this.known(from);
    try {
      if (entry) return { ...(await openLessonPath(entry.path)), folder: entry.path };
    } catch (e) {
      if (e instanceof LessonFileError && e.problem !== 'foreign') {
        this.openError(e); // it's there, but damaged, made by a newer version, or held by another program
        return void (await this.postHome());
      }
    }
    return void (await this.folderGone());
  }

  /** Says that a lesson's folder can't be opened any more, and updates Home's lists. */
  private async folderGone(): Promise<void> {
    void vscode.window.showErrorMessage('That lesson’s folder couldn’t be opened. It may have been moved or deleted.');
    await this.postHome();
  }

  // ---- Building ----

  /**
   * Starts a lesson for a link or a file, once the setup is ready: first the "already done" or "unfinished" popup if a
   * folder exists for it, then the build. Stops if the learner goes elsewhere meanwhile, or starts another.
   */
  private async start(input: BuildInput, options: BuildOptions, extra: { fresh?: boolean; useAudio?: boolean; skipPopup?: boolean } = {}): Promise<void> {
    let left = this.going();
    if (!(await this.readyToBuild()) || left()) return;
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
      if (left()) return;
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
        left = this.going();
        if (choice === 'url') return this.showHome({ url: '' });
        if (choice === 'continue') return this.handle({ type: 'continue', path: entry.path });
        if (choice === 'over' && !unfinished) return this.handle({ type: 'repeat', path: entry.path }); // Make a Copy or Start Over
        if (choice === 'over') {
          // Start over on an unfinished lesson: same lesson, new folder at Start (the old folder is kept).
          const opened = await this.openKnown(entry.path);
          if (opened && !left()) this.showIntro({ lesson: opened.lesson });
          return;
        }
        fresh = true;
      }
    }
    // Claude, and with it the model, is only needed when there's no saved lesson to open.
    const needsClaude = fresh || !(await this.cache.latestLessonFor(key, options.request));
    if (left()) return;
    await this.runBuild({ input, model: options.model, minimum: options.minimum ?? undefined, screenCheck: options.screenCheck, useAudio: extra.useAudio, fresh, request: options.request || undefined }, needsClaude);
  }

  /** Makes sure that a model can be used, once per session; a check that's already running is shared. Throws the reason if not. */
  private needModel(model: string): Promise<void> {
    let check = this.modelChecks.get(model);
    if (!check) {
      check = (async () => {
        try {
          const { fullName, maxOutputTokens } = await checkModel(model, { claudePath: this.setting('claudePath') || 'claude', log: (l) => this.output.appendLine(l) });
          this.output.appendLine(`Model check: ${model} → ${fullName}${maxOutputTokens ? `, up to ${maxOutputTokens} output tokens` : ''}.`);
          this.checkedModels.set(model, fullName);
          this.lastGoodModel = model;
        } catch (e) {
          this.modelChecks.delete(model); // so that the next build tries again
          const reason = e instanceof UserError ? e.message : `Claude Code failed: ${(e as Error).message}`;
          this.output.appendLine(`Model check failed for ${model}: ${reason}`);
          throw new UserError(reason);
        }
      })();
      this.modelChecks.set(model, check);
    }
    return check;
  }

  /** Checks a model that was picked on Home. If it can't be used, says so, unless the learner has gone elsewhere or picked another. */
  private async tryModel(model: string): Promise<void> {
    const { visit } = this;
    try {
      await this.needModel(model);
      this.post({ type: 'modelChecked', model, fullName: this.checkedModels.get(model)! });
    } catch (e) {
      if (visit === this.visit && !this.screen && this.options().model === model) this.showModelError(model, (e as Error).message);
    }
  }

  /** Shows why a model can't be used, with the last one that could be instead. */
  private showModelError(model: string, reason: string): void {
    const fallback = this.lastGoodModel !== model ? this.lastGoodModel : model === 'sonnet' ? undefined : 'sonnet';
    this.show(() => ({ type: 'modelError', model, reason, fallback }));
  }

  /** Stops the lesson that's being built, if any: its status updates and popups end at once, and its programs soon after. */
  private stopBuild(): void {
    const run = this.running;
    this.running = undefined;
    this.background = undefined;
    this.status.cancel(); // a status that's still queued would bring the Building screen back
    run?.controller.abort();
  }

  /** Shows a build's status: on the Building screen, or in the lesson whose other mini lessons it's building. */
  private showStatus(status: BuildStatus): void {
    const message: ToWebview = { type: 'progress', status };
    if (status.background) this.post((this.background = message));
    else this.show(() => message);
  }

  /**
   * Runs the pipeline, streaming status and popups to the panel, then shows the lesson's intro or a friendly error. The
   * model is checked meanwhile, when `needsClaude` is set.
   */
  private async runBuild(req: BuildRequest, needsClaude = true): Promise<void> {
    if (this.running?.shown) void vscode.window.showInformationMessage(`The other mini lessons of “${this.running.latest?.lesson.title}” won’t be built, because you started another lesson.`);
    this.stopBuild();
    this.leave();
    if (!LessonPanel.open) return; // closed meanwhile
    const run: Running = { controller: new AbortController(), stopRetries: new AbortController(), shown: false };
    this.running = run;
    this.lastBuild = req;
    let badModel: string | undefined;
    LessonPanel.open.setTitle('Learn to Code!');
    const what = req.input.kind === 'youtube' ? watchUrl(req.input.videoId) : req.input.path;
    this.output.appendLine(`\n${new Date().toISOString()} Building a lesson for ${what} (${req.model}${req.minimum ? `, minimum ${req.minimum}%` : ''}${req.screenCheck ? ', screen check' : ''})`);
    try {
      const building = buildLesson(req, {
        cache: this.cache,
        tools: this.tools(),
        verifyModel: this.setting('verifyModel') ?? 'haiku',
        screenModel: this.setting('screenModel') ?? 'haiku',
        signal: run.controller.signal,
        stopRetries: run.stopRetries.signal,
        log: (line) => this.output.appendLine(line),
        status: (status) => this.running === run && this.status.push(status),
        ask: (dialog) => this.ask(dialog, run.controller.signal),
        closeDialog: (id) => this.closeDialog(id),
        getLanguage: (chain, name, say) => this.programs.get(chain, name, 'lesson', say, run.controller.signal),
        checkModel: needsClaude
          ? () =>
              this.needModel(req.model).catch((e) => {
                badModel = (e as Error).message;
                throw e;
              })
          : undefined,
        onPartial: (partial, pending) => {
          if (this.running !== run) return;
          this.programs.addBuilt(partial);
          run.latest = { lesson: partial, pending };
          if (run.shown) return void this.updateLesson(partial, pending).catch((e) => this.unexpected(e));
          run.shown = true;
          void this.clearRequest(req);
          this.showIntro({ lesson: partial });
        },
      });
      this.pipeline = building.catch(() => undefined);
      const lesson = await building;
      if (this.running !== run) return;
      this.stopBuild(); // it's done
      if (run.shown) return await this.updateLesson(lesson, []); // on screen, or saved into its folders
      this.showIntro({ lesson });
      await this.clearRequest(req);
    } catch (e) {
      if (this.running !== run) return void this.output.appendLine('The build was stopped.'); // Cancel, Home, a closed panel, or another build
      this.stopBuild();
      this.output.appendLine(`Error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
      if (run.shown) {
        // Mini lessons were already playable; keep them and say the rest didn't build.
        if (!(e instanceof CancelledError)) void vscode.window.showWarningMessage(withReason('The remaining mini lessons couldn’t be built.', e));
        if (this.session && this.session.lesson.id === run.latest?.lesson.id) await this.updateLesson(this.session.lesson, []);
        return;
      }
      if (e instanceof CancelledError) return this.showHome(); // Cancel in one of its popups
      if (badModel) return this.showModelError(req.model, badModel);
      if (e instanceof ClaudeError && e.kind === 'model') return this.showModelError(req.model, e.message);
      this.show(() => errorMessage(e));
    }
  }

  /** Empties Home's lesson request once a lesson was made with it, so it doesn't slip into the next video. */
  private async clearRequest(req: BuildRequest): Promise<void> {
    const options = this.options();
    if (req.request && options.request === req.request) await this.saveOptions({ ...options, request: '' });
  }

  // ---- Lessons, folders and progress ----

  /** Shows a lesson's intro (the learner picks Enable skipping and presses Start). */
  private showIntro(s: Session): void {
    this.leave(s);
    this.withLatest(s);
    LessonPanel.open?.setTitle(s.lesson.title);
    this.show(() => ({ type: 'intro', lesson: s.lesson, note: s.note, pending: s.pending, settings: this.questionSettings() }));
  }

  /** Shows a lesson at the learner's step. */
  private showLesson(s: Session): void {
    LessonPanel.open?.setTitle(s.lesson.title);
    this.show(() => ({ type: 'lesson', lesson: s.lesson, progress: s.progress!, pending: s.pending }));
  }

  /** Adds what's known about a lesson whose other mini lessons are still being built: the ones that are ready, and the names of the rest. */
  private withLatest(s: Session): void {
    const latest = this.running?.latest;
    if (latest?.lesson.id !== s.lesson.id) return;
    if (latest.lesson.projects.length > s.lesson.projects.length) s.lesson = keepTitle(latest.lesson, s.lesson);
    s.pending = latest.pending;
  }

  /** Replaces a lesson with a newer version (more mini lessons built): on screen, and in every folder made for it. */
  private async updateLesson(newer: Lesson, pending: string[]): Promise<void> {
    const s = this.session;
    if (s?.lesson.id === newer.id) {
      s.lesson = keepTitle(newer, s.lesson); // a renamed lesson keeps its name
      s.pending = pending;
      this.post({ type: 'lessonUpdated', lesson: s.lesson, pending });
    }
    await this.inOrder(async () => {
      for (const entry of await this.index.list(await this.root())) {
        if (entry.lessonId !== newer.id) continue;
        const opened = await openLessonPath(entry.path).catch(() => undefined);
        const own = opened ? keepTitle(newer, opened.lesson) : newer; // each folder keeps its own name (renamed, a copy)
        try {
          await saveLessonFile(entry.path, own);
          if (opened) await this.index.upsert({ ...indexEntry(entry.path, own, opened.progress), hidden: entry.hidden, lastOpenedAt: entry.lastOpenedAt });
        } catch (e) {
          void vscode.window.showErrorMessage(withReason(`The new mini lessons couldn’t be saved in “${entry.title}”.`, e));
        }
      }
    });
  }

  /** Creates a new project folder (or reuses the session's) and starts the lesson with the intro's question settings. */
  private async startLesson(skipping: boolean, projectId: string, chosen: unknown): Promise<void> {
    const s = this.session;
    if (!s || s.starting || !s.lesson.projects.some((p) => p.id === projectId)) return; // starting: a double click
    s.starting = true;
    const raw = (chosen ?? {}) as Partial<QuestionSettings>;
    const settings: QuestionSettings = { tries: validTries(raw.tries) ?? this.questionSettings().tries, hints: typeof raw.hints === 'boolean' ? raw.hints : this.questionSettings().hints };
    const now = new Date().toISOString();
    try {
      await this.saveOptions({ ...this.options(), ...settings }); // the next intro starts with these
      if (this.session !== s) return; // the learner has gone elsewhere
      if (s.reset && s.folder) {
        await checkDeletable(s.folder, await this.root());
        await this.inOrder(() => emptyFolder(s.folder!, (target) => this.trash(target)));
        for (const key of [...this.previewOpened]) if (key.startsWith(`${s.folder}|`)) this.previewOpened.delete(key);
        s.reset = false;
        this.output.appendLine(`Moved the code in ${s.folder} to the Recycle Bin to start over.`);
      }
      s.folder ??= await createFolder(await this.root(), s.lesson.title);
      s.progress = newProgress(s.lesson, skipping, projectId, now, settings);
      await this.inOrder(() => saveLessonFile(s.folder!, s.lesson)); // with the mini lessons that are ready by then
      await this.persist(s);
    } catch (e) {
      const what = s.reset ? 'Couldn’t empty the project folder to start over.' : 'Couldn’t create the project folder.';
      return void vscode.window.showErrorMessage(withReason(what, e));
    } finally {
      s.starting = false;
    }
    this.output.appendLine(`Started “${s.lesson.title}” in ${s.folder}${skipping ? ' with skipping on' : ''}.`);
    if (this.session === s) this.showLesson(s);
  }

  /** Opens a saved lesson at the learner's step. A finished one asks what to do with it, unless it's opened to go `back` to its skipped steps. */
  private async resume(folder: string, lesson: Lesson, progress: Progress, back = false): Promise<void> {
    const s: Session = { lesson, folder, progress };
    this.withLatest(s);
    if (!back && lessonComplete(s.lesson, progress) && !s.pending?.length) {
      const choice = await this.ask({
        id: 'completed',
        title: `You’ve already completed “${lesson.title}”.`,
        choices: [{ id: 'over', label: 'Repeat the Lesson', primary: true }, { id: 'folder', label: 'Open folder' }, { id: 'home', label: 'Home' }],
        dismiss: 'home',
      });
      if (choice === 'over') return this.repeat(folder, lesson);
      if (choice === 'folder') openWindow(folder);
      return this.showHome();
    }
    const now = new Date().toISOString();
    const current = projectProgress(progress, progress.currentProject, now);
    progress.projects[progress.currentProject] = { ...current, lastOpenedAt: now };
    this.leave(s);
    this.showLesson(s);
    if (await this.save(s)) this.showPreview(false);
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
    if (await this.save(s)) this.showPreview(false);
  }

  /** Saves a lesson's progress and code. Returns false after saying so if that didn't work. */
  private async save(s: Session): Promise<boolean> {
    try {
      await this.persist(s);
      return true;
    } catch (e) {
      void vscode.window.showErrorMessage(withReason('Couldn’t save your progress.', e));
      return false;
    }
  }

  /** Writes progress.json and the code files, and updates the folder's index entry. */
  private persist(s: Session): Promise<void> {
    return this.inOrder(async () => {
      if (!s.folder || !s.progress) return;
      await saveProgress(s.folder, s.lesson, s.progress);
      // Home reads the folder itself when this fails, so the progress is saved either way.
      await this.index.upsert(indexEntry(s.folder, s.lesson, s.progress)).catch((e) => this.output.appendLine(`Couldn’t update the list of lessons: ${(e as Error).message}`));
    });
  }

  /** Runs a save once the ones before it are done, so that an older one never ends last. */
  private inOrder<T>(save: () => Promise<T>): Promise<T> {
    const saved = this.saving.then(save);
    this.saving = saved.catch(() => undefined);
    return saved;
  }

  /**
   * Opens or refreshes the preview. Asked for (Show preview): always opens. Otherwise it opens by itself once per
   * project after its first visible step (not while the video leaves no room), and refreshes if it's already open.
   * Nothing waits for it: it reads the project's pictures, which OneDrive may have to download first.
   */
  private showPreview(asked: boolean): void {
    const s = this.session;
    if (!s?.folder || !s.progress) return;
    const project = s.lesson.projects.find((p) => p.id === s.progress!.currentProject);
    const at = project && s.progress.projects[project.id];
    if (!project || !at || !mainHtmlFile(project.files)) return;
    const key = `${s.folder}|${project.id}`;
    const title = s.lesson.projects.length > 1 ? project.title : s.lesson.title;
    const open = asked || (!this.narrow && !this.previewOpened.has(key) && pastFirstVisible(project, at.index));
    if (open) this.previewOpened.add(key);
    const shown = open ? PreviewPanel.show(s.folder, project, title, at.index) : PreviewPanel.refresh(s.folder, project, at.index);
    shown.catch((e) => this.unexpected(e, 'the preview'));
  }

  /** Run: starts the current project's program, once the code typed so far is in its folder. */
  private async runProgram(): Promise<void> {
    const s = this.session;
    const project = s?.lesson.projects.find((p) => p.id === s.progress?.currentProject);
    const at = project && s?.progress?.projects[project.id];
    if (!s?.folder || !project || !at) return;
    await this.saving;
    await this.programs.run(projectFolder(s.folder, project), s.lesson, project, at.index, !at.completedAt);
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
    else if (wider && reopen) this.showPreview(true);
  }

  /** Opens a project's page in the default browser: a folder from Home, or the current lesson's project. */
  private async openInBrowser(folderFromHome?: string): Promise<void> {
    let folder = this.session?.folder;
    let lesson = this.session?.lesson;
    let projectId = this.session?.progress?.currentProject;
    if (folderFromHome) {
      const opened = await this.openKnown(folderFromHome);
      if (!opened) return;
      [folder, lesson, projectId] = [opened.folder, opened.lesson, opened.progress?.currentProject];
    }
    if (!folder || !lesson) return;
    const project = lesson.projects.find((p) => p.id === projectId && mainHtmlFile(p.files)) ?? lesson.projects.find((p) => mainHtmlFile(p.files));
    if (!project) return;
    const file = path.join(projectFolder(folder, project), ...mainHtmlFile(project.files)!.split('/'));
    if (await stat(file).catch(() => undefined)) void vscode.env.openExternal(vscode.Uri.file(file));
    else void vscode.window.showErrorMessage(`The page ${path.basename(file)} isn’t in the lesson’s folder any more.`);
  }

  // ---- Popups ----

  /**
   * Shows a popup in the panel and waits for the answer. It's the dialog's `dismiss` answer if the panel closes, or if
   * `signal` ends what the popup is about.
   */
  private async ask(dialog: Dialog, signal?: AbortSignal): Promise<string> {
    return (await this.askWithCheckbox(dialog, signal)).choice;
  }

  /** Shows a popup and waits for the answer and its tick box (as the popup started when it's closed without a choice). */
  private askWithCheckbox(dialog: Dialog, signal?: AbortSignal): Promise<{ choice: string; checked: boolean }> {
    const answer = (choice: string, checked?: boolean) => ({ choice, checked: checked ?? dialog.checkbox?.checked ?? false });
    if (signal?.aborted) return Promise.resolve(answer(dialog.dismiss));
    this.panel();
    return new Promise((resolve) => {
      if (this.dialogs.has(dialog.id)) this.closeDialog(dialog.id); // asked again
      const waiting: Waiting = { dialog, resolve: (choice, checked) => resolve(answer(choice, checked)) };
      this.dialogs.set(dialog.id, waiting);
      this.post({ type: 'dialog', dialog });
      signal?.addEventListener('abort', () => this.dialogs.get(dialog.id) === waiting && this.closeDialog(dialog.id), { once: true });
    });
  }

  /** Closes a popup that's no longer needed. */
  private closeDialog(id: string): void {
    const waiting = this.dialogs.get(id);
    this.dialogs.delete(id);
    waiting?.resolve(waiting.dialog.dismiss);
    this.post({ type: 'closeDialog', id });
  }

  // ---- Helpers ----

  /** Shows the panel, wiring its messages to this controller. */
  private panel(): LessonPanel {
    return LessonPanel.show(this.context.extensionUri, this.theme, {
      onMessage: (m) => void this.handle(m).catch((e) => this.unexpected(e, m?.type)),
      onDispose: () => {
        this.setupReady = false;
        this.stopBuild();
        this.leave();
        this.screen = undefined;
        for (const id of [...this.dialogs.keys()]) this.closeDialog(id);
      },
    });
  }

  /** Logs an error that nothing else dealt with, and says that something went wrong. */
  private unexpected(e: unknown, doing = 'the lesson'): void {
    this.output.appendLine(`Error (${doing}): ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    void vscode.window.showErrorMessage(withReason('Something went wrong in Learn to Code!', e), 'Show details').then((choice) => choice && this.output.show());
  }

  /** Sends a message to the panel if it's open. */
  private post(message: ToWebview): void {
    LessonPanel.open?.post(message);
  }

  /** Returns the folder new projects go in. */
  private root(): Promise<string> {
    return projectsRoot(this.setting('projectsFolder'));
  }

  /**
   * Reads a learnToCode setting that's a text; one of another kind, written into settings.json by hand, counts as not set.
   * A path pasted from Explorer (Copy as path) has quotes around it.
   */
  private setting(name: string): string | undefined {
    const value = this.unsaved.get(name) ?? vscode.workspace.getConfiguration('learnToCode').get<unknown>(name);
    return typeof value === 'string' ? value.trim().replace(/^"(.*)"$/, '$1').trim() || undefined : undefined;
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

/** Opens a folder in a new VS Code window. */
function openWindow(folder: string): void {
  void vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: true });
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
function errorMessage(e: unknown): ToWebview {
  if (e instanceof ClaudeError && e.kind === 'limit') {
    const when = e.resetsAt ? ` It resets ${resetTime(e.resetsAt)}.` : '';
    return { type: 'error', title: 'Usage limit reached', message: `${e.message}${when}`, actions: ['home'] };
  }
  const actions: ErrorAction[] = e instanceof YouTubeError ? ['retry', 'videoFile', 'home'] : ['retry', 'home'];
  if (e instanceof UserError) return { type: 'error', message: e.message, actions };
  const message = `Something went wrong: ${e instanceof Error ? e.message : String(e)} (details are in the “Learn to Code!” output panel).`;
  return { type: 'error', message, details: e instanceof Error ? e.stack : undefined, actions };
}

