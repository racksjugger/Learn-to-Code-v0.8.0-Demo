// Install all and languages for lessons: which steps run for what's missing, the command line for the terminal that runs
// resources/install.ps1, its progress file, and reading the PATH again from Windows, so that programs installed since
// VS Code started are found without a restart.
import path from 'node:path';
import { missingSetup, type InstallStep, type SetupItem } from '../shared/messages';
import { run } from './proc';

/**
 * The steps resources/install.ps1 knows, in the order it runs them, with what the question before Install all lists for
 * each (the detail follows the name: "Deno with winget"). Languages have a question of their own (code/popups.ts).
 */
export const INSTALL_STEPS: Record<InstallStep, { label: string; detail?: string }> = {
  claude: { label: 'Claude Code', detail: 'with Anthropic’s installer' },
  'claude-login': { label: 'Claude Code login', detail: 'in your browser, with a Claude Pro, Max, Team or Enterprise plan' },
  uv: { label: 'uv', detail: 'with winget, to install Agent Reach' },
  'agent-reach': { label: 'Agent Reach', detail: '1.6.1 from its GitHub release, with yt-dlp and curl_cffi' },
  'curl-cffi': { label: 'curl_cffi', detail: 'into Agent Reach’s yt-dlp' },
  deno: { label: 'Deno', detail: 'with winget' },
  ffmpeg: { label: 'ffmpeg', detail: 'with winget' },
  whisper: { label: 'Whisper', detail: 'from its GitHub release, for any graphics card (about 20 MB)' },
  'whisper-model': { label: 'Whisper model', detail: 'from Hugging Face (about 550 MB)' },
  gcc: { label: 'C and C++' },
  bash: { label: 'Bash' },
  java: { label: 'Java' },
  dotnet: { label: 'C#' },
  go: { label: 'Go' },
  php: { label: 'PHP' },
  ruby: { label: 'Ruby' },
  lua: { label: 'Lua' },
  rust: { label: 'Rust' },
  kotlin: { label: 'Kotlin' }, // after Java, which it needs
  r: { label: 'R' },
  julia: { label: 'Julia' },
  dart: { label: 'Dart' },
};

/** Agent Reach's release on GitHub (the agent-reach package on PyPI is an impostor); the script checks its SHA-256. */
export const AGENT_REACH_WHEEL = 'https://github.com/Panniantong/Agent-Reach/releases/download/v1.6.1/agent_reach-1.6.1-py3-none-any.whl';

/** Whisper with Vulkan, built in racksjugger/Whisper-AI-Vulkan, and its model, from a fixed commit; the script checks their SHA-256. */
export const WHISPER_ZIP = 'https://github.com/racksjugger/Whisper-AI-Vulkan/releases/download/v1.9.5-vulkan.1/whisper-v1.9.5-vulkan-win-x64.zip';
export const WHISPER_MODEL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin';

/** The steps Install all runs for the setup check's results: those of every program that's missing, in the script's order. */
export function installSteps(items: SetupItem[]): InstallStep[] {
  const wanted = new Set(missingSetup(items).flatMap((i) => i.steps ?? []));
  return (Object.keys(INSTALL_STEPS) as InstallStep[]).filter((s) => wanted.has(s));
}

/** Windows PowerShell 5.1, which every Windows 10 and 11 has. */
export function powershellPath(): string {
  return path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * The terminal's arguments for running the script, as one Windows command line with the paths quoted (paths can't
 * contain quotes). `dryRun`, from LEARN_TO_CODE_INSTALL_DRY_RUN, shows the commands instead of running them: "1", or a
 * step's name to pretend that step fails.
 */
export function scriptArgs(script: string, steps: InstallStep[], progress: string, dryRun = ''): string {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `"${script}"`, '-Steps', steps.join(','), '-Progress', `"${progress}"`];
  if (dryRun) args.push('-DryRun');
  if ((Object.keys(INSTALL_STEPS) as string[]).includes(dryRun)) args.push('-FailAt', dryRun);
  return args.join(' ');
}

export type InstallProgress = { done: string[]; running?: string; failed?: { step: string; why: string }; ended: boolean };

/**
 * Reads the script's progress file, one line per event: "start <step>", "done <step>", "fail <step> <why>" and "end".
 * A last line without its newline is still being written, so it's left for the next read.
 */
export function readProgress(text: string): InstallProgress {
  const lines = text.replace(/^\uFEFF/, '').split('\n');
  lines.pop();
  const progress: InstallProgress = { done: [], ended: false };
  for (const line of lines) {
    const [word, step = '', ...why] = line.replace(/\r$/, '').split(' ');
    if (word === 'start') progress.running = step;
    else if (word === 'done') {
      progress.done.push(step);
      progress.running = undefined;
    } else if (word === 'fail') progress.failed = { step, why: why.join(' ').trim() };
    else if (word === 'end') progress.ended = true;
  }
  return progress;
}

/** Joins PATH lists: the first one's folders in its order, then the folders of the others that it doesn't have yet. */
export function mergePath(...lists: string[]): string {
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const list of lists) {
    for (const entry of list.split(';')) {
      const dir = entry.trim();
      const key = dir.replace(/^"|"$/g, '').replace(/[\\/]+$/, '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      dirs.push(dir);
    }
  }
  return dirs.join(';');
}

/**
 * Reads the PATH again from Windows and adds the folders that are new to this process's PATH, as a restart of VS Code
 * would. Other extensions in this window share the change. A dry run installs nothing, so it keeps the PATH a test set.
 */
export async function refreshPath(): Promise<void> {
  if (process.platform !== 'win32' || process.env.LEARN_TO_CODE_INSTALL_DRY_RUN) return;
  // Sent back in Base64, because the console's code page would garble letters outside it, as in some user names.
  const script =
    "$p = [string][Environment]::GetEnvironmentVariable('Path', 'Machine') + [char]10 + [string][Environment]::GetEnvironmentVariable('Path', 'User'); " +
    '[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p))';
  const res = await run(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', script], { notFound: '', signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
  if (res?.code !== 0) return;
  const [machine = '', user = ''] = Buffer.from(res.stdout.trim(), 'base64').toString('utf8').split('\n');
  process.env.PATH = mergePath(process.env.PATH ?? '', machine, user);
}
