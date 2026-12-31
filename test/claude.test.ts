// The calls to Claude Code, with a fake `claude` program: its errors, a check that never ends, and checking answers.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ShortQuestion } from '../shared/lesson';
import { checkShortAnswer } from '../src/answerCheck';
import { checkModel, resultError, StreamParser } from '../src/claude/client';
import { CancelledError, run, UserError } from '../src/proc';

vi.mock('../src/proc', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/proc')>()), run: vi.fn() }));
afterEach(() => void vi.restoreAllMocks());

const opts = { claudePath: 'C:/none/claude.exe' };
/** Makes Claude answer every call with this JSON. */
const answers = (json: unknown) =>
  vi.mocked(run).mockReset().mockImplementation(async (_cmd, _args, o) => {
    o.onLine?.('stdout', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: json }));
    return { code: 0, stdout: '', stderr: '' };
  });
/** Makes every call to Claude go on until it's stopped, and lets the waiting be cut short. */
const neverAnswers = () => {
  vi.mocked(run).mockReset().mockImplementation((_cmd, _args, o) => new Promise((_, reject) => o.signal?.addEventListener('abort', () => reject(new CancelledError()))));
};

describe('Claude Code’s errors', () => {
  it.each(['You’ve hit your limit · resets 3pm', 'You’ve hit your session limit · resets 3pm', 'You’ve hit your weekly limit', 'You’ve hit your monthly spend limit.', 'Claude AI usage limit reached', 'You’re out of extra usage'])('knows a usage limit by its words: %s', (result) => {
    expect(resultError({ type: 'result', is_error: true, result }, {})).toMatchObject({ kind: 'limit' });
  });

  /** A parser that has read an event about the usage limits: Claude Code's status, and each window's status and share used. */
  const limits = (status: string, fiveHour: [string, number], sevenDay: [string, number]) => {
    const parser = new StreamParser();
    const window = ([status, utilization]: [string, number], resetsAt: number) => ({ status, utilization, resetsAt });
    parser.push(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status, rateLimitType: 'five_hour', resetsAt: 1000, unifiedWindows: { five_hour: window(fiveHour, 1000), seven_day: window(sevenDay, 9000) } } }));
    return parser;
  };

  it('says when the limit that was reached resets, and not the other one that’s nearly reached', () => {
    const parser = limits('rejected', ['rejected', 1], ['allowed_warning', 0.8]);
    expect(resultError({ type: 'result', is_error: true, api_error_status: 429, result: 'You’ve hit your session limit' }, parser)).toMatchObject({ kind: 'limit', resetsAt: 1000 });
    expect(limits('allowed_warning', ['allowed', 0.95], ['allowed_warning', 0.8]).rateLimit).toMatchObject({ window: 'five_hour', utilization: 0.95 }); // for the Building screen
  });

  it('doesn’t take every error for a usage limit when extra usage goes on past one', () => {
    const parser = limits('allowed', ['rejected', 1.1], ['allowed', 0.4]);
    expect(resultError({ type: 'result', is_error: true, api_error_status: 500, result: 'API Error: 500 Internal server error' }, parser)?.message).toMatch(/^Claude couldn’t finish: API Error/);
  });

  it('skips lines that aren’t events', () => {
    const parser = new StreamParser();
    for (const line of ['', 'null', '7', '"text"', '[]', '{', '{"type":"result","is_error":false,"subtype":"success","modelUsage":{"m":null}}']) parser.push(line);
    expect(resultError(parser.result!, parser)).toBeUndefined();
  });
});

describe('checking a model', () => {
  it('returns its full name', async () => {
    answers({ ok: true });
    expect(await checkModel('opus', opts)).toMatchObject({ fullName: 'opus' });
  });

  it('gives up when Claude Code never answers, so that the next build can try again', async () => {
    neverAnswers();
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(20));
    const error = await checkModel('opus', opts).catch((e) => e);
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toMatch(/didn’t answer/);
  });
});

describe('checking a written answer', () => {
  const question: ShortQuestion = { kind: 'short', prompt: 'What does this print?', code: 'print(1 + 2)', answerType: 'text', accepted: ['3'], hint: '' };
  const check = (answer: string, more: Partial<ShortQuestion> = {}) => checkShortAnswer({ question: { ...question, ...more }, explanation: '', answer, language: 'python' }, 'haiku', opts);

  it('asks Claude once for the same answer, but again for another piece of code', async () => {
    answers({ right: false, feedback: 'Add 1 and 2.' });
    expect(await check('4')).toEqual({ right: false, feedback: 'Add 1 and 2.' });
    expect(await check(' 4 ')).toEqual({ right: false, feedback: 'Add 1 and 2.' });
    expect(run).toHaveBeenCalledTimes(1);
    answers({ right: false, feedback: 'Take 1 from 4.' });
    expect(await check('4', { code: 'print(4 - 1)' })).toEqual({ right: false, feedback: 'Take 1 from 4.' });
  });

  it('checks on this computer when Claude can’t, says why, and asks Claude again the next time', async () => {
    vi.mocked(run).mockReset().mockRejectedValue(new UserError('not found'));
    expect(await check('3')).toEqual({ right: true, feedback: '', offline: 'Claude Code couldn’t be started' });
    expect(await check('5')).toEqual({ right: false, feedback: 'Not quite.', offline: 'Claude Code couldn’t be started' });
    answers({ right: true, feedback: 'Yes.' });
    expect(await check('3')).toEqual({ right: true, feedback: 'Yes.' });
  });

  it('doesn’t wait for Claude for more than 45 seconds', async () => {
    vi.useFakeTimers();
    try {
      neverAnswers();
      const verdict = check('6');
      await vi.advanceTimersByTimeAsync(45_000);
      expect(await verdict).toEqual({ right: false, feedback: 'Not quite.', offline: 'it took too long to answer' });
    } finally {
      vi.useRealTimers();
    }
  });
});
