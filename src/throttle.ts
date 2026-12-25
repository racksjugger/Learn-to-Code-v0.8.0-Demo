// Sends build status to the panel at most every few hundred milliseconds (tokens change many times a second).

/** Sends the latest value at most once per `ms`: the first right away, the newest one when the wait ends. */
export class Throttle<T> {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pending: { value: T } | undefined;

  /** Creates a throttle that passes values to `send`. */
  constructor(
    private readonly ms: number,
    private readonly send: (value: T) => void,
  ) {}

  /** Queues a value, sending it now if nothing was sent during the last `ms`. */
  push(value: T): void {
    this.pending = { value };
    if (this.timer) return;
    this.flush();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.pending) this.flush();
    }, this.ms);
  }

  /** Sends the queued value now, if there is one. */
  flush(): void {
    const pending = this.pending;
    this.pending = undefined;
    if (pending) this.send(pending.value);
  }

  /** Drops the queued value and stops the timer, so nothing more is sent until the next push. */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
  }
}
