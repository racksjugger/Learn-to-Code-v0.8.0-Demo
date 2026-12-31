import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractFrames, findFfmpeg, toWav, type Ffmpeg } from '../src/media/ffmpeg';
import { run } from '../src/proc';
import { readVideoFile } from '../src/sources/file';

let tools: Ffmpeg | undefined;
try {
  tools = findFfmpeg();
} catch {
  // ffmpeg isn't installed on this computer
}

describe.skipIf(!tools)('reading video files with the real ffmpeg', { timeout: 60_000 }, () => {
  let dir: string;
  const at = (name: string) => path.join(dir, name);
  /** Makes a small video or sound file. */
  const make = (name: string, ...args: string[]) => run(tools!.ffmpeg, ['-nostdin', '-f', 'lavfi', '-i', ...args, at(name)], { notFound: '' });

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ltc-video-100%d José-'));
    await Promise.all([make('silent.mp4', 'testsrc=d=2:s=320x180:r=10'), make('sound.mp4', 'sine=d=2')]);
  });
  afterAll(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));

  it('goes on without the sound of a video that has none', async () => {
    await toWav(tools!, at('silent.mp4'), at('silent.wav'), { durationSec: 2 });
    await toWav(tools!, at('sound.mp4'), at('sound.wav'), { durationSec: 2 });
    expect((await stat(at('silent.wav'))).size).toBe(0);
    expect((await stat(at('sound.wav'))).size).toBeGreaterThan(60_000);
  });

  it('samples frames, also into a folder with a % in its name, and none from a file without a picture', async () => {
    await mkdir(at('frames'));
    const frames = await extractFrames(tools!, at('silent.mp4'), at('frames'), { durationSec: 2 });
    expect(frames.map((f) => [f.time, existsSync(f.file)])).toContainEqual([0, true]);
    expect(await extractFrames(tools!, at('sound.mp4'), at('frames'), { durationSec: 2 })).toEqual([]);
  });

  it('says so when a file isn’t a video, is gone, or is still being copied', async () => {
    await Promise.all(['notes.mp4', 'busy.mp4'].map((name) => writeFile(at(name), 'Buy milk')));
    const lock = spawn('powershell', ['-NoProfile', '-Command', "$f = [IO.File]::Open($env:LOCK_FILE, 'Open', 'ReadWrite', 'None'); 'locked'; [Console]::In.ReadLine()"], { env: { ...process.env, LOCK_FILE: at('busy.mp4') } });
    await new Promise((resolve) => lock.stdout.once('data', resolve));
    const read = (name: string) => readVideoFile(at(name), tools!).then((v) => v.title, (e: Error) => e.message);
    expect(await Promise.all(['silent.mp4', 'notes.mp4', 'gone.mp4', 'busy.mp4'].map(read))).toEqual([
      'silent',
      expect.stringMatching(/^“notes.mp4” can’t be read as a video\./),
      expect.stringMatching(/^“gone.mp4” wasn’t found\./),
      expect.stringMatching(/^“busy.mp4” can’t be opened .* it’s still being copied or downloaded\.$/),
    ]);
    await new Promise((resolve) => lock.once('close', resolve).stdin.end('\n'));
  });
});
