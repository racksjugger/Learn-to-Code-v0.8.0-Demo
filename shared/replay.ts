// Rebuilds files from lesson steps. Used by lint and scoring (extension) and by the lesson player (webview).
import type { Step } from './lesson';

/** Error for a step that doesn't fit the code before it; `stepId` names the step. */
export class ReplayError extends Error {
  /** Creates the error for one step. */
  constructor(
    readonly stepId: number,
    message: string,
  ) {
    super(message);
  }
}

/** Returns true for steps that type code into a file; explain (learn) and question steps don't. */
export function isCodeStep(step: Step): boolean {
  return step.type === 'new_file' || step.type === 'add' || step.type === 'edit';
}

/**
 * Applies steps [0, upto) to empty files and returns each file's lines, throwing a ReplayError if a step doesn't fit.
 * This is the code as the learner sees it on step `upto`, so code filled in before that step is included.
 */
export function replay(steps: Step[], upto = steps.length): Map<string, string[]> {
  return applySteps(steps, upto, (code) => code);
}

/** For each file, returns the id of the step that typed each line of its final version (NO_STEP for lines filled in). */
export function lineOwners(steps: Step[]): Map<string, number[]> {
  return applySteps(steps, steps.length, (code, step, given) => code.map(() => (given ? NO_STEP : step.id)));
}

const NO_STEP = -1;

/** Applies steps [0, upto), each after the code filled in before it, and the code filled in before step `upto`. */
function applySteps<T>(steps: Step[], upto: number, toLines: (code: string[], step: Step, given: boolean) => T[]): Map<string, T[]> {
  const files = new Map<string, T[]>();
  steps.slice(0, upto + 1).forEach((step, i) => {
    for (const given of step.given ?? []) applyStep(files, { ...given, id: step.id, explanation: '' }, (code) => toLines(code, step, true));
    if (i < upto) applyStep(files, step, (code) => toLines(code, step, false));
  });
  return files;
}

/** Applies one step to a map of files, where `toLines` turns the step's code lines into the stored items. */
function applyStep<T>(files: Map<string, T[]>, step: Step, toLines: (code: string[]) => T[]): void {
  if (!isCodeStep(step) || !step.file) return;
  const code = toLines((step.code ?? '').split('\n'));
  const lines = files.get(step.file);
  const fail = (why: string) => new ReplayError(step.id, `Step ${step.id} (${step.file}): ${why}`);
  if (step.type === 'new_file') {
    if (lines) throw fail('the file already exists');
    files.set(step.file, code);
    return;
  }
  if (!lines) throw fail('the file has not been created yet');
  const anchor = step.anchor;
  if (step.type === 'edit') {
    if (!anchor || !('replaceLines' in anchor)) throw fail('an edit step needs replaceLines');
    const [from, to] = anchor.replaceLines;
    if (from < 1 || to < from || to > lines.length) throw fail(`lines ${from}-${to} are outside the file`);
    lines.splice(from - 1, to - from + 1, ...code);
  } else {
    const after = anchor && 'afterLine' in anchor ? anchor.afterLine : lines.length;
    if (after > lines.length) throw fail(`line ${after} is past the end of the file`);
    lines.splice(after, 0, ...code);
  }
}

type Around<T> = { before: T[]; current: T[]; after: T[] };

/** Splits the current file around step i: the code before it, the lines it replaces, and the code after it. */
export function stepContext(steps: Step[], i: number): Around<string> {
  return around(steps[i], replay(steps, i));
}

/** Says which lines of stepContext's split were filled in from parts the learner asked to skip, so the editor can fold them. */
export function filledLines(steps: Step[], i: number): Around<boolean> {
  return around(steps[i], applySteps(steps, i, (code, _step, given) => code.map(() => given)));
}

/** Splits the file a step types into around the place it types in. */
function around<T>(step: Step, files: Map<string, T[]>): Around<T> {
  const lines = (step.file && files.get(step.file)) || [];
  const anchor = step.anchor;
  if (step.type === 'new_file') return { before: [], current: [], after: [] };
  if (step.type === 'edit' && anchor && 'replaceLines' in anchor) {
    const [from, to] = anchor.replaceLines;
    return { before: lines.slice(0, from - 1), current: lines.slice(from - 1, to), after: lines.slice(to) };
  }
  const after = anchor && 'afterLine' in anchor ? anchor.afterLine : lines.length;
  return { before: lines.slice(0, after), current: [], after: lines.slice(after) };
}
