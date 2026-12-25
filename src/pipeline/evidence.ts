// Evidence for writing and scoring a lesson: captions, speech (Whisper) and screen code. Each kind
// is gathered at most once per video and cached; nothing is downloaded again for a retry. Temp media is deleted.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { LessonSource } from '../../shared/lesson';
import { parseVideoId, watchUrl } from '../../shared/videoId';
import type { ClaudeOptions } from '../claude/client';
import { findFfmpeg, toWav, type Ffmpeg } from '../media/ffmpeg';
import { readScreen, type ScreenCode } from '../media/screen';
import { findWhisper, transcribe, type Speech } from '../media/whisper';
import { CancelledError, UserError } from '../proc';
import type { Cache } from '../store';
import { readVideoFile } from '../sources/file';
import { downloadMedia, fetchCaptions, fetchVideo, findYtDlp, readVideoPage, YouTubeError, type Captions, type ReachOptions, type VideoSource } from '../sources/youtube';
import { expectedSeconds, WHISPER_SPEED, type Speeds } from './attempts';
import type { Tracker } from './status';
import { captionLines, speechLines, type TimedLine } from './transcript';

export type BuildInput = { kind: 'youtube'; videoId: string } | { kind: 'file'; path: string; youtubeUrl?: string };

export type Tools = {
  claudePath: string;
  agentReachPath: string;
  ytDlpPath?: string;
  ffmpegPath?: string;
  whisperPath?: string;
  whisperModel?: string;
  /** Folder for the private yt-dlp config (see sources/youtube.ts). */
  ytDlpConfigDir: string;
};

export type SourceInfo = {
  key: string;
  source: LessonSource;
  title: string;
  channel: string;
  description: string;
  durationSec: number;
  captions: string; // '' if there are none
  /** YouTube refused the captions (“Too Many Requests”), so the speech is turned into text instead. */
  captionsRefused?: boolean;
  /** yt-dlp's info from reading the video's page in this build, so the downloads needn't read it again. Never saved. */
  pageInfo?: string;
  filePath?: string;
};

type FileCache = { fingerprint: string; fileName: string; title: string; durationSec: number; channel?: string; description?: string; youtubeUrl?: string };

/** The options for reaching YouTube with these tools. */
function reachOptions(tools: Tools, signal: AbortSignal, log?: (line: string) => void): ReachOptions {
  return { agentReachPath: tools.agentReachPath, configDir: tools.ytDlpConfigDir, ytDlpPath: tools.ytDlpPath, signal, log };
}

/** An error's message, for the log. */
function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A cached video source with newly fetched captions in place of the old ones. */
function withCaptions(v: VideoSource, captions: Captions): VideoSource {
  return { ...v, captionsRefused: undefined, captionsSkipped: undefined, ...captions };
}

/**
 * True when Whisper runs on a graphics card of its own, where turning speech into text takes seconds. One built into the
 * processor takes minutes, so YouTube's captions are used there.
 */
export async function speechOnGpu(tools: Tools): Promise<boolean> {
  const whisper = await findWhisper({ whisperPath: tools.whisperPath, whisperModel: tools.whisperModel }).catch(() => undefined);
  return whisper?.engine === 'gpu';
}

/**
 * Reads a YouTube link's details and captions (none when `want.captions` is false: the speech is used instead), or a
 * video file's details, using the cache when possible.
 */
export async function loadSource(input: BuildInput, tools: Tools, cache: Cache, signal: AbortSignal, log?: (line: string) => void, want = { captions: true }): Promise<SourceInfo> {
  const reach = reachOptions(tools, signal, log);
  if (input.kind === 'youtube') {
    const id = input.videoId;
    let v = await cache.load<VideoSource>('sources', id);
    let pageInfo: string | undefined;
    if (!v) {
      ({ video: v, info: pageInfo } = await fetchVideo(id, { ...reach, captions: want.captions }));
      await cache.save('sources', id, v);
    } else if (want.captions && (v.captionsRefused || v.captionsSkipped) && !(await cache.load<Speech>('speech', id))) {
      // Captions that were refused, or not asked for, are asked for now, unless the speech already replaced them.
      v = withCaptions(v, await fetchCaptions(id, reach));
      await cache.save('sources', id, v);
    }
    return { key: v.videoId, source: { kind: 'youtube', videoId: v.videoId, url: v.url }, title: v.title, channel: v.channel, description: v.description, durationSec: v.durationSec, captions: v.transcript, captionsRefused: v.captionsRefused, pageInfo };
  }
  const file = await readVideoFile(input.path, findFfmpeg(tools.ffmpegPath), signal);
  const key = `file-${file.fingerprint}`;
  let saved = await cache.load<FileCache>('sources', key);
  if (!saved || (input.youtubeUrl && saved.youtubeUrl !== input.youtubeUrl)) {
    saved = { ...file, youtubeUrl: input.youtubeUrl };
    const videoId = input.youtubeUrl && parseVideoId(input.youtubeUrl);
    if (videoId) {
      // Only for crediting the creator; a YouTube failure doesn't stop a lesson built from a file.
      const page = await readVideoPage(videoId, reach).catch(() => undefined);
      if (page) Object.assign(saved, { title: page.title || saved.title, channel: page.channel, description: page.description, youtubeUrl: watchUrl(videoId) });
    }
    await cache.save('sources', key, saved);
  }
  return {
    key,
    source: { kind: 'file', fingerprint: file.fingerprint, fileName: file.fileName, ...(saved.youtubeUrl ? { youtubeUrl: saved.youtubeUrl } : {}) },
    title: saved.title,
    channel: saved.channel ?? '',
    description: saved.description ?? '',
    durationSec: file.durationSec,
    captions: '',
    filePath: input.path,
  };
}

const PARALLEL = 3; // screen-reading batches sent to Claude at once
const CAPTIONS_REFUSED_NO_WHISPER =
  'YouTube refused the captions (“Too Many Requests”), and the speech can’t be turned into text instead because Whisper isn’t installed (see “Requirements” in the README). Try again in about an hour.';
const WHISPER_PROMPT = 'A coding tutorial: HTML, CSS and JavaScript. const, let, function, document.getElementById, querySelector, addEventListener, innerHTML, textContent, console.log.';

/** Gathers speech and screen code for one source, at most once each, with progress on the Building screen. */
export class Evidence {
  speech?: Speech;
  screen?: ScreenCode;
  private ffmpeg?: Ffmpeg;

  /** Creates the gatherer, picking up anything already cached for this source. */
  constructor(
    private readonly src: SourceInfo,
    private readonly o: { tools: Tools; cache: Cache; signal: AbortSignal; log: (line: string) => void; screenModel: string; claude: ClaudeOptions; speeds: () => Speeds; saveSpeed: (key: string, seconds: number) => void },
    private readonly t: Tracker,
  ) {}

  /** Loads speech and screen code cached by earlier builds of this video. */
  async loadCached(): Promise<void> {
    this.speech = await this.o.cache.load<Speech>('speech', this.src.key);
    this.screen = await this.o.cache.load<ScreenCode>('screen', this.src.key);
  }

  /**
   * Turns the speech into text. When the speech was only preferred over the captions (`captionsInstead`) and fails,
   * goes on with YouTube's captions, asking for them if they weren't; the speech's error stands if there are none.
   */
  async getSpeechOrCaptions(captionsInstead: boolean): Promise<void> {
    try {
      await this.getSpeech();
    } catch (e) {
      if (!captionsInstead || e instanceof CancelledError) throw e;
      this.o.log(`The speech couldn’t be turned into text (${errorText(e)}). Using YouTube’s captions instead.`);
      this.t.removeStage('speech');
      this.t.stage('source', 'Getting the captions instead…');
      if (this.src.captions.trim()) return;
      const added = await this.addCaptions().catch((err: unknown) => {
        if (err instanceof CancelledError) throw err;
        this.o.log(`The captions couldn’t be read either: ${errorText(err)}`);
        return false;
      });
      if (!added) throw e;
    }
  }

  /** Asks YouTube for the captions when the speech couldn't be used after all, and keeps them; false if there are none. */
  async addCaptions(): Promise<boolean> {
    if (this.src.source.kind !== 'youtube') return false;
    const id = this.src.source.videoId;
    const captions = await fetchCaptions(id, reachOptions(this.o.tools, this.o.signal, this.o.log));
    const saved = await this.o.cache.load<VideoSource>('sources', id);
    if (saved) await this.o.cache.save('sources', id, withCaptions(saved, captions));
    Object.assign(this.src, { captions: captions.transcript, captionsRefused: captions.captionsRefused });
    return captions.transcript.trim().length > 0;
  }

  /** The timed transcript to work from: Whisper speech if there is any, else the captions. */
  lines(): TimedLine[] {
    return this.speech ? speechLines(this.speech.segments) : captionLines(this.src.captions, this.src.durationSec);
  }

  /** Turns the video's speech into text with Whisper (cached), downloading YouTube audio to a temp file first. */
  async getSpeech(): Promise<Speech> {
    if (this.speech) return this.speech;
    this.t.addStage('speech', 'Turn the speech into text');
    this.t.stage('speech', 'Getting ready to turn the speech into text…');
    const whisper = await findWhisper({ whisperPath: this.o.tools.whisperPath, whisperModel: this.o.tools.whisperModel }).catch((e: unknown) => {
      // Without Whisper there's nothing to read refused captions from, so the refusal is what to report.
      if (this.src.captionsRefused && e instanceof UserError) throw new YouTubeError(CAPTIONS_REFUSED_NO_WHISPER);
      throw e;
    });
    const tools = this.tools();
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'learn-to-code-audio-'));
    try {
      const media = await this.media('audio', tmp, 0.3);
      const wav = path.join(tmp, 'speech.wav');
      this.t.progress(0.3, 'Preparing the audio…');
      await toWav(tools, media, wav, { durationSec: this.src.durationSec, signal: this.o.signal, onProgress: (f) => this.t.progress(0.3 + 0.1 * f) });
      const expected = this.src.durationSec * WHISPER_SPEED[whisper.engine];
      const label = `Turning the speech into text on the ${whisper.engine === 'cpu' ? 'processor' : 'graphics card'}…`;
      this.t.progress(0.4, label, expected);
      const started = Date.now();
      const speech = await transcribe(whisper, wav, {
        prompt: WHISPER_PROMPT,
        signal: this.o.signal,
        log: this.o.log,
        onProgress: (f) => this.t.progress(0.4 + 0.6 * f, undefined, f > 0.02 ? ((Date.now() - started) / 1000) * (1 / f - 1) : undefined),
      });
      this.o.log(`Speech: ${speech.segments.length} segments on the ${speech.engine.toUpperCase()} in ${((Date.now() - started) / 1000).toFixed(0)}s.`);
      await this.o.cache.save('speech', this.src.key, speech);
      this.speech = speech;
      return speech;
    } finally {
      await rm(tmp, { recursive: true, force: true }); // YouTube's terms: temp media is deleted right after use
    }
  }

  /** Reads the code shown on the video screen (cached), downloading the YouTube video to a temp file first. */
  async getScreen(): Promise<ScreenCode> {
    if (this.screen) return this.screen;
    this.t.addStage('screen', 'Read the code on the video screen');
    this.t.stage('screen', 'Getting the video’s picture…');
    const tools = this.tools();
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'learn-to-code-video-'));
    try {
      const media = await this.media('video', tmp, 0.25);
      this.t.progress(0.25, 'Picking frames that show code…');
      const key = `screen@${this.o.screenModel}`; // seconds per batch; batches run PARALLEL at a time
      const perBatch = expectedSeconds(this.o.speeds(), key, 30);
      let readingStarted = 0;
      let batches = 0;
      const screen = await readScreen(tools, media, {
        model: this.o.screenModel,
        claude: this.o.claude,
        durationSec: this.src.durationSec,
        parallel: PARALLEL,
        signal: this.o.signal,
        log: this.o.log,
        onProgress: (phase, f, d) => {
          if (phase === 'frames') return this.t.progress(0.25 + 0.15 * f);
          readingStarted ||= Date.now();
          batches = d.batches;
          const left = Math.ceil((d.batches - d.done) / PARALLEL) * perBatch;
          this.t.progress(0.4 + 0.6 * f, `Reading the code in the frames (${d.done} of ${d.batches} batches)…`, left);
        },
      });
      if (batches) this.o.saveSpeed(key, (Date.now() - readingStarted) / 1000 / Math.ceil(batches / PARALLEL));
      this.o.log(`Screen: code read from ${screen.frames.length} frames.`);
      await this.o.cache.save('screen', this.src.key, screen);
      this.screen = screen;
      return screen;
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  /** Returns the video or audio to work from: the file itself, or a temp download from YouTube (progress 0 to `upTo`). */
  private async media(kind: 'audio' | 'video', tmp: string, upTo: number): Promise<string> {
    if (this.src.filePath) return this.src.filePath;
    if (this.src.source.kind !== 'youtube') throw new Error('This lesson has no video to read.');
    const what = kind === 'audio' ? 'audio' : 'video';
    this.t.progress(0, `Downloading the ${what} (it’s deleted right after)…`);
    const started = Date.now();
    const file = await downloadMedia(this.src.source.videoId, kind, tmp, {
      ...reachOptions(this.o.tools, this.o.signal, this.o.log),
      ytDlpPath: findYtDlp(this.o.tools.ytDlpPath),
      info: this.src.pageInfo,
      onProgress: (f, eta) => this.t.progress(upTo * f, undefined, eta),
    });
    this.o.log(`Downloaded the ${what} in ${((Date.now() - started) / 1000).toFixed(0)}s.`);
    return file;
  }

  /** Finds ffmpeg once. */
  private tools(): Ffmpeg {
    this.ffmpeg ??= findFfmpeg(this.o.tools.ffmpegPath);
    return this.ffmpeg;
  }
}
