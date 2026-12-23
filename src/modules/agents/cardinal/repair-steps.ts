import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { truncate } from '@shared/text';
import { painSignals } from './pain-steps';
import { changeProblem, fixPrompt, nightWindow, parseFix, parseReview, repairable, REPAIR, Repairs, reviewPrompt, type RepairRow } from './repair';
import { realWorld, repairDir, type RepairWorld } from './repair-world';

// The Repairer's steps (repair.ts): the journal kinds `mech.repair.*` and the pass that moves the repairs along.

const repairsOf = (ctx: AppContext): Repairs => new Repairs(ctx.db, () => ctx.clock.now());

/** where the terminal leaves its verdicts: one JSON file per look (scripts/repair-review.mjs writes them) */
export const reviewsFolder = (ctx: AppContext): string => join(ctx.paths.dataDir, 'repair', 'reviews');

let world: RepairWorld | null = null;
const worldOf = (): RepairWorld => (world ??= realWorld());

const hhmm = (d: Date): string => `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${d.toTimeString().slice(0, 5)}`;

export function repairActions(ctx: AppContext): ActionKind[] {
  return [
    defineAction({
      kind: 'mech.repair.queue',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ painId: z.number().int().positive(), job: z.string().max(80), label: z.string().max(200), error: z.string().max(400) }),
      describe: (p) => ({ title: `Ремонтник берёт беду: ${p.label}`, preview: p.error }),
      execute: (p) => `в очереди ремонта: ${p.label}`,
      autonomy: {
        level: 4,
        run: (p) => {
          const id = repairsOf(ctx).queue({ id: p.painId, job: p.job, label: p.label, error: p.error });
          return { message: `ремонт #${id}: ${p.label}`, undo: { id } };
        },
        undo: (data) => {
          const { id } = data as { id: number };
          const r = repairsOf(ctx).get(id);
          if (!r) return 'ремонта уже нет';
          if (r.status !== 'queued') return `ремонт #${id} уже идёт (${r.status}) — его откатывает проверка, не очередь`;
          repairsOf(ctx).set(id, { status: 'cancelled' });
          return `ремонт #${id} отменён`;
        },
      },
    }),
    defineAction({
      kind: 'mech.repair.install',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ id: z.number().int().positive(), sha: z.string().regex(/^[0-9a-f]{40}$/), label: z.string().max(200) }),
      describe: (p) => ({ title: `Ремонт #${p.id} ставится: ${p.label}`, preview: p.sha.slice(0, 7) }),
      execute: (p) => `ремонт #${p.id} ставится`,
      autonomy: {
        level: 4,
        run: (p) => {
          // the install itself is started by the pass right after this entry (installReady)
          repairsOf(ctx).set(p.id, { status: 'installing', commit_sha: p.sha });
          return { message: `ремонт #${p.id} ставится (${p.sha.slice(0, 7)})`, undo: { id: p.id } };
        },
        // the undo is the same as the terminal's «bad»: revert on main and install again, at the next pass
        undo: (data) => {
          const { id } = data as { id: number };
          repairsOf(ctx).set(id, { eye_verdict: 'bad', eye_by: 'откат в Настройках', eye_at: ctx.clock.now().toISOString() });
          return `ремонт #${id} будет откачен на следующем проходе`;
        },
      },
    }),
  ];
}

/** The terminal's verdicts: the files of the reviews folder, each read once. Returns how many. */
export function takeReviews(ctx: AppContext): number {
  const dir = reviewsFolder(ctx);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    return 0;
  }
  const repairs = repairsOf(ctx);
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const path = join(dir, f);
    try {
      const v = z
        .object({ id: z.number().int().positive(), verdict: z.enum(['ok', 'bad']), by: z.string().min(1).max(40), note: z.string().max(1000).default(''), lesson: z.string().max(400).default('') })
        .parse(JSON.parse(readFileSync(path, 'utf8')));
      const r = repairs.get(v.id);
      if (r) {
        repairs.set(v.id, { eye_verdict: v.verdict, eye_by: v.by, eye_note: v.note, eye_at: ctx.clock.now().toISOString() });
        if (v.verdict === 'bad') repairs.lesson(v.id, v.lesson || v.note || `ремонт #${v.id} признан плохим`, v.by);
        else if (v.lesson) repairs.lesson(v.id, v.lesson, v.by);
        ctx.activity.add('agents', 'repair.judged', { id: v.id, verdict: v.verdict, by: v.by });
        n++;
      }
    } catch (error) {
      ctx.log.warn(`repair review ${f} unreadable`, error);
    }
    try {
      unlinkSync(path);
    } catch {
      /* gone already */
    }
  }
  return n;
}

const ACTIVE = ['queued', 'fixing', 'checking', 'reviewing'] as const;

/** One repair from the queue to «ready» (or to where it stopped). */
async function runRepair(ctx: AppContext, w: RepairWorld, r: RepairRow): Promise<void> {
  const repairs = repairsOf(ctx);
  let place: { dir: string; branch: string; base: string } | null = null;
  const stop = async (fields: Partial<RepairRow>, note: string) => {
    repairs.set(r.id, fields);
    if (place) await w.cleanup(place.dir, place.branch).catch(() => undefined);
    w.notify(`${hhmm(ctx.clock.now())} · ремонт #${r.id} «${r.label}»: ${note}`);
    ctx.activity.add('agents', 'repair.stopped', { id: r.id, status: fields.status ?? null, note: truncate(note, 200) });
  };
  try {
    repairs.set(r.id, { status: 'fixing' });
    place = await w.prepare(r.id);
    repairs.set(r.id, { branch: place.branch, base_sha: place.base });
    const signal = painSignals(ctx).find((s) => s.id === r.pain_id);
    const found = signal?.fix ? `${signal.fix.title}${signal.fix.url ? ` (${signal.fix.url})` : ''}` : '';
    const answer = parseFix(await w.fix(place.dir, fixPrompt(r, { hint: signal?.hint ?? '', hours: signal?.hours ?? 0, found }, repairs.lessons())));
    repairs.set(r.id, { cause: answer.cause, summary: answer.summary });
    const change = await w.changes(place.dir, place.base);
    repairs.set(r.id, { files: change.files.join('\n') });
    if (!answer.fixed) {
      await stop({ status: 'nofix' }, `не в коде — ${answer.owner || answer.cause || 'Глаз не нашёл причину в коде'}`);
      return;
    }
    const problem = changeProblem(change.files, change.lines, change.diff);
    if (problem) {
      await stop({ status: 'rejected', review_note: problem }, `отклонён до проверок: ${problem}`);
      return;
    }
    repairs.set(r.id, { status: 'checking' });
    const checks = await w.check(place.dir);
    repairs.set(r.id, { checks: truncate(checks.report, 2000) });
    if (!checks.ok) {
      await stop({ status: 'failed' }, `проверки красные: ${truncate(checks.report.split('\n')[0] ?? '', 160)}`);
      return;
    }
    repairs.set(r.id, { status: 'reviewing' });
    const review = parseReview(await w.review(reviewPrompt({ ...r, cause: answer.cause, summary: answer.summary }, change.diff)));
    repairs.set(r.id, { review_verdict: review.verdict, review_note: review.note });
    if (review.verdict !== 'ok') {
      repairs.lesson(r.id, `второй взгляд отклонил ремонт «${r.label}»: ${review.note}`, 'второй взгляд');
      await stop({ status: 'rejected' }, `второй взгляд против: ${truncate(review.note, 200)}`);
      return;
    }
    const sha = await w.commit(
      place.dir,
      `repair #${r.id}: ${truncate(r.label, 60)}\n\nБеда: ${truncate(r.error, 200)}\nПричина: ${answer.cause}\nПравка: ${answer.summary}\nПроверки: ${checks.report}\nВторой взгляд: ок — ${review.note}\n\nCo-Authored-By: Claude Sonnet <noreply@anthropic.com>`,
    );
    repairs.set(r.id, { status: 'ready', commit_sha: sha });
    w.notify(`${hhmm(ctx.clock.now())} · ремонт #${r.id} «${r.label}» готов (${sha.slice(0, 7)}): ${truncate(answer.summary, 160)} — встанет ночью; проверьте: MCP repairs, вердикт scripts/repair-review.mjs ${r.id} ok|bad`);
    ctx.activity.add('agents', 'repair.ready', { id: r.id, sha: sha.slice(0, 7) });
  } catch (error) {
    await stop({ status: 'failed', checks: truncate(String(error instanceof Error ? error.message : error), 600) }, `сорвался: ${truncate(String(error instanceof Error ? error.message : error), 160)}`);
  }
}

/** A passed repair into the installed REVERSE: main moved meanwhile → rebased and checked again first. */
async function installReady(ctx: AppContext, w: RepairWorld, r: RepairRow): Promise<void> {
  const repairs = repairsOf(ctx);
  const main = await w.main();
  if (!main.ready) {
    ctx.activity.add('agents', 'repair.waits', { id: r.id, why: main.why });
    return;
  }
  const dir = repairDir(r.id);
  if (!r.branch || !r.commit_sha) {
    repairs.set(r.id, { status: 'failed', checks: 'нет ветки ремонта' });
    return;
  }
  if (r.base_sha !== main.head) {
    // the day's work went into main after the repair was made: the repair goes on top of it and is checked again
    if (!(await w.rebase(dir, main.head))) {
      repairs.set(r.id, { status: 'failed', checks: 'не лёг поверх свежего main (конфликт)' });
      await w.cleanup(dir, r.branch).catch(() => undefined);
      w.notify(`${hhmm(ctx.clock.now())} · ремонт #${r.id} «${r.label}»: не лёг поверх свежего main — не ставлю`);
      return;
    }
    const again = await w.check(dir);
    if (!again.ok) {
      repairs.set(r.id, { status: 'failed', checks: truncate(`после свежего main: ${again.report}`, 2000) });
      await w.cleanup(dir, r.branch).catch(() => undefined);
      w.notify(`${hhmm(ctx.clock.now())} · ремонт #${r.id} «${r.label}»: поверх свежего main проверки красные — не ставлю`);
      return;
    }
    repairs.set(r.id, { base_sha: main.head });
  }
  const sha = await w.merge(r.branch);
  await w.cleanup(dir, r.branch).catch(() => undefined);
  if (ctx.actions.systemChange('mech.repair.install', { id: r.id, sha, label: truncate(r.label, 200) }) !== null) {
    w.install();
    w.notify(`${hhmm(ctx.clock.now())} · ремонт #${r.id} «${r.label}» в main (${sha.slice(0, 7)}), ставится; база копируется в момент установки`);
  }
}

/** A repair the terminal judged bad after it was installed: reverted on main and installed again. */
async function revertBad(ctx: AppContext, w: RepairWorld, r: RepairRow): Promise<void> {
  if (!r.commit_sha) return;
  const main = await w.main();
  if (!main.ready) return;
  const sha = await w.revert(r.commit_sha);
  repairsOf(ctx).set(r.id, { status: 'reverted' });
  w.install();
  w.notify(`${hhmm(ctx.clock.now())} · ремонт #${r.id} «${r.label}» откачен (${sha.slice(0, 7)}) по вердикту ${r.eye_by ?? '?'}: ${truncate(r.eye_note, 160)}`);
  ctx.activity.add('agents', 'repair.reverted', { id: r.id, by: r.eye_by });
}

let busy = false;

/**
 * One pass (every 15 minutes, after the pain ladder). Verdicts of the terminal are always taken; the rest waits in
 * «Тишина» or with the mechanic off. At most one repair runs at a time; the pass itself never waits for it.
 * `appStartedAt` tells an install that went through (REVERSE was restarted after it) from one that did not.
 */
export async function repairPass(ctx: AppContext, silent: boolean, appStartedAt: number, w: RepairWorld = worldOf()): Promise<void> {
  takeReviews(ctx);
  const repairs = repairsOf(ctx);
  const now = ctx.clock.now();
  for (const r of repairs.byStatus('installing')) {
    if (appStartedAt > Date.parse(r.updated_at)) {
      repairs.set(r.id, { status: 'installed', installed_at: now.toISOString() });
      w.notify(`${hhmm(now)} · ремонт #${r.id} «${r.label}» установлен — ждёт проверки Глаза или Лливель`);
    } else if (now.getTime() - Date.parse(r.updated_at) > 60 * 60_000) {
      repairs.set(r.id, { status: 'failed', checks: 'установка не дошла: REVERSE не перезапустился (смотри D:/s3x-repair/install.log)' });
    }
  }
  if (silent || !ctx.settings.get().reverse.mechanics.repairer || busy) return;
  busy = true;
  try {
    for (const r of repairs.byStatus('installed', 'ready')) {
      if (r.eye_verdict !== 'bad') continue;
      if (r.status === 'installed') await revertBad(ctx, w, r);
      else {
        repairs.set(r.id, { status: 'rejected' });
        if (r.branch) await w.cleanup(repairDir(r.id), r.branch).catch(() => undefined);
      }
    }
    for (const r of repairs.byStatus('ready')) {
      if (now.getTime() - Date.parse(r.updated_at) > REPAIR.readyDays * 86_400_000) {
        repairs.set(r.id, { status: 'cancelled', checks: `${r.checks}\nне встал за ${REPAIR.readyDays} дня — устарел` });
        if (r.branch) await w.cleanup(repairDir(r.id), r.branch).catch(() => undefined);
      }
    }
    // a new trouble for the queue: one a pass, the day's cap, never two at once
    if (!repairs.byStatus(...ACTIVE).length && repairs.today() < REPAIR.perDay) {
      const s = painSignals(ctx).find((p) => repairable(p) && !repairs.hasFor(p.id));
      if (s) ctx.actions.systemChange('mech.repair.queue', { painId: s.id, job: s.job, label: truncate(s.label, 200), error: truncate(s.error, 400) });
    }
    const next = repairs.byStatus('queued')[0];
    if (next) await runRepair(ctx, w, next);
    if (nightWindow(now)) {
      const ready = repairs.byStatus('ready')[0];
      if (ready) await installReady(ctx, w, ready);
    }
  } catch (error) {
    ctx.log.warn('repair pass failed', error);
  } finally {
    busy = false;
  }
}

/** For «Среда» and MCP: the repairs, newest first. */
export const repairList = (ctx: AppContext, limit = 30): RepairRow[] => repairsOf(ctx).list(limit);
