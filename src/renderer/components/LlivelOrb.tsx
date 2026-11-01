import { agentsContract } from '@modules/agents/contract';
import { api } from '../lib/api';
import { cx } from '../lib/cx';
import { useQuery } from '../lib/use-query';
import { Sigil } from './glyphs';

const agents = api(agentsContract);

export type OrbState = 'idle' | 'working' | 'attention' | 'paused';

/** What the office is doing, as one word for the orb (the numbers come from the database, nothing is animated for show). */
export function useOrb(): { state: OrbState; running: number; waiting: number; queued: number; label: string } {
  const overview = useQuery(() => agents.overview(), [], ['agents']);
  const paused = useQuery(() => agents.paused(), [], ['agents']);
  const list = overview.data ?? [];
  const running = list.reduce((n, a) => n + a.running, 0);
  const waiting = list.reduce((n, a) => n + a.waiting, 0);
  const queued = list.reduce((n, a) => n + (a.open - a.running - a.waiting), 0);
  const isPaused = paused.data?.paused === true;
  const state: OrbState = isPaused ? 'paused' : waiting > 0 ? 'attention' : running > 0 ? 'working' : 'idle';
  const label = isPaused ? 'пауза' : running > 0 ? `в работе: ${running}` : waiting > 0 ? `ждёт «да»: ${waiting}` : queued > 0 ? `в очереди: ${queued}` : 'слушаю';
  return { state, running, waiting, queued, label };
}

const TICKS = Array.from({ length: 48 }, (_, i) => i);

/**
 * Лливель as a presence: the ring with ticks from the inner layer, the spade sigil in the middle.
 * Quiet when idle, quicker and with a moving arc when the office works, a violet halo when something waits for a human, still when paused.
 */
export function LlivelOrb({ size = 54, showLabel = false, onClick }: { size?: number; showLabel?: boolean; onClick?: () => void }) {
  const o = useOrb();
  return (
    <button type="button" className={cx('orb', `orb--${o.state}`, onClick && 'orb--click', showLabel && 'orb--row')} onClick={onClick} title={`Лливель · ${o.label}`} aria-label={`Лливель: ${o.label}`}>
      <span className="orb__body" style={{ width: size, height: size }}>
        <svg viewBox="-60 -60 120 120" className="orb__svg" aria-hidden>
          <circle className="orb__halo" r={54} />
          <g className="orb__ticks">
            {TICKS.map((i) => (
              <line key={i} x1={0} y1={-50} x2={0} y2={i % 4 === 0 ? -43 : -46} transform={`rotate(${(i * 360) / TICKS.length})`} />
            ))}
          </g>
          <circle className="orb__ring" r={38} />
          <circle className="orb__arc" r={31} />
          <circle className="orb__core" r={22} />
        </svg>
        <span className="orb__sigil">
          <Sigil name="spade" size={Math.round(size * 0.3)} />
        </span>
        {o.waiting > 0 && <span className="orb__badge">{o.waiting}</span>}
      </span>
      {showLabel && <span className="orb__label mono">{o.label}</span>}
    </button>
  );
}
