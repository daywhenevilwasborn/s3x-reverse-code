import { performance } from 'node:perf_hooks';

/**
 * A long computation in the main process gives the event loop a turn every `everyMs` (13.12, the speedometer: the
 * labs held REVERSE for 0.4–1.4 s at a time — the window, the agents and the other jobs stood still meanwhile).
 * `own()` is the time spent working, without the turns, for budgets that should count the work only.
 */
export class Breather {
  private spent = 0;
  private turn = performance.now();
  constructor(private readonly everyMs = 30) {}

  async breathe(): Promise<void> {
    const now = performance.now();
    if (now - this.turn < this.everyMs) return;
    this.spent += now - this.turn;
    await new Promise<void>((r) => setImmediate(r));
    this.turn = performance.now();
  }

  own(): number {
    return this.spent + (performance.now() - this.turn);
  }
}
