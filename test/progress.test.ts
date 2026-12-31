import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readLesson, type Lesson, type Step } from '../shared/lesson';
import {
  jumpTo,
  lessonComplete,
  newProgress,
  newProjectProgress,
  overallStep,
  passStep,
  questionSettings,
  questionStats,
  recordHint,
  recordShown,
  recordTry,
  stepResult,
  toSkipped,
  triesLeft,
  type Progress,
} from '../shared/progress';
import { replay, stepContext } from '../shared/replay';
import concepts from '../fixtures/lessons/sample-concepts.json';
import sample from '../fixtures/lessons/sample-todo.json';

const T = '2026-11-24T10:00:00.000Z';
const steps: Step[] = [
  { id: 1, type: 'new_file', file: 'a.js', code: 'a();', explanation: '' },
  { id: 2, type: 'add', file: 'a.js', code: 'b();', explanation: '' },
  { id: 3, type: 'explain', file: 'a.js', explanation: 'look' },
  { id: 4, type: 'add', file: 'a.js', code: 'c();', explanation: '' },
  { id: 5, type: 'add', file: 'a.js', code: 'd();', explanation: '' },
];

describe('skip tracking', () => {
  it('passing moves forward one step and finishes after the last', () => {
    let p = newProjectProgress(T);
    for (let i = 0; i < 5; i++) p = passStep(p, steps, T);
    expect(p).toMatchObject({ index: 5, reached: 5, skipped: [], completedAt: T });
  });

  it('counts code steps jumped over (not explain steps), once', () => {
    let p = jumpTo(newProjectProgress(T), steps, 4, T); // to step 5
    expect(p).toMatchObject({ index: 4, reached: 4, skipped: [1, 2, 4] });
    p = jumpTo(p, steps, 1, T); // back to step 2: going back changes nothing
    expect(p).toMatchObject({ index: 1, reached: 4, skipped: [1, 2, 4] });
    p = passStep(p, steps, T); // passing a skipped step un-skips it
    expect(p).toMatchObject({ index: 2, skipped: [1, 4] });
    p = jumpTo(p, steps, 4, T); // forward again over steps already counted
    expect(p.skipped).toEqual([1, 4]);
  });

  it('skipping past the last step finishes the project and counts it', () => {
    const p = jumpTo(jumpTo(newProjectProgress(T), steps, 4, T), steps, 5, T);
    expect(p).toMatchObject({ index: 5, skipped: [1, 2, 4, 5], completedAt: T });
  });

  it('goes back to the first skipped step: in the open project, or else in the first one with any', () => {
    const lesson = { projects: ['p1', 'p2', 'p3'].map((id) => ({ id, steps })) } as Lesson;
    const done = (skipped: number[]) => ({ ...newProjectProgress(T), index: 5, reached: 5, completedAt: T, skipped });
    const at = (currentProject: string, projects: Progress['projects']): Progress => ({ schemaVersion: 1, lessonId: 'l', skipping: true, currentProject, projects });
    /** The project and step that it goes to. */
    const goes = (p: Progress) => {
      const back = toSkipped(lesson, p, 'later');
      return back && [back.currentProject, back.projects[back.currentProject].index];
    };
    expect(goes(at('p2', { p1: done([2]), p2: done([5, 4]) }))).toEqual(['p2', 3]);
    expect(goes(at('p3', { p1: done([]), p2: done([5]), p3: done([]) }))).toEqual(['p2', 4]);
    expect(goes(at('p1', { p1: done([]) }))).toBeUndefined();
    expect(toSkipped(lesson, at('p1', { p1: done([2]) }), 'later')!.projects.p1).toEqual({ ...done([2]), index: 1 }); // still finished
  });

  it('keeps the first finish time', () => {
    const done = jumpTo(newProjectProgress(T), steps, 5, T);
    expect(jumpTo(jumpTo(done, steps, 0, 'later'), steps, 5, 'later').completedAt).toBe(T);
  });

  it('tracks lesson completion and the overall step across projects', () => {
    const lesson = readLesson(sample);
    const progress = newProgress(lesson, true, 'p1', T);
    expect(lessonComplete(lesson, progress)).toBe(false);
    expect(overallStep(lesson, progress)).toEqual({ step: 0, steps: lesson.projects[0].steps.length });
    progress.projects.p1 = jumpTo(progress.projects.p1, lesson.projects[0].steps, lesson.projects[0].steps.length, T);
    expect(lessonComplete(lesson, progress)).toBe(true);
  });
});

describe('a finished project', () => {
  it('still counts as finished when the learner goes back to a step they skipped', () => {
    const lesson = readLesson(sample);
    const { steps } = lesson.projects[0];
    const two = { ...lesson, projects: [lesson.projects[0], { ...lesson.projects[0], id: 'p2', folder: 'Two' }] };
    const progress = newProgress(two, true, 'p1', T);
    progress.projects.p1 = jumpTo(jumpTo(progress.projects.p1, steps, steps.length, T), steps, 3, T);
    progress.projects.p2 = jumpTo(newProgress(two, true, 'p2', T).projects.p2, steps, 5, T);
    expect(overallStep(two, progress)).toEqual({ step: steps.length + 5, steps: 2 * steps.length });
  });
});

describe('questions and step results', () => {
  const withQuestion: Step[] = [
    ...steps.slice(0, 3),
    { id: 6, type: 'question', explanation: 'why', question: { kind: 'short', prompt: 'Name it', answerType: 'text', accepted: ['x'], hint: '' } },
    ...steps.slice(3),
  ];

  it('counts a skipped question like a skipped code step, and a learn card not at all', () => {
    expect(jumpTo(newProjectProgress(T), withQuestion, 5, T).skipped).toEqual([1, 2, 6, 4]);
  });

  it('records tries, wrong answers, hints and shown answers per step, and keeps the project counters', () => {
    let p = newProjectProgress(T);
    p = recordTry(p, 6, false);
    p = recordHint(p, 6);
    p = recordTry(p, 6, true);
    p = recordTry(p, 2, false);
    expect(stepResult(p, 6)).toEqual({ tries: 2, wrong: 1, hints: 1 });
    expect(stepResult(p, 2)).toEqual({ tries: 1, wrong: 1, hints: 0 });
    expect(stepResult(p, 4)).toEqual({ tries: 0, wrong: 0, hints: 0 });
    expect([p.checks, p.mistakes]).toEqual([3, 2]);
    expect(stepResult(recordShown(p, 6), 6).shown).toBe(true);
  });

  it('counts the tries left, with 2 tries and hints on for progress saved before the settings existed', () => {
    const settings = questionSettings({});
    expect(settings).toEqual({ tries: 2, hints: true });
    expect(triesLeft(settings, { tries: 1, wrong: 1, hints: 0 })).toBe(1);
    expect(triesLeft(settings, { tries: 3, wrong: 3, hints: 0 })).toBe(0);
    expect(triesLeft({ tries: 'unlimited', hints: false }, { tries: 9, wrong: 9, hints: 0 })).toBe(Infinity);
    const lesson = readLesson(sample);
    expect(newProgress(lesson, false, 'p1', T, { tries: 'unlimited', hints: false })).toMatchObject({ tries: 'unlimited', hints: false });
  });

  it('sums up the questions for the Complete screen', () => {
    const project = readLesson(concepts).projects[0];
    let p = newProjectProgress(T);
    p = recordTry(p, 9, true); // right first time
    p = recordTry(recordTry(recordHint(p, 10), 10, false), 10, true); // a hint and a wrong try
    p = recordShown(recordTry(recordTry(p, 13, false), 13, false), 13); // tries ran out
    expect(questionStats(project, p)).toEqual({ questions: 10, firstTry: 1, hints: 1, shown: 1 });
  });
});

const stopwatch = '.cache/fixtures/lesson-d8-LGhKtzRw.json';
describe.skipIf(!existsSync(stopwatch))('Stopwatch lesson (local fixture)', () => {
  it('gives the right code in the editor at every step, however it is reached', () => {
    const project = readLesson(JSON.parse(readFileSync(stopwatch, 'utf8'))).projects[0];
    const all = project.steps;
    for (const target of [0, 7, 23, 49, 12, 0]) {
      const p = jumpTo(newProjectProgress(T), all, target, T);
      expect(p.index).toBe(target);
      const step = all[target];
      if (step.type === 'explain') continue;
      // The editor shows the file as if every earlier step had been typed.
      const before = replay(all, target).get(step.file!) ?? [];
      const ctx = stepContext(all, target);
      expect([...ctx.before, ...ctx.current, ...ctx.after]).toEqual(before);
    }
  });
});
