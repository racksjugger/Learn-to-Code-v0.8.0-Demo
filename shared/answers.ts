// The short-answer check on this computer. Claude checks written answers in a lesson; this is used
// when Claude can't be (not installed, not logged in, usage limit), and to compare answers while building.
import { checkTyped } from './codeCheck';
import type { Language, ShortQuestion } from './lesson';

/** Returns true if a short answer matches one of the question's accepted answers, with beginner-friendly leniency. */
export function answerMatches(answer: string, question: Pick<ShortQuestion, 'answerType' | 'accepted'>, language: Language): boolean {
  if (question.answerType === 'code') {
    const typed = dropEndSemicolons(answer);
    return !!typed.trim() && question.accepted.some((a) => checkTyped(typed, dropEndSemicolons(a), language).ok);
  }
  const typed = normalizeText(answer);
  return !!typed && question.accepted.some((a) => normalizeText(a) === typed);
}

/** Reduces a written answer to what matters: lowercase, single spaces, no punctuation at the ends, no leading "a"/"an"/"the", no trailing "()". */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/^[\s"'`“”‘’]+|[\s"'`“”‘’.,!?;:]+$/g, '')
    .replace(/^(a|an|the) /, '')
    .replace(/\s*\(\s*\)$/, '');
}

/** Removes semicolons at the ends of lines, which never matter in a short code answer. */
function dropEndSemicolons(code: string): string {
  return code.replace(/;[ \t]*$/gm, '');
}
