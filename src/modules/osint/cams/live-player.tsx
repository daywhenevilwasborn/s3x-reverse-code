import type { LivePiece } from '../contract';

/** What the screen of a camera shows now. */
export type Showing = { what: 'loading' | 'live' | 'silent' } | { what: 'clip'; at: string | null };

/** a clip is filmed anew every few minutes */
const CLIP_MS = 90_000;
/** one lost piece is no silence: the picture still has some seconds in store */
const MISSES = 3;
const MISS_MS = 2500;
const SILENT_MS = 25_000;
const HIDDEN_MS = 1500;
/** seconds behind the newest piece from which the player jumps forward, and where to */
const LATE_S = 45;
const BACK_S = 14;
/** seconds already seen that stay in the memory */
const SEEN_S = 20;

const bytes = (b64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** Plays a camera in a video element: asks for the next pieces for as long as it lives, and nothing while the window is hidden. */
export class LivePlayer {
  private gone = false;
  private timer = 0;
  private url = '';
  private buffer: SourceBuffer | null = null;
  private run = '';
  private next = -1;
  private filmed: string | null = null;
  private misses = 0;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly ask: (after: number) => Promise<LivePiece | null>,
    private readonly tell: (now: Showing) => void,
  ) {
    void this.turn();
  }

  dispose(): void {
    this.gone = true;
    window.clearTimeout(this.timer);
    this.clear();
  }

  private async turn(): Promise<void> {
    let wait = HIDDEN_MS;
    if (!document.hidden) {
      const piece = await this.ask(this.next).catch(() => null);
      if (this.gone) return;
      try {
        if (!piece) wait = this.missed();
        else wait = piece.kind === 'clip' ? this.clip(piece) : await this.stream(piece);
        if (piece) this.misses = 0;
      } catch {
        // what the browser cannot play is as good as silence
        this.misses = MISSES;
        wait = this.missed();
      }
    }
    if (!this.gone) this.timer = window.setTimeout(() => void this.turn(), wait);
  }

  private missed(): number {
    if (++this.misses < MISSES) return MISS_MS;
    this.clear();
    this.tell({ what: 'silent' });
    return SILENT_MS;
  }

  private clip(piece: Extract<LivePiece, { kind: 'clip' }>): number {
    if (this.url && piece.at && piece.at === this.filmed) return CLIP_MS;
    this.clear();
    this.filmed = piece.at;
    this.show(new Blob([bytes(piece.data)], { type: piece.type }), true);
    this.tell({ what: 'clip', at: piece.at });
    return CLIP_MS;
  }

  private async stream(piece: Extract<LivePiece, { kind: 'stream' }>): Promise<number> {
    if (piece.start) {
      this.clear();
      const media = new MediaSource();
      const ready = new Promise((done) => media.addEventListener('sourceopen', done, { once: true }));
      this.show(media, false);
      await ready;
      if (this.gone) return 0;
      this.buffer = media.addSourceBuffer(piece.type);
      // the pieces follow one another, whatever clock the camera keeps
      this.buffer.mode = 'sequence';
      this.run = piece.run;
      if (piece.init) await this.append(piece.init);
    } else if (!this.buffer || piece.run !== this.run) {
      this.next = -1;
      return 0;
    }
    for (const part of piece.parts) await this.append(part);
    if (this.gone) return 0;
    this.next = piece.next;
    await this.keepUp();
    this.tell({ what: 'live' });
    return piece.wait;
  }

  private append(data: string): Promise<void> {
    return this.change((b) => b.appendBuffer(bytes(data)));
  }

  private change(what: (b: SourceBuffer) => void): Promise<void> {
    const b = this.buffer;
    if (!b) return Promise.resolve();
    return new Promise((done, fail) => {
      b.onupdateend = () => done();
      b.onerror = () => fail(new Error('the piece does not play'));
      what(b);
    });
  }

  /** Stays near the newest piece and lets go of what has been seen. */
  private async keepUp(): Promise<void> {
    const { buffered, currentTime } = this.video;
    if (!buffered.length) return;
    const last = buffered.length - 1;
    const [from, to] = [buffered.start(last), buffered.end(last)];
    if (currentTime < from || to - currentTime > LATE_S) this.video.currentTime = Math.max(from, to - BACK_S);
    if (currentTime - buffered.start(0) > SEEN_S * 2) await this.change((b) => b.remove(0, currentTime - SEEN_S));
    this.play();
  }

  private show(what: Blob | MediaSource, loop: boolean): void {
    this.url = URL.createObjectURL(what);
    this.video.loop = loop;
    this.video.src = this.url;
    this.play();
  }

  /** a muted video may always start; a refusal only means the element has gone or has nothing yet */
  private play(): void {
    if (this.video.paused) void this.video.play().catch(() => undefined);
  }

  private clear(): void {
    this.buffer = null;
    this.next = -1;
    this.filmed = null;
    if (!this.url) return;
    this.video.removeAttribute('src');
    this.video.load();
    URL.revokeObjectURL(this.url);
    this.url = '';
  }
}
