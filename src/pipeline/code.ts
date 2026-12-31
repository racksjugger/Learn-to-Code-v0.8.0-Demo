// The lesson's code, checked while the lesson is built: web files with src/lint.ts, other
// languages with their own programs. When something's wrong, Claude gets one chance to fix it, before the code is split
// into steps. Also the question about a language that the video needs and this PC doesn't have.
import { languageName } from '../../shared/languages';
import { askClaude, type ClaudeOptions } from '../claude/client';
import * as prompts from '../claude/prompts';
import { checkCode, findToolchain, type CodeCheck } from '../code/check';
import type { Toolchain } from '../code/common';
import { toolchainOf } from '../code/toolchains';
import { lintFiles } from '../lint';
import { CancelledError } from '../proc';
import { normalizeFiles } from './assemble';
import type { Tools } from './evidence';
import type { Tracker } from './status';
import type { ProjectFile } from './steps';

export type FixJob = {
  tools: Tools;
  model: string; // the lesson model
  details: prompts.VideoDetails;
  claude: ClaudeOptions; // its signal and log are used for the checks too
  /** Says what's happening on the Building screen. */
  say: (message: string) => void;
  /** Runs the call to Claude with its usual time under `key`. */
  timed: <T>(key: string, fallbackSec: number, work: Promise<T>) => Promise<T>;
  ask?: typeof askClaude; // tests pass recorded answers instead
};

type Checked = { files: ProjectFile[]; check: CodeCheck; mistakes: string[] };

/** Checks a project's code. If something's wrong, has Claude fix it once, and returns the version with fewer mistakes. */
export async function checkAndFix(files: ProjectFile[], job: FixJob): Promise<{ files: ProjectFile[]; check: CodeCheck }> {
  const { signal, log } = job.claude;
  const look = async (version: ProjectFile[]): Promise<Checked> => {
    const check = await checkCode(version, { ...job.tools, signal, log });
    return { files: version, check, mistakes: [...lintFiles(version, contentsOf(version)).problems, ...check.problems] };
  };
  job.say('Checking the code for mistakes…');
  const first = await look(files);
  const found = [...first.mistakes, ...first.check.doubts];
  if (!found.length) return first;
  found.forEach((p) => log?.(`Mistake in the code: ${p}`));
  job.say('Fixing mistakes in the code…');
  try {
    const request = { label: 'code fix', model: job.model, effort: 'high' as const, system: prompts.CODE_FIX_SYSTEM, prompt: prompts.codeFixPrompt(job.details, files, found), schema: prompts.RepairResult };
    const reply = await job.timed(`code-fix@${job.model}`, 40, (job.ask ?? askClaude)(request, job.claude));
    reply.data.changes.slice(0, 10).forEach((c) => log?.(`  fix: ${c}`));
    const second = await look(normalizeFiles(reply.data.files));
    if (isBetter(second, first)) return second;
    log?.('The fix didn’t help, so the code stays as it was.');
  } catch (e) {
    if (e instanceof CancelledError || signal?.aborted) throw e;
    log?.(`Couldn’t fix the mistakes in the code: ${(e as Error).message}`); // a usage limit also stops the next call, which says so
  }
  return first;
}

/** True if a fix left fewer mistakes, by changing a few lines rather than leaving code out or stopping the check. */
function isBetter(fixed: Checked, before: Checked): boolean {
  const lines = before.files.flatMap((f) => f.lines.filter((l) => l.trim()));
  const now = new Set(fixed.files.flatMap((f) => f.lines));
  const whole = before.files.every((f) => fixed.files.some((g) => g.path === f.path)) && lines.filter((l) => now.has(l)).length >= lines.length * 0.7;
  const stillChecked = before.check.checked.every((l) => fixed.check.checked.includes(l));
  const fewer = before.mistakes.length - fixed.mistakes.length || before.check.doubts.length - fixed.check.doubts.length;
  return whole && stillChecked && fewer > 0;
}

/** Joins each file's lines, by its path. */
function contentsOf(files: ProjectFile[]): Record<string, string> {
  return Object.fromEntries(files.map((f) => [f.path, `${f.lines.join('\n')}\n`]));
}

/**
 * Asks about each language of the video that Learn to Code can check and run, but that isn't on this PC, the main one first
 *. `getLanguage` returns false to build without it, and throws CancelledError when the learner cancels.
 */
export async function getLanguages(
  languages: string[],
  o: { tools: Tools; signal: AbortSignal; log: (line: string) => void; getLanguage: GetLanguage },
  t: Tracker,
): Promise<void> {
  const missing: { chain: Toolchain; name: string }[] = [];
  for (const language of languages) {
    const chain = toolchainOf(language);
    if (!chain?.languages.includes(language) || missing.some((m) => m.chain === chain)) continue; // JavaScript is checked without one
    if (!(await findToolchain(chain, { ...o.tools, signal: o.signal, log: o.log }))) missing.push({ chain, name: languageName(language) });
  }
  if (!missing.length) return;
  t.addStage('language', `Get ${missing.map((m) => m.name).join(' and ')}`);
  const ready: string[] = [];
  for (const { chain, name } of missing) {
    t.stage('language', `This video needs ${name}, which isn’t on this PC.`);
    const got = await o.getLanguage(chain, name, (message) => t.progress(0.2, message));
    if (o.signal.aborted) throw new CancelledError();
    if (got) ready.push(name);
    o.log(got ? `${name} is ready.` : `Building without ${name}, so nothing checks its code.`);
  }
  if (ready.length === missing.length) return;
  t.removeStage('language'); // the list of what's done doesn't name a language that the learner left out
  if (ready.length) t.addStage('language', `Get ${ready.join(' and ')}`);
}

/** Gets a language, or returns false to build without it. `say` puts a line on the Building screen. */
export type GetLanguage = (chain: Toolchain, name: string, say: (message: string) => void) => Promise<boolean>;
