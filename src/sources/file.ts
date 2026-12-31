// Video files as a lesson source: no YouTube needed. The file is identified by a fingerprint
// of its size and contents, so the same file reuses its cached speech and screen code.
import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { probeDuration, type Ffmpeg } from '../media/ffmpeg';
import { UserError } from '../proc';

export const VIDEO_EXTENSIONS = ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'wmv', 'flv'];

export type FileSource = {
  fingerprint: string;
  fileName: string;
  path: string;
  title: string;
  durationSec: number;
};

/** Fingerprints a file from its size and its first and last 4 MB, which is fast even for long videos. */
export async function fingerprintFile(file: string): Promise<string> {
  const { size } = await stat(file);
  const hash = createHash('sha256').update(String(size));
  const handle = await open(file, 'r');
  try {
    const chunk = Buffer.alloc(Math.min(4 * 1024 * 1024, size));
    for (const position of size > chunk.length ? [0, size - chunk.length] : [0]) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
      hash.update(chunk.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex').slice(0, 32);
}

/** Turns a file name like "build_a-stopwatch.mp4" into a title like "build a stopwatch". */
export function titleFromFileName(fileName: string): string {
  return path.parse(fileName).name.replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Video';
}

/** Reads what Learn to Code needs to know about a local video file. */
export async function readVideoFile(file: string, tools: Ffmpeg, signal?: AbortSignal): Promise<FileSource> {
  const fileName = path.basename(file);
  const fingerprint = await fingerprintFile(file).catch((e: NodeJS.ErrnoException) => {
    throw new UserError(e.code === 'ENOENT' ? `“${fileName}” wasn’t found. It may have been moved or deleted.` : `“${fileName}” can’t be opened (${e.code}). Another program may be using it, or it’s still being copied or downloaded.`);
  });
  return {
    fingerprint,
    fileName,
    path: file,
    title: titleFromFileName(fileName),
    durationSec: Math.round(await probeDuration(tools, file, signal)),
  };
}
