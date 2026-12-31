// Checking a learner's short answer: Claude checks every written answer; when Claude can't be
// used, the check on this computer (shared/answers.ts) decides instead, so a learner never gets stuck.
import { answerMatches } from '../shared/answers';
import type { Language, ShortQuestion } from '../shared/lesson';
import type { AnswerVerdict } from '../shared/messages';
import { askClaude, ClaudeError, type ClaudeOptions } from './claude/client';
import * as prompts from './claude/prompts';
import { UserError } from './proc';

export type AnswerToCheck = { question: ShortQuestion; explanation: string; answer: string; language: Language };

const TIMEOUT_MS = 45_000;
const REMEMBERED = 200;
const verdicts = new Map<string, AnswerVerdict>(); // the same answer to the same question gets the same verdict, without waiting again

/** Asks Claude (the fast model) whether an answer is right, falling back to the check on this computer when Claude can't answer. */
export async function checkShortAnswer(input: AnswerToCheck, model: string, opts: ClaudeOptions): Promise<AnswerVerdict> {
  const key = JSON.stringify({ ...input, answer: input.answer.trim() });
  const known = verdicts.get(key);
  if (known) return known;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  try {
    const { question: q } = input;
    const reply = await askClaude(
      {
        label: 'check answer',
        model,
        effort: 'low',
        system: prompts.ANSWER_SYSTEM,
        prompt: prompts.answerPrompt({ prompt: q.prompt, code: q.code, language: input.language, answerType: q.answerType, accepted: q.accepted, explanation: input.explanation }, input.answer),
        schema: prompts.AnswerResult,
      },
      { ...opts, signal: timeout.signal },
    );
    const verdict = { right: reply.data.right, feedback: reply.data.feedback };
    if (verdicts.size >= REMEMBERED) verdicts.delete(verdicts.keys().next().value!);
    verdicts.set(key, verdict);
    return verdict;
  } catch (e) {
    opts.log?.(`Couldn’t check an answer with Claude: ${(e as Error).message}`);
    const right = answerMatches(input.answer, input.question, input.language);
    return { right, feedback: right ? '' : 'Not quite.', offline: whyOffline(e, timeout.signal.aborted) };
  } finally {
    clearTimeout(timer);
  }
}

/** Says in a few words why Claude couldn't check an answer, for the note under it. */
function whyOffline(e: unknown, timedOut: boolean): string {
  if (timedOut) return 'it took too long to answer';
  if (e instanceof UserError && !(e instanceof ClaudeError)) return 'Claude Code couldn’t be started'; // it isn't there, or it's blocked
  if (!(e instanceof ClaudeError)) return 'it couldn’t be reached';
  if (e.kind === 'login') return 'Claude Code isn’t logged in';
  if (e.kind === 'limit') return 'you’ve reached your Claude usage limit';
  if (e.kind === 'model') return 'the checking model can’t be used';
  return 'it couldn’t be reached';
}
