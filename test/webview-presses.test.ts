import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { onePressEach } from '../webview/src/presses';

/** A stand-in for something on the page, which finds itself or what it's in by a selector's first matching part. */
const element = (...kinds: string[]) => {
  const e = { closest: (selector: string) => (selector.split(', ').some((s) => kinds.includes(s)) ? e : null) };
  return e;
};

describe('one press, one thing', () => {
  const page = new EventTarget();
  let undo = () => {};
  beforeEach(() => void (undo = onePressEach(page)));
  afterEach(() => undo());

  /** Sends an event as if it came from an element, and says whether it was let through. */
  const send = (type: string, target: unknown, more: object) => {
    const e = new Event(type, { cancelable: true });
    Object.defineProperties(e, Object.fromEntries(Object.entries({ target, ...more }).map(([k, value]) => [k, { value }])));
    page.dispatchEvent(e);
    return !e.defaultPrevented;
  };
  /** Clicks for the nth time in a row. */
  const click = (target: unknown, detail: number) => [send('mousedown', target, { detail }), send('click', target, { detail })];
  /** Presses a key, or repeats it while it's held. */
  const key = (target: unknown, repeat: boolean, more: object = {}) => send('keydown', target, { key: 'Enter', repeat, ...more });

  it('stops the second click of a double click on a button that has just appeared', () => {
    const [first, next] = [element('button'), element('button')];
    expect(click(first, 1)).toEqual([true, true]);
    expect(click(next, 2)).toEqual([false, false]);
    expect(click(next, 3)).toEqual([false, false]);
    expect(click(next, 1)).toEqual([true, true]); // a new click
  });

  it('lets the same button be clicked fast, words be selected with a double click, and the keyboard click', () => {
    const [button, words] = [element('button'), element()];
    expect([click(button, 1), click(button, 2), click(button, 3)].flat()).not.toContain(false);
    expect([click(words, 1), click(words, 2)].flat()).not.toContain(false);
    expect(send('click', button, { detail: 0 })).toBe(true);
  });

  it('presses once for a held Enter, but still makes new lines where code is typed', () => {
    expect(key(element('button'), false)).toBe(true);
    expect(key(element('button'), true)).toBe(false);
    for (const box of [element('.cm-editor'), element('textarea')]) {
      expect(key(box, true)).toBe(true);
      expect(key(box, true, { ctrlKey: true })).toBe(false); // Check
    }
    expect(key(element('button'), true, { key: 'ArrowRight' })).toBe(true);
  });
});
