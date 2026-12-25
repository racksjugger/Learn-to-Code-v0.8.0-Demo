// Retry rules: each retry adds evidence, then repair passes fix mismatches. No cap;
// the "highly unlikely" popup is a rule on the scores, not another AI call. Also learned speeds for time estimates.
import type { Attempt, Evidence } from '../../shared/lesson';

export type NextAttempt = { kind: 'write' | 'repair'; evidence: Evidence[] };

/** Order in which retries add evidence: speech first, then screen code (if the screen check was off). */
const RETRY_EVIDENCE: Evidence[] = ['speech', 'screen'];

/**
 * Plans the next attempt after `done`: none if the minimum is met (or not set), else a write with the next unused kind
 * of evidence that can be gathered, else a repair pass using everything.
 */
export function nextAttempt(done: Attempt[], minimum: number | undefined, used: Evidence[], canGather: Evidence[]): NextAttempt | undefined {
  if (!done.length) return { kind: 'write', evidence: used };
  if (minimum === undefined || bestScore(done) >= minimum) return undefined;
  const next = RETRY_EVIDENCE.find((e) => !used.includes(e) && canGather.includes(e));
  if (next) return { kind: 'write', evidence: [...used, next] };
  return { kind: 'repair', evidence: used };
}

/** Index of the best-scoring attempt (the earliest one on a tie). */
export function bestAttempt(attempts: Attempt[]): number {
  let best = 0;
  attempts.forEach((a, i) => {
    if (a.score > attempts[best].score) best = i;
  });
  return best;
}

/** The best score so far, or 0. */
export function bestScore(attempts: Attempt[]): number {
  return attempts.length ? attempts[bestAttempt(attempts)].score : 0;
}

/**
 * The "highly unlikely" rule: all evidence has been used, and the last two attempts were repair passes that raised the
 * best score by less than 1 point.
 */
export function higherScoreUnlikely(attempts: Attempt[], allEvidenceUsed: boolean): boolean {
  if (!allEvidenceUsed || attempts.length < 3) return false;
  const lastTwo = attempts.slice(-2);
  if (!lastTwo.every((a) => a.kind === 'repair')) return false;
  return bestScore(attempts) - bestScore(attempts.slice(0, -2)) < 1;
}

export type Speeds = Record<string, { seconds: number; n: number }>;

/** Records how long a kind of work took, as a running average that favors recent runs. */
export function recordSpeed(speeds: Speeds, key: string, seconds: number): Speeds {
  const old = speeds[key];
  const weight = old ? Math.max(0.25, 1 / (old.n + 1)) : 1;
  return { ...speeds, [key]: { seconds: old ? old.seconds + (seconds - old.seconds) * weight : seconds, n: (old?.n ?? 0) + 1 } };
}

/** Returns the learned time for a kind of work, or `fallback` seconds if it hasn't been measured yet. */
export function expectedSeconds(speeds: Speeds, key: string, fallback: number): number {
  return speeds[key]?.seconds ?? fallback;
}

/** Whisper's speed measured on this machine: seconds of work per second of video. */
export const WHISPER_SPEED = { gpu: 0.08, igpu: 0.25, cpu: 0.55 } as const;
