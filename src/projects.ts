// Project folders: Documents\Learn to Code\<lesson>\ holds the code up to your current step, and
// .learn-to-code\ holds lesson.json and progress.json. Also the index of known folders, and "Open lesson…".
import { cp, lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { LessonFileError, parseLessonText, SAFE_PATH, sourceKey, type Lesson, type Project } from '../shared/lesson';
import type { LessonCard } from '../shared/messages';
import { lessonComplete, overallStep, type Progress } from '../shared/progress';
import { replay } from '../shared/replay';
import { mainHtmlFile } from '../shared/visible';
import { readJson, writeJson } from './fsutil';
import { run } from './proc';

export const DATA_DIR = '.learn-to-code';
const PROGRESS_FILE = 'progress.json';
const PROGRESS_BACKUP = 'progress.backup.json'; // the save before the newest one, read when that one is damaged
const MAX_LESSON_BYTES = 5_000_000; // a lesson for a 90-minute video takes about 120,000

const StepResultSchema = z.object({ tries: z.number().int().min(0), wrong: z.number().int().min(0), hints: z.number().int().min(0), shown: z.boolean().optional() });

const ProjectProgressSchema = z.object({
  index: z.number().int().min(0),
  reached: z.number().int().min(0),
  skipped: z.array(z.number().int()),
  checks: z.number().min(0),
  mistakes: z.number().min(0),
  activeSeconds: z.number().min(0),
  startedAt: z.string(),
  lastOpenedAt: z.string(),
  completedAt: z.string().optional(),
  results: z.record(z.string(), StepResultSchema).optional(),
});

export const ProgressSchema = z.object({
  schemaVersion: z.literal(1),
  lessonId: z.string(),
  skipping: z.boolean(),
  tries: z.union([z.number().int().min(1).max(99), z.literal('unlimited')]).optional(),
  hints: z.boolean().optional(),
  currentProject: z.string(),
  projects: z.record(z.string(), ProjectProgressSchema),
});

/** Returns the user's Documents folder (following a OneDrive move on Windows), or ~/Documents. */
export async function documentsFolder(): Promise<string> {
  if (process.platform === 'win32') {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders';
    const out = await run('reg', ['query', key, '/v', 'Personal'], { notFound: '' }).catch(() => undefined);
    const found = /Personal\s+REG_\w+\s+(.+)/.exec(out?.stdout ?? '')?.[1]?.trim();
    if (found && (await exists(found))) return found; // `reg` spells names that aren't in plain English letters wrong
  }
  return path.join(os.homedir(), 'Documents');
}

/** Returns the folder new projects go in: the learnToCode.projectsFolder setting, or Documents\Learn to Code. */
export async function projectsRoot(setting: string | undefined): Promise<string> {
  return setting?.trim() ? path.resolve(setting.trim()) : path.join(await documentsFolder(), 'Learn to Code');
}

/**
 * Turns a lesson title into a folder name that's safe on Windows (no reserved characters or names, no trailing dot):
 * at most 60 characters, cut at a space when it can be, and keeping a copy's "(copy)" ending.
 */
export function safeFolderName(title: string): string {
  const whole = title
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const ending = / \(copy(?: \d+)?\)$/.exec(whole)?.[0] ?? '';
  const room = 60 - ending.length;
  let base = whole.slice(0, whole.length - ending.length);
  if (base.length > room) {
    const space = base.slice(0, room + 1).lastIndexOf(' ');
    base = base.slice(0, space >= room / 2 ? space : room);
  }
  let name = `${base.replace(/[. ]+$/, '')}${ending}`.replace(/^[. ]+|[. ]+$/g, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) name = `${name} project`;
  return name || 'My Project';
}

/** Picks distinct, safe subfolder names for mini lessons ("Calculator", "Calculator 2"…). */
export function projectFolderNames(titles: string[]): string[] {
  const used = new Set<string>();
  return titles.map((title) => {
    const base = safeFolderName(title);
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} ${i}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** Creates a new folder under `root` named after the lesson ("Name", "Name 2"…), never reusing an existing one. */
export async function createFolder(root: string, title: string): Promise<string> {
  await mkdir(root, { recursive: true });
  const base = safeFolderName(title);
  for (let i = 1; ; i++) {
    const folder = path.join(root, i === 1 ? base : `${base} ${i}`);
    try {
      await mkdir(folder); // not recursive, so it fails if the folder exists
      return folder;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

/**
 * Renames a lesson folder to match a new name ("Name 2" when that one is taken) and returns where it is now.
 * When Windows refuses (a file in it is open elsewhere, OneDrive is syncing), it stays put and `error` says why.
 */
export async function renameFolder(folder: string, title: string): Promise<{ folder: string; error?: string }> {
  const parent = path.dirname(folder);
  const base = safeFolderName(title);
  for (let i = 1; i < 1000; i++) {
    const target = path.join(parent, i === 1 ? base : `${base} ${i}`);
    if (path.resolve(target) === path.resolve(folder)) return { folder }; // already named that way
    if (key(target) !== key(folder) && (await exists(target))) continue; // taken (a change of capitals only is still a rename)
    try {
      await rename(folder, target);
      return { folder: target };
    } catch (e) {
      return { folder, error: (e as Error).message };
    }
  }
  return { folder, error: 'No free folder name was found.' };
}

/**
 * Returns the name a lesson was generated with: the one kept when it was renamed or copied, or,
 * for lessons renamed before version 6, the name in `saved` (the cache's copy) or of its only project.
 */
export function generatedTitle(lesson: Lesson, saved?: Pick<Lesson, 'title'>): string {
  return lesson.originalTitle ?? saved?.title ?? (lesson.projects.length === 1 ? lesson.projects[0].title : lesson.title);
}

/** Gives a lesson a new name, keeping the generated one (as `originalTitle`) while the two differ. */
export function withTitle(lesson: Lesson, title: string, generated: string): Lesson {
  const { originalTitle: _old, ...rest } = lesson;
  return title === generated ? { ...rest, title } : { ...rest, title, originalTitle: generated };
}

/** Returns the name of a lesson's copy: "Name (copy)", or "Name (copy 2)" and so on when that's taken. */
export function copyTitle(title: string, taken: string[]): string {
  const base = title.replace(/ \(copy(?: \d+)?\)$/, '');
  const used = new Set(taken.map((t) => t.toLowerCase()));
  for (let i = 1; ; i++) {
    const name = `${base} (copy${i === 1 ? '' : ` ${i}`})`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/**
 * Duplicate: copies a lesson folder into a new folder under `root`, named after `lesson` (the
 * copy's lesson, with its new name). With progress, the whole folder is copied; without, only the lesson.
 */
export async function duplicateFolder(source: string, root: string, lesson: Lesson, withProgress: boolean): Promise<string> {
  const target = await createFolder(root, lesson.title);
  try {
    if (withProgress) await cp(source, target, { recursive: true });
    await saveLessonFile(target, lesson);
  } catch (e) {
    await rm(target, { recursive: true, force: true }).catch(() => undefined); // only the new, unfinished copy
    throw e;
  }
  return target;
}

/** Returns true for a folder that holds only its lesson and no progress (a duplicate without progress), so Start can use it. */
export async function isUnstarted(folder: string): Promise<boolean> {
  const names = await readdir(folder).catch(() => []);
  if (names.length !== 1 || names[0] !== DATA_DIR) return false;
  const data = await readdir(path.join(folder, DATA_DIR)).catch(() => [PROGRESS_FILE]);
  return !data.includes(PROGRESS_FILE) && !data.includes(PROGRESS_BACKUP);
}

/** Saves lesson.json into a project folder. */
export async function saveLessonFile(folder: string, lesson: Lesson): Promise<void> {
  const file = path.join(folder, DATA_DIR, 'lesson.json');
  await checkNoLinks(folder, file);
  await writeJson(file, lesson);
}

/**
 * Saves progress.json, keeping the save before it as a backup, and writes the current project's
 * code as it stands at the learner's step.
 */
export async function saveProgress(folder: string, lesson: Lesson, progress: Progress): Promise<void> {
  const file = path.join(folder, DATA_DIR, PROGRESS_FILE);
  await checkNoLinks(folder, file);
  const before = await readJson(file);
  if (before !== undefined) await writeJson(path.join(folder, DATA_DIR, PROGRESS_BACKUP), before).catch(() => undefined); // a damaged save never replaces the backup
  await writeJson(file, progress);
  const project = lesson.projects.find((p) => p.id === progress.currentProject);
  const at = project && progress.projects[project.id];
  if (project && at) await writeCode(folder, project, at.index);
}

/**
 * Throws if a file in a lesson's folder, or a folder on the way to it, is a link to another place: in a lesson from
 * someone else, saving would change files there.
 */
async function checkNoLinks(folder: string, file: string): Promise<void> {
  let at = folder;
  for (const part of path.relative(folder, file).split(path.sep)) {
    at = path.join(at, part);
    if ((await lstat(at).catch(() => undefined))?.isSymbolicLink()) throw new Error(`“${at}” leads to another place, so nothing was saved there.`);
  }
}

/** Returns the folder a project's code goes in: the lesson folder, or its subfolder for mini lessons. */
export function projectFolder(folder: string, project: Project): string {
  return project.folder ? path.join(folder, project.folder) : folder;
}

/** Writes a project's files as they are after `upto` steps, and removes lesson files that don't exist yet at that step. */
export async function writeCode(folder: string, project: Project, upto: number): Promise<void> {
  const base = projectFolder(folder, project);
  const files = replay(project.steps, upto);
  for (const { path: file } of project.files) {
    if (!SAFE_PATH.test(file)) throw new Error(`Refusing to write the unsafe path “${file}”.`);
    const target = path.join(base, ...file.split('/'));
    await checkNoLinks(folder, target);
    const lines = files.get(file);
    if (lines) {
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, `${lines.join('\n')}\n`);
    } else await rm(target, { force: true });
  }
}

export type Opened = { lesson: Lesson; folder?: string; progress?: Progress; note?: string };

/**
 * Opens a project folder or a lesson.json, with these checks: not a lesson, newer version,
 * damaged, steps that don't replay (all LessonFileError), then a missing or broken progress.json (a note).
 */
export async function openLessonPath(target: string): Promise<Opened> {
  let folder: string | undefined;
  let file = target;
  const info = await stat(target);
  if (info.isDirectory()) {
    folder = target;
    file = path.join(target, DATA_DIR, 'lesson.json');
  } else if (path.basename(path.dirname(target)).toLowerCase() === DATA_DIR) {
    folder = path.dirname(path.dirname(target));
  }
  let text: string;
  try {
    if ((await stat(file)).size > MAX_LESSON_BYTES) throw new Error('It’s much bigger than lessons are.');
    text = await readFile(file, 'utf8');
  } catch (e) {
    throw new LessonFileError('foreign', folder && file !== target ? 'This folder isn’t a Learn to Code project.' : 'This isn’t a Learn to Code lesson.', (e as Error).message);
  }
  const lesson = parseLessonText(text);
  if (!folder) return { lesson };
  const progress = await readProgress(folder, lesson);
  if (progress) return { lesson, folder, progress };
  return { lesson, folder, note: 'Your saved progress couldn’t be read, so the lesson starts from the beginning.' };
}

/**
 * Reads a folder's progress.json, or its backup when that's missing or broken, returning
 * undefined if neither can be used or they belong to another lesson.
 */
export async function readProgress(folder: string, lesson: Lesson): Promise<Progress | undefined> {
  for (const name of [PROGRESS_FILE, PROGRESS_BACKUP]) {
    const parsed = ProgressSchema.safeParse(await readJson(path.join(folder, DATA_DIR, name)));
    if (!parsed.success || parsed.data.lessonId !== lesson.id) continue;
    const progress = parsed.data;
    if (!lesson.projects.some((p) => p.id === progress.currentProject)) progress.currentProject = lesson.projects[0].id;
    for (const project of lesson.projects) {
      const p = progress.projects[project.id];
      if (p) p.index = Math.min(p.index, project.steps.length);
    }
    return progress;
  }
  return undefined;
}

/** Throws unless `folder` is safe to delete or empty: it's a lesson's own, and holds `.learn-to-code\lesson.json`. */
export async function checkDeletable(folder: string, root: string): Promise<void> {
  await checkOwnFolder(folder, root);
  if (!(await exists(path.join(folder, DATA_DIR, 'lesson.json')))) throw new Error('This folder isn’t a Learn to Code project, so nothing was deleted.');
}

/**
 * Throws if a folder is for more than one lesson: a drive, the projects folder, the home folder, one that contains either
 * of them, or one like Desktop, Downloads or OneDrive\Documents. A lesson there (say, unzipped in the wrong place) would
 * write over other files, and Start Over and Delete would move all of them to the Recycle Bin.
 */
export async function checkOwnFolder(folder: string, root: string): Promise<void> {
  const [own, all, home] = await Promise.all([folder, root, os.homedir()].map(async (p) => key(await realpath(p).catch(() => p)))); // where links lead
  const holds = (other: string) => other === own || other.startsWith(own.endsWith(path.sep) ? own : own + path.sep);
  if (path.parse(own).root === own) throw new Error('This is a whole drive, not a lesson’s folder.');
  if (holds(all)) throw new Error('This folder holds all your lessons, so it can’t be the folder of one.');
  if (holds(home)) throw new Error('This is your home folder, not a lesson’s folder.');
  // Windows's own folders have other names in other languages, so anything right inside the home folder or OneDrive counts.
  const parent = path.dirname(own);
  const inOneDrive = path.dirname(parent) === home && path.basename(parent).startsWith('onedrive');
  if ((parent === home || inOneDrive) && parent !== all) {
    throw new Error(`A lesson can’t be kept right in “${path.basename(folder)}”, among other files. Move it into a folder of its own first.`);
  }
}

/** Moves everything inside a folder away through `trash` (the Recycle Bin), keeping the folder itself. */
export async function emptyFolder(folder: string, trash: (target: string) => Promise<void>): Promise<void> {
  for (const name of await readdir(folder)) await trash(path.join(folder, name));
}

export type IndexEntry = LessonCard & { lessonId: string; sourceKey: string; hidden?: boolean };

/** Summarizes a folder's lesson and progress as an index entry for Home. */
export function indexEntry(folder: string, lesson: Lesson, progress: Progress | undefined): IndexEntry {
  const done = progress ? lesson.projects.filter((p) => progress.projects[p.id]?.completedAt) : [];
  const { step, steps } = progress ? overallStep(lesson, progress) : { step: 0, steps: lesson.projects.reduce((n, p) => n + p.steps.length, 0) };
  const complete = !!progress && lessonComplete(lesson, progress);
  const times = progress ? Object.values(progress.projects) : [];
  const latest = (pick: (t: (typeof times)[number]) => string | undefined) => times.map(pick).filter(Boolean).sort().pop();
  return {
    path: folder,
    lessonId: lesson.id,
    sourceKey: sourceKey(lesson.source),
    title: lesson.title,
    kind: lesson.kind,
    channel: lesson.channel,
    status: complete ? 'completed' : 'active',
    step,
    steps,
    skipped: times.reduce((n, t) => n + t.skipped.length, 0),
    projectsDone: done.length,
    projectsTotal: lesson.projects.length,
    skipping: !!progress?.skipping,
    ...(lesson.originalTitle ? { originalTitle: lesson.originalTitle } : {}),
    lastOpenedAt: latest((t) => t.lastOpenedAt) ?? new Date(0).toISOString(),
    completedAt: complete ? latest((t) => t.completedAt) : undefined,
    hasHtml: lesson.projects.some((p) => !!mainHtmlFile(p.files)),
  };
}

/** The list of known project folders (projects.json in globalStorage), topped up by scanning the projects folder. */
export class ProjectIndex {
  /** Creates an index stored in `file`. */
  constructor(private readonly file: string) {}

  /** Returns every known folder that still exists, adding lesson folders found one level under `root`, newest first. */
  async list(root: string): Promise<IndexEntry[]> {
    const entries = await this.read();
    const known = new Set(entries.map((e) => key(e.path)));
    const kept: IndexEntry[] = [];
    for (const entry of entries) {
      if (!(await exists(path.join(entry.path, DATA_DIR, 'lesson.json')))) continue;
      // Entries saved before version 6 don't say whether skipping is on, so their progress is read once.
      kept.push(entry.skipping === undefined ? { ...entry, skipping: await readSkipping(entry.path) } : entry);
    }
    for (const dir of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      const folder = path.join(root, dir.name);
      if (!dir.isDirectory() || known.has(key(folder))) continue;
      const opened = await openLessonPath(folder).catch(() => undefined);
      if (opened) kept.push(indexEntry(folder, opened.lesson, opened.progress));
    }
    if (kept.length !== entries.length || kept.some((e, i) => e !== entries[i])) await this.write(kept);
    return kept.sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
  }

  /** Adds or replaces the entry for a folder. */
  async upsert(entry: IndexEntry): Promise<void> {
    const entries = (await this.read()).filter((e) => key(e.path) !== key(entry.path));
    await this.write([...entries, entry]);
  }

  /** Hides a folder from Home without touching the folder itself (so a later scan doesn't bring it back). */
  async hide(folder: string): Promise<void> {
    const entries = await this.read();
    const entry = entries.find((e) => key(e.path) === key(folder));
    if (entry) entry.hidden = true;
    await this.write(entries);
  }

  /** Drops a folder from the index (after it's deleted), so Home stops listing it. */
  async remove(folder: string): Promise<void> {
    await this.write((await this.read()).filter((e) => key(e.path) !== key(folder)));
  }

  /** Returns the entry for a folder, if it's in the index. */
  async find(folder: string): Promise<IndexEntry | undefined> {
    return (await this.read()).find((e) => key(e.path) === key(folder));
  }

  /** Reads projects.json, or an empty list. */
  private async read(): Promise<IndexEntry[]> {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      return Array.isArray(data) ? (data as IndexEntry[]).filter((e) => typeof e?.path === 'string') : [];
    } catch {
      return [];
    }
  }

  /** Writes projects.json. */
  private async write(entries: IndexEntry[]): Promise<void> {
    await writeJson(this.file, entries);
  }
}

/** Returns true if a folder's saved progress was started with Enable skipping. */
async function readSkipping(folder: string): Promise<boolean> {
  const parsed = ProgressSchema.safeParse(await readJson(path.join(folder, DATA_DIR, PROGRESS_FILE)));
  return parsed.success && parsed.data.skipping;
}

/** Compares folder paths the way Windows does: case-insensitively. */
function key(folder: string): string {
  const resolved = path.resolve(folder);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Returns true if a path exists. */
async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false,
  );
}

