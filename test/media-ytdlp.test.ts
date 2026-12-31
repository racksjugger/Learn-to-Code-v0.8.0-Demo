import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { downloadMedia, findYtDlp } from '../src/sources/youtube';

const ytDlpPath = findYtDlp();

// A server on this computer stands in for YouTube's, and a proxy that isn't there keeps yt-dlp from reaching anything else.
describe.skipIf(!existsSync(ytDlpPath))('downloading with the real yt-dlp', { timeout: 60_000 }, () => {
  let dir: string;
  let server: Server;
  beforeAll(async () => {
    for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) vi.stubEnv(name, 'http://127.0.0.1:9');
    vi.stubEnv('NO_PROXY', '127.0.0.1');
    dir = await mkdtemp(path.join(tmpdir(), 'ltc-yt-dlp-'));
    server = createServer((req, res) => res.end(req.url));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    server.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  /** Downloads from a video with these pictures (width × height; no sound unless `sound`), and says which file it chose. */
  async function download(kind: 'audio' | 'video', sizes: [number, number][], folder: string, sound = false) {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const formats = sizes.map(([width, height]) => ({ format_id: `${width}x${height}`, url: `${url}/${width}x${height}`, ext: 'mp4', acodec: 'none', vcodec: height > 1920 || width > 1920 ? 'vp9' : 'avc1.640028', width, height, protocol: 'https' }));
    if (sound) formats.push({ ...formats[0], format_id: 'sound', url: `${url}/sound`, ext: 'm4a', acodec: 'mp4a.40.2', vcodec: 'none' });
    const info = JSON.stringify({ _type: 'video', id: 'GteJWhCikCk', title: 'Test', extractor: 'youtube', extractor_key: 'Youtube', webpage_url: url, formats });
    const to = path.join(dir, folder);
    await mkdir(to, { recursive: true });
    const file = await downloadMedia('GteJWhCikCk', kind, to, { agentReachPath: '', configDir: path.join(dir, 'config'), ytDlpPath, info });
    return { file: path.relative(dir, file), files: await readdir(to), text: await readFile(file, 'utf8') };
  }

  it('picks the right file, also for an upright video and one without sound', async () => {
    const wide: [number, number][] = [[640, 360], [1280, 720], [1920, 1080], [3840, 2160]];
    const upright = wide.map(([w, h]): [number, number] => [h, w]);
    const chosen = await Promise.all([
      download('video', wide, 'a'),
      download('video', [...upright, [480, 854]], 'b'),
      download('audio', wide, 'c', true),
      download('audio', wide, 'd'), // no sound: a small one, to find that out
    ]);
    expect(chosen.map((c) => c.text)).toEqual(['/1920x1080', '/1080x1920', '/sound', '/640x360']);
  });

  it('downloads into a folder whose name yt-dlp would read as its own variables', async () => {
    const { file, files } = await download('audio', [[640, 360]], '50%(title)s $HOME %TEMP% José', true);
    expect([file, files]).toEqual([path.join('50%(title)s $HOME %TEMP% José', 'audio.m4a'), ['audio.m4a']]);
  });
});
