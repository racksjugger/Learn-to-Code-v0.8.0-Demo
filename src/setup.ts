// The setup check on Home: which of the programs that building a lesson needs are installed, and how to get the others.
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { InstallStep, SetupItem } from '../shared/messages';
import { findClaude } from './claude/find';
import { AGENT_REACH_WHEEL, WHISPER_MODEL, WHISPER_ZIP } from './install';
import { findFfmpeg } from './media/ffmpeg';
import { findWhisperCli, findWhisperModel } from './media/whisper';
import type { Tools } from './pipeline/evidence';
import { CancelledError, run, which, type ProcResult } from './proc';
import { findYtDlp } from './sources/youtube';

const TIMEOUT = 15_000;

/** Install all's steps for a program; its script is for Windows only. */
function steps(...names: InstallStep[]): { steps?: InstallStep[] } {
  return process.platform === 'win32' ? { steps: names } : {};
}

/** Checks every program that building a lesson uses; nothing here goes to YouTube or uses Claude. */
export async function checkSetup(tools: Omit<Tools, 'ytDlpConfigDir' | 'languagePaths' | 'resources'>): Promise<SetupItem[]> {
  const ytDlp = findYtDlp(tools.ytDlpPath);
  const [claude, runtime, whisper] = await Promise.all([claudeItem(tools.claudePath), hasJsRuntime(), whisperItem(tools)]);
  const items: SetupItem[] = [claude];
  const uv: InstallStep[] = which('uv') ? [] : ['uv'];
  items.push({
    id: 'agent-reach',
    name: 'Agent Reach',
    use: 'reads YouTube videos',
    ok: exists(tools.agentReachPath) && exists(ytDlp),
    required: true,
    commands: [
      ...(uv.length ? ['winget install --id astral-sh.uv -e --source winget'] : []),
      // --system-certs: HTTPS is checked with Windows' certificates, as browsers do, which an antivirus that scans HTTPS adds to
      `uv tool install --system-certs ${AGENT_REACH_WHEEL} --with "yt-dlp[curl-cffi]"`,
      'uv tool update-shell', // puts it on PATH; "agent-reach setup" isn't needed, and adds files to the user's other AI tools
    ],
    note: 'Install it only with these commands: the agent-reach package on PyPI is an impostor. Open a new PowerShell window after each one.',
    ...steps(...uv, 'agent-reach'),
  });
  // Only Agent Reach's own yt-dlp can be checked: its Python is in the folder above.
  const python = path.join(path.dirname(ytDlp), 'python.exe');
  if (existsSync(python) && existsSync(ytDlp)) {
    items.push({
      id: 'curl-cffi',
      name: 'curl_cffi',
      use: 'without it, YouTube refuses downloads',
      ok: existsSync(path.join(path.dirname(ytDlp), '..', 'Lib', 'site-packages', 'curl_cffi')),
      required: true,
      commands: [`uv pip install --system-certs --python "${python}" "yt-dlp[curl-cffi]"`],
      ...steps(...uv, 'curl-cffi'),
    });
  }
  items.push(
    { id: 'deno', name: 'Deno', use: 'helps read YouTube videos', ok: runtime, required: true, commands: ['winget install --id DenoLand.Deno -e --source winget'], ...steps('deno') },
    {
      id: 'ffmpeg',
      name: 'ffmpeg',
      use: 'reads the video’s picture and sound',
      ok: hasFfmpeg(tools.ffmpegPath),
      required: true,
      commands: ['winget install --id Gyan.FFmpeg -e --source winget --scope user'],
      ...steps('ffmpeg'),
    },
    whisper,
  );
  return items;
}

/** Windows' exit code for a program that can't start because a DLL it needs is missing (STATUS_DLL_NOT_FOUND). */
const DLL_NOT_FOUND = [0xc0000135, -0x3ffffecb];

/**
 * Checks that Whisper is installed and starts: whisper.cpp's own downloads need the Visual C++
 * runtime, which not every PC has. `--help` returns before Whisper loads anything for the graphics card.
 */
async function whisperItem(tools: { whisperPath?: string; whisperModel?: string }): Promise<SetupItem> {
  const cli = await findWhisperCli(tools.whisperPath);
  const res = cli ? await run(cli, ['--help'], { notFound: '', cwd: path.dirname(cli), signal: AbortSignal.timeout(TIMEOUT) }).catch(() => undefined) : undefined;
  const model = !!findWhisperModel(tools.whisperModel, cli);
  const item = whisperStatus(!!cli && model, res);
  if (item.ok) return item;
  // Install all's build is used before the processor build, but not before a path in the settings or a CUDA build.
  const names: InstallStep[] = [];
  if (res?.code !== 0 && !tools.whisperPath?.trim() && !/cuda/i.test(cli ?? '')) names.push('whisper');
  if (!model && !tools.whisperModel?.trim()) names.push('whisper-model');
  return names.length ? { ...item, ...steps(...names) } : item;
}

/** Turns the result of starting `whisper-cli --help` into Setup's line for Whisper; `installed` says whether its files were found. */
export function whisperStatus(installed: boolean, res: ProcResult | undefined): SetupItem {
  const item = { id: 'whisper', name: 'Whisper', use: 'turns speech into text, for video files and videos without captions', required: true };
  const install = {
    commands: [],
    note: 'Unzip Whisper so that whisper-cli.exe is in %LOCALAPPDATA%\\Programs\\whisper.cpp-vulkan, and put the model in %LOCALAPPDATA%\\Programs\\whisper.cpp\\models.',
    links: [
      { label: 'Whisper (about 20 MB)', url: WHISPER_ZIP },
      { label: 'Model (about 550 MB)', url: WHISPER_MODEL },
    ],
  };
  if (!installed) return { ...item, ok: false, ...install };
  if (res?.code === 0) return { ...item, ok: true, commands: [] };
  if (res && DLL_NOT_FOUND.includes(res.code ?? 0)) {
    return {
      ...item,
      ok: false,
      commands: ['winget install --id Microsoft.VCRedist.2015+.x64 -e --source winget'],
      note: 'It’s installed, but can’t start without the Microsoft Visual C++ runtime. Installing that asks for administrator rights.',
    };
  }
  return { ...item, ok: false, ...install, note: `It’s installed, but didn’t start${res ? ` (exit code ${res.code})` : ''}, so install it again. ${install.note}` };
}

/** Checks that Claude Code is installed and logged in. */
async function claudeItem(setting: string): Promise<SetupItem> {
  const item = { id: 'claude', name: 'Claude Code', use: 'writes the lessons; needs a Claude subscription', required: true };
  const program = findClaude(setting);
  // On Windows, a plain name means that it isn't there: the PATH can still have npm's claude.cmd without its program.
  if (!exists(program) || (process.platform === 'win32' && !/[\\/]/.test(program))) {
    return { ...item, ok: false, commands: ['irm https://claude.ai/install.ps1 | iex', 'claude'], note: 'The second command logs you in.', ...steps('claude', 'claude-login') };
  }
  // Its answer includes the account's email address, so it's never logged.
  const res = await run(program, ['auth', 'status'], { notFound: '', signal: AbortSignal.timeout(TIMEOUT) }).catch((e: Error) => e);
  if (res instanceof Error) {
    if (res instanceof CancelledError) return { ...item, ok: true, commands: [] }; // a slow PC: building says more
    const own = /[\\/]/.test(setting); // Install all's would not be used while the setting names another
    return { ...item, ok: false, commands: ['irm https://claude.ai/install.ps1 | iex'], note: `It’s installed, but didn’t start: ${program}. Delete that file and install Claude Code again${own ? ', and remove its path from the settings' : ''}.`, ...(own ? {} : steps('claude', 'claude-login')) };
  }
  if (loggedOut(res.stdout)) return { ...item, ok: false, commands: ['claude auth login'], note: 'It’s installed, but not logged in.', ...steps('claude-login') };
  return { ...item, ok: true, commands: [] };
}

/** True if `claude auth status` says nobody is logged in (an answer that can't be read counts as logged in: building says more). */
export function loggedOut(stdout: string): boolean {
  try {
    return JSON.parse(stdout).loggedIn === false;
  } catch {
    return false;
  }
}

/** True if a program exists, given its path or a name on PATH. */
function exists(program: string): boolean {
  return /[\\/]/.test(program) ? existsSync(program) : !!which(program);
}

/** True if yt-dlp has something to run YouTube's JavaScript with: Deno, or Node.js 20 or newer. */
async function hasJsRuntime(): Promise<boolean> {
  if (which('deno')) return true;
  const res = await run('node', ['--version'], { notFound: '', signal: AbortSignal.timeout(TIMEOUT) }).catch(() => undefined);
  return Number(/^v(\d+)/.exec(res?.stdout ?? '')?.[1] ?? 0) >= 20;
}

/** True if ffmpeg is installed. */
function hasFfmpeg(setting?: string): boolean {
  try {
    return !!findFfmpeg(setting);
  } catch {
    return false;
  }
}
