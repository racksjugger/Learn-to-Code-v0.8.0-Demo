import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorLine, run, which } from '../src/proc';

afterEach(() => vi.unstubAllEnvs());

describe('running programs', () => {
  it('runs each one in an empty folder, where nothing can be waiting for it', async () => {
    const { stdout } = await run(process.execPath, ['-p', 'JSON.stringify([process.cwd(), fs.readdirSync("."), fs.readFileSync(0, "utf8")])'], { input: 'hi', notFound: '' });
    const [folder, files, input] = JSON.parse(stdout);
    expect(path.basename(folder)).toMatch(/^learn-to-code-/);
    expect(files).toEqual([]);
    expect(input).toBe('hi');
    expect(existsSync(folder)).toBe(false); // it's removed afterwards
  });

  it('refuses batch files, and says when a program isn’t there', async () => {
    for (const cmd of ['C:\\tools\\claude.CMD', 'x.bat', 'x.bat .', 'no-such-program']) await expect(run(cmd, [], { notFound: 'not found' })).rejects.toThrow('not found');
  });

  /** A program that starts another one, which holds on to its output for 20 seconds. `detached` keeps Node from ending that one itself. */
  const starts = (then: string) =>
    `const { pid } = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit', detached: true }); console.log(pid); ${then}`;

  it('ends what a stopped program started too, right away', async () => {
    const stop = new AbortController();
    let other = 0;
    let stopped = 0;
    const onLine = (_: string, line: string) => {
      other = Number(line);
      stopped = Date.now();
      stop.abort();
    };
    await expect(run(process.execPath, ['-e', starts('setInterval(() => {}, 1000)')], { notFound: '', signal: stop.signal, onLine })).rejects.toThrow('Cancelled');
    expect(Date.now() - stopped).toBeLessThan(4500); // it used to wait for the other one to end
    expect(other).toBeGreaterThan(0);
    expect(() => process.kill(other, 0)).toThrow('ESRCH'); // it's gone
  });

  it('keeps to a time limit when the program has ended but one it started still holds its output', async () => {
    let other = 0;
    const started = Date.now();
    const work = run(process.execPath, ['-e', starts('process.exit()')], { notFound: '', cwd: tmpdir(), signal: AbortSignal.timeout(1000), onLine: (_, line) => (other = Number(line)) });
    await expect(work).rejects.toThrow('Cancelled');
    process.kill(other);
    expect(Date.now() - started).toBeLessThan(4500);
  });

  it('keeps the start and the end of an output that’s far too long', async () => {
    const endless = `const line = 'x'.repeat(999999) + '\\n'; let n = 60; console.error('first'); const more = () => (n-- ? process.stderr.write(line, more) : console.error('last')); more();`;
    const { stderr } = await run(process.execPath, ['-e', endless], { notFound: '' });
    expect(stderr.length).toBeLessThan(50_000_000);
    expect([stderr.slice(0, 5), stderr.trimEnd().slice(-4)]).toEqual(['first', 'last']);
  });

  it('reads letters that arrive in pieces', async () => {
    const slowly = `const bytes = Buffer.from('é 日本 😀'); let i = 0; const next = () => i < bytes.length && process.stdout.write(bytes.subarray(i, ++i), () => setTimeout(next, 2)); next();`;
    expect((await run(process.execPath, ['-e', slowly], { notFound: '' })).stdout).toBe('é 日本 😀');
  });

  it('names the program that Windows doesn’t start', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ltc-blocked-'));
    const program = path.join(dir, 'yt-dlp.exe');
    await writeFile(program, 'MZ this is not a program'); // the same kind of error as a program that a policy forbids
    await expect(run(program, [], { notFound: 'Not found.' })).rejects.toThrow('Windows couldn’t start yt-dlp.exe (UNKNOWN).');
    await expect(run(path.join(dir, 'none.exe'), [], { notFound: 'Not found.' })).rejects.toThrow('Not found.');
    await rm(dir, { recursive: true, maxRetries: 5 });
  });

  it('says what went wrong with the line about it, not the last one', () => {
    const real = '[out#0/image2 @ 0001] Terminating thread with error: No such file or directory\n[out#0/image2 @ 0001] video:27KiB audio:0KiB\nframe=    1 fps=0.0 \r\nConversion failed!\r\n';
    expect(errorLine(real)).toBe('[out#0/image2 @ 0001] Terminating thread with error: No such file or directory');
    expect(errorLine('Error writing trailer: No space left on device\nConversion failed!')).toBe('the disk is full');
    expect([errorLine('only this\n'), errorLine('')]).toEqual(['only this', '']);
  });

  it('finds programs only in the full folders on PATH', () => {
    const { dir, name } = path.parse(process.execPath);
    vi.stubEnv('PATH', path.relative(process.cwd(), dir));
    expect(which(name)).toBeUndefined();
    vi.stubEnv('PATH', ['.', `"${dir}"`].join(path.delimiter));
    expect(which(name)?.toLowerCase()).toBe(process.execPath.toLowerCase());
  });
});
