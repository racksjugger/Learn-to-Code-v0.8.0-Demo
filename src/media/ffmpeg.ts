// ffmpeg adapter: finds ffmpeg, reads a video's length, makes audio for Whisper, and samples
// frames for screen reading (one at each scene change plus one every few seconds, near-duplicates dropped).
import { existsSync, readdirSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { errorLine, run, UserError, which } from '../proc';

export type Ffmpeg = { ffmpeg: string; ffprobe: string };

const MISSING = 'ffmpeg wasn’t found. Install it (in PowerShell: winget install --id Gyan.FFmpeg -e --source winget), restart VS Code, or set learnToCode.ffmpegPath.';

/** Finds ffmpeg and ffprobe: the setting (the ffmpeg program or its folder), then PATH, then winget's folders on Windows. */
export function findFfmpeg(setting?: string): Ffmpeg {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const candidates: string[] = [];
  const s = setting?.trim();
  if (s) candidates.push(/ffmpeg(\.exe)?$/i.test(s) ? s : path.join(s, `ffmpeg${exe}`));
  const onPath = which('ffmpeg');
  if (onPath) candidates.push(onPath);
  const local = process.env.LOCALAPPDATA;
  if (local) {
    candidates.push(path.join(local, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'));
    const packages = path.join(local, 'Microsoft', 'WinGet', 'Packages');
    for (const pkg of safeList(packages).filter((d) => /^Gyan\.FFmpeg/i.test(d))) {
      for (const build of safeList(path.join(packages, pkg))) candidates.push(path.join(packages, pkg, build, 'bin', 'ffmpeg.exe'));
    }
  }
  const ffmpeg = candidates.find((c) => existsSync(c));
  if (!ffmpeg) throw new UserError(MISSING);
  const probe = path.join(path.dirname(ffmpeg), `ffprobe${exe}`);
  return { ffmpeg, ffprobe: existsSync(probe) ? probe : (which('ffprobe') ?? probe) };
}

/** Lists a folder's entries, or nothing if it can't be read. */
function safeList(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Returns a media file's length in seconds (0 if it doesn't say). Throws if the file isn't one that ffmpeg can read. */
export async function probeDuration(tools: Ffmpeg, file: string, signal?: AbortSignal): Promise<number> {
  const res = await run(tools.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', path.resolve(file)], {
    signal,
    notFound: MISSING,
  });
  if (res.code !== 0) throw new UserError(`“${path.basename(file)}” can’t be read as a video. It may be damaged, or still being copied or downloaded.`);
  return Number(res.stdout.trim()) || 0;
}

/** Reads ffmpeg's "time=00:01:23.45" progress lines as seconds. */
export function progressSeconds(line: string): number | undefined {
  const m = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(line);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : undefined;
}

/** What ffmpeg says when a file has no sound, or no picture. */
const NO_STREAM = /does not contain any stream|matches no streams/i;

/**
 * Converts a video or audio file to the 16 kHz mono WAV that Whisper reads, filling gaps in the audio with silence so
 * speech times match the picture. A video without sound gives an empty file.
 */
export async function toWav(tools: Ffmpeg, input: string, output: string, o: { durationSec: number; signal?: AbortSignal; onProgress?: (fraction: number) => void }): Promise<void> {
  const res = await run(tools.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-i', path.resolve(input), '-vn', '-af', 'aresample=async=1:first_pts=0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', path.resolve(output)], {
    signal: o.signal,
    notFound: MISSING,
    onLine: (_, line) => {
      const t = progressSeconds(line);
      if (t !== undefined && o.durationSec) o.onProgress?.(Math.min(1, t / o.durationSec));
    },
  });
  if (res.code !== 0 && NO_STREAM.test(res.stderr)) return writeFile(output, '');
  if (res.code !== 0) throw new UserError(`ffmpeg couldn’t read the audio of this video: ${errorLine(res.stderr)}`);
}

export type Frame = { file: string; time: number };
export type FrameOptions = { everySec?: number; scene?: number; width?: number; durationSec: number; signal?: AbortSignal; onProgress?: (fraction: number) => void };

const THUMB = { w: 240, h: 135 };

/**
 * Samples frames into `dir` as JPEGs (up to `width` pixels wide): one at every scene change plus one every `everySec`
 * seconds, then drops near-duplicates using small grayscale thumbnails made in the same pass. None if there's no picture.
 */
export async function extractFrames(tools: Ffmpeg, input: string, dir: string, o: FrameOptions): Promise<Frame[]> {
  const every = o.everySec ?? 4;
  const scene = o.scene ?? 0.1;
  const width = o.width ?? 1568; // Claude scales larger images down to about this size anyway
  const graph = [
    `[0:v]fps=2,select='isnan(prev_selected_t)+gt(scene\\,${scene})+gte(t-prev_selected_t\\,${every})',showinfo,split=2[f][t]`,
    `[f]scale='min(${width}\\,iw)':-2[fo]`,
    `[t]scale=${THUMB.w}:${THUMB.h}:flags=area,format=gray[to]`,
  ].join(';');
  const times: number[] = [];
  const res = await run(
    tools.ffmpeg,
    ['-hide_banner', '-nostdin', '-y', '-i', path.resolve(input), '-filter_complex', graph,
      '-map', '[fo]', '-fps_mode', 'vfr', '-q:v', '3', 'f_%05d.jpg',
      '-map', '[to]', '-fps_mode', 'vfr', '-f', 'rawvideo', 'thumbs.gray'],
    {
      cwd: dir, // not in the paths above: ffmpeg would take a % in a folder's name for the frame's number
      signal: o.signal,
      notFound: MISSING,
      onLine: (_, line) => {
        const shown = /Parsed_showinfo.*\bpts_time:\s*([\d.]+)/.exec(line);
        if (shown) times.push(Number(shown[1]));
        const t = progressSeconds(line);
        if (t !== undefined && o.durationSec) o.onProgress?.(Math.min(1, t / o.durationSec));
      },
    },
  );
  if (res.code !== 0 && NO_STREAM.test(res.stderr)) return [];
  if (res.code !== 0) throw new UserError(`ffmpeg couldn’t read the video’s frames: ${errorLine(res.stderr)}`);
  const files = (await readdir(dir)).filter((f) => /^f_\d+\.jpg$/.test(f)).sort();
  const raw = await readFile(path.join(dir, 'thumbs.gray')).catch(() => Buffer.alloc(0));
  const size = THUMB.w * THUMB.h;
  const thumbs = files.map((_, i) => raw.subarray(i * size, (i + 1) * size));
  const keep = new Set(pickDistinctFrames(thumbs));
  const frames: Frame[] = [];
  for (let i = 0; i < files.length; i++) {
    if (keep.has(i)) frames.push({ file: path.join(dir, files[i]), time: times[i] ?? i * every });
    else await rm(path.join(dir, files[i]), { force: true });
  }
  await rm(path.join(dir, 'thumbs.gray'), { force: true });
  return frames;
}

/** Share (0–1) of thumbnail pixels whose brightness changed by more than `delta`: robust to compression noise. */
export function changedShare(a: Uint8Array, b: Uint8Array, delta = 24): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 1;
  let changed = 0;
  for (let i = 0; i < n; i++) if (Math.abs(a[i] - b[i]) > delta) changed++;
  return changed / n;
}

/**
 * Picks which frames to keep: a frame is kept when enough of it changed since the last kept frame (about one new line
 * of code). On a big change (a new scene), the frame just before it is kept too, since it shows the previous screen's
 * final state; so is the very last frame.
 */
export function pickDistinctFrames(thumbs: Uint8Array[], o = { minChanged: 0.001, cut: 0.2 }): number[] {
  const keep: number[] = [];
  let last: Uint8Array | undefined;
  const keepPrevious = (i: number) => {
    const prev = i - 1;
    if (prev > keep[keep.length - 1] && last && changedShare(last, thumbs[prev]) > o.minChanged / 4) keep.push(prev);
  };
  for (let i = 0; i < thumbs.length; i++) {
    if (!last) {
      keep.push(i);
      last = thumbs[i];
      continue;
    }
    const changed = changedShare(last, thumbs[i]);
    if (changed < o.minChanged) continue;
    if (changed >= o.cut) keepPrevious(i);
    keep.push(i);
    last = thumbs[i];
  }
  if (thumbs.length) keepPrevious(thumbs.length);
  return keep;
}
