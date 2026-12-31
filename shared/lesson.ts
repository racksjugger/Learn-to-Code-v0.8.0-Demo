// Lesson data format 4, its zod schemas, and migration from formats 1 to 3.
// The webview imports only types from here, so zod stays out of the webview bundle.
import { z } from 'zod';
import { FILE_ENDINGS } from './languages';
import { isCodeStep, replay, ReplayError } from './replay';
import { firstVisibleStep } from './visible';

/** A language's id in the table (shared/languages.ts), or for one that isn't in it, the name the check gave it. */
export type Language = string;
export const EVIDENCE = ['captions', 'speech', 'screen'] as const;
export type Evidence = (typeof EVIDENCE)[number];
/** Type-along lessons follow a project the video builds; concept lessons teach the video's ideas. */
export const LESSON_KINDS = ['type-along', 'concepts'] as const;
export type LessonKind = (typeof LESSON_KINDS)[number];
export const LESSON_VERSION = 4;
const MAX_PARTS = 100_000; // values in a lesson file; the lesson of a long video has about 2,000

/**
 * Relative paths like "index.html" or "css/style.css": no "..", absolute paths, hidden files or names that Windows
 * reserves, and only the endings in the table of languages, so that a lesson from someone else can't bring in programs.
 */
export const SAFE_PATH = new RegExp(String.raw`^(?!(?:.*\/)?(?:con|prn|aux|nul|com\d|lpt\d)[./])(?:\w[\w-]*(?:\.[\w-]+)*\/)*\w[\w-]*(?:\.[\w-]+)*\.(?:${FILE_ENDINGS.join('|')})$`, 'i');
/** One folder name that's safe on Windows: no separators or reserved characters or names, no leading dot, no trailing dot or space. */
export const SAFE_FOLDER = /^(?!(con|prn|aux|nul|com\d|lpt\d)(\.|$))(?![. ])(?!.*[. ]$)[^<>:"/\\|?*\u0000-\u001f]{1,80}$/i;
const FilePath = z.string().regex(SAFE_PATH, 'must be a simple relative path such as "index.html"');
const LanguageName = z.string().regex(/^\S(?:.{0,38}\S)?$/, 'must be the name of a language');
/** Code, without Windows line endings: the editor counts those as one character, and the lesson would type in the wrong place. */
const Code = z.string().transform((code) => code.replace(/\r\n?/g, '\n'));

const Anchor = z.union([
  z.object({ afterLine: z.number().int().min(0) }),
  z.object({ replaceLines: z.tuple([z.number().int().min(1), z.number().int().min(0)]) }),
]);

// Fields every question has: `code` is a snippet shown with the question, in `language` (also the language of code answers).
const QuestionBase = { prompt: z.string().min(1), code: Code.optional(), language: LanguageName.optional(), hint: z.string() };

/** A question step's question: multiple choice, or a short answer that Claude checks. */
export const QuestionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('choice'),
    ...QuestionBase,
    options: z.array(z.object({ text: z.string().min(1), why: z.string() })).min(2).max(6), // `why`: shown when it's picked
    answer: z.number().int().min(0), // index of the right option
  }),
  z.object({
    kind: z.literal('short'),
    ...QuestionBase,
    answerType: z.enum(['text', 'code']),
    accepted: z.array(z.string().min(1)).min(1), // the first is the one shown when the tries run out
  }),
]);

export const STEP_TYPES = ['add', 'edit', 'new_file', 'explain', 'question'] as const;

/** Code from a part the learner asked to skip: filled in just before a step, and never shown as one. */
const GivenSchema = z.object({ type: z.enum(['new_file', 'add']), file: FilePath, anchor: z.object({ afterLine: z.number().int().min(0) }).optional(), code: Code });

export const StepSchema = z.object({
  id: z.number().int(),
  type: z.enum(STEP_TYPES),
  file: FilePath.optional(),
  anchor: Anchor.optional(),
  code: Code.optional(),
  explanation: z.string(), // on question steps: shown once the question is answered
  timestamp: z.number().min(0).optional(),
  note: z.string().optional(), // Claude's hint when it had to guess, e.g. "class name not said aloud"
  differs: z.array(z.object({ lesson: z.string(), screen: z.string() })).optional(), // lines the video shows differently
  topic: z.number().int().optional(), // concept lessons: the topic this step belongs to
  question: QuestionSchema.optional(), // on question steps only
  given: z.array(GivenSchema).min(1).optional(), // filled in before this step: it's in the files once the learner gets here
});

const Intro = z.object({
  summary: z.string(),
  youWillBuild: z.string(),
  objectives: z.array(z.string()),
  prerequisites: z.array(z.string()),
});

export const ConfidenceSchema = z.object({
  overall: z.number().min(1).max(100),
  method: z.enum(['screen', 'estimate']),
  lines: z.object({ matched: z.number().int().min(0), differs: z.number().int().min(0), unseen: z.number().int().min(0) }),
  captionNames: z.number().min(0).max(100), // % of code names said aloud, whole project
  checksPassed: z.boolean(),
  unchecked: z.array(LanguageName).optional(), // languages whose code nothing checked for mistakes
  missing: z.array(LanguageName).optional(), // the ones that could have been checked, but weren't on the PC ("Build without it")
});

/** A topic of a concept lesson; `note` is a "Heads up" when the video is wrong or out of date. */
const TopicSchema = z.object({ id: z.number().int(), title: z.string(), timestamp: z.number().min(0).optional(), note: z.string().optional() });

/** How a concept lesson's questions were checked against the video. */
export const QuestionChecksSchema = z.object({
  questions: z.number().int().min(0), // questions in the lesson
  quoted: z.number().int().min(0), // their quote was found in the transcript
  agreed: z.number().int().min(0), // a second answer, given without the key, matched it
  rewritten: z.number().int().min(0),
  dropped: z.number().int().min(0),
});

export const AttemptSchema = z.object({
  kind: z.enum(['write', 'repair']),
  evidence: z.array(z.enum(EVIDENCE)),
  score: z.number(),
  seconds: z.number(),
  tokensIn: z.number(),
  tokensOut: z.number(),
});

export const ProjectSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).refine((id) => !(id in {}), 'must not be a word like "constructor"'), // it's used as a key
  title: z.string(),
  folder: z.union([z.literal(''), z.string().regex(SAFE_FOLDER, 'must be a simple folder name')]),
  timeRange: z.tuple([z.number().min(0), z.number().min(0)]).optional(),
  intro: Intro,
  languages: z.array(LanguageName),
  estMinutes: z.number(),
  files: z.array(z.object({ path: FilePath, language: LanguageName })),
  steps: z.array(StepSchema).min(1).max(2000), // reading a lesson replays them many times
  finalProject: z.record(FilePath, Code),
  confidence: ConfidenceSchema,
  firstVisibleStep: z.number().int().optional(),
  build: z.object({ evidence: z.array(z.enum(EVIDENCE)), attempts: z.array(AttemptSchema), chosen: z.number().int().min(0) }),
  warnings: z.array(z.string()).optional(),
  topics: z.array(TopicSchema).optional(), // concept lessons
  questionChecks: QuestionChecksSchema.optional(), // concept lessons; `confidence` then scores the example code
  requestNote: z.string().optional(), // what was done about the lesson request, and what couldn't be
});

export const SourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('youtube'), videoId: z.string().regex(/^[A-Za-z0-9_-]{11}$/), url: z.string() }),
  z.object({ kind: z.literal('file'), fingerprint: z.string().regex(/^[0-9a-f]{8,64}$/), fileName: z.string(), youtubeUrl: z.string().optional() }),
  z.object({ kind: z.literal('sample'), name: z.string() }),
]);

export const LessonSchema = z.object({
  schemaVersion: z.literal(LESSON_VERSION),
  kind: z.enum(LESSON_KINDS),
  id: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/),
  source: SourceSchema,
  title: z.string(),
  channel: z.string(),
  durationSec: z.number().min(0),
  model: z.string(),
  createdAt: z.string(),
  minimum: z.number().min(1).max(100).optional(),
  request: z.string().optional(), // the learner's lesson request
  originalTitle: z.string().optional(), // the generated name, once the lesson was renamed or copied
  projects: z.array(ProjectSchema).min(1).max(200),
});

// Format 3 is format 4 with only HTML, CSS and JavaScript in it.
const LessonV3Schema = LessonSchema.extend({ schemaVersion: z.literal(3) });
// Format 2 is format 3 without `kind`: every format-2 lesson is a type-along lesson.
const LessonV2Schema = LessonSchema.omit({ kind: true }).extend({ schemaVersion: z.literal(2) });

export type Lesson = z.infer<typeof LessonSchema>;
export type Project = z.infer<typeof ProjectSchema>;
export type Step = z.infer<typeof StepSchema>;
export type Given = z.infer<typeof GivenSchema>;
export type Question = z.infer<typeof QuestionSchema>;
export type ChoiceQuestion = Extract<Question, { kind: 'choice' }>;
export type ShortQuestion = Extract<Question, { kind: 'short' }>;
export type Topic = z.infer<typeof TopicSchema>;
export type QuestionChecks = z.infer<typeof QuestionChecksSchema>;
export type Confidence = z.infer<typeof ConfidenceSchema>;
export type Attempt = z.infer<typeof AttemptSchema>;
export type LessonSource = z.infer<typeof SourceSchema>;

/** Returns the cache key for a lesson's source: the YouTube video ID, "file-<fingerprint>" or "sample-<name>". */
export function sourceKey(source: LessonSource): string {
  if (source.kind === 'youtube') return source.videoId;
  return source.kind === 'file' ? `file-${source.fingerprint}` : `sample-${source.name}`;
}

// ---- Version 1 (the demo), kept only to migrate old lessons ----

const LessonV1Schema = z.object({
  schemaVersion: z.literal(1),
  videoId: z.string(),
  url: z.string(),
  title: z.string(),
  channel: z.string(),
  languages: z.array(LanguageName),
  estMinutes: z.number(),
  intro: Intro,
  confidence: z.object({
    overall: z.number().min(1).max(100),
    method: z.enum(['estimate', 'repo-verified']),
    breakdown: z.object({ claude: z.number(), transcriptCoverage: z.number(), lintPassed: z.boolean() }),
  }),
  files: z.array(z.object({ path: FilePath, language: LanguageName })),
  steps: z.array(
    z.object({
      id: z.number().int(),
      type: z.enum(['add', 'edit', 'new_file', 'explain']),
      file: FilePath.optional(),
      anchor: Anchor.optional(),
      code: Code.optional(),
      explanation: z.string(),
      timestamp: z.number().min(0).optional(),
      confidence: z.number().min(1).max(100),
      confidenceReason: z.string().optional(),
    }),
  ).min(1).max(2000),
  finalProject: z.record(FilePath, Code),
  warnings: z.array(z.string()).optional(),
});
type LessonV1 = z.infer<typeof LessonV1Schema>;

/**
 * Turns a version-1 lesson into a type-along lesson with one project. Claude's self-rating is dropped: the score becomes
 * the v1 share of code names said aloud (capped at 50 if the checks failed), labeled as an estimate.
 */
export function migrateV1(v1: LessonV1): Lesson {
  const youtube = /^[A-Za-z0-9_-]{11}$/.test(v1.videoId) && !!v1.url;
  const steps: Step[] = v1.steps.map(({ confidence, confidenceReason, ...step }) =>
    confidence < 60 && confidenceReason ? { ...step, note: confidenceReason } : step,
  );
  const { transcriptCoverage, lintPassed } = v1.confidence.breakdown;
  const estimate = Math.min(100, Math.max(1, Math.round(lintPassed ? transcriptCoverage : Math.min(transcriptCoverage, 50))));
  const codeLines = Object.values(v1.finalProject).flatMap((c) => c.split('\n')).filter((l) => l.trim()).length;
  return {
    schemaVersion: LESSON_VERSION,
    kind: 'type-along',
    id: v1.videoId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80) || 'lesson',
    source: youtube ? { kind: 'youtube', videoId: v1.videoId, url: v1.url } : { kind: 'sample', name: v1.videoId },
    title: v1.title,
    channel: v1.channel,
    durationSec: 0,
    model: '',
    createdAt: '',
    projects: [
      {
        id: 'p1',
        title: v1.title,
        folder: '',
        intro: v1.intro,
        languages: v1.languages,
        estMinutes: v1.estMinutes,
        files: v1.files,
        steps,
        finalProject: v1.finalProject,
        confidence: {
          overall: estimate,
          method: 'estimate',
          lines: { matched: 0, differs: 0, unseen: codeLines },
          captionNames: Math.min(100, Math.max(0, Math.round(transcriptCoverage))),
          checksPassed: lintPassed,
        },
        firstVisibleStep: firstVisibleStep(v1.files, steps),
        build: { evidence: ['captions'], attempts: [{ kind: 'write', evidence: ['captions'], score: estimate, seconds: 0, tokensIn: 0, tokensOut: 0 }], chosen: 0 },
        warnings: v1.warnings,
      },
    ],
  };
}

// ---- Reading lesson files ----

export type LessonFileProblem = 'foreign' | 'newer' | 'damaged' | 'unreadable';

/** A lesson file that can't be opened, with a plain message and optional technical details. */
export class LessonFileError extends Error {
  /** Creates the error. */
  constructor(
    readonly problem: LessonFileProblem,
    message: string,
    readonly details?: string,
  ) {
    super(message);
  }
}

/** Parses lesson JSON text, throwing a LessonFileError with a plain message if it can't be used. */
export function parseLessonText(text: string): Lesson {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^﻿/, ''));
  } catch (e) {
    throw new LessonFileError('foreign', 'This isn’t a Learn to Code lesson.', (e as Error).message);
  }
  return readLesson(json);
}

/**
 * Validates untrusted JSON as a lesson (migrating formats 1 to 3), checks every project's steps replay, and returns it.
 * The step that first opens the preview is worked out again, so lessons saved earlier follow the current rules.
 */
export function readLesson(json: unknown): Lesson {
  const obj = typeof json === 'object' && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : undefined;
  const version = obj?.schemaVersion;
  if (!obj || typeof version !== 'number' || !('steps' in obj || 'projects' in obj)) {
    throw new LessonFileError('foreign', 'This isn’t a Learn to Code lesson.', 'It has no schemaVersion and no steps or projects.');
  }
  if (version > LESSON_VERSION) {
    throw new LessonFileError('newer', 'This lesson was made by a newer version of Learn to Code.', `Lesson format ${version}; this version reads up to ${LESSON_VERSION}.`);
  }
  if (isHuge(obj)) throw new LessonFileError('damaged', 'This lesson file is damaged.', 'It has far more in it than a lesson can have.');
  const damaged = (error: z.ZodError) => new LessonFileError('damaged', 'This lesson file is damaged.', z.prettifyError({ issues: error.issues.slice(0, 20) }));
  let lesson: Lesson;
  if (version === 1) {
    const v1 = LessonV1Schema.safeParse(obj);
    if (!v1.success) throw damaged(v1.error);
    lesson = migrateV1(v1.data);
  } else if (version === 2) {
    const v2 = LessonV2Schema.safeParse(obj);
    if (!v2.success) throw damaged(v2.error);
    lesson = { ...v2.data, schemaVersion: LESSON_VERSION, kind: 'type-along' };
  } else if (version === 3) {
    const v3 = LessonV3Schema.safeParse(obj);
    if (!v3.success) throw damaged(v3.error);
    lesson = { ...v3.data, schemaVersion: LESSON_VERSION };
  } else {
    const v4 = LessonSchema.safeParse(obj);
    if (!v4.success) throw damaged(v4.error);
    lesson = v4.data;
  }
  checkProjects(lesson);
  for (const project of lesson.projects) project.firstVisibleStep = firstVisibleStep(project.files, project.steps);
  return lesson;
}

/**
 * Returns true if JSON has far more values in it than a lesson. A file made for that could freeze VS Code, or use up all
 * its memory with a list of everything that's wrong.
 */
function isHuge(json: unknown): boolean {
  const parts = [json];
  for (const part of parts) {
    if (parts.length > MAX_PARTS) return true;
    if (typeof part === 'object' && part !== null) for (const inside of Object.values(part)) parts.push(inside);
  }
  return false;
}

/** Throws a LessonFileError if project ids or folders repeat, a file, question or topic is broken, or any project's steps don't replay. */
function checkProjects(lesson: Lesson): void {
  const ids = new Set<string>();
  const folders = new Set<string>();
  for (const project of lesson.projects) {
    const folder = project.folder.toLowerCase();
    if (ids.has(project.id) || folders.has(folder)) {
      throw new LessonFileError('damaged', 'This lesson file is damaged.', `Project “${project.title}” repeats an id or folder name.`);
    }
    ids.add(project.id);
    folders.add(folder);
    const problem = fileProblem(project) ?? questionProblem(project);
    if (problem) throw new LessonFileError('damaged', 'This lesson file is damaged.', problem);
    try {
      replay(project.steps);
    } catch (e) {
      if (!(e instanceof ReplayError)) throw e;
      const where = lesson.projects.length > 1 ? ` (project “${project.title}”)` : '';
      throw new LessonFileError('damaged', `This lesson file is damaged at step ${e.stepId}${where}.`, e.message);
    }
  }
  if (lesson.projects.length > 1 && lesson.projects.some((p) => !p.folder)) {
    throw new LessonFileError('damaged', 'This lesson file is damaged.', 'A lesson with several projects needs a folder name for each.');
  }
}

/** Returns what's wrong with a project's files or step numbers, or undefined if nothing is. */
function fileProblem(project: Project): string | undefined {
  const files = new Map<string, string>(); // by name in small letters: for Windows, Style.css and style.css are one file
  for (const { path } of project.files) {
    const other = files.get(path.toLowerCase());
    if (other !== undefined) return `The files “${other}” and “${path}” can’t both be in one folder.`;
    files.set(path.toLowerCase(), path);
  }
  const ids = new Set<number>();
  for (const step of project.steps) {
    if (ids.has(step.id)) return `Two steps have the number ${step.id}.`;
    ids.add(step.id);
    for (const { file } of [...(step.given ?? []), ...(isCodeStep(step) ? [step] : [])]) {
      if (!file || files.get(file.toLowerCase()) !== file) return `Step ${step.id} has code for ${file ? `“${file}”` : 'a file'}, which isn’t in the lesson’s list of files.`;
    }
  }
  return undefined;
}

/** Returns what's wrong with a project's questions or topic references, or undefined if nothing is. */
function questionProblem(project: Project): string | undefined {
  const topics = new Set((project.topics ?? []).map((t) => t.id));
  for (const step of project.steps) {
    if (step.topic !== undefined && !topics.has(step.topic)) return `Step ${step.id} belongs to topic ${step.topic}, which the lesson doesn’t have.`;
    const q = step.question;
    if (step.type === 'question' && !q) return `Step ${step.id} is a question step without a question.`;
    if (step.type !== 'question' && q) return `Step ${step.id} has a question but isn’t a question step.`;
    if (q?.kind !== 'choice') continue;
    if (q.answer >= q.options.length) return `The answer to question ${step.id} isn’t one of its options.`;
    if (new Set(q.options.map((o) => o.text.trim())).size < q.options.length) return `Question ${step.id} repeats an option.`;
  }
  return undefined;
}
