// The preview's page in a real browser. Skipped on a computer without Chrome.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { previewHtml } from '../src/previewHtml';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// Pictures of 40 x 30 and 50 x 20.
const picture = (width: number, height: number) => ({ type: 'image/svg+xml', base64: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`).toString('base64') });
const media = { 'cat.svg': picture(40, 30), 'dog.svg': picture(50, 20), 'huge.png': { type: 'image/png' } };
// Prints what the Console strip shows, for the test to read, once everything is done.
const REPORT = `
  const report = console.debug;
  setTimeout(() => report('STRIP' + JSON.stringify([...document.querySelector('learn-to-code-console').shadowRoot.querySelectorAll('p:not([hidden])')].map((p) => p.className + ' ' + p.textContent))), 800);`;

/** Opens a page with a script in the preview, and returns the lines in its Console strip. */
async function strip(body: string, js = '', code: Record<string, string> = {}): Promise<string[]> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ltc-page-'));
  try {
    const page = `<!DOCTYPE html><body><script>{${REPORT}}</script>${body}<script src="app.js"></script></body>`;
    await writeFile(path.join(dir, 'page.html'), previewHtml({ folder: 'x', file: 'index.html', code: { 'index.html': page, 'app.js': js, ...code }, media, look: 'dark', version: 1 }));
    const chrome = spawn(CHROME, ['--headless=new', '--no-first-run', '--disable-gpu', '--enable-logging=stderr', '--remote-debugging-port=0', `--user-data-dir=${path.join(dir, 'profile')}`, pathToFileURL(path.join(dir, 'page.html')).href]);
    let said = '';
    const closed = new Promise((resolve) => chrome.on('close', resolve));
    const stop = setTimeout(() => chrome.kill(), 30_000);
    chrome.stderr.setEncoding('utf8').on('data', (text) => {
      said += text;
      if (/"STRIP.*", source:/.test(said)) chrome.kill();
    });
    await closed;
    clearTimeout(stop);
    const line = /"STRIP(\[.*\])", source:/.exec(said)?.[1];
    if (!line) throw new Error(`Nothing was printed:\n${said.slice(0, 2000)}`);
    return JSON.parse(line);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  }
}

describe.skipIf(!existsSync(CHROME))('the preview’s page in Chrome', { timeout: 60_000 }, () => {
  it('puts the lesson’s files in tags and styles, but not in texts or scripts', async () => {
    const body = `<pre>&lt;img src="cat.svg"&gt;</pre><!-- <img src="cat.svg"> --><div id="box"></div><picture><source srcset="dog.svg 1x"><img src="cat.svg"></picture>
      <script>box.innerHTML = "<img src='cat.svg'>"; console.log('<img src="cat.svg">', document.querySelector('pre').textContent);</script>`;
    const js = `const image = document.querySelector('picture img');
      onload = () => {
        console.log([...document.images].map((i) => i.naturalWidth).join(), image.getAttribute('src'), document.getElementById('box').innerHTML);
        const other = new Image();
        other.onload = () => console.log(other.width, other.getAttribute('src'), other);
        other.src = 'dog.svg';
      };`;
    expect(await strip(body, js)).toEqual(['log <img src="cat.svg"> <img src="cat.svg">', 'log 40,50 cat.svg <img src="cat.svg">', 'log 50 dog.svg <img src="dog.svg">']);
  });

  it('isn’t confused by the names that the page’s code uses', async () => {
    const js = `const parent = 1, URL = 'x', performance = 95; class Map {} class Set {} class Element {}
      localStorage.setItem('a', 'b');
      for (let i = 0; i < 3000; i++);
      console.log(new Map(), { a: 1 });
      const image = new Image();
      image.onload = () => console.log(image.width);
      image.src = 'cat.svg';`;
    expect(await strip('', js)).toEqual(['log Map {} {a: 1}', 'log 40']);
  });

  it('shows what all of the console’s methods print, and says when it leaves out lines', async () => {
    const js = `console.count(); console.count(); console.countReset(); console.count();
      console.group('Animals'); console.log('cat'); console.groupEnd(); console.log('cat');
      console.assert(true, 'no'); console.assert(false, '%s is wrong', 'x'); console.timeEnd('none'); console.trace('here');`;
    expect(await strip('', js)).toEqual(['log default: 1', 'log default: 2', 'log default: 1', 'log Animals', 'log cat', 'log cat', 'error Assertion failed: x is wrong', 'warn Timer “none” doesn’t exist', 'log here']);
    const many = await strip('', 'for (let i = 1; i <= 1200; i++) console.log(i);');
    expect([many.length, many[0], many[1], many.at(-1)]).toEqual([1001, 'note Only the newest 1000 lines are shown.', 'log 201', 'log 1200']);
  });

  it('explains what doesn’t work in the preview', async () => {
    const js = `document.querySelector('a').click(); document.querySelector('input').focus();
      window.open('about.html');
      fetch('data.json').catch((e) => { throw e; });
      setTimeout(() => { location.href = 'about.html'; }, 50);
      const script = document.createElement('script'); script.src = 'https://example.com/x.js'; document.body.append(script);
      function go() { console.log('went'); }`;
    const lines = await strip('<a href="javascript:go()">x</a><input><img src="huge.png">', js);
    const stays = 'warn The preview doesn’t open other pages or send forms. Open the page in your browser to try that.';
    expect(lines.sort()).toEqual([
      'log went',
      'warn A page’s code can load other files only from a web server, so that doesn’t work in the preview.',
      'warn The preview can’t load “https://example.com/x.js”. Open the page in your browser to see all of it.',
      stays,
      stays,
      'warn “huge.png” is too big for the preview. Open the page in your browser to see it.',
    ]);
  });

  it('still prints, and hears clicks, after a late document.write()', async () => {
    const js = `setTimeout(() => {
      document.write('<button onclick="console.log(7)">b</button><a href="about.html">l</a>');
      setTimeout(() => { document.querySelector('button').click(); document.querySelector('a').click(); }, 100);
    }, 100);`;
    expect(await strip('', js)).toEqual(['log 7', 'warn The preview doesn’t open other pages or send forms. Open the page in your browser to try that.']);
  });

  it('doesn’t take the keyboard away from the lesson when it opens', async () => {
    const js = `document.querySelector('input').focus(); document.querySelector('input').select(); document.querySelector('dialog').showModal();
      console.log(document.hasFocus(), document.activeElement.tagName, document.querySelector('dialog').matches(':modal:not([inert])'));`;
    expect(await strip('<input><dialog><button>OK</button></dialog>', js)).toEqual(['log false BODY true']);
  });

  it('stops an endless loop in a module', async () => {
    expect(await strip('<script type="module">export const a = 1; while (true) {}</script>')).toEqual([expect.stringMatching(/^warn A loop ran for a second/)]);
  });
});
