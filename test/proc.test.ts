import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { run, which } from '../src/proc';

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

  it('finds programs only in the full folders on PATH', () => {
    const { dir, name } = path.parse(process.execPath);
    vi.stubEnv('PATH', path.relative(process.cwd(), dir));
    expect(which(name)).toBeUndefined();
    vi.stubEnv('PATH', ['.', `"${dir}"`].join(path.delimiter));
    expect(which(name)?.toLowerCase()).toBe(process.execPath.toLowerCase());
  });
});
