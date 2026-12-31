import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SetupItem } from '../shared/messages';
import { TOOLCHAINS } from '../src/code/toolchains';
import { AGENT_REACH_WHEEL, WHISPER_MODEL, WHISPER_ZIP, INSTALL_STEPS, installSteps, mergePath, powershellPath, readProgress, refreshPath, scriptArgs } from '../src/install';

const SCRIPT = path.join(__dirname, '..', 'resources', 'install.ps1');

const PUBLISHERS: Record<string, string> = {
  gcc: 'https://github.com/skeeto/w64devkit/releases/download/',
  bash: 'https://github.com/git-for-windows/git/releases/download/',
  java: 'https://github.com/adoptium/temurin25-binaries/releases/download/',
  dotnet: 'https://builds.dotnet.microsoft.com/dotnet/Sdk/',
  go: 'https://go.dev/dl/',
  php: 'https://downloads.php.net/~windows/releases/archives/',
  ruby: 'https://github.com/oneclick/rubyinstaller2/releases/download/',
  lua: 'https://downloads.sourceforge.net/project/luabinaries/',
  rust: 'https://static.rust-lang.org/dist/',
  kotlin: 'https://github.com/JetBrains/kotlin/releases/download/',
  r: 'https://cloud.r-project.org/bin/windows/base/old/',
  julia: 'https://julialang-s3.julialang.org/bin/winnt/x64/',
  dart: 'https://storage.googleapis.com/dart-archive/channels/stable/release/',
};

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

  it('keeps the scripts that run programs ASCII too', () => {
    for (const name of ['run.ps1', 'run-r.R']) expect(readFileSync(path.join(path.dirname(SCRIPT), name)).every((b) => b < 0x80), name).toBe(true);
  });

  it('downloads a language only from its publisher, over HTTPS, with a pinned SHA-256', () => {
    const table = /\$Languages = @\{([\s\S]*?)\n\}/.exec(readFileSync(SCRIPT, 'utf8'))![1];
    const rows = [...table.matchAll(/^  '([a-z]+)' = @\{([\s\S]*?)^  \}/gm)];
    for (const [, step, row] of rows) {
      const urls = row.match(/https:\/\/[^' ]+(?=')/g) ?? [];
      expect(urls.every((url) => url.startsWith(PUBLISHERS[step])), step).toBe(true);
      expect(row.match(/'[0-9a-f]{64}'/g), step).toHaveLength(urls.length);
      const folder = /Folder = '([\w-]+)'/.exec(row)![1];
      const program = /Test = @\('([^']+)'/.exec(row)![1];
      // Where the script puts the program is a place that the extension looks in.
      const chain = TOOLCHAINS.find((t) => t.download?.step === step)!;
      expect(chain.look({}).some((p) => p?.endsWith(path.join('learn-to-code', folder, ...program.split('\\')))), step).toBe(true);
    }
    const steps = TOOLCHAINS.flatMap((t) => (t.download ? [t.download.step] : [])).filter((s) => s !== 'deno');
    expect(rows.map((r) => r[1]).sort()).toEqual(steps.sort());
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
    expect(res.output).toContain('w64devkit-1.23.0.zip'); // a language's download
  }, 60_000);

  it('works in a folder with any letters, but doesn’t download what couldn’t start from there', () => {
    vi.stubEnv('LOCALAPPDATA', "C:\\gone\\Zoë O'Brien & 李 [1] $x");
    expect(dryRun('go,whisper,whisper-model')).toMatchObject({ code: 0, progress: expect.stringMatching(/end\n$/) });
    for (const step of ['java', 'kotlin', 'gcc']) expect(readProgress(dryRun(step).progress).failed?.why).toMatch(/letters that many programming tools can't read/);
    vi.stubEnv('LOCALAPPDATA', "C:\\gone\\Bob O'Brien & Co");
    expect(dryRun('java,gcc').code).toBe(0);
  }, 60_000);

  it('gives up on a download that stops', () => {
    expect(dryRun('lua').output).toContain('--connect-timeout 30 --speed-limit 1000 --speed-time 60');
  }, 60_000);

  it('says what went wrong with a download, also when PowerShell 7 started VS Code', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'install-test-'));
    const server = createServer((req, res) => void res.writeHead(req.url === '/gone' ? 404 : 200).end('not Lua')).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    /** Runs the script's Lua step with another link, in a scratch folder. */
    const install = async (url: string) => {
      const script = path.join(dir, 'install.ps1');
      const link = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${url}`;
      writeFileSync(script, readFileSync(SCRIPT, 'utf8').replace(/https:\/\/downloads\.sourceforge\.net\/[^']+/, link));
      const progress = path.join(dir, 'progress.txt');
      writeFileSync(progress, '');
      await new Promise((resolve) => execFile(powershellPath(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Steps', 'lua', '-Progress', progress], { windowsHide: true }, resolve).stdin?.end());
      return readProgress(readFileSync(progress, 'utf8')).failed?.why;
    };
    try {
      vi.stubEnv('LOCALAPPDATA', path.join(dir, 'local'));
      // What PowerShell 7 has under the name of one of Windows PowerShell's own modules.
      const module = path.join(dir, 'modules', 'Microsoft.PowerShell.Utility');
      mkdirSync(module, { recursive: true });
      writeFileSync(path.join(module, 'Microsoft.PowerShell.Utility.psd1'), "@{ ModuleVersion = '7.0.0.0'; CompatiblePSEditions = @('Core'); CmdletsToExport = @('Get-FileHash') }");
      vi.stubEnv('PSModulePath', `${path.dirname(module)};${path.join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules')}`);
      expect(await install('lua')).toMatch(/isn't the expected file \(its SHA-256 is [0-9A-F]{64}\)/);
      expect(await install('gone')).toMatch(/curl exit code 22\)\. The website didn't give the file/);
      expect(readdirSync(dir)).not.toContain('local'); // nothing was installed
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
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
