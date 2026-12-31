// What the languages' programs have in common: how a language is described, and the
// helpers that find its program, start it and read what it says. The languages themselves are in scripts.ts and
// compiled.ts. A check only reads the lesson's code, because that comes from a video: some commands that look like checks
// run it (perl -c, cargo check, go run).
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { languageName } from '../../shared/languages';
import type { InstallStep } from '../../shared/messages';
import type { ProjectFile } from '../pipeline/steps';
import { run, type ProcResult } from '../proc';

/** A language's program on this PC. `helper` is the one of the toolchain that it needs. */
export type Found = { program: string; version: [number, number]; helper?: Found };

/** What a check or a run works with: the program that was found, the project's files, and where they are. */
export type Job = Found & {
  files: ProjectFile[]; // the project's files, in every language
  last?: string; // for a run: the file the learner worked on last, if it's a program of its own
  folder: string; // has the files; during a check, nothing else
  temp: string; // for compiled files
  resources: string; // the extension's own scripts
  signal?: AbortSignal;
};

/** A mistake that a check found in one of the lesson's files. */
export type Problem = { file: string; line?: number; message: string };

/** One command of a run. */
export type Command = {
  program: string;
  args: string[];
  show: string; // how a learner would type it
  env?: Record<string, string>;
  fresh?: true; // starts a program that was made just now, which an antivirus may check first
};

/** Why a program's code can't be checked, in words for the learner. */
export class CannotCheck extends Error {}

/** Where programs are looked for, besides the usual places. */
export type Places = { ytDlpPath?: string };

/** What Learn to Code downloads for a language: its step in resources/install.ps1, and its size in MB, also once it's unpacked. */
export type Download = { step: InstallStep; mb: number; disk?: number; from: string };

export type Toolchain = {
  id: string; // its name in the learnToCode.languagePaths setting
  languages: string[]; // what it checks and runs, by id in the table (shared/languages.ts)
  alsoRuns?: string[]; // checked somewhere else
  needs?: string; // another toolchain that has to be there too: Kotlin needs Java
  reads?: string[]; // the languages of other files that its check needs beside the code
  programs: string[]; // what "I already have it…" accepts, the usual one first
  /** Lists where the program may be, the learner's own before Learn to Code's downloads. */
  look: (places: Places) => (string | undefined)[];
  /** The command that starts it, for a program that isn't started by itself. */
  launch?: (found: Pick<Found, 'program' | 'helper'>) => [program: string, ...args: string[]];
  version: { args: string[]; pattern: RegExp; min: [number, number]; other?: string }; // other: what's wrong with a program that gives another answer
  sample: { path: string; code: string }; // a correct program: one that works here finds nothing wrong with it
  /** Finds mistakes in the files without running them. */
  check: (job: Job) => Promise<Problem[]>;
  /** The commands that run the program in its folder, or none if there's nothing to run yet. */
  run: (job: Job) => Command[];
  sealed?: true; // its programs can't get at anything outside the lesson's folder
  dialects?: true; // what it finds can be a difference between databases, so it doesn't count as a mistake
  download?: Download;
  site?: string; // where to get it by hand, for one without a download
};

const CHECK_LIMIT = 120_000; // Go compiles its own library the first time

/** The folder with Learn to Code's own downloads of languages; deleting one there removes that language. */
export function languagesFolder(...parts: string[]): string {
  return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'learn-to-code', ...parts);
}

/** Returns a path inside one of Windows' folders, such as LOCALAPPDATA, or undefined if this PC doesn't have it. */
export function inside(variable: string, ...parts: string[]): string | undefined {
  const folder = process.env[variable];
  return folder ? path.join(folder, ...parts) : undefined;
}

/** Lists a program in each of a folder's subfolders with a matching name, the highest version first. */
export function inFolders(parent: string | undefined, name: RegExp, ...program: string[]): string[] {
  if (!parent || !existsSync(parent)) return [];
  let names: string[];
  try {
    names = readdirSync(parent).filter((n) => name.test(n));
  } catch {
    return []; // a folder that this account can't read, or a file
  }
  return names.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((n) => path.join(parent, n, ...program));
}

/** Lists a program in the folders that winget makes for a package. */
export function fromWinget(name: RegExp, ...program: string[]): string[] {
  return inFolders(inside('LOCALAPPDATA', 'Microsoft', 'WinGet', 'Packages'), name, ...program);
}

/** Puts a program's own folder first on the PATH: MSYS2's compilers only find their libraries that way. */
export function withOwnFolder(program: string): string {
  return `${path.dirname(program)};${process.env.PATH ?? ''}`;
}

/** Runs the job's program (or another one) in its folder, with a time limit. */
export function exec(job: Job, args: string[], env: Record<string, string> = {}, program = job.program): Promise<ProcResult> {
  const limit = AbortSignal.timeout(CHECK_LIMIT);
  const stop = new AbortController();
  for (const s of [limit, job.signal]) s?.addEventListener('abort', () => stop.abort(), { once: true });
  if (job.signal?.aborted) stop.abort();
  // LC_ALL: messages in English. BASH_ENV: a file that Bash would run first.
  return run(program, args, { cwd: job.folder, env: { ...process.env, PATH: withOwnFolder(program), LC_ALL: 'C', BASH_ENV: '', ...env }, notFound: `${path.basename(program)} is missing.`, signal: stop.signal });
}

/** Returns the lesson file that a place in a check's output is about, or undefined for any other file. */
export function ownFile(place: string, job: Job): string | undefined {
  const plain = place.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!/^(file:\/\/\/|[a-z]:|\/)/i.test(plain)) return job.files.find((f) => f.path === plain)?.path;
  const folder = `/${path.basename(job.folder)}/`; // it has a random name
  const at = plain.lastIndexOf(folder);
  return at < 0 ? undefined : job.files.find((f) => f.path === plain.slice(at + folder.length))?.path;
}

export const PLAIN = /^(.+?):(\d+):(?:\d+:)? (.+)$/gm; // main.py:3: expected ':'

/** Reads a check's output: each match of `pattern` (file, line, message) about one of the lesson's files is a problem. */
export function problemsIn(output: string, pattern: RegExp, job: Job): Problem[] {
  return [...output.matchAll(pattern)].flatMap(([, place, line, message]) => {
    const file = ownFile(place, job);
    return file ? [{ file, line: Number(line) || undefined, message: message.trim() }] : [];
  });
}

/** Lists a job's files in some languages. */
export function filesIn(job: Pick<Job, 'files'>, ...languages: string[]): ProjectFile[] {
  return job.files.filter((f) => languages.includes(f.language));
}

/** Lists the paths of a job's files in some languages. */
export function pathsIn(job: Pick<Job, 'files'>, ...languages: string[]): string[] {
  return filesIn(job, ...languages).map((f) => f.path);
}

/** Returns a file's text. */
export function textOf(file: ProjectFile): string {
  return file.lines.join('\n');
}

/** True if code takes in a file from outside the lesson. `names` finds the ones it names, each in its first group. */
export function usesOthers(job: Job, language: string, names: RegExp): boolean {
  return filesIn(job, language).some((f) => [...textOf(f).matchAll(names)].some(([, name]) => isElsewhere(name, f.path)));
}

/** True if a file named in the code of `from` is outside the lesson's folder. */
function isElsewhere(name: string, from: string): boolean {
  const plain = name.trim().replace(/\\/g, '/');
  return /^(\/|~|file:|[a-z]:)/i.test(plain) || path.posix.join(path.posix.dirname(from), plain).startsWith('..');
}

/** Says that a program needs something its language doesn't come with, so that the check can't tell what else is wrong. */
export function notIncluded(name: string, language: string): CannotCheck {
  return new CannotCheck(`The program needs ${name}, which doesn’t come with ${languageName(language)}.`);
}

const TAKES_IN = /\b(?:import|from|require\w*|include\w*|source|load\w*|dofile|use|using)\b/; // how code names another file it needs

/** True if another file takes this one in, as in "import helper", source("helper.R") or ./helper.sh. */
export function isTakenIn(file: ProjectFile, files: ProjectFile[]): boolean {
  const [, name, ending] = /([^/]+?)(\.\w+)?$/.exec(file.path)!.map((s) => s?.replace(/\W/g, '\\$&') ?? '');
  const named = new RegExp(`\\b${name}\\b`);
  const whole = new RegExp(`\\b${name}${ending}\\b`);
  return files.some((f) => f.path !== file.path && f.lines.some((line) => (TAKES_IN.test(line) && named.test(line)) || whole.test(line)));
}

/** Picks the file a program starts from: the learner's last one, one with a line that says so, one called main, one that no other file takes in, or the first. */
export function startFile(files: ProjectFile[], last?: string, starts?: RegExp): ProjectFile | undefined {
  return files.find((f) => f.path === last) ?? files.find((f) => starts?.test(textOf(f))) ?? files.find((f) => /(?:^|\/)(?:main|index|app)\.\w+$/i.test(f.path)) ?? files.find((f) => !isTakenIn(f, files)) ?? files[0];
}

/** The run of a language whose program starts one file, as in "ruby main.rb". `starts` finds the line that says which one. */
export function startsOneFile(language: string, name: string, args: string[] = [], starts?: RegExp): Toolchain['run'] {
  return (job) => {
    const start = startFile(filesIn(job, language), job.last, starts);
    return start ? [{ program: job.program, args: [...args, start.path], show: `${name} ${start.path}` }] : [];
  };
}
