import { mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readLesson } from '../shared/lesson';
import { jumpTo, newProgress } from '../shared/progress';
import { readJson, updateJson, writeJson } from '../src/fsutil';
import { openLessonPath, saveLessonFile, saveProgress } from '../src/projects';
import { Cache } from '../src/store';
import sample from '../fixtures/lessons/sample-todo.json';

// The real functions, which a test can make fail.
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return { ...real, open: vi.fn(real.open), readFile: vi.fn(real.readFile), rm: vi.fn(real.rm), writeFile: vi.fn(real.writeFile) };
});
const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'ltc-test-'));
});
afterEach(async () => {
  vi.mocked(open).mockImplementation(real.open);
  vi.mocked(readFile).mockImplementation(real.readFile);
  vi.mocked(rm).mockImplementation(real.rm);
  vi.mocked(writeFile).mockImplementation(real.writeFile);
  await rm(root, { recursive: true, force: true });
});

/** Creates the error Windows gives, as Node.js passes it on. */
function failure(code: string): Error {
  return Object.assign(new Error(`${code}: a problem with the file`), { code });
}

/** Makes reading files with a name fail a number of times, as while an antivirus holds them. */
function hold(name: string, times: number): void {
  vi.mocked(readFile).mockImplementation((async (file: string, how: BufferEncoding) => {
    if (path.basename(file) === name && times-- > 0) throw failure('EBUSY');
    return real.readFile(file, how);
  }) as typeof readFile);
}

describe('saving JSON files', () => {
  it('keeps the newest of several saves at once, whole', async () => {
    const file = path.join(root, 'progress.json');
    for (let round = 0; round < 20; round++) {
      // The older ones are much bigger, so they'd be done last.
      await Promise.all([0, 1, 2].map((n) => writeJson(file, { round, n, text: 'x'.repeat((2 - n) * 50_000) })));
      expect(await readJson(file)).toEqual({ round, n: 2, text: '' });
    }
    expect(await readdir(root)).toEqual(['progress.json']);
  });

  it('saves the data as it was when it was saved', async () => {
    const file = path.join(root, 'progress.json');
    const progress = { step: 1 };
    const saves = [writeJson(file, { step: 0 }), writeJson(file, progress)];
    progress.step = 2;
    await Promise.all(saves);
    expect(await readJson(file)).toEqual({ step: 1 });
  });

  it('counts every change made at once', async () => {
    const file = path.join(root, 'list.json');
    await Promise.all(Array.from({ length: 20 }, (_, n) => updateJson(file, (list) => [...((list as number[] | undefined) ?? []), n])));
    expect(await readJson(file)).toHaveLength(20);
  });

  it('leaves no temporary file behind when the disk is full', async () => {
    const file = path.join(root, 'progress.json');
    await writeJson(file, { step: 1 });
    vi.mocked(open).mockImplementation(async (...args) => {
      const handle = await real.open(...args);
      handle.writeFile = () => Promise.reject(failure('ENOSPC'));
      return handle;
    });
    await expect(writeJson(file, { step: 2 })).rejects.toThrow('ENOSPC');
    expect(await readdir(root)).toEqual(['progress.json']);
    expect(await readJson(file)).toEqual({ step: 1 });
  });

  it('waits for a file that another program holds, and never writes over one it couldn’t read', async () => {
    const file = path.join(root, 'list.json');
    await writeJson(file, ['a']);
    hold('list.json', 2);
    expect(await readJson(file)).toEqual(['a']);
    hold('list.json', Infinity);
    await expect(updateJson(file, () => ['b'])).rejects.toThrow('EBUSY');
    hold('list.json', 0);
    expect(await readJson(file)).toEqual(['a']);
    expect(await readJson(path.join(root, 'missing.json'))).toBeUndefined();
  });

  it('reads files with the mark that Notepad puts first', async () => {
    const file = path.join(root, 'progress.json');
    await writeFile(file, '\uFEFF{"step":1}');
    expect(await readJson(file)).toEqual({ step: 1 });
  });
});

describe('opening a lesson whose files another program holds', () => {
  it('waits, and never opens an older save instead of the newest', async () => {
    const lesson = readLesson(sample);
    await saveLessonFile(root, lesson);
    for (const index of [6, 7]) {
      const progress = newProgress(lesson, false, 'p1', '2026-12-30T10:00:00.000Z');
      progress.projects.p1 = { ...progress.projects.p1, index, reached: index };
      await saveProgress(root, lesson, progress);
    }
    for (const name of ['progress.json', 'lesson.json']) {
      hold(name, 2);
      expect((await openLessonPath(root)).progress?.projects.p1.index).toBe(7);
      hold(name, Infinity);
      await expect(openLessonPath(root)).rejects.toThrow(/couldn’t be read. Another program/);
    }
  });
});

describe('saving a lesson whose code another program holds', () => {
  it('waits for the file, whether it’s written or removed', async () => {
    const lesson = readLesson(sample);
    const { steps, finalProject } = lesson.projects[0];
    await saveLessonFile(root, lesson);
    const progress = newProgress(lesson, true, 'p1', '2026-12-30T10:00:00.000Z');
    /** Saves the learner at a step. */
    const save = (index: number) => {
      progress.projects.p1 = { ...jumpTo(progress.projects.p1, steps, index, ''), completedAt: undefined };
      return saveProgress(root, lesson, progress);
    };
    let times = 2;
    vi.mocked(writeFile).mockImplementation(async (...args) => (times-- > 0 ? Promise.reject(failure('EBUSY')) : real.writeFile(...args)));
    await save(steps.length);
    expect(await readFile(path.join(root, 'script.js'), 'utf8')).toBe(finalProject['script.js']);
    times = 2;
    vi.mocked(rm).mockImplementation(async (...args) => (times-- > 0 ? Promise.reject(failure('EPERM')) : real.rm(...args)));
    await save(0);
    expect(await readdir(root)).toEqual(['.learn-to-code']);
  });
});

describe('the cache', () => {
  it('remembers all lessons that are saved at once', async () => {
    const cache = new Cache(root);
    const lessons = [1, 2, 3, 4].map((n) => ({ ...readLesson(sample), id: `lesson-${n}`, source: { kind: 'sample' as const, name: `video-${n}` } }));
    await Promise.all(lessons.map((lesson) => cache.saveLesson(lesson)));
    for (const { id, source } of lessons) expect((await cache.latestLessonFor(`sample-${source.name}`))?.id).toBe(id);
  });

  it('takes “constructor” for a video ID like any other', async () => {
    const cache = new Cache(root);
    expect(await cache.latestLessonFor('constructor')).toBeUndefined();
    const lesson = { ...readLesson(sample), id: 'x', source: { kind: 'youtube' as const, videoId: 'constructor', url: '' } };
    await cache.saveLesson(lesson);
    expect((await cache.latestLessonFor('constructor'))?.id).toBe('x');
  });

  it('counts a file it can’t read as missing', async () => {
    const cache = new Cache(root);
    await cache.save('speech', 'video', { words: [] });
    vi.mocked(readFile).mockRejectedValue(failure('EIO'));
    expect(await cache.load('speech', 'video')).toBeUndefined();
    expect(await cache.loadLesson('x')).toBeUndefined();
    expect(await cache.latestLessonFor('video')).toBeUndefined();
  });
});
