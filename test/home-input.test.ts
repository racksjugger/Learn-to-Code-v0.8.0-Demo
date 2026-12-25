import { describe, expect, it } from 'vitest';
import { readLesson } from '../shared/lesson';
import { replay } from '../shared/replay';
import { pageCount, parseMinimum, parsePage, parseTries } from '../webview/src/homeInput';
import { shuffled } from '../webview/src/shuffle';
import sample from '../fixtures/lessons/sample-todo.json';

describe('Home pages of 5', () => {
  it('counts pages, with at least one', () => {
    expect([0, 1, 5, 6, 10, 11].map((n) => pageCount(n))).toEqual([1, 1, 1, 2, 2, 3]);
  });

  it('reads a typed page number, refusing anything that isn’t a page', () => {
    expect(parsePage('2', 4)).toBe(1);
    expect(parsePage(' 4 ', 4)).toBe(3);
    for (const bad of ['0', '5', '', 'two', '1.5', '-1']) expect(parsePage(bad, 4)).toBeUndefined();
  });
});

describe('typed minimum confidence', () => {
  it('takes whole numbers from 1 to 100, and empty or "off" for Off', () => {
    expect(parseMinimum('73')).toBe(73);
    expect(parseMinimum(' 90% ')).toBe(90);
    expect(parseMinimum('100')).toBe(100);
    expect(parseMinimum('')).toBeNull();
    expect(parseMinimum('Off')).toBeNull();
    for (const bad of ['0', '101', '7.5', 'abc', '-5']) expect(parseMinimum(bad)).toBeUndefined();
  });
});

describe('dark sample lesson', () => {
  it('builds a dark to-do page, step by step, ending at the final project', () => {
    const project = readLesson(sample).projects[0];
    const css = replay(project.steps, project.steps.length).get('style.css')!.join('\n');
    expect(`${css}\n`).toBe(project.finalProject['style.css']);
    expect(css).toContain('color-scheme: dark;');
    expect(css).not.toMatch(/white|#f0f4f8/);
  });
});

describe('question options and option order', () => {
  it('reads the tries box: whole numbers from 1 to 99 only', () => {
    expect(['2', ' 7 ', '99', '1'].map(parseTries)).toEqual([2, 7, 99, 1]);
    expect(['0', '100', '2.5', '-1', '', 'two'].map(parseTries)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  it('shuffles options the same way every time for the same question, and differently for others', () => {
    const a = shuffled(4, 'lesson-1:9');
    expect([...a].sort()).toEqual([0, 1, 2, 3]);
    expect(shuffled(4, 'lesson-1:9')).toEqual(a);
    const orders = new Set(Array.from({ length: 30 }, (_, i) => shuffled(4, `lesson-1:${i}`).join('')));
    expect(orders.size).toBeGreaterThan(8);
  });
});
