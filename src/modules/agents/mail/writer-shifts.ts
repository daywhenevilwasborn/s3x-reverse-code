/**
 * When a letter writer gets its next run, and the watch that a writer with work does not stand. The room of a mailbox is
 * the outbox's to count (it knows the letters that wait), so it is handed in.
 */
import type { AppContext } from '@main/core/context';
import type { AgentsService } from '../service';
import type { Mailboxes } from './mailboxes';
import type { MailboxId } from './outbox-types';

/** The words of a writer's run that found nobody to write to (recipes.ts lettersBatch: «empty» and «exhausted»). */
const NO_LEADS = /нет подходящих лидов|не осталось лидов/;
/** The next run of a writer: soon after one that met leads, later after one that met none (an engine was down, the day was full). */
const NUDGE_AFTER_WORK_MS = 40 * 60_000;
const NUDGE_AFTER_NOTHING_MS = 3 * 3_600_000;
/** A writer with a free mailbox and leads waiting that finished nothing for this long stands, whatever the reason. */
const WRITER_STANDS_MS = 12 * 3_600_000;
/** How long such a writer rests unless new leads come (the day's circle still starts it every morning). */
const EMPTY_REST_MS = 12 * 3_600_000;

export class WriterShifts {
  constructor(
    private readonly ctx: AppContext,
    private readonly svc: AgentsService,
    private readonly boxes: Mailboxes,
    /** how many new drafts the mailbox can take now (OutboxService.draftRoom) */
    private readonly roomOf: (id: MailboxId) => { room: number },
  ) {}

  private get db() {
    return this.ctx.db;
  }

  /**
   * The writer of an extra mailbox gets its task by itself (only with autorun on): the day's circle starts the first writer
   * of each country, and the others start on the next free leads whenever their mailbox has room. After a run that met
   * leads the next one comes in forty minutes (three letters a run, half of them declined: at one run in three hours a day
   * of 25 ended with five); after one that met none, in three hours.
   */
  nudge(): number {
    if (this.svc.meta('autorun') !== '1') return 0;
    const now = this.ctx.clock.now();
    let made = 0;
    for (const r of this.boxes.rows()) {
      if (this.roomOf(r.id).room === 0) continue;
      const agent = this.boxes.writer(r.id);
      if (!agent) continue;
      // the first writer of a region starts with the day's circle; after it has run, a place that frees up during the day
      // (a letter dropped, a draft rejected) is refilled the same way as for the extra mailboxes (the day ended 4 of 6)
      if (r.id === r.region) {
        const today = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
        if (!this.db.prepare('SELECT 1 FROM agent_tasks WHERE agent_id = ? AND created_at >= ? LIMIT 1').get(agent.id, today)) continue;
      }
      const busy = this.db.prepare("SELECT 1 FROM agent_tasks WHERE agent_id = ? AND status IN ('queued', 'running') LIMIT 1").get(agent.id);
      const last = Number(this.svc.meta(`nudge.${r.id}`) || 0);
      if (busy || now.getTime() - last < (this.foundLeads(agent.id) ? NUDGE_AFTER_WORK_MS : NUDGE_AFTER_NOTHING_MS)) continue;
      if (this.restsWithoutLeads(agent.id, now)) continue;
      this.svc.setMeta(`nudge.${r.id}`, String(now.getTime()));
      this.svc.createTask(agent.id, `Письма следующим лидам (${this.boxes.label(r.id)})`, `Очередь дошла до ящика «${this.boxes.label(r.id)}»: письма следующим свободным лидам, только для этого ящика. Ничего не отправлять.`, { duty: true });
      made += 1;
    }
    return made;
  }

  /** The writer's last run met leads (it wrote, or read their sites and declined): there is more where they came from. */
  private foundLeads(agentId: number): boolean {
    const last = this.db.prepare('SELECT status, result FROM agent_tasks WHERE agent_id = ? ORDER BY id DESC LIMIT 1').get(agentId) as { status: string; result: string } | undefined;
    return !!last && (last.status === 'done' || last.status === 'waiting') && /^## Лид #|^Пропущены: #/m.test(last.result);
  }

  /**
   * The writer's last run found no lead it could write to, and no new lead has come since: it is not woken again for half a
   * day. Before, it was asked every three hours, each empty run waited for the owner's «да» and the board of США 2 filled
   * with twelve identical «Письма следующим лидам» that all said «в очереди нет подходящих лидов». A run that wrote letters
   * changes nothing here: the mailbox's room still decides (its drafts are in the outbox already, the «да» is for the board).
   */
  private restsWithoutLeads(agentId: number, now: Date): boolean {
    const last = this.db
      .prepare("SELECT result, updated_at FROM agent_tasks WHERE agent_id = ? AND status IN ('done', 'waiting') ORDER BY id DESC LIMIT 1")
      .get(agentId) as { result: string; updated_at: string } | undefined;
    if (!last || !NO_LEADS.test(last.result)) return false;
    if (now.getTime() - Date.parse(last.updated_at) >= EMPTY_REST_MS) return false;
    return !this.db.prepare('SELECT 1 FROM leads WHERE created_at > ? LIMIT 1').get(last.updated_at);
  }

  /**
   * Writers that should be writing and are not: the mailbox has room, leads wait in the queue, and no run of the writer
   * has ended in twelve hours. It looks at the outcome and not at a cause, because the cause is what nobody thought of
   * (16.12: one remark blocked every new task, the office looked healthy and no letter was written all day).
   */
  watch(): void {
    if (this.svc.meta('autorun') !== '1') return;
    const now = this.ctx.clock.now();
    for (const r of this.boxes.rows()) {
      const job = `writer.${r.id}`;
      const label = `автор писем · ${this.boxes.label(r.id)}`;
      const agent = this.boxes.writer(r.id);
      const bad = this.ctx.health.broken().some((b) => b.job === job);
      if (!agent || this.roomOf(r.id).room === 0 || this.restsWithoutLeads(agent.id, now)) {
        if (bad) this.ctx.health.retire(job, 'писать сейчас некуда или некому: автор отдыхает по делу');
        continue;
      }
      const last = (this.db.prepare("SELECT MAX(updated_at) AS at FROM agent_tasks WHERE agent_id = ? AND status IN ('done', 'waiting')").get(agent.id) as { at: string | null }).at;
      if (last === null) continue; // hired just now
      const hours = Math.floor((now.getTime() - Date.parse(last)) / 3_600_000);
      if (hours * 3_600_000 < WRITER_STANDS_MS) {
        if (bad) this.ctx.health.ok(job, label);
        continue;
      }
      const queued = (this.db.prepare("SELECT COUNT(*) AS n FROM leads WHERE status = 'queued' AND channel = 'email' AND language = ?").get(r.region === 'us' ? 'en' : 'pl') as { n: number }).n;
      if (queued === 0) continue;
      this.ctx.health.fail(job, label, {
        error: `${hours} ч ни одного письма, хотя ящик свободен и в очереди ${queued} лидов`,
        hint: 'открой автора в Офисе: последняя задача и её журнал покажут, на чём он встал',
      });
    }
  }
}
