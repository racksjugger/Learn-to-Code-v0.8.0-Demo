// Checks generated code: JS parses, HTML tags and CSS braces balance, local links resolve,
// and replaying the steps rebuilds the final project exactly.
import path from 'node:path';
import * as acorn from 'acorn';
import type { Language, Step } from '../shared/lesson';
import { replay } from '../shared/replay';

export type LintResult = { passed: boolean; problems: string[]; notes: string[] };

const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const OPTIONAL_END = new Set('html head body p li dt dd option optgroup tr td th thead tbody tfoot colgroup rb rt rtc rp'.split(' '));

/** Lints every file and checks the steps rebuild them; `problems` fail the lint, `notes` are only shown to the learner. */
export function lintLesson(steps: Step[], files: { path: string; language: Language }[], finalProject: Record<string, string>): LintResult {
  const problems: string[] = [];
  const notes: string[] = [];
  try {
    const rebuilt = replay(steps);
    for (const [file, content] of Object.entries(finalProject)) {
      if (`${(rebuilt.get(file) ?? []).join('\n')}\n` !== content) problems.push(`The steps don’t rebuild ${file} exactly.`);
    }
  } catch (e) {
    problems.push(`The steps don’t fit together: ${(e as Error).message}`);
  }
  for (const { path: file, language } of files) {
    const code = finalProject[file] ?? '';
    if (language === 'javascript') problems.push(...lintJs(code, file));
    else if (language === 'css') problems.push(...lintCss(code, file));
    else {
      problems.push(...lintHtml(code, file));
      checkLinks(code, file, finalProject, problems, notes);
    }
  }
  return { passed: problems.length === 0, problems, notes };
}

/** Returns a problem if the JavaScript doesn't parse as a classic script or as a module. */
export function lintJs(code: string, file: string, lineOffset = 0): string[] {
  try {
    acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    return [];
  } catch (scriptError) {
    try {
      acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
      return [];
    } catch {
      const err = scriptError as SyntaxError & { loc?: { line: number } };
      return [`${file} line ${(err.loc?.line ?? 1) + lineOffset}: ${err.message.replace(/\s*\(\d+:\d+\)$/, '')}`];
    }
  }
}

/** Returns a problem if CSS braces don't balance or a comment never ends (strings and comments are skipped). */
export function lintCss(css: string, file: string, lineOffset = 0): string[] {
  let depth = 0;
  let line = 1 + lineOffset;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '\n') line++;
    else if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end < 0) return [`${file} line ${line}: a /* comment is never closed`];
      line += css.slice(i, end).split('\n').length - 1;
      i = end + 1;
    } else if (c === '"' || c === "'") {
      const end = css.indexOf(c, i + 1);
      if (end < 0 || css.slice(i, end).includes('\n')) return [`${file} line ${line}: a string is never closed`];
      i = end;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return [`${file} line ${line}: there’s a } without a matching {`];
  }
  return depth > 0 ? [`${file}: ${depth} { never closed`] : [];
}

/** Returns problems for unbalanced HTML tags, plus syntax errors in inline <script> and <style> blocks. */
export function lintHtml(html: string, file: string): string[] {
  const problems: string[] = [];
  const lineAt = (index: number) => html.slice(0, index).split('\n').length;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1];
    const isJs = !/\btype\s*=/i.test(attrs) || /\btype\s*=\s*["']?(module|text\/javascript)\b/i.test(attrs);
    if (isJs && !/\bsrc\s*=/i.test(attrs)) problems.push(...lintJs(m[2], file, lineAt(m.index!) - 1));
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) problems.push(...lintCss(m[1], file, lineAt(m.index!) - 1));

  // Blank out comments and script/style bodies (keeping newlines) so only real tags are matched.
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  const text = html
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(<(script|style)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi, (_, open: string, _tag, body: string, close: string) => open + blank(body) + close);
  const stack: { name: string; line: number }[] = [];
  const unclosed = (open: { name: string; line: number }) => {
    if (!OPTIONAL_END.has(open.name)) problems.push(`${file} line ${open.line}: <${open.name}> is never closed`);
  };
  for (const m of text.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g)) {
    const [, closing, rawName, selfClosing] = m;
    const name = rawName.toLowerCase();
    if (VOID.has(name)) continue;
    if (!closing) {
      if (!selfClosing) stack.push({ name, line: lineAt(m.index!) });
      continue;
    }
    const open = stack.map((s) => s.name).lastIndexOf(name);
    if (open < 0) {
      problems.push(`${file} line ${lineAt(m.index!)}: </${name}> has no matching <${name}>`);
      continue;
    }
    stack.splice(open + 1).forEach(unclosed);
    stack.pop();
  }
  stack.forEach(unclosed);
  return problems;
}

/** Flags local href/src links to files that aren't in the project: missing CSS/JS is a problem, other assets a note. */
function checkLinks(html: string, file: string, project: Record<string, string>, problems: string[], notes: string[]): void {
  for (const m of html.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) {
    const ref = m[1].trim();
    if (/^([a-z][a-z0-9+.-]*:|\/\/|#|\{)/i.test(ref)) continue; // URL, protocol-relative, anchor or template
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), ref.split(/[?#]/)[0])).replace(/^\/+/, '');
    if (target in project || !path.posix.extname(target)) continue; // "/" and "/about" aren't files
    if (/\.(css|js)$/i.test(target)) problems.push(`${file} links to ${ref}, which isn’t in the project.`);
    else {
      const note = `The video uses ${ref}, which isn’t included. Add your own file there if you want it.`;
      if (!notes.includes(note)) notes.push(note);
    }
  }
}
