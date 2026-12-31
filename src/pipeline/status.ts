// Build status for the Building screen: stages, progress, model, live tokens, usage, attempts, ETA.
import type { AttemptRow, BuildStatus } from '../../shared/messages';
import type { RateLimit } from '../claude/client';

export type StageId = 'source' | 'speech' | 'verify' | 'language' | 'screen' | 'write' | 'check' | 'save';

const STAGE_WEIGHTS: Record<StageId, number> = { source: 5, speech: 15, verify: 5, language: 10, screen: 30, write: 40, check: 10, save: 5 };
const ORDER: StageId[] = ['source', 'speech', 'verify', 'language', 'screen', 'write', 'check', 'save'];

/** Keeps the build status and sends a fresh copy whenever it changes. */
export class Tracker {
  private readonly s: BuildStatus;
  private labels: Partial<Record<StageId, string>> = {};
  private fraction = 0;

  /** Creates a tracker that reports through `emit`. */
  constructor(
    private readonly emit: (status: BuildStatus) => void,
    labels: Partial<Record<StageId, string>>,
    minimum?: number,
  ) {
    this.labels = labels;
    this.s = { stages: [], stage: 'source', percent: 0, message: '', tokens: { in: 0, out: 0 }, attempts: [], minimum, startedAt: Date.now() };
    this.refreshStages();
  }

  /** The current status (a copy). */
  get status(): BuildStatus {
    return structuredClone(this.s);
  }

  /** Adds a stage to the checklist (e.g. "Turn the speech into text" when a retry needs it). */
  addStage(id: StageId, label: string): void {
    if (this.labels[id]) return;
    this.labels[id] = label;
    this.refreshStages();
    this.push();
  }

  /** Takes a stage off the checklist (e.g. reading the screen, when a concept video shows no code). */
  removeStage(id: StageId): void {
    if (!this.labels[id]) return;
    delete this.labels[id];
    this.refreshStages();
    this.push();
  }

  /** Moves to a stage, with a status message and how far into it the work is (0–1). */
  stage(id: StageId, message: string, fraction = 0): void {
    this.s.stage = id;
    this.s.message = message;
    this.s.etaAt = undefined;
    this.fraction = fraction;
    this.push();
  }

  /** Updates how far into the current stage the work is, and optionally the message and the expected finish time. */
  progress(fraction: number, message?: string, etaSec?: number): void {
    this.fraction = Math.max(0, Math.min(1, fraction));
    if (message) this.s.message = message;
    if (etaSec !== undefined) this.s.etaAt = Date.now() + Math.max(0, etaSec) * 1000;
    this.push();
  }

  /** Sets when the current work should finish, in seconds from now (undefined clears it). */
  eta(seconds: number | undefined): void {
    this.s.etaAt = seconds === undefined ? undefined : Date.now() + Math.max(0, seconds) * 1000;
    this.push();
  }

  /** Adds to the live token counts. */
  tokens(deltaIn: number, deltaOut: number): void {
    this.s.tokens.in = Math.max(0, this.s.tokens.in + deltaIn);
    this.s.tokens.out = Math.max(0, this.s.tokens.out + deltaOut);
    this.push();
  }

  /** Shows the full name of the model writing the lesson. */
  model(name: string): void {
    if (this.s.model === name) return;
    this.s.model = name;
    this.push();
  }

  /** Shows the Claude usage limit from the latest rate-limit event. */
  usage(limit: RateLimit): void {
    this.s.usage = { percent: Math.round(limit.utilization * 100), window: limit.window, resetsAt: limit.resetsAt };
    this.push();
  }

  /** Replaces the attempts table and the best score. */
  attempts(rows: AttemptRow[], best?: number): void {
    this.s.attempts = rows;
    this.s.best = best;
    this.push();
  }

  /** Marks the build as continuing in the background (the first mini lesson is playable). */
  background(): void {
    this.s.background = true;
    this.push();
  }

  /** Total tokens so far, for per-attempt counts. */
  get tokenTotals(): { in: number; out: number } {
    return { ...this.s.tokens };
  }

  /** Rebuilds the stage list in pipeline order from the stages in use. */
  private refreshStages(): void {
    this.s.stages = ORDER.filter((id) => this.labels[id]).map((id) => ({ id, label: this.labels[id]! }));
  }

  /** Recomputes the overall percent from the stage weights and sends the status. It never goes back: stages can join late, and a retry can return to one. */
  private push(): void {
    const weight = (ids: StageId[]) => ids.reduce((n, id) => n + (this.labels[id] ? STAGE_WEIGHTS[id] : 0), 0);
    const at = ORDER.indexOf(this.s.stage as StageId);
    const done = weight(ORDER.slice(0, at)) + weight([ORDER[at]]) * this.fraction;
    this.s.percent = Math.max(this.s.percent, Math.min(100, Math.round((done / (weight(ORDER) || 1)) * 100)));
    this.emit(this.status);
  }
}

/**
 * Eases the progress bar toward the end of a sub-range while slow work runs (Claude reports no progress of its own),
 * and sets the expected finish time.
 */
export async function ticking<T>(t: Tracker, expectedSec: number, from: number, to: number, work: Promise<T>): Promise<T> {
  const started = Date.now();
  t.progress(from, undefined, expectedSec);
  const timer = setInterval(() => {
    const elapsed = (Date.now() - started) / 1000;
    t.progress(from + (to - from) * 0.95 * (1 - Math.exp(-elapsed / Math.max(1, expectedSec))));
  }, 1000);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}
