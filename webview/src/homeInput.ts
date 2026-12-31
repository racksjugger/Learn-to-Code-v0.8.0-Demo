// Small parsers for Home's typed inputs, kept apart from React so they can be tested.

/** Cards shown per page in Continue Lesson and Completed Projects. */
export const PAGE_SIZE = 5;

/** Returns how many pages `count` cards fill, at least 1. */
export function pageCount(count: number, size = PAGE_SIZE): number {
  return Math.max(1, Math.ceil(count / size));
}

/** Turns a typed page number into a page index (0-based), or undefined unless it's a whole number from 1 to `pages`. */
export function parsePage(text: string, pages: number): number | undefined {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n >= 1 && n <= pages ? n - 1 : undefined;
}

/** Turns the tries box's text into a number of tries (a whole number from 1 to 99), or undefined. */
export function parseTries(text: string): number | undefined {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n >= 1 && n <= 99 ? n : undefined;
}

/** Turns the minimum confidence box's text into a minimum: null for empty or "off", a whole number 1–100, else undefined. */
export function parseMinimum(text: string): number | null | undefined {
  const t = text.trim().replace(/\s*%$/, '');
  if (!t || /^off$/i.test(t)) return null;
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n >= 1 && n <= 100 ? n : undefined;
}

/** Returns which of `count` items an arrow key, Home or End goes to from item `at` (-1: none yet), round and round; undefined for other keys. */
export function nextIndex(key: string, at: number, count: number): number | undefined {
  if (!count) return undefined;
  if (key === 'ArrowDown' || key === 'ArrowRight') return (at + 1) % count;
  if (key === 'ArrowUp' || key === 'ArrowLeft') return at <= 0 ? count - 1 : at - 1;
  return key === 'Home' ? 0 : key === 'End' ? count - 1 : undefined;
}

/** Moves focus among the buttons of a menu or list with the arrow keys, Home and End. */
export function moveFocus(e: { key: string; preventDefault(): void; currentTarget: HTMLElement }): void {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')];
  const to = nextIndex(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
  if (to === undefined) return;
  e.preventDefault();
  items[to].focus();
}

/** Says whether nothing has the focus anymore, for example because the button that had it is gone or turned off. */
export function lostFocus(): boolean {
  const e = document.activeElement;
  return !e || e === document.body || e.matches(':disabled');
}
