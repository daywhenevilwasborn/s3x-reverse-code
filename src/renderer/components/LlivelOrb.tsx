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
  // what waits for him: letters approved and queued in a mailbox that sends by itself are neither his nor in line
  const waiting = list.reduce((n, a) => n + a.waitingOwner, 0);
  const queued = list.reduce((n, a) => n + (a.open - a.running - a.waiting), 0);
  const isPaused = paused.data?.paused === true;
  const state: OrbState = isPaused ? 'paused' : waiting > 0 ? 'attention' : running > 0 ? 'working' : 'idle';
  const label = isPaused ? 'пауза' : running > 0 ? `в работе: ${running}` : waiting > 0 ? `ждёт «да»: ${waiting}` : queued > 0 ? `в очереди: ${queued}` : 'слушаю';
  return { state, running, waiting, queued, label };
}

/**
 * The office state as a small line with her sign. It used to be a second orb; now the presence is ONE orb for the
 * whole app (PresenceLayer), and places that showed a copy show this status instead, so nobody sees two of her.
 */
export function LlivelOrb({ showLabel = false, onClick }: { size?: number; showLabel?: boolean; onClick?: () => void }) {
  const o = useOrb();
  return (
    <button type="button" className={cx('orbchip mono', `orbchip--${o.state}`, onClick && 'orbchip--click')} onClick={onClick} title={`Лливель · ${o.label}`} aria-label={`Лливель: ${o.label}`}>
      <span className="orbchip__dot" aria-hidden>
        <Sigil name="spade" size={12} />
      </span>
      {showLabel && <span className="orbchip__label">{o.label}</span>}
      {o.waiting > 0 && <span className="orb__badge">{o.waiting}</span>}
    </button>
  );
}
