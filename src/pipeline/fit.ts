// How long a lesson takes, and shortening it to the length the learner asked for. No Claude.
import type { Step } from '../../shared/lesson';
import { plural } from '../../shared/messages';
import { isCodeStep } from '../../shared/replay';
import { buildSteps, type PlannedStep, type ProjectFile } from './steps';

// shortcut: a rough beginner pace, in minutes; tune with real learners
const QUESTION = 0.8;
const LEARN_CARD = 0.5;
const STEP = 0.4;
const CHARACTER = 1 / 70;

/** Estimates how many minutes a beginner needs for some steps: typing the code, reading, and answering the questions. */
function estimate(steps: Step[]): number {
  return steps.reduce((sum, s) => {
    if (s.type === 'question') return sum + QUESTION;
    if (isCodeStep(s)) return sum + STEP + ((s.code ?? '').length + 1) * CHARACTER;
    return sum + (s.topic === undefined ? STEP : LEARN_CARD);
  }, 0);
}

/** Returns a lesson's estimated length in whole minutes: at least 5, unless the learner asked for less. */
export function lessonMinutes(steps: Step[], asked?: number): number {
  return Math.max(Math.min(5, asked || 5), Math.round(estimate(steps)));
}

/**
 * Shortens a lesson to the minutes asked for: fills in the code of the least important step or leaves out the least
 * important question, over and over, until the estimate fits. At least one code step and one question per topic stay.
 */
export function fitToMinutes<Q extends { topic: number; importance?: number }>(
  minutes: number,
  lesson: { files: ProjectFile[]; plan: PlannedStep[]; topics?: number; questions?: Q[] },
): { plan: PlannedStep[]; questions: Q[]; note: string } {
  const plan = lesson.plan.map((s) => ({ ...s }));
  let questions = lesson.questions ?? [];
  /** Estimates the lesson as it is now. */
  const now = () => estimate(lesson.files.length ? buildSteps(lesson.files, plan, 0).steps : []) + questions.length * QUESTION + (lesson.topics ?? 0) * LEARN_CARD;
  const needed = new Set<PlannedStep>(); // skipping these doesn't make the lesson shorter
  let total = now();
  while (total > minutes * 1.1) {
    const typing = plan.filter((s) => !s.skip && s.lines.length);
    const steps = plan.filter((s) => !s.skip && !needed.has(s) && (!s.lines.length || typing.length > 1));
    const spare = questions.filter((q) => questions.some((other) => other !== q && other.topic === q.topic));
    // When several matter equally little, code goes before questions, and what comes later in the video first.
    const least = [...steps.reverse(), ...spare.reverse()].sort((a, b) => (a.importance ?? 3) - (b.importance ?? 3))[0];
    if (!least) break;
    const step = steps.find((s) => s === least);
    if (step) step.skip = true;
    else questions = questions.filter((q) => q !== least);
    const shorter = now();
    if (step && shorter >= total) {
      step.skip = false;
      needed.add(step);
    } else total = shorter;
  }
  const filledIn = plan.filter((s, i) => s.skip && !lesson.plan[i].skip && s.lines.length).length;
  return { plan, questions, note: lengthNote(minutes, total, filledIn, (lesson.questions ?? []).length - questions.length) };
}

/** Tells the learner what was done about the length they asked for; empty if the lesson fitted as it was. */
function lengthNote(asked: number, total: number, filledIn: number, leftOut: number): string {
  const about = `about ${plural(Math.max(1, Math.round(total)), 'minute')}`;
  if (total > asked * 1.25) return `It can’t be made shorter than ${about}.`;
  if (total < asked * 0.75 && !filledIn && !leftOut) return `The video only has enough for ${about}.`;
  const changes = [
    filledIn && `the code of ${plural(filledIn, 'less important step')} is filled in for you`,
    leftOut && `${plural(leftOut, 'less important question')} ${leftOut === 1 ? 'was' : 'were'} left out`,
  ].filter(Boolean);
  return changes.length ? `To make it about ${plural(asked, 'minute')} long, ${changes.join(' and ')}.` : '';
}
