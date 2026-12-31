import { useEffect, useRef, useState } from 'react';
import { ru } from '@renderer/i18n/ru';
import { api } from '@renderer/lib/api';
import { cx } from '@renderer/lib/cx';
import { useDeskEvent } from '@renderer/lib/events';
import { useNativePlace } from '@renderer/lib/use-native-place';
import type { PageAction, PageState } from '@shared/events';
import { osintContract, type OsintPoint } from '../contract';

const osint = api(osintContract);
const t = ru.osint.cams;
const LOST = /^HTTP (?:404|410)$|NAME_NOT_RESOLVED/;

/**
 * The page of a webcam's owner, alive on the card: a camera without an open picture is looked at where its owner shows
 * it. The page is a native view of the main process laid over this place; it lives only while the card is open, and
 * of all that is on it only the camera's picture is shown until the whole page is asked for.
 * Give it a `key` per camera. Where there is no such window (the web demo) nothing is drawn, and the link remains.
 */
export function SiteScreen({ point, wide, onWide }: { point: OsintPoint; wide: boolean; onWide: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<PageState | null>(null);
  const [absent, setAbsent] = useState(false);
  const { url } = point;
  useEffect(() => {
    let alive = true;
    osint.siteOpen({ url }).then(
      (state) => alive && (state ? setPage(state) : setAbsent(true)),
      () => alive && setAbsent(true),
    );
    return () => {
      alive = false;
      void osint.siteNav({ action: 'close' });
    };
  }, [url]);
  useDeskEvent((e) => {
    if (e.type === 'osint:site' && e.state.open) setPage(e.state);
  });
  const failed = page?.failed ?? '';
  const picture = page?.picture ?? 'none';
  useEffect(() => {
    if (LOST.test(failed)) void osint.siteLost({ url });
  }, [failed, url]);
  useNativePlace(host, !!page?.open && !failed, (rect) => void osint.siteBounds({ rect }), true);

  if (absent) return null;
  const nav = (action: PageAction) => void osint.siteNav({ action });
  return (
    <div className="osint-site">
      <div ref={host} className={cx('osint-site__page', failed && 'is-failed')}>
        <em>{failed ? (LOST.test(failed) ? t.pageGone : t.pageShut) : ru.common.loading}</em>
      </div>
      <div className="osint-site__bar">
        <button type="button" className="osint-tool" disabled={!page?.canBack} title={t.back} aria-label={t.back} onClick={() => nav('back')}>
          ‹
        </button>
        <button type="button" className="osint-tool" title={t.again} aria-label={t.again} onClick={() => nav('reload')}>
          ↻
        </button>
        <span data-no-translate>{page?.loading ? '…' : new URL(url).hostname.replace(/^www\./, '')}</span>
        {picture === 'still' && <small title={t.stillWhy}>{t.shotNow}</small>}
        {!failed && picture !== 'none' && (
          <button type="button" className="osint-tool" aria-pressed={picture === 'aside'} onClick={() => nav(picture === 'aside' ? 'picture' : 'whole')}>
            {picture === 'aside' ? t.onlyPicture : t.wholePage}
          </button>
        )}
        {!failed && (
          <button type="button" className="osint-tool" aria-pressed={wide} title={wide ? t.small : t.big} aria-label={wide ? t.small : t.big} onClick={onWide}>
            {wide ? '⤡' : '⤢'}
          </button>
        )}
      </div>
    </div>
  );
}
