import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { askClaude, ClaudeError, type ClaudeOptions, type ClaudeReply } from '../src/claude/client';
import type { ScreenResult } from '../src/claude/prompts';
import { extractFrames } from '../src/media/ffmpeg';
import { readScreen } from '../src/media/screen';
import { CancelledError } from '../src/proc';

vi.mock('../src/claude/client', async (original) => ({ ...(await original<object>()), askClaude: vi.fn() }));
vi.mock('../src/media/ffmpeg', async (original) => ({ ...(await original<object>()), extractFrames: vi.fn() }));

let dir = ''; // the frames' temp folder
let asked: AbortSignal[];

/** Has Claude answer each batch with `answer(n)`, or wait until it's stopped if that gives nothing. */
function fakeClaude(answer: (n: number) => ScreenResult | Error | undefined) {
  vi.mocked(askClaude).mockImplementation(async (_, o: ClaudeOptions) => {
    const data = answer(asked.push(o.signal!));
    if (data instanceof Error) throw data;
    if (o.signal!.aborted) throw new CancelledError();
    if (!data) await new Promise((_resolve, reject) => o.signal!.addEventListener('abort', () => reject(new CancelledError())));
    return { data } as ClaudeReply<never>;
  });
}

/** Reads the screen of a video with 30 frames: five batches, three at once. */
const read = (signal?: AbortSignal) => readScreen({ ffmpeg: '', ffprobe: '' }, 'video.mp4', { model: 'opus', claude: { claudePath: '', signal }, durationSec: 60 });
const frame = (code: string): ScreenResult => ({ frames: [{ frame: 1, file: 'main.py', code }] });

beforeEach(() => {
  asked = [];
  vi.mocked(extractFrames).mockImplementation(async (_tools, _input, folder) => {
    dir = folder;
    const frames = Array.from({ length: 30 }, (_, i) => ({ file: path.join(folder, `f_${i}.jpg`), time: i * 2 }));
    await Promise.all(frames.map((f) => writeFile(f.file, 'x')));
    return frames;
  });
});

describe('reading the code on the screen', () => {
  it('stops the other batches when one fails, instead of using up Claude for nothing', async () => {
    fakeClaude((n) => (n === 2 ? new ClaudeError('limit', 'You’ve hit your limit.') : undefined));
    await expect(read()).rejects.toThrow('You’ve hit your limit.');
    expect(asked.map((signal) => signal.aborted)).toEqual([true, true, true]);
    expect(existsSync(dir)).toBe(false);
  });

  it('stops when the learner cancels', async () => {
    const cancel = new AbortController();
    fakeClaude((n) => void (n === 3 && setTimeout(() => cancel.abort())));
    await expect(read(cancel.signal)).rejects.toThrow('Cancelled');
    expect(asked).toHaveLength(3);
  });

  it('keeps what it read when Windows holds on to the temp folder for a moment', async () => {
    fakeClaude((n) => {
      if (n === 1) spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300)'], { cwd: dir }); // a folder that a program runs in can't be deleted
      return frame('x = 1');
    });
    expect((await read()).frames.map((f) => f.time)).toEqual([0, 12, 24, 36, 48]);
    expect(existsSync(dir)).toBe(false);
  });

  it('keeps the blank lines of the code', async () => {
    fakeClaude(() => frame('def a():  \r\n    pass\t\r\n\r\n\r\ndef b():\r\n    pass\r\n\r\n'));
    expect((await read()).frames[0].code).toBe('def a():\n    pass\n\n\ndef b():\n    pass');
  });
});
