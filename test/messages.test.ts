// The small formatters that the extension and the webview share.
import { describe, expect, it } from 'vitest';
import { formatDuration, formatTokens, resetTime } from '../shared/messages';

describe('formatters', () => {
  it('writes token counts shortly, also around the limits', () => {
    expect([0, 950, 999.6, 1000, 9400, 9960, 184_200, 999_400, 999_999, 1_250_000].map(formatTokens)).toEqual(['0', '950', '1.0k', '1.0k', '9.4k', '10k', '184k', '999k', '1.0M', '1.3M']);
  });

  it('writes lengths of time for people', () => {
    expect([0, 59.4, 59.6, 90, 3599, 3600, 6300].map(formatDuration)).toEqual(['0 s', '59 s', '1 min', '2 min', '1 h', '1 h', '1 h 45 min']);
  });

  it('says on which day a usage limit resets when it isn’t today', () => {
    const now = new Date(2026, 11, 28, 22, 0); // a Monday evening
    const at = (days: number, hours: number) => resetTime(new Date(2026, 11, 28 + days, hours, 40).getTime() / 1000, now).replace(/\s/g, ' ');
    const time = (hours: number) => new Date(2026, 0, 1, hours, 40).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ');
    const day = (days: number, format: Intl.DateTimeFormatOptions) => new Date(2026, 11, 28 + days).toLocaleDateString([], format);
    expect(at(0, 23)).toBe(`at ${time(23)}`);
    expect(at(1, 3)).toBe(`${day(1, { weekday: 'long' })} at ${time(3)}`);
    expect(at(5, 3)).toBe(`${day(5, { weekday: 'long' })} at ${time(3)}`);
    expect(at(7, 3)).toBe(`${day(7, { month: 'long', day: 'numeric' })} at ${time(3)}`); // not "Monday", which is today
  });
});
