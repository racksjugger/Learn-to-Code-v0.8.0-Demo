// Reading code off the screen: sample frames, send them to Claude in batches, and keep the code
// it reads as text. The frames are deleted afterwards; only the text is cached.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { formatTime } from '../../shared/messages';
import { askClaude, type ClaudeOptions } from '../claude/client';
import { SCREEN_SYSTEM, ScreenResult, screenPrompt } from '../claude/prompts';
import { fileKey, normLine } from '../confidence';
import { extractFrames, type Ffmpeg, type Frame } from './ffmpeg';

export type ScreenFrame = { time: number; file: string; code: string };
export type ScreenCode = { model: string; frames: ScreenFrame[] };

export type ScreenOptions = {
  model: string;
  claude: ClaudeOptions;
  durationSec: number;
  batchSize?: number;
  parallel?: number;
  signal?: AbortSignal;
  /** Reports progress: the share of frames extracted, then of batches read. */
  onProgress?: (phase: 'frames' | 'reading', fraction: number, detail: { batches: number; done: number }) => void;
  log?: (line: string) => void;
};

/** Samples frames from a video file and has Claude read the code in each, returning the code with times and file names. */
export async function readScreen(tools: Ffmpeg, video: string, o: ScreenOptions): Promise<ScreenCode> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'learn-to-code-frames-'));
  try {
    const frames = await extractFrames(tools, video, dir, {
      durationSec: o.durationSec,
      signal: o.signal,
      onProgress: (f) => o.onProgress?.('frames', f, { batches: 0, done: 0 }),
    });
    o.log?.(`Screen: ${frames.length} distinct frames to read.`);
    const size = o.batchSize ?? 6;
    const batches: Frame[][] = [];
    for (let i = 0; i < frames.length; i += size) batches.push(frames.slice(i, i + size));
    const results: ScreenFrame[][] = new Array(batches.length);
    let done = 0;
    let next = 0;
    const stop = new AbortController();
    if (o.claude.signal?.aborted) stop.abort();
    o.claude.signal?.addEventListener('abort', () => stop.abort(), { once: true });
    const worker = async () => {
      while (next < batches.length) {
        const index = next++;
        results[index] = await readBatch(batches[index], o.model, { ...o.claude, signal: stop.signal });
        done++;
        o.onProgress?.('reading', done / batches.length, { batches: batches.length, done });
      }
    };
    o.onProgress?.('reading', 0, { batches: batches.length, done: 0 });
    const workers = Array.from({ length: Math.min(o.parallel ?? 3, batches.length) }, worker);
    try {
      await Promise.all(workers);
    } finally {
      stop.abort(); // when one batch failed, the others would only use up the learner's Claude usage
      await Promise.allSettled(workers);
    }
    return { model: o.model, frames: results.flat().sort((a, b) => a.time - b.time) };
  } finally {
    // Windows can hold on to a file for a moment. If the folder can't be deleted, that isn't worth losing the work for.
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch((e: Error) => o.log?.(`Couldn’t delete the temporary folder ${dir}: ${e.message}`));
  }
}

/** Sends one batch of frames to Claude and returns what it read in each. */
async function readBatch(batch: Frame[], model: string, claude: ClaudeOptions): Promise<ScreenFrame[]> {
  const images = await Promise.all(
    batch.map(async (f, i) => ({
      mediaType: 'image/jpeg' as const,
      base64: (await readFile(f.file)).toString('base64'),
      caption: `Frame ${i + 1} (at ${formatTime(f.time)}):`,
    })),
  );
  const reply = await askClaude(
    { label: 'screen', model, effort: 'low', system: SCREEN_SYSTEM, prompt: screenPrompt(batch.length), images, schema: ScreenResult },
    claude,
  );
  return reply.data.frames
    .filter((r) => r.frame >= 1 && r.frame <= batch.length && r.code.trim())
    .map((r) => ({ time: batch[r.frame - 1].time, file: r.file.trim(), code: r.code.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trimEnd() }));
}

/** Keeps the frames inside a time range (for mini lessons). */
export function framesIn(screen: ScreenCode, from: number, to: number): ScreenFrame[] {
  return screen.frames.filter((f) => f.time >= from && f.time < to);
}

/**
 * Formats screen code as evidence for a prompt: for each file, only frames that show lines not seen in that file before,
 * plus the last frame of each file (its most complete state), in time order.
 */
export function screenEvidence(frames: ScreenFrame[]): string {
  const seen = new Map<string, Set<string>>();
  const lastOfFile = new Map<string, ScreenFrame>();
  for (const f of frames) lastOfFile.set(fileKey(f.file), f);
  const out: string[] = [];
  for (const f of frames) {
    const key = fileKey(f.file);
    const lines = seen.get(key) ?? new Set<string>();
    seen.set(key, lines);
    const norms = f.code.split('\n').map(normLine).filter(Boolean);
    const isNew = norms.some((n) => !lines.has(n));
    norms.forEach((n) => lines.add(n));
    if (!isNew && lastOfFile.get(key) !== f) continue;
    out.push(`--- [${formatTime(f.time)}] ${f.file || '(file name not visible)'} ---\n${f.code}`);
  }
  return out.join('\n\n');
}
