// The only place that talks to YouTube, through Agent Reach and its own yt-dlp. A video's
// page is read once per build with yt-dlp; that gives the details and lets the temporary audio and video downloads skip
// reading it again (they're deleted right after use). Captions come through the Agent Reach CLI, which
// pauses all of YouTube for an hour after any "Too Many Requests"; refused captions are replaced by the speech.
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { watchUrl } from '../../shared/videoId';
import { CancelledError, errorLine, run, UserError, which } from '../proc';

export type VideoSource = {
  videoId: string;
  url: string;
  title: string;
  channel: string;
  description: string;
  durationSec: number;
  transcript: string; // plain caption text ('' if the video has none); Agent Reach drops the cue timings
  transcriptLang: string;
  /** YouTube refused the captions (“Too Many Requests”), so the pipeline turns the speech into text instead. */
  captionsRefused?: boolean;
  /** The captions weren't asked for (the speech is turned into text on the graphics card instead), or couldn't be read this time. */
  captionsSkipped?: boolean;
};

export type Captions = Pick<VideoSource, 'transcript' | 'transcriptLang' | 'captionsRefused' | 'captionsSkipped'>;

/** A video's details from one read of its page, and yt-dlp's info from that read (never saved: its download links expire). */
export type VideoPage = { title: string; channel: string; description: string; durationSec: number; info: string };

export type ReachOptions = {
  agentReachPath: string;
  /** Folder the adapter may write a private yt-dlp config into. */
  configDir: string;
  /** The learnToCode.ytDlpPath setting; empty means Agent Reach's own yt-dlp. */
  ytDlpPath?: string;
  signal?: AbortSignal;
  log?: (line: string) => void;
};

/** A YouTube failure; the error screen offers "Use a video file instead" for these. */
export class YouTubeError extends UserError {}

type ReachItem = { title?: string | null; author?: string | null; text?: string | null; raw?: Record<string, unknown> | null };
type ReachError = { code?: string; message?: string; hint?: string };
type ReachOutput = { ok: boolean; items?: ReachItem[]; error?: ReachError | null };

/** An Agent Reach error, with its code kept so the adapter can choose a fallback. */
class ReachFailure extends YouTubeError {
  /** Wraps an Agent Reach error in the learner-friendly message for it. */
  constructor(readonly error: ReachError) {
    super(friendlyError(error));
  }
}

const YT_DLP_NOT_FOUND = 'yt-dlp (part of Agent Reach) wasn’t found. Reinstall Agent Reach, or set learnToCode.ytDlpPath.';

/**
 * Reads a video's page, and its English captions unless `captions` is false (the speech is used instead). The
 * captions are also empty when the video has none, or when they can't be read (see fetchCaptions). `info` lets the
 * downloads skip reading the page again.
 */
export async function fetchVideo(videoId: string, opts: ReachOptions & { captions?: boolean }): Promise<{ video: VideoSource; info: string }> {
  const { info, ...details } = await readVideoPage(videoId, opts);
  const captions = opts.captions === false ? { transcript: '', transcriptLang: 'en', captionsSkipped: true } : await fetchCaptions(videoId, opts);
  return { video: { videoId, url: watchUrl(videoId), ...details, ...captions }, info };
}

/**
 * Reads a video's page with Agent Reach's yt-dlp: the title, channel, description and duration, plus the info that the
 * audio and video downloads can reuse. Agent Reach's `youtube read` makes the same request but keeps only the details,
 * and refuses during its hour-long pause, though it's nearly always the captions that YouTube refused.
 */
export async function readVideoPage(videoId: string, opts: ReachOptions): Promise<VideoPage> {
  const res = await run(findYtDlp(opts.ytDlpPath), ytDlpArgs('--dump-json', '--skip-download', '--no-playlist', watchUrl(videoId)), {
    env: await processEnv(opts.configDir),
    signal: opts.signal,
    notFound: YT_DLP_NOT_FOUND,
  });
  if (res.code !== 0) throw new YouTubeError(ytDlpError(res.stderr, 'The video’s page couldn’t be read from YouTube'));
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(res.stdout.trim().split('\n').pop() ?? '');
  } catch {
    throw new YouTubeError(`yt-dlp returned unexpected output: ${(res.stderr || res.stdout).trim().slice(0, 300)}`);
  }
  if (data.live_status === 'is_live') throw new YouTubeError('This is a live stream that’s still going on. Try again when it has ended.'); // downloading it wouldn't end either
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  // The caption links are nearly all of it (7 of 7.7 MB for a 14-minute video), and the downloads don't use them.
  const forDownloads = { ...data };
  delete forDownloads.automatic_captions;
  delete forDownloads.subtitles;
  return { title: text(data.title), channel: text(data.uploader) || text(data.channel), description: text(data.description), durationSec: Number(data.duration) || 0, info: JSON.stringify(forDownloads) };
}

/**
 * Fetches a video's English captions through Agent Reach: empty when it has none, when YouTube said no (`captionsRefused`),
 * and when they can't be read for another reason (`captionsSkipped`, so that a later build asks for them again).
 */
export async function fetchCaptions(videoId: string, opts: ReachOptions): Promise<Captions> {
  try {
    // One language only: each extra language is another caption request, and YouTube rate-limits those.
    const subs = (await reach(['youtube', 'subtitle', watchUrl(videoId), '--lang', 'en'], opts))[0] ?? {};
    return { transcript: subs.text ?? '', transcriptLang: String(subs.raw?.lang ?? 'en') };
  } catch (e) {
    if (e instanceof NoCaptionsError) return { transcript: '', transcriptLang: 'en' }; // the pipeline transcribes the audio instead
    if (e instanceof CancelledError) throw e;
    const refused = e instanceof ReachFailure && e.error.code === 'RATE_LIMITED';
    const why = !refused ? `couldn’t be read (${(e as Error).message})` : isReachPause(e.error) ? 'skipped while Agent Reach pauses YouTube' : 'YouTube refused them (“Too Many Requests”)';
    opts.log?.(`Captions: ${why}, so the speech will be turned into text instead.`);
    return { transcript: '', transcriptLang: 'en', ...(refused ? { captionsRefused: true } : { captionsSkipped: true }) };
  }
}

/**
 * True when Agent Reach refused without asking YouTube: after any “Too Many Requests”, it pauses all of YouTube for an
 * hour, and says how many seconds are left. A refusal from YouTube itself has no such count.
 */
export function isReachPause(e: ReachError): boolean {
  return e.code === 'RATE_LIMITED' && (/wait \d+ seconds/i.test(e.hint ?? '') || /^platform reported a rate limit$/i.test(e.message ?? ''));
}

/** Thrown inside the adapter when a video has no English captions. */
class NoCaptionsError extends Error {}

/** Runs `agent-reach <args>` and returns its items, turning Agent Reach errors into learner-friendly messages. */
async function reach(args: string[], opts: ReachOptions): Promise<ReachItem[]> {
  const folder = path.join(process.env.HOME || os.homedir(), '.agent-reach', 'agent-reach-subs-x'); // it runs yt-dlp in one like this
  const res = await run(opts.agentReachPath, args, {
    env: await processEnv(opts.configDir, folder),
    signal: opts.signal,
    notFound: 'Agent Reach (the `agent-reach` command) wasn’t found. Install it from GitHub (not PyPI), or set learnToCode.agentReachPath.',
  });
  let out: ReachOutput;
  try {
    out = JSON.parse(res.stdout);
  } catch {
    throw new Error(`Agent Reach returned unexpected output: ${(res.stderr || res.stdout).trim().slice(0, 300)}`);
  }
  if (out.ok) return out.items ?? [];
  const error = out.error ?? {};
  opts.log?.(`Agent Reach ${args.slice(0, 2).join(' ')}: ${error.code ?? 'error'}: ${(error.message ?? '').slice(0, 300)}`);
  if (error.code === 'NOT_FOUND' && /subtitle|caption/i.test(error.message ?? '')) throw new NoCaptionsError();
  throw new ReachFailure(error);
}

/** Translates an Agent Reach error code into a sentence a beginner can act on. */
export function friendlyError(e: ReachError): string {
  const message = e.message ?? '';
  switch (e.code) {
    case 'RATE_LIMITED': {
      const wait = Number(/(\d+)\s*seconds/.exec(e.hint ?? '')?.[1]);
      const when = wait ? `Try again in about ${Math.ceil(wait / 60)} minute${wait > 60 ? 's' : ''}.` : 'Try again later.';
      return `YouTube refused the request (“Too Many Requests”): it limits how often one computer can ask. ${when} If this happens every time, see “Troubleshooting” in the README.`;
    }
    case 'NOT_FOUND':
      return /subtitle/i.test(message) ? 'This video has no English captions.' : 'That video wasn’t found. It may be private or removed.';
    case 'PLATFORM_BLOCKED':
      return 'YouTube asked for a verification check, so the video couldn’t be read. Try again later.';
    case 'BAD_INPUT':
      return 'That doesn’t look like a YouTube video link.';
    default:
      return `YouTube couldn’t be read (${e.code ?? 'unknown error'}): ${message.slice(0, 200)}`;
  }
}

/** Finds the yt-dlp that comes with Agent Reach (it has the browser-imitation extras YouTube needs), else one on PATH. */
export function findYtDlp(setting?: string): string {
  if (setting?.trim()) return setting.trim();
  const appData = process.env.APPDATA;
  const bundled = appData ? path.join(appData, 'uv', 'tools', 'agent-reach', 'Scripts', 'yt-dlp.exe') : '';
  if (bundled && existsSync(bundled)) return bundled;
  return which('yt-dlp') ?? 'yt-dlp';
}

export type DownloadOptions = ReachOptions & {
  ytDlpPath: string;
  /** yt-dlp's info from reading the video's page earlier in this build (see readVideoPage), so it isn't read again. */
  info?: string;
  onProgress?: (fraction: number, etaSec?: number) => void;
};

/**
 * Downloads a video's audio, or its picture (video only, up to 1080p) for screen reading, into `dir` and returns the
 * file. The caller deletes it right after use; nothing from the video is kept.
 */
export async function downloadMedia(videoId: string, kind: 'audio' | 'video', dir: string, o: DownloadOptions): Promise<string> {
  await mkdir(dir, { recursive: true });
  const format = kind === 'audio'
    ? 'bestaudio[ext=m4a]/bestaudio/best[height<=480]/worst' // a video without sound has only pictures: a small one is enough
    : 'bv*[aspect_ratio<1][width<=1080][vcodec^=avc1]/bv*[height<=1080][vcodec^=avc1]/bv*[height<=1080]/b[height<=1080]/bv*/b'; // the first one: an upright video
  const args = ['--no-playlist', '--newline', '--no-part', '--no-mtime', '-f', format, '-o', `${kind}.%(ext)s`];
  if (o.info) {
    const infoFile = 'page-info.json';
    await writeFile(path.join(dir, infoFile), o.info);
    const res = await download(o, dir, ytDlpArgs(...args, '--load-info-json', infoFile));
    await rm(path.join(dir, infoFile), { force: true });
    if (res.code === 0) return mediaFile(dir, kind);
    // A refusal stays a refusal. Anything else (usually links that expired) gets one more try from a fresh page read.
    if (ytDlpErrorCode(res.stderr)) throw new YouTubeError(ytDlpError(res.stderr));
    o.log?.(`Downloading the ${kind} with the page read earlier didn’t work (${errorLine(res.stderr)}). Reading the page again.`);
    for (const f of await readdir(dir)) if (f.startsWith(`${kind}.`)) await rm(path.join(dir, f), { force: true }); // else yt-dlp keeps the partial file
  }
  const res = await download(o, dir, ytDlpArgs(...args, watchUrl(videoId)));
  if (res.code !== 0) throw new YouTubeError(ytDlpError(res.stderr));
  return mediaFile(dir, kind);
}

/** Runs one yt-dlp download in `cwd`, passing on its progress. It would take a % or $ in a full path for a variable's name. */
async function download(o: DownloadOptions, cwd: string, args: string[]) {
  return run(o.ytDlpPath, args, {
    cwd,
    env: await processEnv(o.configDir),
    signal: o.signal,
    discardStdout: true,
    notFound: YT_DLP_NOT_FOUND,
    onLine: (_, line) => {
      const m = /\[download\]\s+([\d.]+)%.*?(?:ETA\s+(\d+):(\d+)(?::(\d+))?)?\s*$/.exec(line);
      if (!m) return;
      const eta = m[2] ? (m[4] ? Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4]) : Number(m[2]) * 60 + Number(m[3])) : undefined;
      o.onProgress?.(Number(m[1]) / 100, eta);
    },
  });
}

/** Returns the file a finished download saved in `dir`. */
async function mediaFile(dir: string, kind: 'audio' | 'video'): Promise<string> {
  const file = (await readdir(dir)).find((f) => f.startsWith(`${kind}.`));
  if (!file) throw new YouTubeError('YouTube’s download finished, but no file was saved.');
  return path.join(dir, file);
}

/** Sorts a failed yt-dlp run's error into Agent Reach's codes, the way Agent Reach does; undefined for anything else. */
function ytDlpErrorCode(stderr: string): 'NOT_FOUND' | 'PLATFORM_BLOCKED' | 'RATE_LIMITED' | undefined {
  const err = stderr.toLowerCase();
  if (/http error 429|too many requests|rate-limited by youtube/.test(err)) return 'RATE_LIMITED'; // first: it can call the video “unavailable” too
  if (/video unavailable|private video|has been removed|does not exist/.test(err)) return 'NOT_FOUND';
  if (/sign in to confirm|not a bot/.test(err)) return 'PLATFORM_BLOCKED';
  return undefined;
}

/** What yt-dlp's errors mean when Agent Reach's codes would be wrong about them, or yt-dlp's own words hard to understand. */
const MEANINGS: [RegExp, string][] = [
  [/confirm your age/i, 'YouTube only shows this video to people who are signed in, because of its age limit. Learn to Code can’t read it.'],
  [/in your country/i, 'YouTube doesn’t show this video in your country, so Learn to Code can’t read it.'],
  [/getaddrinfo failed|could not resolve host/i, 'YouTube can’t be reached. Check your internet connection, and try again.'],
];

/** Explains a failed yt-dlp run the way Agent Reach explains its errors. */
function ytDlpError(stderr: string, what = 'The video couldn’t be downloaded from YouTube'): string {
  const meaning = MEANINGS.find(([error]) => error.test(stderr));
  if (meaning) return meaning[1];
  const code = ytDlpErrorCode(stderr);
  return code ? friendlyError({ code, message: code === 'NOT_FOUND' ? 'unavailable' : '' }) : `${what}: ${errorLine(stderr) || 'unknown error'}`;
}

/** Adds the options every yt-dlp run gets, with the same JavaScript runtime choice as Agent Reach: Deno if installed, else Node. */
function ytDlpArgs(...args: string[]): string[] {
  const runtime = !which('deno') && which('node') ? ['--js-runtimes', 'node'] : [];
  return ['--no-warnings', ...runtime, ...args];
}

/** The environment for Agent Reach and its yt-dlp: this one, plus the certificate setup below and UTF-8 output. */
async function processEnv(configDir: string, folder?: string): Promise<NodeJS.ProcessEnv> {
  return { ...process.env, ...(await ytDlpEnv(configDir, folder)), PYTHONIOENCODING: 'utf-8' };
}

/**
 * On Windows, makes the yt-dlp that Agent Reach runs trust the same roots as Windows apps. Antivirus HTTPS scanning
 * (e.g. Avast) and corporate proxies sign traffic with a root that only the OS store trusts. Two paths need it:
 * yt-dlp's normal requests (private config: use the Windows store) and its browser-imitating curl_cffi requests,
 * which only read a CA file (SSL_CERT_FILE / CURL_CA_BUNDLE). YouTube's captions are read that way. curl can't open a
 * file whose path has letters such as é or я, and those are nearly always in the user's folder: then the path is given
 * as seen from the `folder` in it that yt-dlp runs in.
 */
async function ytDlpEnv(configDir: string, folder?: string): Promise<NodeJS.ProcessEnv> {
  if (process.platform !== 'win32') return {};
  await mkdir(path.join(configDir, 'yt-dlp'), { recursive: true });
  await writeFile(path.join(configDir, 'yt-dlp', 'config'), '--ignore-config\n--compat-options no-certifi\n'); // the first: read no other config after this one
  const bundle = path.join(configDir, 'ca-bundle.pem');
  await writeFile(bundle, `${(await trustedRoots()).join('\n')}\n`);
  const file = folder && !/^[\x20-\x7e]*$/.test(bundle) ? path.relative(folder, bundle) : bundle;
  return { XDG_CONFIG_HOME: configDir, SSL_CERT_FILE: file, CURL_CA_BUNDLE: file };
}

/** Collects PEM roots: Node's built-in list, the Windows store when this Node can read it, and NODE_EXTRA_CA_CERTS. */
async function trustedRoots(): Promise<string[]> {
  const roots = [...tls.rootCertificates];
  const system = (tls as { getCACertificates?: (type: string) => string[] }).getCACertificates; // Node 22.15+
  if (system) roots.push(...system('system'));
  if (process.env.NODE_EXTRA_CA_CERTS) roots.push(await readFile(process.env.NODE_EXTRA_CA_CERTS, 'utf8').catch(() => ''));
  return roots.filter(Boolean);
}
