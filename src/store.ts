// The private cache in VS Code's globalStorage: video details and captions, Whisper speech, code
// read off the screen, and lessons by lesson id. Transcripts and frames never go into project folders.
import path from 'node:path';
import { readLesson, sourceKey, type Lesson } from '../shared/lesson';
import { readJson, updateJson, writeJson } from './fsutil';

type Kind = 'sources' | 'speech' | 'screen' | 'lessons';

/**
 * Caches everything gathered for a video by its source key, and lessons by id, so nothing is downloaded or written twice.
 * A file that can't be read counts as missing, because all of it can be made again.
 */
export class Cache {
  /** Creates a cache that keeps its files under `dir`. */
  constructor(readonly dir: string) {}

  /** Returns cached data of one kind for a source key, or undefined. */
  async load<T>(kind: Exclude<Kind, 'lessons'>, key: string): Promise<T | undefined> {
    return (await readJson(this.file(kind, key)).catch(() => undefined)) as T | undefined;
  }

  /** Saves data of one kind for a source key. */
  async save(kind: Exclude<Kind, 'lessons'>, key: string, data: unknown): Promise<void> {
    await writeJson(this.file(kind, key), data);
  }

  /** Returns a saved lesson by id (migrating version 1), or undefined if it's missing or doesn't validate. */
  async loadLesson(id: string): Promise<Lesson | undefined> {
    try {
      const json = await readJson(this.file('lessons', id));
      return json === undefined ? undefined : readLesson(json);
    } catch {
      return undefined;
    }
  }

  /** Saves a lesson under its id and remembers it as the newest lesson for its source. */
  async saveLesson(lesson: Lesson): Promise<void> {
    await writeJson(this.file('lessons', lesson.id), lesson);
    const key = sourceKey(lesson.source);
    await updateJson(this.indexFile, (data) => {
      const ids = savedLessons(data);
      ids.set(key, [...(ids.get(key) ?? []).filter((id) => id !== lesson.id), lesson.id]);
      return Object.fromEntries(ids);
    });
  }

  /** Returns the newest lesson saved for a source key with the same lesson request (none by default), including version-1 lessons saved under their video ID. */
  async latestLessonFor(key: string, request = ''): Promise<Lesson | undefined> {
    const saved = savedLessons(await readJson(this.indexFile).catch(() => undefined));
    const ids = [key, ...(saved.get(key) ?? [])];
    for (const id of ids.reverse()) {
      const lesson = await this.loadLesson(id);
      if (lesson && sourceKey(lesson.source) === key && (lesson.request ?? '') === request) return lesson;
    }
    return undefined;
  }

  /** Reads a small JSON file kept at the top of the cache (e.g. learned speeds), or undefined. */
  async loadMeta<T>(name: string): Promise<T | undefined> {
    return (await readJson(path.join(this.dir, `${name}.json`)).catch(() => undefined)) as T | undefined;
  }

  /** Writes a small JSON file at the top of the cache. */
  async saveMeta(name: string, data: unknown): Promise<void> {
    await writeJson(path.join(this.dir, `${name}.json`), data);
  }

  /** The file with the ids of the lessons saved for each source key. */
  private get indexFile(): string {
    return path.join(this.dir, 'lessons', 'by-source.json');
  }

  /** Returns a cache file; hex-encoded because video IDs are case-sensitive and Windows file names aren't. */
  private file(kind: Kind, key: string): string {
    return path.join(this.dir, kind, `${Buffer.from(key).toString('hex')}.json`);
  }
}

/** Reads what by-source.json holds: a map, because “constructor” is a source key like any other (it has 11 letters, as video IDs do). */
function savedLessons(data: unknown): Map<string, string[]> {
  return new Map(Object.entries(data ?? {}).filter(([, ids]) => Array.isArray(ids)));
}
