/** Waits before each retry of a clip that didn't go through; then it's skipped. */
export const RETRY_DELAYS_MS = [2_000, 5_000, 15_000];

export interface ClipQueueStatus {
  /** Clips recorded but not transcribed yet. */
  pending: number;
  /** Clips given up on after every retry failed. */
  skipped: number;
}

/**
 * Sends recorded clips to the server one at a time, in order, numbered so a
 * retry after a lost reply isn't transcribed twice. A clip that keeps failing
 * is skipped so the meeting carries on.
 */
export class ClipQueue<C> {
  private items: Array<{ seq: number; clip: C }> = [];
  private nextSeq = 0;
  private skipped = 0;
  private running: Promise<void> | null = null;

  constructor(
    private send: (seq: number, clip: C) => Promise<void>,
    private onStatus: (s: ClipQueueStatus) => void,
    private wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  push(clip: C): void {
    this.items.push({ seq: this.nextSeq++, clip });
    this.report();
    // Start on a later tick: `running` must be set before a send can push again.
    this.running ??= Promise.resolve()
      .then(() => this.run())
      .finally(() => (this.running = null));
  }

  /** Resolves once every clip so far has been sent or skipped. */
  async drain(): Promise<void> {
    while (this.running) await this.running;
  }

  private report() {
    this.onStatus({ pending: this.items.length, skipped: this.skipped });
  }

  private async run() {
    while (this.items.length > 0) {
      const { seq, clip } = this.items[0]!;
      for (let attempt = 0; ; attempt++) {
        try {
          await this.send(seq, clip);
          break;
        } catch {
          const delay = RETRY_DELAYS_MS[attempt];
          if (delay === undefined) {
            this.skipped++;
            break;
          }
          await this.wait(delay);
        }
      }
      this.items.shift();
      this.report();
    }
  }
}
