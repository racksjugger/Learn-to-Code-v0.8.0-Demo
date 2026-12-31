import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resultError, StreamParser } from '../src/claude/client';
import { changedShare, pickDistinctFrames, progressSeconds } from '../src/media/ffmpeg';
import { screenEvidence } from '../src/media/screen';
import { parseWhisperJson, pickCard } from '../src/media/whisper';
import { bestAttempt, expectedSeconds, higherScoreUnlikely, nextAttempt, recordSpeed } from '../src/pipeline/attempts';
import type { Attempt } from '../shared/lesson';

/** Feeds a recorded stream-json file through a parser. */
function parse(file: string) {
  const tokens = { in: 0, out: 0 };
  const models: string[] = [];
  const parser = new StreamParser({ onTokens: (i, o) => ((tokens.in += i), (tokens.out += o)), onModel: (m) => models.push(m) });
  for (const line of readFileSync(`test/fixtures/stream/${file}`, 'utf8').split('\n')) parser.push(line);
  return { parser, tokens, models };
}

describe('Claude stream-json (recorded with Claude Code 2.1.328)', () => {
  it('reads the model, token counts, usage limits and the structured answer', () => {
    const { parser, tokens, models } = parse('ok.jsonl');
    expect(models).toEqual(['claude-haiku-5-5']);
    expect([parser.tokensIn, parser.tokensOut]).toEqual([1525, 73]);
    expect([tokens.in, Math.round(tokens.out)]).toEqual([1525, 73]); // live estimates end at the exact count
    expect(parser.rateLimit).toEqual({ status: 'allowed', window: 'seven_day', utilization: 0.5, resetsAt: 1800500000 });
    expect(parser.maxOutputTokens).toBe(128000);
    expect(parser.result?.structured_output).toEqual({ word: 'ok', n: 7 });
    expect(resultError(parser.result!, parser)).toBeUndefined();
  });

  it('turns an unknown model into a model error that uses no tokens', () => {
    const { parser } = parse('bad-model.jsonl');
    expect(parser.tokensIn + parser.tokensOut).toBe(0);
    expect(resultError(parser.result!, parser)).toMatchObject({ kind: 'model' });
  });

  it('explains answers cut off at the output limit, and usage limits', () => {
    const ok = { type: 'result' as const, subtype: 'success', is_error: false };
    expect(resultError(ok, { stopReason: 'max_tokens' })).toMatchObject({ kind: 'cut-off' });
    const limited = { type: 'result' as const, is_error: true, result: 'You’ve hit your limit · resets 3:40am', api_error_status: 429 };
    expect(resultError(limited, { rateLimit: { status: 'rejected', window: 'five_hour', utilization: 1, resetsAt: 99 } })).toMatchObject({ kind: 'limit', resetsAt: 99 });
  });
});

describe('the graphics card for Whisper', () => {
  /** whisper-cli's line for a graphics card (type 1: its own, 2: built into the processor). */
  const line = (name: string, type: number, n: number) => `whisper_backend_init_gpu: found GPU device ${n}: ${name} (type: ${type}, cnt: ${n})\n`;

  it('prefers a card of its own over a built-in one that Windows lists first', () => {
    expect(pickCard(line('Vulkan0', 2, 0) + line('Vulkan1', 1, 1))).toEqual({ device: 1, engine: 'gpu' });
    expect(pickCard(line('Vulkan0', 1, 0) + line('Vulkan1', 2, 1))).toEqual({ device: 0, engine: 'gpu' });
  });

  it('uses a built-in card when it’s the only one, and none when there is none', () => {
    expect(pickCard(line('Vulkan0', 2, 0))).toEqual({ device: 0, engine: 'igpu' });
    expect(pickCard('whisper_backend_init_gpu: device 0: CPU (type: 0)\nwhisper_backend_init_gpu: no GPU found\n')).toBeUndefined();
  });
});

describe('Whisper JSON', () => {
  it('reads timed segments and drops non-speech markers', () => {
    const json = {
      transcription: [
        { timestamps: { from: '00:00:00,000', to: '00:00:04,000' }, offsets: { from: 0, to: 4000 }, text: ' Let’s get element by ID.' },
        { offsets: { from: 4000, to: 6500 }, text: ' [BLANK_AUDIO]' },
        { offsets: { from: 6500, to: 9000 }, text: ' (music) Now add an event listener' },
      ],
    };
    expect(parseWhisperJson(json)).toEqual([
      { start: 0, end: 4, text: 'Let’s get element by ID.' },
      { start: 6.5, end: 9, text: 'Now add an event listener' },
    ]);
    expect(() => parseWhisperJson({})).toThrow(/no transcription/);
  });
});

describe('frames', () => {
  const frame = (fill: number, changed = 0) => {
    const a = new Uint8Array(1000).fill(fill);
    for (let i = 0; i < changed; i++) a[i] = 255 - fill;
    return a;
  };

  it('counts only clear brightness changes, not compression noise', () => {
    expect(changedShare(frame(10), frame(30))).toBe(0); // 20 levels: noise
    expect(changedShare(frame(10), frame(10, 50))).toBe(0.05);
  });

  it('keeps frames with new code, the last frame before a scene change, and the last frame', () => {
    const thumbs = [frame(0), frame(0, 1), frame(0, 3), frame(0, 5), frame(200), frame(200), frame(200, 1)];
    // 0 first; 1 too small a change; 2 enough; 3 enough; 4 a scene change (3 already kept); 5 same; 6 last, slightly changed
    expect(pickDistinctFrames(thumbs, { minChanged: 0.002, cut: 0.2 })).toEqual([0, 2, 3, 4, 6]);
    expect(pickDistinctFrames([frame(0), frame(0, 1), frame(0, 1), frame(200)], { minChanged: 0.002, cut: 0.2 })).toEqual([0, 2, 3]);
  });

  it('reads ffmpeg progress times', () => {
    expect(progressSeconds('frame=  120 fps= 60 q=-0.0 size=N/A time=00:01:23.45 bitrate=N/A')).toBeCloseTo(83.45);
    expect(progressSeconds('nothing here')).toBeUndefined();
  });

  it('formats screen code as evidence, skipping frames that add nothing new', () => {
    const text = screenEvidence([
      { time: 10, file: 'script.js', code: 'let a = 1;' },
      { time: 14, file: 'script.js', code: 'let a = 1;' },
      { time: 18, file: 'script.js', code: 'let a = 1;\nlet b = 2;' },
      { time: 30, file: 'style.css', code: 'body {}' },
    ]);
    expect(text.match(/--- \[/g)).toHaveLength(3);
    expect(text).toContain('--- [0:18] script.js ---\nlet a = 1;\nlet b = 2;');
  });
});

describe('attempts', () => {
  const a = (score: number, kind: Attempt['kind'] = 'write'): Attempt => ({ kind, evidence: [], score, seconds: 1, tokensIn: 0, tokensOut: 0 });

  it('stops after one attempt without a minimum or once it is reached', () => {
    expect(nextAttempt([], undefined, ['captions'], ['speech', 'screen'])).toEqual({ kind: 'write', evidence: ['captions'] });
    expect(nextAttempt([a(70)], undefined, ['captions'], ['speech', 'screen'])).toBeUndefined();
    expect(nextAttempt([a(92)], 90, ['captions'], ['speech', 'screen'])).toBeUndefined();
  });

  it('adds speech, then screen code, then makes repair passes, with no cap', () => {
    expect(nextAttempt([a(70)], 90, ['captions', 'screen'], ['speech', 'screen'])).toEqual({ kind: 'write', evidence: ['captions', 'screen', 'speech'] });
    expect(nextAttempt([a(70)], 90, ['captions'], ['speech', 'screen'])).toEqual({ kind: 'write', evidence: ['captions', 'speech'] });
    expect(nextAttempt([a(70), a(75)], 90, ['captions', 'speech'], ['speech', 'screen'])).toEqual({ kind: 'write', evidence: ['captions', 'speech', 'screen'] });
    expect(nextAttempt([a(70), a(75)], 90, ['captions', 'speech'], ['speech'])).toEqual({ kind: 'repair', evidence: ['captions', 'speech'] });
    const many = Array.from({ length: 50 }, () => a(80, 'repair'));
    expect(nextAttempt(many, 90, ['captions', 'speech', 'screen'], ['speech', 'screen'])?.kind).toBe('repair');
  });

  it('calls a higher score highly unlikely when two repair passes raise the best by less than a point', () => {
    expect(higherScoreUnlikely([a(80), a(84, 'repair'), a(84.3, 'repair'), a(84.5, 'repair')], true)).toBe(true);
    expect(higherScoreUnlikely([a(80), a(80, 'repair'), a(80, 'repair')], true)).toBe(true);
    expect(higherScoreUnlikely([a(80), a(84, 'repair'), a(86, 'repair')], true)).toBe(false); // still improving
    expect(higherScoreUnlikely([a(80), a(80, 'repair'), a(80, 'repair')], false)).toBe(false); // evidence left to try
    expect(higherScoreUnlikely([a(80), a(81), a(80, 'repair')], true)).toBe(false); // only one repair pass
    expect(bestAttempt([a(80), a(84), a(84), a(70)])).toBe(1);
  });

  it('learns how long work takes, favoring recent runs', () => {
    let speeds = recordSpeed({}, 'project@opus', 40);
    speeds = recordSpeed(speeds, 'project@opus', 20);
    expect(speeds['project@opus']).toEqual({ seconds: 30, n: 2 });
    for (let i = 0; i < 20; i++) speeds = recordSpeed(speeds, 'project@opus', 10);
    expect(expectedSeconds(speeds, 'project@opus', 60)).toBeLessThan(11);
    expect(expectedSeconds(speeds, 'steps@opus', 60)).toBe(60);
  });
});
