// Local checker: normalize, compare, point at the first wrong character. Also used for short code
// answers checked on this computer.
import type { Language } from './lesson';

export type CheckResult =
  | { ok: true; lenient: boolean } // lenient: passed only thanks to style leniency (spacing, quotes, a missing ;)
  | { ok: false; offset: number; message: string }; // offset: index into the typed text

type Rules = { spacing: boolean; quotes: boolean; semicolons: boolean };
type Normalized = { text: string; map: number[] }; // map[i] = index in the original of text[i]; map[text.length] = end

const STRICT: Rules = { spacing: false, quotes: false, semicolons: false };
const isWord = (c: string | undefined) => !!c && /[A-Za-z0-9_$]/.test(c);

/**
 * Normalizes code for comparison and records where each kept character came from. Always: trim lines, collapse
 * runs of spaces, drop blank lines. Optionally: drop spaces that don't sit between two word characters, treat ' as ",
 * and ignore trailing semicolons.
 */
export function normalize(code: string, rules: Rules): Normalized {
  const chars: string[] = [];
  const map: number[] = [];
  let lineStart = 0;
  let lastEnd = 0; // original index just after the previous kept line
  for (const line of code.split('\n')) {
    let start = 0;
    let end = line.length;
    while (start < end && /\s/.test(line[start])) start++;
    while (end > start && /\s/.test(line[end - 1])) end--;
    while (rules.semicolons && end > start && line[end - 1] === ';') {
      end--;
      while (end > start && /\s/.test(line[end - 1])) end--;
    }
    if (end > start) {
      if (chars.length) {
        chars.push('\n');
        map.push(lastEnd);
      }
      for (let i = start; i < end; i++) {
        let c = line[i];
        if (/\s/.test(c)) {
          let j = i;
          while (j < end && /\s/.test(line[j])) j++;
          const keep = !rules.spacing || (isWord(line[i - 1]) && isWord(line[j]));
          if (keep) {
            chars.push(' ');
            map.push(lineStart + i);
          }
          i = j - 1;
          continue;
        }
        if (rules.quotes && c === "'") c = '"';
        chars.push(c);
        map.push(lineStart + i);
      }
      lastEnd = lineStart + end;
    }
    lineStart += line.length + 1;
  }
  map.push(lastEnd);
  return { text: chars.join(''), map };
}

/** Compares the learner's code with the expected code: passes, or returns the first wrong character with a hint. */
export function checkTyped(typed: string, expected: string, language: Language): CheckResult {
  if (normalize(typed, STRICT).text === normalize(expected, STRICT).text) return { ok: true, lenient: false };
  const rules: Rules = { spacing: true, quotes: true, semicolons: language === 'javascript' };
  const got = normalize(typed, rules);
  const want = normalize(expected, rules);
  if (got.text === want.text) return { ok: true, lenient: true };
  if (!got.text) return { ok: false, offset: 0, message: 'Type the code shown above, then press Check.' };

  let i = 0;
  while (i < got.text.length && i < want.text.length && got.text[i] === want.text[i]) i++;
  const offset = got.map[i];
  if (i >= want.text.length) return { ok: false, offset, message: `There’s extra code here: ${quote(got.text.slice(i, i + 24).trim())}` };
  const next = restOfLine(expected, want.text[i] === '\n' ? want.map[i + 1] : want.map[i]);
  if (i >= got.text.length) {
    return { ok: false, offset, message: want.text[i] === '\n' ? `Something is missing. Next comes a new line: ${quote(next)}` : `Something is missing here. Next, type ${quote(next)}` };
  }
  const [w, g] = [want.text[i], got.text[i]];
  const caseHint = w.toLowerCase() === g.toLowerCase() ? ' Capital letters matter.' : '';
  return { ok: false, offset, message: `Check here: expected ${describe(w, next)} but found ${describe(g)}.${caseHint}` };
}

/** Returns the expected code from an index to the end of its line, shortened for display. */
function restOfLine(code: string, index: number): string {
  const end = code.indexOf('\n', index);
  const text = code.slice(index, end < 0 ? undefined : end).trim();
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

/** Names a character for a beginner: “a space”, “a new line”, or the character in quotes. */
function describe(c: string, nextLine?: string): string {
  if (c === ' ') return 'a space';
  if (c === '\n') return nextLine ? `a new line (${quote(nextLine)})` : 'a new line';
  return quote(c);
}

/** Wraps text in curly quotes for display. */
function quote(text: string): string {
  return `“${text}”`;
}
