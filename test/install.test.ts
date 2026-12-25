import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SetupItem } from '../shared/messages';
import { AGENT_REACH_WHEEL, WHISPER_MODEL, WHISPER_ZIP, INSTALL_STEPS, installSteps, mergePath, powershellPath, readProgress, refreshPath, scriptArgs } from '../src/install';

const SCRIPT = path.join(__dirname, '..', 'resources', 'install.ps1');

/** A setup check line with the given state and Install all steps. */
function item(id: string, ok: boolean, steps?: SetupItem['steps']): SetupItem {
  return { id, name: id, use: '', ok, required: true, commands: [], steps };
}

afterEach(() => vi.unstubAllEnvs());

describe('Install all', () => {
  it('runs the steps of what’s missing only, once each, in the script’s order', () => {
    const items = [item('deno', false, ['deno']), item('claude', false, ['claude', 'claude-login']), item('agent-reach', false, ['uv', 'agent-reach']), item('curl-cffi', false, ['uv', 'curl-cffi'])];
    expect(installSteps(items)).toEqual(['claude', 'claude-login', 'uv', 'agent-reach', 'curl-cffi', 'deno']);
    expect(installSteps([item('ffmpeg', true, ['ffmpeg']), item('whisper', false)])).toEqual([]); // installed, or nothing Install all can do
  });

  it('reads the progress file, leaving a line that’s still being written', () => {
    expect(readProgress('')).toEqual({ done: [], ended: false });
    expect(readProgress('\uFEFFstart uv\r\ndone uv\r\nstart agent-reach\r\n')).toEqual({ done: ['uv'], running: 'agent-reach', ended: false });
    expect(readProgress('start uv\ndone uv\nend')).toEqual({ done: ['uv'], ended: false }); // "end" hasn't got its newline yet
    expect(readProgress('start uv\ndone uv\nend\n')).toEqual({ done: ['uv'], ended: true });
    const failed = readProgress('start deno\nfail deno winget is turned off on this PC by an administrator (Group Policy).\n');
    expect(failed).toMatchObject({ done: [], failed: { step: 'deno', why: 'winget is turned off on this PC by an administrator (Group Policy).' }, ended: false });
  });

  it('adds new PATH folders after the ones this process has, ignoring case, trailing slashes and empty entries', () => {
    expect(mergePath('C:\\A;C:\\B\\', 'c:\\b;;C:\\C', ' C:\\a\\ ;C:\\D')).toBe('C:\\A;C:\\B\\;C:\\C;C:\\D');
    expect(mergePath('', 'C:\\A')).toBe('C:\\A');
  });

  it('quotes the paths on the terminal’s command line, and passes a dry run', () => {
    const args = scriptArgs('C:\\Program Files\\x\\install.ps1', ['uv', 'deno'], 'C:\\t m p\\progress.txt');
    expect(args).toBe('-NoProfile -ExecutionPolicy Bypass -File "C:\\Program Files\\x\\install.ps1" -Steps uv,deno -Progress "C:\\t m p\\progress.txt"');
    expect(scriptArgs('s', ['uv'], 'p', '1')).toMatch(/ -DryRun$/);
    expect(scriptArgs('s', ['uv'], 'p', 'deno')).toMatch(/ -DryRun -FailAt deno$/);
    expect(scriptArgs('s', ['uv'], 'p', 'toString')).toMatch(/ -DryRun$/); // not a step
  });

  it('keeps the script ASCII, with the same steps and Agent Reach release as the extension', () => {
    const bytes = readFileSync(SCRIPT);
    expect(bytes.every((b) => b < 0x80)).toBe(true); // Windows PowerShell 5.1 reads a file without a BOM as ANSI
    const text = bytes.toString('utf8');
    const names = /\$Names = \[ordered\]@\{([^}]*)\}/.exec(text)?.[1] ?? '';
    expect([...names.matchAll(/'([a-z-]+)'\s*=/g)].map((m) => m[1])).toEqual(Object.keys(INSTALL_STEPS));
    expect(text).toContain(`$AgentReachUrl = '${AGENT_REACH_WHEEL}'`);
    expect(text).toContain(`$WhisperUrl = '${WHISPER_ZIP}'`);
    expect(text).toContain(`$ModelUrl = '${WHISPER_MODEL}'`);
  });
});

describe.runIf(process.platform === 'win32')('the install script, in a dry run', () => {
  /** Runs resources/install.ps1 without installing anything and returns its exit code and progress file. */
  function dryRun(steps: string, ...more: string[]): { code: number | null; progress: string; output: string } {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'install-test-'));
    try {
      const progress = path.join(dir, 'progress.txt');
      const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, '-Steps', steps, '-Progress', progress, '-DryRun', '-StepSeconds', '0', ...more];
      const res = spawnSync(powershellPath(), args, { encoding: 'utf8', timeout: 60_000, windowsHide: true });
      return { code: res.status, progress: readFileSync(progress, 'utf8'), output: res.stdout + res.stderr };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('writes a start and a done line for each step, then the end', () => {
    const steps = Object.keys(INSTALL_STEPS);
    const res = dryRun(steps.join(','));
    expect(res.code).toBe(0);
    expect(res.progress).toBe([...steps.flatMap((s) => [`start ${s}`, `done ${s}`]), 'end', ''].join('\n'));
    expect(res.output).toContain(`tool install --force`);
  }, 60_000);

  it('stops at a step that fails, saying why, and exits with 1 without waiting for Enter', () => {
    const res = dryRun('uv,agent-reach,deno', '-FailAt', 'agent-reach');
    expect(res.code).toBe(1);
    expect(readProgress(res.progress)).toEqual({ done: ['uv'], running: 'agent-reach', failed: { step: 'agent-reach', why: 'A pretend failure, for testing (dry run).' }, ended: false });
  }, 60_000);

  it('refuses a step it doesn’t know', () => {
    const res = dryRun('uv,whatever');
    expect(res.code).toBe(1);
    expect(readProgress(res.progress).failed?.why).toMatch(/doesn't know the step whatever/);
  }, 60_000);

  it('reads the PATH again from Windows, keeping this process’s folders first', async () => {
    vi.stubEnv('PATH', 'C:\\not-a-real-folder');
    await refreshPath();
    const dirs = (process.env.PATH ?? '').split(';').map((d) => d.toLowerCase().replace(/\\$/, ''));
    expect(dirs[0]).toBe('c:\\not-a-real-folder');
    expect(dirs).toContain(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32').toLowerCase());
  }, 30_000);
});
