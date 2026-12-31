// Saved progress, skip tracking and what happened on each
// step (for the score). No zod here, so the webview can use these functions; src/projects.ts validates
// progress files.
import type { Lesson, Project, Step } from './lesson';

/** What happened on one step: checks or answers, wrong ones, hints shown, and whether the answer was shown. */
export type StepResult = { tries: number; wrong: number; hints: number; shown?: boolean };

export type ProjectProgress = {
  index: number; // current step (0-based); steps.length once the project is finished
  reached: number; // furthest step reached: every step before it was either passed or skipped
  skipped: number[]; // ids of code and question steps left without passing them
  checks: number;
  mistakes: number;
  activeSeconds: number;
  startedAt: string;
  lastOpenedAt: string;
  completedAt?: string;
  results?: Record<string, StepResult>; // by step id
};

/** How questions work in a lesson: tries before the answer is shown, and whether hints are allowed. */
export type QuestionSettings = { tries: number | 'unlimited'; hints: boolean };
export const DEFAULT_QUESTION_SETTINGS: QuestionSettings = { tries: 2, hints: true };

export type Progress = {
  schemaVersion: 1;
  lessonId: string;
  skipping: boolean; // chosen on the intro screen, fixed after Start
  tries?: number | 'unlimited'; // from Home's build options at Start, fixed after Start; 2 if missing
  hints?: boolean; // the same; true if missing
  currentProject: string;
  projects: Record<string, ProjectProgress>;
};

/** Creates progress for a lesson that is starting now, at the first step of `projectId`. */
export function newProgress(lesson: Lesson, skipping: boolean, projectId: string, now: string, settings: QuestionSettings = DEFAULT_QUESTION_SETTINGS): Progress {
  return {
    schemaVersion: 1,
    lessonId: lesson.id,
    skipping,
    tries: settings.tries,
    hints: settings.hints,
    currentProject: projectId,
    projects: { [projectId]: newProjectProgress(now) },
  };
}

/** Returns the question settings a lesson was started with, using the defaults for progress saved before they existed. */
export function questionSettings(progress: Pick<Progress, 'tries' | 'hints'>): QuestionSettings {
  return { tries: progress.tries ?? DEFAULT_QUESTION_SETTINGS.tries, hints: progress.hints ?? DEFAULT_QUESTION_SETTINGS.hints };
}

/** Returns what has happened on a step so far (all zeros before the first try). */
export function stepResult(p: ProjectProgress, stepId: number): StepResult {
  return p.results?.[stepId] ?? { tries: 0, wrong: 0, hints: 0 };
}

/** Applies a change to one step's result. */
function withResult(p: ProjectProgress, stepId: number, change: (r: StepResult) => StepResult): ProjectProgress {
  return { ...p, results: { ...p.results, [stepId]: change(stepResult(p, stepId)) } };
}

/** Records a check of typed code or an answer to a question: one more try, and one more wrong one unless it was right. */
export function recordTry(p: ProjectProgress, stepId: number, right: boolean): ProjectProgress {
  const counted = { ...p, checks: p.checks + 1, mistakes: p.mistakes + (right ? 0 : 1) };
  return withResult(counted, stepId, (r) => ({ ...r, tries: r.tries + 1, wrong: r.wrong + (right ? 0 : 1) }));
}

/** Records that a question's hint was shown. */
export function recordHint(p: ProjectProgress, stepId: number): ProjectProgress {
  return withResult(p, stepId, (r) => ({ ...r, hints: r.hints + 1 }));
}

/** Records that a question's answer was shown because its tries ran out. */
export function recordShown(p: ProjectProgress, stepId: number): ProjectProgress {
  return withResult(p, stepId, (r) => ({ ...r, shown: true }));
}

/** Returns how many tries a question has left (Infinity with unlimited tries). */
export function triesLeft(settings: QuestionSettings, result: StepResult): number {
  return settings.tries === 'unlimited' ? Infinity : Math.max(0, settings.tries - result.wrong);
}

/** Sums up a project's questions for the Complete screen: how many, right on the first try, hints used, answers shown. */
export function questionStats(project: Project, p: ProjectProgress | undefined): { questions: number; firstTry: number; hints: number; shown: number } {
  const stats = { questions: 0, firstTry: 0, hints: 0, shown: 0 };
  for (const step of project.steps) {
    if (step.type !== 'question') continue;
    const r = p ? stepResult(p, step.id) : { tries: 0, wrong: 0, hints: 0 };
    stats.questions++;
    stats.hints += r.hints;
    if (r.shown) stats.shown++;
    else if (r.tries > 0 && r.wrong === 0) stats.firstTry++;
  }
  return stats;
}

/** Creates progress for a project that hasn't been started yet. */
export function newProjectProgress(now: string): ProjectProgress {
  return { index: 0, reached: 0, skipped: [], checks: 0, mistakes: 0, activeSeconds: 0, startedAt: now, lastOpenedAt: now };
}

/** Records that the learner passed (or continued past) the current step, moving to the next one. */
export function passStep(p: ProjectProgress, steps: Step[], now: string): ProjectProgress {
  if (p.index >= steps.length) return p;
  const id = steps[p.index].id;
  const index = p.index + 1;
  return {
    ...p,
    index,
    reached: Math.max(p.reached, index),
    skipped: p.skipped.filter((s) => s !== id),
    ...(index === steps.length && !p.completedAt ? { completedAt: now } : {}),
  };
}

/**
 * Moves to step `target` (0 to steps.length; steps.length finishes the project). Code steps jumped over for the first
 * time are counted as skipped; going back changes nothing until those steps are passed again.
 */
export function jumpTo(p: ProjectProgress, steps: Step[], target: number, now: string): ProjectProgress {
  const index = Math.max(0, Math.min(steps.length, Math.floor(target)));
  const newlySkipped = steps.slice(p.reached, index).filter((s) => s.type !== 'explain').map((s) => s.id);
  return {
    ...p,
    index,
    reached: Math.max(p.reached, index),
    skipped: [...p.skipped, ...newlySkipped],
    ...(index === steps.length && !p.completedAt ? { completedAt: now } : {}),
  };
}

/** Goes back to the first step that was skipped: in the project that's open, or else in the first one with skipped steps. Undefined if there are none. */
export function toSkipped(lesson: Lesson, progress: Progress, now: string): Progress | undefined {
  const open = lesson.projects.filter((p) => p.id === progress.currentProject);
  for (const { id, steps } of [...open, ...lesson.projects]) {
    const at = progress.projects[id];
    const target = steps.findIndex((s) => at?.skipped.includes(s.id));
    if (target >= 0) return { ...progress, currentProject: id, projects: { ...progress.projects, [id]: jumpTo(at, steps, target, now) } };
  }
  return undefined;
}

/** Returns the progress of one project, creating fresh progress if the learner hasn't opened it yet. */
export function projectProgress(progress: Progress, projectId: string, now: string): ProjectProgress {
  return progress.projects[projectId] ?? newProjectProgress(now);
}

/** Returns true when every project of the lesson has been finished. */
export function lessonComplete(lesson: Lesson, progress: Progress): boolean {
  return lesson.projects.every((p) => !!progress.projects[p.id]?.completedAt);
}

/** Counts steps passed or skipped across the lesson, and all steps, for "Step 23 of 64". Going back in a finished project doesn't lower it. */
export function overallStep(lesson: Lesson, progress: Progress): { step: number; steps: number } {
  let step = 0;
  let steps = 0;
  for (const project of lesson.projects) {
    const at = progress.projects[project.id];
    steps += project.steps.length;
    step += at?.completedAt ? project.steps.length : Math.min(project.steps.length, at?.index ?? 0);
  }
  return { step, steps };
}

/** Returns the projects of a lesson that aren't finished yet, in lesson order. */
export function unfinishedProjects(lesson: Lesson, progress: Progress): Project[] {
  return lesson.projects.filter((p) => !progress.projects[p.id]?.completedAt);
}
