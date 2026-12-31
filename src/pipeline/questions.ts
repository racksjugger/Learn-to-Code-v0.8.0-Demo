// Concept lessons without Claude: turning Claude's questions into lesson questions, the
// rules of the question checks, and ordering the lesson topic by topic. The Claude calls are in concepts.ts.
import { answerMatches, normalizeText } from '../../shared/answers';
import { languageId } from '../../shared/languages';
import type { Question, ShortQuestion, Step } from '../../shared/lesson';
import type { QuestionOut } from '../claude/prompts';

/** A question while it's checked: its number in the lesson, its topic, Claude's version (with the quote) and the lesson's. With a lesson request, also how much it matters (1 to 5). */
export type Draft = { id: number; topic: number; out: QuestionOut; question: Question; importance?: number };
/** A blind second answer: an option number (from 1), or a short answer. */
export type Solved = { choice: number; answer: string };
/** A failed check: the quote isn't in the transcript, the blind answer disagrees with the key, or the answer is in the question. */
export type Problem = { kind: 'quote' | 'answer' | 'giveaway'; text: string };

/** Lists the checks a question fails, given its blind answer and whether its quote was found. */
export function questionProblems(d: Draft, solved: Solved | undefined, quoteOk: boolean): Problem[] {
  const problems: Problem[] = [];
  const q = d.question;
  if (!quoteOk) problems.push({ kind: 'quote', text: 'Its quote wasn’t found in the transcript.' });
  if (!solved) problems.push({ kind: 'answer', text: 'The second check gave no answer to it.' });
  else if (q.kind === 'choice' && solved.choice - 1 !== q.answer) {
    const picked = q.options[solved.choice - 1]?.text;
    problems.push({ kind: 'answer', text: `A second person, answering without the key, picked ${picked ? `“${picked}”` : 'no valid option'} instead of “${q.options[q.answer].text}”.` });
  } else if (q.kind === 'short' && !answerMatches(solved.answer, q, q.language ?? '')) {
    problems.push({ kind: 'answer', text: `A second person, answering without the key, answered “${solved.answer}”, which isn’t an accepted answer.` });
  }
  if (q.kind === 'short' && givesAway(q)) problems.push({ kind: 'giveaway', text: 'The answer appears in the question itself.' });
  return problems;
}

/** Says whether a problem means the question can't be kept: a disagreeing answer or a giveaway. A missing quote is only counted. */
export function isSerious(p: Problem): boolean {
  return p.kind !== 'quote';
}

/** Returns true if one of a short answer's accepted answers appears, as whole words, in its question's text. */
export function givesAway(q: Pick<ShortQuestion, 'prompt' | 'accepted'>): boolean {
  const words = (text: string) => normalizeText(text).replace(/[^\p{L}\p{M}\p{N}$_#.:()-]+/gu, ' ').trim(); // in any alphabet: a lesson request can ask for one
  const prompt = ` ${words(q.prompt)} `;
  return q.accepted.some((a) => {
    const answer = words(a.replace(/;+\s*$/, ''));
    return answer.length >= 2 && prompt.includes(` ${answer} `);
  });
}

/** A question ready to become a step: the question, what's shown once it's answered, and its time in the video. */
export type PlannedQuestion = { question: Question; explanation: string; timestamp?: number };
/** A topic ready to become steps: its learn card, and the questions that follow its code. */
export type PlannedTopic = { id: number; title: string; learn: string; note?: string; timestamp?: number; questions: PlannedQuestion[] };

/** Turns one of Claude's questions into a lesson question, or says why it can't be used. */
export function toQuestion(q: QuestionOut): { question: Question } | { problem: string } {
  const prompt = q.prompt.trim();
  if (!prompt) return { problem: 'it has no question' };
  const language = languageId(q.language);
  const base = { prompt, hint: q.hint.trim(), ...(language ? { language } : {}), ...(q.code.trim() ? { code: q.code.replace(/\s+$/, '') } : {}) };
  if (q.kind === 'choice') {
    const options = q.options.map((o) => ({ text: o.text.trim(), why: o.why.trim() }));
    if (options.length < 2 || options.length > 6) return { problem: `it has ${options.length} options` };
    if (options.some((o) => !o.text)) return { problem: 'it has an empty option' };
    if (new Set(options.map((o) => o.text)).size < options.length) return { problem: 'it repeats an option' }; // name and Name are different options
    if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer >= options.length) return { problem: 'its answer isn’t one of its options' };
    return { question: { kind: 'choice', ...base, options, answer: q.answer } };
  }
  const accepted = [...new Set(q.accepted.map((a) => a.trim()).filter(Boolean))];
  if (!accepted.length) return { problem: 'it has no accepted answer' };
  return { question: { kind: 'short', ...base, answerType: q.answerType, accepted } };
}

/**
 * Orders a concept lesson topic by topic: each topic's learn card, then its code steps, then its
 * questions. Code steps keep their typing order, so replay still works; a step that goes back to an earlier topic
 * stays in the current one. Topics without code get their learn card and questions in place. Steps are numbered from 1.
 */
export function interleave(code: Step[], topics: PlannedTopic[]): Step[] {
  if (!topics.length) throw new Error('A concept lesson needs at least one topic.');
  const out: Step[] = [];
  let open = -1; // index of the topic whose learn card came last
  /** Closes the open topic with its questions and opens the topics up to index `to`, each with its learn card. */
  const advanceTo = (to: number) => {
    while (open < to) {
      if (open >= 0) out.push(...questionSteps(topics[open]));
      open++;
      const t = topics[open];
      out.push({ id: 0, type: 'explain', topic: t.id, explanation: t.learn, ...(t.timestamp !== undefined ? { timestamp: t.timestamp } : {}) });
    }
  };
  for (const step of code) {
    advanceTo(Math.max(open, 0, topics.findIndex((t) => t.id === step.topic)));
    const t = topics[open];
    out.push({ ...step, topic: t.id, ...(step.timestamp === undefined && t.timestamp !== undefined ? { timestamp: t.timestamp } : {}) });
  }
  advanceTo(topics.length - 1);
  out.push(...questionSteps(topics[open]));
  return out.map((s, i) => ({ ...s, id: i + 1 }));
}

/** Turns a topic's questions into question steps. */
function questionSteps(t: PlannedTopic): Step[] {
  return t.questions.map((q) => ({ id: 0, type: 'question', topic: t.id, explanation: q.explanation, question: q.question, ...(q.timestamp !== undefined ? { timestamp: q.timestamp } : {}) }));
}
