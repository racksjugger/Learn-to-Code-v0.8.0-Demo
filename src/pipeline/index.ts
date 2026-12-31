// Pipeline v2: read the link or file → captions/details or transcribe → check it's a supported
// tutorial and find its projects → popups → gather evidence → write (attempts) → check and score → save.
// No VS Code imports, so scripts/cli.ts can run it from a terminal too.
import { LESSON_VERSION, type Attempt, type Evidence as EvidenceKind, type Lesson, type Project } from '../../shared/lesson';
import { formatDuration, formatTime, resetTime, type AttemptRow, type BuildStatus, type Dialog } from '../../shared/messages';
import { askClaude, ClaudeError, type ClaudeOptions } from '../claude/client';
import * as prompts from '../claude/prompts';
import { buildScreenIndex, scoreProject, spokenText, type ScreenIndex } from '../confidence';
import { framesIn, screenEvidence } from '../media/screen';
import { CancelledError, UserError } from '../proc';
import { projectFolderNames } from '../projects';
import type { Cache } from '../store';
import { assembleProject, normalizeFiles, normalizePath } from './assemble';
import { bestAttempt, bestScore, expectedSeconds, higherScoreUnlikely, nextAttempt, recordSpeed, type Speeds } from './attempts';
import { checkAndFix, getLanguages, type GetLanguage } from './code';
import { buildConceptProject } from './concepts';
import { Evidence, loadSource, NOTHING_TO_USE, speechOnGpu, type BuildInput, type SourceInfo, type Tools } from './evidence';
import { fitToMinutes } from './fit';
import { packagesNote, videoLanguages } from './languages';
import { ticking, Tracker } from './status';
import type { PlannedStep, ProjectFile } from './steps';
import { bestLines, captionLines, findQuoteTime, formatTimed, plainText, sliceLines, speechLines, type TimedLine } from './transcript';

export type { BuildInput, Tools } from './evidence';

export type BuildRequest = {
  input: BuildInput;
  model: string; // the lesson model: "opus", "sonnet", "haiku" or a full name
  minimum?: number;
  screenCheck: boolean;
  useAudio?: boolean; // "Rebuild using the audio"
  fresh?: boolean; // ignore a saved lesson for this video (Generate New Lesson, Rebuild)
  request?: string; // the learner's lesson request
};

export type PipelineOptions = {
  cache: Cache;
  tools: Tools;
  verifyModel: string;
  screenModel: string;
  signal: AbortSignal;
  log: (line: string) => void;
  status: (status: BuildStatus) => void;
  /** Shows a popup and resolves with the chosen answer (or the dialog's `dismiss` answer). */
  ask: (dialog: Dialog) => Promise<string>;
  closeDialog: (id: string) => void;
  /** Gets a language that the video needs and this PC doesn't have; false builds the lesson without it. */
  getLanguage: GetLanguage;
  /** Makes sure that the lesson model can be used; throws the reason if not. Left out when no model is needed (a saved lesson). */
  checkModel?: () => Promise<void>;
  /** Lets the learner start the first mini lesson while the rest build, and adds each one as it's ready. */
  onPartial?: (lesson: Lesson, pending: string[]) => void;
  /** Stops retrying and keeps the best lesson so far ("Use best so far"). Set by the caller at any time. */
  stopRetries?: AbortSignal;
};

const LONG_VIDEO_SEC = 60 * 60;

type Selected = { id: string; title: string; folder: string; range?: [number, number]; count: number };

/** Turns a YouTube link or a video file into a lesson (or reopens the saved one), reporting progress throughout. */
export async function buildLesson(req: BuildRequest, o: PipelineOptions): Promise<Lesson> {
  // With Whisper on the graphics card, the speech replaces YouTube's captions: exact times for the video links, and no
  // caption downloads, which YouTube refuses far more often than anything else.
  const preferSpeech = req.input.kind === 'youtube' && (await speechOnGpu(o.tools));
  const source = req.input.kind === 'file' ? 'Read the video file' : preferSpeech ? 'Get the video details' : 'Get the video details and captions';
  const t = new Tracker(o.status, { source, verify: 'Check it’s a supported tutorial and find its projects', write: 'Write the lesson', save: 'Save the lesson' }, req.minimum);
  if (req.screenCheck) t.addStage('screen', 'Read the code on the video screen');
  t.stage('source', `${source.replace(/^Get/, 'Getting').replace(/^Read/, 'Reading')}…`);
  // The model is checked while the video is looked up, so that it takes no extra time, and a model that can't be used ends the build at once.
  const [src] = await Promise.all([loadSource(req.input, o.tools, o.cache, o.signal, o.log, { captions: !preferSpeech }), o.checkModel?.()]);
  o.log(`Video “${src.title}” by ${src.channel || 'unknown'}: ${src.durationSec}s, ${preferSpeech && !src.captions ? 'captions not needed (the speech is turned into text on the graphics card)' : `${src.captions.length} caption characters`}.`);

  if (req.request) o.log(`Lesson request: ${req.request}`);
  if (!req.fresh) {
    const saved = await o.cache.latestLessonFor(src.key, req.request);
    if (saved) {
      o.log(`Opened the saved lesson ${saved.id}.`);
      t.stage('save', 'Opened your saved lesson.', 1);
      return saved;
    }
  }

  if (src.durationSec > LONG_VIDEO_SEC) {
    const choice = await o.ask({
      id: 'long-video',
      title: `This video is ${formatDuration(src.durationSec)} long`,
      body: 'The lesson will take longer to build and may be less accurate.',
      choices: [{ id: 'continue', label: 'Continue', primary: true }, { id: 'cancel', label: 'Cancel' }],
      dismiss: 'cancel',
    });
    if (choice !== 'continue') throw new CancelledError();
  }

  let speeds = (await o.cache.loadMeta<Speeds>('speeds')) ?? {};
  const saveSpeed = (key: string, seconds: number) => {
    speeds = recordSpeed(speeds, key, seconds);
    void o.cache.saveMeta('speeds', speeds).catch(() => {});
  };
  const claude = (lessonModel: boolean): ClaudeOptions => ({
    claudePath: o.tools.claudePath,
    signal: o.signal,
    log: o.log,
    onTokens: (i, out) => t.tokens(i, out),
    onRateLimit: (l) => t.usage(l),
    onModel: lessonModel ? (m) => t.model(m) : undefined,
  });
  const ev = new Evidence(src, { tools: o.tools, cache: o.cache, signal: o.signal, log: o.log, screenModel: o.screenModel, claude: claude(false), speeds: () => speeds, saveSpeed }, t);
  await ev.loadCached();
  if (src.captionsRefused && !ev.speech) t.addStage('speech', 'Turn the speech into text (YouTube refused the captions)');
  if (ev.speech) t.addStage('speech', 'Turn the speech into text');
  const needSpeech = !!src.filePath || src.captions.trim().length < 300 || !!req.useAudio || preferSpeech;
  if (needSpeech) await ev.getSpeechOrCaptions(preferSpeech);

  const lines = ev.lines();
  if (ev.quiet() && !req.screenCheck) throw new UserError('This video has too little speech to build a lesson from.');

  t.stage('verify', 'Checking that it’s a supported tutorial and finding its projects…');
  const details: prompts.VideoDetails = { title: src.title, channel: src.channel, description: src.description, durationSec: src.durationSec };
  const verdict = await timed(t, speeds, saveSpeed, `verify@${o.verifyModel}`, 15, 0, 1,
    askClaude({ label: 'verify', model: o.verifyModel, effort: 'low', system: prompts.VERIFY_SYSTEM, prompt: prompts.verifyPrompt(details, formatTimed(lines), req.request), schema: prompts.VerifyResult }, claude(false)));
  o.log(`The check says: ${verdict.data.kind}, ${verdict.data.languages.join(', ') || 'no language'}${verdict.data.showsCode ? ', code on screen' : ', no code on screen'}. ${verdict.data.reason}`);
  const languages = videoLanguages(verdict.data);
  const notes = packagesNote(verdict.data.packages, languages[0]);
  await getLanguages(languages, o, t);

  if (verdict.data.kind === 'concepts') {
    // A concept lesson: the screen is read only when the video shows code.
    const screen = verdict.data.showsCode && req.screenCheck;
    if (!screen) t.removeStage('screen');
    t.addStage('check', 'Check the questions');
    const built = await buildConceptProject({
      model: req.model,
      checkModel: o.verifyModel,
      screen,
      languages,
      tools: o.tools,
      notes,
      request: req.request,
      t,
      ev,
      src,
      details,
      claude: claude(true),
      claudeFast: claude(false),
      log: o.log,
      timed: (key, fallback, from, to, work) => timed(t, speeds, saveSpeed, key, fallback, from, to, work),
    });
    const lesson: Lesson = {
      schemaVersion: LESSON_VERSION,
      kind: 'concepts',
      id: newLessonId(src.key),
      source: src.source,
      title: built.project.title,
      channel: src.channel,
      durationSec: src.durationSec,
      model: built.model,
      createdAt: new Date().toISOString(),
      ...(req.request ? { request: req.request } : {}),
      projects: [built.project],
    };
    return keepLesson(lesson, o, t);
  }

  const selected = await chooseProjects(verdict.data.projects, lines, src, o);

  if (req.screenCheck) await ev.getScreen();
  if (ev.quiet() && !ev.screen?.frames.length) throw new UserError(NOTHING_TO_USE);

  const lesson: Lesson = {
    schemaVersion: LESSON_VERSION,
    kind: 'type-along',
    id: newLessonId(src.key),
    source: src.source,
    title: src.title,
    channel: src.channel,
    durationSec: src.durationSec,
    model: req.model,
    createdAt: new Date().toISOString(),
    ...(req.minimum ? { minimum: req.minimum } : {}),
    ...(req.request ? { request: req.request } : {}),
    projects: [],
  };
  const rows: AttemptRow[] = [];
  const shares = shareOf(selected);
  for (const [index, sel] of selected.entries()) {
    const built = await buildProject({ req, o, t, ev, src, details, notes, sel, share: shares[index], index, total: selected.length, rows, claude: claude(true), speeds: () => speeds, saveSpeed });
    lesson.model = built.model;
    lesson.projects.push(built.project);
    if (selected.length === 1) lesson.title = built.project.title;
    if (selected.length > 1 && index < selected.length - 1) {
      t.background();
      o.onPartial?.(structuredClone(lesson), selected.slice(index + 1).map((s) => s.title));
    }
  }

  return keepLesson(lesson, o, t);
}

/** Saves a finished lesson, so that the same video opens it again. If that fails (a full disk), the learner still gets the lesson. */
async function keepLesson(lesson: Lesson, o: PipelineOptions, t: Tracker): Promise<Lesson> {
  t.stage('save', 'Saving the lesson…');
  await o.cache.saveLesson(lesson).catch((e: Error) => o.log(`Couldn’t save the lesson for the next time: ${e.message}`));
  t.stage('save', 'Done!', 1);
  return lesson;
}

/** Asks which projects to build when the video has several, and works out each one's time range and folder. */
async function chooseProjects(found: prompts.VerifyResult['projects'], lines: TimedLine[], src: SourceInfo, o: PipelineOptions): Promise<Selected[]> {
  if (found.length <= 1) return [{ id: 'p1', title: found[0]?.title ?? src.title, folder: '', count: 1 }];
  const end = src.durationSec || Infinity;
  let last = 0;
  const starts = found
    .map((p) => {
      const start = findQuoteTime(lines, p.startQuote, p.startSec) ?? p.startSec;
      if (start >= 0 && start < end) last = start; // a time that isn't in the video: with the project before it
      return { ...p, start: last };
    })
    .sort((a, b) => a.start - b.start);
  const first = starts[0].start;
  for (const p of starts) if (p.start === first) p.start = 0; // the first project includes the video's introduction
  const folders = projectFolderNames(starts.map((p) => p.title));
  const all: Selected[] = starts.map((p, i) => ({
    id: `p${i + 1}`,
    title: p.title,
    folder: folders[i],
    range: [p.start, starts.find((next) => next.start > p.start)?.start ?? end], // two that seem to start together share their part of the video
    count: starts.length,
  }));
  o.log(`Projects: ${all.map((p) => `${p.title} @${formatTime(p.range![0])}`).join(', ')}`);
  const choice = await o.ask({
    id: 'projects',
    title: `This video builds ${all.length} projects`,
    body: 'Pick one to learn, or take all of them as mini lessons you can do in any order.',
    items: starts.map((p) => ({ title: p.title, detail: `${p.summary} Starts at ${formatTime(p.start)}.` })),
    choices: [...all.map((p, i) => ({ id: `one:${i}`, label: p.title })), { id: 'all', label: `All ${all.length} as mini lessons`, primary: true }, { id: 'cancel', label: 'Cancel' }],
    dismiss: 'cancel',
  });
  if (choice === 'all') return all;
  const one = /^one:(\d+)$/.exec(choice);
  if (!one || !all[Number(one[1])]) throw new CancelledError();
  // One project from a multi-project video: its own range, but a lesson with a single project (no subfolder).
  return [{ ...all[Number(one[1])], id: 'p1', folder: '' }];
}

/** Returns each mini lesson's part (0 to 1) of the length asked for: how much of the chosen video parts it takes up. */
function shareOf(selected: Selected[]): number[] {
  const seconds = selected.map(({ range }) => (range && Number.isFinite(range[1]) ? Math.max(1, range[1] - range[0]) : 1));
  const all = seconds.reduce((a, b) => a + b, 0);
  return seconds.map((s) => s / all);
}

type ProjectJob = {
  req: BuildRequest;
  o: PipelineOptions;
  t: Tracker;
  ev: Evidence;
  src: SourceInfo;
  details: prompts.VideoDetails;
  notes: string[]; // for the lesson's notes: packages the video uses
  sel: Selected;
  share: number; // this project's part of the length asked for
  index: number;
  total: number;
  rows: AttemptRow[];
  claude: ClaudeOptions;
  speeds: () => Speeds;
  saveSpeed: (key: string, seconds: number) => void;
};

type Candidate = { project: Project; files: ProjectFile[]; problems: string[]; mistakes: string[] }; // mistakes: what the checks still find in the code

/**
 * Builds one project with as many attempts as the minimum needs: each retry adds
 * evidence, then repair passes fix the differences found. There's no cap; the best attempt is kept.
 */
async function buildProject(job: ProjectJob): Promise<{ project: Project; model: string }> {
  const { req, o, t, ev, sel } = job;
  const used: EvidenceKind[] = [];
  if (job.src.captions.trim()) used.push('captions');
  if (ev.speech) used.push('speech');
  if (ev.screen) used.push('screen');
  const unavailable = new Set<EvidenceKind>();
  const attempts: Attempt[] = [];
  const candidates: Candidate[] = [];
  let model = req.model;
  let stop = false;
  let unlikelyShown = false;
  let failed = 0; // attempts in a row that came to nothing
  let gaveUp = ''; // why there are no more attempts although the minimum wasn't reached, for the lesson's notes
  const stopper = new AbortController();
  const signal = anySignal(o.signal, stopper.signal);
  o.stopRetries?.addEventListener('abort', () => attempts.length && stopper.abort(), { once: true }); // a project's first attempt always finishes
  const prefix = sel.count > 1 ? `${sel.title}: ` : '';

  const context = () => projectContext(job, used);
  const rescoreAll = () => {
    const ctx = context();
    candidates.forEach((c, i) => {
      const scored = scoreProject({ files: c.files, steps: c.project.steps.map(({ differs: _d, ...s }) => s), screen: ctx.screen, spoken: ctx.spoken, checksPassed: c.project.confidence.checksPassed });
      c.project = { ...c.project, confidence: { ...c.project.confidence, ...scored.confidence }, steps: scored.steps }; // what was checked stays the same
      c.problems = problemsOf(scored, c.mistakes);
      attempts[i] = { ...attempts[i], score: scored.confidence.overall };
    });
  };
  const showRows = () => {
    const mine: AttemptRow[] = attempts.map((a) => ({ project: sel.count > 1 ? sel.title : undefined, kind: a.kind, evidence: a.evidence, score: a.score, seconds: a.seconds }));
    t.attempts([...job.rows, ...mine], attempts.length ? bestScore(attempts) : undefined);
    return mine;
  };

  for (let plan = nextAttempt(attempts, req.minimum, used, ['speech', 'screen']); plan && !stop && !(o.stopRetries?.aborted && attempts.length); ) {
    try {
      for (const kind of plan.evidence) {
        if (used.includes(kind)) continue;
        if (kind === 'speech') await ev.getSpeech(signal);
        else if (kind === 'screen') await ev.getScreen(signal);
        used.push(kind);
        rescoreAll(); // new evidence changes how earlier attempts measure up
      }
      const n = attempts.length + 1;
      const label = attempts.length || req.minimum ? `Attempt ${n}: ` : '';
      t.stage('write', `${prefix}${label}${plan.kind === 'repair' ? 'Fixing the differences found…' : 'Writing the project code…'}`, writeFraction(job.index, job.total, 0, attempts.length));
      const before = t.tokenTotals;
      const started = Date.now();
      const opts = { ...job.claude, signal };
      const result = plan.kind === 'write'
        ? await writeAttempt(job, context(), opts, prefix + label, attempts.length)
        : await repairAttempt(job, context(), candidates[bestAttempt(attempts)], opts, prefix + label, attempts.length);
      model = result.model;
      const after = t.tokenTotals;
      const attempt: Attempt = { kind: plan.kind, evidence: [...used], score: result.candidate.project.confidence.overall, seconds: Math.round((Date.now() - started) / 1000), tokensIn: after.in - before.in, tokensOut: after.out - before.out };
      attempts.push(attempt);
      candidates.push(result.candidate);
      failed = 0;
      o.log(`${prefix}attempt ${n} (${plan.kind}, ${used.join('+')}): ${attempt.score}% in ${attempt.seconds}s.`);
      showRows();
    } catch (e) {
      if (!attempts.length || o.signal.aborted) throw e;
      if (stopper.signal.aborted) break; // "Use best so far" or Yes on the popup
      if (e instanceof ClaudeError && e.kind === 'limit') {
        const when = e.resetsAt ? ` It resets ${resetTime(e.resetsAt)}.` : '';
        const best = bestScore(attempts);
        const choice = await o.ask({ id: 'usage-limit', title: `Usage limit reached.${when}`, body: `Use the best lesson so far (${best}%)?`, choices: [{ id: 'use', label: `Use the ${best}% lesson`, primary: true }, { id: 'cancel', label: 'Cancel' }], dismiss: 'cancel' });
        if (choice === 'use') break;
        throw new CancelledError();
      }
      // Whatever goes wrong in a later attempt, the lesson so far is kept.
      const kind = plan.evidence.find((k) => !used.includes(k));
      o.log(`${prefix}${kind ? `couldn’t use ${kind} for a retry` : `attempt ${attempts.length + 1} failed`}: ${(e as Error).message}`);
      if (kind) unavailable.add(kind); // its evidence couldn't be gathered (e.g. Whisper or ffmpeg is missing): go on without it
      else if (e instanceof UserError || ++failed === 2) {
        // Trying again won't help (Claude Code is logged out or gone), or didn't.
        gaveUp = `The attempts stopped at ${bestScore(attempts)}%, below your minimum of ${req.minimum}%. ${e instanceof UserError ? e.message : 'Two in a row failed. The details are in the “Learn to Code!” output panel.'}`;
        break;
      }
    }

    const allUsed = (['speech', 'screen'] as EvidenceKind[]).every((k) => used.includes(k) || unavailable.has(k));
    if (!unlikelyShown && higherScoreUnlikely(attempts, allUsed)) {
      unlikelyShown = true;
      const best = bestScore(attempts);
      void o.ask({
        id: 'unlikely',
        title: 'A higher score is highly unlikely.',
        body: `Best so far: ${best}% (your minimum: ${req.minimum}%). Use the ${best}% lesson?`,
        choices: [{ id: 'yes', label: 'Yes', primary: true }, { id: 'no', label: 'No, keep trying' }],
        dismiss: 'no',
      }).then((choice) => {
        if (choice !== 'yes') return;
        stop = true;
        stopper.abort();
      });
    }
    plan = nextAttempt(attempts, req.minimum, used, (['speech', 'screen'] as EvidenceKind[]).filter((k) => !unavailable.has(k)));
  }
  if (unlikelyShown) o.closeDialog('unlikely');
  if (!attempts.length) throw new CancelledError();

  const chosen = bestAttempt(attempts);
  job.rows.push(...showRows());
  const project: Project = { ...candidates[chosen].project, build: { evidence: [...used], attempts, chosen } };
  if (gaveUp) project.warnings = [gaveUp, ...(project.warnings ?? [])];
  return { project, model };
}

type Context = { evidence: prompts.EvidenceText; transcript: string; screen?: ScreenIndex; spoken: string; hint?: prompts.ProjectHint };

/** Gathers the evidence text, transcript, screen index and spoken words for one project's part of the video. */
function projectContext(job: ProjectJob, used: EvidenceKind[]): Context {
  const { ev, src, sel } = job;
  const [from, to] = sel.range ?? [0, Infinity];
  const captions = src.captions.trim() ? sliceLines(captionLines(src.captions, src.durationSec), from, to) : [];
  const speech = ev.speech ? sliceLines(speechLines(ev.speech.segments), from, to) : [];
  const frames = ev.screen ? framesIn(ev.screen, from, to) : [];
  const has = (k: EvidenceKind) => used.includes(k);
  return {
    evidence: {
      screen: has('screen') && frames.length ? screenEvidence(frames) : undefined,
      speech: has('speech') && speech.length ? formatTimed(speech) : undefined,
      captions: has('captions') && captions.length ? formatTimed(captions) : undefined,
    },
    transcript: formatTimed(bestLines(has('speech') ? speech : [], captions)),
    screen: has('screen') && frames.length ? buildScreenIndex(frames) : undefined,
    spoken: spokenText(`${has('captions') ? plainText(captions) : ''}\n${has('speech') ? plainText(speech) : ''}`),
    hint: sel.range && sel.count > 1 ? { title: sel.title, from, to, count: sel.count } : undefined,
  };
}

/** One "write" attempt: the project call with the evidence, then the steps call, then assembly and scoring. */
async function writeAttempt(job: ProjectJob, ctx: Context, claude: ClaudeOptions, label: string, earlier: number): Promise<{ candidate: Candidate; model: string }> {
  const { req, t, details } = job;
  const reply = await timed(t, job.speeds(), job.saveSpeed, `project@${req.model}`, 60, writeFraction(job.index, job.total, 0, earlier), writeFraction(job.index, job.total, 0.5, earlier),
    askClaude({ label: 'project', model: req.model, effort: 'high', system: prompts.PROJECT_SYSTEM, prompt: prompts.projectPrompt(details, ctx.evidence, ctx.hint), schema: prompts.ProjectResult }, claude));
  const files = normalizeFiles(reply.data.files);
  return { candidate: await planAndAssemble(job, ctx, claude, label, earlier, files, reply.data, reply.data.gaps), model: reply.model };
}

/** One repair pass: Claude fixes the best attempt's differences, then the steps are planned again. */
async function repairAttempt(job: ProjectJob, ctx: Context, best: Candidate, claude: ClaudeOptions, label: string, earlier: number): Promise<{ candidate: Candidate; model: string }> {
  const { req, t, details } = job;
  const problems = best.problems.length ? best.problems : ['No differences were found. Check the code against the evidence once more.'];
  const reply = await timed(t, job.speeds(), job.saveSpeed, `repair@${req.model}`, 60, writeFraction(job.index, job.total, 0, earlier), writeFraction(job.index, job.total, 0.5, earlier),
    askClaude({ label: 'repair', model: req.model, effort: 'high', system: prompts.REPAIR_SYSTEM, prompt: prompts.repairPrompt(details, best.files, problems, ctx.evidence, ctx.hint), schema: prompts.RepairResult }, claude));
  reply.data.changes.slice(0, 10).forEach((c) => job.o.log(`  repair: ${c}`));
  const files = normalizeFiles(reply.data.files);
  const intro = { title: best.project.title, ...best.project.intro };
  return { candidate: await planAndAssemble(job, ctx, claude, label, earlier, files, intro, []), model: reply.model };
}

/** Checks the code and fixes its mistakes, plans its steps (shaped by the learner's request if there is one), then assembles and scores the project. */
async function planAndAssemble(
  job: ProjectJob,
  ctx: Context,
  claude: ClaudeOptions,
  label: string,
  earlier: number,
  written: ProjectFile[],
  intro: Parameters<typeof assembleProject>[0]['intro'],
  gaps: string[],
): Promise<Candidate> {
  const { req, t, details, sel } = job;
  const half = writeFraction(job.index, job.total, 0.5, earlier);
  const { files, check } = await checkAndFix(written, {
    tools: job.o.tools,
    model: req.model,
    details,
    claude,
    say: (message) => t.progress(half, `${label}${message}`),
    timed: (key, fallback, work) => timed(t, job.speeds(), job.saveSpeed, key, fallback, half, half, work),
  });
  t.progress(half, `${label}Splitting the code into small steps…`);
  const { title, summary, youWillBuild, objectives, prerequisites } = intro;
  const split = { label: 'steps', model: req.model, effort: 'high' as const, system: prompts.STEPS_SYSTEM, prompt: prompts.stepsPrompt(details, files, ctx.transcript, req.request, { summary, youWillBuild, objectives, prerequisites }) };
  const reply = await timed(t, job.speeds(), job.saveSpeed, `steps@${req.model}`, 60, half, writeFraction(job.index, job.total, 1, earlier),
    req.request ? askClaude({ ...split, schema: prompts.RequestedSteps }, claude) : askClaude({ ...split, schema: prompts.StepsResult }, claude));
  const planned: { steps: PlannedStep[]; minutes?: number; intro?: Omit<typeof intro, 'title'>; note?: string } = reply.data; // the last three with a request
  const steps = planned.steps.map((s) => ({ ...s, file: normalizePath(s.file) }));
  const minutes = planned.minutes && planned.minutes > 0 ? Math.max(1, Math.round(planned.minutes * job.share)) : 0;
  const fitted = minutes ? fitToMinutes(minutes, { files, plan: steps }) : { plan: steps, note: '' };
  const requestNote = [planned.note?.trim(), fitted.note].filter(Boolean).join(' ');
  if (req.request) job.o.log(`Lesson request: ${minutes ? `${minutes} minutes; ` : ''}${requestNote || 'no note.'}`);
  const evidence = (['captions', 'speech', 'screen'] as EvidenceKind[]).filter((k) => k === 'screen' ? !!ctx.screen : k === 'speech' ? !!ctx.evidence.speech : !!ctx.evidence.captions);
  const { project, scored, repairs, mistakes } = assembleProject({
    id: sel.id,
    folder: sel.folder,
    timeRange: sel.range && Number.isFinite(sel.range[1]) ? sel.range : undefined,
    intro: { ...(planned.intro ?? intro), title: sel.count > 1 ? sel.title : title },
    gaps,
    notes: job.notes,
    files,
    check,
    plan: { steps: fitted.plan },
    durationSec: job.src.durationSec,
    evidence,
    screen: ctx.screen,
    spoken: ctx.spoken,
    minutes,
    requestNote,
  });
  repairs.forEach((r) => job.o.log(`Repaired: ${r}`));
  return { project, files, problems: problemsOf(scored, mistakes), mistakes };
}

/** Lists what a repair pass should fix: mistakes in the code, lines that differ from the screen, and names that look guessed. */
function problemsOf(scored: ReturnType<typeof scoreProject>, mistakes: string[]): string[] {
  const problems = mistakes.map((m) => `The code has a mistake: ${m}`);
  problems.push(...scored.differences.map((d) => `${d.file} line ${d.line}: the lesson has \`${d.lesson}\` but the video shows \`${d.screen}\`.`));
  if (scored.unsaid.length) problems.push(`These names were never said aloud or seen on screen, so they may be guesses: ${scored.unsaid.slice(0, 40).join(', ')}.`);
  return problems;
}

/** Maps progress inside one attempt to the write stage: the first attempt fills most of it, later ones hold near the end. */
function writeFraction(index: number, total: number, within: number, earlierAttempts: number): number {
  const inProject = earlierAttempts ? 0.9 : 0.9 * within;
  return (index + inProject) / total;
}

/** Runs a Claude call with an eased progress bar and an ETA from learned speeds, then records how long it took. */
async function timed<T>(t: Tracker, speeds: Speeds, save: (key: string, seconds: number) => void, key: string, fallback: number, from: number, to: number, work: Promise<T>): Promise<T> {
  const started = Date.now();
  const result = await ticking(t, expectedSeconds(speeds, key, fallback), from, to, work);
  save(key, (Date.now() - started) / 1000);
  return result;
}

/** Makes a lesson id that's unique for this build: the source key and the time. */
function newLessonId(key: string): string {
  return `${key}-${Date.now().toString(36)}`.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80);
}

/** Returns a signal that aborts when any of the given signals does (AbortSignal.any needs Node 20). */
function anySignal(...signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  for (const s of signals) {
    if (s.aborted) controller.abort();
    else s.addEventListener('abort', () => controller.abort(), { once: true });
  }
  return controller.signal;
}
