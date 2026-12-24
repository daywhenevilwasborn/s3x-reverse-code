import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import type { NavTarget } from '@shared/types';
import { SEND_QUEUE_SQL, standingLetters } from './owner-waits';

/**
 * «Пока тебя не было» for the whole of REVERSE (StarNet away-briefing.js: ONE return report composed from durable
 * truth). Until now the office told only about its own tasks; letters, replies, the friend's calls, Useme, new leads,
 * broken jobs and what waits on the Altar were scattered over a dozen screens and toasts. Every line here is a count of
 * real rows or a row's own words — nothing is written by a model, nothing is padded — and with nothing to tell there is no
 * report at all (never nag). The Eye can read it aloud and Telegram sends the same text.
 */

export interface AwaySection {
  key: string;
  /** one short line: what happened, with the count */
  title: string;
  count: number;
  /** the part of `count` that happened while he was away (the rest is what already waited): only news brings a toast */
  fresh: number;
  /** up to a few rows' own words */
  lines: string[];
  target?: NavTarget;
}

export interface BrokenJob {
  label: string;
  lastError: string;
}

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

const num = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number } | undefined)?.n ?? 0;

function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/** The sections of the report since `since` (ISO time), the ones with something to tell, in the order he cares about. */
export function awaySections(db: Db, since: string, broken: readonly BrokenJob[] = []): AwaySection[] {
  const out: AwaySection[] = [];
  const leads = hasTable(db, 'leads');
  const push = (s: AwaySection) => {
    if (s.count > 0) out.push(s);
  };

  // 1) the friend's calls: what he marked on the desk (small jobs: fo_lead_calls; the big ones: fo_prospects by the caller)
  if (hasTable(db, 'fo_lead_calls') && leads) {
    const small = db
      .prepare('SELECT l.name, c.mark, c.note FROM fo_lead_calls c JOIN leads l ON l.id = c.lead_id WHERE c.at > ? ORDER BY c.at DESC LIMIT 20')
      .all(since) as { name: string; mark: string; note: string }[];
    const big = hasTable(db, 'fo_prospects')
      ? (db.prepare("SELECT name, status AS mark, note FROM fo_prospects WHERE status_by = 'caller' AND updated_at > ? ORDER BY updated_at DESC LIMIT 20").all(since) as { name: string; mark: string; note: string }[])
      : [];
    const all = [...big, ...small];
    push({
      key: 'calls',
      title: `звонки друга: ${all.length} ${plural(all.length, 'отметка', 'отметки', 'отметок')}`,
      count: all.length,
      fresh: all.length,
      lines: all.slice(0, 5).map((r) => `${clip(r.name, 40)} — ${r.mark}${r.note ? `: ${clip(r.note.split('\n').pop() ?? '', 60)}` : ''}`),
      target: { screen: 'frontoffice' },
    });
  }

  // 2) leads that answered (a real reply moves the lead to replied / call / won), and the automatic answers
  const answered = !leads
    ? []
    : db
    .prepare("SELECT name, status FROM leads WHERE status IN ('replied', 'call', 'won') AND updated_at > ? ORDER BY updated_at DESC LIMIT 10")
    .all(since) as { name: string; status: string }[];
  const auto = leads ? num(db, 'SELECT COUNT(*) AS n FROM leads WHERE auto_reply_at > ?', since) : 0;
  push({
    key: 'replies',
    title: `ответили: ${answered.length}${auto ? ` · автоответов: ${auto}` : ''}`,
    count: answered.length + auto,
    fresh: answered.length + auto,
    lines: answered.slice(0, 5).map((r) => `${clip(r.name, 50)} — ${r.status}`),
    target: { screen: 'leads' },
  });

  // 3) letters: what left, and what waits for «отпустить»
  if (hasTable(db, 'agent_outbox') && leads) {
    const sent = db
      .prepare("SELECT o.subject, l.name FROM agent_outbox o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.status = 'sent' AND o.sent_at > ? ORDER BY o.sent_at DESC LIMIT 10")
      .all(since) as { subject: string; name: string | null }[];
    // the count, not the ten names shown (25 went on a full day and the report said 10)
    const sentN = num(db, "SELECT COUNT(*) AS n FROM agent_outbox WHERE status = 'sent' AND sent_at > ?", since);
    const held = num(db, "SELECT COUNT(*) AS n FROM agent_outbox WHERE status = 'held'");
    // approved letters that go by themselves: not news and not his to decide, but how long the line is
    const queue = hasTable(db, 'agent_mailboxes') ? num(db, SEND_QUEUE_SQL) : 0;
    const standing = hasTable(db, 'agent_mailboxes') ? [...standingLetters(db).values()].reduce((n, k) => n + k, 0) : 0;
    push({
      key: 'letters',
      title: `письма: ушло ${sentN}${queue ? ` · в очереди ${queue}` : ''}${standing ? ` · стоят, автоотправка выключена: ${standing}` : ''}${held ? ` · ждут «отпустить»: ${held}` : ''}`,
      count: sentN + held + standing,
      fresh: sentN,
      lines: sent.slice(0, 4).map((r) => `${clip(r.name ?? '', 36)} — «${clip(r.subject, 60)}»`),
      target: { screen: 'agents' },
    });
  }

  // 4) Useme and the other platforms: offers whose state changed
  if (hasTable(db, 'bids')) {
    const moved = db.prepare('SELECT title, status FROM bids WHERE updated_at > ? ORDER BY updated_at DESC LIMIT 10').all(since) as { title: string; status: string }[];
    push({
      key: 'bids',
      title: `оферты: изменилось ${moved.length}`,
      count: moved.length,
      fresh: moved.length,
      lines: moved.slice(0, 4).map((r) => `${clip(r.title, 60)} — ${r.status}`),
      target: { screen: 'bids' },
    });
  }

  // 5) the portfolio was opened (his own visits are out of the count); a recognised company by name
  if (hasTable(db, 'portfolio_visits')) {
    const visits = db
      .prepare("SELECT match_name AS name, city, country FROM portfolio_visits WHERE at > ? AND mine = 0 ORDER BY at DESC LIMIT 50")
      .all(since) as { name: string | null; city: string | null; country: string | null }[];
    const known = [...new Set(visits.map((v) => v.name).filter((n): n is string => !!n))];
    push({
      key: 'portfolio',
      title: `портфолио открывали: ${visits.length}${known.length ? ` · узнаны: ${known.length}` : ''}`,
      count: visits.length,
      fresh: visits.length,
      lines: known.length ? known.slice(0, 4).map((n) => clip(n, 60)) : visits.slice(0, 3).map((v) => [v.city, v.country].filter(Boolean).join(', ')).filter(Boolean),
      target: { screen: 'portfolio' },
    });
  }

  // 6) orders worth a look that came in (the feed's own score)
  if (hasTable(db, 'gigs')) {
    const fresh = db.prepare('SELECT title, score FROM gigs WHERE fetched_at > ? AND score >= 8 ORDER BY score DESC LIMIT 10').all(since) as { title: string; score: number }[];
    push({
      key: 'gigs',
      title: `заказы с оценкой 8+: ${fresh.length}`,
      count: fresh.length,
      fresh: fresh.length,
      lines: fresh.slice(0, 3).map((r) => `[${r.score}] ${clip(r.title, 70)}`),
      target: { screen: 'gigs' },
    });
  }

  // 7) new leads the finder brought
  const fresh = leads ? num(db, 'SELECT COUNT(*) AS n FROM leads WHERE created_at > ?', since) : 0;
  push({ key: 'leads', title: `новых лидов: ${fresh}`, count: fresh, fresh, lines: [], target: { screen: 'leads' } });

  // 8) what waits for his yes on the Altar
  if (hasTable(db, 'altar_items')) {
    const waiting = db.prepare("SELECT title FROM altar_items WHERE status = 'waiting' ORDER BY id DESC LIMIT 10").all() as { title: string }[];
    push({ key: 'altar', title: `на Алтаре ждёт «да»: ${waiting.length}`, count: waiting.length, fresh: 0, lines: waiting.slice(0, 3).map((r) => clip(r.title, 70)), target: { screen: 'altar' } });
  }

  // 9) what is broken right now (the pulse of background jobs)
  push({
    key: 'broken',
    title: `сломано фоновых работ: ${broken.length}`,
    count: broken.length,
    fresh: 0,
    lines: broken.slice(0, 4).map((b) => `${clip(b.label, 50)}: ${clip(b.lastError, 70)}`),
    target: { screen: 'system' },
  });
  return out;
}

/** The whole report as plain text: the Eye reads it, Telegram sends it. */
export function awayText(report: { since: string; done: number; waiting: number; failed: number; sections: AwaySection[] }): string {
  const office = [report.done ? `готово ${report.done}` : '', report.waiting ? `ждёт «да» ${report.waiting}` : '', report.failed ? `сбоев ${report.failed}` : ''].filter(Boolean).join(', ');
  const lines = [`Пока тебя не было (с ${report.since.slice(0, 16).replace('T', ' ')} UTC):`];
  if (office) lines.push(`· офис: ${office}`);
  for (const s of report.sections) {
    lines.push(`· ${s.title}`);
    for (const l of s.lines) lines.push(`   – ${l}`);
  }
  return lines.join('\n');
}
