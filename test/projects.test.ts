import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LessonFileError, readLesson, SAFE_FOLDER } from '../shared/lesson';
import { jumpTo, newProgress, passStep, recordHint, recordTry, type Progress, type ProjectProgress } from '../shared/progress';
import { run } from '../src/proc';
import {
  checkDeletable,
  checkOwnFolder,
  copyTitle,
  createFolder,
  documentsFolder,
  duplicateFolder,
  emptyFolder,
  generatedTitle,
  indexEntry,
  isUnstarted,
  openLessonPath,
  projectFolderNames,
  ProjectIndex,
  projectsRoot,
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

vi.mock('../src/proc', async (original) => ({ ...(await original<typeof import('../src/proc')>()), run: vi.fn() }));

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

  it('keeps names whole that end in an emoji, or start with a word Windows reserves', () => {
    // Half an emoji can't be in a folder's name, and a lesson can only be opened again when its mini lessons' folders are safe.
    expect(safeFolderName(`${'x'.repeat(59)}😀 and more`)).toBe('x'.repeat(59));
    expect(safeFolderName(`${'😀'.repeat(40)} (copy 3)`)).toBe(`${'😀'.repeat(25)} (copy 3)`);
    for (const title of ['Aux.js in 5 minutes', 'Con. artist game', 'nul', `${'x'.repeat(59)}😀`]) expect(safeFolderName(title)).toMatch(SAFE_FOLDER);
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

describe('the projects folder', () => {
  it('follows Documents, also when its name has letters that `reg` can’t print', async () => {
    const documents = path.join(root, 'N’Ko ߒߞߏ');
    await mkdir(documents);
    /** Answers like `reg`: what it prints has other letters than the file it writes. */
    const reg = async (_cmd: string, args: string[], { cwd }: { cwd?: string }) => {
      const text = `\uFEFFWindows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Shell Folders]\r\n"AppData"="C:\\\\x"\r\n"Personal"="${documents.replaceAll('\\', '\\\\')}"\r\n`;
      if (args[0] === 'export') await writeFile(path.join(cwd!, args[2]), text, 'utf16le');
      return { code: 0, stdout: `    Personal    REG_SZ    ${documents.replace(/[^ -~]/g, '?')}`, stderr: '' };
    };
    vi.mocked(run).mockImplementation(reg as unknown as typeof run);
    expect(await documentsFolder()).toBe(documents);
    expect(await projectsRoot('')).toBe(path.join(documents, 'Learn to Code'));
    vi.mocked(run).mockRejectedValue(new Error('reg is turned off'));
    expect(await documentsFolder()).toBe(path.join(os.homedir(), 'Documents'));
  });

  it('is the same wherever VS Code is started, when the setting isn’t a full path', async () => {
    expect(await projectsRoot(' ~/Lessons ')).toBe(path.join(os.homedir(), 'Lessons'));
    expect(await projectsRoot('Lessons')).toBe(path.join(os.homedir(), 'Lessons'));
    expect(await projectsRoot(root)).toBe(root);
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

    progress.projects.p1 = jumpTo(progress.projects.p1, project.steps, 0, T);
    await saveProgress(folder, lesson, progress);
    expect(await stat(path.join(folder, 'index.html')).catch(() => null)).toBeNull();
  });

  it('keeps all the code of a finished project, also when the learner goes back to a step they skipped', async () => {
    const lesson = readLesson(sample);
    const { steps, finalProject } = lesson.projects[0];
    const folder = await createFolder(root, lesson.title);
    const progress = newProgress(lesson, true, 'p1', T);
    progress.projects.p1 = jumpTo(progress.projects.p1, steps, steps.length, T);
    for (const index of [steps.length, 0, 3]) {
      progress.projects.p1 = jumpTo(progress.projects.p1, steps, index, T);
      await saveProgress(folder, lesson, progress);
      for (const [file, code] of Object.entries(finalProject)) expect(await readFile(path.join(folder, file), 'utf8')).toBe(code);
    }
  });

  it('makes the folder again, whole, when it was renamed in Explorer while the lesson is open', async () => {
    const one = readLesson(sample);
    const lesson = { ...one, projects: ['p1', 'p2'].map((id) => ({ ...one.projects[0], id, folder: id })) };
    const folder = await createFolder(root, 'To-Do List');
    await saveLessonFile(folder, lesson);
    const progress = newProgress(lesson, true, 'p1', T);
    /** Goes to step `index` of a project and saves. */
    const goTo = (id: string, index: number) => {
      progress.currentProject = id;
      progress.projects[id] = jumpTo(progress.projects[id] ?? progress.projects.p1, lesson.projects[0].steps, index, T);
      return saveProgress(folder, lesson, progress);
    };
    await goTo('p1', 3);
    await goTo('p2', 3);
    await rename(folder, path.join(root, 'My list'));
    await goTo('p2', 9);
    const listed = await new ProjectIndex(path.join(root, 'projects.json')).list(root);
    expect(listed.map((e) => [path.basename(e.path), e.step]).sort()).toEqual([['My list', 6], ['To-Do List', 12]]);
    expect((await openLessonPath(folder)).progress?.projects.p2.index).toBe(9);
    expect(await readdir(path.join(folder, 'p1'))).toContain('index.html'); // the other mini lesson's code too
  });

  it('marks a PowerShell script with accents as UTF-8, which Windows PowerShell needs', async () => {
    const lesson = structuredClone(readLesson(sample));
    const steps = [{ id: 1, type: 'new_file' as const, file: 'a.ps1', code: 'Write-Host "é"', explanation: '' }, { id: 2, type: 'new_file' as const, file: 'b.ps1', code: 'Write-Host "e"', explanation: '' }];
    const project = { ...lesson.projects[0], files: steps.map((s) => ({ path: s.file, language: 'powershell' })), steps };
    const folder = await createFolder(root, 'PowerShell');
    await writeCode(folder, project, 2);
    expect(await readFile(path.join(folder, 'a.ps1'), 'utf8')).toBe('\uFEFFWrite-Host "é"\n');
    expect(await readFile(path.join(folder, 'b.ps1'), 'utf8')).toBe('Write-Host "e"\n');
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
    await writeFile(file, '{}');
    expect((await openLessonPath(folder)).progress?.projects.p1.index).toBe(6);
    // Nor anything else that isn't progress.
    await save(9);
    await writeFile(file, '');
    expect((await openLessonPath(folder)).progress?.projects.p1.index).toBe(6);
  });

  it('makes sense of a progress.json that was changed by hand', async () => {
    const lesson = readLesson(sample);
    const { steps } = lesson.projects[0];
    const folder = await createFolder(root, lesson.title);
    await saveLessonFile(folder, lesson);
    /** Opens the lesson with changes to its saved progress. */
    const open = async (changes: Partial<ProjectProgress>) => {
      const progress = newProgress(lesson, true, 'p1', T);
      const saved = { ...progress, projects: { p1: { ...progress.projects.p1, ...changes }, other: { ...progress.projects.p1, skipped: [1, 2] } } };
      await writeFile(path.join(folder, '.learn-to-code', 'progress.json'), `\uFEFF${JSON.stringify(saved)}`);
      return (await openLessonPath(folder)).progress!;
    };
    const past = (await open({ index: 500, reached: 2 })).projects.p1;
    expect([past.index, past.reached]).toEqual([steps.length - 1, steps.length - 1]);
    expect(passStep(past, steps, T).completedAt).toBe(T); // the lesson can be finished
    expect((await open({ index: 500, reached: 500, completedAt: T })).projects.p1.index).toBe(steps.length);
    const code = steps.findIndex((s) => s.type !== 'explain');
    const skipped = await open({ index: code + 1, reached: code + 1, skipped: [steps[code].id, steps[code].id, 999] });
    expect(skipped.projects.p1.skipped).toEqual([steps[code].id]);
    expect(indexEntry(folder, lesson, skipped).skipped).toBe(1);
  });

  it('takes a progress.json that no lesson could have for a broken one', async () => {
    const lesson = readLesson(sample);
    const folder = await createFolder(root, lesson.title);
    const progress = newProgress(lesson, true, 'p1', T);
    progress.projects.p1 = jumpTo(progress.projects.p1, lesson.projects[0].steps, 6, T);
    for (let saves = 0; saves < 2; saves++) await saveProgress(folder, lesson, progress); // the second one makes the backup
    const huge = JSON.stringify({ ...progress, currentProject: 'x' }).padEnd(5_000_001);
    const wrong = JSON.stringify({ ...progress, projects: { p1: { ...progress.projects.p1, skipped: Array(200_000).fill('x') } } });
    for (const text of [huge, wrong]) {
      await writeFile(path.join(folder, '.learn-to-code', 'progress.json'), text);
      expect((await openLessonPath(folder)).progress).toEqual(progress);
    }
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

  it('keeps what changes while it looks through the folders', async () => {
    const lesson = readLesson(sample);
    const file = path.join(root, 'state', 'projects.json');
    const index = new ProjectIndex(file);
    const projects = path.join(root, 'Learn to Code');
    const [finished, hidden, deleted, ...others] = ['Finished', 'Hidden', 'Deleted', 'X', 'Y', 'Z', '1', '2', '3', '4', '5', '6'].map((name) => path.join(projects, name));
    const progress = newProgress(lesson, true, 'p1', T);
    /** Saves progress as the controller does. */
    const save = (folder: string, at: Progress) => saveProgress(folder, lesson, at).then(() => index.upsert(indexEntry(folder, lesson, at)));
    for (const folder of [finished, hidden, deleted]) await save(folder, progress);
    for (const folder of others) await saveLessonFile(folder, lesson);

    const home = index.list(projects); // finds the others, which takes a while
    const { steps } = lesson.projects[0];
    const done = { ...progress, projects: { p1: jumpTo(progress.projects.p1, steps, steps.length, T) } };
    await Promise.all([save(finished, done), index.hide(hidden), rm(deleted, { recursive: true }).then(() => index.remove(deleted))]);
    expect((await home).map((e) => e.path)).toEqual(expect.arrayContaining(others));
    const after = new Map((await index.list(projects)).map((e) => [e.path, e]));
    expect(after.get(finished)?.status).toBe('completed');
    expect(after.get(hidden)?.hidden).toBe(true);
    expect([...after.keys()].sort()).toEqual([finished, hidden, ...others].sort());
  });

  it('shows what was saved elsewhere: by another window, or on another PC that shares the folder', async () => {
    const lesson = readLesson(sample);
    const { steps } = lesson.projects[0];
    const projects = path.join(root, 'Learn to Code');
    const here = new ProjectIndex(path.join(root, 'here.json'));
    const folder = await createFolder(projects, lesson.title);
    const hidden = await createFolder(projects, 'Hidden');
    /** Saves a lesson at a step, without telling the index. */
    const save = async (at: string, index: number) => {
      const progress = newProgress(lesson, true, 'p1', T);
      progress.projects.p1 = jumpTo(progress.projects.p1, steps, index, T);
      await saveProgress(at, lesson, progress);
    };
    const home = async () => (await here.list(projects)).filter((e) => !e.hidden).map((e) => [e.status, e.step, e.title]);
    for (const f of [folder, hidden]) await save(f, 3);
    expect(await home()).toHaveLength(2);
    await here.hide(hidden);
    expect(await home()).toEqual([['active', 3, lesson.title]]);
    for (const f of [folder, hidden]) await save(f, steps.length);
    expect(await home()).toEqual([['completed', steps.length, lesson.title]]);
    await saveLessonFile(folder, { ...lesson, title: 'My list' });
    expect(await home()).toEqual([['completed', steps.length, 'My list']]);
  });

  it('remembers lessons on a drive that isn’t there, without showing them', async () => {
    const lesson = readLesson(sample);
    const index = new ProjectIndex(path.join(root, 'projects.json'));
    const drive = [...'QWXYZVUTS'].map((letter) => `${letter}:\\`).find((d) => !existsSync(d))!;
    const stick = path.join(drive, 'Lessons', 'On a stick');
    const gone = path.join(root, 'Gone');
    for (const folder of [stick, gone]) await index.upsert(indexEntry(folder, lesson, undefined));
    expect(await index.list(root)).toEqual([]);
    expect(await index.find(stick)).toBeDefined();
    expect(await index.find(gone)).toBeUndefined();
  });

  it('opens Home whatever is wrong with projects.json', async () => {
    const lesson = readLesson(sample);
    const folder = path.join(root, 'lessons', 'To-Do');
    await saveLessonFile(folder, lesson);
    const file = path.join(root, 'projects.json');
    for (const broken of ['{"a":', '{}', 'null', JSON.stringify([null, 5, { path: folder }, { ...indexEntry(folder, lesson, undefined), lastOpenedAt: 5 }])]) {
      await writeFile(file, broken);
      expect((await new ProjectIndex(file).list(path.dirname(folder))).map((e) => e.path)).toEqual([folder]);
    }
    const unsaved = new ProjectIndex(path.join(file, 'projects.json')); // in a file, so it can't be saved, as on a full disk
    expect((await unsaved.list(path.dirname(folder))).map((e) => e.path)).toEqual([folder]);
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

  it('stores a lesson’s languages, and reads them once for entries saved before version 9', async () => {
    const lesson = readLesson(concepts);
    const file = path.join(root, 'state', 'projects.json');
    const index = new ProjectIndex(file);
    const projects = path.join(root, 'Learn to Code');
    const folder = await createFolder(projects, 'Flexbox');
    await saveLessonFile(folder, lesson);
    const entry = indexEntry(folder, lesson, newProgress(lesson, false, 'p1', T));
    expect(entry.languages).toEqual(['css', 'html']);
    const { languages: _languages, ...old } = entry;
    const broken = await createFolder(projects, 'Broken');
    await saveLessonFile(broken, { ...lesson, projects: [] });
    await index.upsert(old);
    await index.upsert({ ...old, path: broken });
    expect((await index.list(projects)).map((e) => [path.basename(e.path), e.languages]).sort()).toEqual([['Broken', []], ['Flexbox', ['css', 'html']]]);
    // They're in the index from then on.
    expect(JSON.parse(await readFile(file, 'utf8')).every((e: { languages?: string[] }) => Array.isArray(e.languages))).toBe(true);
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

  it('can try again when Windows refuses one of the files', async () => {
    const lesson = readLesson(sample);
    const { steps } = lesson.projects[0];
    const folder = await createFolder(root, lesson.title);
    const progress = newProgress(lesson, true, 'p1', T);
    progress.projects.p1 = jumpTo(progress.projects.p1, steps, steps.length, T);
    await saveProgress(folder, lesson, progress);
    let open = 'style.css';
    const trash = async (target: string) => {
      if (path.basename(target) === open) throw new Error('It’s open in another program.');
      await rm(target, { recursive: true });
    };
    await expect(emptyFolder(folder, trash)).rejects.toThrow('open in another program');
    await checkDeletable(folder, root);
    expect(await new ProjectIndex(path.join(root, 'projects.json')).list(root)).toHaveLength(1);
    open = '';
    await emptyFolder(folder, trash);
    expect(await readdir(folder)).toEqual([]);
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
    // It's in the index from then on.
    const saved = JSON.parse(await readFile(path.join(root, 'state', 'projects.json'), 'utf8'));
    expect(saved.map((e: { skipping: boolean }) => e.skipping).sort()).toEqual([false, true]);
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
