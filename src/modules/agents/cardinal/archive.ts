import { createHash } from 'node:crypto';
import type { Db } from '@main/db/connection';
import { truncate } from '@shared/text';

/**
 * The archive of S3X://SYSTEM, one place for knowledge: what the system learns, in layers.
 *
 * - raw: a find nobody confirmed yet; burns in 14 days unless a second source comes.
 * - checked: confirmed (an official source, or two different sites) but of little use to us now; burns in 90 days.
 * - knowledge: confirmed and useful; waits for a quest or a lesson of the headquarters.
 * - rule: knowledge the owner said «да» to (a quest or a lesson on the Altar); stays.
 * - dropped: the sieve threw it out (an advert, a duplicate, foreign text, nothing to check); kept 14 days, so the same
 *   find is not brought again.
 *
 * It lives in desk.db: only REVERSE writes it (the scout, the sieve, the headquarters); the terminals only propose.
 */
export const LAYERS = ['raw', 'checked', 'knowledge', 'rule', 'dropped'] as const;
export type Layer = (typeof LAYERS)[number];
export const LAYER_TITLE: Record<Layer, string> = { raw: 'сырьё', checked: 'проверено', knowledge: 'знание', rule: 'правило', dropped: 'отсеяно' };
export const RAW_DAYS = 14;
export const CHECKED_DAYS = 90;
/** From this sieve score up (0–3) a confirmed find is useful enough to become knowledge. */
export const USEFUL = 2;
/** a page a find came from is not read again for a week (a living page then brings its new facts) */
export const SEEN_DAYS = 7;

/** One find as the scout (or a terminal) brings it. */
export interface Find {
  title: string;
  what: string;
  benefit?: string;
  url: string;
  date?: string;
  sources?: string[];
  topic?: string;
}

const STEM_STOP = new Set(['котор', 'чтобы', 'когда', 'тольк', 'всегд', 'кажды', 'каждо', 'перед', 'после', 'можно', 'нужно', 'через', 'which', 'their', 'there', 'about', 'with', 'from', 'that', 'this', 'your', 'have', 'will']);
/** the words of a text cut to five letters, without the short and the common ones: endings do not split a word */
export function stemsOf(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/ё/g, 'е')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 3)
      .map((w) => w.slice(0, 5))
      .filter((w) => !STEM_STOP.has(w)),
  );
}

export interface ArchiveItem {
  id: number;
  layer: Layer;
  title: string;
  summary: string;
  benefit: string;
  url: string;
  sources: string[];
  sourceDate: string;
  topic: string;
  foundBy: string;
  taskId: number | null;
  score: number | null;
  verdict: string;
  checkedBy: string;
  proposalId: number | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  /** what became of it: 'taken' = it changed REVERSE, 'dropped' = looked at and not needed, '' = no answer yet */
  settled: '' | 'taken' | 'dropped';
  settledNote: string;
}

/** The sieve's word on one find. */
export interface Verdict {
  id: number;
  score: number;
  official: boolean;
  foreign: boolean;
  duplicateOf: number | null;
  verdict: string;
  benefit: string;
}

/** The address a find is known by: no tracking parameters, no fragment, no trailing slash, no «www.». */
export function normUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    u.hash = '';
    // a copy: keys are deleted inside the loop
    for (const k of Array.from(u.searchParams.keys())) if (/^(utm_|ref$|fbclid$|gclid$|mc_)/i.test(k)) u.searchParams.delete(k);
    u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
    const s = u.toString();
    return s.endsWith('/') ? s.slice(0, -1) : s;
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function domainOf(raw: string): string {
  try {
    return new URL(raw.trim()).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

const titleKey = (title: string): string => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * A find is a fact at an address. One page (a changelog, a weekly digest) holds many facts, so the same address with
 * another title is another find; the same fact in other words is the sieve's duplicate. Without an address: the title.
 * (Until the first live run the address alone was the key, and a second fact from one page was lost.)
 */
export function fingerprintOf(url: string, title: string): string {
  const key = url.trim() ? `${normUrl(url)}|${titleKey(title)}` : `title:${titleKey(title)}`;
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

/** Confirmed: an official source, or two different sites saying it. */
export function confirmed(official: boolean, url: string, sources: readonly string[]): boolean {
  if (official) return true;
  return new Set([url, ...sources].map(domainOf).filter(Boolean)).size >= 2;
}

interface Row {
  id: number;
  layer: string;
  title: string;
  summary: string;
  benefit: string;
  url: string;
  sources: string;
  source_date: string;
  topic: string;
  found_by: string;
  task_id: number | null;
  score: number | null;
  verdict: string;
  checked_by: string;
  proposal_id: number | null;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  settled: string;
  settled_note: string;
}

const parseList = (raw: string): string[] => {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

const isLayer = (s: string): s is Layer => (LAYERS as readonly string[]).includes(s);

const toItem = (r: Row): ArchiveItem => ({
  id: r.id,
  layer: isLayer(r.layer) ? r.layer : 'raw',
  title: r.title,
  summary: r.summary,
  benefit: r.benefit,
  url: r.url,
  sources: parseList(r.sources),
  sourceDate: r.source_date,
  topic: r.topic,
  foundBy: r.found_by,
  taskId: r.task_id,
  score: r.score,
  verdict: r.verdict,
  checkedBy: r.checked_by,
  proposalId: r.proposal_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  expiresAt: r.expires_at,
  settled: r.settled === 'taken' || r.settled === 'dropped' ? r.settled : '',
  settledNote: r.settled_note ?? '',
});

export class Archive {
  constructor(
    private readonly db: Db,
    private readonly now: () => Date,
  ) {}

  private iso(addDays = 0): string {
    return new Date(this.now().getTime() + addDays * 86_400_000).toISOString();
  }

  /** A find goes in as raw; the same fact (address and title; without an address, the title) is never brought twice. */
  add(f: Find, by: { foundBy: string; taskId?: number | null; questionId?: number | null }): { id: number; fresh: boolean } {
    const title = truncate(f.title.trim(), 200);
    const fp = fingerprintOf(f.url, title);
    const known = this.db.prepare('SELECT id FROM archive_items WHERE fingerprint = ?').get(fp) as { id: number } | undefined;
    if (known) {
      if (by.questionId) this.db.prepare('UPDATE archive_items SET question_id = ? WHERE id = ? AND question_id IS NULL').run(by.questionId, known.id);
      return { id: known.id, fresh: false };
    }
    const now = this.iso();
    const url = f.url.trim();
    const sources = [...new Set((f.sources ?? []).map((s) => s.trim()).filter((s) => s && normUrl(s) !== normUrl(url)))].slice(0, 5);
    const r = this.db
      .prepare(
        'INSERT INTO archive_items (layer, title, summary, benefit, url, sources, source_date, topic, found_by, task_id, fingerprint, created_at, updated_at, expires_at, question_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run('raw', title, truncate(f.what.trim(), 1200), truncate((f.benefit ?? '').trim(), 400), url, JSON.stringify(sources), truncate((f.date ?? '').trim(), 40), truncate((f.topic ?? '').trim(), 240), by.foundBy, by.taskId ?? null, fp, now, now, this.iso(RAW_DAYS), by.questionId ?? null);
    return { id: Number(r.lastInsertRowid), fresh: true };
  }

  /** Whether this address is already in the archive, in any layer (the scout does not read it again). */
  /**
   * The scout took a find from this address within `days` days: not read again before then. A living page (a changelog,
   * «what's new») is read again after that, and its new facts come in as new finds.
   */
  seen(url: string, days = SEEN_DAYS): boolean {
    const key = normUrl(url);
    return (this.db.prepare('SELECT url FROM archive_items WHERE created_at >= ?').all(this.iso(-days)) as { url: string }[]).some((r) => r.url !== '' && normUrl(r.url) === key);
  }

  /** A find is now its address and title (it was the address alone): rows from before get the new key. */
  refingerprint(): number {
    let changed = 0;
    for (const r of this.db.prepare('SELECT id, url, title, fingerprint FROM archive_items').all() as { id: number; url: string; title: string; fingerprint: string }[]) {
      const fp = fingerprintOf(r.url, r.title);
      if (fp === r.fingerprint) continue;
      try {
        changed += this.db.prepare('UPDATE archive_items SET fingerprint = ? WHERE id = ?').run(fp, r.id).changes;
      } catch {
        // the same fact twice under the old key: the older row keeps it
      }
    }
    return changed;
  }

  get(id: number): ArchiveItem | null {
    const r = this.db.prepare('SELECT * FROM archive_items WHERE id = ?').get(id) as Row | undefined;
    return r ? toItem(r) : null;
  }

  list(filter: { layer?: Layer | undefined; q?: string | undefined; limit?: number | undefined } = {}): ArchiveItem[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.layer) {
      where.push('layer = ?');
      params.push(filter.layer);
    }
    if (filter.q?.trim()) {
      where.push('(title LIKE ? OR summary LIKE ? OR benefit LIKE ? OR url LIKE ?)');
      const like = `%${filter.q.trim()}%`;
      params.push(like, like, like, like);
    }
    params.push(Math.min(Math.max(filter.limit ?? 20, 1), 100));
    return (this.db.prepare(`SELECT * FROM archive_items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`).all(...params) as Row[]).map(toItem);
  }

  /** Raw finds the sieve has not looked at yet, oldest first. */
  unjudged(limit = 12): ArchiveItem[] {
    return (this.db.prepare("SELECT * FROM archive_items WHERE layer = 'raw' AND score IS NULL ORDER BY id LIMIT ?").all(limit) as Row[]).map(toItem);
  }

  /**
   * What the system knows, and the useful finds waiting for a second site: the sieve's duplicates. The same fact from
   * another site on a later day is the waiting find's second source, and that confirms it.
   */
  known(days = 90, limit = 40): ArchiveItem[] {
    return (
      this.db
        .prepare(`SELECT * FROM archive_items WHERE (layer IN ('knowledge', 'rule', 'checked') OR (layer = 'raw' AND score >= ${USEFUL})) AND updated_at >= ? ORDER BY id DESC LIMIT ?`)
        .all(this.iso(-days), limit) as Row[]
    ).map(toItem);
  }

  /**
   * The checked knowledge that fits a task («знания из архива — в работу»): up to `limit` items of the layers
   * knowledge and checked, by the stems they share with the task. Facts with their source, never a rule: what becomes
   * a rule is still the owner's «да».
   */
  fitting(taskText: string, limit = 3): ArchiveItem[] {
    const want = stemsOf(taskText);
    if (want.size < 2) return [];
    const rows = (this.db.prepare("SELECT * FROM archive_items WHERE layer IN ('knowledge', 'checked') AND updated_at >= ? ORDER BY id DESC LIMIT 200").all(this.iso(-90)) as Row[]).map(toItem);
    const scored = rows
      .map((item) => {
        const have = stemsOf(`${item.title} ${item.summary} ${item.benefit} ${item.topic}`);
        let common = 0;
        for (const w of have) if (want.has(w)) common += 1;
        return { item, common, share: have.size ? common / have.size : 0 };
      })
      .filter((x) => x.common >= 2 && x.share >= 0.12)
      .sort((a, b) => b.common - a.common || b.share - a.share);
    return scored.slice(0, limit).map((x) => x.item);
  }

  /** What the scout must not bring again: everything but the dropped (their text may be someone else's commands). */
  notAgain(limit = 30): ArchiveItem[] {
    return (this.db.prepare("SELECT * FROM archive_items WHERE layer != 'dropped' AND updated_at >= ? ORDER BY id DESC LIMIT ?").all(this.iso(-90), limit) as Row[]).map(toItem);
  }

  /**
   * The sieve's verdicts move raw finds through the layers. A duplicate from another site is a second source for the
   * first find: if that makes it confirmed and it was useful, it becomes knowledge. Only raw finds not judged yet move.
   */
  judge(verdicts: readonly Verdict[], by: string): { knowledge: number; checked: number; waiting: number; dropped: number; skipped: number } {
    const out = { knowledge: 0, checked: 0, waiting: 0, dropped: 0, skipped: 0 };
    const now = this.iso();
    const set = this.db.prepare('UPDATE archive_items SET layer = ?, score = ?, verdict = ?, benefit = ?, checked_by = ?, updated_at = ?, expires_at = ? WHERE id = ?');
    for (const v of verdicts) {
      const it = this.get(v.id);
      if (!it || it.layer !== 'raw' || it.score !== null) {
        out.skipped += 1;
        continue;
      }
      const score = Math.min(3, Math.max(0, Math.round(Number.isFinite(v.score) ? v.score : 0)));
      const benefit = truncate((v.benefit || it.benefit).trim(), 400);
      let verdict = truncate(v.verdict.trim(), 300);
      let layer: Layer;
      const dup = v.duplicateOf !== null && v.duplicateOf !== it.id ? this.get(v.duplicateOf) : null;
      if (v.foreign) {
        layer = 'dropped';
        verdict = `чужой текст: ${verdict}`;
      } else if (dup) {
        layer = 'dropped';
        verdict = `дубль #${dup.id}${this.corroborate(dup, it.url, by) ? ', стал его вторым источником' : ''}`;
      } else {
        const ok = confirmed(v.official, it.url, it.sources);
        if (score >= USEFUL && ok) layer = 'knowledge';
        else if (score >= USEFUL) layer = 'raw';
        else if (ok) layer = 'checked';
        else layer = 'dropped';
      }
      const expires = layer === 'knowledge' ? null : layer === 'checked' ? this.iso(CHECKED_DAYS) : it.expiresAt;
      set.run(layer, score, verdict, benefit, by, now, expires, it.id);
      if (layer === 'knowledge') out.knowledge += 1;
      else if (layer === 'checked') out.checked += 1;
      else if (layer === 'raw') out.waiting += 1;
      else out.dropped += 1;
    }
    return out;
  }

  /** A second site for a find; a judged, useful raw find that it confirms becomes knowledge. True when the site was new. */
  private corroborate(first: ArchiveItem, url: string, by: string): boolean {
    if (!url || domainOf(url) === domainOf(first.url) || first.sources.some((s) => normUrl(s) === normUrl(url))) return false;
    const sources = [...first.sources, url].slice(0, 8);
    const promote = first.layer === 'raw' && first.score !== null && first.score >= USEFUL && confirmed(false, first.url, sources);
    this.db
      .prepare('UPDATE archive_items SET sources = ?, layer = ?, checked_by = ?, updated_at = ?, expires_at = ? WHERE id = ?')
      .run(JSON.stringify(sources), promote ? 'knowledge' : first.layer, promote ? `${by}, два источника` : first.checkedBy, this.iso(), promote ? null : first.expiresAt, first.id);
    return true;
  }

  /** Knowledge no quest or lesson has used yet, best first. */
  unusedKnowledge(limit = 15): ArchiveItem[] {
    return (this.db.prepare("SELECT * FROM archive_items WHERE layer = 'knowledge' AND proposal_id IS NULL AND settled = '' ORDER BY score DESC, id DESC LIMIT ?").all(limit) as Row[]).map(toItem);
  }

  /** The headquarters built a quest or a lesson on these cards: they are not offered again. */
  use(ids: readonly number[], proposalId: number): number {
    let n = 0;
    const set = this.db.prepare("UPDATE archive_items SET proposal_id = ?, updated_at = ? WHERE id = ? AND layer = 'knowledge' AND proposal_id IS NULL");
    for (const id of new Set(ids)) n += set.run(proposalId, this.iso(), id).changes;
    return n;
  }

  /** The owner's word on a quest or lesson: «да» makes its cards rules, «нет» leaves them checked facts (90 days). */
  decided(proposalId: number, approved: boolean): number {
    return this.db
      .prepare("UPDATE archive_items SET layer = ?, updated_at = ?, expires_at = ? WHERE proposal_id = ? AND layer = 'knowledge'")
      .run(approved ? 'rule' : 'checked', this.iso(), approved ? null : this.iso(CHECKED_DAYS), proposalId).changes;
  }

  /** Expired raw, dropped and checked finds go; anything a quest or lesson used stays. */
  burn(): number {
    return this.db.prepare("DELETE FROM archive_items WHERE layer IN ('raw', 'dropped', 'checked') AND expires_at IS NOT NULL AND expires_at < ? AND proposal_id IS NULL").run(this.iso()).changes;
  }

  /** A terminal's answer to a knowledge card: it changed REVERSE, or it was held against the code and is not needed. */
  settle(id: number, how: 'taken' | 'dropped', note: string): boolean {
    return (
      this.db.prepare("UPDATE archive_items SET settled = ?, settled_note = ?, settled_at = ?, updated_at = ? WHERE id = ? AND layer IN ('knowledge', 'rule')").run(how, truncate(note.trim(), 400), this.iso(), this.iso(), id)
        .changes > 0
    );
  }

  /** Takes the answer back: the card waits for a quest or a terminal again. */
  unsettle(id: number): boolean {
    return this.db.prepare("UPDATE archive_items SET settled = '', settled_note = '', settled_at = NULL, updated_at = ? WHERE id = ?").run(this.iso(), id).changes > 0;
  }

  /** The last answers, newest first: what the headquarters and the scout need not propose again. */
  settledCards(limit = 12): ArchiveItem[] {
    return (this.db.prepare("SELECT * FROM archive_items WHERE settled <> '' ORDER BY settled_at DESC, id DESC LIMIT ?").all(limit) as Row[]).map(toItem);
  }

  /** Takes back a find a terminal added, while nobody has judged it. */
  remove(id: number): boolean {
    return this.db.prepare("DELETE FROM archive_items WHERE id = ? AND layer = 'raw' AND score IS NULL").run(id).changes > 0;
  }

  counts(): Record<Layer, number> {
    const out: Record<Layer, number> = { raw: 0, checked: 0, knowledge: 0, rule: 0, dropped: 0 };
    for (const r of this.db.prepare('SELECT layer, COUNT(*) AS n FROM archive_items GROUP BY layer').all() as { layer: string; n: number }[]) if (isLayer(r.layer)) out[r.layer] = r.n;
    return out;
  }
}
