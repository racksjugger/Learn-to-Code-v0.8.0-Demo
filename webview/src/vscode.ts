import { answerMatches } from '../../shared/answers';
import type { ShortQuestion, Language } from '../../shared/lesson';
import type { AnswerVerdict, FromWebview, ToWebview } from '../../shared/messages';
import { onePressEach } from './presses';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi();
const waiting = new Map<number, (verdict: AnswerVerdict) => void>();
let nextRequest = 1;
const NO_REPLY_MS = 90_000; // the extension gives up on Claude well before this

/** Sends a message to the extension host. */
export function send(message: FromWebview): void {
  vscode.postMessage(message);
}

/**
 * Asks the extension to have Claude check a short answer. If no verdict ever comes back, the
 * answer is checked here instead, so the learner never waits forever.
 */
export function checkAnswer(stepId: number, answer: string, question: ShortQuestion, language: Language): Promise<AnswerVerdict> {
  const requestId = nextRequest++;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(requestId);
      const right = answerMatches(answer, question, language);
      resolve({ right, feedback: right ? '' : 'Not quite.', offline: 'it didn’t answer in time' });
    }, NO_REPLY_MS);
    waiting.set(requestId, (verdict) => {
      clearTimeout(timer);
      resolve(verdict);
    });
    send({ type: 'checkAnswer', requestId, stepId, answer });
  });
}

onePressEach(window);

window.addEventListener('message', ({ data }: MessageEvent<ToWebview>) => {
  if (data?.type !== 'answerChecked') return;
  const { type: _type, requestId, ...verdict } = data;
  waiting.get(requestId)?.(verdict);
  waiting.delete(requestId);
});
