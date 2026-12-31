// Checks generated code: JS and JSON parse, HTML tags and CSS brackets balance, local links resolve,
// and replaying the steps rebuilds the final project exactly. Code in other languages is only listed as unchecked.
import path from 'node:path';
import * as acorn from 'acorn';
import type { Language, Step } from '../shared/lesson';
import { replay } from '../shared/replay';
import { lessonPath } from './pipeline/languages';

export type FileLint = { problems: string[]; notes: string[]; unchecked: Language[] };
export type LintResult = FileLint & { passed: boolean };

const DATA = new Set(['xml', 'yaml', 'toml', 'markdown', 'text']); // not code, so there's nothing to say about it
const VOID = new Set('area base basefont bgsound br col embed frame hr img input keygen link meta param source track wbr'.split(' '));
const OPTIONAL_END = new Set('html head body p li dt dd option optgroup tr td th thead tbody tfoot caption colgroup rb rt rtc rp'.split(' '));
// What a page is made of, read from left to right: comments, elements whose contents aren't tags (with those contents), and other tags.
const INSIDE_TAG = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const HTML_PART = new RegExp(String.raw`<!--[\s\S]*?(?<commentEnd>-->|$)|(?<start><(?<raw>script|style|textarea|title)\b(?<rawAttrs>${INSIDE_TAG})>)(?<body>[\s\S]*?)</\k<raw>\s*>|<(?<closing>/?)(?<tag>[a-z][a-z0-9-]*)\b(?<attrs>${INSIDE_TAG})>`, 'gi');
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
// The same for CSS: comments, strings, escaped characters, addresses without quotes, and the brackets that have to match.
const CSS_PART = /\/\*[\s\S]*?(\*\/|$)|(["'])(?:(?!\2)[^\\\n]|\\[\s\S])*(\2|)|\\[\s\S]|\burl\(\s*[^"'\s)](?:[^)\\]|\\[\s\S])*\)|[{}()[\]]/gi;
const CLASSIC = /^$|^(text|application)\/javascript$/i; // the type of a script that isn't a module
const OPENING: Record<string, string> = { '}': '{', ')': '(', ']': '[' };

/** Lints every file and checks the steps rebuild them; `problems` fail the lint, `notes` are only shown to the learner. */
export function lintLesson(steps: Step[], files: { path: string; language: Language }[], finalProject: Record<string, string>): LintResult {
  const { problems, notes, unchecked } = lintFiles(files, finalProject);
  try {
    const rebuilt = replay(steps);
    for (const [file, content] of Object.entries(finalProject)) {
      if (`${(rebuilt.get(file) ?? []).join('\n')}\n` !== content) problems.push(`The steps don’t rebuild ${file} exactly.`);
    }
  } catch (e) {
    problems.push(`The steps don’t fit together: ${(e as Error).message}`);
  }
  return { passed: problems.length === 0, problems, notes, unchecked };
}

/** Lints a project's web files and data; code in any other language is only listed as unchecked. `contents` has each file's text by its path. */
export function lintFiles(files: { path: string; language: Language }[], contents: Record<string, string>): FileLint {
  const problems: string[] = [];
  const notes: string[] = [];
  const unchecked = new Set<Language>();
  for (const { path: file, language } of files) {
    const code = contents[file] ?? '';
    if (language === 'javascript') problems.push(...lintJs(code, file));
    else if (language === 'css') problems.push(...lintCss(code, file));
    else if (language === 'html') {
      problems.push(...lintHtml(code, file));
      checkLinks(code, file, contents, problems, notes);
    } else if (language === 'json') {
      if (!/(?:^|\/)[jt]sconfig[\w.-]*\.json$/i.test(file)) problems.push(...lintJson(code, file)); // these can have comments
    } else if (!DATA.has(language)) unchecked.add(language);
  }
  return { problems, notes, unchecked: [...unchecked] };
}

/** Returns a problem if the JavaScript doesn't parse as a classic script or as a module. */
export function lintJs(code: string, file: string, lineOffset = 0): string[] {
  const err = parseError(code, 'script');
  if (!err || !parseError(code, 'module')) return [];
  return [`${file} line ${(err.loc?.line ?? 1) + lineOffset}: ${err.message.replace(/\s*\(\d+:\d+\)$/, '')}`];
}

/** Returns what's wrong with JavaScript as a classic script or as a module, or undefined if it parses. */
function parseError(code: string, sourceType: 'script' | 'module'): (SyntaxError & { loc?: { line: number } }) | undefined {
  try {
    acorn.parse(code, { ecmaVersion: 'latest', sourceType });
    return undefined;
  } catch (e) {
    return e as SyntaxError;
  }
}

/** Returns a problem if JSON doesn't parse. */
function lintJson(code: string, file: string): string[] {
  try {
    JSON.parse(code);
    return [];
  } catch (e) {
    return [`${file}: ${(e as Error).message}`];
  }
}

/** Returns a problem if CSS brackets don't match, or a string or comment never ends. */
export function lintCss(css: string, file: string, lineOffset = 0): string[] {
  const line = (index: number) => `${file} line ${css.slice(0, index).split('\n').length + lineOffset}`;
  const open: { bracket: string; index: number }[] = [];
  const unclosed = (b: { bracket: string; index: number }) => `${line(b.index)}: ${b.bracket} is never closed`;
  for (const m of css.matchAll(CSS_PART)) {
    const [part, commentEnd, quote, stringEnd] = m;
    if (commentEnd === '') return [`${line(m.index)}: a /* comment is never closed`];
    if (quote && !stringEnd) return [`${line(m.index)}: a string is never closed`];
    if (Object.values(OPENING).includes(part)) open.push({ bracket: part, index: m.index });
    if (!OPENING[part]) continue;
    const match = open.map((b) => b.bracket).lastIndexOf(OPENING[part]);
    if (match < 0) return [`${line(m.index)}: there’s a ${part} without a matching ${OPENING[part]}`];
    if (match < open.length - 1) return [unclosed(open[match + 1])];
    open.pop();
  }
  return open.map(unclosed);
}

/** Reads a tag's attributes: their values, by their names in small letters. */
function attributesOf(tag: string): Map<string, string> {
  return new Map([...tag.matchAll(ATTRIBUTE)].map(([, name, a, b, c]) => [name.toLowerCase(), (a ?? b ?? c ?? '').trim()]));
}

/** Returns problems for unbalanced HTML tags, plus syntax errors in inline <script> and <style> blocks. */
export function lintHtml(html: string, file: string): string[] {
  const problems: string[] = [];
  const lineAt = (index: number) => html.slice(0, index).split('\n').length;
  const stack: { name: string; line: number }[] = [];
  const unclosed = (open: { name: string; line: number }) => {
    if (!OPTIONAL_END.has(open.name)) problems.push(`${file} line ${open.line}: <${open.name}> is never closed`);
  };
  for (const m of html.matchAll(HTML_PART)) {
    const { commentEnd, start, raw, rawAttrs, body, closing, tag, attrs } = m.groups!;
    if (commentEnd === '') problems.push(`${file} line ${lineAt(m.index)}: a <!-- comment is never closed`);
    const name = (raw ?? tag)?.toLowerCase();
    if (!name || VOID.has(name)) continue;
    const inTag = rawAttrs ?? attrs;
    const selfClosing = /\/$/.test(inTag) && !/=[^\s"']*$/.test(inTag); // in <a href=x/>, the / belongs to the address
    if (raw) {
      const offset = lineAt(m.index + start.length) - 1;
      const has = attributesOf(rawAttrs);
      const type = has.get('type') ?? '';
      if (selfClosing) unclosed({ name, line: lineAt(m.index) }); // only a real </script> ends it, so it swallowed what comes next
      else if (name === 'style') problems.push(...lintCss(body, file, offset));
      else if (name === 'script' && !has.has('src') && (CLASSIC.test(type) || /^module$/i.test(type))) {
        const mistakes = lintJs(body, file, offset);
        problems.push(...(mistakes.length ? mistakes : needsModule(has, body, `${file} line ${offset + 1}: the script`)));
      }
    } else if (!closing) {
      // Only a drawing's own tags can end like <path/>: a <div/> stays open.
      const drawing = [name, ...stack.map((s) => s.name)].some((n) => n === 'svg' || n === 'math');
      if (!selfClosing || !drawing) stack.push({ name, line: lineAt(m.index) });
    } else {
      const open = stack.map((s) => s.name).lastIndexOf(name);
      if (open < 0) {
        problems.push(`${file} line ${lineAt(m.index)}: </${name}> has no matching <${name}>`);
        continue;
      }
      stack.splice(open + 1).forEach(unclosed);
      stack.pop();
    }
  }
  stack.forEach(unclosed);
  return problems;
}

/** Returns a problem if a script's tag makes it a classic script, but its code only works in a module. `what` names the script. */
function needsModule(tag: Map<string, string>, code: string, what: string): string[] {
  if (!CLASSIC.test(tag.get('type') ?? '') || !parseError(code, 'script') || parseError(code, 'module')) return [];
  return [`${what} uses import, export or a top-level await, which only work with type="module" in its <script> tag.`];
}

/** Flags local href/src links to files that aren't in the project: missing CSS/JS is a problem, other assets a note. */
function checkLinks(html: string, file: string, project: Record<string, string>, problems: string[], notes: string[]): void {
  const paths = new Map(Object.keys(project).map((p) => [p.toLowerCase(), p])); // Windows and the preview find Style.css as style.css
  for (const m of html.matchAll(HTML_PART)) {
    const { raw, rawAttrs, attrs } = m.groups!;
    const has = attributesOf(rawAttrs ?? attrs ?? '');
    const ref = has.get('href') || has.get('src');
    if (!ref || /^([a-z][a-z0-9+.-]*:|\/\/|#|\{)/i.test(ref)) continue; // URL, protocol-relative, anchor or template
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), ref.split(/[?#]/)[0])).replace(/^\/+/, '');
    const found = paths.get(target.toLowerCase());
    if (found && /^script$/i.test(raw ?? '')) problems.push(...needsModule(has, project[found], `${file} loads ${ref}, which`));
    if (found || !path.posix.extname(target)) continue; // "/" and "/about" aren't files
    const renamed = paths.get((lessonPath(target.replace(/%20/g, ' '), '') ?? '').toLowerCase());
    if (renamed && path.posix.extname(renamed) === path.posix.extname(target)) {
      problems.push(`${file} links to ${ref}, but that file is called ${renamed}.`); // a lesson has no spaces in its files' names
      continue;
    }
    const typed = paths.get(target.toLowerCase().replace(/\.js$/, '.ts'));
    if (typed) {
      notes.push(`The page uses ${ref}, which TypeScript makes from ${typed}. The preview can’t do that yet, so it shows the page without its code.`);
      continue;
    }
    if (/\.(css|m?js)$/i.test(target)) problems.push(`${file} links to ${ref}, which isn’t in the project.`);
    else {
      const note = `The video uses ${ref}, which isn’t included. Add your own file there if you want it.`;
      if (!notes.includes(note)) notes.push(note);
    }
  }
}
