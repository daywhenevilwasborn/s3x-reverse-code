import type { Logger } from './core/logger';

/** Long enough for a start on a busy computer: the modules start while the page is loading. */
const FIRST_LOOK = 20_000;
/** After the owner has asked for the window they are waiting. */
const SOON = 1_500;
const AGAIN = 12_000;
/**
 * A page may be busy and not stuck: on the first start after an update the graphics card prepares the opening scene anew
 * and the page says nothing for 5.3 s (measured 31.12.2026; with 4 s here a living window was loaded again).
 */
const PATIENCE = 12_000;
/**
 * The patience is spent in so many turns of our own clock. When REVERSE itself is busy, the page's answer waits at the
 * door while the time runs out; a clock in turns stands still then, and the answer is heard first (01.01.2027).
 */
const TURNS = 12;

export interface PageHeartParts {
  /** Whether the page has drawn its interface. May never answer: a page that is stuck does not. */
  look: () => Promise<boolean>;
  /** Loads the page from the start in the same window. */
  load: () => void;
  /** Puts a new window in the place of this one. */
  replace: () => void;
  log: Pick<Logger, 'warn' | 'error'>;
  patience?: number;
}

/**
 * Sees to it that the window has something in it. A page can get stuck before it is there at all: nothing crashes and
 * nothing hangs, so no event says so, and a transparent window with nothing in it looks as if it had not opened
 * (29.12.2026: a day and a half like that). First the page is loaded again, then the window is made anew.
 */
export class PageHeart {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private tried = 0;
  private round = 0;

  constructor(private readonly parts: PageHeartParts) {}

  start(): void {
    this.lookIn(FIRST_LOOK);
  }

  /** The window has been asked for: whatever was tried before counts no more. */
  asked(): void {
    // a look that is due after a new load is to come in its time: the page may be on its way
    if (this.tried > 0 && this.timer) return;
    this.tried = 0;
    this.lookIn(SOON);
  }

  stop(): void {
    this.round++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private lookIn(ms: number): void {
    this.stop();
    const round = this.round;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.beats().then((yes) => {
        if (round === this.round) this.heard(yes);
      });
    }, ms);
  }

  private async beats(): Promise<boolean> {
    let late: ReturnType<typeof setTimeout> | undefined;
    const silence = new Promise<boolean>((done) => {
      const turn = (left: number): void => {
        late = setTimeout(() => (left > 1 ? turn(left - 1) : done(false)), (this.parts.patience ?? PATIENCE) / TURNS);
      };
      turn(TURNS);
    });
    try {
      return await Promise.race([this.parts.look().catch(() => false), silence]);
    } finally {
      clearTimeout(late);
    }
  }

  private heard(yes: boolean): void {
    if (yes) {
      this.tried = 0;
      return;
    }
    this.tried++;
    if (this.tried === 1) {
      this.parts.log.warn('the window is empty: its page is loaded again');
      this.parts.load();
      this.lookIn(AGAIN);
    } else {
      this.parts.log.error('the window is still empty: it is made anew');
      this.parts.replace();
    }
  }
}
