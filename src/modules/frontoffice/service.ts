import { DeskError } from '@shared/ipc';
import type { AppContext } from '@main/core/context';
import { nowIso } from '@main/core/clock';
import type { Db } from '@main/db/connection';
import { resolveKey } from '@main/core/keypool';
import { readCappedText } from '@main/web/body';
import { openPublic } from '@main/web/open';
import { webSearch } from '@main/web/search';
import { FO_STATUSES, type FoActor, type FoAnswer, type FoBoard, type FoBriefState, type FoCoachTrust, type FoProspect, type FoRunResult, type FoStatus } from './contract';
import { searchText } from '@main/db/util';
import { deskLeads, setLeadMark, type DeskLead, type LeadMark } from './desk-leads';
import type { MailInfo } from './desk-sync';
import { brandPart, compactName, domainRoot, gapsOf, isDirectory, mentioned, namesIn, needScore, nicheOf, notLocalReason, offerOf, pitchOf, promptsFor, readHomepage, signalsSeen, type SiteSignals } from './logic';
import { TooLongToRead, withinTime } from '@main/web/within-time';

type Deps = Pick<AppContext, 'db' | 'clock' | 'http' | 'log' | 'secrets'> & Partial<Pick<AppContext, 'platform'>>;

const ENGINE = 'mistral-medium-latest';
/**
 * Groq's open model with a browser on Groq's side. The small one: the office writes with its big sister, and each model
 * has its own free limit. Gemini is no voice here: a free key has no Google search with any model it may use.
 */
const GROQ_MODEL = 'openai/gpt-oss-20b';
/** Only the shape of the answer, never whom to name: the small model likes tables, bold headings and «how to get started» lists. */
const LIST_PLEASE = 'When you recommend companies, write each one as its own list line: "- **Company name** - why". No tables, no headings, no steps, and no other bold text.';

/** An assistant that answers with a web search: Groq's model with its browser, or Mistral with its web search. */
interface Assistant {
  label: string;
  key: string;
  ask: (key: string, prompt: string) => Promise<{ answer: string; sources: { title: string; url: string }[] }>;
}

/** The assistant said «too many requests» even after the short retries: the free tier is spent for now. */
export class AssistantBusyError extends Error {
  /** what the service said about its limit («tokens per minute, limit 8000») */
  constructor(readonly detail = '') {
    super(`assistant is over its limit (429)${detail ? `: ${detail}` : ''}`);
  }
}

/** The limit a refusal names, short: «tokens per minute, limit 8000». Groq's own words also carry the account's id. */
export function quotaOf(body: string): string {
  let msg = '';
  try {
    msg = String((JSON.parse(body) as { error?: { message?: unknown } }).error?.message ?? '');
  } catch {
    msg = body;
  }
  const limit = /\bon ((?:tokens|requests) per \w+)[^:]*:\s*Limit (\d+)/i.exec(msg);
  if (limit) return `${limit[1]}, limit ${limit[2]}`;
  return msg.replace(/\borg_\w+/g, '…').replace(/\s+/g, ' ').trim().slice(0, 160);
}
/** what the background and the button say when the whole round hit the limit (main.ts reads it to wait longer) */
export const BUSY_TEXT = 'ассистент упёрся в лимит — подожду и спрошу позже';

/** after the n-th refusal in a row the next background try waits 15 min, 30, 1 h, 2 h, 4 h, then 6 h at most */
export function nextAskIn(fails: number): number {
  return Math.min(6 * 3_600_000, 15 * 60_000 * 2 ** Math.max(0, fails - 1));
}
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const MAX_HTML = 1_500_000;
const PARALLEL = 5;

interface ProspectRow {
  id: number;
  niche: string;
  city: string;
  name: string;
  website: string;
  phone: string;
  email: string;
  signals: string;
  ai_asked: number;
  ai_mentioned: number;
  competitors: string;
  need: number;
  pitch: string;
  gaps_ru: string;
  status: string;
  note: string;
  updated_at: string;
  brief: string;
  brief_state: string;
  brief_by: string;
  flag: string;
  lead_id: number | null;
  status_by: string;
}

/** How many of the coach's latest reviewed briefs decide its trust, and how many must pass. */
const TRUST_WINDOW = 10;

/**
 * A company with no lead found is looked for again only after a while (the speedometer): the flagged ones never
 * get a lead of their own, and each was looked for with two LIKE '%…%' scans of every lead on every round of the caller's
 * desk (every 3 minutes) and every open of the screen — ~0.4 s each time. Keyed by the database, the company and its
 * site and phone, so an edited company is looked for at once.
 */
const LOOKED: WeakMap<Db, Map<number, { key: string; at: number }>> = new WeakMap();
const LOOK_AGAIN_MS = 6 * 3_600_000;

type LeadBook = { id: number; url: string; contact: string; alt: string }[];
/** the parts stand in the text one after another, whatever is between them: (407) 555-0101 holds 407, 555, 0101 */
const inOrder = (text: string, parts: readonly string[]): boolean => {
  let from = 0;
  for (const p of parts) {
    const at = text.indexOf(p, from);
    if (at < 0) return false;
    from = at + p.length;
  }
  return true;
};

/** A front-office status in the general leads list (null: leave the lead as it is). */
const LEAD_STATUS: Partial<Record<FoStatus, 'won' | 'lost' | 'call'>> = { won: 'won', no: 'lost', interested: 'call', demo: 'call', callback: 'call' };

interface AnswerRow {
  prompt: string;
  engine: string;
  answer: string;
  names: string;
  sources: string;
  at: string;
}

const parse = <T>(s: string, fallback: T): T => {
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

export interface FrontOfficeOptions {
  /** DNS for the public-address check (tests answer with a fixed public address) */
  resolve?: (host: string) => Promise<string[]>;
  /** pause between calls to the assistant and to the search engine (0 in tests) */
  pauseMs?: number;
}

/**
 * The front-office round for US local services: ask an AI assistant with web search whom it recommends in a city,
 * find the local companies of that niche, read their homepages and mark who the assistant left out. The result is a
 * board for the caller with an opening line per company. Nothing is sent anywhere: the friend calls, the owner decides.
 */
export class FrontOfficeService {
  private readonly db: Db;
  private readonly pause: number;

  constructor(
    private readonly ctx: Deps,
    private readonly opts: FrontOfficeOptions = {},
  ) {
    this.db = ctx.db;
    this.pause = opts.pauseMs ?? 1200;
  }

  private now(): string {
    return nowIso(this.ctx.clock);
  }

  private wait(ms: number): Promise<void> {
    return ms > 0 ? this.ctx.clock.wait(ms) : Promise.resolve();
  }

  /** The first key of an office engine whose address matches (only engines that are switched on). */
  private keyFor(host: string): string | null {
    const rows = this.db.prepare('SELECT slot, base_url FROM agent_engines WHERE base_url LIKE ? AND enabled = 1 ORDER BY slot').all(`%${host}%`) as { slot: number; base_url: string }[];
    const all = this.db.prepare('SELECT slot, base_url FROM agent_engines').all() as { slot: number; base_url: string }[];
    for (const r of rows) {
      const raw = resolveKey(r.slot, all, (s) => this.ctx.secrets.get(`agents.key.${s}` as never));
      const key = raw?.split(/[,;]/)[0]?.trim();
      if (key) return key;
    }
    return null;
  }

  /**
   * The assistants with a web search that have a key, in order. Mistral took the API off its free plan (HTTP 402
   * «you need a subscription»), so Groq's model asks first; Mistral stays as a second voice if paid.
   */
  private assistants(): Assistant[] {
    const out: Assistant[] = [];
    const g = this.keyFor('api.groq.com');
    if (g) out.push({ label: `groq-browser/${GROQ_MODEL}`, key: g, ask: (k, p) => this.askGroq(k, p) });
    const m = this.keyFor('api.mistral.ai');
    if (m) out.push({ label: `mistral-web/${ENGINE}`, key: m, ask: (k, p) => this.askOnce(k, p) });
    return out;
  }

  hasEngine(): boolean {
    try {
      return this.assistants().length > 0;
    } catch {
      return false;
    }
  }

  /** One question to Groq's model with its browser: its words and the pages it opened. */
  private async askGroq(key: string, prompt: string): Promise<{ answer: string; sources: { title: string; url: string }[] }> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = await this.ctx.http('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        // «low»: the model reads a page or two instead of a long walk that spends the minute's tokens
        body: JSON.stringify({ model: GROQ_MODEL, messages: [{ role: 'system', content: LIST_PLEASE }, { role: 'user', content: prompt }], tools: [{ type: 'browser_search' }], tool_choice: 'required', reasoning_effort: 'low', max_completion_tokens: 2048 }),
        signal: AbortSignal.timeout(90_000),
      });
      if (res.status === 429) {
        const detail = quotaOf(await res.text().catch(() => ''));
        // the minute's limit: Groq says in how many seconds it is free again; a longer wait is the day's limit
        const seconds = Number(res.headers.get('retry-after')) || 60;
        if (attempt === 2 || seconds > 90) throw new AssistantBusyError(detail);
        await this.wait(this.pause ? (seconds + 1) * 1000 : 0);
        continue;
      }
      if (!res.ok) throw new Error(`assistant HTTP ${res.status}: ${quotaOf(await res.text().catch(() => ''))}`);
      const j = (await res.json()) as { choices?: { message?: { content?: string | null; executed_tools?: { name?: string; output?: string | null }[] } }[] };
      const message = j.choices?.[0]?.message;
      const sources: { title: string; url: string }[] = [];
      for (const tool of message?.executed_tools ?? []) {
        // a page the model opened starts with its address («L1: URL: https://…», on the next line when it is long)
        const url = tool.name === 'browser.open' ? /URL:\s*(?:L\d+:\s*)?(https?:\/\/\S+)/.exec(tool.output ?? '')?.[1] : undefined;
        if (url && !sources.some((s) => s.url === url)) sources.push({ title: new URL(url).hostname.replace(/^www\./, ''), url });
      }
      // «【2†L6-L10】» are the browser's page marks; its hyphens and spaces that do not break would hide a name from the comparison
      const answer = (message?.content ?? '').replace(/【[^】]*】/g, '').replace(/[\u2010\u2011]/g, '-').replace(/[\u00a0\u202f]/g, ' ');
      return { answer, sources };
    }
    throw new AssistantBusyError();
  }

  /** One question to the assistant with web search: its words and the pages it cited. */
  private async askOnce(key: string, prompt: string): Promise<{ answer: string; sources: { title: string; url: string }[] }> {
    // the key is shared with the office agents: on «too many requests» wait longer each time (≈ 5, 12, 25 s)
    const backoff = [4, 10, 21].map((k) => (this.pause ? k * this.pause : 0));
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const res = await this.ctx.http('https://api.mistral.ai/v1/conversations', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ model: ENGINE, inputs: prompt, tools: [{ type: 'web_search' }], store: false }),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status === 429 && attempt < 3) {
        await this.wait(backoff[attempt]!);
        continue;
      }
      if (!res.ok) throw res.status === 429 ? new AssistantBusyError() : new Error(`assistant HTTP ${res.status}`);
      const j = (await res.json()) as { outputs?: { type?: string; content?: unknown }[] };
      let answer = '';
      const sources: { title: string; url: string }[] = [];
      for (const o of j.outputs ?? []) {
        if (o.type !== 'message.output') continue;
        if (typeof o.content === 'string') answer += o.content;
        else if (Array.isArray(o.content))
          for (const p of o.content as { type?: string; text?: string; title?: string; url?: string }[]) {
            if (typeof p.text === 'string') answer += p.text;
            else if (p.type === 'tool_reference' && p.url && !sources.some((s) => s.url === p.url)) sources.push({ title: String(p.title ?? '').slice(0, 160), url: p.url });
          }
      }
      return { answer, sources };
    }
    throw new AssistantBusyError();
  }

  /** The first assistant that answers; a refused key (402, 403) passes the question on, «too many requests» from all of them is busy. */
  private async askAny(list: Assistant[], prompt: string): Promise<{ answer: string; sources: { title: string; url: string }[]; label: string }> {
    let busy: AssistantBusyError | null = null;
    let last: unknown = null;
    for (const a of list) {
      try {
        return { ...(await a.ask(a.key, prompt)), label: a.label };
      } catch (e) {
        if (e instanceof AssistantBusyError) busy = new AssistantBusyError(e.detail ? `${a.label}: ${e.detail}` : '');
        else last = e;
      }
    }
    throw busy && !last ? busy : (last ?? new AssistantBusyError());
  }

  /** Ask the assistant the market's questions; the answers are kept and every known company of the market is compared again. */
  async ask(nicheId: string, city: string): Promise<{ asked: number; recommended: string[] }> {
    const niche = nicheOf(nicheId);
    if (!niche) throw new DeskError('VALIDATION', `unknown niche ${nicheId}`);
    const list = this.assistants();
    if (!list.length) throw new DeskError('UNAVAILABLE', 'нет ключа Groq или Mistral в движках офиса (Агенты → Движки)');
    const at = this.now();
    const put = this.db.prepare('INSERT INTO fo_answers (niche, city, prompt, engine, answer, names, sources, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    let asked = 0;
    let busy: AssistantBusyError | null = null;
    const all: string[] = [];
    for (const prompt of promptsFor(niche, city)) {
      if (asked) await this.wait(this.pause * 2);
      try {
        const { answer, sources, label } = await this.askAny(list, prompt);
        const names = namesIn(answer);
        put.run(nicheId, city, prompt, label, answer.slice(0, 8000), JSON.stringify(names), JSON.stringify(sources.slice(0, 20)), at);
        asked += 1;
        for (const n of names) if (!all.includes(n)) all.push(n);
      } catch (e) {
        // over the limit: the other questions of the round would only be refused too (and the key is the office's),
        // so the round stops here. Once the rest kept going: 958 refusals in a day for the same three questions
        if (e instanceof AssistantBusyError) {
          busy = e;
          this.ctx.log.warn(`frontoffice: the assistant is over its limit, the round for ${nicheId} / ${city} stops (${asked} answered)`);
          break;
        }
        this.ctx.log.warn(`frontoffice: the assistant did not answer «${prompt.slice(0, 60)}»`, e);
      }
    }
    // the quota the service named is told («упёрся в лимит» three rounds running said nothing about which one)
    if (!asked) throw new DeskError('UNAVAILABLE', busy ? `${BUSY_TEXT}${busy.detail ? ` (${busy.detail})` : ''}` : 'ассистент не ответил ни на один вопрос (сеть или сбой ассистента) — попробуй через минуту');
    this.reaudit(nicheId, city);
    return { asked, recommended: all };
  }

  /** The latest round of answers for a market. */
  latest(niche: string, city: string): (FoAnswer & { answer: string })[] {
    const last = this.db.prepare('SELECT MAX(at) AS at FROM fo_answers WHERE niche = ? AND city = ?').get(niche, city) as { at: string | null };
    if (!last.at) return [];
    return (this.db.prepare('SELECT prompt, engine, answer, names, sources, at FROM fo_answers WHERE niche = ? AND city = ? AND at = ? ORDER BY id').all(niche, city, last.at) as AnswerRow[]).map((r) => ({
      prompt: r.prompt,
      engine: r.engine,
      answer: r.answer,
      names: parse<string[]>(r.names, []),
      sources: parse<{ title: string; url: string }[]>(r.sources, []),
      at: r.at,
    }));
  }

  /** Compare one company with the market's latest answers: how often it came up and who came up instead. */
  private auditOf(p: { name: string; website: string; city: string; niche: string }, signals: SiteSignals) {
    const answers = this.latest(p.niche, p.city);
    let hits = 0;
    const tally = new Map<string, number>();
    for (const a of answers) {
      const urls = a.sources.map((s) => s.url);
      if (mentioned({ name: p.name, website: p.website }, a.names, a.answer, urls, p.city)) hits += 1;
      for (const n of a.names) if (!mentioned({ name: p.name, website: p.website }, [n], '', [], p.city)) tally.set(n, (tally.get(n) ?? 0) + 1);
    }
    const competitors = [...tally.entries()].sort((x, y) => y[1] - x[1]).map(([n]) => n).slice(0, 6);
    const gaps = gapsOf(signals);
    const offer = offerOf(answers.length, hits, signals);
    return {
      asked: answers.length,
      hits,
      competitors,
      need: needScore(answers.length, hits, signals),
      pitch: pitchOf(p.name, p.city, nicheOf(p.niche)?.search ?? p.niche, competitors, hits, answers.length, offer),
      gapsRu: gaps.ru.join('; '),
    };
  }

  private reaudit(niche: string, city: string): void {
    const rows = this.db.prepare('SELECT * FROM fo_prospects WHERE niche = ? AND city = ?').all(niche, city) as ProspectRow[];
    const upd = this.db.prepare('UPDATE fo_prospects SET ai_asked = ?, ai_mentioned = ?, competitors = ?, need = ?, pitch = ?, gaps_ru = ?, updated_at = ? WHERE id = ?');
    for (const r of rows) {
      const a = this.auditOf(r, parse<SiteSignals>(r.signals, { h24: false, booking: false, chat: false, answering: false, schema: false, faq: false }));
      upd.run(a.asked, a.hits, JSON.stringify(a.competitors), a.need, a.pitch, a.gapsRu, this.now(), r.id);
    }
  }

  /** A homepage's HTML and how long it took. */
  private async homepage(raw: string): Promise<{ url: string; html: string; ms: number }> {
    const t0 = Date.now();
    const { res, url } = await openPublic(this.ctx.http, raw, { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' }, this.opts.resolve);
    return { url, ms: Date.now() - t0, html: await readCappedText(res, MAX_HTML) };
  }

  /** The whole round for one niche in one city: ask the assistant, search for the companies, read their sites, compare. */
  async run(nicheId: string, city: string, limit = 15): Promise<FoRunResult> {
    const niche = nicheOf(nicheId);
    if (!niche) throw new DeskError('VALIDATION', `unknown niche ${nicheId}`);
    const errors: string[] = [];
    let asked = 0;
    let recommended: string[] = [];
    try {
      const r = await this.ask(nicheId, city);
      asked = r.asked;
      recommended = r.recommended;
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }

    // the companies: the search engine's local results for the niche, directories and chains left out, one per site
    const origins: string[] = [];
    const seenHost = new Set<string>();
    const queries = [`${niche.search} ${city} FL`, `best ${niche.search} in ${city} Florida`, `emergency ${niche.search} ${city} FL`];
    for (const [i, q] of queries.entries()) {
      if (i) await this.wait(this.pause);
      try {
        for (const h of await webSearch(this.ctx.http, this.ctx.clock, q, 'en', 10)) {
          if (isDirectory(h.url)) continue;
          const u = new URL(h.url);
          const host = u.hostname.replace(/^www\./, '');
          if (seenHost.has(host)) continue;
          seenHost.add(host);
          origins.push(`${u.protocol}//${u.hostname}/`);
        }
      } catch (e) {
        errors.push(`поиск «${q}»: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    const known = new Set((this.db.prepare('SELECT website FROM fo_prospects').all() as { website: string }[]).map((r) => r.website));
    const fresh = origins.filter((o) => !known.has(o)).slice(0, limit);
    const skipped = origins.length - fresh.length;
    let added = 0;
    const put = this.db.prepare(
      'INSERT OR IGNORE INTO fo_prospects (niche, city, name, website, phone, email, signals, ai_asked, ai_mentioned, competitors, need, pitch, gaps_ru, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (let i = 0; i < fresh.length; i += PARALLEL) {
      const batch = fresh.slice(i, i + PARALLEL);
      const pages = await Promise.allSettled(batch.map((o) => this.homepage(o)));
      pages.forEach((p, k) => {
        const origin = batch[k]!;
        if (p.status === 'rejected') return;
        const h = this.readPage(p.value, origin);
        if (!h) return;
        // the friend calls: a company without a phone on its site is no use to him
        if (!h.phone) return;
        // the search engine sometimes answers with anything (a drug maker, a ticket shop, a New York locksmith): the firm's own page names its city
        if (!new RegExp(`\\b${city.replace(/\./g, '\\.?')}\\b`, 'i').test(p.value.html)) return;
        // no usable title: the name the assistant used for this domain, if it named it
        if (!h.nameSure) {
          const root = domainRoot(origin);
          const named = this.latest(nicheId, city)
            .flatMap((x) => x.names)
            .find((n) => compactName(n, city).length >= 6 && root.includes(compactName(n, city)));
          if (named) h.name = named;
        }
        const a = this.auditOf({ name: h.name, website: origin, city, niche: nicheId }, h.signals);
        const now = this.now();
        added += put.run(nicheId, city, h.name, origin, h.phone, h.email, JSON.stringify(h.signals), a.asked, a.hits, JSON.stringify(a.competitors), a.need, a.pitch, a.gapsRu, 'new', '', now, now).changes;
      });
    }
    this.flagNotLocal();
    return { asked, recommended, found: origins.length, added, skipped, errors };
  }

  /** Hides from the caller what is probably a directory or a lead-selling site (a number from elsewhere); the owner can bring one back with «вернуть». */
  flagNotLocal(): number {
    const rows = this.db.prepare("SELECT id, name, phone, city, website FROM fo_prospects WHERE flag IS NULL OR flag = ''").all() as { id: number; name: string; phone: string; city: string; website: string }[];
    const set = this.db.prepare('UPDATE fo_prospects SET flag = ?, updated_at = ? WHERE id = ?');
    let n = 0;
    for (const r of rows) {
      const why = isDirectory(r.website) ? 'сайт-каталог или биржа заявок, не сама фирма' : r.name.trim().endsWith('?') ? 'название не прочиталось (на его месте вопрос с сайта): проверь вручную' : notLocalReason(r.name, r.phone, r.city);
      if (why) n += set.run(why, this.now(), r.id).changes;
    }
    return n;
  }

  /** Compare every company again with the answers already kept (no new questions): after a change in the rules or the wording. */
  refresh(): { markets: number } {
    this.db.prepare("UPDATE fo_prospects SET name = trim(substr(name, 8)) WHERE name LIKE 'Home - %'").run();
    // names kept as a whole page title («AC Repair Miami | … – AC Cousins»): only the firm's own name stays
    const titled = this.db.prepare("SELECT id, name FROM fo_prospects WHERE name LIKE '%|%' OR name LIKE '% – %' OR name LIKE '% — %' OR name LIKE '% - %' OR name LIKE '%: %'").all() as { id: number; name: string }[];
    const rename = this.db.prepare('UPDATE OR IGNORE fo_prospects SET name = ? WHERE id = ?');
    for (const r of titled) {
      const brand = brandPart(r.name);
      if (brand && brand !== r.name) rename.run(brand.slice(0, 80), r.id);
    }
    const markets = this.db.prepare('SELECT DISTINCT niche, city FROM fo_prospects').all() as { niche: string; city: string }[];
    for (const m of markets) this.reaudit(m.niche, m.city);
    this.flagNotLocal();
    return { markets: markets.length };
  }

  /** What a homepage tells, or null when it is built so that it cannot be read: the next company of the batch goes on. */
  private readPage(page: { html: string; url: string; ms: number }, origin: string): ReturnType<typeof readHomepage> | null {
    try {
      return withinTime(() => readHomepage(page.html, origin, page.url, page.ms));
    } catch (error) {
      if (error instanceof TooLongToRead) return null;
      throw error;
    }
  }

  /** Companies whose site nobody has seen yet: their homepage is read again and looked at in a real browser (the phone
   *  layout, the © year, booking drawn by a script), then they are compared again. Until 16.12 the caller was told
   *  what the page's code alone said. A few per call, in the background tick; returns how many were updated. */
  async recheckSites(limit = 4): Promise<number> {
    const look = this.ctx.platform?.lookAtSite?.bind(this.ctx.platform);
    const unseen = look ? '"seen"' : '"mobile"';
    const rows = this.db.prepare("SELECT * FROM fo_prospects WHERE signals NOT LIKE '%' || ? || '%' ORDER BY (status = 'new') DESC, id LIMIT ?").all(unseen, limit) as ProspectRow[];
    if (!rows.length) return 0;
    const upd = this.db.prepare('UPDATE fo_prospects SET signals = ?, updated_at = ? WHERE id = ?');
    const markets = new Set<string>();
    for (const r of rows) {
      const old = parse<SiteSignals>(r.signals, { h24: false, booking: false, chat: false, answering: false, schema: false, faq: false });
      let next: SiteSignals;
      try {
        const page = await this.homepage(r.website);
        next = { ...withinTime(() => readHomepage(page.html, r.website, page.url, page.ms)).signals };
        if (look) {
          const { computer, phone } = await look(page.url);
          if (computer.error || phone.error || computer.status >= 400) throw new Error(computer.error ?? phone.error ?? `HTTP ${computer.status}`);
          const drawn = next;
          next = withinTime(() => signalsSeen(drawn, { url: computer.url, html: computer.html, text: computer.text, phoneWidth: phone.width }));
        }
      } catch {
        // unreachable now: nothing about the site's own health is said, and it is not asked again forever
        next = { ...old, mobile: true, https: true, year: 0, thin: false, ...(look ? { seen: true } : {}) };
      }
      upd.run(JSON.stringify(next), this.now(), r.id);
      markets.add(`${r.niche}\u0000${r.city}`);
    }
    for (const m of markets) {
      const [niche, city] = m.split('\u0000') as [string, string];
      this.reaudit(niche, city);
    }
    return rows.length;
  }

  /** A market whose companies were found while the assistant was busy: asked again in the background, one at a time. */
  pendingMarket(): { niche: string; city: string } | null {
    return (this.db.prepare('SELECT niche, city FROM fo_prospects WHERE ai_asked = 0 GROUP BY niche, city ORDER BY MIN(id) LIMIT 1').get() as { niche: string; city: string } | undefined) ?? null;
  }

  private toProspect(r: ProspectRow): FoProspect {
    const signals = parse<SiteSignals>(r.signals, { h24: false, booking: false, chat: false, answering: false, schema: false, faq: false });
    const offer = offerOf(r.ai_asked, r.ai_mentioned, signals);
    const competitors = parse<string[]>(r.competitors, []);
    return {
      id: r.id,
      niche: r.niche,
      city: r.city,
      name: r.name,
      website: r.website,
      phone: r.phone,
      email: r.email,
      signals,
      offer,
      aiAsked: r.ai_asked,
      aiMentioned: r.ai_mentioned,
      competitors,
      need: r.need,
      // written from the offer of today, so a change of what we sell first reaches every card at once
      pitch: pitchOf(r.name, r.city, nicheOf(r.niche)?.search ?? r.niche, competitors, r.ai_mentioned, r.ai_asked, offer),
      gapsRu: r.gaps_ru,
      status: (FO_STATUSES as readonly string[]).includes(r.status) ? (r.status as FoStatus) : 'new',
      statusBy: r.status_by ?? '',
      note: r.note,
      brief: r.brief ?? '',
      briefState: (['', 'draft', 'ok', 'bad'].includes(r.brief_state) ? r.brief_state : '') as FoBriefState,
      briefBy: r.brief_by ?? '',
      flag: r.flag ?? '',
      leadId: r.lead_id ?? null,
      updatedAt: r.updated_at,
    };
  }

  /** the companies alone, for the caller's desk (the board's markets and coach are the screen's, not his) */
  prospects(): FoProspect[] {
    this.mirrorLeads();
    return (this.db.prepare('SELECT * FROM fo_prospects ORDER BY need DESC, id DESC').all() as ProspectRow[]).map((r) => this.toProspect(r));
  }

  board(): FoBoard {
    const prospects = this.prospects();
    const counts = Object.fromEntries(FO_STATUSES.map((s) => [s, 0])) as Record<FoStatus, number>;
    for (const p of prospects) counts[p.status] += 1;
    const pairs = this.db.prepare('SELECT niche, city, MAX(at) AS at FROM fo_answers GROUP BY niche, city ORDER BY at DESC LIMIT 30').all() as { niche: string; city: string; at: string }[];
    const markets = pairs.map((m) => ({ ...m, answers: this.latest(m.niche, m.city).map(({ answer: _answer, ...a }) => a) }));
    return { prospects, markets, hasEngine: this.hasEngine(), counts, coach: this.coachTrust() };
  }

  // ---------------------------------------------------------------- the general leads list

  /** The addresses of every general lead, lower case, oldest first: read once for a round of findLead. */
  private leadBook(): LeadBook {
    return this.db.prepare("SELECT id, lower(COALESCE(url, '')) AS url, lower(COALESCE(contact, '')) AS contact, lower(COALESCE(alt_contact, '')) AS alt FROM leads ORDER BY id").all() as LeadBook;
  }

  /** The same company in the general leads list: by its site's domain, else by the phone's digits. */
  private findLead(website: string, phone: string, leads: LeadBook): number | null {
    let host = '';
    try {
      host = new URL(website).hostname.replace(/^www\./, '');
    } catch {
      host = '';
    }
    if (host.length >= 5) {
      const r = leads.find((l) => l.url.includes(host) || l.contact.includes(`@${host}`));
      if (r) return r.id;
    }
    const d = phone.replace(/\D/g, '').slice(-10);
    if (d.length === 10) {
      const parts = [d.slice(0, 3), d.slice(3, 6), d.slice(6)];
      const r = leads.find((l) => inOrder(l.contact, parts) || inOrder(l.alt, parts));
      if (r) return r.id;
    }
    return null;
  }

  private hasLeads(): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'leads'").get();
  }

  /**
   * A company closed in the general leads list (won, lost, do-not-contact) is closed here too, unless the caller is
   * already in a conversation with it; links are made for companies found before the lead existed.
   */
  private mirrorLeads(): void {
    if (!this.hasLeads()) return;
    const unlinked = this.db.prepare('SELECT * FROM fo_prospects WHERE lead_id IS NULL').all() as ProspectRow[];
    const link = this.db.prepare('UPDATE fo_prospects SET lead_id = ? WHERE id = ?');
    const looked = LOOKED.get(this.db) ?? new Map<number, { key: string; at: number }>();
    LOOKED.set(this.db, looked);
    const now = Date.now();
    let leads: LeadBook | null = null;
    for (const p of unlinked) {
      const key = `${p.website}|${p.phone}|${p.flag ?? ''}`;
      const was = looked.get(p.id);
      if (was && was.key === key && now - was.at < LOOK_AGAIN_MS) continue;
      leads ??= this.leadBook();
      const found = this.findLead(p.website, p.phone, leads);
      const lead = found ?? (p.flag ? null : this.addLead(p));
      // the next company may be the one just added
      if (lead && !found) leads.push({ id: lead, url: p.website.toLowerCase(), contact: `${p.phone}  ${p.email}`.toLowerCase(), alt: '' });
      if (lead) {
        link.run(lead, p.id);
        looked.delete(p.id);
      } else looked.set(p.id, { key, at: now });
    }
    const rows = this.db
      .prepare(
        `SELECT p.id, p.status, l.status AS lead_status, l.do_not_contact AS dnc FROM fo_prospects p JOIN leads l ON l.id = p.lead_id
         WHERE p.status IN ('new', 'call', 'callback')`,
      )
      .all() as { id: number; status: string; lead_status: string; dnc: number }[];
    const set = this.db.prepare("UPDATE fo_prospects SET status = ?, status_by = 'leads', note = CASE WHEN note = '' THEN ? ELSE note END, updated_at = ? WHERE id = ?");
    for (const r of rows) {
      if (r.lead_status === 'won') set.run('won', 'клиент в общих лидах', this.now(), r.id);
      else if (r.lead_status === 'lost' || r.dnc) set.run('no', r.dnc ? 'в общих лидах: не писать / не звонить' : 'в общих лидах: отказ', this.now(), r.id);
    }
  }

  /**
   * One base: a front-office company that is not a general lead yet becomes one, so the leads list holds
   * every US company we work with. Channel «other» (a phone, not a mailbox): the letter writers take only e-mail leads, so
   * nothing is written to it by itself; its status follows the caller's marks both ways. Flagged ones (franchises, lead
   * sellers) are not companies to keep.
   */
  private addLead(p: ProspectRow): number | null {
    const contact = [p.phone, p.email].filter(Boolean).join('  ');
    if (!contact) return null;
    const niche = nicheOf(p.niche)?.search ?? p.niche;
    const city = `${p.city}, FL`;
    const notes = `[фронт-офис ${this.now().slice(0, 10)}] компания из «Фронт-офис США» (${nicheOf(p.niche)?.ru ?? p.niche}); звонит друг`;
    const now = this.now();
    const r = this.db
      .prepare(
        `INSERT INTO leads (name, channel, url, contact, niche, city, language, status, notes, search_text, created_at, updated_at)
         VALUES (?, 'other', ?, ?, ?, ?, 'en', 'new', ?, ?, ?, ?)`,
      )
      .run(p.name, p.website, contact, niche, city, notes, searchText(p.name, p.website, contact, niche, city, notes), now, now);
    return Number(r.lastInsertRowid);
  }

  /** every US lead with a phone, for the caller's desk */
  deskLeads(): DeskLead[] {
    if (!this.hasLeads()) return [];
    return deskLeads(this.db, new Date(this.now()));
  }

  /** what the letters did with these leads (the front-office companies that are leads too) */
  mailOf(leadIds: number[]): Record<number, MailInfo> {
    const out: Record<number, MailInfo> = {};
    if (!this.hasLeads() || !leadIds.length) return out;
    const one = this.db.prepare(
      `SELECT l.status, (SELECT MIN(o.sent_at) FROM outreach_log o WHERE o.lead_id = l.id) AS first_sent,
              (SELECT o.channel FROM outreach_log o WHERE o.lead_id = l.id ORDER BY o.sent_at LIMIT 1) AS sent_by FROM leads l WHERE l.id = ?`,
    );
    for (const id of leadIds) {
      const r = one.get(id) as { status: string; first_sent: string | null; sent_by: string | null } | undefined;
      if (r?.first_sent) out[id] = { emailed: r.first_sent.slice(0, 10), emailedBy: r.sent_by ?? 'other', emailSubject: '', replied: r.status === 'replied' };
    }
    return out;
  }

  /** the caller's mark on a general lead (from the desk) */
  setLeadMark(leadId: number, mark: LeadMark, note: string): { name: string; before: LeadMark } | null {
    if (!this.hasLeads()) return null;
    return setLeadMark(this.db, leadId, mark, note, this.now());
  }

  /** The caller's or the owner's mark reaches the general leads list: a refusal closes the lead and stops the letters. */
  private pushToLead(p: ProspectRow, status: FoStatus, by: FoActor): void {
    if (!this.hasLeads()) return;
    const leadId = p.lead_id ?? (this.hasLeads() ? this.findLead(p.website, p.phone, this.leadBook()) : null);
    if (!leadId) return;
    if (!p.lead_id) this.db.prepare('UPDATE fo_prospects SET lead_id = ? WHERE id = ?').run(leadId, p.id);
    const to = LEAD_STATUS[status];
    if (!to) return;
    const lead = this.db.prepare('SELECT status FROM leads WHERE id = ?').get(leadId) as { status: string } | undefined;
    if (!lead || lead.status === to || lead.status === 'won') return;
    const who = by === 'caller' ? 'звонящий' : 'Lelouch';
    const line = `[фронт-офис ${this.now().slice(0, 10)}] ${who}: ${status === 'no' ? 'отказ' : status === 'won' ? 'клиент' : 'в разговоре'}`;
    this.db.prepare('UPDATE leads SET status = ?, notes = trim(notes || char(10) || ?), updated_at = ? WHERE id = ?').run(to, line, this.now(), leadId);
    if (status === 'no') this.db.prepare('UPDATE leads SET do_not_contact = 1 WHERE id = ?').run(leadId);
  }

  // ---------------------------------------------------------------- the coach and its trust

  /** The coach is trusted after its last TRUST_WINDOW reviewed briefs all passed; one rejection resets the count. */
  coachTrust(): FoCoachTrust {
    const rows = this.db.prepare("SELECT brief_state FROM fo_prospects WHERE brief_state IN ('ok', 'bad') AND brief_by != 'owner' ORDER BY updated_at DESC LIMIT ?").all(TRUST_WINDOW) as { brief_state: string }[];
    const bad = rows.filter((r) => r.brief_state === 'bad').length;
    const ok = rows.length - bad;
    const waiting = (this.db.prepare("SELECT COUNT(*) AS n FROM fo_prospects WHERE brief_state = 'draft'").get() as { n: number }).n;
    return { ok, bad, trusted: rows.length >= TRUST_WINDOW && bad === 0, waiting };
  }

  /** A brief from the coach: waits for a look until the coach has earned trust. */
  setBrief(id: number, brief: string, by: string, review = false): FoProspect {
    const text = brief.trim().slice(0, 600);
    if (text.length < 20) throw new DeskError('VALIDATION', 'шпаргалка слишком короткая');
    if (/[А-Яа-яЁё]/.test(text)) throw new DeskError('VALIDATION', 'шпаргалка для звонка пишется по-английски');
    // a brief written after reading text nobody vouched for (a page, a letter) waits for the owner, even from a trusted coach
    const state: FoBriefState = !review && this.coachTrust().trusted ? 'ok' : 'draft';
    const r = this.db.prepare('UPDATE fo_prospects SET brief = ?, brief_state = ?, brief_by = ?, updated_at = ? WHERE id = ?').run(text, state, by, this.now(), id);
    if (!r.changes) throw new DeskError('NOT_FOUND', `prospect ${id}`);
    return this.get(id);
  }

  judgeBrief(id: number, ok: boolean, why = ''): FoProspect {
    const p = this.row(id);
    if (!p.brief) throw new DeskError('VALIDATION', 'у компании нет шпаргалки');
    const note = !ok && why ? `${p.note ? `${p.note}\n` : ''}шпаргалка отклонена: ${why}` : p.note;
    this.db.prepare('UPDATE fo_prospects SET brief_state = ?, note = ?, updated_at = ? WHERE id = ?').run(ok ? 'ok' : 'bad', note, this.now(), id);
    return this.get(id);
  }

  /** An agent's «not a company to call» (a chain, a directory, no phone, a junk name): out of the caller's list. */
  flag(id: number, reason: string): FoProspect {
    const r = this.db.prepare('UPDATE fo_prospects SET flag = ?, updated_at = ? WHERE id = ?').run(reason.trim().slice(0, 200) || 'не подходит', this.now(), id);
    if (!r.changes) throw new DeskError('NOT_FOUND', `prospect ${id}`);
    return this.get(id);
  }

  unflag(id: number): FoProspect {
    this.db.prepare("UPDATE fo_prospects SET flag = '', updated_at = ? WHERE id = ?").run(this.now(), id);
    return this.get(id);
  }

  private row(id: number): ProspectRow {
    const r = this.db.prepare('SELECT * FROM fo_prospects WHERE id = ?').get(id) as ProspectRow | undefined;
    if (!r) throw new DeskError('NOT_FOUND', `prospect ${id}`);
    return r;
  }

  has(id: number): boolean {
    return !!this.db.prepare('SELECT 1 FROM fo_prospects WHERE id = ?').get(id);
  }

  get(id: number): FoProspect {
    return this.toProspect(this.row(id));
  }

  setStatus(id: number, status: FoStatus, note?: string, by: FoActor = 'owner'): FoProspect {
    const p = this.row(id);
    this.db.prepare('UPDATE fo_prospects SET status = ?, status_by = ?, note = COALESCE(?, note), updated_at = ? WHERE id = ?').run(status, by, note ?? null, this.now(), id);
    this.pushToLead(p, status, by);
    return this.get(id);
  }

  remove(id: number): void {
    this.db.prepare('DELETE FROM fo_prospects WHERE id = ?').run(id);
  }
}
