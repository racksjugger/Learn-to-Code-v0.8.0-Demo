// Timed transcripts: YouTube captions (times estimated by text position, because Agent Reach drops cue timings) and
// Whisper speech (real timings). Used for prompts, step timestamps and splitting a video into projects.
import { formatTime } from '../../shared/messages';

export type TimedLine = { t: number; text: string; exact: boolean };
export type Segment = { start: number; end: number; text: string };

/** Spreads caption lines over the video's length by their position in the text (an estimate). */
export function captionLines(captions: string, durationSec: number): TimedLine[] {
  const total = captions.length || 1;
  let pos = 0;
  const out: TimedLine[] = [];
  for (const line of captions.split('\n')) {
    const t = durationSec ? Math.floor((pos / total) * durationSec) : 0;
    pos += line.length + 1;
    if (line.trim()) out.push({ t, text: line.trim(), exact: false });
  }
  return out;
}

/** Turns Whisper segments into timed lines. */
export function speechLines(segments: Segment[]): TimedLine[] {
  return segments.filter((s) => s.text.trim()).map((s) => ({ t: Math.floor(s.start), text: s.text.trim(), exact: true }));
}

/**
 * Formats lines with time markers: [m:ss] on every line with a real time (Whisper segments are a few seconds long),
 * and [~m:ss] estimates at most every `everySec` seconds, since closer estimates would only look precise.
 */
export function formatTimed(lines: TimedLine[], everySec = 20): string {
  let last = -Infinity;
  return lines
    .map((line) => {
      if (!line.exact && line.t - last < everySec) return line.text;
      last = line.t;
      return `[${line.exact ? '' : '~'}${formatTime(line.t)}] ${line.text}`;
    })
    .join('\n');
}

/** Keeps the lines from `from` (inclusive) to `to` (exclusive) seconds. */
export function sliceLines(lines: TimedLine[], from: number, to: number): TimedLine[] {
  return lines.filter((l) => l.t >= from && l.t < to);
}

/** Returns the plain text of timed lines. */
export function plainText(lines: TimedLine[]): string {
  return lines.map((l) => l.text).join('\n');
}

/** Lowercases text to single-spaced words, for matching quotes loosely. */
function words(text: string): string[] {
  return text.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
}

/**
 * Finds where a short quote from the transcript starts, returning that line's time, or undefined. Matches on the
 * quote's first few words, ignoring case, punctuation and line breaks, so Claude's quote needn't be exact.
 */
export function findQuoteTime(lines: TimedLine[], quote: string): number | undefined {
  const want = words(quote).slice(0, 6);
  if (want.length < 2) return undefined;
  const all: { word: string; line: number }[] = [];
  lines.forEach((l, i) => words(l.text).forEach((word) => all.push({ word, line: i })));
  for (let n = want.length; n >= Math.min(3, want.length); n--) {
    for (let i = 0; i + n <= all.length; i++) {
      let ok = true;
      for (let k = 0; k < n && ok; k++) ok = all[i + k].word === want[k];
      if (ok) return lines[all[i].line].t;
    }
  }
  return undefined;
}

/**
 * Says whether a quote really is in the transcript: at least 6 of its words in a row (all of
 * them when it's shorter), ignoring case, punctuation and line breaks. Stricter than findQuoteTime, which settles for
 * 3 words in a row to place a step in time.
 */
export function quoteFound(lines: TimedLine[], quote: string): boolean {
  const want = words(quote);
  if (want.length < 3) return false;
  const need = Math.min(6, want.length);
  const all = lines.flatMap((l) => words(l.text));
  const at = new Map<string, number[]>(); // where each word occurs in the transcript
  all.forEach((w, i) => at.set(w, [...(at.get(w) ?? []), i]));
  for (let q = 0; q + need <= want.length; q++) {
    for (const start of at.get(want[q]) ?? []) {
      let n = 1;
      while (n < need && all[start + n] === want[q + n]) n++;
      if (n === need) return true;
    }
  }
  return false;
}
