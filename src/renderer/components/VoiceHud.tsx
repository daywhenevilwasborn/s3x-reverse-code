import { useEffect, useState } from 'react';
import { cx } from '../lib/cx';
import { stopAll, toggleVoice } from '../lib/converse';
import { useLlivel } from '../store/llivel';
import { post } from '../lib/channel';
import { PresenceControls } from './PresenceControls';
import { MicButton, StopButton } from './scene-buttons';

/** Segments of the microphone meter and the quietest level it shows. */
const SEGMENTS = 14;
const FLOOR_DB = -60;

/** The store keeps the loudness as min(1, rms × 6); the meter shows it in decibels like a recorder does. */
export const levelDb = (level: number): number => Math.max(FLOOR_DB, Math.round(20 * Math.log10(Math.max(level / 6, 1e-6))));

/** While she listens: a row of segments and «LVL −32 dB» (Rose's microphone strip), so it is plain the microphone hears you. */
function MicMeter() {
  const level = useLlivel((s) => s.level);
  const db = levelDb(level);
  const lit = Math.round(((db - FLOOR_DB) / -FLOOR_DB) * SEGMENTS);
  return (
    <span className="micmeter mono" aria-label={`уровень микрофона ${db} дБ`}>
      <span className="micmeter__bar" aria-hidden>
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <i key={i} className={cx(i < lit && 'on', i >= SEGMENTS - 3 && 'hot')} />
        ))}
      </span>
      LVL {db} dB
    </span>
  );
}

/** The microphone that is always at hand: a round chrome button, a line of what she said, Ctrl+Space from any screen. */
export function VoiceHud() {
  const mode = useLlivel((s) => s.mode);
  const hud = useLlivel((s) => s.hud);
  const problem = useLlivel((s) => s.problem);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === 'Space') {
        e.preventDefault();
        // floating over the screen, the voice lives in that window: ask it to listen
        if (useLlivel.getState().overlay) post({ t: 'talk' });
        else void toggleVoice();
      } else if (e.key === 'Escape' && useLlivel.getState().mode !== 'idle') {
        void stopAll();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const overlay = useLlivel((s) => s.overlay);
  const showLine = hud && now - hud.at < (mode === 'speaking' ? 60_000 : 12_000);
  const label = mode === 'listening' ? 'слушаю…' : mode === 'thinking' ? 'думаю…' : mode === 'speaking' ? 'говорю' : null;
  return (
    <div className="voicehud">
      {(showLine || problem || label) && (
        <div className={cx('voicehud__line', problem && 'voicehud__line--problem')}>
          {problem ? problem : label ? <span className="mono">{label}</span> : null}
          {!problem && mode === 'listening' && <MicMeter />}
          {!problem && showLine && <span>{hud!.text.length > 220 ? `${hud!.text.slice(0, 219)}…` : hud!.text}</span>}
        </div>
      )}
      {mode !== 'idle' && (
        <StopButton active onClick={() => void stopAll()}>
          ■
        </StopButton>
      )}
      {/* floating over the screen, the small window has these switches: two sets in one corner were confusing (26.11) */}
      {!overlay && <PresenceControls />}
      <MicButton on={mode === 'listening'} onClick={() => (useLlivel.getState().overlay ? post({ t: 'talk' }) : void toggleVoice())} title="Голос: Ctrl+Пробел" label="Говорить с Лливель" />
    </div>
  );
}
