// Finding the programs that check a lesson's code, and checking it: each language's own
// compiler or parser reads the code in a new folder with only the lesson's files, and never runs it.
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { languageName, languageNames } from '../../shared/languages';
import type { Language } from '../../shared/lesson';
import type { ProjectFile } from '../pipeline/steps';
import { CancelledError, run } from '../proc';
import { CannotCheck, withOwnFolder, type Download, type Found, type Places, type Problem, type Toolchain } from './common';
import { TOOLCHAINS, toolchainOf } from './toolchains';

export type FindOptions = Places & {
  languagePaths: () => Record<string, string>; // the learnToCode.languagePaths setting: programs the learner chose, by toolchain
  resources: string; // the extension's own scripts
  signal?: AbortSignal;
  log?: (line: string) => void;
};

const working = new Map<string, Found>(); // programs that passed their test since VS Code started

/**
 * Finds a language's program on this PC: the one the learner chose, else the first that works. A file with the right name
 * isn't enough: Windows has a python.exe that only opens its Store.
 */
export async function findToolchain(chain: Toolchain, o: FindOptions): Promise<Found | undefined> {
  const chosen = String(o.languagePaths()[chain.id] ?? '').trim();
  for (const program of new Set([chosen, ...chain.look(o)])) {
    if (!program || !existsSync(program)) continue;
    const known = working.get(`${chain.id}|${program}`);
    const result = known ?? (await tryProgram(chain, program, o));
    if (typeof result !== 'string') return result;
    o.log?.(`Not used for ${languageNames(chain.languages)}: ${program}. ${result}`);
  }
  return undefined;
}

/** Finds the program of the toolchain that a language needs, or returns undefined if it needs none or it isn't there. */
async function findHelper(chain: Toolchain, o: FindOptions): Promise<Found | undefined> {
  return chain.needs ? findToolchain(toolchainOf(chain.needs)!, o) : undefined;
}

/** Lists what has to be downloaded for a language that isn't on this PC: for Kotlin, also Java when that isn't there. */
export async function downloadsFor(chain: Toolchain, o: FindOptions): Promise<Download[]> {
  const helper = chain.needs && !(await findHelper(chain, o)) ? toolchainOf(chain.needs) : undefined;
  return [helper, chain].flatMap((c) => c?.download ?? []);
}

/** Starts a program to see whether it can check a language's code. Returns it with its version, or says why it can't. */
export async function tryProgram(chain: Toolchain, program: string, o: FindOptions): Promise<Found | string> {
  const file = path.basename(program);
  if (!chain.programs.some((p) => p.toLowerCase() === file.toLowerCase())) return `Choose ${chain.programs[0]}, not ${file}.`;
  const helper = await findHelper(chain, o);
  if (chain.needs && !helper) return `${languageNames(chain.languages)} needs ${languageName(chain.needs)} too, which isn’t on this PC.`;
  const { args, pattern, min, other } = chain.version;
  const [command, ...first] = chain.launch?.({ program, helper }) ?? [program];
  let answer;
  try {
    answer = await run(command, [...first, ...args], { env: { ...process.env, PATH: withOwnFolder(program), LC_ALL: 'C' }, notFound: `${file} is missing.`, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    return `${file} didn’t start${e instanceof CancelledError ? ' in time' : ` (${(e as Error).message})`}.`;
  }
  const said = pattern.exec(`${answer.stdout}\n${answer.stderr}`);
  if (!said) return other ?? `${file} started, but it isn’t the one for ${languageNames(chain.languages)}.`;
  const version: [number, number] = [Number(said[1]), Number(said[2])];
  if (version[0] < min[0] || (version[0] === min[0] && version[1] < min[1])) return `It’s version ${version.join('.')}, and Learn to Code needs ${min.join('.')} or newer.`;
  const found: Found = { program, version, helper };
  try {
    const { path: name, code } = chain.sample;
    const problems = await checkWith(chain, found, [{ path: name, language: chain.languages[0], lines: code.split('\n') }], o);
    if (problems.length) return `It can’t check a small, correct program: ${problems[0].message}`;
  } catch (e) {
    if (o.signal?.aborted) throw e;
    return 'It can’t check a small, correct program.';
  }
  working.set(`${chain.id}|${program}`, found);
  o.log?.(`${languageNames(chain.languages)}: using ${program} (${version.join('.')}).`);
  return found;
}

/**
 * Has a language's program check a project's files, in a new folder with only the ones in its language: some compilers
 * also follow settings files that they find there. Throws CannotCheck when it can't tell.
 */
export async function checkWith(chain: Toolchain, found: Found, files: ProjectFile[], o: FindOptions): Promise<Problem[]> {
  const folder = await mkdtemp(path.join(tmpdir(), 'learn-to-code-check-'));
  const temp = await mkdtemp(path.join(tmpdir(), 'learn-to-code-out-'));
  try {
    for (const file of files.filter((f) => [...chain.languages, ...(chain.reads ?? [])].includes(f.language))) {
      const target = path.join(folder, ...file.path.split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, `${file.lines.join('\n')}\n`);
    }
    const problems = await chain.check({ ...found, files, folder, temp, resources: o.resources, signal: o.signal });
    // A message can name the file with its whole folder, which has the Windows user's name in it.
    const here = [pathToFileURL(folder).href, `file:///${folder.replace(/\\/g, '/')}`, folder, folder.replace(/\\/g, '/')].flatMap((f) => [`${f}/`, `${f}\\`]);
    return problems.map((p) => ({ ...p, message: here.reduce((text, f) => text.split(f).join(''), p.message) }));
  } catch (e) {
    if (o.signal?.aborted) throw new CancelledError();
    throw e instanceof CancelledError ? new CannotCheck(`The check of the ${languageNames(chain.languages)} code took too long.`) : e;
  } finally {
    for (const dir of [folder, temp]) await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  }
}

/** What the checks said about a project's code. */
export type CodeCheck = {
  problems: string[]; // mistakes: "main.c line 5: expected ';' before 'return'"
  doubts: string[]; // the same, but they can also be a difference between databases
  notes: string[]; // for the lesson's notes, such as why something couldn't be checked
  checked: Language[];
  missing: Language[]; // languages that aren't on this PC
};

export const NOTHING_CHECKED: CodeCheck = { problems: [], doubts: [], notes: [], checked: [], missing: [] };

const MOST_PROBLEMS = 5; // a mistake at the top often causes the rest

/** Checks every file that a program on this PC can check. */
export async function checkCode(files: ProjectFile[], o: FindOptions): Promise<CodeCheck> {
  const result = structuredClone(NOTHING_CHECKED);
  for (const chain of TOOLCHAINS) {
    const languages = chain.languages.filter((l) => files.some((f) => f.language === l));
    if (!languages.length) continue;
    const found = await findToolchain(chain, o);
    if (!found) {
      result.missing.push(...languages);
      continue;
    }
    try {
      const said = (await checkWith(chain, found, files, o)).slice(0, MOST_PROBLEMS).map((p) => `${p.file}${p.line ? ` line ${p.line}` : ''}: ${p.message}`);
      (chain.dialects ? result.doubts : result.problems).push(...said);
      if (!chain.dialects || !said.length) result.checked.push(...languages);
    } catch (e) {
      if (o.signal?.aborted) throw e;
      o.log?.(`Couldn’t check the ${languageNames(chain.languages)} code: ${(e as Error).message}`);
      result.notes.push(e instanceof CannotCheck ? `${e.message} So nothing checked the ${languageNames(languages)} code for mistakes.` : `The check of the ${languageNames(languages)} code failed, so mistakes can still be in it.`);
    }
  }
  return result;
}
