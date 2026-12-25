// The preview page itself, kept free of VS Code imports so it can be unit-tested. A lesson may come from a stranger, so
// its page runs in a frame of its own, cut off from VS Code, the clipboard and the computer's files.
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import * as acorn from 'acorn';
import { consoleStrip, formatConsole } from './previewConsole';
import { blockPaste, openPage, pageStorage, type Page } from './previewPage';

type Options = Page & {
  folder: string; // the project's, under which the page's storage is kept
  unfinished: boolean; // some JavaScript doesn't parse yet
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

/**
 * Prepares the preview: a sandboxed frame without an origin, in which previewPage.ts opens the learner's page, with the
 * Console strip (and the "script isn't finished" banner) and a way to stop loops that never end.
 */
export function previewHtml({ folder, unfinished, version, ...page }: Options): string {
  const code = Object.fromEntries(Object.entries(page.code).map(([file, text]) => [file, guardFile(file, text)]));
  const setup = `(${consoleStrip})(${formatConsole}, ${unfinished});(${blockPaste})();(${openPage})(${pageStorage}, ${inScript({ ...page, code })});`;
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
    addEventListener('message', ({ source, data }) => {
      if (source === frame.contentWindow && typeof data === 'string') localStorage.setItem(folder, data);
    });
  `;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${policy([outer, setup])}">
  <title>Preview</title>
  <style>
    body { margin: 0; padding: 0; }
    iframe { position: fixed; width: 100%; height: 100%; border: 0; background: white; color-scheme: light; }
  </style>
</head>
<body data-version="${version}">
  <script>${outer}</script>
</body>
</html>`;
}

/** Writes a value as JavaScript that's safe inside a <script>, which the text "</script>" would end. */
function inScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** Guards the loops in a JavaScript file, or in an HTML file's own scripts. */
function guardFile(file: string, text: string): string {
  if (/\.m?js$/i.test(file)) return guardLoops(text);
  return /\.html?$/i.test(file) ? text.replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/gi, (_, open: string, js: string, close: string) => open + guardLoops(js) + close) : text;
}

/**
 * Makes a script's loops call learnToCodeTurn() (in previewConsole.ts) on every turn, so that one that never ends can be
 * stopped: a loop that's still being typed often doesn't. A script without loops, or that doesn't parse, stays as it is.
 */
export function guardLoops(code: string): string {
  const added: { at: number; text: string }[] = [];
  /** Finds the loops in a part of the parsed script. */
  const find = (part: unknown): void => {
    if (!part || typeof part !== 'object') return;
    const { type, body } = part as { type?: string; body?: acorn.Node };
    if (type && body && /^(While|DoWhile|For|ForIn|ForOf)Statement$/.test(type)) added.push({ at: body.start, text: '{learnToCodeTurn();' }, { at: body.end, text: '}' });
    Object.values(part).forEach(find);
  };
  try {
    find(acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' }));
  } catch {
    return code;
  }
  return added.sort((a, b) => b.at - a.at).reduce((js, { at, text }) => js.slice(0, at) + text + js.slice(at), code);
}

const MEDIA: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
};

/** Reads the pictures, sounds and fonts that the learner put in a project's folder, up to 10 MB of them; links to other places are left out. */
export async function readMedia(folder: string): Promise<Page['media']> {
  const media: Page['media'] = {};
  let room = 10_000_000;
  /** Reads a folder, and the folders in it up to `depth` deep. */
  const read = async (dir: string, depth: number): Promise<void> => {
    for (const entry of await readdir(path.join(folder, dir), { withFileTypes: true }).catch(() => [])) {
      const file = path.posix.join(dir, entry.name);
      const type = MEDIA[path.extname(entry.name).toLowerCase()];
      if (entry.isDirectory() && depth && !/^\.|^node_modules$/.test(entry.name)) await read(file, depth - 1);
      if (!entry.isFile() || !type) continue;
      const { size } = await stat(path.join(folder, file));
      if (size > room) continue;
      room -= size;
      media[file] = { type, base64: (await readFile(path.join(folder, file))).toString('base64') };
    }
  };
  await read('', 3);
  return media;
}
