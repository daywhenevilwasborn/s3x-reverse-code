import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { projectsService } from '@modules/projects/api';
import { directionUse } from './directions';
import { addDays, addMonths, chargeFrom, chargesBetween, monthBounds, nextCharge, ratesFromNbp, toUsd, type Rates, type Schedule } from './calc';
import type { Category, ClaudeAccount, EngineUse, MoneyItem, MoneyItemInput, MoneySummary, MonthTotal } from './contract';

/** Where the status line of each Claude Code account writes its limits (see D:\claude-eye\usage\README.txt). */
export const CLAUDE_USAGE_DIR = 'D:/claude-eye/usage';
const NBP_TABLE = 'https://api.nbp.pl/api/exchangerates/tables/A/?format=json';

interface Row {
  id: number;
  kind: 'expense' | 'income';
  name: string;
  amount_cents: number;
  currency: string;
  period: 'month' | 'year' | 'once';
  start_on: string;
  price_change_on: string | null;
  after_cents: number | null;
  end_on: string | null;
  category: Category;
  notes: string;
}

const schedule = (r: Row): Schedule => ({ amountCents: r.amount_cents, period: r.period, startOn: r.start_on, priceChangeOn: r.price_change_on, afterCents: r.after_cents, endOn: r.end_on });
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** The local calendar day (the owner lives in Poland; UTC would flip the day at 1–2 a.m.). */
export const localDay = (d: Date): string => d.toLocaleDateString('sv-SE');

/** First start: the subscriptions known on 2026-11-03 (amounts to be checked against the bank). */
const SEED: MoneyItemInput[] = [
  { kind: 'expense', name: 'Claude Pro · Глаз', amount: 20, currency: 'USD', period: 'month', startOn: '2026-11-03', priceChangeOn: null, after: null, endOn: null, category: 'ai', notes: 'второй аккаунт (Глаз); сумму сверить по чеку' },
  { kind: 'expense', name: 'Claude Pro · Лливель', amount: 20, currency: 'USD', period: 'month', startOn: '2026-11-14', priceChangeOn: null, after: null, endOn: null, category: 'ai', notes: 'списание 14-го около 2 ночи; сумму сверить по чеку' },
  { kind: 'expense', name: 'Proton Mail Plus', amount: 12, currency: 'PLN', period: 'month', startOn: '2026-11-03', priceChangeOn: null, after: null, endOn: null, category: 'mail', notes: 'Bridge для автоотправки писем (ящик США)' },
  { kind: 'expense', name: 'Google AI Plus', amount: 6, currency: 'PLN', period: 'month', startOn: '2026-11-03', priceChangeOn: '2027-01-03', after: 23.99, endOn: null, category: 'ai', notes: 'вводная цена 3 месяца; с января обычная (23,99 zł с июня 2026)' },
];

export class MoneyService {
  constructor(private readonly ctx: AppContext) {}

  private get db() {
    return this.ctx.db;
  }

  today(): string {
    return localDay(this.ctx.clock.now());
  }

  /** From which day charges are still to come: after ~2 a.m. today's charge has already been taken. */
  chargeFromDay(): string {
    return chargeFrom(this.today(), this.ctx.clock.now().getHours());
  }

  seedIfEmpty(): void {
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM money_items').get() as { n: number }).n;
    if (n > 0) return;
    for (const item of SEED) this.insert(item);
  }

  private insert(i: MoneyItemInput): number {
    const now = nowIso(this.ctx.clock);
    const res = this.db
      .prepare(
        `INSERT INTO money_items (kind, name, amount_cents, currency, period, start_on, price_change_on, after_cents, end_on, category, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(i.kind, i.name, Math.round(i.amount * 100), i.currency, i.period, i.startOn, i.priceChangeOn, i.after === null ? null : Math.round(i.after * 100), i.endOn, i.category, i.notes, now, now);
    return Number(res.lastInsertRowid);
  }

  save(id: number | null, i: MoneyItemInput): MoneyItem {
    if (i.priceChangeOn && i.after === null) throw new DeskError('VALIDATION', 'укажи новую цену для даты смены цены');
    if (id === null) id = this.insert(i);
    else {
      const res = this.db
        .prepare(
          `UPDATE money_items SET kind = ?, name = ?, amount_cents = ?, currency = ?, period = ?, start_on = ?, price_change_on = ?, after_cents = ?, end_on = ?, category = ?, notes = ?, updated_at = ? WHERE id = ?`,
        )
        .run(i.kind, i.name, Math.round(i.amount * 100), i.currency, i.period, i.startOn, i.priceChangeOn, i.after === null ? null : Math.round(i.after * 100), i.endOn, i.category, i.notes, nowIso(this.ctx.clock), id);
      if (res.changes === 0) throw new DeskError('NOT_FOUND', 'запись не найдена');
    }
    const item = this.items(this.rates()).find((x) => x.id === id);
    if (!item) throw new DeskError('NOT_FOUND', 'запись не найдена');
    return item;
  }

  remove(id: number): void {
    this.db.prepare('DELETE FROM money_items WHERE id = ?').run(id);
  }

  private rows(): Row[] {
    return this.db.prepare('SELECT * FROM money_items ORDER BY kind, name COLLATE NOCASE').all() as Row[];
  }

  rates(): Rates {
    const out: Rates = {};
    for (const r of this.db.prepare('SELECT currency, per_usd FROM money_rates').all() as { currency: string; per_usd: number }[]) out[r.currency] = r.per_usd;
    return out;
  }

  private ratesInfo(): MoneySummary['rates'] {
    const r = this.rates();
    const on = (this.db.prepare("SELECT on_date FROM money_rates WHERE currency = 'PLN'").get() as { on_date: string } | undefined)?.on_date ?? null;
    return { pln: r['PLN'] ? round2(r['PLN']) : null, eur: r['EUR'] ? Math.round(r['EUR'] * 10000) / 10000 : null, onDate: on };
  }

  /** NBP table A: PLN per unit; stored as units per dollar. */
  async refreshRates(): Promise<MoneySummary['rates']> {
    const res = await this.ctx.http(NBP_TABLE, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new DeskError('UNAVAILABLE', `NBP: HTTP ${res.status}`);
    const body = (await res.json()) as { effectiveDate?: string; rates?: { code: string; mid: number }[] }[];
    const table = body[0];
    const rates = ratesFromNbp(table?.rates ?? []);
    if (!rates['PLN']) throw new DeskError('UNAVAILABLE', 'NBP: нет курса USD');
    const now = nowIso(this.ctx.clock);
    const put = this.db.prepare('INSERT INTO money_rates (currency, per_usd, on_date, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT (currency) DO UPDATE SET per_usd = excluded.per_usd, on_date = excluded.on_date, fetched_at = excluded.fetched_at');
    this.db.transaction(() => {
      for (const [cur, per] of Object.entries(rates)) put.run(cur, per, table?.effectiveDate ?? this.today(), now);
    })();
    return this.ratesInfo();
  }

  /** Rates older than today are refreshed quietly (offline: the stored ones stay). */
  private async freshRates(): Promise<void> {
    const at = (this.db.prepare("SELECT fetched_at FROM money_rates WHERE currency = 'PLN'").get() as { fetched_at: string } | undefined)?.fetched_at;
    if (at && localDay(new Date(at)) === this.today()) return;
    try {
      await this.refreshRates();
    } catch (e) {
      this.ctx.log.warn('money: rates refresh failed', e);
    }
  }

  private items(rates: Rates): MoneyItem[] {
    const from = this.chargeFromDay();
    return this.rows().map((r) => {
      const s = schedule(r);
      const next = nextCharge(s, from);
      const cents = next?.cents ?? r.amount_cents;
      const usd = toUsd(cents, r.currency, rates);
      return {
        id: r.id,
        kind: r.kind,
        name: r.name,
        amount: r.amount_cents / 100,
        currency: r.currency,
        period: r.period,
        startOn: r.start_on,
        priceChangeOn: r.price_change_on,
        after: r.after_cents === null ? null : r.after_cents / 100,
        endOn: r.end_on,
        category: r.category,
        notes: r.notes,
        next: next ? { on: next.on, amount: next.cents / 100, usd: toUsd(next.cents, r.currency, rates) } : null,
        monthlyUsd: !next || r.period === 'once' ? 0 : usd === null ? null : r.period === 'year' ? round2(usd / 12) : usd,
      };
    });
  }

  private monthTotal(day: string, rates: Rates): MonthTotal {
    const { from, to, key } = monthBounds(day);
    const ahead = this.chargeFromDay();
    let expense = 0;
    let spent = 0;
    let income = 0;
    const unconverted: string[] = [];
    for (const r of this.rows()) {
      for (const c of chargesBetween(schedule(r), from, to)) {
        const usd = toUsd(c.cents, r.currency, rates);
        if (usd === null) unconverted.push(`${r.name}: ${c.cents / 100} ${r.currency}`);
        else if (r.kind === 'expense') {
          expense += usd;
          if (c.on < ahead) spent += usd;
        }
        else income += usd;
      }
    }
    let projects = 0;
    for (const m of projectsService(this.ctx).income().months) {
      if (m.month !== key) continue;
      const usd = toUsd(Math.round(m.paid * 100), m.currency, rates);
      if (usd === null) unconverted.push(`проекты: ${m.paid} ${m.currency}`);
      else projects += usd;
    }
    income += projects;
    return { key, expenseUsd: round2(expense), spentUsd: round2(spent), incomeUsd: round2(income), projectsUsd: round2(projects), net: round2(income - expense), unconverted };
  }

  /** All expense charges already taken, from the earliest item on (today's rates: a guide, not a bank statement). */
  private spentTotal(rates: Rates): MoneySummary['spentTotal'] {
    const last = addDays(this.chargeFromDay(), -1);
    let usd = 0;
    let charges = 0;
    let from: string | null = null;
    for (const r of this.rows()) {
      if (r.kind !== 'expense') continue;
      if (!from || r.start_on < from) from = r.start_on;
      for (const c of chargesBetween(schedule(r), r.start_on, last)) {
        const v = toUsd(c.cents, r.currency, rates);
        if (v === null) continue;
        usd += v;
        if (c.cents > 0) charges += 1;
      }
    }
    return { from, usd: round2(usd), charges };
  }

  /** Each Claude Code account's last known 5-hour and weekly limits (written by its status line). */
  async claude(): Promise<ClaudeAccount[]> {
    let names: string[];
    try {
      names = (await fs.readdir(CLAUDE_USAGE_DIR)).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const out: ClaudeAccount[] = [];
    for (const n of names.sort()) {
      try {
        const j = JSON.parse(await fs.readFile(path.join(CLAUDE_USAGE_DIR, n), 'utf8')) as {
          account?: string;
          at?: string;
          five_hour?: { used_percentage?: number; resets_at?: number };
          seven_day?: { used_percentage?: number; resets_at?: number };
        };
        const win = (w?: { used_percentage?: number; resets_at?: number }) =>
          w && typeof w.used_percentage === 'number' && typeof w.resets_at === 'number' ? { pct: Math.round(w.used_percentage), resetsAt: new Date(w.resets_at * 1000).toISOString() } : null;
        const now = this.ctx.clock.now().getTime();
        const live = (w: { pct: number; resetsAt: string } | null) => (w && new Date(w.resetsAt).getTime() > now ? w : w ? { pct: 0, resetsAt: w.resetsAt } : null);
        out.push({ account: j.account ?? n.replace(/\.json$/, ''), at: j.at ?? null, fiveHour: live(win(j.five_hour)), week: live(win(j.seven_day)) });
      } catch {
        /* a half-written file: skipped until the next write */
      }
    }
    return out;
  }

  engines(): EngineUse[] {
    const month = this.today().slice(0, 7);
    const day = this.ctx.clock.now().toISOString().slice(0, 10);
    const rows = this.db.prepare('SELECT * FROM agent_engines ORDER BY priority, slot').all() as {
      slot: number;
      name: string;
      model: string;
      enabled: number;
      req_cap: number;
      token_cap: number;
      day_key: string;
      day_req: number;
      day_tokens: number;
      cooldown_until: string | null;
      last_error: string;
    }[];
    const sums = new Map<number, { req: number; tokens: number }>();
    for (const r of this.db.prepare('SELECT slot, SUM(req) AS req, SUM(tokens) AS tokens FROM agent_engine_days WHERE substr(day, 1, 7) = ? GROUP BY slot').all(month) as { slot: number; req: number; tokens: number }[])
      sums.set(r.slot, { req: r.req, tokens: r.tokens });
    const now = this.ctx.clock.now().getTime();
    return rows.map((r) => ({
      slot: r.slot,
      name: r.name,
      model: r.model,
      enabled: r.enabled === 1,
      today: r.day_key === day ? { req: r.day_req, tokens: r.day_tokens } : { req: 0, tokens: 0 },
      caps: { req: r.req_cap, tokens: r.token_cap },
      month: sums.get(r.slot) ?? { req: 0, tokens: 0 },
      resting: r.cooldown_until && new Date(r.cooldown_until).getTime() > now ? r.cooldown_until : null,
      lastError: r.last_error,
    }));
  }

  async summary(): Promise<MoneySummary> {
    await this.freshRates();
    const rates = this.rates();
    const today = this.today();
    const until = addMonths(today, 1);
    const upcoming: MoneySummary['upcoming'] = [];
    for (const r of this.rows()) {
      if (r.kind !== 'expense') continue;
      for (const c of chargesBetween(schedule(r), this.chargeFromDay(), until)) upcoming.push({ on: c.on, name: r.name, amount: c.cents / 100, currency: r.currency, usd: toUsd(c.cents, r.currency, rates) });
    }
    upcoming.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : a.name.localeCompare(b.name)));
    return {
      today,
      rates: this.ratesInfo(),
      month: this.monthTotal(today, rates),
      nextMonth: this.monthTotal(addMonths(`${today.slice(0, 7)}-01`, 1), rates),
      spentTotal: this.spentTotal(rates),
      items: this.items(rates),
      upcoming,
      claude: await this.claude(),
      engines: this.engines(),
      directions: directionUse(this.db, new Date(this.ctx.clock.now().getTime() - 30 * 86_400_000).toISOString()),
    };
  }
}
