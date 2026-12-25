import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Throttle } from '../src/throttle';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('build status throttle', () => {
  it('sends the first value at once and the newest one when the wait ends', () => {
    const sent: number[] = [];
    const t = new Throttle<number>(200, (n) => sent.push(n));
    t.push(1);
    t.push(2);
    t.push(3);
    expect(sent).toEqual([1]);
    vi.advanceTimersByTime(200);
    expect(sent).toEqual([1, 3]);
  });

  it('sends nothing after cancel, so a late status can’t replace the error screen', () => {
    const sent: number[] = [];
    const t = new Throttle<number>(200, (n) => sent.push(n));
    t.push(1);
    t.push(2); // queued just before the build failed
    t.cancel();
    vi.advanceTimersByTime(1000);
    expect(sent).toEqual([1]);
    t.push(3); // the next build starts sending again
    expect(sent).toEqual([1, 3]);
  });
});
