import { describe, expect, it } from 'vitest';
import type { Step } from '../shared/lesson';
import { buildScreenIndex, codeNames, identifierWords, isTrivialLine, matchLines, normLine, scoreProject, spokenText, transcriptCoverage } from '../src/confidence';
import { lintCss, lintHtml, lintJs, lintLesson } from '../src/lint';
import type { ProjectFile } from '../src/pipeline/steps';

describe('lint', () => {
  it('reports JavaScript syntax errors with a line number', () => {
    expect(lintJs('const a = 1;\nif (a {\n}', 'script.js')).toEqual([expect.stringMatching(/^script\.js line 2: /)]);
    expect(lintJs('import x from "./x.js";\nexport const y = x;', 'm.js')).toEqual([]);
  });

  it('checks CSS braces, ignoring braces inside strings and comments', () => {
    expect(lintCss('a { content: "}"; /* } */ }', 'style.css')).toEqual([]);
    expect(lintCss('a { color: red;\nb { }', 'style.css')).toEqual(['style.css: 1 { never closed']);
  });

  it('checks HTML tag balance but allows void elements and optional end tags', () => {
    expect(lintHtml('<ul><li>One<li>Two</ul><br><img src="a.png"><input type="text"/>', 'index.html')).toEqual([]);
    expect(lintHtml('<div>\n<span>\n</div>', 'index.html')).toEqual(['index.html line 2: <span> is never closed']);
    expect(lintHtml('<p>Hi</p></div>', 'index.html')).toEqual(['index.html line 1: </div> has no matching <div>']);
    expect(lintHtml('<script>\nif (x {\n</script>', 'index.html')).toEqual([expect.stringMatching(/^index\.html line 2: /)]);
  });

  it('fails on missing CSS/JS links and only notes missing images', () => {
    const files = [{ path: 'index.html', language: 'html' as const }];
    const project = { 'index.html': '<link rel="stylesheet" href="style.css">\n<img src="img/cat.png">\n<img src="img/cat.png">\n<a href="https://example.com">x</a> <a href="/">y</a> <a href="/about">z</a>\n' };
    const steps: Step[] = [{ id: 1, type: 'new_file', file: 'index.html', code: project['index.html'].trimEnd(), explanation: '' }];
    const result = lintLesson(steps, files, project);
    expect(result.problems).toEqual(['index.html links to style.css, which isn’t in the project.']);
    expect(result.notes).toEqual([expect.stringContaining('img/cat.png')]);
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

  it('measures how many names are said in the transcript', () => {
    const spoken = spokenText('Now we call get element by ID and pass task list.');
    expect(transcriptCoverage('document.getElementById("task-list")', spoken)).toBe(2 / 3);
    expect(transcriptCoverage('}', spoken)).toBeNull();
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

  it('falls back to the estimate over the whole project, capped at 50 when checks fail', () => {
    const scored = scoreProject({ files, steps, spoken: spokenText('alpha beta gamma'), checksPassed: true });
    expect(scored.confidence).toMatchObject({ overall: 75, method: 'estimate', lines: { matched: 0, differs: 0, unseen: 4 } });
    expect(scoreProject({ files, steps, spoken: spokenText('alpha beta gamma delta'), checksPassed: false }).confidence.overall).toBe(50);
  });
});
