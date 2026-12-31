// Confidence v2: how well the lesson matches the code shown in the video. Measured line by line
// against the code read off the screen; lines never shown get an estimate (the share of code names said aloud, over the
// whole project). Claude's self-rating isn't used.
import type { Confidence, Language, Step } from '../shared/lesson';
import { lineOwners } from '../shared/replay';
import type { ProjectFile } from './pipeline/steps';

// Names that rarely get said aloud even when the code is right: keywords, HTML boilerplate, units.
const UNSPOKEN = new Set(
  `const let var function return else for while switch case break continue new this class extends super import export
  default from async await try catch finally throw typeof instanceof delete void yield true false null undefined
  doctype html head body meta charset utf viewport content width device initial scale lang link rel stylesheet href
  src script type text px rem vh vw deg`.split(/\s+/),
);

// The same for the other languages: their keywords, and names that are said in other words ("print line", "see out").
const KEYWORDS = new Set(
  `abstract and args argc argv as assert auto begin bool boolean break byte case catch char chr cin class cmath const constexpr continue cout
  cstdio cstdlib cstring data def default defer del deriving do done double elif else elseif elsif end endif endl enum esac except extends extern
  false final finally float fmt fn for foreach from fun func function global goto guard header if ifdef ifndef impl implements import in include
  init inline instance int integer interface internal iostream is java javax lambda lang let local long loop main match maybe mod module mut
  namespace new nil none not null nullptr nullable object of operator or override package param params pass printf println private proc program
  protected pub public putstrln raise readonly rec ref repeat require rescue return scanf sealed self short signed sizeof sprintf static std
  stdin stdio stdlib stdout str string struct sub super switch template then this throw throws trait true try type typedef typename union unless
  unsafe unsigned until use using util val var varchar vec virtual void when where while with writeln xor yield`.split(/\s+/),
);
const WEB = new Set<Language>(['html', 'css', 'javascript']);

/** Splits a code name like getElementById, innerHTML or background-color into lowercase words. */
export function identifierWords(name: string): string[] {
  return name
    .split(/[-_$]+/)
    .flatMap((part) => part.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? [])
    .map((w) => w.toLowerCase());
}

/** Lists the distinct names in a snippet (identifiers, tags, attributes, CSS properties) worth looking for in speech. */
export function codeNames(code: string, language: Language = 'javascript'): string[] {
  const names = new Set<string>();
  const unspoken = WEB.has(language) ? UNSPOKEN : KEYWORDS;
  for (const m of code.matchAll(/[A-Za-z_$][\w$-]*/g)) {
    const name = m[0].replace(/-+$/, '');
    if (name.length < 3 || (/\d/.test(name) && /^[0-9a-f]+$/i.test(name))) continue; // too short, or a hex color
    const words = identifierWords(name).filter((w) => !/^\d+$/.test(w));
    if (words.length && !words.every((w) => unspoken.has(w))) names.add(name); // skips device-width, UTF-8…
  }
  return [...names];
}

/** Lowercases spoken text to space-separated words, padded so phrases can be matched as whole words. */
export function spokenText(transcript: string): string {
  return ` ${transcript.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

/** Returns true if a code name is said in the spoken text, as separate words or run together. */
export function isSaid(name: string, spoken: string): boolean {
  const words = identifierWords(name);
  return spoken.includes(` ${words.join(' ')} `) || spoken.includes(` ${words.join('')} `);
}

/** Normalizes a line for comparison: trims, drops spaces next to punctuation, treats ' and " alike, drops trailing ;. */
export function normLine(line: string): string {
  return line
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/ (?=[^\w$])|(?<=[^\w$]) /g, '')
    .replace(/'/g, '"')
    .replace(/;+$/, '');
}

/** True for lines that can't tell versions apart: only punctuation (`});`) or a lone closing tag (`</div>`). */
export function isTrivialLine(norm: string): boolean {
  return !/[A-Za-z0-9]/.test(norm) || /^<\/[\w-]+>$/.test(norm);
}

type Bigrams = Map<string, number>;
type ScreenLine = { raw: string; norm: string; bigrams: Bigrams };
export type ScreenIndex = { files: Map<string, ScreenLine[]>; all: Map<string, string> };

/** Counts the character pairs of a string, for similarity. */
function bigrams(s: string): Bigrams {
  const out: Bigrams = new Map();
  for (let i = 0; i < s.length - 1; i++) out.set(s.slice(i, i + 2), (out.get(s.slice(i, i + 2)) ?? 0) + 1);
  return out;
}

/** Dice similarity (0–1) of two strings' character pairs. */
function dice(a: Bigrams, b: Bigrams, sizeA: number, sizeB: number): number {
  if (sizeA + sizeB === 0) return 0;
  let shared = 0;
  for (const [pair, n] of a) shared += Math.min(n, b.get(pair) ?? 0);
  return (2 * shared) / (sizeA + sizeB);
}

/** Returns the key used to match a file name read off the screen with a lesson file: its lowercase base name. */
export function fileKey(file: string): string {
  return file.trim().split(/[\\/]/).pop()!.toLowerCase();
}

/** Indexes code read off the screen by file, keeping each distinct normalized line once. */
export function buildScreenIndex(frames: { file: string; code: string }[]): ScreenIndex {
  const files = new Map<string, ScreenLine[]>();
  const all = new Map<string, string>();
  for (const frame of frames) {
    const key = fileKey(frame.file);
    const list = files.get(key) ?? [];
    files.set(key, list);
    for (const raw of frame.code.split('\n')) {
      const norm = normLine(raw);
      if (!norm || isTrivialLine(norm) || all.has(norm)) continue;
      all.set(norm, raw.trim());
      list.push({ raw: raw.trim(), norm, bigrams: bigrams(norm) });
    }
  }
  return { files, all };
}

export type LineCheck = { status: 'matched' | 'differs' | 'unseen' | 'skip'; screen?: string };

const NAME = /[A-Za-z_$][\w$]*/g;

/**
 * Maps names that the lesson made longer (helloArrow, hello2) to the video's own (hello). A video can rewrite a function
 * under the same name, but a program that keeps both versions can't. Only names that aren't on the screen count, and
 * only when the lesson uses the video's name too.
 */
export function videoNames(files: ProjectFile[], index: ScreenIndex): Map<string, string> {
  const onScreen = new Set([...index.all.values()].join('\n').match(NAME));
  const own = [...new Set(files.flatMap((f) => f.lines).join('\n').match(NAME))];
  const shared = own.filter((n) => onScreen.has(n)).sort((a, b) => b.length - a.length);
  const out = new Map<string, string>();
  for (const name of own) {
    const base = onScreen.has(name) ? undefined : shared.find((n) => name.startsWith(n) && /^[A-Z_\d]/.test(name.slice(n.length)));
    if (base) out.set(name, base);
  }
  return out;
}

/**
 * Classifies each line of a lesson file against the screen: matched (seen as-is, or as the visible start of a line
 * cut off at the edge), differs (a very similar line was seen, so this one is probably wrong), unseen, or skip (trivial).
 * `renamed` has the names that count as the video's own (videoNames).
 */
export function matchLines(file: ProjectFile, index: ScreenIndex, renamed = new Map<string, string>()): LineCheck[] {
  const own = index.files.get(fileKey(file.path)) ?? [];
  const pool = own.length ? [...own, ...(index.files.get('') ?? [])] : [...index.files.values()].flat();
  return file.lines.map((line) => {
    const norm = normLine(line);
    if (!norm || isTrivialLine(norm)) return { status: 'skip' };
    if (index.all.has(norm) || index.all.has(norm.replace(NAME, (n) => renamed.get(n) ?? n))) return { status: 'matched' };
    const mine = bigrams(norm);
    const size = Math.max(0, norm.length - 1);
    let best = 0;
    let bestLine: ScreenLine | undefined;
    for (const cand of pool) {
      if (cand.norm.length >= 12 && norm.startsWith(cand.norm)) return { status: 'matched' }; // cut off at the edge
      const ratio = cand.norm.length / norm.length;
      if (ratio < 0.6 || ratio > 1.67) continue;
      const score = dice(mine, cand.bigrams, size, Math.max(0, cand.norm.length - 1));
      if (score > best) {
        best = score;
        bestLine = cand;
      }
    }
    if (bestLine && best >= 0.8 && norm.length >= 6) return { status: 'differs', screen: bestLine.raw };
    return { status: 'unseen' };
  });
}

export type Difference = { file: string; line: number; lesson: string; screen: string };
export type Scored = { confidence: Confidence; steps: Step[]; differences: Difference[]; unsaid: string[] };

/**
 * Scores a project. With screen code: (matched + estimate × unseen) ÷ all lines, where lines that
 * differ count as wrong. Without: the estimate alone. Either way capped at 50 if the code checks fail. Steps with
 * lines that differ get `differs` notes for the ⚠ marker. `unchecked` lists the languages whose code wasn't checked.
 */
export function scoreProject(input: { files: ProjectFile[]; steps: Step[]; screen?: ScreenIndex; spoken: string; checksPassed: boolean; unchecked?: Language[] }): Scored {
  const { files, steps, screen, spoken, checksPassed, unchecked } = input;
  const renamed = screen ? videoNames(files, screen) : new Map<string, string>();
  const names = [...new Set(files.flatMap((f) => codeNames(f.lines.join('\n'), f.language)))].filter((n) => !renamed.has(n));
  const said = names.filter((n) => isSaid(n, spoken));
  const captionNames = names.length ? (said.length / names.length) * 100 : 50;
  const estimate = checksPassed ? captionNames : Math.min(captionNames, 50);
  const screenText = screen ? [...screen.all.values()].join('\n') : '';
  const unsaid = names.filter((n) => !isSaid(n, spoken) && !screenText.includes(n));
  const lines = { matched: 0, differs: 0, unseen: 0 };
  const differences: Difference[] = [];
  const notes = new Map<number, { lesson: string; screen: string }[]>();

  if (screen?.all.size) {
    const owners = lineOwners(steps);
    for (const file of files) {
      matchLines(file, screen, renamed).forEach((check, i) => {
        if (check.status === 'skip') return;
        lines[check.status]++;
        if (check.status !== 'differs') return;
        const lesson = file.lines[i].trim();
        differences.push({ file: file.path, line: i + 1, lesson, screen: check.screen! });
        const stepId = owners.get(file.path)?.[i];
        if (stepId !== undefined) notes.set(stepId, [...(notes.get(stepId) ?? []), { lesson, screen: check.screen! }]);
      });
    }
  } else {
    lines.unseen = files.reduce((n, f) => n + f.lines.filter((l) => normLine(l) && !isTrivialLine(normLine(l))).length, 0);
  }

  const total = lines.matched + lines.differs + lines.unseen;
  const measured = !!screen?.all.size && total > 0;
  let overall = measured ? ((lines.matched + (estimate / 100) * lines.unseen) / total) * 100 : estimate;
  if (!checksPassed) overall = Math.min(overall, 50);
  return {
    confidence: { overall: clamp(overall), method: measured ? 'screen' : 'estimate', lines, captionNames: Math.round(captionNames), checksPassed, ...(unchecked?.length ? { unchecked } : {}) },
    steps: steps.map((s) => (notes.has(s.id) ? { ...s, differs: notes.get(s.id)!.slice(0, 3) } : s)),
    differences,
    unsaid,
  };
}

/** Rounds to a whole percent between 1 and 100. */
function clamp(n: number): number {
  return Math.min(100, Math.max(1, Math.round(n)));
}
