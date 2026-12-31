import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseVideoId, watchUrl } from '../shared/videoId';
import { Evidence, loadSource, type SourceInfo, type Tools } from '../src/pipeline/evidence';
import { Tracker } from '../src/pipeline/status';
import { captionLines, findQuoteTime, formatTimed, sliceLines, speechLines } from '../src/pipeline/transcript';
import { CancelledError, run, UserError, type ProcResult } from '../src/proc';
import { downloadMedia, fetchCaptions, fetchVideo, friendlyError, isReachPause, type VideoSource } from '../src/sources/youtube';
import { Cache } from '../src/store';

// No test talks to YouTube: Agent Reach and yt-dlp are answered by fakeTools below.
vi.mock('../src/proc', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/proc')>()), run: vi.fn() }));

describe('parseVideoId', () => {
  it.each([
    ['https://www.youtube.com/watch?v=z0E22a4tR2A', 'z0E22a4tR2A'],
    ['youtube.com/watch?v=-pRg_daFjfk&t=42s', '-pRg_daFjfk'],
    ['https://youtu.be/z0E22a4tR2A?si=abc', 'z0E22a4tR2A'],
    ['https://m.youtube.com/shorts/z0E22a4tR2A', 'z0E22a4tR2A'],
    ['https://www.youtube.com/embed/z0E22a4tR2A', 'z0E22a4tR2A'],
    ['  z0E22a4tR2A  ', 'z0E22a4tR2A'],
  ])('reads %s', (input, id) => expect(parseVideoId(input)).toBe(id));

  it.each(['', 'hello', 'https://vimeo.com/123', 'https://www.youtube.com/watch?v=short', 'https://evil.com/watch?v=z0E22a4tR2A'])(
    'rejects %s',
    (input) => expect(parseVideoId(input)).toBeNull(),
  );

  it('builds watch links with a start time', () => {
    expect(watchUrl('z0E22a4tR2A', 72.9)).toBe('https://www.youtube.com/watch?v=z0E22a4tR2A&t=72s');
  });
});

describe('timed transcripts', () => {
  it('spreads caption lines over the video by text position, with estimated [~m:ss] markers', () => {
    const lines = captionLines(['aaaa', 'bbbb', 'cccc', 'dddd'].join('\n'), 100);
    expect(lines.map((l) => l.t)).toEqual([0, 26, 52, 78]);
    expect(formatTimed(lines, 40)).toBe('[~0:00] aaaa\nbbbb\n[~0:52] cccc\ndddd');
  });

  it('uses Whisper timings as exact [m:ss] markers', () => {
    const lines = speechLines([{ start: 0.4, end: 3, text: ' Hello ' }, { start: 5.2, end: 7, text: 'next part' }, { start: 70, end: 71, text: '  ' }]);
    expect(lines).toEqual([{ t: 0, text: 'Hello', exact: true }, { t: 5, text: 'next part', exact: true }]);
    expect(formatTimed(lines)).toBe('[0:00] Hello\n[0:05] next part'); // every exact time is kept, even 5 s apart
    expect(sliceLines(lines, 4, 120)).toEqual([lines[1]]);
  });

  it('finds where a quote starts, ignoring case, punctuation and line breaks', () => {
    const lines = speechLines([
      { start: 10, end: 20, text: 'Welcome back everyone.' },
      { start: 300, end: 310, text: 'Okay, project number two: let’s' },
      { start: 310, end: 320, text: 'build a calculator together!' },
    ]);
    expect(findQuoteTime(lines, "Project number two, let's build a calculator")).toBe(300);
    expect(findQuoteTime(lines, 'something nobody said here')).toBeUndefined();
  });
});

describe('friendlyError', () => {
  it('turns Agent Reach errors into plain advice', () => {
    expect(friendlyError({ code: 'RATE_LIMITED', hint: 'Wait 3479 seconds before retrying this channel.' })).toMatch(/about 58 minutes/);
    expect(friendlyError({ code: 'NOT_FOUND', message: 'no subtitles in en for this video' })).toMatch(/no English captions/);
    expect(friendlyError({ code: 'NOT_FOUND', message: 'Video unavailable' })).toMatch(/private or removed/);
  });
});

// Agent Reach 1.6.1's two kinds of RATE_LIMITED: its own pause (no request made), and YouTube's answer to a request.
const PAUSED = { code: 'RATE_LIMITED', message: 'Platform reported a rate limit', hint: 'Wait 2100 seconds before retrying this channel.' };
const REFUSED = {
  code: 'RATE_LIMITED',
  message: "ERROR: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests",
  hint: 'The platform reported a rate limit. Reach pauses this channel; respect retry_after_seconds and do not switch backends.',
};
const NO_CAPTIONS = { code: 'NOT_FOUND', message: 'no subtitles in en for this video' };
const PAGE = {
  title: 'Learn CSS flexbox',
  uploader: 'A channel',
  description: 'About flexbox',
  duration: 600,
  formats: [{ format_id: '140' }],
  automatic_captions: { en: [{ ext: 'vtt', url: 'https://www.youtube.com/api/timedtext?v=GteJWhCikCk&lang=en' }] },
};
const TOO_MANY = 'ERROR: [youtube] GteJWhCikCk: HTTP Error 429: Too Many Requests';

type Fakes = { subtitle?: object | string; page?: ProcResult; download?: (from: 'info' | 'page') => ProcResult | undefined };
let loadedInfo = '';

/**
 * Stands in for Agent Reach (`youtube subtitle` answers with an envelope) and yt-dlp (`--dump-json` prints PAGE; a
 * download saves the file `-o` names, keeping an existing one as yt-dlp does), and lists the calls.
 */
function fakeTools(fakes: Fakes = {}): string[] {
  const calls: string[] = [];
  vi.mocked(run).mockImplementation(async (cmd, args, o) => {
    if (cmd === 'agent-reach' && args[1] === 'subtitle') {
      calls.push('agent-reach subtitle');
      const answer = fakes.subtitle ?? { text: 'caption text', raw: { lang: 'en' } };
      if (answer instanceof Error) throw answer;
      if (typeof answer === 'string') return { code: 1, stdout: '', stderr: answer };
      const out = 'code' in answer ? { ok: false, items: [], error: answer } : { ok: true, items: [answer] };
      return { code: 0, stdout: JSON.stringify(out), stderr: '' };
    }
    if (cmd !== 'yt-dlp') throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`);
    if (args.includes('--dump-json')) {
      calls.push('yt-dlp page');
      return fakes.page ?? { code: 0, stdout: `${JSON.stringify(PAGE)}\n`, stderr: '' };
    }
    const from = args.includes('--load-info-json') ? 'info' : 'page';
    calls.push(`yt-dlp download from ${from}`);
    if (from === 'info') loadedInfo = await readFile(path.resolve(o.cwd!, args[args.indexOf('--load-info-json') + 1]), 'utf8');
    const res = fakes.download?.(from) ?? { code: 0, stdout: '', stderr: '' };
    const file = path.resolve(o.cwd!, args[args.indexOf('-o') + 1].replace('%(ext)s', 'm4a'));
    if (!existsSync(file)) await writeFile(file, res.code === 0 ? `whole, from the ${from}` : 'partial');
    return res;
  });
  return calls;
}

describe('reading YouTube', () => {
  let dir = '';
  const opts = () => ({ agentReachPath: 'agent-reach', configDir: dir, ytDlpPath: 'yt-dlp' });
  const tools = (): Tools => ({ claudePath: 'claude', agentReachPath: 'agent-reach', ytDlpPath: 'yt-dlp', ytDlpConfigDir: dir, languagePaths: () => ({}), resources: '' });
  const signal = new AbortController().signal;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'ltc-youtube-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  /** Makes the evidence gatherer for a YouTube source, with fake settings for everything it doesn't reach. */
  const evidence = (src: SourceInfo, cache: Cache, more: Partial<Tools> = {}, log: (line: string) => void = () => {}) =>
    new Evidence(
      src,
      { tools: { ...tools(), ...more }, cache, signal, log, screenModel: 'haiku', claude: { claudePath: 'claude' }, speeds: () => ({}), saveSpeed: () => {} },
      new Tracker(() => {}, {}),
    );
  /** A YouTube source as loadSource returns it. */
  const source = (more: Partial<SourceInfo> = {}): SourceInfo => ({
    key: 'GteJWhCikCk',
    source: { kind: 'youtube', videoId: 'GteJWhCikCk', url: watchUrl('GteJWhCikCk') },
    title: 'Learn CSS flexbox',
    channel: '',
    description: '',
    durationSec: 600,
    captions: '',
    ...more,
  });

  it('tells Agent Reach’s own pause apart from YouTube’s refusal', () => {
    expect(isReachPause(PAUSED)).toBe(true);
    expect(isReachPause({ code: 'RATE_LIMITED', message: 'Platform reported a rate limit' })).toBe(true); // the check inside its lock
    expect(isReachPause(REFUSED)).toBe(false);
    expect(isReachPause(NO_CAPTIONS)).toBe(false);
  });

  it('reads the page once with yt-dlp, and asks Agent Reach only for the captions', async () => {
    const calls = fakeTools();
    const { video, info } = await fetchVideo('GteJWhCikCk', opts());
    expect(video).toMatchObject({ title: 'Learn CSS flexbox', channel: 'A channel', description: 'About flexbox', durationSec: 600, transcript: 'caption text' });
    expect(JSON.parse(info)).toMatchObject({ title: PAGE.title, formats: PAGE.formats });
    expect(JSON.parse(info)).not.toHaveProperty('automatic_captions'); // nearly all of the size, and not needed to download
    expect(calls).toEqual(['yt-dlp page', 'agent-reach subtitle']);
  });

  it('doesn’t ask for captions when the speech will be used instead', async () => {
    const calls = fakeTools();
    const { video } = await fetchVideo('GteJWhCikCk', { ...opts(), captions: false });
    expect(video).toMatchObject({ transcript: '', captionsSkipped: true });
    expect(calls).toEqual(['yt-dlp page']);
  });

  it('keeps going without captions when YouTube refuses them, or while Agent Reach pauses YouTube', async () => {
    for (const subtitle of [REFUSED, PAUSED]) {
      const lines: string[] = [];
      fakeTools({ subtitle });
      const { video } = await fetchVideo('GteJWhCikCk', { ...opts(), log: (line) => lines.push(line) });
      expect(video).toMatchObject({ title: 'Learn CSS flexbox', transcript: '', captionsRefused: true });
      expect(lines[lines.length - 1]).toMatch(subtitle === PAUSED ? /skipped while Agent Reach pauses/ : /YouTube refused them/);
    }
  });

  it('keeps going without captions when they can’t be read for another reason, and asks for them again next time', async () => {
    const timeout = { code: 'TIMEOUT', message: 'yt-dlp timed out after 60s' };
    for (const [subtitle, why] of [[timeout, 'timed out'], ['Traceback (most recent call last):\nOSError: disk', 'OSError: disk'], [new UserError('Agent Reach wasn’t found.'), 'wasn’t found']] as const) {
      const lines: string[] = [];
      const cache = new Cache(await mkdtemp(path.join(dir, 'cache-captions-')));
      fakeTools({ subtitle });
      const load = () => loadSource({ kind: 'youtube', videoId: 'GteJWhCikCk' }, tools(), cache, signal, (line) => lines.push(line));
      expect(await load()).toMatchObject({ title: 'Learn CSS flexbox', captions: '', captionsRefused: undefined });
      expect(lines[lines.length - 1]).toMatch(new RegExp(`^Captions: couldn’t be read .*${why}.*, so the speech`, 's'));
      fakeTools();
      expect((await load()).captions).toBe('caption text');
    }
    fakeTools({ subtitle: new CancelledError() });
    await expect(fetchVideo('GteJWhCikCk', opts())).rejects.toThrow('Cancelled');
  });

  it('gives Agent Reach a certificate file that curl can open when the user’s name has letters like é or я', async () => {
    const home = path.join(dir, 'José Иван');
    vi.stubEnv('HOME', home);
    fakeTools();
    await fetchCaptions('GteJWhCikCk', { ...opts(), configDir: path.join(home, 'AppData', 'Roaming', 'Code') });
    vi.unstubAllEnvs();
    const { SSL_CERT_FILE, CURL_CA_BUNDLE } = vi.mocked(run).mock.lastCall![2].env!;
    expect(CURL_CA_BUNDLE).toBe(SSL_CERT_FILE);
    expect(SSL_CERT_FILE).toMatch(/^[\x20-\x7e]+$/);
    const inside = path.join(home, '.agent-reach', 'agent-reach-subs-1a2b'); // where Agent Reach runs yt-dlp
    expect(await readFile(path.resolve(inside, SSL_CERT_FILE!), 'utf8')).toContain('BEGIN CERTIFICATE');
  });

  it('refuses a live stream, whose download would never end', async () => {
    const calls = fakeTools({ page: { code: 0, stdout: JSON.stringify({ ...PAGE, live_status: 'is_live', duration: null }), stderr: '' } });
    await expect(fetchVideo('GteJWhCikCk', opts())).rejects.toThrow(/live stream that’s still going on/);
    expect(calls).toEqual(['yt-dlp page']);
    fakeTools({ page: { code: 0, stdout: JSON.stringify({ ...PAGE, live_status: 'was_live' }), stderr: '' } });
    expect((await fetchVideo('GteJWhCikCk', opts())).video.title).toBe('Learn CSS flexbox');
  });

  it('explains yt-dlp’s errors with what’s really wrong', async () => {
    const said = async (stderr: string) => {
      fakeTools({ page: { code: 1, stdout: '', stderr: `ERROR: [youtube] a429bcdefgh: ${stderr}` } });
      return fetchVideo('GteJWhCikCk', opts()).then(() => '', (e: Error) => e.message);
    };
    expect(await said('Video unavailable. This content isn’t available, try again later. The current session has been rate-limited by YouTube for up to an hour.')).toMatch(/Too Many Requests/);
    expect(await said('Sign in to confirm your age. This video may be inappropriate for some users. Use --cookies-from-browser')).toMatch(/age limit/);
    expect(await said('Sign in to confirm you’re not a bot. Use --cookies-from-browser')).toMatch(/verification check/);
    expect(await said('The uploader has not made this video available in your country\nYou might want to use a VPN or a proxy server (with --proxy) to workaround.')).toMatch(/in your country/);
    expect(await said('Video unavailable. This video contains content from SME, who has blocked it in your country on copyright grounds')).toMatch(/in your country/);
    expect(await said('Unable to download webpage: [Errno 11001] getaddrinfo failed (caused by TransportError())')).toMatch(/Check your internet connection/);
    expect(await said('Private video. Sign in if you’ve been granted access to this video.')).toMatch(/private or removed/);
    expect(await said('Premieres in 3 hours')).toMatch(/Premieres in 3 hours/); // the video’s own id isn’t an “HTTP Error 429”
  });

  it('stops when YouTube refuses the video page itself', async () => {
    const calls = fakeTools({ page: { code: 1, stdout: '', stderr: TOO_MANY } });
    await expect(fetchVideo('GteJWhCikCk', opts())).rejects.toThrow(/Too Many Requests/);
    expect(calls).toEqual(['yt-dlp page']);
  });

  it('treats a video without captions as before', async () => {
    fakeTools({ subtitle: NO_CAPTIONS });
    const { video } = await fetchVideo('GteJWhCikCk', opts());
    expect(video.transcript).toBe('');
    expect(video.captionsRefused).toBeUndefined();
  });

  it('downloads from the page read earlier, and reads it again only when that fails for another reason', async () => {
    const info = JSON.stringify(PAGE);
    let calls = fakeTools();
    const first = path.join(dir, 'download-1');
    expect(await readFile(await downloadMedia('GteJWhCikCk', 'audio', first, { ...opts(), info }), 'utf8')).toBe('whole, from the info');
    expect(loadedInfo).toBe(info);
    expect(await readdir(first)).toEqual(['audio.m4a']); // the page info was a temp file too
    expect(calls).toEqual(['yt-dlp download from info']);

    // Links that expired: the partial file is removed, so yt-dlp doesn't take it for a finished download.
    const expired = { code: 1, stdout: '', stderr: 'ERROR: unable to download video data: HTTP Error 403: Forbidden' };
    calls = fakeTools({ download: (from) => (from === 'info' ? expired : undefined) });
    const second = path.join(dir, 'download-2');
    expect(await readFile(await downloadMedia('GteJWhCikCk', 'audio', second, { ...opts(), info }), 'utf8')).toBe('whole, from the page');
    expect(calls).toEqual(['yt-dlp download from info', 'yt-dlp download from page']);

    // A refusal stays a refusal: no second request.
    calls = fakeTools({ download: () => ({ code: 1, stdout: '', stderr: TOO_MANY }) });
    await expect(downloadMedia('GteJWhCikCk', 'video', path.join(dir, 'download-3'), { ...opts(), info })).rejects.toThrow(/Too Many Requests/);
    expect(calls).toEqual(['yt-dlp download from info']);
  });

  it('asks for refused or skipped captions again later, unless the speech replaced them', async () => {
    const cache = new Cache(path.join(dir, 'cache'));
    const input = { kind: 'youtube', videoId: 'GteJWhCikCk' } as const;
    let calls = fakeTools({ subtitle: REFUSED });
    const first = await loadSource(input, tools(), cache, signal);
    expect(first).toMatchObject({ captions: '', captionsRefused: true });
    expect(JSON.parse(first.pageInfo ?? '{}')).toMatchObject({ formats: PAGE.formats }); // for this build's downloads only
    expect(calls).toEqual(['yt-dlp page', 'agent-reach subtitle']);

    calls = fakeTools();
    const second = await loadSource(input, tools(), cache, signal);
    expect(second.captions).toBe('caption text');
    expect(second.captionsRefused).toBeUndefined();
    expect(second.pageInfo).toBeUndefined();
    expect(calls).toEqual(['agent-reach subtitle']); // the details were saved, so the page isn't read again
    expect(await cache.load<VideoSource>('sources', 'GteJWhCikCk')).toMatchObject({ title: 'Learn CSS flexbox', transcript: 'caption text' });

    // With the speech on the graphics card the captions aren't asked for. Once that speech is saved, they never are.
    const gpu = { kind: 'youtube', videoId: 'fRRRkognpOs' } as const;
    calls = fakeTools();
    expect(await loadSource(gpu, tools(), cache, signal, undefined, { captions: false })).toMatchObject({ captions: '' });
    expect(calls).toEqual(['yt-dlp page']);
    await cache.save('speech', 'fRRRkognpOs', { segments: [], engine: 'gpu' });
    calls = fakeTools();
    await loadSource(gpu, tools(), cache, signal);
    expect(calls).toEqual([]);
  });

  it('gets the captions after all when the speech can’t be used', async () => {
    const cache = new Cache(path.join(dir, 'cache-fallback'));
    const saved: VideoSource = { videoId: 'GteJWhCikCk', url: watchUrl('GteJWhCikCk'), title: 'Learn CSS flexbox', channel: '', description: '', durationSec: 600, transcript: '', transcriptLang: 'en', captionsSkipped: true };
    await cache.save('sources', 'GteJWhCikCk', saved);
    const src = source();
    const calls = fakeTools();
    expect(await evidence(src, cache).addCaptions()).toBe(true);
    expect(src.captions).toBe('caption text');
    expect(calls).toEqual(['agent-reach subtitle']);
    const after = await cache.load<VideoSource>('sources', 'GteJWhCikCk');
    expect(after).toMatchObject({ transcript: 'caption text' });
    expect(after?.captionsSkipped).toBeUndefined();

    fakeTools({ subtitle: REFUSED });
    expect(await evidence(source(), cache).addCaptions()).toBe(false);
  });

  it('goes on with the captions when the speech was only preferred and fails', async () => {
    const cache = new Cache(path.join(dir, 'cache-preferred'));
    const broken = { whisperPath: path.join(dir, 'whisper.cpp-cuda', 'missing') }; // a graphics-card Whisper that isn't there
    const lines: string[] = [];
    const src = source();
    let calls = fakeTools();
    await evidence(src, cache, broken, (line) => lines.push(line)).getSpeechOrCaptions(true);
    expect(src.captions).toBe('caption text');
    expect(calls).toEqual(['agent-reach subtitle']);
    expect(lines[0]).toMatch(/speech couldn’t be turned into text \(Whisper .*wasn’t found.*\)\. Using YouTube’s captions instead/);

    // No captions either: the speech's error stands, since it's the real problem.
    fakeTools({ subtitle: REFUSED });
    await expect(evidence(source(), cache, broken).getSpeechOrCaptions(true)).rejects.toThrow(/Whisper .*wasn’t found/);

    // The speech wasn't just preferred (a video without captions, say): its error stands right away.
    calls = fakeTools();
    await expect(evidence(source(), cache, broken).getSpeechOrCaptions(false)).rejects.toThrow(/Whisper .*wasn’t found/);
    expect(calls).toEqual([]);
  });

  it('reports the refused captions, not just a missing Whisper, when there is no fallback', async () => {
    const ev = evidence(source({ captionsRefused: true }), new Cache(path.join(dir, 'cache-whisper')), { whisperPath: path.join(dir, 'no-whisper') });
    await expect(ev.getSpeech()).rejects.toThrow(/refused the captions.*Whisper isn’t installed/);
  });
});

