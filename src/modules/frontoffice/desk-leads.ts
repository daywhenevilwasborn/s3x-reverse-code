import type { Db } from '@main/db/connection';
import { FixPricesSchema, type FixPrices } from '@shared/settings';
import { fixOffers } from '../agents/letter-style';

/**
 * The general US leads on the caller's desk (20.11, Lelouch): not only the front-office trades, every US lead with a
 * phone. The small jobs (a site fix, a booking page) are where the friend learns to call without burning the big
 * front-desk prospects; the letters already went to some of them, and the card says so, so the call can lean on it.
 * His marks come back into the leads list itself (status, notes, «don't contact»).
 */

/** The US state codes: a lead is on the desk only when its city ends with one (the leads list has no country column). */
const US_STATES = new Set('AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' '));

export function usState(city: string): string {
  const m = /,\s*([A-Z]{2})\s*$/.exec(city.trim());
  return m && US_STATES.has(m[1]!) ? m[1]! : '';
}

/** The first US phone number in a lead's contacts: «+13018993844» and «(365) 285-9120», or null. */
export function usPhone(text: string): { tel: string; pretty: string } | null {
  const m = /(?:\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-]?(\d{3})[\s.-]?(\d{4})\b/.exec(text);
  if (!m) return null;
  return { tel: `+1${m[1]}${m[2]}${m[3]}`, pretty: `(${m[1]}) ${m[2]}-${m[3]}` };
}

/** What a lead's mark on the desk is: the same marks as the front-office cards. */
export type LeadMark = '' | 'callback' | 'interested' | 'demo' | 'won' | 'no' | 'dnc';
export const LEAD_MARKS: readonly LeadMark[] = ['', 'callback', 'interested', 'demo', 'won', 'no', 'dnc'];

export interface DeskLead {
  id: number;
  name: string;
  niche: string;
  city: string;
  state: string;
  phone: string;
  tel: string;
  website: string;
  /** what we offer: the most visible fix the site check found, or a new site when there is none */
  offer: string;
  price: string;
  why: string;
  backup: string;
  backupPrice: string;
  pitch: string;
  /** how strong the reason to call is (the site check's score) */
  need: number;
  /** '' never written to; else the day of the first message and how it went */
  emailed: string;
  emailedBy: 'email' | 'instagram' | 'other' | '';
  emailSubject: string;
  /** they answered a letter (an auto-reply does not count) */
  replied: boolean;
  status: string;
  mark: LeadMark;
  note: string;
  markedAt: string;
}

interface Row {
  id: number;
  name: string;
  channel: string;
  url: string;
  contact: string;
  alt_contact: string;
  niche: string;
  city: string;
  status: string;
  do_not_contact: number;
  screen_state: string;
  screen_score: number;
  screen_detail: string;
  auto_reply_at: string | null;
  updated_at: string;
  first_sent: string | null;
  sent_by: string | null;
  subject: string | null;
  mark: string | null;
  mark_note: string | null;
  mark_at: string | null;
}

/** The prices the letters use (Settings → outreach), so the call and the letter never name two prices. */
export function fixPricesOf(db: Db): FixPrices {
  try {
    const raw = (db.prepare("SELECT value FROM settings WHERE key = 'outreach'").get() as { value: string } | undefined)?.value;
    if (raw) return FixPricesSchema.parse((JSON.parse(raw) as { fixPrices?: unknown }).fixPrices ?? {});
  } catch {
    /* defaults */
  }
  return FixPricesSchema.parse({});
}

const BOOKS = /salon|spa\b|nail|lash|brow|beauty|barber|hair|tattoo|massage|yoga|pilates|fitness|gym|studio|dental|dentist|clinic|chiro|physio|therap|vet\b|groom|photograph|law|real estate|auto repair/i;

const day = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
};

/** The card's offer for one lead: the fix from the price list the letters use; no fix → a new site (or a landing). */
export function leadOffer(r: Pick<Row, 'name' | 'niche' | 'screen_state' | 'screen_detail'>, prices: FixPrices): Pick<DeskLead, 'offer' | 'price' | 'why' | 'backup' | 'backupPrice'> {
  let problems: string[] = [];
  try {
    problems = (JSON.parse(r.screen_detail || '{}') as { problems?: string[] }).problems ?? [];
  } catch {
    problems = [];
  }
  const fixes = fixOffers(problems, 'us', r.niche, prices);
  // a business whose clients book a time also misses calls: the front desk is its backup; for the rest, a new site
  const backup = BOOKS.test(r.niche) ? { backup: 'AI Front Desk', backupPrice: '$497 setup + $297/mo' } : { backup: 'New website', backupPrice: 'landing from $150 · website from $400' };
  if (fixes.length) {
    const first = fixes[0]!;
    const more = fixes.slice(1, 3).map((f) => `${f.also} (${f.price})`);
    return { offer: 'Website fix', price: first.price, why: `${first.also}${more.length ? `. Also: ${more.join('; ')}` : ''}`, ...backup };
  }
  if (r.screen_state === 'nosite') return { offer: 'New website', price: 'landing from $150 · website from $400', why: 'no website of their own, only social pages', ...backup };
  // nothing broken found: the easiest practice call there is — no problem to prove, one open question
  return { offer: 'Website refresh', price: 'fix from $39 · new website from $400', why: 'we found nothing broken on their website, so this is an easy practice call: ask what they would like more of (calls, bookings, reviews) and offer that', ...backup };
}

function pitchFor(r: Row, o: Pick<DeskLead, 'offer' | 'price' | 'why'>): string {
  const wrote = r.first_sent ? ` We also sent a short email about it on ${day(r.first_sent)}.` : '';
  if (o.offer === 'Website fix') return `I was looking at ${r.name}'s website and noticed ${o.why.split('. Also:')[0]}. We fix exactly that for ${o.price}, usually in a day or two.${wrote}`;
  if (o.offer === 'New website') return `I couldn't find a website for ${r.name}, only social pages. We build simple websites that bring calls and bookings, a landing page from $150.${wrote}`;
  return `Quick question about ${r.name}'s website: is it bringing you customers, or is it mostly just there? We help local businesses get more calls and bookings from their website; small fixes start at $39.${wrote}`;
}

/**
 * Every US lead with a phone that the caller may call, except the ones already on the desk as front-office companies.
 * Closed ones (won, lost, «don't contact») stay a week so the friend sees what became of them, then leave.
 */
export function deskLeads(db: Db, now: Date): DeskLead[] {
  const has = (t: string): boolean => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (!has('leads') || !has('outreach_log')) return [];
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const outbox = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agent_outbox'").get();
  const rows = db
    .prepare(
      `SELECT l.id, l.name, l.channel, l.url, l.contact, l.alt_contact, l.niche, l.city, l.status, l.do_not_contact, l.screen_state, l.screen_score,
              l.screen_detail, l.auto_reply_at, l.updated_at,
              (SELECT MIN(o.sent_at) FROM outreach_log o WHERE o.lead_id = l.id) AS first_sent,
              (SELECT o.channel FROM outreach_log o WHERE o.lead_id = l.id ORDER BY o.sent_at LIMIT 1) AS sent_by,
              ${outbox ? "(SELECT x.subject FROM agent_outbox x WHERE x.lead_id = l.id AND x.status = 'sent' ORDER BY x.sent_at LIMIT 1)" : 'NULL'} AS subject,
              c.mark, c.note AS mark_note, c.at AS mark_at
         FROM leads l LEFT JOIN fo_lead_calls c ON c.lead_id = l.id
        WHERE l.language = 'en' AND l.status != 'paused'
          AND NOT EXISTS (SELECT 1 FROM fo_prospects p WHERE p.lead_id = l.id)
        ORDER BY l.id`,
    )
    .all() as Row[];
  const prices = fixPricesOf(db);
  const seen = new Set<string>();
  const out: DeskLead[] = [];
  for (const r of rows) {
    const state = usState(r.city);
    if (!state) continue;
    const phone = usPhone(`${r.contact} ${r.alt_contact}`);
    if (!phone || seen.has(phone.tel)) continue;
    const marked = r.mark_at && r.mark_at >= weekAgo;
    const closed = r.do_not_contact === 1 || r.status === 'lost' || r.status === 'won';
    if (closed && !(marked || r.updated_at >= weekAgo)) continue;
    seen.add(phone.tel);
    const o = leadOffer(r, prices);
    out.push({
      id: r.id,
      name: r.name,
      niche: r.niche,
      city: r.city,
      state,
      phone: phone.pretty,
      tel: phone.tel,
      website: /^https?:\/\//i.test(r.url) ? r.url : '',
      ...o,
      pitch: pitchFor(r, o),
      need: r.screen_state === 'strong' ? Math.min(10, 4 + r.screen_score) : r.screen_state === 'nosite' ? 5 : 2,
      emailed: r.first_sent ? r.first_sent.slice(0, 10) : '',
      emailedBy: r.first_sent ? ((['email', 'instagram'].includes(r.sent_by ?? '') ? r.sent_by : 'other') as DeskLead['emailedBy']) : '',
      emailSubject: r.subject ?? '',
      replied: r.status === 'replied',
      status: r.status,
      mark: (LEAD_MARKS as readonly string[]).includes(r.mark ?? '') ? (r.mark as LeadMark) : '',
      note: r.mark_note ?? '',
      markedAt: r.mark_at ?? '',
    });
  }
  return out;
}

const SAID: Record<LeadMark, string> = { '': 'отметка снята', callback: 'не дозвонился / перезвонить', interested: 'интересно', demo: 'отправил пример', won: 'согласился', no: 'не интересно', dnc: 'просит не звонить' };

/**
 * The caller's mark on a general lead: kept on the desk side (fo_lead_calls) and written into the lead itself.
 * «Said yes» makes it a client; «not interested» / «don't call» close it and stop the letters; a conversation
 * («interested», «demo sent») takes it out of the letter queue; «call back» only adds the note.
 */
export function setLeadMark(db: Db, leadId: number, mark: LeadMark, note: string, at: string): { name: string; before: LeadMark } | null {
  const lead = db.prepare('SELECT name, status FROM leads WHERE id = ?').get(leadId) as { name: string; status: string } | undefined;
  if (!lead) return null;
  const prev = db.prepare('SELECT mark, note FROM fo_lead_calls WHERE lead_id = ?').get(leadId) as { mark: LeadMark; note: string } | undefined;
  db.prepare('INSERT INTO fo_lead_calls (lead_id, mark, note, at) VALUES (?, ?, ?, ?) ON CONFLICT(lead_id) DO UPDATE SET mark = excluded.mark, note = excluded.note, at = excluded.at').run(leadId, mark, note.slice(0, 2000), at);
  if (prev && prev.mark === mark && prev.note === note) return { name: lead.name, before: prev.mark };
  const to = mark === 'won' ? 'won' : mark === 'no' || mark === 'dnc' ? 'lost' : (mark === 'interested' || mark === 'demo') && ['new', 'queued', 'sent'].includes(lead.status) ? 'call' : null;
  const line = `[звонок ${at.slice(0, 10)}] звонящий: ${SAID[mark]}${note.trim() ? ` — ${note.trim().slice(0, 300)}` : ''}`;
  db.prepare('UPDATE leads SET notes = trim(notes || char(10) || ?), updated_at = ? WHERE id = ?').run(line, at, leadId);
  if (to && lead.status !== 'won') db.prepare('UPDATE leads SET status = ? WHERE id = ?').run(to, leadId);
  if (mark === 'no' || mark === 'dnc') db.prepare('UPDATE leads SET do_not_contact = 1 WHERE id = ?').run(leadId);
  return { name: lead.name, before: prev?.mark ?? '' };
}
