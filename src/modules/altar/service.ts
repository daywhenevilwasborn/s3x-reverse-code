import { createHash } from 'node:crypto';
import { truncate } from '@shared/text';
import { DeskError } from '@shared/ipc';
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { KEYS } from '@modules/habitat/contract';
import { letterFp, LETTER_TAKEN_APART } from '@modules/habitat/keys';
import type { AltarBoard, AltarEntry, AltarItem, AltarKind, AltarNicheStat, AltarRevise, AltarStatus, AltarSubmit } from './contract';

interface Row {
  id: number;
  kind: AltarKind;
  pipeline: string;
  niche: string;
  title: string;
  body: string;
  files: string;
  price_cents: number | null;
  currency: string;
  agent_id: number | null;
  agent_name?: string | null;
  task_id: number | null;
  fingerprint: string;
  approved_fp: string | null;
  status: AltarStatus;
  note: string;
  url: string;
  created_at: string;
  decided_at: string | null;
  published_at: string | null;
}

const parseFiles = (raw: string): string[] => {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

/** What the owner sees, hashed: the same work is not put up twice, and work changed after a yes needs a new yes. */
/**
 * What the habitat's two review keys said about a lesson (habitat module, 11.12): shown under the lesson as the checks'
 * remarks, so a split or an only-sorting pair still saves the owner reading the whole run.
 */
function keyWords(db: Db, proposalId: number): string[] {
  if (!hasTable(db, 'habitat_reviews')) return [];
  const title: Record<string, string> = { llivel: 'Ключ Лливель', eye: 'Ключ Глаза' };
  return (db.prepare("SELECT key, verdict, p, reason FROM habitat_reviews WHERE item = 'lesson' AND item_id = ? ORDER BY key DESC").all(proposalId) as { key: string; verdict: string; p: number; reason: string }[]).map(
    (w) => `${title[w.key] ?? w.key}: ${w.verdict === 'accept' ? 'да' : 'нет'} (${Math.round(w.p * 100)}\u202f%)${w.reason ? ` — ${truncate(w.reason, 200)}` : ''}`,
  );
}

/**
 * What the two keys said about the held letters (habitat, 11.12 evening): each key's chance that the reviewer releases
 * the letter as it is. Only a word on the text shown now counts: a letter edited after its score waits for a new one.
 */
function letterWords(db: Db): Map<number, { key: string; p: number; reason: string; fp: string }[]> {
  const out = new Map<number, { key: string; p: number; reason: string; fp: string }[]>();
  if (!hasTable(db, 'habitat_letter_scores')) return out;
  const rows = db
    .prepare("SELECT s.outbox_id, s.key, s.p, s.reason, s.fp FROM habitat_letter_scores s JOIN agent_outbox o ON o.id = s.outbox_id WHERE o.status = 'held' ORDER BY s.key DESC")
    .all() as { outbox_id: number; key: string; p: number; reason: string; fp: string }[];
  for (const r of rows) out.set(r.outbox_id, [...(out.get(r.outbox_id) ?? []), r]);
  return out;
}

export function altarFingerprint(w: { kind: string; title: string; body: string; files: string[]; price: number | null }): string {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  return createHash('sha256')
    .update([w.kind, norm(w.title), norm(w.body), w.files.join('|'), w.price === null ? '' : String(Math.round(w.price * 100))].join('\u0000'))
    .digest('hex')
    .slice(0, 32);
}

const toItem = (r: Row): AltarItem => ({
  id: r.id,
  kind: r.kind,
  pipeline: r.pipeline,
  niche: r.niche,
  title: r.title,
  body: r.body,
  files: parseFiles(r.files),
  price: r.price_cents === null ? null : r.price_cents / 100,
  currency: r.currency,
  agentId: r.agent_id,
  agentName: r.agent_name ?? null,
  taskId: r.task_id,
  status: r.status,
  note: r.note,
  url: r.url,
  createdAt: r.created_at,
  decidedAt: r.decided_at,
  publishedAt: r.published_at,
});

export interface AltarDeps {
  /** sends work back to the agent that made it (agents module); absent when the office is off */
  redo?: (agentId: number, title: string, brief: string) => void;
}

export class AltarService {
  private readonly db: Db;

  constructor(
    private readonly ctx: AppContext,
    private readonly deps: AltarDeps = {},
  ) {
    this.db = ctx.db;
  }

  private now(): string {
    return nowIso(this.ctx.clock);
  }

  private row(id: number): Row {
    const agents = hasTable(this.db, 'agents');
    const r = this.db
      .prepare(agents ? 'SELECT i.*, a.name AS agent_name FROM altar_items i LEFT JOIN agents a ON a.id = i.agent_id WHERE i.id = ?' : 'SELECT * FROM altar_items WHERE id = ?')
      .get(id) as Row | undefined;
    if (!r) throw new DeskError('NOT_FOUND', `altar item ${id}`);
    return r;
  }

  get(id: number): AltarItem {
    return toItem(this.row(id));
  }

  /** Puts work on the altar. The same work again returns the existing item (and `duplicate`), whatever became of it. */
  submit(w: AltarSubmit, by: { agentId?: number; taskId?: number } = {}): AltarItem & { duplicate: boolean } {
    const fp = altarFingerprint(w);
    const existing = this.db.prepare('SELECT id FROM altar_items WHERE fingerprint = ?').get(fp) as { id: number } | undefined;
    if (existing) return { ...this.get(existing.id), duplicate: true };
    const now = this.now();
    const info = this.db
      .prepare(
        `INSERT INTO altar_items (kind, pipeline, niche, title, body, files, price_cents, currency, agent_id, task_id, fingerprint, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
      )
      .run(w.kind, w.pipeline, w.niche, w.title, w.body, JSON.stringify(w.files), w.price === null ? null : Math.round(w.price * 100), w.currency, by.agentId ?? null, by.taskId ?? null, fp, now, now);
    return { ...this.get(Number(info.lastInsertRowid)), duplicate: false };
  }

  /** A change to the work. If what the owner saw changed, it waits for a yes again (an old yes does not cover new text). */
  revise(id: number, patch: AltarRevise): AltarItem {
    const cur = this.get(id);
    if (cur.status === 'published') throw new DeskError('CONFLICT', 'already published');
    const next = {
      kind: cur.kind,
      title: patch.title ?? cur.title,
      body: patch.body ?? cur.body,
      files: patch.files ?? cur.files,
      price: patch.price === undefined ? cur.price : patch.price,
    };
    const fp = altarFingerprint(next);
    const clash = this.db.prepare('SELECT id FROM altar_items WHERE fingerprint = ? AND id != ?').get(fp, id) as { id: number } | undefined;
    if (clash) throw new DeskError('CONFLICT', `the same work is already item ${clash.id}`);
    const row = this.row(id);
    const changed = fp !== row.fingerprint;
    const status: AltarStatus = changed && cur.status !== 'rejected' ? 'waiting' : cur.status;
    this.db
      .prepare('UPDATE altar_items SET title = ?, body = ?, files = ?, price_cents = ?, niche = ?, pipeline = ?, fingerprint = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(next.title, next.body, JSON.stringify(next.files), next.price === null ? null : Math.round(next.price * 100), patch.niche ?? cur.niche, patch.pipeline ?? cur.pipeline, fp, status, this.now(), id);
    return this.get(id);
  }

  decide(id: number, verdict: 'approve' | 'reject' | 'redo', note: string): AltarItem {
    const row = this.row(id);
    if (row.status === 'published') throw new DeskError('CONFLICT', 'already published');
    const now = this.now();
    if (verdict === 'approve') {
      this.db.prepare("UPDATE altar_items SET status = 'approved', approved_fp = fingerprint, note = ?, decided_at = ?, updated_at = ? WHERE id = ?").run(note, now, now, id);
    } else if (verdict === 'reject') {
      this.db.prepare("UPDATE altar_items SET status = 'rejected', approved_fp = NULL, note = ?, decided_at = ?, updated_at = ? WHERE id = ?").run(note, now, now, id);
    } else {
      if (!note) throw new DeskError('VALIDATION', 'say what to redo');
      this.db.prepare("UPDATE altar_items SET status = 'redo', approved_fp = NULL, note = ?, decided_at = ?, updated_at = ? WHERE id = ?").run(note, now, now, id);
      if (row.agent_id !== null && this.deps.redo) {
        this.deps.redo(row.agent_id, `Переделать: ${truncate(row.title, 150)}`, `Работа с Алтаря #${id} вернулась на доработку.\nЗамечание: ${note}\n\nПеределай и положи на Алтарь заново (altar_submit), прежний вариант не повторяй.`);
      }
    }
    return this.get(id);
  }

  /** Approved work went out. Only the version that got the yes may be marked: changed work needs a new yes first. */
  published(id: number, url: string): AltarItem {
    const row = this.row(id);
    if (row.status !== 'approved' || row.approved_fp !== row.fingerprint) throw new DeskError('CONFLICT', 'only approved work goes out');
    const now = this.now();
    this.db.prepare("UPDATE altar_items SET status = 'published', url = ?, published_at = ?, updated_at = ? WHERE id = ?").run(url, now, now, id);
    return this.get(id);
  }

  list(filter: { status?: AltarStatus | undefined; niche?: string | undefined } = {}): AltarItem[] {
    const where: string[] = [];
    const args: unknown[] = [];
    if (filter.status) {
      where.push('i.status = ?');
      args.push(filter.status);
    }
    if (filter.niche !== undefined) {
      where.push('i.niche = ?');
      args.push(filter.niche);
    }
    const agents = hasTable(this.db, 'agents');
    const sql = `SELECT i.*${agents ? ', a.name AS agent_name' : ''} FROM altar_items i ${agents ? 'LEFT JOIN agents a ON a.id = i.agent_id' : ''} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY i.id DESC LIMIT 300`;
    return (this.db.prepare(sql).all(...args) as Row[]).map(toItem);
  }

  stats(): AltarNicheStat[] {
    const rows = this.db.prepare('SELECT niche, pipeline, status, COUNT(*) AS n FROM altar_items GROUP BY niche, pipeline, status').all() as { niche: string; pipeline: string; status: AltarStatus; n: number }[];
    const map = new Map<string, AltarNicheStat>();
    for (const r of rows) {
      const key = `${r.niche}\u0000${r.pipeline}`;
      const s = map.get(key) ?? { niche: r.niche, pipeline: r.pipeline, waiting: 0, approved: 0, published: 0, rejected: 0, redo: 0 };
      s[r.status] += r.n;
      map.set(key, s);
    }
    return [...map.values()].sort((a, b) => b.published - a.published || b.approved - a.approved || a.niche.localeCompare(b.niche));
  }

  /**
   * Everything that waits for the owner, oldest first inside each source (held letters in the keys' order, see below);
   * read-only for the other modules' tables.
   */
  board(): AltarBoard {
    const db = this.db;
    const entries: AltarEntry[] = [];
    for (const it of this.list({ status: 'waiting' }).reverse()) {
      entries.push({ source: 'altar', id: it.id, kind: it.kind, title: it.title, preview: truncate(it.body.replace(/\s+/g, ' '), 400), niche: it.niche, pipeline: it.pipeline, agent: it.agentName, issues: [], status: it.status, createdAt: it.createdAt });
    }
    let letters = 0;
    if (hasTable(db, 'agent_outbox') && hasTable(db, 'leads')) {
      const rows = db
        .prepare(
          "SELECT o.id, o.region, o.mailbox, o.subject, o.body, o.issues, o.created_at, l.name FROM agent_outbox o JOIN leads l ON l.id = o.lead_id WHERE o.status = 'held' ORDER BY o.id LIMIT 300",
        )
        .all() as { id: number; region: string; mailbox: string | null; subject: string; body: string; issues: string; created_at: string; name: string }[];
      letters = rows.length;
      // the order the keys give (11.12 evening): letters both keys expect to go out first, then the ones not scored yet,
      // then the doubtful ones, and last the letters the code checks already took apart (their remark says why)
      const said = letterWords(db);
      const ranked = rows
        .map((r) => {
          const fp = letterFp(r.subject, r.body);
          const words = (said.get(r.id) ?? []).filter((w) => w.fp === fp);
          const pair = words.length === KEYS.length ? words.reduce((sum, w) => sum + w.p, 0) / words.length : null;
          const band = LETTER_TAKEN_APART.test(r.issues) ? 3 : pair === null ? 1 : pair >= 0.5 ? 0 : 2;
          return { r, words, pair, band };
        })
        .sort((a, b) => a.band - b.band || (b.pair ?? 0) - (a.pair ?? 0) || a.r.id - b.r.id);
      const title: Record<string, string> = { llivel: 'Ключ Лливель', eye: 'Ключ Глаза' };
      for (const { r, words } of ranked.slice(0, 100)) {
        entries.push({
          source: 'letter',
          id: r.id,
          kind: 'letter',
          title: `${r.name}: ${r.subject}`,
          preview: truncate(r.body, 1200),
          niche: '',
          pipeline: `письма ${r.mailbox ?? r.region}`,
          agent: null,
          issues: [
            ...words.map((w) => `${title[w.key] ?? w.key}: отпустить как есть — ${Math.round(w.p * 100)}\u202f%${w.reason ? ` — ${truncate(w.reason, 200)}` : ''}`),
            ...r.issues.split('\n').filter(Boolean),
          ],
          status: 'waiting',
          createdAt: r.created_at,
        });
      }
    }
    let proposals = 0;
    if (hasTable(db, 'agent_proposals') && hasTable(db, 'agents')) {
      const rows = db
        .prepare("SELECT p.id, p.title, p.why, p.brief, p.created_at, a.name, p.kind, p.options FROM agent_proposals p JOIN agents a ON a.id = p.agent_id WHERE p.status = 'proposed' ORDER BY (p.kind = 'question') DESC, p.id LIMIT 50")
        .all() as { id: number; title: string; why: string; brief: string; created_at: string; name: string; kind: string; options: string }[];
      proposals = rows.length;
      for (const r of rows) {
        const kind = r.kind === 'lesson' || r.kind === 'question' ? r.kind : 'idea';
        let options: string[] = [];
        try {
          options = kind === 'question' ? (JSON.parse(r.options || '[]') as string[]) : [];
        } catch {
          options = [];
        }
        const preview =
          kind === 'lesson'
            ? `Урок для агента: ${r.brief}\n\nОткуда: ${r.why}\n\n«Да» — урок войдёт в правила агента; «нет» — забыть.`
            : kind === 'question'
              ? `${r.title}\n\n${options.map((o, i) => `${i + 1}) ${o}`).join('\n')}${r.why ? `\n\n${r.why}` : ''}\n\nЗадача ждёт ответа.`
              : truncate([r.why, r.brief].filter(Boolean).join('\n\n'), 1200);
        entries.push({
          source: 'proposal',
          id: r.id,
          kind,
          ...(options.length ? { options } : {}),
          title: kind === 'lesson' ? `Урок: ${r.title}` : r.title,
          preview,
          niche: '',
          pipeline: kind === 'question' ? 'вопрос агента' : kind === 'lesson' ? 'уроки агентов' : 'идеи агентов',
          agent: r.name,
          issues: kind === 'lesson' ? keyWords(db, r.id) : [],
          status: 'waiting',
          createdAt: r.created_at,
        });
      }
    }
    let actions = 0;
    if (hasTable(db, 'pending_actions')) {
      const rows = db.prepare("SELECT id, title, preview, created_at FROM pending_actions WHERE status = 'pending' ORDER BY id LIMIT 50").all() as { id: number; title: string; preview: string; created_at: string }[];
      actions = rows.length;
      for (const r of rows) {
        entries.push({ source: 'action', id: r.id, kind: 'action', title: r.title, preview: truncate(r.preview, 1200), niche: '', pipeline: 'действия Глаза', agent: null, issues: [], status: 'waiting', createdAt: r.created_at });
      }
    }
    const altar = entries.filter((e) => e.source === 'altar').length;
    return { entries, counts: { altar, letter: letters, proposal: proposals, action: actions }, toPublish: this.list({ status: 'approved' }).reverse() };
  }
}
