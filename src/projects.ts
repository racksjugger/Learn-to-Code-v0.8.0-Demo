// Project folders: Documents\Learn to Code\<lesson>\ holds the code up to your current step, and
// .learn-to-code\ holds lesson.json and progress.json. Also the index of known folders, and "Open lesson…".
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { lessonLanguages } from '../shared/languages';
import { LessonFileError, parseLessonText, SAFE_PATH, sourceKey, type Lesson, type Project } from '../shared/lesson';
import type { LessonCard } from '../shared/messages';
import { lessonComplete, overallStep, type Progress } from '../shared/progress';
import { replay } from '../shared/replay';
import { mainHtmlFile } from '../shared/visible';
import { patiently, readJson, readText, updateJson, writeJson } from './fsutil';
import { run } from './proc';

export const DATA_DIR = '.learn-to-code';
const PROGRESS_FILE = 'progress.json';
const PROGRESS_BACKUP = 'progress.backup.json'; // the save before the newest one, read when that one is damaged
const MAX_BYTES = 5_000_000; // a lesson for a 90-minute video takes about 120,000, and its progress less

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
  const found = process.platform === 'win32' ? await registeredDocuments().catch(() => undefined) : undefined;
  return found && (await exists(found)) ? found : path.join(os.homedir(), 'Documents');
}

/**
 * Reads from the registry where Documents is. Through a file, because in what `reg` prints, letters that Windows's old
 * code page doesn't have are replaced by others, and the lessons would go into a second folder.
 */
async function registeredDocuments(): Promise<string | undefined> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'learn-to-code-'));
  try {
    await run('reg', ['export', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Shell Folders', 'folders.reg'], { cwd: dir, notFound: '' });
    const text = await readFile(path.join(dir, 'folders.reg'), 'utf16le');
    return /^"Personal"="(.+)"\r?$/m.exec(text)?.[1].replace(/\\(.)/g, '$1');
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Returns the folder new projects go in: the learnToCode.projectsFolder setting, or Documents\Learn to Code. "~" and
 * folders that aren't full paths start at the home folder, not at the one VS Code happened to be started in.
 */
export async function projectsRoot(setting: string | undefined): Promise<string> {
  const chosen = setting?.trim().replace(/^~(?=[\\/]|$)/, '.');
  return chosen ? path.resolve(os.homedir(), chosen) : path.join(await documentsFolder(), 'Learn to Code');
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
  base = base.replace(/\p{Cs}/gu, ''); // half of an emoji, left by the cut: Windows can't have it in a name
  const name = `${base.replace(/[. ]+$/, '')}${ending}`.replace(/^[. ]+|[. ]+$/g, '');
  return name.replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '$1 project') || 'My Project';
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
 * code as it stands at the learner's step: all of it once the project is finished, also after going back to a step.
 */
export async function saveProgress(folder: string, lesson: Lesson, progress: Progress): Promise<void> {
  const file = path.join(folder, DATA_DIR, PROGRESS_FILE);
  await checkNoLinks(folder, file);
  const before = progressIn(await readJson(file).catch(() => undefined), lesson);
  if (before) await writeJson(path.join(folder, DATA_DIR, PROGRESS_BACKUP), before).catch(() => undefined); // a damaged save never replaces the backup
  // If the folder was renamed, moved or deleted while the lesson is open, saving makes it again, whole, so that it opens.
  const again = !(await hasLesson(folder));
  if (again) await saveLessonFile(folder, lesson);
  await writeJson(file, progress);
  for (const project of lesson.projects) {
    const at = progress.projects[project.id];
    if (at && (again || project.id === progress.currentProject)) await writeCode(folder, project, at.completedAt ? project.steps.length : at.index);
  }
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
      const text = `${lines.join('\n')}\n`;
      // Without this mark, Windows PowerShell reads a script in an old code page, and accents come out wrong.
      const mark = /\.psm?1$/i.test(file) && /[^\x00-\x7f]/.test(text) ? '\uFEFF' : '';
      await patiently(() => writeFile(target, mark + text));
    } else await patiently(() => rm(target, { force: true }));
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
  const unreadable = (e: Error) => new LessonFileError('unreadable', 'This lesson’s files couldn’t be read. Another program or OneDrive may be busy with them, so try again in a moment.', e.message);
  let text: string;
  try {
    if ((await stat(file)).size > MAX_BYTES) throw new Error('It’s much bigger than lessons are.');
    text = (await readText(file)) ?? '';
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    if (code && code !== 'ENOENT') throw unreadable(e as Error);
    throw new LessonFileError('foreign', folder && file !== target ? 'This folder isn’t a Learn to Code project.' : 'This isn’t a Learn to Code lesson.', message);
  }
  const lesson = parseLessonText(text);
  if (!folder) return { lesson };
  const progress = await readProgress(folder, lesson).catch((e: Error) => {
    throw unreadable(e);
  });
  if (progress) return { lesson, folder, progress };
  return { lesson, folder, note: 'Your saved progress couldn’t be read, so the lesson starts from the beginning.' };
}

/** Returns what a progress file holds, unless it's broken or belongs to another lesson. */
function progressIn(json: unknown, lesson: Lesson): Progress | undefined {
  return ProgressSchema.validate(json) && json.lessonId === lesson.id ? ProgressSchema.parse(json) : undefined;
}

/**
 * Reads a folder's progress.json, or its backup when that's missing or broken, returning
 * undefined if neither can be used or they belong to another lesson. Throws if a file can't be read: another program may
 * hold it, and an older save in its place would lose steps.
 */
export async function readProgress(folder: string, lesson: Lesson): Promise<Progress | undefined> {
  for (const name of [PROGRESS_FILE, PROGRESS_BACKUP]) {
    const file = path.join(folder, DATA_DIR, name);
    const size = await stat(file).then((s) => s.size, () => 0);
    const progress = size > MAX_BYTES ? undefined : progressIn(await readJson(file), lesson);
    if (!progress) continue;
    if (!lesson.projects.some((p) => p.id === progress.currentProject)) progress.currentProject = lesson.projects[0].id;
    for (const { id, steps } of lesson.projects) {
      const p = progress.projects[id];
      if (!p) continue;
      // A file changed by hand can say what can't be: past the end but not finished (and then it never would be), or
      // steps skipped that the lesson doesn't have.
      p.index = Math.min(p.index, p.completedAt ? steps.length : steps.length - 1);
      p.reached = Math.min(Math.max(p.reached, p.index), steps.length);
      const skipped = new Set(p.skipped);
      p.skipped = steps.slice(0, p.reached).map((s) => s.id).filter((step) => skipped.has(step));
    }
    return progress;
  }
  return undefined;
}

/** Throws unless `folder` is safe to delete or empty: it's a lesson's own, and holds `.learn-to-code\lesson.json`. */
export async function checkDeletable(folder: string, root: string): Promise<void> {
  await checkOwnFolder(folder, root);
  if (!(await hasLesson(folder))) throw new Error('This folder isn’t a Learn to Code project, so nothing was deleted.');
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

/**
 * Moves everything inside a folder away through `trash` (the Recycle Bin), keeping the folder itself. The lesson goes
 * last: when Windows refuses one of the other files, it's still on Home, and the learner can try again.
 */
export async function emptyFolder(folder: string, trash: (target: string) => Promise<void>): Promise<void> {
  const isLesson = (name: string) => Number(name.toLowerCase() === DATA_DIR);
  for (const name of (await readdir(folder)).sort((a, b) => isLesson(a) - isLesson(b))) await trash(path.join(folder, name));
}

// saved: when the files that the entry was read from were saved
export type IndexEntry = LessonCard & { lessonId: string; sourceKey: string; hidden?: boolean; saved?: string };

/** Summarizes a folder's lesson and progress as an index entry for Home. */
export function indexEntry(folder: string, lesson: Lesson, progress: Progress | undefined): IndexEntry {
  const done = progress ? lesson.projects.filter((p) => progress.projects[p.id]?.completedAt) : [];
  const { step, steps } = progress ? overallStep(lesson, progress) : { step: 0, steps: lesson.projects.reduce((n, p) => n + p.steps.length, 0) };
  const complete = !!progress && lessonComplete(lesson, progress);
  const times = progress ? lesson.projects.flatMap((p) => progress.projects[p.id] ?? []) : [];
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
    languages: lessonLanguages(lesson),
    lastOpenedAt: latest((t) => t.lastOpenedAt) ?? new Date(0).toISOString(),
    completedAt: complete ? latest((t) => t.completedAt) : undefined,
    hasHtml: lesson.projects.some((p) => !!mainHtmlFile(p.files)),
  };
}

/** The list of known project folders (projects.json in globalStorage), topped up by scanning the projects folder. */
export class ProjectIndex {
  /** Creates an index stored in `file`. */
  constructor(private readonly file: string) {}

  /**
   * Returns every known folder that still exists, adding lesson folders found one level under `root`, newest first.
   * Folders on a drive that isn't there now (a USB stick, a network folder) stay in the index, but aren't returned.
   */
  async list(root: string): Promise<IndexEntry[]> {
    const entries = entriesIn(await readJson(this.file).catch(() => undefined));
    const drive = (entry: IndexEntry) => path.parse(path.resolve(entry.path)).root;
    const away = new Set<string>(); // drives that aren't there
    const gone = new Set<string>(); // folders that aren't there, by key
    const newer = new Map<string, IndexEntry>(); // by the text of the entry that they replace
    for (const entry of entries) {
      if (away.has(drive(entry))) continue;
      const saved = await savedAt(entry.path);
      if (!saved) {
        if (await exists(drive(entry))) gone.add(key(entry.path));
        else away.add(drive(entry));
      } else if (saved !== entry.saved) {
        // Saved since, maybe by another window or on another PC that shares the folder through OneDrive. Entries from before
        // version 9 don't have everything a card shows, so a lesson that can't be read gets the rest here.
        const read = await readEntry(entry.path);
        const lastOpenedAt = [entry.lastOpenedAt, read?.lastOpenedAt ?? ''].sort()[1];
        newer.set(JSON.stringify(entry), read ? { ...read, hidden: entry.hidden, lastOpenedAt } : { ...entry, skipping: !!entry.skipping, languages: entry.languages ?? [] });
      }
    }
    const known = new Set(entries.map((e) => key(e.path)));
    const found: IndexEntry[] = [];
    for (const dir of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      const folder = path.join(root, dir.name);
      if (!dir.isDirectory() || known.has(key(folder))) continue;
      const entry = await readEntry(folder);
      if (entry) found.push(entry);
    }
    // Reading the folders takes a while, so what was found changes the list as it is by now: a lesson may have been saved,
    // hidden or deleted meanwhile.
    const update = async (now: IndexEntry[]) => {
      const kept: IndexEntry[] = [];
      for (const e of now) if (!gone.has(key(e.path)) || (await hasLesson(e.path))) kept.push(newer.get(JSON.stringify(e)) ?? e);
      const listed = new Set(kept.map((e) => key(e.path)));
      for (const e of found) if (!listed.has(key(e.path)) && (await hasLesson(e.path))) kept.push(e);
      return kept;
    };
    const all = await this.change(update).catch(() => update(entries)); // Home opens even when the index can't be saved
    return all.filter((e) => !away.has(drive(e))).sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
  }

  /** Adds or replaces the entry for a folder. */
  async upsert(entry: IndexEntry): Promise<void> {
    await this.change((now) => [...now.filter((e) => key(e.path) !== key(entry.path)), entry]);
  }

  /** Hides a folder from Home without touching the folder itself (so a later scan doesn't bring it back). */
  async hide(folder: string): Promise<void> {
    await this.change((now) => now.map((e) => (key(e.path) === key(folder) ? { ...e, hidden: true } : e)));
  }

  /** Drops a folder from the index (after it's deleted), so Home stops listing it. */
  async remove(folder: string): Promise<void> {
    await this.change((now) => now.filter((e) => key(e.path) !== key(folder)));
  }

  /** Returns the entry for a folder, if it's in the index. */
  async find(folder: string): Promise<IndexEntry | undefined> {
    return entriesIn(await readJson(this.file)).find((e) => key(e.path) === key(folder));
  }

  /** Changes the list that's in projects.json at that moment, so that changes made at the same time all count, and returns the new one. */
  private change(work: (now: IndexEntry[]) => IndexEntry[] | Promise<IndexEntry[]>): Promise<IndexEntry[]> {
    return updateJson(this.file, (data) => work(entriesIn(data)));
  }
}

/** Returns the entries in projects.json, without broken ones, which would keep Home from opening; a scan finds their folders again. */
function entriesIn(data: unknown): IndexEntry[] {
  return Array.isArray(data) ? data.filter((e) => [e?.path, e?.title, e?.lastOpenedAt].every((v) => typeof v === 'string')) : [];
}

/** Reads the index entry of a lesson folder, or undefined if there's no lesson in it that can be opened. */
async function readEntry(folder: string): Promise<IndexEntry | undefined> {
  const saved = await savedAt(folder); // before reading, so that a save in between is noticed the next time
  const opened = saved ? await openLessonPath(folder).catch(() => undefined) : undefined;
  return opened && { ...indexEntry(folder, opened.lesson, opened.progress), saved };
}

/** Says when a folder's lesson.json and progress.json were saved, or returns undefined if it doesn't hold a lesson. */
async function savedAt(folder: string): Promise<string | undefined> {
  const [lesson, progress] = await Promise.all(['lesson.json', PROGRESS_FILE].map((name) => stat(path.join(folder, DATA_DIR, name)).then((s) => s.mtimeMs, () => 0)));
  return lesson ? `${lesson} ${progress}` : undefined;
}

/** Compares folder paths the way Windows does: case-insensitively. */
function key(folder: string): string {
  const resolved = path.resolve(folder);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Returns true if a folder holds a lesson. */
function hasLesson(folder: string): Promise<boolean> {
  return exists(path.join(folder, DATA_DIR, 'lesson.json'));
}

/** Returns true if a path exists. */
async function exists(p: string): Promise<boolean> {
  return stat(p).then(
    () => true,
    () => false,
  );
}

