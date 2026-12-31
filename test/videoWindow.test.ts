import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VideoWindow } from '../src/videoWindow';

// Talking to the script that opens and moves the windows, with a stand-in for it: no test opens a
// window. The script itself, resources/video-window.ps1, is checked by hand.
const STAND_IN = `
let asked = 0;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { videoId, url, seconds } = JSON.parse(line);
  const say = (what) => console.log(JSON.stringify(what));
  if (videoId === 'no-browser') { say({ error: 'no Chrome or Edge' }); process.exit(); }
  if (videoId === 'crash') process.exit(1);
  if (videoId === 'cut-off') { process.stdout.write('{"did":"ope'); process.exit(1); }
  console.log('something that is not an answer');
  if (!asked++) say({ did: 'opened', width: 640 });
  else say({ did: 'jumped', width: 0 });
  console.error(videoId + ' ' + seconds + ' ' + url);
  if (videoId === 'closing') { say({ closed: true, restored: true }); process.exit(); }
});`;

describe('the video window', () => {
  const started: ChildProcess[] = [];
  const closed = vi.fn();
  let lines: string[] = [];
  /** Starts the stand-in. */
  const start = () => {
    const script = spawn(process.execPath, ['-e', STAND_IN]);
    started.push(script);
    return script;
  };
  /** Makes a window with nothing open yet. */
  const create = (log = lines) => new VideoWindow(start, closed, (line) => log.push(line));

  afterEach(() => {
    started.splice(0).forEach((script) => script.kill());
    lines = []; // a new list: the last test's script may still be writing to its own
    closed.mockClear();
  });

  it('opens a video, then jumps within it, with one script', async () => {
    const video = create();
    expect(await video.show('z0E22a4tR2A', 95)).toBe(640); // VS Code was made 640 wide
    expect(await video.show('z0E22a4tR2A', 120)).toBe(0);
    expect(started).toHaveLength(1);
    expect(lines).toContain('Video window: opened https://www.youtube.com/watch?v=z0E22a4tR2A&t=95s.');
    expect(lines).toContain('Video window: jumped https://www.youtube.com/watch?v=z0E22a4tR2A&t=120s.');
    await vi.waitFor(() => expect(lines).toContain('Video window: z0E22a4tR2A 120 https://www.youtube.com/watch?v=z0E22a4tR2A&t=120s')); // what the script was asked
  });

  it('ignores a link while another is opening', async () => {
    const video = create();
    const first = video.show('z0E22a4tR2A', 95);
    expect(await video.show('z0E22a4tR2A', 120)).toBe(0);
    expect(await first).toBe(640);
    expect(lines.filter((line) => line.includes('120'))).toEqual([]);
  });

  it('says when a video can’t be shown this way, and tries again for the next link', async () => {
    const video = create();
    expect(await video.show('no-browser', 0)).toBeUndefined();
    expect(lines[0]).toMatch(/couldn’t open .* \(no Chrome or Edge\)\.$/);
    await once(started[0], 'close');
    expect(await video.show('crash', 0)).toBeUndefined();
    expect(await video.show('cut-off', 0)).toBeUndefined();
    expect(await video.show('z0E22a4tR2A', 0)).toBe(640);
    expect(started).toHaveLength(4);

    expect(await new VideoWindow(() => undefined, closed, () => undefined).show('z0E22a4tR2A', 0)).toBeUndefined(); // not Windows
    expect(await new VideoWindow(() => spawn('no-such-program'), closed, () => undefined).show('z0E22a4tR2A', 0)).toBeUndefined();
    const blocked = () => {
      throw new Error('spawn UNKNOWN'); // what Node does when a rule on the computer forbids PowerShell
    };
    expect(await new VideoWindow(blocked, closed, (line) => lines.push(line)).show('z0E22a4tR2A', 0)).toBeUndefined();
    expect(lines).toContain('Video window: couldn’t start PowerShell (spawn UNKNOWN).');
  });

  it('notices when the video is closed, and opens it again for the next link', async () => {
    const video = create();
    expect(await video.show('closing', 0)).toBe(640);
    await vi.waitFor(() => expect(closed).toHaveBeenCalledWith(true));
    expect(await video.show('z0E22a4tR2A', 0)).toBe(640);
    expect(started).toHaveLength(2);
  });
});
