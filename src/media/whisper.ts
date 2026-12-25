// whisper.cpp adapter: local speech to text with real timings, on the GPU when there is one.
import { existsSync, readdirSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Segment } from '../pipeline/transcript';
import { run, UserError } from '../proc';

/** Where Whisper runs: a graphics card of its own ("gpu"), one built into the processor ("igpu", slower), or the processor. */
export type Engine = 'gpu' | 'igpu' | 'cpu';
export type Speech = { engine: Engine; segments: Segment[] };
/** Whisper's program and model; `args` picks the graphics card, and `cpu` is what to run if that card fails. */
export type Whisper = { cli: string; model: string; engine: Engine; args: string[]; cpu?: { cli: string; args: string[] } };
type Settings = { whisperPath?: string; whisperModel?: string };

const MISSING = 'Whisper (whisper.cpp) wasn’t found, so the speech couldn’t be turned into text. See “Requirements” in the README, or set learnToCode.whisperPath and learnToCode.whisperModel.';

let gpuCheck: Promise<boolean> | undefined;

/** Returns true if an NVIDIA GPU answers `nvidia-smi -L` (asked once per session: each build asks before it starts). */
function hasNvidiaGpu(): Promise<boolean> {
  gpuCheck ??= run('nvidia-smi', ['-L'], { notFound: '' }).then((res) => res.code === 0 && /GPU \d/.test(res.stdout), () => false);
  return gpuCheck;
}

/** Whisper's folders under %LOCALAPPDATA%\Programs: Install all's Vulkan build, and the CUDA and processor builds installed by hand. */
function whisperFolder(build: 'whisper.cpp-vulkan' | 'whisper.cpp-cuda' | 'whisper.cpp'): string {
  return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', build) : '';
}

/** Finds whisper-cli: the setting, else the CUDA build when an NVIDIA card answers, the Vulkan build, or the processor build. */
export async function findWhisperCli(setting?: string): Promise<string | undefined> {
  const exe = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
  let cli = setting?.trim() ?? '';
  if (cli) {
    if (!/whisper-cli(\.exe)?$/i.test(cli)) cli = path.join(cli, exe);
    return existsSync(cli) ? cli : undefined;
  }
  for (const build of ['whisper.cpp-cuda', 'whisper.cpp-vulkan', 'whisper.cpp'] as const) {
    const folder = whisperFolder(build);
    if (!folder || !existsSync(path.join(folder, exe))) continue;
    if (build === 'whisper.cpp-cuda' && !(await hasNvidiaGpu())) continue;
    return path.join(folder, exe);
  }
  return undefined;
}

/** Finds Whisper's model: the setting, else one in the processor build's models folder or in the one next to `cli`. */
export function findWhisperModel(setting?: string, cli?: string): string | undefined {
  const model = setting?.trim();
  if (model) return existsSync(model) ? model : undefined;
  for (const folder of [whisperFolder('whisper.cpp'), cli && path.dirname(cli)]) {
    const found = folder && listModels(path.join(folder, 'models'));
    if (found) return found;
  }
  return undefined;
}

/** Finds Whisper and its model, and where it runs best on this computer. */
export async function findWhisper(settings: Settings): Promise<Whisper> {
  const cli = await findWhisperCli(settings.whisperPath);
  const model = findWhisperModel(settings.whisperModel, cli);
  if (!cli || !model) throw new UserError(MISSING);
  if (existsSync(path.join(path.dirname(cli), 'ggml-vulkan.dll'))) {
    const cpu = { cli, args: ['-ng'] }; // the same program, without the graphics card
    const card = await vulkanCard(cli, model);
    return card ? { cli, model, engine: card.engine, args: ['-dev', String(card.device)], cpu } : { cli, model, engine: 'cpu', args: cpu.args };
  }
  if (!/cuda|gpu/i.test(cli)) return { cli, model, engine: 'cpu', args: [] };
  const cpuCli = path.join(whisperFolder('whisper.cpp'), path.basename(cli));
  return { cli, model, engine: 'gpu', args: [], cpu: existsSync(cpuCli) ? { cli: cpuCli, args: [] } : undefined };
}

type Card = { device: number; engine: 'gpu' | 'igpu' };
const cards = new Map<string, Card | undefined>();

/**
 * Asks the Vulkan build which graphics cards it can use, and picks one (a few seconds, once per session). It's asked for
 * a card that doesn't exist, so it lists them all, and gets itself as the "audio", so it stops before transcribing.
 */
async function vulkanCard(cli: string, model: string): Promise<Card | undefined> {
  if (cards.has(cli)) return cards.get(cli);
  const args = ['-m', model, '-f', cli, '-dev', '99'];
  const res = await run(cli, args, { notFound: MISSING, cwd: path.dirname(cli), signal: AbortSignal.timeout(60_000) }).catch(() => undefined);
  if (!res) return undefined; // not remembered: it's asked again next time
  const card = pickCard(res.stderr);
  cards.set(cli, card);
  return card;
}

/**
 * Picks the graphics card from whisper-cli's messages: the first one of its own, else the first one built into the
 * processor. Windows can list the built-in one first, and whisper-cli would use that.
 */
export function pickCard(stderr: string): Card | undefined {
  const found = [...stderr.matchAll(/found GPU device \d+: .*\(type: (\d+), cnt: (\d+)\)/g)].map((m) => ({ type: Number(m[1]), device: Number(m[2]) }));
  const own = found.find((c) => c.type === 1); // ggml's GGML_BACKEND_DEVICE_TYPE_GPU; 2 is IGPU
  if (own) return { device: own.device, engine: 'gpu' };
  return found[0] && { device: found[0].device, engine: 'igpu' };
}

/** Returns the best ggml model in a folder (a large-v3-turbo one if present), or undefined. */
function listModels(dir: string): string | undefined {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => /^ggml-.*\.bin$/i.test(f));
  } catch {
    return undefined;
  }
  const pick = files.find((f) => /large-v3-turbo/i.test(f)) ?? files.find((f) => /large/i.test(f)) ?? files[0];
  return pick && path.join(dir, pick);
}

/** Reads whisper-cli's JSON output (-oj) as timed segments, dropping non-speech markers like [BLANK_AUDIO]. */
export function parseWhisperJson(json: unknown): Segment[] {
  const items = (json as { transcription?: unknown[] })?.transcription;
  if (!Array.isArray(items)) throw new Error('Whisper’s output had no transcription.');
  const segments: Segment[] = [];
  for (const item of items as { offsets?: { from?: number; to?: number }; text?: string }[]) {
    const text = String(item.text ?? '')
      .replace(/\[[A-Z_ ]+\]|\((?:music|applause|laughter|silence)\)/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    segments.push({ start: (item.offsets?.from ?? 0) / 1000, end: (item.offsets?.to ?? 0) / 1000, text });
  }
  return segments;
}

/**
 * Transcribes a 16 kHz WAV file. `prompt` nudges Whisper toward code words. If the graphics card fails, it tries the
 * processor once before giving up.
 */
export async function transcribe(
  whisper: Whisper,
  wav: string,
  o: { prompt?: string; signal?: AbortSignal; onProgress?: (fraction: number) => void; log?: (line: string) => void },
): Promise<Speech> {
  const outBase = wav.replace(/\.wav$/i, '');
  const threads = String(Math.max(1, Math.min(8, os.cpus().length)));
  const attempt = async (cli: string, more: string[]) => {
    // Short segments (up to 60 characters, split between words) give precise times for steps and project starts.
    const args = ['-m', whisper.model, '-f', wav, '-l', 'en', '-oj', '-of', outBase, '-pp', '-t', threads, '-ml', '60', '-sow', ...more];
    if (o.prompt) args.push('--prompt', o.prompt);
    return run(cli, args, {
      signal: o.signal,
      notFound: MISSING,
      cwd: path.dirname(cli), // its DLLs live next to it
      onLine: (_, line) => {
        const pct = /progress\s*=\s*(\d+)%/.exec(line);
        if (pct) o.onProgress?.(Number(pct[1]) / 100);
      },
    });
  };
  let engine = whisper.engine;
  let res = await attempt(whisper.cli, whisper.args);
  if (res.code !== 0 && whisper.cpu) {
    o.log?.(`Whisper on the GPU failed (exit ${res.code}); trying the CPU. ${res.stderr.trim().split('\n').pop()}`);
    engine = 'cpu';
    res = await attempt(whisper.cpu.cli, whisper.cpu.args);
  }
  if (res.code !== 0) throw new UserError(`Whisper couldn’t transcribe the audio: ${res.stderr.trim().split('\n').pop()?.slice(0, 200)}`);
  try {
    return { engine, segments: parseWhisperJson(JSON.parse(await readFile(`${outBase}.json`, 'utf8'))) };
  } finally {
    await rm(`${outBase}.json`, { force: true });
  }
}
