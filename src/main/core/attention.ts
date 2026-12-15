import type { ToastInput } from '@shared/toast';
import { toDayKey } from '@shared/dates';
import type { ActivityLog } from './activity';
import type { AppState } from './state';
import type { Clock } from './clock';
import type { Notifier } from './context';
import type { SettingsStore } from './settings-store';

/**
 * The owner's attention budget (the mechanic «Бюджет внимания»). Calm toasts — a task done, a note from the system —
 * are shown up to a day's budget; beyond it they are held, written to the activity log, and gathered into one summary
 * card at most every few hours. What needs him is never held: alarms, the outside world (orders, visits), deadlines,
 * an agent waiting for his answer, anything marked new. Off: every toast is shown as before.
 */
export const ATTENTION = {
  /** calm toasts a day */
  perDay: 12,
  /** one summary card at most this often */
  summaryEveryH: 3,
  /** titles named on the summary card */
  named: 3,
} as const;

/** Whether a toast always goes through. Pure. */
export function urgent(n: ToastInput): boolean {
  const kind = n.kind ?? 'system';
  if (n.tone === 'new') return true;
  if (kind === 'signals' || kind === 'deadlines') return true;
  if (kind === 'agents' && n.tone === 'info') return true;
  return false;
}

interface Budget {
  day: string;
  shown: number;
  held: string[];
  summaryAt: number;
}

export function budgetedNotifier(base: Notifier, deps: { state: AppState; clock: Clock; settings: SettingsStore; activity: ActivityLog }): Notifier {
  const key = 'attention.budget';
  const read = (day: string): Budget => {
    const raw = deps.state.get(key);
    const b = raw ? (JSON.parse(raw) as Budget) : null;
    return b && b.day === day ? b : { day, shown: 0, held: [], summaryAt: b?.summaryAt ?? 0 };
  };
  return {
    show(n: ToastInput): void {
      if (!deps.settings.get().reverse.mechanics.attention || urgent(n)) {
        base.show(n);
        return;
      }
      const now = deps.clock.now();
      const b = read(toDayKey(now));
      if (b.shown < ATTENTION.perDay) {
        b.shown++;
        deps.state.set(key, JSON.stringify(b));
        base.show(n);
        return;
      }
      b.held.push(n.title);
      deps.activity.add('core', 'attention.held', { title: n.title, body: n.body });
      if (now.getTime() - b.summaryAt >= ATTENTION.summaryEveryH * 3_600_000) {
        const names = b.held.slice(-ATTENTION.named).map((t) => t.replace(/^>\s*/, '')).join(' · ');
        base.show({ title: `Тихо отложено: ${b.held.length}`, body: `сверх ${ATTENTION.perDay} в день, всё в журнале событий — ${names}`, kind: 'system', tone: 'neutral' });
        b.summaryAt = now.getTime();
        b.held = [];
      }
      deps.state.set(key, JSON.stringify(b));
    },
    ...(base.tap ? { tap: base.tap.bind(base) } : {}),
  };
}
