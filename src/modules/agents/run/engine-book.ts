import { toDayKey } from '@shared/dates';
import type { AgentEngine } from '../contract';
import { ROSTER } from './roster';
import { backfillEngines, kindOf, ledger as ledgerOf, type LedgerRow } from './dispatch';
import type { AgentsService, AgentsServiceDeps } from '../service';

/** A row of agent_engines as stored. */
interface EngineRow {
  slot: number;
  name: string;
  base_url: string;
  model: string;
  priority: number;
  enabled: number;
  cooldown_until: string | null;
  last_error: string;
  ok_count: number;
  fail_count: number;
  req_cap: number;
  token_cap: number;
  day_key: string;
  day_req: number;
  day_tokens: number;
}

const PARALLEL = 8;
export const PARALLEL_MAX = 16;

/** The model engines of the office: their list, the daily budget and spend, the ledger, the leash on parallel runs. */
export class EngineBook {
  constructor(
    private readonly svc: AgentsService,
    private readonly deps: AgentsServiceDeps,
  ) {}

  /** Opus answers of the Claude subscription engine today (the dispatcher keeps Opus for plans, a few a day). */
  opusToday(): number {
    return Number(this.svc.meta(`cli.opus.${this.dayKey()}`) ?? 0) || 0;
  }

  countOpus(): void {
    this.svc.setMeta(`cli.opus.${this.dayKey()}`, String(this.opusToday() + 1));
  }

  /** The quality ledger over the last `days`; the first call fills in who answered in the 14 days before it existed. */
  ledger(days = 14): LedgerRow[] {
    const now = this.deps.clock.now().getTime();
    if (this.svc.meta('ledger.backfill') !== '1') {
      backfillEngines(this.deps.db, new Date(now - 14 * 86_400_000).toISOString(), (t) =>
        kindOf({ title: t.title }, { slug: t.slug, department: t.department, outbound: t.outbound === 1 }, ROSTER.find((r) => r.slug === t.slug)),
      );
      this.svc.setMeta('ledger.backfill', '1');
    }
    return ledgerOf((sql, params) => this.deps.db.prepare(sql).all(...params), new Date(now - days * 86_400_000).toISOString());
  }

  /** The day's leash: how many tasks the office may start by itself in a local day (a restart does not reset it). */
  leash(): { used: number; cap: number } {
    const day = toDayKey(this.deps.clock.now());
    const used = this.svc.meta('beats_day') === day ? Number(this.svc.meta('beats_used') ?? '0') || 0 : 0;
    const cap = Math.max(0, Number(this.svc.meta('beats_cap') ?? '') || 60);
    return { used, cap };
  }

  /** Spends one start from the leash; false when the day's allowance is gone. */
  takeBeat(): boolean {
    const { used, cap } = this.leash();
    if (used >= cap) return false;
    this.svc.setMeta('beats_day', toDayKey(this.deps.clock.now()));
    this.svc.setMeta('beats_used', String(used + 1));
    return true;
  }

  /**
   * How many different agents may work at the same moment. Four until 23.12: the gate stood full only when the day's
   * duties came all at once (07:00 and midnight), and the last of them waited up to 19 minutes.
   */
  parallel(): number {
    return Math.min(PARALLEL_MAX, Math.max(1, Number(this.svc.meta('parallel') ?? '') || PARALLEL));
  }

  engineRows(): EngineRow[] {
    return this.deps.db.prepare('SELECT * FROM agent_engines ORDER BY priority, slot').all() as EngineRow[];
  }

  engines(hasKey: (slot: number) => boolean): AgentEngine[] {
    return this.engineRows().map((r) => ({
      slot: r.slot,
      name: r.name,
      baseUrl: r.base_url,
      model: r.model,
      priority: r.priority,
      enabled: r.enabled === 1,
      hasKey: hasKey(r.slot),
      cooldownUntil: r.cooldown_until,
      lastError: r.last_error,
      ok: r.ok_count,
      fail: r.fail_count,
      reqCap: r.req_cap,
      tokenCap: r.token_cap,
      dayReq: r.day_key === this.dayKey() ? r.day_req : 0,
      dayTokens: r.day_key === this.dayKey() ? r.day_tokens : 0,
    }));
  }

  dayKey(): string {
    return this.deps.clock.now().toISOString().slice(0, 10);
  }

  /** True while the engine still has room in today's budget. */
  withinBudget(e: { req_cap: number; token_cap: number; day_key: string; day_req: number; day_tokens: number }): boolean {
    if (e.day_key !== this.dayKey()) return true;
    if (e.req_cap > 0 && e.day_req >= e.req_cap) return false;
    if (e.token_cap > 0 && e.day_tokens >= e.token_cap) return false;
    return true;
  }

  /** Counts one request (and its tokens) against today's budget. */
  spend(slot: number, tokens: number): void {
    const day = this.dayKey();
    this.deps.db
      .prepare(
        'UPDATE agent_engines SET day_req = CASE WHEN day_key = ? THEN day_req + 1 ELSE 1 END, day_tokens = CASE WHEN day_key = ? THEN day_tokens + ? ELSE ? END, day_key = ? WHERE slot = ?',
      )
      .run(day, day, tokens, tokens, day, slot);
    this.deps.db
      .prepare('INSERT INTO agent_engine_days (day, slot, req, tokens) VALUES (?, ?, 1, ?) ON CONFLICT (day, slot) DO UPDATE SET req = req + 1, tokens = tokens + excluded.tokens')
      .run(day, slot, tokens);
  }

  /** First start: Gemini and Groq are waiting for their keys, with budgets that keep both inside the free tier. */
  seedEngines(): void {
    if (this.svc.meta('engines_seeded') === '1') return;
    if (this.engineRows().length === 0) {
      this.saveEngine({ slot: 1, name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.8-flash', priority: 10, enabled: true, reqCap: 150, tokenCap: 0 });
      this.saveEngine({ slot: 2, name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', model: 'openai/gpt-oss-120b', priority: 20, enabled: true, reqCap: 300, tokenCap: 150000 });
    }
    this.svc.setMeta('engines_seeded', '1');
  }

  saveEngine(e: { slot: number; name: string; baseUrl: string; model: string; priority: number; enabled: boolean; reqCap: number; tokenCap: number }): void {
    this.deps.db
      .prepare(
        `INSERT INTO agent_engines (slot, name, base_url, model, priority, enabled, req_cap, token_cap) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(slot) DO UPDATE SET name = excluded.name, base_url = excluded.base_url, model = excluded.model, priority = excluded.priority, enabled = excluded.enabled, req_cap = excluded.req_cap, token_cap = excluded.token_cap, cooldown_until = NULL`,
      )
      .run(e.slot, e.name, e.baseUrl, e.model, e.priority, e.enabled ? 1 : 0, e.reqCap, e.tokenCap);
  }

  removeEngine(slot: number): void {
    this.deps.db.prepare('DELETE FROM agent_engines WHERE slot = ?').run(slot);
  }

  /** Switched off until the owner turns it back on (an engine that wants payment or a new key). */
  switchOffEngine(slot: number, why: string): void {
    this.deps.db.prepare('UPDATE agent_engines SET enabled = 0, last_error = ? WHERE slot = ?').run(why.slice(0, 300), slot);
  }

  engineResult(slot: number, ok: boolean, error: string, cooldownUntil: string | null): void {
    if (ok) this.deps.db.prepare("UPDATE agent_engines SET ok_count = ok_count + 1, last_error = '', cooldown_until = NULL WHERE slot = ?").run(slot);
    else this.deps.db.prepare('UPDATE agent_engines SET fail_count = fail_count + 1, last_error = ?, cooldown_until = ? WHERE slot = ?').run(error.slice(0, 300), cooldownUntil, slot);
  }
}
