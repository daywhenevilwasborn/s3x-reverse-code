import { z } from 'zod';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';

/**
 * The mechanic «Планка растёт» (23.12). The map's targets were set once, and by 23.12 seven of its eleven parts had
 * stood at «no gap» for ten days: the scout then goes round the parts with nothing to aim at, and «at the target» says
 * nothing about growth. A part that held its bar for a week gets the next step of it; its gap opens again, and the
 * scout and the headquarters have where to look. One step at a time, never past the last one, never lowered by code: a
 * bar that is not reached just shows its gap. Each step is a system change with its undo; an undone step is not taken
 * again for a month. The steps are here and nowhere else.
 */
export const BAR_STEPS = {
  /** of the office's work decided downstream, the share taken further */
  'office.taken': [0.6, 0.7, 0.8, 0.9],
  /** of all its work, the share no record downstream can judge */
  'office.unseen': [0.5, 0.4, 0.3, 0.2],
  /** how often the review keys agree with the owner */
  'judging.keys': [0.8, 0.85, 0.9, 0.95],
  /** knowledge cards that got an answer: used, or looked at and not needed */
  'knowledge.settled': [0.5, 0.6, 0.7, 0.8, 0.9],
} as const;
export type BarKey = keyof typeof BAR_STEPS;

export const BAR_HOLD_DAYS = 7;
const UNDONE_DAYS = 30;
const DAY = 86_400_000;

/** the parts of the map whose bars rise, with how many steps each has */
const PARTS: Record<string, number> = { office: 4, judging: 4, knowledge: 5 };
const PART_NAME: Record<string, string> = { office: 'Офис', judging: 'Оценка', knowledge: 'Разведка' };

const levelKey = (area: string): string => `bar:${area}`;
const sinceKey = (area: string): string => `bar.at:${area}`;
const undoneKey = (area: string): string => `bar.no:${area}`;

const meta = (db: Db, key: string): string | null =>
  hasTable(db, 'agent_meta') ? ((db.prepare('SELECT value FROM agent_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null) : null;
const setMeta = (db: Db, key: string, value: string): void => {
  db.prepare('INSERT INTO agent_meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
};

export const barLevel = (db: Db, area: string): number => Math.max(0, Math.min((PARTS[area] ?? 1) - 1, Number(meta(db, levelKey(area)) ?? 0) || 0));

/** The bar in force now. */
export function barOf(db: Db, key: BarKey): number {
  const steps = BAR_STEPS[key];
  return steps[Math.min(barLevel(db, key.split('.')[0]!), steps.length - 1)]!;
}

export function risingBarActions(ctx: AppContext): ActionKind[] {
  return [
    defineAction({
      kind: 'mech.bar.raise',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ area: z.enum(['office', 'judging', 'knowledge']), to: z.number().int().min(1).max(8) }),
      describe: (p) => ({ title: `Планка «${PART_NAME[p.area]}» выше: ступень ${p.to + 1}`, preview: `держалась ${BAR_HOLD_DAYS} дней без отставания` }),
      execute: (p) => `планка «${PART_NAME[p.area]}»: ступень ${p.to + 1}`,
      autonomy: {
        level: 4,
        run: (p) => {
          const undo = { area: p.area, level: barLevel(ctx.db, p.area), since: meta(ctx.db, sinceKey(p.area)) ?? '' };
          setMeta(ctx.db, levelKey(p.area), String(p.to));
          setMeta(ctx.db, sinceKey(p.area), ctx.clock.now().toISOString());
          ctx.events.emit({ type: 'data:changed', namespace: 'habitat' });
          return { message: `планка «${PART_NAME[p.area]}» выросла: ступень ${p.to + 1} из ${PARTS[p.area]}`, undo };
        },
        undo: (data) => {
          const { area, level, since } = data as { area: string; level: number; since: string };
          setMeta(ctx.db, levelKey(area), String(level));
          setMeta(ctx.db, sinceKey(area), since);
          setMeta(ctx.db, undoneKey(area), ctx.clock.now().toISOString());
          ctx.events.emit({ type: 'data:changed', namespace: 'habitat' });
          return `планка «${PART_NAME[area]}» снова на ступени ${level + 1}; сама не вырастет ${UNDONE_DAYS} дней`;
        },
      },
    }),
  ];
}

/** The pass (once an hour, after the map's snapshot): a part at «no gap» on each of the last days gets its next step. */
export function risingBarPass(ctx: AppContext, now: Date): number {
  if (!ctx.settings.get().reverse.mechanics.risingBar || !hasTable(ctx.db, 'cardinal_area_days')) return 0;
  const from = new Date(now.getTime() - (BAR_HOLD_DAYS - 1) * DAY).toISOString().slice(0, 10);
  let raised = 0;
  for (const area of Object.keys(PARTS) as ('office' | 'judging' | 'knowledge')[]) {
    const level = barLevel(ctx.db, area);
    if (level + 1 >= PARTS[area]!) continue;
    const since = meta(ctx.db, sinceKey(area));
    if (since && now.getTime() - Date.parse(since) < BAR_HOLD_DAYS * DAY) continue;
    const undone = meta(ctx.db, undoneKey(area));
    if (undone && now.getTime() - Date.parse(undone) < UNDONE_DAYS * DAY) continue;
    const days = ctx.db.prepare('SELECT deficit FROM cardinal_area_days WHERE area = ? AND day >= ?').all(area, from) as { deficit: number | null }[];
    // a day with no number (the computer was off, too few records) is not a day held
    if (days.length < BAR_HOLD_DAYS || days.some((d) => d.deficit !== 0)) continue;
    if (ctx.actions.systemChange('mech.bar.raise', { area, to: level + 1 }) !== null) raised += 1;
  }
  return raised;
}
