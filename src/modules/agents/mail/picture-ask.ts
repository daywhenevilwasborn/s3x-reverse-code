import { z } from 'zod';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { type Claim, claimsOf, leadsService, type SitePhoto } from '@modules/leads/api';
import { LIKENESS_LIMIT, likeness, US_VOICE, withUsFooter } from './letter-style';
import { domainOf, namelike } from './letter-facts';

/**
 * The first letter offers the picture, not the repair (the mechanic «Письмо зовёт посмотреть снимок»). A letter that asks
 * a stranger to pay another stranger is easy to leave unanswered, and REVERSE keeps a screenshot of the fault beside most
 * letters without telling their readers. Here the letter says the fault, whom it stops, that there is a screenshot, and
 * asks one thing that costs nothing: shall I send it? The price comes in the answer.
 *
 * Only where a picture shows something: a dead page, a page that does not fit a phone, a missing image, template text.
 * A picture is taken again right before the letter is changed, so the promise is true. Every change is a system change
 * with its undo, and the letter is judged by the site once more at the send, as any other.
 */

/** the faults a picture shows by itself; «no booking» or a slow page look like an ordinary site */
export const SHOWN: readonly Claim[] = ['broken_links', 'no_mobile', 'broken_media', 'placeholder', 'raw_code'];

const TAKEN: Partial<Record<Claim, readonly string[]>> = {
  broken_links: ['I took a screenshot of the page that comes up.', 'I have a screenshot of what a visitor lands on.', 'I saved a screenshot of what opens after the click.'],
  no_mobile: ['I took a screenshot of it at phone size.', 'I have a screenshot of what a phone-sized screen shows.', 'I saved a screenshot of the phone view.'],
  broken_media: ['I took a screenshot with the spot marked.', 'I have a screenshot with the empty spot framed in red.'],
  placeholder: ['I took a screenshot with the line marked.', 'I have a screenshot with that text framed in red.'],
  raw_code: ['I took a screenshot with the line marked.', 'I have a screenshot with that line framed in red.'],
};
const ASK = ['Want me to send it?', 'Should I send it to you?', 'Want to see it? A one-word reply is enough.', 'Shall I send it over?', 'Want me to email it to you? Just reply "yes".'] as const;

/** A letter that offers the picture (the tally of outcomes and the answer's draft ask this). */
export const offersPicture = (body: string): boolean => /\bscreenshot\b/i.test(body);

/** `after` this many such letters with no answer at all the mechanic stops: at 4 answers in 100 that happens once in 26 times. */
export const STOP = { letters: 80, days: 7 } as const;

/** A subject cut in the middle of the address, or made of a button's words, from the time before letter-facts.ts knew better. */
function tidySubject(subject: string, domain: string): string {
  const m = /^(?:the )?(.+?) (?:page|link) on (\S+)$/i.exec(subject);
  if (!m || (m[2] === domain && namelike(m[1]!))) return subject;
  return `A link on ${domain}`;
}

/** A button's words cut in the middle by the site check: «Learn more about our used and». */
const CUT = /"[^"]*\b(?:and|or|the|of|to|a|an|for|with|our|your|about)"/i;
const ANY_LINK = /\bone of the links (?:on \S+ )?leads to an error page/i;

/** «the "LEARN MORE" and "LEARN MORE" links both lead …»: two buttons with the same words are one name. */
const oneName = (fact: string, domain: string): string =>
  CUT.test(fact) ? `One of the links on ${domain} leads to an error page.` : fact.replace(/"([^"]+)" and "\1" links( on \S+)? both (lead|open)\b/i, (_, name: string, on: string | undefined, verb: string) => `"${name}" link${on ?? ''} ${verb}s`);

export interface PictureLetter {
  subject: string;
  body: string;
  problem: Claim;
}

/**
 * The same letter with the picture instead of the offer: greeting, fact, moment, who writes, the question. Null when the
 * letter is about something no picture shows, or is not laid out as our letters are (then it stays as it is).
 * `recent` = the last letters: the least used words are taken, so that two letters of a day do not sound alike.
 */
export function withPicture(letter: { subject: string; body: string }, domain: string, leadId: number, recent: readonly string[] = []): PictureLetter | null {
  if (offersPicture(letter.body)) return null;
  const main = letter.body.split(/\n\s*\n(?=[ \t]*(?:\*\*)?Lulu,\s*madetobetouched)/)[0]!;
  const paras = main.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const [hello = '', fact = '', ...rest] = paras;
  if (!/^(?:hi|hello|hey)\b/i.test(hello) || hello.length > 60 || !fact || /\bLulu\b|\$\s?\d/.test(fact)) return null;
  const problem = claimsOf(fact).find((c) => SHOWN.includes(c));
  if (!problem) return null;
  const least = (options: readonly string[], salt: number): string => {
    const uses = options.map((o) => recent.filter((r) => r.includes(o)).length);
    const free = options.filter((_, i) => uses[i] === Math.min(...uses));
    return free[(leadId + salt) % free.length]!;
  };
  const moment = rest[0] && !/\bLulu\b|\$\s?\d|\?\s*$|\balso noticed\b/i.test(rest[0]) ? rest[0] : null;
  const who = US_VOICE.open.find((o) => main.includes(o)) ?? least(US_VOICE.open, 0);
  const made = [hello, oneName(fact, domain), ...(moment ? [moment] : []), who, `${least(TAKEN[problem]!, 1)} ${least(ASK, 2)}`].join('\n\n');
  return { subject: problem === 'broken_links' ? tidySubject(letter.subject, domain) : letter.subject, body: withUsFooter(made), problem };
}

/** How the letters with the picture did: those old enough to have been read, and the answers (a «no» is an answer too). */
export function pictureLetters(ctx: AppContext, now: Date): { sent: number; answered: number } {
  const before = new Date(now.getTime() - STOP.days * 86_400_000).toISOString();
  return ctx.db
    .prepare(
      `SELECT COUNT(*) AS sent, COALESCE(SUM(l.status IN ('replied', 'call', 'won') OR l.notes LIKE '%ответил «no»%'), 0) AS answered
       FROM agent_outbox o JOIN leads l ON l.id = o.lead_id WHERE o.status = 'sent' AND o.sent_at < ? AND o.body LIKE '%screenshot%'`,
    )
    .get(before) as { sent: number; answered: number };
}

type Row = { status: string; subject: string; body: string };

export function pictureAskActions(ctx: AppContext): ActionKind[] {
  return [
    defineAction({
      kind: 'mech.picask.apply',
      module: 'agents',
      outbound: false,
      assistant: false,
      schema: z.object({ id: z.number().int().positive(), subject: z.string().min(1).max(200), body: z.string().min(1).max(8000) }),
      describe: (p) => ({ title: `Письмо #${p.id} зовёт посмотреть снимок`, preview: p.subject }),
      execute: (p) => p.subject,
      autonomy: {
        level: 4,
        run: (p) => {
          const prev = ctx.db.prepare('SELECT status, subject, body FROM agent_outbox WHERE id = ?').get(p.id) as Row | undefined;
          if (prev?.status !== 'ready' && prev?.status !== 'held') throw new Error(`письмо #${p.id} уже не в очереди`);
          ctx.db.prepare('UPDATE agent_outbox SET subject = ?, body = ? WHERE id = ?').run(p.subject, p.body, p.id);
          return { message: `письмо #${p.id}: вместо цены предлагает прислать снимок`, undo: { id: p.id, subject: prev.subject, body: prev.body } };
        },
        undo: (data) => {
          const { id, subject, body } = data as { id: number; subject: string; body: string };
          ctx.db.prepare("UPDATE agent_outbox SET subject = ?, body = ? WHERE id = ? AND status IN ('ready', 'held')").run(subject, body, id);
          return `у письма #${id} снова прежний текст с ценой`;
        },
      },
    }),
  ];
}

const TRIED = 'mail.picask.tried';
const STOPPED = 'mail.picask.stopped';
const running = new WeakSet<AppContext>();

/** The mechanic is on and has not stopped itself: new drafts and waiting letters both ask this. */
export const picturesOffered = (ctx: AppContext): boolean => ctx.settings.get().reverse.mechanics.pictureAsk && !ctx.state.get(STOPPED);

/** What the site check wrote down about a problem («site-check видно broken_links: «Menu» → /menu»). */
const seenOf = (notes: string, problem: string): string => new RegExp(`^site-check видно ${problem}: (.*)$`, 'm').exec(notes)?.[1]?.trim() ?? '';

/**
 * The letters already waiting get the picture's question: each once, a few a pass (a picture is a page opened in the
 * hidden browser). The picture has to be taken now and to show the link the letter names; a letter without one keeps its
 * text. Returns how many were changed.
 */
export async function pictureAskPass(ctx: AppContext, now: Date, silent: boolean, limit = 12): Promise<number> {
  // switched off by the owner: a later switch-on starts the count of the stop rule from their decision, not from the old stop
  if (!ctx.settings.get().reverse.mechanics.pictureAsk && ctx.state.get(STOPPED)) ctx.state.set(STOPPED, '');
  if (silent || running.has(ctx) || !picturesOffered(ctx)) return 0;
  const { sent, answered } = pictureLetters(ctx, now);
  if (sent >= STOP.letters && answered === 0) {
    ctx.state.set(STOPPED, now.toISOString());
    ctx.notifier.show({ title: 'Письма со снимком: ответов нет', body: `Ушло ${sent}, не ответил никто, даже «нет». Дело не в вопросе письма: холодные письма как канал пора закрывать или менять адресатов.`, kind: 'signals', tone: 'info' });
    return 0;
  }
  running.add(ctx);
  try {
    const leads = leadsService(ctx);
    const tried = new Set((ctx.state.get(TRIED) ?? '').split(',').filter(Boolean));
    const rows = ctx.db.prepare("SELECT id, lead_id AS leadId, subject, body FROM agent_outbox WHERE status = 'ready' AND region = 'us' AND body NOT LIKE '%screenshot%' ORDER BY id").all() as { id: number; leadId: number; subject: string; body: string }[];
    const todo = rows.filter((r) => !tried.has(String(r.id))).slice(0, limit);
    let changed = 0;
    for (const r of todo) {
      tried.add(String(r.id));
      const lead = leads.find(r.leadId);
      const recent = (ctx.db.prepare("SELECT body FROM agent_outbox WHERE region = 'us' AND status IN ('sent', 'ready', 'held') AND body LIKE '%screenshot%' ORDER BY id DESC LIMIT 20").all() as { body: string }[]).map((x) => x.body);
      const made = lead ? withPicture(r, domainOf(lead.url), r.leadId, recent) : null;
      if (!lead || !made) continue;
      const shot = await leads.site.photos.take(lead.id, made.problem, seenOf(lead.notes, made.problem), lead.url).catch(() => false);
      if (!shot || !showsWhatItSays(leads.site.photos.of(lead.id), made)) continue;
      // two waiting letters that read the same would be grouped by a spam filter: the second keeps its old text
      if (recent.some((x) => likeness(made.body, x) >= LIKENESS_LIMIT)) continue;
      if (ctx.actions.systemChange('mech.picask.apply', { id: r.id, subject: made.subject, body: made.body }) !== null) changed += 1;
    }
    // only the letters still in the queue are remembered: the list does not grow
    const waiting = new Set(rows.map((r) => String(r.id)));
    if (todo.length) ctx.state.set(TRIED, [...tried].filter((id) => waiting.has(id)).join(','));
    if (changed) ctx.activity.add('agents', 'mail.picask', { changed });
    return changed;
  } finally {
    running.delete(ctx);
  }
}

/** The picture is of the letter's fault; a dead page is of ONE link, and the letter has to name that very link. */
export function showsWhatItSays(photo: Pick<SitePhoto, 'caption' | 'problem'> | null, { body, problem }: Pick<PictureLetter, 'body' | 'problem'>): boolean {
  if (photo?.problem !== problem) return false;
  const link = /^ссылка «(.+)» ведёт сюда/.exec(photo.caption)?.[1];
  if (!link || ANY_LINK.test(body)) return true;
  const named = [...body.matchAll(/"([^"\n]{2,90})"/g)].map((m) => m[1]!.toLowerCase());
  return named.includes(link.toLowerCase());
}
