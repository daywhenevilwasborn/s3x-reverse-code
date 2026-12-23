import type { AppContext } from '@main/core/context';
import { hasTable } from '@main/db/util';
import { isAcceptAll } from '@shared/email';
import { ownMail } from '@shared/site-mail';
import { claimEvidence, claimsOf, fieldSlowness, leadsService, parseDetail, quotedSpeed, quotesIn, supports, unreadFacts, type Claim, type ScreenDetail } from '@modules/leads/api';
import { TAINT_MARK } from '../run/tools';
import { TAINTED_ISSUE } from './outbox';
import type { DossierChange, DossierClaim, LetterDossier, OutboxItem, Region } from './outbox-types';

/**
 * The dossier of one letter (23.12, the owner's «досье исполнения»): everything the base already keeps about a letter,
 * in one place and in the order a reviewer asks it. What was the task, who wrote it and with which model, what it read,
 * which facts the letter states and what each one stands on, the address and its check, who let it go and what the code
 * changed after that, how it ended. Read only: it builds nothing new and changes nothing.
 */

/** tools that bring outside text into a task */
const READERS = new Set(['web_read', 'web_search', 'lead_site', 'study_site', 'fo_run', 'fo_ask']);

const day = (iso: string | null | undefined): string | null => (iso ? iso.slice(0, 10) : null);

/** The last «tag [YYYY-MM-DD]: …» line of the lead's notes: its date and what follows. */
function lastNote(notes: string, tag: string): { at: string; text: string } | null {
  const re = new RegExp(`${tag} \\[(\\d{4}-\\d{2}-\\d{2})\\]:\\s*([^|\\n]*)`, 'g');
  let hit: RegExpExecArray | null = null;
  for (let m = re.exec(notes); m; m = re.exec(notes)) hit = m;
  return hit ? { at: hit[1]!, text: hit[2]!.trim() } : null;
}

const figures = (speed: { score: number; lcp: number }): string => `${speed.score}/100, ${speed.lcp}`;

/**
 * Every fact the letter (and its subject) states, each with what it stands on, as the last look before the send would
 * judge it: the site check's problems (seen by a browser or only in the page's code), Google's speed measured on a
 * phone, Google's figures of real visitors, the words the check wrote down. Pure: the tests feed it a lead's record.
 */
export function factsOf(body: string, subject: string, detail: ScreenDetail | null, notes: string, name: string, checkedAt: string | null, remarks = ''): DossierClaim[] {
  const out: DossierClaim[] = [];
  const problems = detail?.problems ?? [];
  const seenBy = detail?.proof ? 'browser' : 'code';
  const site = lastNote(notes, 'site-check');
  const checked = day(checkedAt) ?? site?.at ?? null;
  const evidence = site ? (/\(([^)]*)\)/.exec(site.text)?.[1] ?? '') : '';
  const said = claimEvidence(body);
  const fromSubject = claimsOf(subject).filter((c) => !said.some((e) => e.claim === c)).map((claim) => ({ claim, sentence: subject }));
  for (const { claim, sentence } of [...said, ...fromSubject]) {
    if (claim === 'slow') {
      // the last look measures again and says so in its remark («сейчас PageSpeed 38/100, 12.1 с»): that is the newest figure
      const now = /сейчас PageSpeed (\d+)\/100, (\d+(?:[.,]\d+)?) с/.exec(remarks);
      const speed = now ? { score: Number(now[1]), lcp: Number(now[2]!.replace(',', '.')) } : detail?.speed;
      const measured = now ? null : (lastNote(notes, 'pagespeed')?.at ?? checked);
      if (!speed || speed.score < 0) {
        out.push({ claim, sentence, state: 'unproven', source: 'none', at: null, detail: '' });
        continue;
      }
      const q = quotedSpeed(body);
      const fast = speed.lcp < 4 || speed.score >= 70;
      const moved = (q.lcp !== null && Math.abs(speed.lcp - q.lcp) / q.lcp > 0.35) || (q.score !== null && Math.abs(speed.score - q.score) > 12);
      out.push({ claim, sentence, state: fast ? 'unproven' : moved ? 'stale' : 'proven', source: 'pagespeed', at: measured, detail: figures(speed) });
      continue;
    }
    if (claim === 'field_slow') {
      const field = detail?.signals?.field ?? null;
      const slow = fieldSlowness(field);
      out.push({ claim, sentence, state: slow ? 'proven' : 'unproven', source: field ? 'crux' : 'none', at: field?.at ?? null, detail: field ? `${field.lcp ?? '—'} / ${field.inp ?? '—'}` : '' });
      continue;
    }
    const holds = supports(claim as Exclude<Claim, 'slow' | 'field_slow'>, problems);
    out.push({ claim, sentence, state: holds ? 'proven' : 'unproven', source: holds ? seenBy : 'none', at: holds ? checked : null, detail: holds && claim === 'no_booking' ? evidence : '' });
  }
  const known = `${notes} ${name}`.toLowerCase();
  for (const q of new Set([...quotesIn(subject), ...quotesIn(body)])) {
    const found = known.includes(q.toLowerCase());
    out.push({ claim: 'quote', sentence: q, state: found ? 'proven' : 'unproven', source: found ? 'words' : 'none', at: found ? checked : null, detail: q });
  }
  for (const s of unreadFacts(body)) out.push({ claim: 'unread', sentence: s, state: 'unproven', source: 'none', at: null, detail: '' });
  return out;
}

const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
const LINK = /https?:\/\/\S+|\b[\w-]+\.pages\.dev\S*/gi;

/** What changed between the letter that was let go and the letter as it stands (or as it went). */
export function changesOf(approved: { to: string; subject: string; body: string } | null, now: { to: string; subject: string; body: string }): DossierChange[] {
  if (!approved) return [];
  const out: DossierChange[] = [];
  if (approved.to.toLowerCase() !== now.to.toLowerCase()) out.push({ what: 'to', before: approved.to, after: now.to });
  if (approved.subject !== now.subject) out.push({ what: 'subject', before: approved.subject, after: now.subject });
  if (approved.body === now.body) return out;
  const qa = quotedSpeed(approved.body);
  const qb = quotedSpeed(now.body);
  if (qa.lcp !== qb.lcp || qa.score !== qb.score) out.push({ what: 'figures', before: `${qa.score ?? '—'}/100, ${qa.lcp ?? '—'}`, after: `${qb.score ?? '—'}/100, ${qb.lcp ?? '—'}` });
  const la = approved.body.match(LINK) ?? [];
  const lb = now.body.match(LINK) ?? [];
  if (la.length !== lb.length || la.some((l, i) => l !== lb[i])) out.push({ what: 'links', before: la.join(' '), after: lb.join(' ') });
  // the rest of the text, without figures and links: the first sentence that went and the first that came
  const bare = (t: string) => sentences(t.replace(LINK, ' ').replace(/\d+(?:[.,]\d+)?/g, '#'));
  const a = bare(approved.body);
  const b = bare(now.body);
  const gone = a.find((x) => !b.includes(x));
  const came = b.find((x) => !a.includes(x));
  if (gone || came) {
    const raw = (list: string[], all: string) => (list.length ? sentences(all.replace(LINK, ' ')).find((x) => x.replace(/\d+(?:[.,]\d+)?/g, '#') === list[0]) ?? list[0]! : '');
    out.push({ what: 'text', before: gone ? raw([gone], approved.body) : '', after: came ? raw([came], now.body) : '' });
  }
  return out;
}

interface Row {
  id: number;
  region: Region;
  lead_id: number;
  task_id: number | null;
  to_addr: string;
  subject: string;
  body: string;
  status: OutboxItem['status'];
  issues: string;
  error: string;
  created_at: string;
  sent_at: string | null;
  mailbox: string | null;
  overridden: string;
  approved_by: string;
  approved_at: string | null;
  approved: string;
}

const lines = (text: string): string[] => (text ? text.split('\n').map((x) => x.trim()).filter(Boolean) : []);

function parseApproved(json: string): { to: string; subject: string; body: string } | null {
  try {
    const v = JSON.parse(json) as { to?: unknown; subject?: unknown; body?: unknown };
    return typeof v.to === 'string' && typeof v.subject === 'string' && typeof v.body === 'string' ? { to: v.to, subject: v.subject, body: v.body } : null;
  } catch {
    return null;
  }
}

/** The dossier of letter `id`, or null when there is no such letter. */
export function letterDossier(ctx: AppContext, id: number): LetterDossier | null {
  const db = ctx.db;
  const r = db.prepare('SELECT * FROM agent_outbox WHERE id = ?').get(id) as Row | undefined;
  if (!r) return null;
  let lead;
  try {
    lead = leadsService(ctx).get(r.lead_id);
  } catch {
    lead = null;
  }
  const detailRow = db.prepare('SELECT screen_detail AS d FROM leads WHERE id = ?').get(r.lead_id) as { d: string | null } | undefined;
  const detail = parseDetail(detailRow?.d ?? '');
  const notes = lead?.notes ?? '';

  const task = r.task_id
    ? (db.prepare('SELECT t.id, t.title, t.brief, t.created_at AS at, t.engine_model AS model, a.name AS agent FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.id = ?').get(r.task_id) as
        | { id: number; title: string; brief: string; at: string; model: string | null; agent: string }
        | undefined)
    : undefined;

  let engine: LetterDossier['engine'] = null;
  let readers = 0;
  if (task && hasTable(db, 'agent_events')) {
    const events = db.prepare("SELECT kind, meta FROM agent_events WHERE task_id = ? AND kind IN ('engine', 'tool') ORDER BY id").all(task.id) as { kind: string; meta: string | null }[];
    let calls = 0;
    let tools = 0;
    let tokens = 0;
    let name = '';
    let model = '';
    for (const e of events) {
      let m: { engine?: string; model?: string; tokens?: number; tool?: string } = {};
      try {
        m = e.meta ? (JSON.parse(e.meta) as typeof m) : {};
      } catch {
        // an old line without data
      }
      if (e.kind === 'engine' && m.engine) {
        calls += 1;
        tokens += typeof m.tokens === 'number' ? m.tokens : 0;
        name = m.engine;
        model = m.model ?? model;
      } else if (e.kind === 'tool' && m.tool) {
        tools += 1;
        if (READERS.has(m.tool)) readers += 1;
      }
    }
    if (calls > 0 || task.model) engine = { name, model: model || task.model || '', calls, tools, tokens };
  }

  const approved = parseApproved(r.approved);
  const by = (r.approved_by || (r.overridden && (r.status === 'ready' || r.status === 'sent') ? 'owner' : '')) as LetterDossier['approval']['by'];
  const remarks = lines(r.issues);
  const overridden = lines(r.overridden);
  return {
    id: r.id,
    status: r.status,
    region: r.region,
    createdAt: r.created_at,
    task: task ? { id: task.id, title: task.title, agent: task.agent, at: task.at } : null,
    engine,
    read: { tools: readers, tainted: [...remarks, ...overridden].includes(TAINTED_ISSUE) || (task?.brief ?? '').includes(TAINT_MARK) },
    site: { url: lead?.url ?? '', checkedAt: day(lead?.screenCheckedAt), problems: detail?.problems ?? [], browser: Boolean(detail?.proof) },
    claims: factsOf(r.body, r.subject, detail, notes, lead?.name ?? '', lead?.screenCheckedAt ?? null, ['ready', 'held', 'failed'].includes(r.status) ? `${r.error}\n${r.issues}` : ''),
    address: {
      to: r.to_addr,
      state: lead?.emailState ?? 'unknown',
      checkedAt: day(lead?.emailCheckedAt),
      ownDomain: Boolean(lead?.url && ownMail(r.to_addr, lead.url)),
      catchAll: isAcceptAll(lead?.emailState, lead?.emailDetail),
    },
    approval: { by, at: r.approved_at, known: Boolean(r.approved_by), changes: changesOf(approved, { to: r.to_addr, subject: r.subject, body: r.body }) },
    remarks,
    overridden,
    outcome: { sentAt: r.sent_at, mailbox: r.mailbox, lead: lead?.status ?? '', error: r.error },
  };
}
