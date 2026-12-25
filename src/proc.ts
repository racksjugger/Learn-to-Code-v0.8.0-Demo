import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export type ProcResult = { code: number | null; stdout: string; stderr: string };

export type RunOptions = {
  input?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  signal?: AbortSignal;
  /** Learner-friendly message used when the command doesn't exist. */
  notFound: string;
  /** Called with each complete line of stdout or stderr as it arrives. */
  onLine?: (stream: 'stdout' | 'stderr', line: string) => void;
  /** Don't keep stdout in memory (for commands whose output is only read through onLine). */
  discardStdout?: boolean;
};

/** Error thrown when the learner cancels while a command is running. */
export class CancelledError extends Error {
  /** Creates the standard cancellation error. */
  constructor() {
    super('Cancelled.');
  }
}

/** Error whose message is written for the learner and can be shown as-is. */
export class UserError extends Error {}

/** Runs a command without a shell, feeds it stdin, and resolves with its exit code and output (killing it on abort). */
export async function run(cmd: string, args: string[], opts: RunOptions): Promise<ProcResult> {
  // shortcut: no shell, so .cmd/.bat shims can't be run (claude/find.ts finds the program behind npm's claude.cmd). Older
  // versions of VS Code do run them, and then parts of the arguments could be taken for commands.
  if (/\.(cmd|bat)[. ]*$/i.test(cmd)) throw new UserError(opts.notFound);
  // An empty folder, because Windows, Python and yt-dlp use the programs, code and settings they find in the one they run in.
  const cwd = opts.cwd ?? (await mkdtemp(path.join(tmpdir(), 'learn-to-code-')));
  try {
    return await start(cmd, args, { ...opts, cwd });
  } finally {
    if (!opts.cwd) await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Starts a command for `run` and waits for it to end. */
function start(cmd: string, args: string[], opts: RunOptions): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new CancelledError());
    const child = spawn(cmd, args, { env: opts.env ?? process.env, cwd: opts.cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    const pending = { stdout: '', stderr: '' };
    const take = (stream: 'stdout' | 'stderr', chunk: string) => {
      if (stream === 'stderr') stderr += chunk;
      else if (!opts.discardStdout) stdout += chunk;
      if (!opts.onLine) return;
      const parts = (pending[stream] + chunk).split(/\r?\n|\r/);
      pending[stream] = parts.pop() ?? '';
      for (const line of parts) opts.onLine(stream, line);
    };
    child.stdout.setEncoding('utf8').on('data', (d: string) => take('stdout', d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => take('stderr', d));
    const onAbort = () => child.kill();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e: NodeJS.ErrnoException) => {
      opts.signal?.removeEventListener('abort', onAbort);
      reject(e.code === 'ENOENT' ? new UserError(opts.notFound) : e);
    });
    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', onAbort);
      for (const stream of ['stdout', 'stderr'] as const) if (pending[stream]) opts.onLine?.(stream, pending[stream]);
      if (opts.signal?.aborted) reject(new CancelledError());
      else resolve({ code, stdout, stderr });
    });
    child.stdin.on('error', () => {}); // the command may exit before reading all of stdin
    child.stdin.end(opts.input ?? '');
  });
}

/** Finds a program on PATH (trying Windows' executable extensions), returning its full path or undefined. */
export function which(name: string): string | undefined {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').map((e) => e.toLowerCase()) : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter).map((d) => d.replace(/^"|"$/g, ''))) {
    if (!path.isAbsolute(dir)) continue; // such as ".": whatever folder VS Code was started in
    for (const ext of ['', ...exts]) {
      const candidate = path.join(dir, name + ext);
      if (existsSync(candidate) && (ext || process.platform !== 'win32')) return candidate;
    }
  }
  return undefined;
}
