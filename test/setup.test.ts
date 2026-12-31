import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { missingSetup } from '../shared/messages';
import { findClaude } from '../src/claude/find';
import { AGENT_REACH_WHEEL, installSteps } from '../src/install';
import { checkSetup, loggedOut, whisperStatus } from '../src/setup';

let dir: string;

/** Makes an empty file in the test folder and returns its path. */
function touch(...parts: string[]): string {
  const file = path.join(dir, ...parts);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '');
  return file;
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'setup-test-'));
  // A computer with nothing installed.
  for (const name of ['PATH', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME']) vi.stubEnv(name, path.join(dir, name));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe.runIf(process.platform === 'win32')('finding Claude Code', () => {
  it('runs the program behind npm’s claude.cmd, from PATH or the setting', () => {
    const shim = touch('PATH', 'claude.cmd');
    const exe = touch('PATH', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    expect(findClaude().toLowerCase()).toBe(exe.toLowerCase());
    expect(findClaude(shim)).toBe(exe);
  });

  it('keeps a full path, finds the native install that isn’t on PATH yet, and otherwise stays plain', () => {
    expect(findClaude('C:\\tools\\claude.exe', dir)).toBe('C:\\tools\\claude.exe');
    expect(findClaude('claude', dir)).toBe('claude');
    touch('PATH', 'claude.cmd'); // a shim with nothing behind it can't be run
    expect(findClaude('claude', dir)).toBe('claude');
    const native = touch('.local', 'bin', 'claude.exe');
    expect(findClaude('claude', dir)).toBe(native);
  });
});

describe('setup check', () => {
  it.runIf(process.platform === 'win32')('doesn’t call a Claude Code that can’t start installed', async () => {
    const claude = async (setting = 'claude') => (await checkSetup({ claudePath: setting, agentReachPath: 'agent-reach' }))[0];
    touch('PATH', 'claude.cmd'); // npm's, whose program was deleted
    expect(await claude()).toMatchObject({ ok: false, steps: ['claude', 'claude-login'] });
    const broken = touch('PATH', 'claude.exe');
    expect(await claude()).toMatchObject({ ok: false, note: expect.stringMatching(/didn’t start/), steps: ['claude', 'claude-login'] });
    expect((await claude(broken)).steps).toBeUndefined(); // the setting would still name the broken one
  });

  it('lists everything as missing on a new computer, with a way to get each', async () => {
    const items = await checkSetup({ claudePath: 'claude', agentReachPath: 'agent-reach' });
    expect(items.map((i) => [i.id, i.ok, i.required])).toEqual([
      ['claude', false, true],
      ['agent-reach', false, true],
      ['deno', false, true],
      ['ffmpeg', false, true],
      ['whisper', false, true],
    ]);
    for (const i of items) expect(i.commands.length + (i.links?.length ?? 0)).toBeGreaterThan(0);
    expect(missingSetup(items)).toHaveLength(5);
    expect(missingSetup(items.map((i) => ({ ...i, ok: true })))).toEqual([]);
  });

  it.runIf(process.platform === 'win32')('gives Install all its steps for each missing program (uv first, when it’s missing too)', async () => {
    const items = await checkSetup({ claudePath: 'claude', agentReachPath: 'agent-reach' });
    expect(Object.fromEntries(items.map((i) => [i.id, i.steps]))).toEqual({
      claude: ['claude', 'claude-login'],
      'agent-reach': ['uv', 'agent-reach'],
      deno: ['deno'],
      ffmpeg: ['ffmpeg'],
      whisper: ['whisper', 'whisper-model'],
    });
    expect(installSteps(items)).toEqual(['claude', 'claude-login', 'uv', 'agent-reach', 'deno', 'ffmpeg', 'whisper', 'whisper-model']);
    // Agent Reach from its pinned release, never PyPI's impostor.
    expect(items.find((i) => i.id === 'agent-reach')!.commands).toContain(`uv tool install --system-certs ${AGENT_REACH_WHEEL} --with "yt-dlp[curl-cffi]"`);
  });

  it.runIf(process.platform === 'win32')('counts Whisper only when it starts, not when its files are merely there', async () => {
    const tools = { claudePath: 'claude', agentReachPath: 'agent-reach', whisperModel: touch('models', 'ggml-tiny.bin') };
    const items = await checkSetup({ ...tools, whisperPath: touch('broken', 'whisper-cli.exe') }); // an empty file can't be started
    const whisper = items.find((i) => i.id === 'whisper')!;
    expect(whisper).toMatchObject({ ok: false, required: true });
    expect(whisper.note).toMatch(/didn’t start/);
    expect(whisper.steps).toBeUndefined(); // Install all's build wouldn't be used while the setting names another

    // Without the setting, a broken processor build is replaced; the model that's there stays.
    touch('LOCALAPPDATA', 'Programs', 'whisper.cpp', 'whisper-cli.exe');
    touch('LOCALAPPDATA', 'Programs', 'whisper.cpp', 'models', 'ggml-tiny.bin');
    const again = await checkSetup({ claudePath: 'claude', agentReachPath: 'agent-reach' });
    expect(again.find((i) => i.id === 'whisper')).toMatchObject({ ok: false, steps: ['whisper'] });
  });

  it('says how to fix a Whisper that doesn’t start', () => {
    const result = (code: number) => ({ code, stdout: '', stderr: '' });
    expect(whisperStatus(true, result(0))).toMatchObject({ ok: true, required: true, commands: [] });
    expect(whisperStatus(false, undefined)).toMatchObject({ ok: false, required: true });
    expect(whisperStatus(false, undefined).links).toHaveLength(2);
    // A DLL is missing: the Visual C++ runtime. Node gives Windows' code as unsigned, but a signed one is handled too.
    for (const code of [0xc0000135, -1073741515]) {
      const item = whisperStatus(true, result(code));
      expect(item.ok).toBe(false);
      expect(item.commands).toEqual(['winget install --id Microsoft.VCRedist.2015+.x64 -e --source winget']);
    }
    expect(whisperStatus(true, result(3)).note).toMatch(/exit code 3/);
  });

  it('tells logged out from logged in, and doesn’t block on an answer it can’t read', () => {
    expect(loggedOut('{"loggedIn": false}')).toBe(true);
    expect(loggedOut('{"loggedIn": true}')).toBe(false);
    expect(loggedOut("error: unknown command 'auth'")).toBe(false);
  });
});
