import { desktopCapturer, screen } from 'electron';
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** How many looks are kept: a look is for the answer at hand, not an archive of the screen. */
const KEEP = 8;
/** Wide enough to read text on, small enough to send. */
const MAX_WIDTH = 1920;

export interface Look {
  path: string;
  width: number;
  height: number;
}

/**
 * «Посмотри на экран» (the Rose level): a picture of the display the cursor is on, saved into the data folder for the
 * session to open. Only ever taken on a spoken or clicked request, never in the background; old looks are deleted.
 */
export async function lookAtScreen(dir: string, now = new Date()): Promise<Look> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const full = { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) };
  const k = Math.min(1, MAX_WIDTH / full.width);
  const thumbnailSize = { width: Math.round(full.width * k), height: Math.round(full.height * k) };
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize });
  const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
  if (!source || source.thumbnail.isEmpty()) throw new Error('не получилось снять экран');
  mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const path = join(dir, `screen-${stamp}.png`);
  writeFileSync(path, source.thumbnail.toPNG());
  prune(dir);
  const size = source.thumbnail.getSize();
  return { path, width: size.width, height: size.height };
}

function prune(dir: string): void {
  for (const kind of [/^screen-.*\.png$/, /^camera-.*\.jpg$/]) pruneKind(dir, kind);
}

function pruneKind(dir: string, kind: RegExp): void {
  const files = readdirSync(dir).filter((f) => kind.test(f)).sort();
  for (const old of files.slice(0, Math.max(0, files.length - KEEP))) {
    try {
      unlinkSync(join(dir, old));
    } catch {
      // a file still open somewhere is removed next time
    }
  }
}

/** One camera frame from the app's own page: a JPEG data URL, up to 4 MB. */
export function saveFrame(dir: string, dataUrl: string, now = new Date()): { path: string } {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw new Error('кадр камеры не в том виде');
  const bytes = Buffer.from(m[1]!, 'base64');
  if (bytes.length < 1000 || bytes.length > 4_000_000) throw new Error('кадр камеры пустой или слишком большой');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `camera-${now.toISOString().replace(/[:.]/g, '-')}.jpg`);
  writeFileSync(path, bytes);
  prune(dir);
  return { path };
}
