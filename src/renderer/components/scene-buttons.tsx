import { useRef, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { useLiveControl } from '../lib/use-live-control';

/*
 * The Office stage buttons (and the same microphone and stop in the voice line in the corner). With the live controls
 * on (chrome skin, Settings → «Кнопки, чипы, переключатели» → «Живые») they are drawn by lib/live-controls.ts: the
 * microphone listening is blue glass with rings of light, stop is red glass while something runs, «запустить» pours
 * liquid glass from the centre while the session starts. Otherwise the pictures of chrome.css (scene-parts.py) stay.
 * Each is a component of its own: they come and go (stop only while something runs), and the live hook attaches
 * when its element mounts.
 */

/** a crisp icon on the glass, so each button says what it does (26.11, Lelouch: the plates looked empty) */
function Ico({ kind }: { kind: 'mic' | 'stop' | 'play' }) {
  return (
    <svg className={`scene-ico scene-ico--${kind}`} viewBox="0 0 24 24" aria-hidden="true">
      {kind === 'mic' && (
        <>
          <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
          <path d="M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </>
      )}
      {kind === 'stop' && <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />}
      {kind === 'play' && <path d="M8 5.5v13l11-6.5z" fill="currentColor" strokeLinejoin="round" />}
    </svg>
  );
}

export function MicButton({ on, onClick, title, label }: { on: boolean; onClick: () => void; title: string; label: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLiveControl(ref, 'mic', { on, rest: 1 });
  return (
    <button ref={ref} type="button" className={cx('mic', on && 'mic--on')} onClick={onClick} title={title} aria-label={label} aria-pressed={on}>
      <span className="mic__dot" />
      <Ico kind="mic" />
    </button>
  );
}

export function StopButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLiveControl(ref, 'stop', { on: active, rest: 1 });
  return (
    <button ref={ref} type="button" className={cx('stopbtn', !active && 'stopbtn--idle')} onClick={onClick} title="Стоп: замолчать и отменить запрос (Esc)" aria-label="Стоп">
      {children}
      <Ico kind="stop" />
    </button>
  );
}

export function StartButton({ starting, onClick, title }: { starting: boolean; onClick: () => void; title: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  // the glass pours while the session starts (the button is disabled meanwhile, but still drawn)
  useLiveControl(ref, 'play', { on: starting, rest: 1 });
  return (
    <button ref={ref} type="button" className="persona__start mono" aria-label="запустить сессию" disabled={starting} title={title} onClick={onClick}>
      {starting ? '…' : 'запустить'}
      <Ico kind="play" />
    </button>
  );
}
