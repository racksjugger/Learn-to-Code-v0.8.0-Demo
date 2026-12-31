// Turns Claude's step plan (line ranges of the final files) into lesson steps with code and anchors.
// Because every step is cut from the final files, replaying the steps always rebuilds them exactly.
import type { Given, Language, Step } from '../../shared/lesson';

export type ProjectFile = { path: string; language: Language; lines: string[] };

export type PlannedStep = {
  file: string;
  lines: { from: number; to: number }[];
  explanation: string;
  timestamp?: number;
  note?: string;
  topic?: number; // concept lessons: copied onto the steps made from this one
  skip?: boolean; // a part the learner asked to skip: its code is filled in, and no step is made of it
  importance?: number; // 1 to 5, with a lesson request: what to fill in first if the lesson is too long
};

const MAX_LINES = 5; // non-blank lines per step (1–5)

/**
 * Builds ordered add/new_file/explain steps from a plan, repairing missed lines, overlaps and steps that would split.
 * Code of planned steps to skip is filled in before the next step.
 */
export function buildSteps(files: ProjectFile[], plan: PlannedStep[], durationSec: number): { steps: Step[]; repairs: string[] } {
  const repairs: string[] = [];
  const byPath = new Map(files.map((f) => [f.path, f]));
  const all = [...plan];
  // owner[path][i] = index in `all` of the step that types line i (0-based), or -1.
  const owner = new Map(files.map((f) => [f.path, new Array<number>(f.lines.length).fill(-1)]));

  let overlaps = 0;
  plan.forEach((step, si) => {
    const file = byPath.get(step.file);
    if (!file) return;
    const own = owner.get(file.path)!;
    for (const r of step.lines) {
      const from = Math.max(1, Math.min(r.from, r.to));
      const to = Math.min(file.lines.length, Math.max(r.from, r.to));
      for (let i = from - 1; i < to; i++) {
        if (!file.lines[i].trim()) continue; // blank lines are attached below
        if (own[i] === -1) own[i] = si;
        else if (own[i] !== si) overlaps++;
      }
    }
  });
  if (overlaps) repairs.push(`${overlaps} line(s) were planned twice; the first step keeps them.`);

  let missed = 0;
  for (const file of files) {
    const own = owner.get(file.path)!;
    let last = own.find((o) => o !== -1);
    if (last === undefined) {
      repairs.push(`No steps were planned for ${file.path}; it was split into steps automatically.`);
      last = all.length;
      for (const chunk of chunks(file.lines.map((_, i) => i), file.lines)) {
        chunk.forEach((i) => (own[i] = all.length));
        all.push({
          file: file.path,
          lines: [],
          explanation: all.length === last ? `Create ${file.path} and type its first lines.` : `Type the next part of ${file.path}.`,
        });
      }
      continue;
    }
    // Lines no step claimed (blank or missed) go to the step that types the nearest line above (or below, at the top).
    own.forEach((o, i) => {
      if (o !== -1) last = o;
      else {
        own[i] = last!;
        if (file.lines[i].trim()) missed++;
      }
    });
  }
  if (missed) repairs.push(`${missed} line(s) weren’t in any step; they were added to the nearest step.`);

  const linesOf: number[][] = all.map(() => []); // the lines (0-based) that each planned step types
  for (const own of owner.values()) own.forEach((si, i) => linesOf[si].push(i));
  const canSkip = all.some((p, si) => !p.skip && linesOf[si].length);
  if (!canSkip) repairs.push('Every step with code was to be skipped, so none of them is.');
  const isSkipped = (si: number) => canSkip && !!all[si].skip;
  // Code skipped at the end is filled in before the last step that's shown, so the project is complete after it.
  const order = all.map((_, si) => si);
  const last = order.filter((si) => !isSkipped(si) && (linesOf[si].length || !all[si].lines.length)).pop()!;
  order.push(...order.splice(order.indexOf(last), 1));

  const typed = new Map(files.map((f) => [f.path, new Array<boolean>(f.lines.length).fill(false)]));
  const steps: Step[] = [];
  let given: Given[] = []; // code to fill in before the next step
  /** Adds some of a file's lines to the code so far, and returns the edit that does it. */
  const put = (file: ProjectFile, lines: number[]) => {
    const done = typed.get(file.path)!;
    const code = lines.map((i) => file.lines[i]).join('\n');
    const at = done.some(Boolean) ? { type: 'add' as const, file: file.path, anchor: { afterLine: done.slice(0, lines[0]).filter(Boolean).length } } : { type: 'new_file' as const, file: file.path };
    lines.forEach((i) => (done[i] = true));
    return { ...at, code };
  };
  /** Adds a step, with the code to fill in before it. */
  const add = (step: Omit<Step, 'id'>) => {
    steps.push({ id: steps.length + 1, ...step, ...(given.length ? { given } : {}) });
    given = [];
  };
  for (const si of order) {
    const planned = all[si];
    const file = byPath.get(planned.file);
    const mine = linesOf[si];
    if (isSkipped(si)) {
      if (file && mine.length) given.push(...splitAtTyped(mine, typed.get(file.path)!).map((block) => put(file, block)));
      continue;
    }
    const timestamp = validTime(planned.timestamp, durationSec);
    const note = planned.note?.trim() || undefined;
    const topic = planned.topic !== undefined ? { topic: planned.topic } : {};
    if (!file || !mine.length) {
      if (planned.lines.length) continue; // its lines went to earlier steps, or its file doesn't exist
      add({ type: 'explain', file: file?.path, explanation: planned.explanation, timestamp, ...topic });
      continue;
    }
    const blocks = splitAtTyped(mine, typed.get(file.path)!);
    if (blocks.length > 1) repairs.push(`A step in ${file.path} surrounded earlier code; it was split into ${blocks.length} steps.`);
    let first = true;
    for (const chunk of blocks.flatMap((block) => chunks(block, file.lines))) {
      add({ ...put(file, chunk), explanation: first ? planned.explanation : 'Keep going: type the next lines of this part.', timestamp, ...(note ? { note } : {}), ...topic });
      first = false;
    }
  }
  return { steps, repairs };
}

/** Splits a step's sorted line indices wherever an already-typed line sits between them. */
function splitAtTyped(lines: number[], typed: boolean[]): number[][] {
  const blocks: number[][] = [[lines[0]]];
  for (let k = 1; k < lines.length; k++) {
    const gapTyped = typed.slice(lines[k - 1] + 1, lines[k]).some(Boolean);
    if (gapTyped) blocks.push([lines[k]]);
    else blocks[blocks.length - 1].push(lines[k]);
  }
  return blocks;
}

/** Cuts a block into pieces of at most MAX_LINES non-blank lines (only when it's clearly too long), keeping blank lines with the piece above. */
function chunks(block: number[], fileLines: string[]): number[][] {
  const nonBlank = block.filter((i) => fileLines[i].trim()).length;
  if (nonBlank <= MAX_LINES + 1) return [block];
  const out: number[][] = [];
  let current: number[] = [];
  let count = 0;
  for (const i of block) {
    const blank = !fileLines[i].trim();
    if (!blank && count === MAX_LINES) {
      out.push(current);
      current = [];
      count = 0;
    }
    current.push(i);
    if (!blank) count++;
  }
  out.push(current);
  return out;
}

/** Keeps a timestamp only if it is a sensible number of seconds within the video. */
function validTime(t: number | undefined, durationSec: number): number | undefined {
  if (t === undefined || !Number.isFinite(t) || t < 0) return undefined;
  if (durationSec && t > durationSec) return undefined;
  return Math.round(t);
}
