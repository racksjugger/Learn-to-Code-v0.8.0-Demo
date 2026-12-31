// Local checker: compares character by character and points at the first wrong one. What counts
// depends on the language and on the place: a space around + never matters, but one inside a text does.
// Also used for short code answers checked on this computer.
import { languageInfo } from './languages';
import type { Language } from './lesson';
import { plural } from './messages';
import { gapsThatCount, type Context } from './codeContext';

export type CheckResult =
  | { ok: true; lenient: boolean } // lenient: passed only thanks to style leniency (spacing, quotes, a missing ;, capitals)
  | { ok: false; offset: number; message: string }; // offset: index into the typed text

/** One visible character, or the end of a line (c is a line break) or of the code (c is empty). */
export type Unit = {
  c: string; // as it's compared
  raw: string; // as it was written
  at: number; // where it is in the code
  gap: boolean; // there's a space before it, on the same line
  semi?: number; // at the end of a line: where the ; is that could be left out
};
type Rules = { spacing: boolean; quotes: boolean; semicolons: boolean; capitals: boolean }; // true: it's forgiven
type Line = { indent: string; from: number };

// Typed with another keyboard, or changed by a word processor: they look like the plain character, but aren't.
const PLAIN: Record<string, string> = { '‘': "'", '’': "'", '‚': "'", '′': "'", '“': '"', '”': '"', '„': '"', '″': '"', '–': '-', '—': '-', '−': '-' };
const LONG = '=== !== ||= &&= ??= **= //= <<= >>= <=> >>> ... ..= <!--'.split(' '); // operators of more than two characters
const NEEDS_SEMICOLON = /^[([`]$/; // JavaScript takes a line that starts with one of these as more of the line before it
const INVISIBLE = /^[\u00ad\u200b-\u200f\u2060\ufeff]+$/;
const graphemes = new Intl.Segmenter();

/** Returns what a language forgives in typed code. For one that isn't in the table, that's everything but names. */
function forgiven(language: Language): Rules {
  const l = languageInfo(language);
  if (!l) return { spacing: true, quotes: true, semicolons: true, capitals: false };
  return { spacing: !l.spacesCount, quotes: !!l.sameQuotes, semicolons: !!l.optionalSemicolon, capitals: !!l.anyCase };
}

/** Splits code into its visible characters. Blank lines, indentation and spaces at the ends of lines are left out; `lines` has the indentation. */
function split(code: string, semicolons: boolean): { units: Unit[]; lines: Line[] } {
  const units: Unit[] = [];
  const lines: Line[] = [];
  let from = 0;
  let end = 0; // of the last line that isn't blank
  let semi: number | undefined; // on that line
  for (const text of code.split('\n')) {
    const line: Unit[] = [];
    let gap = false;
    for (const { segment, index } of graphemes.segment(text)) {
      if (!segment.trim()) gap = line.length > 0;
      else if (!INVISIBLE.test(segment)) {
        line.push({ c: segment.normalize('NFC').replace(/\ufe0f/g, ''), raw: segment, at: from + index, gap });
        gap = false;
      }
    }
    const own = semicolons && line[line.length - 1]?.c === ';' && line[line.length - 2]?.c !== ';' ? line.pop()!.at : undefined; // Bash's ;; stays
    if (line.length) {
      if (lines.length) units.push({ c: '\n', raw: '\n', at: end, gap: false, semi });
      units.push(...line);
      lines.push({ indent: /^\s*/.exec(text)![0], from });
      semi = own;
      end = from + text.length;
    }
    from += text.length + 1;
  }
  units.push({ c: '', raw: '', at: end, gap: false, semi });
  return { units, lines };
}

/** Compares the learner's code with the expected code: passes, or returns the first wrong character with a hint. */
export function checkTyped(typed: string, expected: string, language: Language): CheckResult {
  const rules = forgiven(language);
  const { units: got, lines: gotLines } = split(typed, rules.semicolons);
  const { units: want, lines: wantLines } = split(expected, rules.semicolons);
  if (got.length === 1 && want.length > 1) return { ok: false, offset: 0, message: 'Type the code shown above, then press Check.' };
  const context = gapsThatCount(want, language, !rules.spacing);
  const indentCounts = languageInfo(language)?.indentCounts;
  let lenient = false;
  let line = 0;
  for (let i = 0; ; i++) {
    const w = want[i];
    // JavaScript in a web page: a ; at the end of a line is evened out here, because its other lines need theirs.
    if (context.script[i] && !context.inText[i] && (w.c === ';' ? !want[i + 1].c.trim() && !got[i].c.trim() && !NEEDS_SEMICOLON.test(want[i + 2]?.c ?? '') : !w.c.trim() && got[i].c === ';' && !got[i + 1].c.trim() && !goesOn(want, i))) {
      if (w.c === ';') got.splice(i, 0, { ...w, at: got[i].at });
      else got.splice(i, 1);
      lenient = true;
    }
    const g = got[i];
    if (context.counts[i] && w.gap && !g.gap && g.c.trim()) return wrong(g.at, `expected a space but found ${quote(g.raw)}.`);
    if (!sameCharacter(want, got, i, context, rules)) return mistake(expected, want, typed, got, i);
    if (context.counts[i] && g.gap && !w.gap) {
      const pair = got[i - 1].raw + g.raw;
      const whole = LONG.find((op) => [0, 1, 2].some((k) => [...op].every((x, n) => want[i - 1 - k + n]?.c === x && (!n || !want[i - 1 - k + n].gap)) && op.length > k + 1));
      if (context.pairs.has(pair)) return { ok: false, offset: g.at, message: `Check here: ${quote(whole ?? pair)} is written without a space in it.` };
      return wrong(got[i - 1].at + got[i - 1].raw.length, `expected ${quote(w.raw)} but found a space.`);
    }
    if (w.c.trim()) {
      lenient ||= w.gap !== g.gap || w.raw.normalize('NFC') !== g.raw.normalize('NFC');
      continue;
    }
    // The end of a line, or of the code.
    if (indentCounts && wantLines[line] && wantLines[line].indent !== gotLines[line].indent) {
      const [needs, has] = [wantLines[line].indent, gotLines[line].indent];
      const hasText = /\t/.test(needs + has) ? spaces(has) : String(has.length || 'none');
      return { ok: false, offset: gotLines[line].from + has.length, message: `This line needs ${spaces(needs)} in front, and has ${hasText}.` };
    }
    if (g.semi !== undefined && w.semi === undefined && (context.inText[i] || goesOn(want, i, language))) return { ok: false, offset: g.semi, message: 'Check here: there’s no “;” at the end of this line.' };
    if (w.semi !== undefined && g.semi === undefined && context.inText[i]) return wrong(g.at, 'expected “;” but found a new line.');
    if (w.semi !== undefined && g.semi === undefined && /^(javascript|typescript)$/.test(language) && NEEDS_SEMICOLON.test(want[i + 1]?.c ?? '')) {
      return { ok: false, offset: g.at, message: 'Something is missing here. Next, type “;”. It’s needed here, because of how the next line starts.' };
    }
    lenient ||= (w.semi === undefined) !== (g.semi === undefined);
    if (!w.c) return { ok: true, lenient };
    line++;
  }
}

/** Says whether a typed character is the expected one, or as good. */
function sameCharacter(want: Unit[], got: Unit[], i: number, { opening, closing, within, nested, inText }: Context, rules: Rules): boolean {
  const [w, g] = [want[i], got[i]];
  const open = opening[i]; // for a quote around a text: where the text starts
  if (open !== undefined && rules.quotes && /["']/.test(w.c)) {
    if (!/^["']$/.test(g.c) || g.c !== got[open].c) return false;
    if (within.has(open) && g.c === got[within.get(open)!].c) return false; // onclick="say("hi")" would end after the (
    // 'It's' would end after the t.
    if (i === open && g.c !== w.c) for (let k = i + 1; k < closing.get(i)!; k++) if (opening[k] !== i && (inText[k] || !nested) && want[k].c === g.c && got[k]?.c === g.c) return false;
    return true;
  }
  if (w.c === g.c) return true;
  if (PLAIN[w.c] === g.c) return true; // a lesson's text can have a ’ or a –, which keyboards don't
  return (rules.capitals || inDoctype(want, i)) && !inText[i] && w.c.toLowerCase() === g.c.toLowerCase();
}

/** Says whether a character belongs to a page's <!DOCTYPE html>, which HTML takes in any capitals. */
function inDoctype(want: Unit[], i: number): boolean {
  let start = i;
  while (start > 0 && i - start < 12 && want[start].c !== '<') start--;
  return /^<!doctypehtml/i.test(want.slice(start, start + 13).map((u) => u.c).join(''));
}

/** Describes the first difference between the typed and the expected code, at character `i`. */
function mistake(expected: string, want: Unit[], typed: string, got: Unit[], i: number): CheckResult {
  const w = want[i];
  let g = got[i];
  // The ; at the end of this line is right, but there's more after it.
  if (!w.c.trim() && w.semi !== undefined && g.c === ';') g = got[i + 1];
  if (!w.c) {
    if (g.c === '\n') g = got[i + 1];
    return { ok: false, offset: g.at, message: `There’s extra code here: ${quote(restOfLine(typed, g.at))}` };
  }
  const next = restOfLine(expected, w.c === '\n' ? want[i + 1].at : w.at);
  if (w.c !== '\n' && w.c !== ';' && g.semi !== undefined) return wrong(g.semi, `expected ${quote(w.raw)} but found “;”.`);
  const half = w.c === ';' && g.semi !== undefined; // of Bash's ;;
  if (!g.c && !half) {
    const what = w.c === '\n' ? `Something is missing. Next comes a new line: ${quote(next)}` : `Something is missing here. Next, type ${quote(next)}`;
    return { ok: false, offset: g.at, message: what + howToType(w.raw) };
  }
  const found = half ? 'only one' : g.c === '\n' ? 'a new line' : quote(g.raw);
  const needs = w.c === '\n' ? `a new line (${quote(next)})` : quote(w.raw);
  let hint = howToType(w.raw);
  if ((PLAIN[g.c] ?? g.c.normalize('NFKC')) === w.c) hint = ' They look alike, but they’re different characters.';
  else if (w.c.toLowerCase() === g.c.toLowerCase()) hint = ' Capital letters matter.';
  return wrong(g.at, `expected ${needs} but found ${found}.${hint}`);
}

/** Makes a “Check here” result. */
function wrong(offset: number, text: string): CheckResult {
  return { ok: false, offset, message: `Check here: ${text}` };
}

/** Says how to type a character that isn't on any keyboard, such as an emoji. */
function howToType(c: string): string {
  return /^[\x20-\x7e\n]*$/.test(c) || (/^\p{L}/u.test(c) && c !== 'π') ? '' : ` To type ${quote(c)}, press the Windows key and the period key together, and pick it there.`;
}

/** Says whether the line that ends at `end` goes on after it, so that a ; there would cut it off: "if (x)", "const a = {", or a line before ".then(…)". */
function goesOn(want: Unit[], end: number, language: Language = 'javascript'): boolean {
  if (/^(javascript|typescript|python|kotlin|swift|scala)$/.test(language) && /^[.?:,)\]&|]$/.test(want[end + 1]?.c ?? '')) return true;
  let start = end;
  while (start > 0 && want[start - 1].c !== '\n') start--;
  const text = want.slice(start, end).map((u) => (u.gap ? ' ' : '') + u.c).join('');
  if (/(\+\+|--)$/.test(text)) return false;
  if (/([{([,:=&|\\+-]|=>|(^|[\s}])(then|do|else))$/.test(text)) return true;
  const header = /^(\} ?)?else (?=if\b)|^/.exec(text)![0].length;
  if (!/^(if|for|while|switch) ?\(.*\)$/.test(text.slice(header))) return false;
  let depth = 0; // the ( after the word has to be closed by the last ), or the line has the whole statement
  for (let i = text.indexOf('(', header); i < text.length - 1; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return false;
  }
  return true;
}

/** Describes indentation: "8 spaces", "1 tab", "no spaces". */
function spaces(indent: string): string {
  const tabs = indent.split('\t').length - 1;
  const rest = indent.length - tabs;
  return [tabs && plural(tabs, 'tab'), rest && plural(rest, 'space')].filter(Boolean).join(' and ') || 'no spaces';
}

/** Returns the code from an index to the end of its line, shortened for display. */
function restOfLine(code: string, index: number): string {
  const end = code.indexOf('\n', index);
  const text = [...code.slice(index, end < 0 ? undefined : end).trim()];
  return text.length > 40 ? `${text.slice(0, 40).join('')}…` : text.join('');
}

/** Wraps text in curly quotes for display. */
function quote(text: string): string {
  return `“${text}”`;
}
