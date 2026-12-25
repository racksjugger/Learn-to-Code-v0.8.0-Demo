import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LessonFileError, readLesson } from '../shared/lesson';
import { jumpTo, newProgress, recordHint, recordTry } from '../shared/progress';
import {
  checkDeletable,
  checkOwnFolder,
  copyTitle,
  createFolder,
  duplicateFolder,
  emptyFolder,
  generatedTitle,
  indexEntry,
  isUnstarted,
  openLessonPath,
  projectFolderNames,
  ProjectIndex,
  renameFolder,
  safeFolderName,
  saveLessonFile,
  saveProgress,
  withTitle,
  writeCode,
} from '../src/projects';
import { Cache } from '../src/store';
import concepts from '../fixtures/lessons/sample-concepts.json';
import sample from '../fixtures/lessons/sample-todo.json';

const T = '2026-11-24T10:00:00.000Z';
let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'ltc-test-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('folder names', () => {
  it('makes titles safe for Windows', () => {
    expect(safeFolderName('Stopwatch App')).toBe('Stopwatch App');
    expect(safeFolderName('What is <HTML>? A/B: "test"...')).toBe('What is HTML A B test');
    expect(safeFolderName('  .hidden  ')).toBe('hidden');
    expect(safeFolderName('CON')).toBe('CON project');
    expect(safeFolderName('???')).toBe('My Project');
    expect(safeFolderName('x'.repeat(100))).toHaveLength(60);
    // Long names are cut at a space, and a copy keeps its ending.
    expect(safeFolderName('My Very First To-Do List Project, With Local Storage, Dark Mode and Keyboard Shortcuts')).toBe('My Very First To-Do List Project, With Local Storage, Dark');
    expect(safeFolderName('JavaScript Basics: Language, Scripts, Variables and Clicks (copy 2)')).toBe('JavaScript Basics Language, Scripts, Variables and (copy 2)');
    expect(safeFolderName('Stopwatch App (copy)')).toBe('Stopwatch App (copy)');
  });

  it('gives mini lessons distinct subfolders', () => {
    expect(projectFolderNames(['Calculator', 'To-Do List', 'calculator'])).toEqual(['Calculator', 'To-Do List', 'calculator 2']);
  });

  it('never reuses an existing folder', async () => {
    const a = await createFolder(root, 'Stopwatch App');
    const b = await createFolder(root, 'Stopwatch App');
    expect([path.basename(a), path.basename(b)]).toEqual(['Stopwatch App', 'Stopwatch App 2']);
  });
});

describe('project folders and saved progress', () => {
  it('writes the code as it is at the learner’s step, and removes files that don’t exist yet', async () => {
    const lesson = readLesson(sample);
    const project = lesson.projects[0];
    const folder = await createFolder(root, lesson.title);
    await saveLessonFile(folder, lesson);
    const progress = newProgress(lesson, true, 'p1', T);
    const cssStep = project.steps.findIndex((s) => s.file === 'style.css');
    progress.projects.p1 = jumpTo(progress.projects.p1, project.steps, cssStep + 1, T);
    await saveProgress(folder, lesson, progress);
    expect(await readFile(path.join(folder, 'style.css'), 'utf8')).toBe(`${project.steps[cssStep].code}\n`);
    expect(await stat(path.join(folder, 'script.js')).catch(() => null)).toBeNull();

    progress.projects.p1 = jumpTo(progress.projects.p1, project.steps, project.steps.length, T);
    await saveProgress(folder, lesson, progress);
    expect(await readFile(path.join(folder, 'script.js'), 'utf8')).toBe(project.finalProject['script.js']);

    progress.projects.p1 = jumpTo(progress.projects.p1, project.steps, 0, T);
    await saveProgress(folder, lesson, progress);
    expect(await stat(path.join(folder, 'index.html')).catch(() => null)).toBeNull();
  });

  it('keeps step results and question settings through saving and reopening', async () => {
    const lesson = readLesson(concepts);
    const folder = await createFolder(root, lesson.title);
    await saveLessonFile(folder, lesson);
    const progress = newProgress(lesson, false, 'p1', T, { tries: 'unlimited', hints: false });
    progress.projects.p1 = recordTry(recordHint(jumpTo(progress.projects.p1, lesson.projects[0].steps, 9, T), 10), 10, false);
    await saveProgress(folder, lesson, progress);
    const opened = await openLessonPath(folder);
    expect(opened.progress).toMatchObject({ tries: 'unlimited', hints: false });
    expect(opened.progress!.projects.p1.results).toEqual({ 10: { tries: 1, wrong: 1, hints: 1 } });
    // At a question, the folder has the example code typed so far.
    expect(await readFile(path.join(folder, 'style.css'), 'utf8')).toContain('display: flex;');
  });

  it('reopens a folder at the saved step', async () => {
    const lesson = readLesson(sample);
    const folder = await createFolder(root, lesson.title);
    await saveLessonFile(folder, lesson);
    const progress = newProgress(lesson, false, 'p1', T);
    progress.projects.p1 = { ...progress.projects.p1, index: 7, reached: 7 };
    await saveProgress(folder, lesson, progress);
    const opened = await openLessonPath(folder);
    expect(opened.progress?.projects.p1.index).toBe(7);
    expect(opened.note).toBeUndefined();
    // Picking the lesson.json inside .learn-to-code means the same folder.
    expect((await openLessonPath(path.join(folder, '.learn-to-code', 'lesson.json'))).folder).toBe(folder);
  });

  it('opens from the start, with a note, when progress.json is missing or broken', async () => {
    const lesson = readLesson(sample);
    const folder = await createFolder(root, lesson.title);
    await saveLessonFile(folder, lesson);
    await writeFile(path.join(folder, '.learn-to-code', 'progress.json'), '{"schemaVersion":1,"lessonId":');
    const opened = await openLessonPath(folder);
    expect(opened.progress).toBeUndefined();
    expect(opened.note).toMatch(/starts from the beginning/);
  });

  it('goes back to the save before when a shutdown left progress.json full of zeros', async () => {
    const lesson = readLesson(sample);
    const folder = await createFolder(root, lesson.title);
    const file = path.join(folder, '.learn-to-code', 'progress.json');
    /** Saves the learner at step `index`. */
    const save = (index: number) => {
      const progress = newProgress(lesson, false, 'p1', T);
      progress.projects.p1 = { ...progress.projects.p1, index, reached: index };
      return saveProgress(folder, lesson, progress);
    };
    await saveLessonFile(folder, lesson);
    await save(6);
    await save(7);
    expect((await readdir(path.dirname(file))).sort()).toEqual(['lesson.json', 'progress.backup.json', 'progress.json']);
    await writeFile(file, Buffer.alloc((await stat(file)).size));
    const opened = await openLessonPath(folder);
    expect(opened.progress?.projects.p1.index).toBe(6);
    expect(opened.note).toBeUndefined();
    expect(await isUnstarted(folder)).toBe(false);
    // The next save doesn't put the zeros in the backup.
    await save(8);
    expect((await openLessonPath(folder)).progress?.projects.p1.index).toBe(8);
    await writeFile(file, '');
    expect((await openLessonPath(folder)).progress?.projects.p1.index).toBe(6);
  });

  it('shows plain messages for foreign, newer and damaged files', async () => {
    const write = async (name: string, data: string) => {
      const file = path.join(root, name);
      await writeFile(file, data);
      return file;
    };
    const message = (p: Promise<unknown>) => p.then(() => 'opened', (e: LessonFileError) => e.message);
    expect(await message(openLessonPath(await write('package.json', '{"name":"x"}')))).toBe('This isn’t a Learn to Code lesson.');
    expect(await message(openLessonPath(await write('newer.json', JSON.stringify({ ...sample, schemaVersion: 9 }))))).toBe('This lesson was made by a newer version of Learn to Code.');
    expect(await message(openLessonPath(await write('damaged.json', JSON.stringify({ ...sample, title: 5 }))))).toBe('This lesson file is damaged.');
    expect(await message(openLessonPath(await write('huge.json', JSON.stringify(sample).padEnd(5_000_001))))).toBe('This isn’t a Learn to Code lesson.');
    await mkdir(path.join(root, 'empty'));
    expect(await message(openLessonPath(path.join(root, 'empty')))).toBe('This folder isn’t a Learn to Code project.');
  });
});

describe('the project index (projects.json)', () => {
  it('lists known folders, finds new ones one level deep, drops missing ones, and keeps hidden ones hidden', async () => {
    const lesson = readLesson(sample);
    const index = new ProjectIndex(path.join(root, 'state', 'projects.json'));
    const projects = path.join(root, 'Learn to Code');
    const known = await createFolder(projects, 'Known');
    await saveLessonFile(known, lesson);
    await index.upsert(indexEntry(known, lesson, newProgress(lesson, false, 'p1', T)));
    const found = await createFolder(projects, 'Found');
    await saveLessonFile(found, lesson);
    await createFolder(projects, 'Not a lesson');

    const listed = await index.list(projects);
    expect(listed.map((e) => path.basename(e.path)).sort()).toEqual(['Found', 'Known']);
    expect(listed.find((e) => e.path === found)).toMatchObject({ status: 'active', step: 0, title: lesson.title, sourceKey: 'sample-sample-todo' });

    await index.hide(found);
    await rm(known, { recursive: true });
    const after = await index.list(projects);
    expect(after.map((e) => [path.basename(e.path), !!e.hidden])).toEqual([['Found', true]]);
  });

  it('drops a deleted folder from the index, unlike Remove from list', async () => {
    const lesson = readLesson(sample);
    const index = new ProjectIndex(path.join(root, 'state', 'projects.json'));
    const projects = path.join(root, 'Learn to Code');
    const a = await createFolder(projects, 'A');
    const b = await createFolder(projects, 'B');
    for (const f of [a, b]) {
      await saveLessonFile(f, lesson);
      await index.upsert(indexEntry(f, lesson, newProgress(lesson, false, 'p1', T)));
    }
    await index.remove(a.toUpperCase()); // paths compare the way Windows does
    expect(await index.find(a)).toBeUndefined();
    expect(await index.find(b)).toBeDefined();
  });

  it('marks a lesson completed when every project is finished', () => {
    const lesson = readLesson(sample);
    const progress = newProgress(lesson, true, 'p1', T);
    progress.projects.p1 = jumpTo(progress.projects.p1, lesson.projects[0].steps, lesson.projects[0].steps.length, T);
    expect(indexEntry('x', lesson, progress)).toMatchObject({ status: 'completed', completedAt: T, skipped: progress.projects.p1.skipped.length });
  });
});

describe('Delete and Start Over', () => {
  const refusal = (p: Promise<void>) => p.then(() => 'ok', (e: Error) => e.message);

  it('only deletes lesson folders, never the projects folder, the home folder, a folder holding them, or a drive', async () => {
    const lesson = readLesson(sample);
    const projects = path.join(root, 'Learn to Code');
    const folder = await createFolder(projects, 'Stopwatch App');
    await saveLessonFile(folder, lesson);
    expect(await refusal(checkDeletable(folder, projects))).toBe('ok');
    expect(await refusal(checkDeletable(await createFolder(projects, 'Not a lesson'), projects))).toMatch(/isn’t a Learn to Code project/);
    await saveLessonFile(projects, lesson); // even with a lesson.json in it
    expect(await refusal(checkDeletable(projects, projects))).toMatch(/holds all your lessons/);
    expect(await refusal(checkDeletable(root, projects))).toMatch(/holds all your lessons/);
    expect(await refusal(checkDeletable(os.homedir(), projects))).not.toBe('ok'); // holds the temp folder, so it holds `projects`
    expect(await refusal(checkDeletable(os.homedir(), path.join(path.parse(root).root, 'elsewhere')))).toMatch(/home folder/);
    expect(await refusal(checkDeletable(path.parse(root).root, projects))).toMatch(/whole drive/);
  });

  it('keeps lessons out of folders like Downloads, whatever Windows calls them', async () => {
    vi.spyOn(os, 'homedir').mockReturnValue(root);
    const folder = async (...parts: string[]) => (await mkdir(path.join(root, ...parts), { recursive: true }), path.join(root, ...parts));
    const projects = await folder('OneDrive', 'Документы', 'Learn to Code');
    for (const own of [['Downloads', 'Stopwatch'], ['OneDrive', 'Документы', 'Stopwatch'], ['OneDrive', 'Документы', 'Learn to Code', 'Stopwatch']]) await checkOwnFolder(await folder(...own), projects);
    for (const shared of [['Downloads'], ['OneDrive - School'], ['OneDrive - School', 'Bilder']]) await expect(checkOwnFolder(await folder(...shared), projects)).rejects.toThrow(/folder of its own/);
    await checkOwnFolder(await folder('Stopwatch'), root); // unless lessons are kept in the home folder
    await symlink(path.join(root, 'Downloads'), path.join(root, 'OneDrive', 'Документы', 'Link'), 'junction');
    await expect(checkOwnFolder(path.join(root, 'OneDrive', 'Документы', 'Link'), projects)).rejects.toThrow(/folder of its own/);
    vi.restoreAllMocks();
  });

  it('doesn’t save through links that lead out of a lesson’s folder', async () => {
    const lesson = readLesson(sample);
    const outside = await createFolder(root, 'Outside');
    await writeFile(path.join(outside, 'style.css'), 'mine');
    const progress = newProgress(lesson, false, 'p1', T);
    const at = async (make: (folder: string) => Promise<void>, name: string) => {
      const folder = await createFolder(root, name);
      await make(folder);
      return folder;
    };
    // The folder that the lesson's own data goes in.
    const data = await at((folder) => symlink(outside, path.join(folder, '.learn-to-code'), 'junction'), 'Data');
    await expect(saveLessonFile(data, lesson)).rejects.toThrow(/leads to another place/);
    await expect(saveProgress(data, lesson, progress)).rejects.toThrow(/leads to another place/);
    // A folder that its code goes in.
    const project = lesson.projects[0];
    const inCss = { ...project, files: [{ path: 'css/style.css', language: 'css' as const }], steps: [{ id: 1, type: 'new_file' as const, file: 'css/style.css', code: 'p {}', explanation: '' }] };
    const code = await at((folder) => symlink(outside, path.join(folder, 'css'), 'junction'), 'Code');
    for (const upto of [0, 1]) await expect(writeCode(code, inCss, upto)).rejects.toThrow(/leads to another place/); // deleting it, and writing it
    expect(await readdir(outside)).toEqual(['style.css']);
    expect(await readFile(path.join(outside, 'style.css'), 'utf8')).toBe('mine');
  });

  it('empties a finished folder and restarts the lesson at step 1 in the same folder', async () => {
    const lesson = readLesson(sample);
    const project = lesson.projects[0];
    const folder = await createFolder(root, lesson.title);
    await saveLessonFile(folder, lesson);
    const done = newProgress(lesson, false, 'p1', T);
    done.projects.p1 = jumpTo(done.projects.p1, project.steps, project.steps.length, T);
    await saveProgress(folder, lesson, done);
    await writeFile(path.join(folder, 'notes.txt'), 'my own file');

    const trashed: string[] = [];
    await emptyFolder(folder, async (target) => {
      trashed.push(path.basename(target));
      await rm(target, { recursive: true });
    });
    expect(trashed.sort()).toEqual(['.learn-to-code', 'index.html', 'notes.txt', 'script.js', 'style.css']);

    await saveLessonFile(folder, lesson);
    await saveProgress(folder, lesson, newProgress(lesson, false, 'p1', T));
    const opened = await openLessonPath(folder);
    expect(opened.progress?.projects.p1.index).toBe(0);
    expect(indexEntry(folder, lesson, opened.progress)).toMatchObject({ status: 'active', step: 0 });
    expect(await stat(path.join(folder, 'script.js')).catch(() => null)).toBeNull();
  });
});

describe('Rename and Duplicate', () => {
  /** Makes a lesson folder of the sample, 7 steps in, with a file of the learner's own. */
  async function started(projects: string, title: string) {
    const lesson = readLesson(sample);
    const folder = await createFolder(projects, title);
    await saveLessonFile(folder, lesson);
    const progress = newProgress(lesson, false, 'p1', T);
    progress.projects.p1 = jumpTo(progress.projects.p1, lesson.projects[0].steps, 7, T);
    await saveProgress(folder, lesson, progress);
    await writeFile(path.join(folder, 'notes.txt'), 'my own file');
    return { lesson, folder, progress };
  }

  it('renames a folder to match the new name, skipping names that are taken', async () => {
    const projects = path.join(root, 'Learn to Code');
    const { folder } = await started(projects, 'Stopwatch App');
    await createFolder(projects, 'My Timer'); // taken
    const renamed = await renameFolder(folder, 'My Timer: v2?');
    expect(renamed).toEqual({ folder: path.join(projects, 'My Timer v2') });
    expect(await readFile(path.join(renamed.folder, 'notes.txt'), 'utf8')).toBe('my own file');
    const taken = await renameFolder(renamed.folder, 'My Timer');
    expect(taken.folder).toBe(path.join(projects, 'My Timer 2'));
    expect(await renameFolder(taken.folder, 'My Timer')).toEqual({ folder: taken.folder }); // already named that way
    expect((await renameFolder(taken.folder, 'my timer 2')).folder).toBe(path.join(projects, 'my timer 2')); // capitals only
  });

  it('keeps the folder where it was, with the reason, when it can’t be renamed', async () => {
    const missing = path.join(root, 'Gone');
    const result = await renameFolder(missing, 'New Name');
    expect(result.folder).toBe(missing);
    expect(result.error).toBeTruthy();
  });

  it('names copies "(copy)", then "(copy 2)", and a copy of a copy the same way', () => {
    expect(copyTitle('Stopwatch App', ['Stopwatch App'])).toBe('Stopwatch App (copy)');
    expect(copyTitle('Stopwatch App', ['Stopwatch App', 'stopwatch app (COPY)'])).toBe('Stopwatch App (copy 2)');
    expect(copyTitle('Stopwatch App (copy)', ['Stopwatch App', 'Stopwatch App (copy)', 'Stopwatch App (copy 2)'])).toBe('Stopwatch App (copy 3)');
  });

  it('duplicates the whole folder with progress, or only the lesson without, which Start can then use', async () => {
    const projects = path.join(root, 'Learn to Code');
    const { lesson, folder, progress } = await started(projects, 'Stopwatch App');
    const copy = { ...lesson, title: 'Stopwatch App (copy)' };

    const exact = await duplicateFolder(folder, projects, copy, true);
    expect(path.basename(exact)).toBe('Stopwatch App (copy)');
    expect((await readdir(exact)).sort()).toEqual((await readdir(folder)).sort());
    const opened = await openLessonPath(exact);
    expect(opened.lesson.title).toBe('Stopwatch App (copy)');
    expect(opened.progress).toEqual(progress);
    expect(await isUnstarted(exact)).toBe(false);

    const fresh = await duplicateFolder(folder, projects, copy, false);
    expect(path.basename(fresh)).toBe('Stopwatch App (copy) 2');
    expect(await readdir(fresh)).toEqual(['.learn-to-code']);
    expect((await openLessonPath(fresh)).progress).toBeUndefined();
    expect(indexEntry(fresh, copy, undefined)).toMatchObject({ status: 'active', step: 0, title: 'Stopwatch App (copy)' });
    expect(await isUnstarted(fresh)).toBe(true);
    expect(await isUnstarted(folder)).toBe(false);
    // The original is untouched.
    expect((await openLessonPath(folder)).lesson.title).toBe(lesson.title);
  });
});

describe('Home cards', () => {
  it('say when skipping is on, also for lessons listed before version 6', async () => {
    const lesson = readLesson(sample);
    const index = new ProjectIndex(path.join(root, 'state', 'projects.json'));
    const projects = path.join(root, 'Learn to Code');
    for (const skipping of [true, false]) {
      const folder = await createFolder(projects, skipping ? 'With skips' : 'Without');
      await saveLessonFile(folder, lesson);
      const progress = newProgress(lesson, skipping, 'p1', T);
      await saveProgress(folder, lesson, progress);
      expect(indexEntry(folder, lesson, progress).skipping).toBe(skipping);
      const { skipping: _new, ...before } = indexEntry(folder, lesson, progress);
      await index.upsert(before);
    }
    const skips = async () => Object.fromEntries((await index.list(projects)).map((e) => [path.basename(e.path), e.skipping]));
    expect(await skips()).toEqual({ 'With skips': true, Without: false });
    // It's kept in the index from then on.
    await rm(path.join(projects, 'With skips', '.learn-to-code', 'progress.json'));
    expect(await skips()).toEqual({ 'With skips': true, Without: false });
  });

  it('remember the generated name of a renamed lesson and of a copy', () => {
    const lesson = { ...readLesson(sample), title: 'To-Do List' };
    const renamed = withTitle(lesson, 'My List', generatedTitle(lesson, { title: 'To-Do List' }));
    expect(renamed).toMatchObject({ title: 'My List', originalTitle: 'To-Do List' });
    expect(indexEntry('x', renamed, undefined).originalTitle).toBe('To-Do List');
    const again = withTitle(renamed, 'My Better List', generatedTitle(renamed, { title: 'My Better List' }));
    expect(again).toMatchObject({ title: 'My Better List', originalTitle: 'To-Do List' });
    expect(withTitle(again, generatedTitle(again), generatedTitle(again))).toEqual(lesson); // back to the start
    expect(readLesson(JSON.parse(JSON.stringify(renamed))).originalTitle).toBe('To-Do List'); // kept in lesson.json
  });

  it('find the generated name of a lesson renamed before version 6', () => {
    const lesson = readLesson(sample);
    const old = { ...lesson, title: 'My List' };
    expect(generatedTitle(old, { title: 'To-Do List' })).toBe('To-Do List'); // the cache's copy
    expect(generatedTitle(old)).toBe(lesson.projects[0].title);
    const several = { ...old, projects: [...lesson.projects, { ...lesson.projects[0], id: 'p2' }] };
    expect(generatedTitle(several)).toBe('My List'); // nothing better is known
  });
});

describe('cache v2', () => {
  it('keys lessons by id and finds the newest one for a source, including v1 lessons under their video ID', async () => {
    const cache = new Cache(root);
    const v1 = { ...structuredClone(sample), videoId: 'z0E22a4tR2A', url: 'https://www.youtube.com/watch?v=z0E22a4tR2A' };
    await mkdir(path.join(root, 'lessons'), { recursive: true });
    await writeFile(path.join(root, 'lessons', `${Buffer.from('z0E22a4tR2A').toString('hex')}.json`), JSON.stringify(v1));
    expect((await cache.latestLessonFor('z0E22a4tR2A'))?.id).toBe('z0E22a4tR2A');
    const newer = { ...readLesson(v1), id: 'z0E22a4tR2A-abc' };
    await cache.saveLesson(newer);
    expect((await cache.latestLessonFor('z0E22a4tR2A'))?.id).toBe('z0E22a4tR2A-abc');
    expect(await cache.latestLessonFor('other')).toBeUndefined();
  });

  it('reopens a saved lesson only for the same lesson request', async () => {
    const cache = new Cache(root);
    const lesson = { ...readLesson(sample), source: { kind: 'youtube' as const, videoId: 'z0E22a4tR2A', url: 'https://www.youtube.com/watch?v=z0E22a4tR2A' } };
    await cache.saveLesson({ ...lesson, id: 'plain' });
    await cache.saveLesson({ ...lesson, id: 'no-css', request: 'skip the css' });
    const found = async (request?: string) => (await cache.latestLessonFor('z0E22a4tR2A', request))?.id;
    expect(await found()).toBe('plain');
    expect(await found('skip the css')).toBe('no-css');
    expect(await found('make it short')).toBeUndefined();
  });
});
