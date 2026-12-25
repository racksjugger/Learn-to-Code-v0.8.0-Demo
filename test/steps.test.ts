import { describe, expect, it } from 'vitest';
import { readLesson, type Step } from '../shared/lesson';
import { filledLines, lineOwners, replay, stepContext } from '../shared/replay';
import { buildSteps, type PlannedStep, type ProjectFile } from '../src/pipeline/steps';
import sample from '../fixtures/lessons/sample-todo.json';

const html: ProjectFile = {
  path: 'index.html',
  language: 'html',
  lines: ['<ul>', '  <li>One</li>', '', '  <li>Two</li>', '</ul>', '<p>Done</p>'],
};
const plan = (lines: [number, number][], extra: Partial<PlannedStep> = {}): PlannedStep => ({
  file: 'index.html',
  lines: lines.map(([from, to]) => ({ from, to })),
  explanation: 'x',
  ...extra,
});
const rebuilt = (steps: Step[], file: ProjectFile) => replay(steps).get(file.path)?.join('\n');

describe('buildSteps', () => {
  it('computes anchors so the steps rebuild the file, including open/close pairs', () => {
    const { steps, repairs } = buildSteps([html], [plan([[1, 1], [5, 5]]), plan([[2, 4]]), plan([[6, 6]])], 0);
    expect(repairs).toEqual([]);
    expect(steps.map((s) => [s.type, s.anchor])).toEqual([['new_file', undefined], ['add', { afterLine: 1 }], ['add', { afterLine: 5 }]]);
    expect(steps[0].code).toBe('<ul>\n</ul>');
    expect(rebuilt(steps, html)).toBe(html.lines.join('\n'));
  });

  it('attaches lines nobody planned to the nearest step above, and notes the repair', () => {
    const { steps, repairs } = buildSteps([html], [plan([[1, 2], [5, 5]]), plan([[6, 6]])], 0);
    expect(rebuilt(steps, html)).toBe(html.lines.join('\n'));
    expect(steps[0].code).toBe('<ul>\n  <li>One</li>\n\n  <li>Two</li>\n</ul>');
    expect(repairs.join(' ')).toMatch(/1 line/);
  });

  it('keeps the first owner of a twice-planned line', () => {
    const { steps } = buildSteps([html], [plan([[1, 6]]), plan([[2, 2]], { explanation: 'dupe' })], 0);
    expect(steps).toHaveLength(1);
    expect(rebuilt(steps, html)).toBe(html.lines.join('\n'));
  });

  it('splits a step whose lines surround code typed earlier', () => {
    const { steps, repairs } = buildSteps([html], [plan([[2, 2]]), plan([[1, 1], [4, 6]])], 0);
    expect(steps.map((s) => s.code)).toEqual(['  <li>One</li>\n', '<ul>', '  <li>Two</li>\n</ul>\n<p>Done</p>']);
    expect(rebuilt(steps, html)).toBe(html.lines.join('\n'));
    expect(repairs.join(' ')).toMatch(/split/);
  });

  it('cuts very long steps into pieces of at most 5 lines', () => {
    const js: ProjectFile = { path: 'a.js', language: 'javascript', lines: Array.from({ length: 12 }, (_, i) => `f(${i});`) };
    const { steps } = buildSteps([js], [{ ...plan([[1, 12]]), file: 'a.js' }], 0);
    expect(steps.map((s) => s.code!.split('\n').length)).toEqual([5, 5, 2]);
    expect(steps[1].explanation).toMatch(/Keep going/);
    expect(rebuilt(steps, js)).toBe(js.lines.join('\n'));
  });

  it('keeps explain-only steps and drops timestamps outside the video', () => {
    const { steps } = buildSteps([html], [plan([[1, 6]], { timestamp: 30 }), plan([], { explanation: 'Open it', timestamp: 9999 })], 600);
    expect(steps[1]).toMatchObject({ type: 'explain', explanation: 'Open it', timestamp: undefined });
    expect(steps[0].timestamp).toBe(30);
  });

  it('splits a file with no planned steps automatically', () => {
    const css: ProjectFile = { path: 'style.css', language: 'css', lines: ['a {', '  color: red;', '}'] };
    const { steps, repairs } = buildSteps([html, css], [plan([[1, 6]])], 0);
    expect(steps[1]).toMatchObject({ type: 'new_file', file: 'style.css' });
    expect(rebuilt(steps, css)).toBe(css.lines.join('\n'));
    expect(repairs.join(' ')).toMatch(/style\.css/);
  });
});

describe('parts the learner asked to skip', () => {
  const skip = { skip: true };
  const js: ProjectFile = { path: 'a.js', language: 'javascript', lines: Array.from({ length: 12 }, (_, i) => `f(${i});`) };

  it('fills in skipped code before the next step, without making a step of it', () => {
    const { steps, repairs } = buildSteps([html], [plan([[1, 1], [5, 5]]), plan([[2, 4]], skip), plan([[6, 6]])], 0);
    expect(repairs).toEqual([]);
    expect(steps.map((s) => [s.id, s.type, s.code])).toEqual([[1, 'new_file', '<ul>\n</ul>'], [2, 'add', '<p>Done</p>']]);
    expect(steps[0].given).toBeUndefined();
    expect(steps[1].given).toEqual([{ type: 'add', file: 'index.html', anchor: { afterLine: 1 }, code: '  <li>One</li>\n\n  <li>Two</li>' }]);
    expect(rebuilt(steps, html)).toBe(html.lines.join('\n'));
    // On reaching step 2, the code is already there: in the files, and (folded) in the editor.
    expect(replay(steps, 1).get('index.html')).toEqual(html.lines.slice(0, 5));
    expect(stepContext(steps, 1)).toEqual({ before: html.lines.slice(0, 5), current: [], after: [] });
    expect(filledLines(steps, 1)).toEqual({ before: [false, true, true, true, false], current: [], after: [] });
    expect(lineOwners(steps).get('index.html')).toEqual([1, -1, -1, -1, 1, 2]);
  });

  it('fills in code skipped at the end before the last step, so the project is complete after it', () => {
    const { steps } = buildSteps([html], [plan([[1, 1], [5, 5]]), plan([[2, 2]]), plan([[4, 4]], skip), plan([[6, 6]], skip)], 0);
    expect(steps.map((s) => s.code)).toEqual(['<ul>\n</ul>', '  <li>One</li>\n']);
    expect(steps[1].given!.map((g) => g.code)).toEqual(['  <li>Two</li>', '<p>Done</p>']);
    expect(rebuilt(steps, html)).toBe(html.lines.join('\n'));
  });

  it('can fill in a whole file, or the start of one, in one piece', () => {
    const { steps } = buildSteps([html, js], [plan([[1, 12]], { ...skip, file: 'a.js' }), plan([[1, 6]])], 0);
    expect(steps.map((s) => [s.type, s.file])).toEqual([['new_file', 'index.html']]);
    expect(steps[0].given).toEqual([{ type: 'new_file', file: 'a.js', code: js.lines.join('\n') }]);
    const start = buildSteps([js], [plan([[1, 8]], { ...skip, file: 'a.js' }), plan([[9, 12]], { file: 'a.js' })], 0).steps;
    expect(start.map((s) => [s.type, s.anchor])).toEqual([['add', { afterLine: 8 }]]);
    expect(rebuilt(start, js)).toBe(js.lines.join('\n'));
  });

  it('drops a skipped explanation, and lines nobody planned go with the skipped step above them', () => {
    const { steps } = buildSteps([html], [plan([[1, 1]]), plan([], { ...skip, explanation: 'Open it' }), plan([[2, 2]], skip), plan([[6, 6]])], 0);
    expect(steps.map((s) => s.code)).toEqual(['<ul>', '<p>Done</p>']);
    expect(steps[1].given!.map((g) => g.code)).toEqual(['  <li>One</li>\n\n  <li>Two</li>\n</ul>']);
  });

  it('skips nothing when nothing would be left to type', () => {
    const { steps, repairs } = buildSteps([html], [plan([[1, 6]], skip), plan([], { explanation: 'Open it' })], 0);
    expect(steps.map((s) => s.type)).toEqual(['new_file', 'explain']);
    expect(repairs.join(' ')).toMatch(/none of them is/);
  });
});

describe('replay and stepContext', () => {
  it('rejects a step that points past the end of its file', () => {
    const steps: Step[] = [
      { id: 1, type: 'new_file', file: 'a.js', code: 'a();', explanation: '' },
      { id: 2, type: 'add', file: 'a.js', anchor: { afterLine: 5 }, code: 'b();', explanation: '' },
    ];
    expect(() => replay(steps)).toThrow(/past the end/);
  });

  it('splits the file around an edit step', () => {
    const steps: Step[] = [
      { id: 1, type: 'new_file', file: 'a.js', code: 'a();\nb();\nc();', explanation: '' },
      { id: 2, type: 'edit', file: 'a.js', anchor: { replaceLines: [2, 2] }, code: 'B();', explanation: '' },
    ];
    expect(stepContext(steps, 1)).toEqual({ before: ['a();'], current: ['b();'], after: ['c();'] });
    expect(replay(steps).get('a.js')).toEqual(['a();', 'B();', 'c();']);
  });
});

describe('sample lesson fixture', () => {
  it('is a valid lesson whose steps rebuild the final project', () => {
    const project = readLesson(sample).projects[0];
    const files = replay(project.steps);
    for (const [path, content] of Object.entries(project.finalProject)) expect(`${files.get(path)!.join('\n')}\n`).toBe(content);
    expect(project.confidence.checksPassed).toBe(true);
  });
});
