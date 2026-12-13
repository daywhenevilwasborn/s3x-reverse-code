import { createHash, createHmac } from 'node:crypto';
import type { HttpFetch } from '@main/core/context';
import type { FoActor, FoProspect, FoStatus } from './contract';
import { demoUrl, FO_OFFERS, nicheOf } from './logic';
import { nicheNotesEn } from './niches';
import { CALL_RULES, GUIDE, OBJECTIONS, SCRIPT } from './script';
import type { DeskLead, LeadMark } from './desk-leads';

/**
 * The caller's desk online (18.11). The friend in the US gets a link, not a program: a page on Cloudflare
 * (lab-showcase/call-desk) with whom to call, what to say and one tap per mark. REVERSE pushes the list there and takes
 * his marks back every few minutes, so his marks land in the front office and the general leads list as if he had
 * pressed them here. He sees only the call list: nothing of the rest of REVERSE leaves this computer.
 */
export const DESK_URL = 'https://call-desk.example';

/** One secret (the Pages secret DESK_SECRET, entered here too) is the owner's key; the caller's key is derived from it. */
export function callerKeyOf(secret: string): string {
  return createHmac('sha256', secret).update('caller').digest('hex').slice(0, 32);
}

export function callerLink(secret: string): string {
  return `${DESK_URL}/#k=${callerKeyOf(secret)}`;
}

const tel = (phone: string): string => {
  const d = phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `+1${d}` : `+${d}`;
};

export interface DeskPayload {
  made: string;
  home: string;
  guide: { title: string; items: string[] }[];
  /** why each trade needs it: the side panel he improvises from */
  trades: ReturnType<typeof nicheNotesEn>;
  rules: string[];
  script: { step: string; say: string }[];
  objections: { q: string; a: string }[];
  /** how many cards of each kind went out */
  counts: { big: number; small: number; emailed: number };
  rows: {
    /** the card's id on the page: «p12» a front-office company, «l345» a general lead */
    key: string;
    /** fo: a front-office company (the trades); lead: a general US lead */
    kind: 'fo' | 'lead';
    /** big: the AI front desk and the like (the money); small: a site fix or a new site (where he learns to call) */
    track: 'big' | 'small';
    id: number;
    name: string;
    /** two letters: the state, for the filter */
    state: string;
    /** '' never written to, else the day of our first message (yyyy-mm-dd) */
    emailed: string;
    emailedBy: string;
    emailSubject: string;
    replied: boolean;
    /** when his last mark was taken (closed cards say since when) */
    markedAt: string;
    niche: string;
    /** the trade's id: opens its note in the side panel */
    nicheId: string;
    city: string;
    phone: string;
    tel: string;
    website: string;
    demo: string;
    /** frontdesk | visibility | website: the color of the card */
    offerId: string;
    backupId: string;
    offer: string;
    price: string;
    why: string;
    backup: string;
    backupPrice: string;
    pitch: string;
    brief: string;
    ai: string;
    need: number;
    status: string;
    note: string;
  }[];
}

/** The companies the caller should see: a phone, no agent's flag, and not closed long ago (closed ones stay a week). */
export function deskRows(prospects: FoProspect[], now: Date): FoProspect[] {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  // one card per phone number: two sites of one company (or of one lead seller) must not be called twice
  const seen = new Set<string>();
  return [...prospects]
    .sort((a, b) => a.id - b.id)
    .filter((p) => p.phone && !p.flag && (!['won', 'no'].includes(p.status) || p.updatedAt >= weekAgo))
    .filter((p) => {
      const t = tel(p.phone);
      if (seen.has(t)) return false;
      seen.add(t);
      return true;
    });
}

/** where the caller lives: his own city's companies come first, and he can say he is local */
export const DESK_HOME = 'Orlando, FL';

/** what the letters did with a front-office company that is also a general lead */
export interface MailInfo {
  emailed: string;
  emailedBy: string;
  emailSubject: string;
  replied: boolean;
}

const NO_MAIL: MailInfo = { emailed: '', emailedBy: '', emailSubject: '', replied: false };

/** a lead's mark as the status the page knows */
function markStatus(mark: LeadMark): string {
  return mark === 'dnc' ? 'no' : mark || 'new';
}

export function deskPayload(prospects: FoProspect[], now: Date, leads: DeskLead[] = [], mail: Record<number, MailInfo> = {}): DeskPayload {
  const fo = deskRows(prospects, now);
  const foTels = new Set(fo.map((p) => tel(p.phone)));
  const rows: DeskPayload['rows'] = [
    ...fo.map((p) => {
      const main = FO_OFFERS[p.offer.main];
      const backup = FO_OFFERS[p.offer.backup];
      return {
        key: `p${p.id}`,
        kind: 'fo' as const,
        track: p.offer.main === 'website' ? ('small' as const) : ('big' as const),
        id: p.id,
        name: p.name,
        state: 'FL',
        ...(p.leadId ? (mail[p.leadId] ?? NO_MAIL) : NO_MAIL),
        markedAt: p.statusBy === 'caller' ? p.updatedAt : '',
        niche: nicheOf(p.niche)?.search ?? p.niche,
        nicheId: p.niche,
        city: `${p.city}, FL`,
        phone: p.phone,
        tel: tel(p.phone),
        website: p.website,
        demo: demoUrl(p),
        offerId: p.offer.main,
        backupId: p.offer.backup,
        offer: main.en,
        price: main.price,
        why: p.offer.whyEn,
        backup: backup.en,
        backupPrice: backup.price,
        pitch: p.pitch,
        // only a brief the owner did not reject; an unchecked one is still better than none for a call
        brief: p.brief && p.briefState !== 'bad' ? p.brief : '',
        ai: p.aiAsked > 0 ? `AI check: named in ${p.aiMentioned} of ${p.aiAsked} answers${p.competitors.length ? `; AI recommends instead: ${p.competitors.slice(0, 3).join(', ')}` : ''}.` : '',
        need: p.need,
        status: p.status,
        note: p.note,
      };
    }),
    // a general lead whose number is already a front-office card is not a second card
    ...leads
      .filter((l) => !foTels.has(l.tel))
      .map((l) => ({
        key: `l${l.id}`,
        kind: 'lead' as const,
        track: 'small' as const,
        id: l.id,
        name: l.name,
        state: l.state,
        emailed: l.emailed,
        emailedBy: l.emailedBy,
        emailSubject: l.emailSubject,
        replied: l.replied,
        markedAt: l.markedAt,
        niche: l.niche,
        nicheId: '',
        city: l.city,
        phone: l.phone,
        tel: l.tel,
        website: l.website,
        // a small job has no receptionist demo: the portfolio shows what we build
        demo: 'https://madetobetouched.pages.dev',
        offerId: 'website',
        backupId: l.backup === 'AI Front Desk' ? 'frontdesk' : 'website',
        offer: l.offer,
        price: l.price,
        why: l.why,
        backup: l.backup,
        backupPrice: l.backupPrice,
        pitch: l.pitch,
        brief: '',
        ai: '',
        need: l.need,
        // the page reads a lead's state from its mark (a general lead has no front-office status)
        status: markStatus(l.mark),
        note: l.note,
      })),
  ];
  return {
    counts: { big: rows.filter((r) => r.track === 'big').length, small: rows.filter((r) => r.track === 'small').length, emailed: rows.filter((r) => r.emailed).length },
    rows,
    made: now.toISOString(),
    home: DESK_HOME,
    guide: GUIDE,
    trades: nicheNotesEn(),
    rules: CALL_RULES,
    script: SCRIPT,
    objections: OBJECTIONS,
  };
}

export interface DeskMark {
  /** «p12» / «l345»; marks made before 20.11 carry only the id of a front-office company */
  key?: string;
  id: number;
  mark: string;
  note: string;
  at: string;
}

/** a caller's mark as a front-office status: «don't call» is a refusal that also says so in the note */
export function statusOfMark(mark: string): FoStatus | null {
  if (mark === '') return 'call';
  if (mark === 'dnc') return 'no';
  return (['callback', 'interested', 'demo', 'won', 'no'] as const).find((s) => s === mark) ?? null;
}

/** what the caller can say that needs the team the same hour: the company wants to hear more, wants the demo, or said yes */
export const HOT_STATUSES = ['interested', 'demo', 'won'] as const;

/** A mark is hot news when it moves a company into one of the HOT_STATUSES it was not in before (a repeated mark is not news). */
export function isHotChange(before: FoStatus | null, after: FoStatus): boolean {
  return (HOT_STATUSES as readonly FoStatus[]).includes(after) && before !== after;
}

export interface DeskSyncPort {
  prospects(): FoProspect[];
  has(id: number): boolean;
  setStatus(id: number, status: FoStatus, note: string, by: FoActor): void;
  /** the general US leads for the desk, and what the letters did with the front-office companies */
  leads?(): DeskLead[];
  mail?(leadIds: number[]): Record<number, MailInfo>;
  /** the caller's mark on a general lead */
  setLeadMark?(id: number, mark: LeadMark, note: string): void;
}

export interface DeskSyncResult {
  took: number;
  pushed: number | null;
}

/**
 * One round: take the caller's marks (and tell the desk which ones were taken), then push the list if it changed since
 * the last push or once an hour. `lastHash` is kept by the caller of this function between rounds.
 */
export async function syncDesk(port: DeskSyncPort, http: HttpFetch, secret: string, now: Date, last: { hash: string; at: number }): Promise<DeskSyncResult> {
  const auth = { authorization: `Bearer ${secret}`, 'content-type': 'application/json' };
  const res = await http(`${DESK_URL}/api/admin/marks`, { headers: auth });
  if (!res.ok) throw new Error(res.status === 401 ? 'кабинет не принял ключ: ключ в REVERSE и секрет DESK_SECRET на Cloudflare должны совпадать' : `кабинет ответил ${res.status}`);
  const { marks } = (await res.json()) as { marks: DeskMark[] };
  const done: { key: string; id: number; at: string }[] = [];
  for (const m of [...marks].sort((a, b) => a.at.localeCompare(b.at))) {
    const key = m.key ?? `p${m.id}`;
    if (key.startsWith('l')) {
      if (['', 'callback', 'interested', 'demo', 'won', 'no', 'dnc'].includes(m.mark)) port.setLeadMark?.(Number(key.slice(1)), m.mark as LeadMark, m.note);
      done.push({ key, id: m.id, at: m.at });
      continue;
    }
    const status = statusOfMark(m.mark);
    if (status && port.has(m.id)) {
      const note = m.mark === 'dnc' && !/don.?t call/i.test(m.note) ? `Don't call. ${m.note}`.trim() : m.note;
      port.setStatus(m.id, status, note, 'caller');
    }
    done.push({ key, id: m.id, at: m.at });
  }
  if (done.length) {
    const ack = await http(`${DESK_URL}/api/admin/marks`, { method: 'POST', headers: auth, body: JSON.stringify({ done }) });
    if (!ack.ok) throw new Error(`кабинет не принял подтверждение: ${ack.status}`);
  }
  // four pieces with a turn of the event loop between them: built at once they held REVERSE for ~0.5 s every 3 minutes (13.12)
  const turn = (): Promise<void> => new Promise((r) => setImmediate(r));
  const prospects = port.prospects();
  const linked = prospects.map((p) => p.leadId).filter((x): x is number => !!x);
  await turn();
  const leads = port.leads?.() ?? [];
  await turn();
  const payload = deskPayload(prospects, now, leads, port.mail?.(linked) ?? {});
  await turn();
  const hash = createHash('sha256').update(JSON.stringify({ ...payload, made: '' })).digest('hex');
  let pushed: number | null = null;
  if (hash !== last.hash || now.getTime() - last.at > 3_600_000) {
    const put = await http(`${DESK_URL}/api/admin/prospects`, { method: 'PUT', headers: auth, body: JSON.stringify(payload) });
    if (!put.ok) throw new Error(`кабинет не принял список: ${put.status}`);
    last.hash = hash;
    last.at = now.getTime();
    pushed = payload.rows.length;
  }
  return { took: done.length, pushed };
}

/** what the screen shows about the online desk */
export interface DeskState {
  configured: boolean;
  url: string;
  link: string;
  lastAt: string;
  lastError: string;
  took: number;
  pushed: number;
}
