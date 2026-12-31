// Reading and writing JSON files safely: progress, lessons, the index of lessons and the cache.
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const turns = new Map<string, Promise<unknown>>(); // the last work on each file, by its path in small letters

/** Does work on a file once earlier work on it is done, so that two saves at once can't mix, or land in the wrong order. */
function inTurn<T>(file: string, work: () => Promise<T>): Promise<T> {
  const id = path.resolve(file).toLowerCase();
  const mine = (turns.get(id) ?? Promise.resolve()).then(work);
  const done = mine.then(
    () => undefined,
    () => undefined,
  );
  turns.set(id, done);
  void done.then(() => turns.get(id) === done && turns.delete(id));
  return mine;
}

/** Does something with a file, and tries again for a second while another program (an antivirus, OneDrive) holds it. */
export async function patiently<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (e) {
      if (!isHeld(e) || attempt === 5) throw e;
      await new Promise((r) => setTimeout(r, 100 * attempt));
    }
  }
}

/** Says whether an error means that Windows doesn't let us at a file, mostly because another program holds it. */
function isHeld(e: unknown): boolean {
  return ['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');
}

/** Turns data into the text of a JSON file. */
function toText(data: unknown): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

/** Parses JSON text, returning undefined if there is none or it isn't valid JSON. */
function parse(text: string | undefined): unknown {
  try {
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Writes a file through a temporary one so a crash never leaves half a file, and only replaces the old one once the new
 * one is really on the disk: without that, a sudden shutdown can leave a file full of zeros.
 */
async function replaceFile(file: string, text: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const handle = await open(tmp, 'w');
    try {
      await handle.writeFile(text);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await patiently(() => rename(tmp, file));
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => undefined);
    if (!isHeld(e)) throw e;
    await writeFile(file, text); // last resort: write in place
  }
}

/** Writes JSON safely, after any other save of the same file that's still going. */
export async function writeJson(file: string, data: unknown): Promise<void> {
  const text = toText(data); // as it is now, not as it is once it's this save's turn
  await inTurn(file, () => replaceFile(file, text));
}

/**
 * Changes what's in a JSON file (undefined if it's missing or damaged) and returns what's in it then. Nothing else can
 * change it in between, and if it can't be read at all, nothing is written over it.
 */
export async function updateJson<T>(file: string, change: (data: unknown) => T | Promise<T>): Promise<T> {
  return inTurn(file, async () => {
    const before = await readText(file);
    const data = await change(parse(before));
    const text = toText(data);
    if (text !== before) await replaceFile(file, text);
    return data;
  });
}

/** Reads a text file (without the mark that some programs put first), returning undefined if it's missing. Throws if it can't be read. */
export async function readText(file: string): Promise<string | undefined> {
  try {
    return (await patiently(() => readFile(file, 'utf8'))).replace(/^\uFEFF/, '');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

/** Reads and parses a JSON file, returning undefined if it's missing or isn't valid JSON. Throws if it can't be read. */
export async function readJson(file: string): Promise<unknown> {
  return parse(await readText(file));
}
