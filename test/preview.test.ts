// The live preview: its page (src/previewHtml.ts, previewPage.ts, previewConsole.ts) and its panel (preview.ts). How it
// behaves in a real browser is tested in preview-page.test.ts.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as acorn from 'acorn';
import { describe, expect, it, vi } from 'vitest';
import type { Project } from '../shared/lesson';
import { PreviewPanel } from '../src/preview';
import { formatConsole } from '../src/previewConsole';
import { guardLoops, previewHtml, readMedia, TAKEN } from '../src/previewHtml';
import { blockPaste, pageStorage } from '../src/previewPage';

const vs = vi.hoisted(() => {
  const on = { theme: [] as (() => void)[], view: [] as (() => void)[], closed: [] as (() => void)[] };
  const sent: unknown[] = [];
  const panel = {
    title: '',
    webview: { html: '', postMessage: async (m: unknown) => void sent.push(m) },
    onDidDispose: (f: () => void) => void on.closed.push(f),
    onDidChangeViewState: (f: () => void) => void on.view.push(f),
    dispose: () => on.closed.splice(0).forEach((f) => f()),
  };
  const window = {
    activeColorTheme: { kind: 2 },
    onDidChangeActiveColorTheme: (f: () => void) => (on.theme.push(f), { dispose: () => void on.theme.splice(on.theme.indexOf(f), 1) }),
    createWebviewPanel: () => panel,
  };
  return { on, sent, panel, window };
});
vi.mock('vscode', () => ({ window: vs.window, ViewColumn: { Beside: -2 }, ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 } }));

describe('preview page', () => {
  /** Returns the preview's outer page, the frame that its script makes, and the script in that frame. */
  const preview = (code: Record<string, string>) => {
    const outer = previewHtml({ folder: 'lesson', file: 'index.html', code, media: {}, look: 'light', version: 1 });
    const inside = (html: string) => /<script>([\s\S]+?)<\/script>/.exec(html)![1];
    const frame: Record<string, string> = {};
    const document = { createElement: () => frame, body: { append: () => undefined }, querySelector: () => ({ querySelector: () => ({}) }) };
    new Function('document', 'localStorage', 'addEventListener', inside(outer))(document, { getItem: () => null }, () => undefined);
    return { outer, frame, script: inside(frame.srcdoc), outerScript: inside(outer) };
  };

  it('keeps the lesson’s page in a frame that’s cut off from VS Code and the computer', () => {
    const { outer, frame, script, outerScript } = preview({ 'index.html': '<!-- <head> --></script><script>evil()</script><iframe sandbox="allow-same-origin">' });
    expect(frame.sandbox).toBe('allow-scripts allow-forms'); // allow-same-origin would let it out
    expect(frame.allow).toBe('autoplay'); // not the clipboard
    expect(outer).toContain("default-src 'none'");
    // No inline scripts but the preview's own: the page could run others in frames of its own, where pasting isn't blocked.
    const [a, b] = [outerScript, script].map((s) => createHash('sha256').update(s).digest('base64'));
    expect(outer).toContain(`; script-src 'sha256-${a}' 'sha256-${b}' blob: 'unsafe-eval'; `);
    expect(outer.match(/<\/?script/g)).toEqual(['<script', '</script']); // only the preview's own
    expect(outer).not.toContain('<iframe');
    // In the frame, the lesson's page is only data for the one script there.
    expect(frame.srcdoc).toBe(`<base href="about:srcdoc"><script>${script}</script>`);
    expect(script).not.toMatch(/<\/?script|<iframe/);
    expect(() => new Function(script)).not.toThrow(); // it's JavaScript
  });

  it('keeps the page’s doctype, and says when a script isn’t finished', () => {
    const { frame, script } = preview({ 'index.html': '<!DOCTYPE html>\n<p>hi</p>' });
    expect(frame.srcdoc).toMatch(/^<!DOCTYPE html><base/);
    expect(script).toContain(', false, "light");(');
    /** Tells whether the page says that a script isn't finished. */
    const unfinished = (html: string, js = '') => preview({ 'index.html': html, 'app.js': js }).script.includes(', true, "light");(');
    expect(unfinished('<p>hi</p>', 'let x = ')).toBe(true);
    expect(unfinished('<script>let x = </script>')).toBe(true);
    expect(unfinished('<script>let x = 1;')).toBe(true); // a browser doesn't run it either
    expect(unfinished('<script type="module">import x from "./x.js"; await x;</script>', 'export default 1;')).toBe(false);
    expect(unfinished('<!-- <script>let x = </script> --><script type="application/json">{"a":</script>')).toBe(false);
  });

  it('counts the turns of every loop, so that one that never ends can be stopped', () => {
    /** Runs a script with its loops guarded; returns its answer and the turns it counted, or throws after 100 of them. */
    const run = (code: string) => {
      let turns = 0;
      const turn = () => {
        if (++turns > 100) throw new Error('endless');
      };
      const answer = new Function('learnToCodeTurn', `${guardLoops(`var answer = 0;\n${code}`)}\nreturn answer;`)(turn);
      return [answer, turns];
    };
    expect(run('while (answer < 5) {\n  answer++;\n}')).toEqual([5, 5]);
    expect(run('while (answer < 5) answer++')).toEqual([5, 5]);
    expect(run('do { answer++ } while (answer < 5)\nanswer = -answer')).toEqual([-5, 5]);
    expect(run('for (let i = 0; i < 3; i++) for (const x of [1, 2]) answer += x')).toEqual([9, 9]);
    expect(run('outer: for (const a in { x: 1, y: 2 }) { while (true) { answer++; continue outer; } }')).toEqual([2, 4]);
    expect(run('const f = (n) => { for (; answer < n; answer++); }; f(4); /* while (true) {} */ "for (;;) {}"')).toEqual([4, 4]);
    expect(() => run('let running = true;\nwhile(running){\n}')).toThrow('endless');
    for (const same of ['answer = [1, 2].map((x) => x * 2);', 'while (running) {']) expect(guardLoops(same)).toBe(same);
  });

  it('counts the turns of loops in modules too', () => {
    const turn = '{learnToCodeTurn();{}}';
    for (const start of ['import x from "./x.js";', 'export const a = 1;', 'await x;']) expect(guardLoops(`${start} while (true) {}`)).toBe(`${start} while (true) ${turn}`);
  });

  it('is quick on code made to be slow, which would hold up VS Code', () => {
    const start = Date.now();
    for (const part of ['<script', '<script>', '<!--', '<script>for(;;);</script>']) preview({ 'index.html': part.repeat(400_000 / part.length) });
    guardLoops('for(;;);'.repeat(50_000));
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it('takes what it uses from the browser before the page’s code runs, which may have a class called Map', () => {
    const used = new Set<string>();
    const made = new Set(['undefined', 'arguments', 'window', 'document', 'globalThis', 'eval']); // a page can't replace the first ones
    /** Collects the names that a part of the script uses and makes. */
    const read = (part: any): void => {
      if (!part || typeof part !== 'object') return;
      if (part.type === 'Identifier') used.add(part.name);
      for (const [key, value] of Object.entries(part)) {
        const name = (key === 'property' && !part.computed) || (key === 'key' && !part.computed) || key === 'label';
        if (!name) read(value);
      }
      /** Notes the names that a pattern, such as { a, b: [c] }, makes. */
      const make = (p: any): void => {
        if (p?.type === 'Identifier') made.add(p.name);
        else [p?.left, p?.argument, p?.value, ...(p?.elements ?? []), ...(p?.properties ?? [])].filter(Boolean).forEach(make);
      };
      if (part.type === 'VariableDeclarator' || /^(Function|Class)/.test(part.type)) make(part.id);
      part.params?.forEach?.(make);
      if (part.type === 'CatchClause') make(part.param);
    };
    const [whole] = (acorn.parse(preview({}).script, { ecmaVersion: 'latest' }) as any).body;
    read(whole.expression.callee.body);
    expect([...used].filter((name) => !made.has(name) && !TAKEN.includes(name))).toEqual([]);
  });

  it('guards the loops of the page’s own scripts and the files it loads', () => {
    const { script } = preview({ 'index.html': '<script>for (;;) {}</script><p>while (x) {}</p>', 'loop.js': 'while (true) {}', 'plain.js': 'let x = 1;', 'style.css': 'p {}' });
    expect(JSON.parse(/(\{"file":.+\})\);\}\)\(window\);$/.exec(script)![1]).code).toEqual({
      'index.html': '<script>for (;;) {learnToCodeTurn();{}}</script><p>while (x) {}</p>',
      'loop.js': 'while (true) {learnToCodeTurn();{}}',
      'plain.js': 'let x = 1;',
      'style.css': 'p {}',
    });
  });

  it('keeps the page from pasting, which would read the clipboard', () => {
    const done: unknown[][] = [];
    class Document {
      /** Stands in for the browser's. */
      execCommand(...args: unknown[]) {
        done.push(args);
        return true;
      }
    }
    new Function('Document', `(${blockPaste})();`)(Document);
    let asked = 0;
    const changing = { toString: () => (asked++ ? 'paste' : 'copy') };
    expect(['paste', 'PASTE', 'pasteAndMatchStyle', ['paste'], changing].map((command) => new Document().execCommand(command))).toEqual([false, false, false, false, true]);
    expect(new Document().execCommand('insertText', false, 'hi')).toBe(true);
    expect(done).toEqual([['copy', false, ''], ['insertText', false, 'hi']]);
  });

  it('stands in for localStorage', () => {
    let saves = 0;
    const data: Record<string, string> = { old: '1' };
    const s = pageStorage(data, () => saves++);
    s.setItem('n', 5 as unknown as string);
    s.color = 'red';
    expect([s.getItem('n'), s.color, s.getItem('none'), s.getItem('toString'), s.length, s.key(0), s.key(9)]).toEqual(['5', 'red', null, null, 3, 'old', null]);
    expect(Object.keys(s)).toEqual(['old', 'n', 'color']);
    s.removeItem('old');
    delete s.n;
    expect([JSON.stringify(s), saves]).toEqual(['{"color":"red"}', 4]);
    s.clear();
    expect([data, s.length]).toEqual([{}, 0]);
  });

  it('gives the page the pictures and sounds in its folder, and nothing else', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ltc-preview-'));
    for (const folder of ['lesson/img', 'lesson/.git', 'elsewhere']) await mkdir(path.join(dir, folder), { recursive: true });
    for (const file of ['lesson/img/cat.PNG', 'lesson/beep.mp3', 'lesson/index.html', 'lesson/secret.txt', 'lesson/.git/x.png', 'elsewhere/private.png']) await writeFile(path.join(dir, file), 'x');
    await symlink(path.join(dir, 'elsewhere'), path.join(dir, 'lesson', 'out'), 'junction');
    expect(await readMedia(path.join(dir, 'lesson'))).toEqual({ 'img/cat.PNG': { type: 'image/png', base64: 'eA==' }, 'beep.mp3': { type: 'audio/mpeg', base64: 'eA==' } });
    expect(await readMedia(path.join(dir, 'none'))).toEqual({});
    // Without room for everything, what the code uses comes first, and what's left out is named.
    await writeFile(path.join(dir, 'lesson', 'a.png'), Buffer.alloc(6_000_000));
    await writeFile(path.join(dir, 'lesson', 'My photo.jpg'), Buffer.alloc(7_000_000));
    const media = await readMedia(path.join(dir, 'lesson'), { 'index.html': '<img src="My%20photo.jpg">' });
    expect(Object.entries(media).map(([file, { base64 }]) => [file, base64 !== undefined])).toEqual([['My photo.jpg', true], ['beep.mp3', true], ['img/cat.PNG', true], ['a.png', false]]);
    await rm(dir, { recursive: true });
  });

  it('spells out what the page prints like a browser’s console', () => {
    /** Returns the Console strip's text for console.log(...args). */
    const log = (...args: unknown[]) => formatConsole(args);
    expect(log('Hello', 3, true, null, undefined, -0, 10n)).toBe('Hello 3 true null undefined -0 10n');
    expect(log()).toBe('');
    expect(log(['a', 1, [2, 3]], { name: 'Bob', 'full name': 'Bob B', tags: ['x'] })).toBe('["a", 1, [2, 3]] {name: "Bob", "full name": "Bob B", tags: ["x"]}');
    class Car {
      year = 2024;
      /** Starts the car. */
      drive() {}
    }
    expect(log(new Car(), Car, new Car().drive)).toBe('Car {year: 2024} class Car ƒ drive()');
    expect(log(new Map([['a', 1]]), new Set([1, 2]), new TypeError('no'), Symbol('s'))).toBe('Map {"a" => 1} Set {1, 2} TypeError: no Symbol(s)');
    const loop: { self?: unknown } = {};
    loop.self = loop;
    expect(log(loop)).toBe('{self: (itself)}');
    const twice = { a: 1 };
    expect(log([twice, twice])).toBe('[{a: 1}, {a: 1}]');
    expect(log({ get secret() { throw new Error('read'); } })).toBe('{secret: …}'); // reading it could run the learner's code
    expect(log({ nodeType: 1, nodeName: 'P', outerHTML: '<p id="x">Hi</p>' })).toBe('<p id="x">Hi</p>');
    expect(log({ nodeType: 1, nodeName: 'UL', outerHTML: `<ul class="big">${'<li>One</li>'.repeat(20)}</ul>` })).toBe('<ul class="big">…');
    expect(log({ nodeType: 9, nodeName: '#document' })).toBe('#document');
  });

  it('fills in printed templates, and cuts what would be too much', () => {
    expect(formatConsole(['%s is %d years old, %f, %o %c!', 'Bob', 42.9, 1.5, ['x'], 'color: red', 'more'])).toBe('Bob is 42 years old, 1.5, ["x"] ! more');
    expect(formatConsole(['100%', 'sure', '%d'])).toBe('100% sure %d');
    expect(formatConsole(['%s and %s', 'one'])).toBe('one and %s');
    expect(formatConsole([Array.from({ length: 500 }, (_, i) => i)])).toMatch(/, 99, …\]$/);
    const deep = { a: { b: { c: { d: { e: { f: 1 } } } } } };
    expect(formatConsole([deep])).toBe('{a: {b: {c: {d: {e: {…}}}}}}');
    /** Makes lists of 50 lists, `n` deep. */
    const tree = (n: number): unknown => (n ? Array.from({ length: 50 }, () => tree(n - 1)) : 0);
    expect(formatConsole([tree(3)]).length).toBeLessThan(5100);
  });
});

describe('preview panel', () => {
  it('gives the Console strip the program’s theme, also VS Code’s own, without reloading the page', async () => {
    const project = { folder: '', files: [{ path: 'index.html', language: 'html' }], steps: [{ id: 1, type: 'new_file', file: 'index.html', code: '<p>Hi</p>', explanation: '' }] } as unknown as Project;
    PreviewPanel.setTheme('light'); // before it opens
    await PreviewPanel.show('no-such-folder', project, 'T', 1);
    const { html } = vs.panel.webview;
    expect(html).toContain('false, \\"light\\"');
    PreviewPanel.setTheme('contrast');
    vs.on.view.forEach((f) => f()); // shown again: it's told once more
    PreviewPanel.setTheme('vscode');
    for (const kind of [1, 3, 4]) {
      vs.window.activeColorTheme.kind = kind;
      vs.on.theme.forEach((f) => f());
    }
    expect(vs.sent).toEqual(['contrast', 'contrast', 'dark', 'light', 'contrast', 'contrastLight'].map((look) => ({ look })));
    expect(vs.panel.webview.html).toBe(html);
    PreviewPanel.close();
    expect(vs.on.theme).toEqual([]); // it doesn't listen any more
    PreviewPanel.setTheme('dark');
    expect(vs.sent).toHaveLength(6);
  });
});
