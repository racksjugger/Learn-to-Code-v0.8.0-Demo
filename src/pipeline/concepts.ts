// Building a concept lesson: Claude writes the topics, questions and example project
// (lesson model) and splits the example into steps; the questions are checked against the video and a blind second
// answer, fixed once and dropped if still wrong; then the lesson is put in topic order. Type-along lessons are in index.ts.
import { plural } from '../../shared/messages';
import type { Attempt, Evidence as EvidenceKind, Project, QuestionChecks, Step } from '../../shared/lesson';
import { firstVisibleStep } from '../../shared/visible';
import { askClaude, type ClaudeOptions } from '../claude/client';
import * as prompts from '../claude/prompts';
import { NOTHING_CHECKED } from '../code/check';
import { buildScreenIndex, spokenText } from '../confidence';
import { screenEvidence } from '../media/screen';
import { CancelledError, UserError } from '../proc';
import { assembleProject, normalizeFiles, normalizePath } from './assemble';
import { checkAndFix } from './code';
import { NOTHING_TO_USE, type Evidence, type SourceInfo, type Tools } from './evidence';
import { fitToMinutes, lessonMinutes } from './fit';
import { interleave, isSerious, questionProblems, toQuestion, type Draft, type PlannedTopic, type Problem, type Solved } from './questions';
import type { Tracker } from './status';
import type { PlannedStep } from './steps';
import { captionLines, findQuoteTime, formatTimed, plainText, quoteFound, speechLines, type TimedLine } from './transcript';

export type ConceptJob = {
  model: string; // the lesson model
  checkModel: string; // the fast model, for the blind second answer
  screen: boolean; // read the code on the screen: the video shows code and "Check against the video screen" is on
  languages: string[]; // from the check call, for a lesson without example code
  tools: Tools; // for checking the example's code
  notes: string[]; // for the lesson's notes: packages the video uses
  request?: string; // the learner's lesson request
  t: Tracker;
  ev: Evidence;
  src: SourceInfo;
  details: prompts.VideoDetails;
  claude: ClaudeOptions; // reports the lesson model's name
  claudeFast: ClaudeOptions;
  log: (line: string) => void;
  /** Runs a Claude call with an eased progress bar from `from` to `to` of the current stage, learning its speed under `key`. */
  timed: <T>(key: string, fallbackSec: number, from: number, to: number, work: Promise<T>) => Promise<T>;
  ask?: typeof askClaude; // tests pass recorded answers instead
};

export type CheckJob = Pick<ConceptJob, 'model' | 'checkModel' | 'request' | 't' | 'details' | 'claude' | 'claudeFast' | 'log' | 'timed' | 'ask'>;

/**
 * Builds the one project of a concept lesson: topics, learn cards, checked questions and the example's steps, in topic
 * order, shaped by the learner's request if there is one.
 */
export async function buildConceptProject(job: ConceptJob): Promise<{ project: Project; model: string }> {
  const { t, ev, src, request } = job;
  if (job.screen) await ev.getScreen();
  const used: EvidenceKind[] = [];
  if (src.captions.trim()) used.push('captions');
  if (ev.speech) used.push('speech');
  if (job.screen && ev.screen) used.push('screen');
  const captions = src.captions.trim() ? captionLines(src.captions, src.durationSec) : [];
  const speech = ev.speech ? speechLines(ev.speech.segments) : [];
  const frames = used.includes('screen') ? ev.screen!.frames : [];
  if (ev.quiet() && !frames.length) throw new UserError(NOTHING_TO_USE);
  const evidence: prompts.EvidenceText = {
    screen: frames.length ? screenEvidence(frames) : undefined,
    speech: speech.length ? formatTimed(speech) : undefined,
    captions: captions.length ? formatTimed(captions) : undefined,
  };

  const started = Date.now();
  const before = t.tokenTotals;
  t.stage('write', 'Writing the topics, the questions and an example…');
  const concepts = { label: 'concepts', model: job.model, effort: 'high' as const, system: prompts.CONCEPTS_SYSTEM, prompt: prompts.conceptsPrompt(job.details, evidence, request) };
  const reply = await job.timed(
    `concepts@${job.model}`,
    90,
    0,
    0.6,
    request ? askClaude({ ...concepts, schema: prompts.RequestedConcepts }, job.claude) : askClaude({ ...concepts, schema: prompts.ConceptsResult }, job.claude),
  );
  const data: prompts.ConceptsResult & { minutes?: number; note?: string } = reply.data; // the last two with a request
  if (!data.topics.length) throw new UserError(request ? 'Claude found nothing to teach in this video that fits your lesson request.' : 'Claude found no ideas to teach in this video.');

  // The questions, numbered through the lesson, then checked.
  const drafts: Draft[] = [];
  data.topics.forEach((topic, i) =>
    topic.questions.forEach(({ importance, ...out }: prompts.QuestionOut & { importance?: number }) => {
      const made = toQuestion(out);
      if ('problem' in made) job.log(`Left out a question (${made.problem}): ${out.prompt}`);
      else drafts.push({ id: drafts.length + 1, topic: i + 1, out, question: made.question, ...(importance ? { importance } : {}) });
    }),
  );

  const written = data.files.some((f) => f.content.trim()) ? normalizeFiles(data.files.filter((f) => f.content.trim())) : [];
  const { files, check } = written.length
    ? await checkAndFix(written, { tools: job.tools, model: job.model, details: job.details, claude: job.claude, say: (message) => t.progress(0.6, message), timed: (key, fallback, work) => job.timed(key, fallback, 0.6, 0.6, work) })
    : { files: [], check: NOTHING_CHECKED };
  const intro = { title: data.title.trim() || src.title, summary: data.summary, youWillBuild: 'A small example that shows each idea in action.', objectives: data.objectives, prerequisites: data.prerequisites };
  let plan: PlannedStep[] = [];
  if (files.length) {
    t.progress(0.6, 'Splitting the example into small steps…');
    const split = { label: 'example steps', model: job.model, effort: 'high' as const, system: prompts.EXAMPLE_STEPS_SYSTEM, prompt: prompts.exampleStepsPrompt(data.topics.map((x) => x.title), files, request) };
    const steps = await job.timed(
      `example-steps@${job.model}`,
      40,
      0.6,
      0.95,
      request ? askClaude({ ...split, schema: prompts.RequestedExampleSteps }, job.claude) : askClaude({ ...split, schema: prompts.ExampleStepsResult }, job.claude),
    );
    plan = steps.data.steps.map((s) => ({ ...s, file: normalizePath(s.file) }));
  }
  const minutes = Math.max(0, data.minutes ?? 0);
  const fitted = minutes ? fitToMinutes(minutes, { files, plan, topics: data.topics.length, questions: drafts }) : { plan, questions: drafts, note: '' };
  const requestNote = [data.note?.trim(), fitted.note].filter(Boolean).join(' ');
  if (request) job.log(`Lesson request: ${minutes ? `${minutes} minutes; ` : ''}${requestNote || 'no note.'}`);
  let example: Project | undefined;
  if (files.length) {
    const assembled = assembleProject({
      id: 'p1',
      folder: '',
      intro,
      gaps: data.gaps,
      notes: job.notes,
      files,
      check,
      plan: { steps: fitted.plan },
      durationSec: src.durationSec,
      evidence: used,
      screen: frames.length ? buildScreenIndex(frames) : undefined,
      spoken: spokenText(`${plainText(captions)}\n${plainText(speech)}`),
    });
    assembled.repairs.forEach((r) => job.log(`Repaired: ${r}`));
    example = assembled.project;
  }

  const lines = ev.lines();
  const checked = await checkQuestions(job, fitted.questions, lines);
  const inVideo = (sec: number | undefined) => (sec !== undefined && Number.isFinite(sec) && sec >= 0 && (!src.durationSec || sec <= src.durationSec) ? Math.round(sec) : undefined);
  const topics: PlannedTopic[] = data.topics.map((topic, i) => {
    const start = inVideo(findQuoteTime(lines, topic.quote, topic.startSec) ?? topic.startSec);
    return {
      id: i + 1,
      title: topic.title.trim() || `Topic ${i + 1}`,
      learn: topic.learn.trim(),
      ...(topic.note.trim() ? { note: topic.note.trim() } : {}),
      ...(start !== undefined ? { timestamp: start } : {}),
      questions: checked.kept
        .filter((d) => d.topic === i + 1)
        .map((d) => {
          const at = inVideo(findQuoteTime(lines, d.out.quote, start)) ?? start;
          return { question: d.question, explanation: d.out.explanation.trim(), ...(at !== undefined ? { timestamp: at } : {}) };
        }),
    };
  });

  const steps: Step[] = interleave(example?.steps ?? [], topics);
  const fileList = example?.files ?? [];
  const finalProject = example?.finalProject ?? {};
  const after = t.tokenTotals;
  const confidence = example?.confidence ?? { overall: 100, method: 'estimate' as const, lines: { matched: 0, differs: 0, unseen: 0 }, captionNames: 100, checksPassed: true };
  const attempt: Attempt = { kind: 'write', evidence: used, score: confidence.overall, seconds: Math.round((Date.now() - started) / 1000), tokensIn: after.in - before.in, tokensOut: after.out - before.out };
  const project: Project = {
    id: 'p1',
    title: intro.title,
    folder: '',
    intro: { summary: intro.summary, youWillBuild: intro.youWillBuild, objectives: intro.objectives, prerequisites: intro.prerequisites },
    languages: fileList.length ? [...new Set(fileList.map((f) => f.language))] : job.languages,
    estMinutes: lessonMinutes(steps, minutes),
    files: fileList,
    steps,
    finalProject,
    confidence,
    firstVisibleStep: firstVisibleStep(fileList, steps),
    build: { evidence: used, attempts: [attempt], chosen: 0 },
    ...(example?.warnings?.length ? { warnings: example.warnings } : {}),
    topics: topics.map(({ id, title, timestamp, note }) => ({ id, title, ...(timestamp !== undefined ? { timestamp } : {}), ...(note ? { note } : {}) })),
    ...(checked.checks ? { questionChecks: checked.checks } : {}),
    ...(requestNote ? { requestNote } : {}),
  };
  const questions = steps.filter((s) => s.type === 'question').length;
  job.log(`Concept lesson: ${topics.length} topics, ${questions} questions, ${steps.length - questions - topics.length} code steps, ${fileList.map((f) => f.path).join(', ') || 'no example code'}.`);
  return { project, model: reply.model };
}

/**
 * Checks the questions: each quote must be in the transcript, a blind second answer (fast model)
 * must match the key, and a short answer can't be in its question. Questions that fail go to one fix call (lesson
 * model) and are checked again; any that still disagree with the second answer or give the answer away are dropped.
 * If the checks themselves can't run, the questions are kept unchecked.
 */
export async function checkQuestions(job: CheckJob, drafts: Draft[], lines: TimedLine[]): Promise<{ kept: Draft[]; checks?: QuestionChecks }> {
  const { t } = job;
  const ask = job.ask ?? askClaude;
  if (!drafts.length) {
    t.removeStage('check'); // the learner asked for no questions
    return { kept: [] };
  }
  t.addStage('check', 'Check the questions');
  t.stage('check', 'Answering the questions without the answer key…');
  const quoted = (d: Draft) => quoteFound(lines, d.out.quote);
  let first: Map<number, Solved>;
  try {
    first = await solve(job, drafts, 0, 0.35);
  } catch (e) {
    if (e instanceof CancelledError) throw e;
    job.log(`Couldn’t check the questions, so they’re kept as written: ${(e as Error).message}`);
    return { kept: drafts };
  }
  const problems = new Map<number, Problem[]>(drafts.map((d) => [d.id, questionProblems(d, first.get(d.id), quoted(d))]));
  const failing = drafts.filter((d) => problems.get(d.id)!.length);
  failing.forEach((d) => job.log(`Question ${d.id} failed a check: ${problems.get(d.id)!.map((p) => p.text).join(' ')}`));

  const fixed = new Map<number, Draft>(); // replacements from the fix call, by question number
  const droppedByFix = new Set<number>();
  if (failing.length) {
    t.progress(0.4, `Fixing ${plural(failing.length, 'question')}…`);
    try {
      const items = failing.map((d) => ({ id: d.id, out: d.out, problems: problems.get(d.id)!.map((p) => p.text) }));
      const reply = await job.timed(
        `fix@${job.model}`,
        40,
        0.4,
        0.75,
        ask({ label: 'fix questions', model: job.model, effort: 'medium', system: prompts.FIX_SYSTEM, prompt: prompts.fixPrompt(job.details, formatTimed(lines), items, job.request), schema: prompts.FixResult }, job.claude),
      );
      for (const item of reply.data.questions) {
        const original = failing.find((d) => d.id === item.id);
        if (!original || fixed.has(item.id)) continue;
        const made = item.drop ? undefined : toQuestion(item.question);
        if (!made || 'problem' in made) {
          droppedByFix.add(item.id);
          job.log(`Question ${item.id} dropped by the fix${made ? ` (${made.problem})` : ''}.`);
        } else fixed.set(item.id, { ...original, out: item.question, question: made.question });
      }
    } catch (e) {
      if (e instanceof CancelledError) throw e;
      job.log(`Couldn’t fix the questions that failed: ${(e as Error).message}`);
    }
  }

  // The fixed questions get a second blind answer; those still disagreeing are dropped, like unfixed serious failures.
  let second = new Map<number, Solved>();
  let secondFailed = false;
  if (fixed.size) {
    t.progress(0.8, 'Checking the fixed questions…');
    try {
      second = await solve(job, [...fixed.values()], 0.8, 0.97);
    } catch (e) {
      if (e instanceof CancelledError) throw e;
      secondFailed = true; // keep the fixed questions, but don't count them as confirmed
      job.log(`Couldn’t check the fixed questions: ${(e as Error).message}`);
    }
  }
  const kept: Draft[] = [];
  let agreed = 0;
  for (const d of drafts) {
    const replacement = fixed.get(d.id);
    const unconfirmed = !!replacement && secondFailed;
    const finalProblems = replacement ? questionProblems(replacement, second.get(d.id), quoted(replacement)).filter((p) => !(unconfirmed && p.kind === 'answer')) : problems.get(d.id)!;
    if (droppedByFix.has(d.id) || finalProblems.some(isSerious)) {
      job.log(`Question ${d.id} dropped: ${droppedByFix.has(d.id) ? 'the fix couldn’t save it' : finalProblems.map((p) => p.text).join(' ')}`);
      continue;
    }
    kept.push(replacement ?? d);
    if (!unconfirmed) agreed++;
  }
  const checks: QuestionChecks = {
    questions: kept.length,
    quoted: kept.filter(quoted).length,
    agreed,
    rewritten: kept.filter((d) => fixed.has(d.id)).length,
    dropped: drafts.length - kept.length,
  };
  job.log(`Question checks: ${JSON.stringify(checks)}.`);
  return { kept, checks };
}

/** Has the fast model answer questions without the key, returning its answer to each by question number. */
async function solve(job: CheckJob, drafts: Draft[], from: number, to: number): Promise<Map<number, Solved>> {
  const reply = await job.timed(
    `solve@${job.checkModel}`,
    20,
    from,
    to,
    (job.ask ?? askClaude)({ label: 'second answers', model: job.checkModel, effort: 'low', system: prompts.SOLVE_SYSTEM, prompt: prompts.solvePrompt(drafts), schema: prompts.SolveResult }, job.claudeFast),
  );
  return new Map(reply.data.answers.map((a) => [a.id, { choice: a.choice, answer: a.answer }]));
}
