// The preview page itself, kept free of VS Code imports so it can be unit-tested. A lesson may come from a stranger, so
// its page runs in a frame of its own, cut off from VS Code, the clipboard and the computer's files.
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import * as acorn from 'acorn';
import { consoleStrip, formatConsole, type Look } from './previewConsole';
import { blockPaste, openPage, pageStorage, type Page } from './previewPage';

type Options = Page & {
  folder: string; // the project's, under which the page's storage is kept
  look: Look; // the Console strip's colors
  version: number; // a new one reloads the page
};

/**
 * Writes the rules for what the preview may load and run. They also hold in the lesson's frame, and in any frame that the
 * lesson's page makes. Pasting isn't blocked in those, so no script may run there: only the given ones may be inline.
 */
function policy(scripts: string[]): string {
  const hashes = scripts.map((script) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`);
  return [
    "default-src 'none'",
    'img-src https: data: blob:',
    'media-src https: data: blob:',
    'font-src https: data: blob:',
    "style-src https: 'unsafe-inline' blob:",
    `script-src ${hashes.join(' ')} blob: 'unsafe-eval'`,
    'connect-src https:',
    "form-action 'none'",
  ].join('; ');
}

/** What the preview's scripts use from the browser. They take it before the page's code runs, which may have a variable called URL or a class called Map. */
export const TAKEN = [
  ...['Array', 'ArrayBuffer', 'Blob', 'Date', 'DOMException', 'Error', 'Function', 'JSON', 'Map', 'Math', 'Number', 'Object', 'Proxy', 'Reflect', 'RegExp', 'Set', 'String', 'URL', 'Uint8Array', 'WeakSet'],
  ...['Audio', 'Document', 'Element', 'HTMLDialogElement', 'HTMLElement', 'HTMLImageElement', 'HTMLInputElement', 'HTMLMediaElement', 'HTMLSourceElement', 'HTMLTextAreaElement', 'MutationObserver', 'ResizeObserver', 'SVGElement'],
  ...['addEventListener', 'atob', 'console', 'decodeURIComponent', 'navigator', 'parent', 'parseFloat', 'parseInt', 'performance', 'removeEventListener', 'requestAnimationFrame', 'setTimeout'],
];

/**
 * Prepares the preview: a sandboxed frame without an origin, in which previewPage.ts opens the learner's page, with the
 * Console strip (and the "script isn't finished" banner) and a way to stop loops that never end.
 */
export function previewHtml({ folder, look, version, ...page }: Options): string {
  let unfinished = false; // some JavaScript doesn't parse yet
  const code = Object.fromEntries(Object.entries(page.code).map(([file, text]) => [file, guardFile(file, text, () => (unfinished = true))]));
  const setup = `(({ ${TAKEN.join(', ')} }) => {(${consoleStrip})(${formatConsole}, ${unfinished}, ${inScript(look)});(${blockPaste})();(${openPage})(${pageStorage}, ${inScript({ ...page, code })});})(window);`;
  const doctype = /<!doctype html/i.test(code[page.file] ?? '') ? '<!DOCTYPE html>' : '';
  // With this base, links like #top stay on the page.
  const inner = `${doctype}<base href="about:srcdoc"><script>${setup}</script>`;
  const outer = `
    const folder = ${inScript(folder)};
    const frame = document.createElement('iframe');
    frame.title = 'Your page';
    frame.sandbox = 'allow-scripts allow-forms';
    frame.allow = 'autoplay';
    frame.name = localStorage.getItem(folder) ?? ''; // what the page saved before
    frame.srcdoc = ${inScript(inner)};
    document.body.append(frame);
    let look; // sent by the extension when the theme changes
    const tell = () => look && frame.contentWindow.postMessage({ look }, '*');
    frame.onload = tell;
    addEventListener('message', ({ source, data }) => {
      if (source !== frame.contentWindow) {
        look = data?.look;
        tell();
      } else if (typeof data === 'string') localStorage.setItem(folder, data);
    });
    // The page's code went to another page, for example with location.href.
    const away = document.querySelector('div');
    addEventListener('securitypolicyviolation', ({ effectiveDirective }) => {
      if (effectiveDirective === 'frame-src') away.hidden = !(frame.hidden = true);
    });
    away.querySelector('button').onclick = () => {
      away.hidden = !(frame.hidden = false);
      frame.srcdoc = frame.srcdoc;
    };
  `;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${policy([outer, setup])}">
  <title>Preview</title>
  <style>
    body { margin: 0; padding: 0; background: white; color: black; color-scheme: light; }
    div { padding: 24px; font: 14px/1.5 "Segoe UI", system-ui, sans-serif; }
    iframe[hidden] { display: none; }
    iframe { position: fixed; width: 100%; height: 100%; border: 0; background: white; color-scheme: light; }
  </style>
</head>
<body data-version="${version}">
  <div hidden><p>Your page opened another page, which the preview can’t show. Open your page in your browser to try that.</p><button>Back to your page</button></div>
  <script>${outer}</script>
</body>
</html>`;
}

/** Writes a value as JavaScript that's safe inside a <script>, which the text "</script>" would end. */
function inScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** Guards the loops in a JavaScript file, or in an HTML file's own scripts; calls `broken` if one isn't finished. */
function guardFile(file: string, text: string, broken: () => void): string {
  if (/\.m?js$/i.test(file)) return guardLoops(text, broken);
  if (!/\.html?$/i.test(file)) return text;
  return text.replace(/<!--[\s\S]*?(?:-->|$)|(<script\b[^<>]*>)([\s\S]*?)(<\/script\s*>|$)/gi, (all, open?: string, js?: string, close?: string) => {
    if (!open || (/\btype\s*=/i.test(open) && !/\btype\s*=\s*["']?(module|(text|application)\/javascript)\b/i.test(open))) return all;
    if (!close) broken();
    return open + guardLoops(js!, broken) + close;
  });
}

/**
 * Makes a script's loops call learnToCodeTurn() (in previewConsole.ts) on every turn, so that one that never ends can be
 * stopped: a loop that's still being typed often doesn't. A script without loops, or that doesn't parse, stays as it is;
 * then `broken` is called.
 */
export function guardLoops(code: string, broken?: () => void): string {
  const added: { at: number; text: string }[] = [];
  /** Finds the loops in a part of the parsed script. */
  const find = (part: unknown): void => {
    if (!part || typeof part !== 'object') return;
    const { type, body } = part as { type?: string; body?: acorn.Node };
    if (type && body && /^(While|DoWhile|For|ForIn|ForOf)Statement$/.test(type)) added.push({ at: body.start, text: '{learnToCodeTurn();' }, { at: body.end, text: '}' });
    Object.values(part).forEach(find);
  };
  try {
    find(parse(code));
  } catch {
    broken?.();
    return code;
  }
  let from = 0;
  const parts = added.sort((a, b) => a.at - b.at).map(({ at, text }) => code.slice(from, (from = at)) + text);
  return parts.join('') + code.slice(from);
}

/** Parses JavaScript: as a script, or else as a module, which can have import, export and await. */
function parse(code: string): acorn.Program {
  try {
    return acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
  } catch {
    return acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' });
  }
}

const MEDIA: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

/**
 * Reads the pictures, sounds and fonts that the learner put in a project's folder, up to 10 MB of them: first those that
 * the code names, small ones before big ones. The others get no content. Links to other places are left out.
 */
export async function readMedia(folder: string, code: Record<string, string> = {}): Promise<Page['media']> {
  const text = Object.values(code).join('\n').toLowerCase();
  const found: { file: string; size: number; named: boolean }[] = [];
  /** Finds the files in a folder, and in the folders in it up to `depth` deep. */
  const look = async (dir: string, depth: number): Promise<void> => {
    for (const entry of await readdir(path.join(folder, dir), { withFileTypes: true }).catch(() => [])) {
      const file = path.posix.join(dir, entry.name);
      if (entry.isDirectory() && depth && !/^\.|^node_modules$/.test(entry.name)) await look(file, depth - 1);
      if (!entry.isFile() || !MEDIA[path.extname(entry.name).toLowerCase()]) continue;
      const info = await stat(path.join(folder, file)).catch(() => undefined); // it may be gone by now
      const name = entry.name.toLowerCase();
      if (info) found.push({ file, size: info.size, named: text.includes(name) || text.includes(encodeURI(name)) });
    }
  };
  await look('', 3);
  const media: Page['media'] = {};
  let room = 10_000_000;
  for (const { file, size } of found.sort((a, b) => Number(b.named) - Number(a.named) || a.size - b.size)) {
    const data = size <= room ? await readFile(path.join(folder, file)).catch(() => undefined) : undefined;
    if (size <= room && !data) continue; // it can't be read, so it isn't there
    if (data) room -= size;
    media[file] = { type: MEDIA[path.extname(file).toLowerCase()], base64: data?.toString('base64') };
  }
  return media;
}
