// What a video's languages mean for building its lesson: which videos can't become one, how
// Claude's files are named, and the hint for Whisper. No Claude calls and no network.
import { FILE_ENDINGS, joined, LANGUAGE_TABLE, languageId, languageInfo, languageName, type LanguageInfo } from '../../shared/languages';
import type { VerifyResult } from '../claude/prompts';
import { UserError } from '../proc';

const WEB = new Set(['html', 'css', 'javascript']);
// A video is only about one of these when it has no other language.
const DATA = new Set(['json', 'xml', 'svg', 'yaml', 'toml', 'markdown', 'text']);
// Windows runs these files when someone double-clicks them, so a lesson never has them.
const WINDOWS_SCRIPT = /^((windows|ms-?dos|dos) )?(batch|bat|cmd|vbscript|vbs)\b/i;

/** Returns the languages of a video's lesson, the main one first, or throws a friendly error if the video can't become a lesson. */
export function videoLanguages(v: VerifyResult): string[] {
  if (v.kind === 'neither') throw new UserError(`This doesn’t look like a coding tutorial. ${v.reason}`);
  const what = v.kind === 'concepts' ? 'video' : 'tutorial';
  if (v.needsBuildTools) throw new UserError(`This ${what} needs ${joined(v.frameworks) || 'more than a programming language'}. Lessons can’t use frameworks, game engines or build tools yet.`);
  const named = v.languages.filter((l) => l.trim());
  const all = [...new Set(named.filter((l) => !WINDOWS_SCRIPT.test(l.trim())).map(languageId))];
  if (!all.length && named.length) throw new UserError(`This ${what} is about ${named[0].trim()}. Windows runs such files when you double-click them, so lessons can’t have them.`);
  if (!all.length) throw new UserError(`I couldn’t find a programming language in this ${what}. ${v.reason}`);
  const code = all.filter((l) => !DATA.has(l));
  return code.length ? code : all;
}

/** Says which packages a program needs, for the lesson's notes. A web page loads its own, so it needs none. */
export function packagesNote(packages: string[], language: string): string[] {
  const names = [...new Set(packages.map((p) => p.trim().slice(0, 40)).filter(Boolean))].slice(0, 6);
  if (!names.length || WEB.has(language)) return [];
  const [verb, them] = names.length === 1 ? ['doesn’t', 'it'] : ['don’t', 'them'];
  return [`The program uses ${joined(names)}, which ${verb} come with ${languageName(language)}. Install ${them} before you run the finished program.`];
}

/**
 * Returns the path that one of Claude's files gets in the lesson: with an ending that lessons can have (.txt for a
 * language that isn't in the table), only plain letters, no spaces, and no - in front, which programs would take for an
 * option. Undefined for a hidden file, or one that a lesson can't have.
 */
export function lessonPath(path: string, language: string): string | undefined {
  if (/(^|\/)\.(?!\.(\/|$))/.test(path)) return undefined;
  const tidy = plainLetters(path).replace(/[^\w./-]+/g, '_').replace(/(^|\/)-+/g, '$1');
  const ending = /[^./]\.(\w+)$/.exec(tidy)?.[1].toLowerCase();
  if (ending && FILE_ENDINGS.includes(ending)) return tidy;
  const known = languageInfo(language);
  if (!known) return `${tidy}.txt`;
  return ending ? undefined : `${tidy}.${known.files[0]}`;
}

/** Turns "é" into "e", and words in other alphabets into a short code, so that files with different names stay apart. */
function plainLetters(name: string): string {
  const code = (word: string) => [...word].reduce((n, c) => (n * 31 + c.codePointAt(0)!) % 36 ** 3, 0).toString(36);
  return name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\x00-\x7F]+/g, (word) => (/\p{L}/u.test(word) ? `_${code(word)}` : '_'));
}

/** Returns the language of a lesson's file: what Claude called it, unless its ending belongs to other languages. */
export function fileLanguage(path: string, named: string): string {
  const ending = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  const users = LANGUAGE_TABLE.filter((l) => l.files.includes(ending));
  const known = languageInfo(named);
  if (known && !users.includes(known)) return users[0].id;
  return languageId(named) || users[0].id;
}

const WEB_WORDS = 'HTML, CSS and JavaScript. const, let, function, document.getElementById, querySelector, addEventListener, innerHTML, textContent, console.log';
// Names that are everyday words too: only with a capital letter, and not in a description ("Go to my website").
const EVERYDAY = new Set('go swift rust ruby scheme crystal processing assembly assembler dart groovy elixir julia shell less'.split(' '));

/** Returns what Whisper is told to expect, so that it spells code words right: the language that the title, or else the description, names. */
export function speechHint(title: string, description: string): string {
  const language = namedLanguage(title, true) ?? namedLanguage(description, false);
  return `A coding tutorial${language ? `: ${WEB.has(language.id) ? WEB_WORDS : language.name}` : ''}.`;
}

/** Finds the language that a text names first. */
function namedLanguage(text: string, everyday: boolean): LanguageInfo | undefined {
  let first: { at: number; length: number; language: LanguageInfo } | undefined;
  for (const language of LANGUAGE_TABLE) {
    if (DATA.has(language.id)) continue;
    for (const name of [language.name, ...(language.aliases ?? []).filter((a) => a.length > 2)]) {
      const common = EVERYDAY.has(name.toLowerCase());
      if (common && !everyday) continue;
      const at = text.search(new RegExp(`(?<![\\w+#.-])${name.replace(/[.+/]/g, '\\$&')}(?![\\w+#-])`, common || name.length < 3 ? '' : 'i'));
      if (at >= 0 && (!first || at < first.at || (at === first.at && name.length > first.length))) first = { at, length: name.length, language };
    }
  }
  return first?.language;
}
