import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resultError, StreamParser } from '../src/claude/client';
import { changedShare, pickDistinctFrames, progressSeconds } from '../src/media/ffmpeg';
import { screenEvidence } from '../src/media/screen';
import { parseWhisperJson, pickCard } from '../src/media/whisper';
import { bestAttempt, expectedSeconds, higherScoreUnlikely, nextAttempt, recordSpeed } from '../src/pipeline/attempts';
import { formatConsole } from '../src/previewConsole';
import { guardLoops, previewHtml, readMedia } from '../src/previewHtml';
import { blockPaste, pageStorage } from '../src/previewPage';
import type { Attempt } from '../shared/lesson';

/** Feeds a recorded stream-json file through a parser. */
function parse(file: string) {
  const tokens = { in: 0, out: 0 };
  const models: string[] = [];
  const parser = new StreamParser({ onTokens: (i, o) => ((tokens.in += i), (tokens.out += o)), onModel: (m) => models.push(m) });
  for (const line of readFileSync(`test/fixtures/stream/${file}`, 'utf8').split('\n')) parser.push(line);
  return { parser, tokens, models };
}

describe('Claude stream-json (recorded with Claude Code 2.1.328)', () => {
  it('reads the model, token counts, usage limits and the structured answer', () => {
    const { parser, tokens, models } = parse('ok.jsonl');
    expect(models).toEqual(['claude-haiku-5-5']);
    expect([parser.tokensIn, parser.tokensOut]).toEqual([1525, 73]);
    expect([tokens.in, Math.round(tokens.out)]).toEqual([1525, 73]); // live estimates end at the exact count
    expect(parser.rateLimit).toEqual({ status: 'allowed', window: 'seven_day', utilization: 0.5, resetsAt: 1800500000 });
    expect(parser.maxOutputTokens).toBe(128000);
    expect(parser.result?.structured_output).toEqual({ word: 'ok', n: 7 });
    expect(resultError(parser.result!, parser)).toBeUndefined();
  });

  it('turns an unknown model into a model error that uses no tokens', () => {
    const { parser } = parse('bad-model.jsonl');
    expect(parser.tokensIn + parser.tokensOut).toBe(0);
    expect(resultError(parser.result!, parser)).toMatchObject({ kind: 'model' });
  });

  it('explains answers cut off at the output limit, and usage limits', () => {
    const ok = { type: 'result' as const, subtype: 'success', is_error: false };
    expect(resultError(ok, { stopReason: 'max_tokens' })).toMatchObject({ kind: 'cut-off' });
    const limited = { type: 'result' as const, is_error: true, result: 'You’ve hit your limit · resets 3:40am', api_error_status: 429 };
    expect(resultError(limited, { rateLimit: { status: 'rejected', window: 'five_hour', utilization: 1, resetsAt: 99 } })).toMatchObject({ kind: 'limit', resetsAt: 99 });
  });
});

describe('the graphics card for Whisper', () => {
  /** whisper-cli's line for a graphics card (type 1: its own, 2: built into the processor). */
  const line = (name: string, type: number, n: number) => `whisper_backend_init_gpu: found GPU device ${n}: ${name} (type: ${type}, cnt: ${n})\n`;

  it('prefers a card of its own over a built-in one that Windows lists first', () => {
    expect(pickCard(line('Vulkan0', 2, 0) + line('Vulkan1', 1, 1))).toEqual({ device: 1, engine: 'gpu' });
    expect(pickCard(line('Vulkan0', 1, 0) + line('Vulkan1', 2, 1))).toEqual({ device: 0, engine: 'gpu' });
  });

  it('uses a built-in card when it’s the only one, and none when there is none', () => {
    expect(pickCard(line('Vulkan0', 2, 0))).toEqual({ device: 0, engine: 'igpu' });
    expect(pickCard('whisper_backend_init_gpu: device 0: CPU (type: 0)\nwhisper_backend_init_gpu: no GPU found\n')).toBeUndefined();
  });
});

describe('Whisper JSON', () => {
  it('reads timed segments and drops non-speech markers', () => {
    const json = {
      transcription: [
        { timestamps: { from: '00:00:00,000', to: '00:00:04,000' }, offsets: { from: 0, to: 4000 }, text: ' Let’s get element by ID.' },
        { offsets: { from: 4000, to: 6500 }, text: ' [BLANK_AUDIO]' },
        { offsets: { from: 6500, to: 9000 }, text: ' (music) Now add an event listener' },
      ],
    };
    expect(parseWhisperJson(json)).toEqual([
      { start: 0, end: 4, text: 'Let’s get element by ID.' },
      { start: 6.5, end: 9, text: 'Now add an event listener' },
    ]);
    expect(() => parseWhisperJson({})).toThrow(/no transcription/);
  });
});

describe('frames', () => {
  const frame = (fill: number, changed = 0) => {
    const a = new Uint8Array(1000).fill(fill);
    for (let i = 0; i < changed; i++) a[i] = 255 - fill;
    return a;
  };

  it('counts only clear brightness changes, not compression noise', () => {
    expect(changedShare(frame(10), frame(30))).toBe(0); // 20 levels: noise
    expect(changedShare(frame(10), frame(10, 50))).toBe(0.05);
  });

  it('keeps frames with new code, the last frame before a scene change, and the last frame', () => {
    const thumbs = [frame(0), frame(0, 1), frame(0, 3), frame(0, 5), frame(200), frame(200), frame(200, 1)];
    // 0 first; 1 too small a change; 2 enough; 3 enough; 4 a scene change (3 already kept); 5 same; 6 last, slightly changed
    expect(pickDistinctFrames(thumbs, { minChanged: 0.002, cut: 0.2 })).toEqual([0, 2, 3, 4, 6]);
    expect(pickDistinctFrames([frame(0), frame(0, 1), frame(0, 1), frame(200)], { minChanged: 0.002, cut: 0.2 })).toEqual([0, 2, 3]);
  });

  it('reads ffmpeg progress times', () => {
    expect(progressSeconds('frame=  120 fps= 60 q=-0.0 size=N/A time=00:01:23.45 bitrate=N/A')).toBeCloseTo(83.45);
    expect(progressSeconds('nothing here')).toBeUndefined();
  });

  it('formats screen code as evidence, skipping frames that add nothing new', () => {
    const text = screenEvidence([
      { time: 10, file: 'script.js', code: 'let a = 1;' },
      { time: 14, file: 'script.js', code: 'let a = 1;' },
      { time: 18, file: 'script.js', code: 'let a = 1;\nlet b = 2;' },
      { time: 30, file: 'style.css', code: 'body {}' },
    ]);
    expect(text.match(/--- \[/g)).toHaveLength(3);
    expect(text).toContain('--- [0:18] script.js ---\nlet a = 1;\nlet b = 2;');
  });
});

describe('attempts', () => {
  const a = (score: number, kind: Attempt['kind'] = 'write'): Attempt => ({ kind, evidence: [], score, seconds: 1, tokensIn: 0, tokensOut: 0 });

  it('stops after one attempt without a minimum or once it is reached', () => {
    expect(nextAttempt([], undefined, ['captions'], ['speech', 'screen'])).toEqual({ kind: 'write', evidence: ['captions'] });
    expect(nextAttempt([a(70)], undefined, ['captions'], ['speech', 'screen'])).toBeUndefined();
    expect(nextAttempt([a(92)], 90, ['captions'], ['speech', 'screen'])).toBeUndefined();
  });

  it('adds speech, then screen code, then makes repair passes, with no cap', () => {
    expect(nextAttempt([a(70)], 90, ['captions', 'screen'], ['speech', 'screen'])).toEqual({ kind: 'write', evidence: ['captions', 'screen', 'speech'] });
    expect(nextAttempt([a(70)], 90, ['captions'], ['speech', 'screen'])).toEqual({ kind: 'write', evidence: ['captions', 'speech'] });
    expect(nextAttempt([a(70), a(75)], 90, ['captions', 'speech'], ['speech', 'screen'])).toEqual({ kind: 'write', evidence: ['captions', 'speech', 'screen'] });
    expect(nextAttempt([a(70), a(75)], 90, ['captions', 'speech'], ['speech'])).toEqual({ kind: 'repair', evidence: ['captions', 'speech'] });
    const many = Array.from({ length: 50 }, () => a(80, 'repair'));
    expect(nextAttempt(many, 90, ['captions', 'speech', 'screen'], ['speech', 'screen'])?.kind).toBe('repair');
  });

  it('calls a higher score highly unlikely when two repair passes raise the best by less than a point', () => {
    expect(higherScoreUnlikely([a(80), a(84, 'repair'), a(84.3, 'repair'), a(84.5, 'repair')], true)).toBe(true);
    expect(higherScoreUnlikely([a(80), a(80, 'repair'), a(80, 'repair')], true)).toBe(true);
    expect(higherScoreUnlikely([a(80), a(84, 'repair'), a(86, 'repair')], true)).toBe(false); // still improving
    expect(higherScoreUnlikely([a(80), a(80, 'repair'), a(80, 'repair')], false)).toBe(false); // evidence left to try
    expect(higherScoreUnlikely([a(80), a(81), a(80, 'repair')], true)).toBe(false); // only one repair pass
    expect(bestAttempt([a(80), a(84), a(84), a(70)])).toBe(1);
  });

  it('learns how long work takes, favoring recent runs', () => {
    let speeds = recordSpeed({}, 'project@opus', 40);
    speeds = recordSpeed(speeds, 'project@opus', 20);
    expect(speeds['project@opus']).toEqual({ seconds: 30, n: 2 });
    for (let i = 0; i < 20; i++) speeds = recordSpeed(speeds, 'project@opus', 10);
    expect(expectedSeconds(speeds, 'project@opus', 60)).toBeLessThan(11);
    expect(expectedSeconds(speeds, 'steps@opus', 60)).toBe(60);
  });
});

describe('preview page', () => {
  /** Returns the preview's outer page, the frame that its script makes, and the script in that frame. */
  const preview = (code: Record<string, string>, unfinished = false) => {
    const outer = previewHtml({ folder: 'lesson', file: 'index.html', code, media: {}, unfinished, version: 1 });
    const inside = (html: string) => /<script>([\s\S]+?)<\/script>/.exec(html)![1];
    const frame: Record<string, string> = {};
    const document = { createElement: () => frame, body: { append: () => undefined } };
    new Function('document', 'localStorage', 'addEventListener', inside(outer))(document, { getItem: () => null }, () => undefined);
    return { outer, frame, script: inside(frame.srcdoc), outerScript: inside(outer) };
  };

  it('keeps the lesson’s page in a frame that’s cut off from VS Code and the computer', () => {
    const { outer, frame, script, outerScript } = preview({ 'index.html': '<!-- <head> --></script><script>evil()</script><iframe sandbox="allow-same-origin">' }, true);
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
    expect(script).toMatch(/, false\);\(/);
    expect(preview({}, true).script).toMatch(/, true\);\(/);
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

  it('guards the loops of the page’s own scripts and the files it loads', () => {
    const { script } = preview({ 'index.html': '<script>for (;;) {}</script><p>while (x) {}</p>', 'loop.js': 'while (true) {}', 'plain.js': 'let x = 1;', 'style.css': 'p {}' });
    expect(JSON.parse(/(\{"file":.+\})\);$/.exec(script)![1]).code).toEqual({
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
