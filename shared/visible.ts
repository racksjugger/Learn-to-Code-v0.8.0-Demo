// When does the page first show something? Decides when the live preview opens by itself.
import type { Language, Step } from './lesson';
import { isCodeStep, replay } from './replay';

// Elements that show up on the page even without text inside them.
const VISIBLE_TAGS = /<(img|button|canvas|svg|video|iframe|textarea|select|hr|progress|meter|audio(?=[^<>]*\bcontrols\b)|input(?![^<>]*\btype\s*=\s*["']?hidden))\b/i;
// A line of JavaScript that prints to the console or the page, or puts something on the page, and isn't commented out.
const PRINTS = /^(?![^\S\n]*\/\/).*(\bconsole\s*\.\s*(log|info|debug|warn|error|table|dir|dirxml|count|group|groupCollapsed|timeLog|timeEnd|trace)\s*\(|\balert\s*\(|\bdocument\s*\.\s*write(ln)?\s*\(|\bdocument\s*\.\s*body\s*\.\s*(append|appendChild|prepend)\s*\(|\.\s*(innerHTML|innerText|textContent)\s*\+?=(?![=>]))/m;

/** Returns the main HTML file of a project: index.html if there is one, else the first HTML file. */
export function mainHtmlFile(files: { path: string }[]): string | undefined {
  const html = files.filter((f) => /\.html?$/i.test(f.path)); // going by the name, because Windows does when it opens the file
  return (html.find((f) => /(^|\/)index\.html?$/i.test(f.path)) ?? html[0])?.path;
}

/** Returns true if an HTML page's body has text or an element that shows up on screen. */
export function pageShowsSomething(html: string): boolean {
  const body = html
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/<head\b[\s\S]*?(<\/head\s*>|$)/gi, '')
    .replace(/<(script|style|template|noscript|title)\b[\s\S]*?(<\/\1\s*>|$)/gi, '');
  if (VISIBLE_TAGS.test(body)) return true;
  const text = body
    .replace(/<[^>]*(>|$)/g, ' ') // also a tag that's still being typed
    .replace(/&nbsp;|&#160;/gi, ' ');
  return /\S/.test(text);
}

/** Returns true if a page has a script, its own or a file it loads, that prints something (the preview shows the console too) or fills the page. */
export function pagePrints(page: string, files: Map<string, string[]>): boolean {
  const html = (files.get(page) ?? []).join('\n').replace(/<!--[\s\S]*?(-->|$)/g, '');
  return [...html.matchAll(/<script\b([^<>]*)>([\s\S]*?)(<\/script\s*>|$)/gi)].some(([, attributes, inline, end]) => {
    if (!end) return false; // still being typed
    const src = /\bsrc\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1];
    return PRINTS.test(src === undefined ? inline : (files.get(localPath(page, src)) ?? []).join('\n'));
  });
}

/** Works out which project file a page's link points to: "js/app.js" for "./app.js?v=2" in "js/index.html". */
export function localPath(page: string, link: string): string {
  const parts = page.split('/').slice(0, -1);
  for (const part of link.split(/[?#]/)[0].split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

/** Returns the id of the first step after which the project's main HTML page shows or prints something, or undefined. */
export function firstVisibleStep(files: { path: string; language: Language }[], steps: Step[]): number | undefined {
  const page = mainHtmlFile(files);
  if (!page) return undefined;
  for (let i = 0; i < steps.length; i++) {
    if (!isCodeStep(steps[i]) && !steps[i].given && !steps[i + 1]?.given) continue;
    const after = replay(steps, i + 1);
    const html = after.get(page);
    if (html && (pageShowsSomething(html.join('\n')) || pagePrints(page, after))) return steps[i].id;
  }
  return undefined;
}
