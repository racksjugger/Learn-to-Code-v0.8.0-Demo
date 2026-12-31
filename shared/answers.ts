// The short-answer check on this computer. Claude checks written answers in a lesson; this is used
// when Claude can't be (not installed, not logged in, usage limit), and to compare answers while building.
import { checkTyped } from './codeCheck';
import type { Language, ShortQuestion } from './lesson';

/** Returns true if a short answer matches one of the question's accepted answers, with beginner-friendly leniency. */
export function answerMatches(answer: string, question: Pick<ShortQuestion, 'answerType' | 'accepted'>, language: Language): boolean {
  if (question.answerType === 'code') {
    const typed = tidyCode(answer);
    if (!typed.trim()) return question.accepted.some((a) => !!answer.trim() && a.trim() === answer.trim()); // the answer is a ;
    return question.accepted.some((a) => checkTyped(typed, tidyCode(a), language).ok);
  }
  const typed = normalizeText(answer);
  return !!typed && question.accepted.some((a) => normalizeText(a) === typed);
}

/**
 * Reduces a written answer to what matters: lowercase, single spaces, no punctuation at the ends, no leading "a"/"an"/"the",
 * no trailing "()". An answer that's only punctuation, such as the : after an if in Python, stays as it is.
 */
export function normalizeText(text: string): string {
  const plain = text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const bare = plain
    .replace(/^[\s"'`“”‘’]+|[\s"'`“”‘’.,!?;:]+$/g, '')
    .replace(/^(a|an|the) /, '')
    .replace(/\s*\(\s*\)$/, '');
  return bare || plain;
}

/** Removes what never matters in a short code answer: semicolons at the ends of lines, and the indentation that all its lines share. */
function tidyCode(code: string): string {
  const lines = code.replace(/;[ \t]*$/gm, '').split('\n');
  const shared = Math.min(...lines.filter((l) => l.trim()).map((l) => /^\s*/.exec(l)![0].length));
  return lines.map((l) => l.slice(shared)).join('\n');
}
