import { useEffect, useRef, useState } from 'react';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { useLatest } from '@renderer/lib/use-latest';
import { formatTime } from '@renderer/lib/format';
import { osintContract, type OsintPoint } from '../contract';
import { LivePlayer, type Showing } from './live-player';

const osint = api(osintContract);
const t = ru.osint.cams;
const PICTURE_MS = 60_000;
/** a screen of the wall that is still empty after this long gives its place to another camera */
const PATIENCE_MS = 8000;

/** The last frame of the videos seen lately: a camera opened larger, or gone back to, shows it until it plays again. */
const FRAMES = 60;
const FRAME_WIDTH = 640;
const frames = new Map<string, string>();
function remember(id: string, video: HTMLVideoElement): void {
  if (!video.videoWidth || video.readyState < 2) return;
  const canvas = document.createElement('canvas');
  canvas.width = Math.min(FRAME_WIDTH, video.videoWidth);
  canvas.height = Math.round((canvas.width * video.videoHeight) / video.videoWidth);
  canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
  frames.delete(id);
  frames.set(id, canvas.toDataURL('image/jpeg', 0.8));
  if (frames.size > FRAMES) frames.delete(frames.keys().next().value!);
}

/** The camera's newest picture, asked again every minute; '' = none is wanted. */
function usePicture(url: string): { src: string; at: string | undefined; silent: boolean } {
  const [shot, setShot] = useState<{ src: string; at: string | undefined; silent: boolean }>({ src: '', at: undefined, silent: false });
  useEffect(() => {
    if (!url) return;
    let alive = true;
    const ask = async () => {
      if (document.hidden) return;
      const p = await osint.picture({ url }).catch(() => null);
      if (alive) setShot((old) => (p ? { src: `data:${p.type};base64,${p.data}`, at: p.at, silent: false } : { ...old, silent: true }));
    };
    void ask();
    const id = window.setInterval(() => void ask(), PICTURE_MS);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [url]);
  return shot;
}

/**
 * What a camera sees: its video when it gives one, else its newest picture. One of these per camera: give it a `key`.
 * `after` = the video begins so many ms later, so that a row of small screens does not hold up the large one;
 * `onSilent` = nothing is there to see.
 */
export function CameraScreen({ point, className, after = 0, onSilent }: { point: OsintPoint; className?: string; after?: number; onSilent?: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [showing, setShowing] = useState<Showing>({ what: point.video ? 'loading' : 'silent' });
  const [kept] = useState(() => frames.get(point.id) ?? '');
  const moving = showing.what === 'live' || showing.what === 'clip';
  const shot = usePicture(moving ? '' : point.image);
  useEffect(() => {
    const [url, screen] = [point.video, video.current];
    if (!url || !screen) return;
    let player: LivePlayer | null = null;
    const id = window.setTimeout(() => (player = new LivePlayer(screen, (seen) => osint.live({ url, after: seen }), setShowing)), after);
    return () => {
      window.clearTimeout(id);
      remember(point.id, screen);
      player?.dispose();
    };
  }, [point.id, point.video, after]);

  const waiting = showing.what === 'loading' || (!!point.image && !shot.silent);
  const still = shot.src || kept;
  const empty = !moving && !still;
  const tell = useLatest(onSilent);
  useEffect(() => {
    if (!empty) return;
    const id = window.setTimeout(() => tell.current?.(), waiting ? after + PATIENCE_MS : 0);
    return () => window.clearTimeout(id);
  }, [empty, waiting, after, tell]);
  const badge = showing.what === 'live' ? t.onAir : showing.what === 'clip' ? (showing.at ? t.clip(formatTime(showing.at)) : t.clipNow) : shot.src ? (shot.at ? t.shot(formatTime(shot.at)) : t.shotNow) : kept && waiting ? ru.common.loading : '';
  return (
    <span className={cx('osint-cam', className)} data-showing={showing.what}>
      {still && !moving && <img src={still} alt={point.title || t.shotNow} />}
      {point.video && <video ref={video} className={cx(moving && 'is-on')} muted playsInline disablePictureInPicture aria-label={point.title} />}
      {empty && <em>{waiting ? ru.common.loading : t.silent}</em>}
      {badge && <i className={cx(showing.what === 'live' && 'is-live')}>{badge}</i>}
    </span>
  );
}
