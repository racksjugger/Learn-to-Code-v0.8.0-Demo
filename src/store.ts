// The private cache in VS Code's globalStorage: video details and captions, Whisper speech, code
// read off the screen, and lessons by lesson id. Transcripts and frames never go into project folders.
import path from 'node:path';
import { readLesson, sourceKey, type Lesson } from '../shared/lesson';
import { readJson, writeJson } from './fsutil';

type Kind = 'sources' | 'speech' | 'screen' | 'lessons';

/** Caches everything gathered for a video by its source key, and lessons by id, so nothing is downloaded or written twice. */
export class Cache {
  /** Creates a cache that keeps its files under `dir`. */
  constructor(readonly dir: string) {}

  /** Returns cached data of one kind for a source key, or undefined. */
  async load<T>(kind: Exclude<Kind, 'lessons'>, key: string): Promise<T | undefined> {
    return (await readJson(this.file(kind, key))) as T | undefined;
  }

  /** Saves data of one kind for a source key. */
  async save(kind: Exclude<Kind, 'lessons'>, key: string, data: unknown): Promise<void> {
    await writeJson(this.file(kind, key), data);
  }

  /** Returns a saved lesson by id (migrating version 1), or undefined if it's missing or doesn't validate. */
  async loadLesson(id: string): Promise<Lesson | undefined> {
    const json = await readJson(this.file('lessons', id));
    try {
      return json === undefined ? undefined : readLesson(json);
    } catch {
      return undefined;
    }
  }

  /** Saves a lesson under its id and remembers it as the newest lesson for its source. */
  async saveLesson(lesson: Lesson): Promise<void> {
    await writeJson(this.file('lessons', lesson.id), lesson);
    const index = await this.lessonIndex();
    const key = sourceKey(lesson.source);
    index[key] = [...(index[key] ?? []).filter((id) => id !== lesson.id), lesson.id];
    await writeJson(path.join(this.dir, 'lessons', 'by-source.json'), index);
  }

  /** Returns the newest lesson saved for a source key with the same lesson request (none by default), including version-1 lessons saved under their video ID. */
  async latestLessonFor(key: string, request = ''): Promise<Lesson | undefined> {
    const ids = [key, ...((await this.lessonIndex())[key] ?? [])];
    for (const id of ids.reverse()) {
      const lesson = await this.loadLesson(id);
      if (lesson && sourceKey(lesson.source) === key && (lesson.request ?? '') === request) return lesson;
    }
    return undefined;
  }

  /** Reads a small JSON file kept at the top of the cache (e.g. learned speeds), or undefined. */
  async loadMeta<T>(name: string): Promise<T | undefined> {
    return (await readJson(path.join(this.dir, `${name}.json`))) as T | undefined;
  }

  /** Writes a small JSON file at the top of the cache. */
  async saveMeta(name: string, data: unknown): Promise<void> {
    await writeJson(path.join(this.dir, `${name}.json`), data);
  }

  /** Returns the lesson ids saved for each source key. */
  private async lessonIndex(): Promise<Record<string, string[]>> {
    return ((await readJson(path.join(this.dir, 'lessons', 'by-source.json'))) as Record<string, string[]> | undefined) ?? {};
  }

  /** Returns a cache file; hex-encoded because video IDs are case-sensitive and Windows file names aren't. */
  private file(kind: Kind, key: string): string {
    return path.join(this.dir, kind, `${Buffer.from(key).toString('hex')}.json`);
  }
}
