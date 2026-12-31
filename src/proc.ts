import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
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

const STOP_MS = 5000; // how long a stopped program gets to be gone, before run() ends without it
const MOST_OUTPUT = 50_000_000; // characters kept of a program's output; yt-dlp's longest answers are about 8 million
const KEPT = 1_000_000; // of a longer output: its start and its end

/** Runs a command without a shell, feeds it stdin, and resolves with its exit code and output (on abort, it's ended with everything it started). */
export async function run(cmd: string, args: string[], opts: RunOptions): Promise<ProcResult> {
  // shortcut: no shell, so .cmd/.bat shims can't be run (claude/find.ts finds the program behind npm's claude.cmd). Older
  // versions of VS Code do run them, and then parts of the arguments could be taken for commands.
  if (/\.(cmd|bat)[. ]*$/i.test(cmd)) throw new UserError(opts.notFound);
  // An empty folder, because Windows, Python and yt-dlp use the programs, code and settings they find in the one they run in.
  const cwd = opts.cwd ?? (await mkdtemp(path.join(tmpdir(), 'learn-to-code-')));
  try {
    return await start(cmd, args, { ...opts, cwd });
  } finally {
    if (!opts.cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

/** Starts a command for `run` and waits for it to end. */
function start(cmd: string, args: string[], opts: RunOptions): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new CancelledError());
    /** Says why the program couldn't be started. */
    const notStarted = (e: NodeJS.ErrnoException) =>
      reject(new UserError(e.code === 'ENOENT' ? opts.notFound : `Windows couldn’t start ${path.basename(cmd)} (${e.code}). An antivirus or a rule on this computer may be blocking it.`));
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(cmd, args, { env: opts.env ?? process.env, cwd: opts.cwd, windowsHide: true });
    } catch (e) {
      return notStarted(e as NodeJS.ErrnoException); // some reasons are thrown, and others come as an 'error' event
    }
    let stdout = '';
    let stderr = '';
    const pending = { stdout: '', stderr: '' };
    const take = (stream: 'stdout' | 'stderr', chunk: string) => {
      if (stream === 'stderr') stderr = append(stderr, chunk);
      else if (!opts.discardStdout) stdout = append(stdout, chunk);
      if (!opts.onLine) return;
      const parts = (pending[stream] + chunk).split(/\r?\n|\r/);
      pending[stream] = parts.pop() ?? '';
      for (const line of parts) opts.onLine(stream, line);
    };
    child.stdout.setEncoding('utf8').on('data', (d: string) => take('stdout', d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => take('stderr', d));
    let stopping: ReturnType<typeof setTimeout> | undefined;
    /** Ends run() without waiting for a program that can't be stopped, or for one that left another holding its output. */
    const giveUp = () => {
      child.kill();
      for (const stream of child.stdio) stream?.destroy();
      child.unref();
      reject(new CancelledError());
    };
    const onAbort = () => {
      if (child.exitCode !== null || child.signalCode !== null) return giveUp();
      stopping = setTimeout(giveUp, STOP_MS);
      stopTree(child);
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const ended = () => {
      clearTimeout(stopping);
      opts.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (e) => {
      ended();
      notStarted(e);
    });
    child.on('close', (code) => {
      ended();
      for (const stream of ['stdout', 'stderr'] as const) if (pending[stream]) opts.onLine?.(stream, pending[stream]);
      if (opts.signal?.aborted) reject(new CancelledError());
      else resolve({ code, stdout, stderr });
    });
    child.stdin.on('error', () => {}); // the command may exit before reading all of stdin
    child.stdin.end(opts.input ?? '');
  });
}

/**
 * Ends a running program and everything it started: when only the program is ended, on Windows the others go on, with its
 * output still open. It must not have ended by itself: Windows gives its id to another program then. (taskkill compares when
 * programs started, so it spares the ones whose parent had this id before.)
 */
function stopTree(child: ChildProcess): void {
  if (process.platform !== 'win32') return void child.kill();
  const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
  try {
    const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    killer.on('error', () => child.kill()).on('exit', () => child.kill());
  } catch {
    child.kill(); // an administrator can forbid taskkill
  }
}

/** Adds to a program's output, and drops the middle once it's far too long: one that never stops printing would use up the memory. */
function append(output: string, chunk: string): string {
  const all = output + chunk;
  return all.length <= MOST_OUTPUT ? all : `${all.slice(0, KEPT)}\n…\n${all.slice(-KEPT)}`;
}

/** Returns the line of a program's error output that says what went wrong, for a message: its last line can be about something else. */
export function errorLine(stderr: string): string {
  if (/no space left on device/i.test(stderr)) return 'the disk is full';
  const lines = stderr.trim().split(/[\r\n]+/).filter((line) => line !== 'Conversion failed!'); // ffmpeg's last line
  return (lines.filter((line) => /error|fail/i.test(line)).pop() ?? lines.pop() ?? '').trim().slice(0, 200);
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
