import { describe, expect, it } from 'vitest';
import type { Step } from '../shared/lesson';
import { buildScreenIndex, codeNames, identifierWords, isTrivialLine, matchLines, normLine, scoreProject, spokenText } from '../src/confidence';
import { lintCss, lintFiles, lintHtml, lintJs, lintLesson } from '../src/lint';
import type { ProjectFile } from '../src/pipeline/steps';

describe('lint', () => {
  it('reports JavaScript syntax errors with a line number', () => {
    expect(lintJs('const a = 1;\nif (a {\n}', 'script.js')).toEqual([expect.stringMatching(/^script\.js line 2: /)]);
    expect(lintJs('import x from "./x.js";\nexport const y = x;', 'm.js')).toEqual([]);
  });

  it('checks CSS braces, ignoring braces inside strings and comments', () => {
    expect(lintCss('a { content: "}"; /* } */ }', 'style.css')).toEqual([]);
    expect(lintCss('b { }\na { color: red;\nb { }', 'style.css')).toEqual(['style.css line 2: { is never closed']);
    expect(lintCss('a { }\n}', 'style.css')).toEqual(['style.css line 2: there’s a } without a matching {']);
  });

  it.each([
    [`a::before { content: "\\""; } b::before { content: '\\''; }`], // quotes in quotes
    ['a::before { content: "one \\\ntwo"; }'], // a string that goes on on the next line
    ['.sm\\:w-1\\/2 { width: 50%; } .a\\{b, .c\\"d { color: red; }'],
    [`a { background: url(data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E) }`],
    ["a { background: url(img/*.png); } b { background: url(it's.png); }"],
    ['@layer base { .card { &:hover { color: blue; } @media (width > 40em) { padding: calc(1em + (2 * 3px)); } } } :root { --x: { a: [b] }; }'],
  ])('accepts valid CSS: %s', (css) => expect(lintCss(css, 'style.css')).toEqual([]));

  it.each([
    ['a { width: calc(100% - (2 * 3px); }', '( is never closed'],
    ['a[href { color: red; }', '[ is never closed'],
    ['a::before { content: "x; }\n', 'a string is never closed'],
    ['a { color: red; } /* the end', 'a /* comment is never closed'],
  ])('reports CSS that a browser gives up on: %s', (css, problem) => expect(lintCss(css, 'style.css')).toEqual([`style.css line 1: ${problem}`]));

  it('checks HTML tag balance but allows void elements and optional end tags', () => {
    expect(lintHtml('<ul><li>One<li>Two</ul><br><img src="a.png"><input type="text"/>', 'index.html')).toEqual([]);
    expect(lintHtml('<div>\n<span>\n</div>', 'index.html')).toEqual(['index.html line 2: <span> is never closed']);
    expect(lintHtml('<p>Hi</p></div>', 'index.html')).toEqual(['index.html line 1: </div> has no matching <div>']);
    expect(lintHtml('<script>\nif (x {\n</script>', 'index.html')).toEqual([expect.stringMatching(/^index\.html line 2: /)]);
  });

  it.each([
    ['<!-- put your <script> here --><p>x</p><script>let a = 1;</script>'],
    ['<!-- <div> <script>let = ;</script> --><p>x</p>'],
    ['<!--[if lt IE 9]><script src="html5shiv.js"></script><![endif]-->'],
    ['<script src="a.js" data-template="<b>"></script>'],
    [`<script>const a = '<script><\\/script><div>'; const b = /<\\/?[a-z]+>/g;</script>`],
    ['<script type="module">import a from "./a.js"; await a();</script><script type="importmap">{"imports": {}}</script>'],
    ['<script type="text/template"><div>{{x}}</script>'],
    ['<title>Learn <div> today</title><textarea><ul></textarea>'],
    ['<a href=https://example.com/>x</a><button onclick="if (a > b) go(\'<b>\')">x</button>'],
    ['<table><caption>x<tr><td>1<td>2</table>'],
    ['<svg><path d="M0 0"/><g><circle r="1" /></g></svg><br/>'],
  ])('accepts a valid page: %s', (html) => expect(lintHtml(html, 'index.html')).toEqual([]));

  it.each([
    ['<p>x</p>\n<!-- the footer <footer>x</footer>', 'line 2: a <!-- comment is never closed'],
    ['<script src="a.js"/>\n<h1>x</h1><script></script>', 'line 1: <script> is never closed'],
    ['<div class="box"/>\n<p>x</p>', 'line 1: <div> is never closed'],
    ['<script\n  defer>\nimport a from "./a.js";\n</script>', 'line 2: the script uses import, export or a top-level await'],
  ])('reports what breaks a page: %s', (html, problem) => expect(lintHtml(html, 'index.html')).toEqual([expect.stringContaining(`index.html ${problem}`)]));

  it('fails on missing CSS/JS links and only notes missing images', () => {
    const files = [{ path: 'index.html', language: 'html' as const }];
    const project = { 'index.html': '<link rel="stylesheet" href="style.css">\n<img src="img/cat.png">\n<img src="img/cat.png">\n<a href="https://example.com">x</a> <a href="/">y</a> <a href="/about">z</a>\n' };
    const steps: Step[] = [{ id: 1, type: 'new_file', file: 'index.html', code: project['index.html'].trimEnd(), explanation: '' }];
    const result = lintLesson(steps, files, project);
    expect(result.problems).toEqual(['index.html links to style.css, which isn’t in the project.']);
    expect(result.notes).toEqual([expect.stringContaining('img/cat.png')]);
  });

  it('only follows links that the page really has, and finds files as Windows does', () => {
    const page = (html: string) => {
      const { problems, notes } = lintFiles([{ path: 'index.html', language: 'html' }], { 'index.html': html, 'style.css': '', 'about_us.html': '', 'logo.svg.txt': '', 'script.js': 'import a from "./a.js";' });
      return [...problems, ...notes];
    };
    expect(page('<link href="Style.css"><!-- <link href="old.css"> --><img data-src="later.png">')).toEqual([]);
    expect(page('<script>list.innerHTML = `<img src="${item.image}">`;</script>')).toEqual([]);
    for (const name of ['about us.html', 'About%20us.html#team']) expect(page(`<a href="${name}">x</a>`)).toEqual([`index.html links to ${name}, but that file is called about_us.html.`]); // lessons have no spaces in names
    expect(page('<img src="logo.svg">')).toEqual(['The video uses logo.svg, which isn’t included. Add your own file there if you want it.']); // a lesson has it as a text
    expect(page('<script src=missing.js></script>')).toEqual(['index.html links to missing.js, which isn’t in the project.']);
    expect(page('<script type="module" src="script.js"></script>')).toEqual([]);
    expect(page('<script type="text/babel" src="script.js"></script>')).toEqual([]); // not the browser's to run
    expect(page('<script src="script.js"></script>')).toEqual([expect.stringMatching(/^index\.html loads script\.js, which uses import.* type="module"/)]);
  });
});

describe('code names said aloud', () => {
  it('splits code names into spoken words', () => {
    expect(identifierWords('getElementById')).toEqual(['get', 'element', 'by', 'id']);
    expect(identifierWords('innerHTML')).toEqual(['inner', 'html']);
    expect(identifierWords('background-color')).toEqual(['background', 'color']);
  });

  it('ignores keywords, boilerplate and hex colors', () => {
    expect(codeNames('const list = document.getElementById("task-list");')).toEqual(['list', 'document', 'getElementById', 'task-list']);
    expect(codeNames('<meta name="viewport" content="width=device-width, initial-scale=1.0">')).toEqual(['name']);
    expect(codeNames('color: #f0f4f8;')).toEqual(['color']);
  });
});

describe('line matching', () => {
  const js = (lines: string[]): ProjectFile => ({ path: 'script.js', language: 'javascript', lines });

  it('normalizes spacing, quotes and trailing semicolons, and skips trivial lines', () => {
    expect(normLine("  let  x = 'a' ;")).toBe('let x="a"');
    expect(normLine('if(x){')).toBe(normLine('if (x) {'));
    expect(isTrivialLine(normLine('});'))).toBe(true);
    expect(isTrivialLine(normLine('</div>'))).toBe(true);
    expect(isTrivialLine(normLine('<div>'))).toBe(false);
  });

  it('classifies lines as matched, differs, unseen or skip', () => {
    const screen = buildScreenIndex([{ file: 'script.js', code: 'let attempts = 0;\nconst minNum = 1;\nconst result = calculateTheTotal(a, b' }]);
    const checks = matchLines(js(['let attempts = 1;', "const minNum = 1", '}', 'console.log("never shown on screen");', 'const result = calculateTheTotal(a, b, operator);']), screen);
    expect(checks.map((c) => c.status)).toEqual(['differs', 'matched', 'skip', 'unseen', 'matched']);
    expect(checks[0].screen).toBe('let attempts = 0;');
  });

  it('uses lines from frames whose file name wasn’t visible, but not other files, for differences', () => {
    const screen = buildScreenIndex([
      { file: 'style.css', code: 'let attempts = 0;' },
      { file: 'script.js', code: 'const other = 5;' },
    ]);
    expect(matchLines(js(['let attempts = 1;']), screen)[0].status).toBe('unseen');
    const unknown = buildScreenIndex([{ file: '', code: 'let attempts = 0;' }, { file: 'script.js', code: 'const other = 5;' }]);
    expect(matchLines(js(['let attempts = 1;']), unknown)[0].status).toBe('differs');
  });
});

describe('scoreProject', () => {
  const files: ProjectFile[] = [{ path: 'script.js', language: 'javascript', lines: ['let alpha = 1;', 'let beta = 2;', 'let gamma = 3;', 'let delta = 4;'] }];
  const steps: Step[] = [
    { id: 1, type: 'new_file', file: 'script.js', code: 'let alpha = 1;\nlet beta = 2;', explanation: '' },
    { id: 2, type: 'add', file: 'script.js', anchor: { afterLine: 2 }, code: 'let gamma = 3;\nlet delta = 4;', explanation: '' },
  ];

  it('measures against the screen: (matched + estimate × unseen) ÷ all lines, differing lines count as wrong', () => {
    const screen = buildScreenIndex([{ file: 'script.js', code: 'let alpha = 1;\nlet beta = 2;\nlet gamma = 30;' }]);
    const scored = scoreProject({ files, steps, screen, spoken: spokenText('alpha beta'), checksPassed: true });
    // matched 2, differs 1 (gamma), unseen 1 (delta); estimate = 2 of 4 names said = 50% → (2 + 0.5) / 4 = 62.5
    expect(scored.confidence).toEqual({ overall: 63, method: 'screen', lines: { matched: 2, differs: 1, unseen: 1 }, captionNames: 50, checksPassed: true });
    expect(scored.steps[1].differs).toEqual([{ lesson: 'let gamma = 3;', screen: 'let gamma = 30;' }]);
    expect(scored.steps[0].differs).toBeUndefined();
    expect(scored.differences).toEqual([{ file: 'script.js', line: 3, lesson: 'let gamma = 3;', screen: 'let gamma = 30;' }]);
    expect(scored.unsaid).toEqual(['delta']); // gamma was seen on screen (in its line that differs)
  });

  it('counts a version that had to get its own name as the video’s, but not a name of its own', () => {
    const screen = buildScreenIndex([{ file: 'index.js', code: 'function hello(){\nconst hello = () => console.log("Hi");\nconst total = 5;' }]);
    const lines = ['function hello(){', '}', 'const helloArrow = () => console.log("Hi");', 'const totals = 5;'];
    const own: ProjectFile[] = [{ path: 'index.js', language: 'javascript', lines }];
    const made: Step[] = [{ id: 1, type: 'new_file', file: 'index.js', code: lines.join('\n'), explanation: '' }];
    const scored = scoreProject({ files: own, steps: made, screen, spoken: spokenText('hello'), checksPassed: true });
    expect(scored.confidence.lines).toEqual({ matched: 2, differs: 1, unseen: 0 });
    expect(scored.differences.map((d) => d.lesson)).toEqual(['const totals = 5;']);
    expect(scored.unsaid).toEqual(['totals']); // and helloArrow isn't taken for a guess
  });

  it('falls back to the estimate over the whole project, capped at 50 when checks fail', () => {
    const scored = scoreProject({ files, steps, spoken: spokenText('alpha beta gamma'), checksPassed: true });
    expect(scored.confidence).toMatchObject({ overall: 75, method: 'estimate', lines: { matched: 0, differs: 0, unseen: 4 } });
    expect(scoreProject({ files, steps, spoken: spokenText('alpha beta gamma delta'), checksPassed: false }).confidence.overall).toBe(50);
  });
});

describe('JSON files', () => {
  it('may have comments in a tsconfig.json, as "tsc --init" writes it, but nowhere else', () => {
    const code = '{\n  // Basic options\n  "compilerOptions": {}\n}';
    const problems = (name: string) => lintFiles([{ path: name, language: 'json' }], { [name]: code }).problems;
    expect(problems('tsconfig.json')).toEqual([]);
    expect(problems('data.json')).toHaveLength(1);
  });
});
