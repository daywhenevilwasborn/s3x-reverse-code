import { z } from 'zod';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { hasTable } from '@main/db/util';
import { nowIso } from '@main/core/clock';
import { truncate } from '@shared/text';
import { DeskError } from '@shared/ipc';
import type { AgentsService } from '../service';
import { Archive, stemsOf } from './archive';
import { CARDINAL_AREAS } from './cardinal-map';
import { snapshotTree } from './knowledge-tree';
import { TERMINAL_QUEST } from './quest-goals';
import { branchesOf, ensureBranches } from './tree-branches';

/**
 * The mechanic «Древо растёт» (23.12): the Cardinal's map changes by itself. A new branch grows out of a knowledge card
 * the headquarters read (at most two a time, four grown ones to a part); a branch the scout left empty-handed again and
 * again dries up, and the scout stops going there; a card nobody needed for six weeks, or one the headquarters shows the
 * system already has, gets its answer. Every step is a system change with its undo, and an undone one is not repeated.
 */
export const TREE = {
  /** visits without one useful card, and the branch is dry; so many branches a day */
  dryAfter: 4,
  dryPerDay: 2,
  /** a part keeps at least so many living branches: the last ones never dry */
  keepLive: 2,
  /** grown branches in one part */
  grownMax: 4,
  /** new branches, and answers, from one plan of the headquarters */
  growAtOnce: 2,
  answersAtOnce: 5,
  /** a card with no answer for so long is let go, so many in a day */
  letGoDays: 45,
  letGoPerDay: 3,
} as const;
const DAY = 86_400_000;
const KEEP = (card: number): string => `tree.keep:${card}`;

const AREA_KEYS = CARDINAL_AREAS.map((a) => a.key) as [string, ...string[]];
const nameOf = (key: string): string => CARDINAL_AREAS.find((a) => a.key === key)?.short ?? key;
const on = (ctx: AppContext): boolean => ctx.settings.get().reverse.mechanics.treeGrowth;
const changed = (ctx: AppContext): void => {
  ctx.events.emit({ type: 'data:changed', namespace: 'agents' });
  ctx.events.emit({ type: 'data:changed', namespace: 'habitat' });
};

export function treeActions(ctx: AppContext): ActionKind[] {
  const archive = (): Archive => new Archive(ctx.db, () => ctx.clock.now());
  return [
    defineAction({
      kind: 'mech.tree.grow',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ area: z.enum(AREA_KEYS), text: z.string().trim().min(8).max(160), query: z.string().trim().max(200), why: z.string().max(400), card: z.number().int().positive() }),
      describe: (p) => ({ title: `Новая ветка «${nameOf(p.area)}»: ${p.text}`, preview: p.why }),
      execute: (p) => `новая ветка «${nameOf(p.area)}»: ${p.text}`,
      autonomy: {
        level: 4,
        run: (p) => {
          const at = nowIso(ctx.clock);
          const id = Number(ctx.db.prepare('INSERT INTO cardinal_branches (area, text, query, why, card, grown, created_at, changed_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)').run(p.area, p.text, p.query, p.why, p.card, at, at).lastInsertRowid);
          changed(ctx);
          return { message: `выросла ветка «${nameOf(p.area)}»: ${p.text} (из знания #${p.card})`, undo: { id } };
        },
        undo: (data) => {
          // the row stays as a dry one: the same branch is not offered again
          ctx.db.prepare("UPDATE cardinal_branches SET state = 'dry', changed_at = ? WHERE id = ?").run(nowIso(ctx.clock), (data as { id: number }).id);
          changed(ctx);
          return 'ветка снята; разведчик туда не пойдёт';
        },
      },
    }),
    defineAction({
      kind: 'mech.tree.dry',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ area: z.enum(AREA_KEYS), text: z.string().min(1).max(200), visits: z.number().int().min(0) }),
      describe: (p) => ({ title: `Ветка высохла «${nameOf(p.area)}»: ${p.text}`, preview: `разведчик был там ${p.visits} раз и полезного не принёс` }),
      execute: (p) => `ветка высохла: ${p.text}`,
      autonomy: {
        level: 4,
        run: (p) => {
          if (!ctx.db.prepare("UPDATE cardinal_branches SET state = 'dry', changed_at = ? WHERE area = ? AND text = ? AND state = 'live'").run(nowIso(ctx.clock), p.area, p.text).changes) throw new Error('живой ветки с таким именем нет');
          changed(ctx);
          return { message: `ветка «${nameOf(p.area)}» высохла: ${p.text} (заходов ${p.visits}, знаний нет)`, undo: { area: p.area, text: p.text } };
        },
        undo: (data) => {
          const { area, text } = data as { area: string; text: string };
          ctx.db.prepare("UPDATE cardinal_branches SET state = 'live', visits = 0, changed_at = ? WHERE area = ? AND text = ?").run(nowIso(ctx.clock), area, text);
          changed(ctx);
          return `ветка снова живая: ${text}`;
        },
      },
    }),
    defineAction({
      kind: 'mech.tree.answer',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ item: z.number().int().positive(), note: z.string().trim().min(3).max(400) }),
      describe: (p) => ({ title: `Знание #${p.item} не нужно`, preview: p.note }),
      execute: (p) => `знание #${p.item}: не нужно`,
      autonomy: {
        level: 4,
        run: (p) => {
          const it = archive().get(p.item);
          if (!it || it.settled || it.layer !== 'knowledge' || !archive().settle(p.item, 'dropped', p.note)) throw new Error(`#${p.item} — не знание без ответа`);
          changed(ctx);
          return { message: `знание #${p.item} «${truncate(it.title, 80)}» не нужно: ${p.note}`, undo: { item: p.item } };
        },
        undo: (data) => {
          const { item } = data as { item: number };
          archive().unsettle(item);
          ctx.state.set(KEEP(item), '1');
          changed(ctx);
          return `знание #${item} снова ждёт ответа; само больше не отпадёт`;
        },
      },
    }),
  ];
}

/** The hourly pass, with the map's snapshot: what dried up, what waited too long, and today's count. */
export function treePass(ctx: AppContext, now: Date): { dried: number; letGo: number } {
  const out = { dried: 0, letGo: 0 };
  if (!hasTable(ctx.db, 'cardinal_branches')) return out;
  ensureBranches(ctx.db, CARDINAL_AREAS, now);
  if (on(ctx)) {
    const useful = new Set(
      (ctx.db.prepare("SELECT DISTINCT topic FROM archive_items WHERE layer IN ('knowledge', 'rule')").all() as { topic: string }[]).map((r) => r.topic.replace(/(?:…|\.{3})$/, '')),
    );
    const today = now.toISOString().slice(0, 10);
    const dryKey = `tree.dry.${today}`;
    let mayDry = TREE.dryPerDay - Number(ctx.state.get(dryKey) ?? 0);
    for (const a of CARDINAL_AREAS) {
      if (mayDry <= 0) break;
      const live = branchesOf(ctx.db, a).filter((b) => !b.dry);
      const gave = (text: string): boolean => [...useful].some((t) => `Кардинал · ${a.name}: ${text}`.startsWith(t) && t.length > `Кардинал · ${a.name}: `.length);
      const dead = live.length > TREE.keepLive ? live.find((b) => b.visits >= TREE.dryAfter && !gave(b.text)) : undefined;
      if (dead && ctx.actions.systemChange('mech.tree.dry', { area: a.key, text: dead.text, visits: dead.visits }) !== null) {
        out.dried += 1;
        mayDry -= 1;
      }
    }
    if (out.dried) ctx.state.set(dryKey, String(TREE.dryPerDay - mayDry));
    const day = `tree.letgo.${today}`;
    let left = TREE.letGoPerDay - Number(ctx.state.get(day) ?? 0);
    const old = ctx.db
      .prepare("SELECT id FROM archive_items WHERE layer = 'knowledge' AND settled = '' AND proposal_id IS NULL AND score < 3 AND updated_at < ? ORDER BY id")
      .all(new Date(now.getTime() - TREE.letGoDays * DAY).toISOString()) as { id: number }[];
    for (const c of old) {
      if (left <= 0) break;
      if (ctx.state.get(KEEP(c.id))) continue;
      if (ctx.actions.systemChange('mech.tree.answer', { item: c.id, note: `за ${TREE.letGoDays} дней никому не понадобилось` }) === null) continue;
      out.letGo += 1;
      left -= 1;
    }
    if (out.letGo) ctx.state.set(day, String(TREE.letGoPerDay - left));
  }
  snapshotTree(ctx.db, now, ctx.settings.get().reverse.mechanics);
  return out;
}

/** Two branches say the same when most of the shorter one's words are in the other. */
function alike(a: string, b: string): boolean {
  const x = stemsOf(a);
  const y = stemsOf(b);
  const small = Math.min(x.size, y.size);
  if (!small) return false;
  let common = 0;
  for (const w of x) if (y.has(w)) common += 1;
  return common / small >= 0.6;
}

/** What the headquarters says about the tree in its plan: new branches out of cards, and cards the system already covers. */
export function applyTree(ctx: AppContext, plan: Record<string, unknown>, usable: ReadonlySet<number>): string[] {
  if (!on(ctx) || !hasTable(ctx.db, 'cardinal_branches')) return [];
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  let grown = 0;
  let answered = 0;
  for (const b of list(plan['branches'])) {
    if (grown >= TREE.growAtOnce) break;
    const area = CARDINAL_AREAS.find((a) => a.key === str(b['area']).toLowerCase() || a.name === str(b['area']));
    const text = str(b['text']).replace(/[.;\s]+$/, '');
    const card = Number(b['card']);
    // a branch grows out of a card the system really has: no card, no branch
    if (!area || text.length < 8 || text.length > 160 || !usable.has(card)) continue;
    const own = branchesOf(ctx.db, area);
    if (own.filter((x) => x.grown && !x.dry).length >= TREE.grownMax || own.some((x) => alike(x.text, text))) continue;
    if (ctx.actions.systemChange('mech.tree.grow', { area: area.key, text, query: truncate(str(b['query']), 200), why: truncate(str(b['why']), 400), card }) !== null) grown += 1;
  }
  for (const a of list(plan['answers'])) {
    if (answered >= TREE.answersAtOnce) break;
    const item = Number(a['card']);
    const why = str(a['why']);
    if (!usable.has(item) || why.length < 10 || ctx.state.get(KEEP(item))) continue;
    if (ctx.actions.systemChange('mech.tree.answer', { item, note: truncate(`${why} (штаб)`, 400) }) !== null) answered += 1;
  }
  return grown + answered ? [`древо: новых веток ${grown}, знаний с ответом «не нужно» ${answered}`] : [];
}

/** The owner's click on a bud: «вырастить» makes it a quest for the terminal with his «да», «не нужно» lets it go. */
export function answerBud(ctx: AppContext, svc: AgentsService, card: number, how: 'grow' | 'drop'): string {
  const archive = new Archive(ctx.db, () => ctx.clock.now());
  const it = archive.get(card);
  if (!it || it.layer !== 'knowledge' || it.settled || it.proposalId !== null) throw new DeskError('NOT_FOUND', 'эта почка уже получила ответ');
  if (how === 'drop') {
    const done = ctx.actions.systemChange('mech.tree.answer', { item: card, note: 'снято тобой на древе' });
    if (done === null) throw new DeskError('CONFLICT', 'не вышло снять: посмотри журнал');
    return `знание #${card} снято; вернуть можно в журнале решений`;
  }
  const hq = svc.bySlug('llivel');
  if (!hq) throw new DeskError('NOT_FOUND', 'в офисе нет штаба');
  const at = nowIso(ctx.clock);
  const title = truncate(`${TERMINAL_QUEST}внедрить: ${it.title}`, 200);
  const brief = truncate([it.benefit, it.summary, it.url].filter(Boolean).join('\n'), 2000);
  const ins = ctx.db
    .prepare('INSERT OR IGNORE INTO agent_proposals (fingerprint, agent_id, title, brief, why, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`quest:card:${card}`, hq.id, title, brief, `квест S3X://SYSTEM: твой клик на древе · знания #${card}`, at);
  if (!ins.changes) throw new DeskError('CONFLICT', 'квест по этому знанию уже был');
  const quest = Number(ins.lastInsertRowid);
  ctx.db.prepare("INSERT INTO archive_quests (proposal_id, who, cards, created_at) VALUES (?, 'terminal', ?, ?)").run(quest, JSON.stringify([card]), at);
  archive.use([card], quest);
  svc.ownerDesk.proposalAct(quest, true);
  changed(ctx);
  return `квест #${quest} ждёт Лливель или Глаза в терминале`;
}
