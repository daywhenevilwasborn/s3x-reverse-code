/**
 * Outgoing letters. Up to four mailboxes per region (us, pl) with the letters spread over them, a queue of finished drafts and an autosender that obeys
 * the same limits as a human would: the daily limits of the leads module, a warm-up ramp, working hours, a pause between
 * letters, one letter per lead and a circuit breaker that switches the autosender off after repeated failures.
 * The password of a mailbox is typed by the owner into the encrypted secret store; it never passes through here as text
 * the renderer can read back.
 */
import nodemailer from 'nodemailer';
import { DeskError } from '@shared/ipc';
import { canWriteFirst } from '@shared/domain';
import { truncate } from '@shared/text';
import { extractEmail, isAcceptAll } from '@shared/email';
import type { AppContext } from '@main/core/context';
import { leadsService } from '../leads/main';
import { CLAIM_SAY, claimEvidence, quoteOf, supports } from '../leads/presend';
import type { SiteProblem } from '../leads/site-check';
import type { AgentsService } from './service';
import { imapOf } from './inbox';
import { countryOfCity } from '../finder/catalog';
import { activityOf, whyNotWrite, type SiteSignals } from '../leads/signals-shared';
import { foreignCountry, likeness, LIKENESS_LIMIT, lintDraft, splitDrafts, withUsFooter } from './letter-style';
import { levelOf, mayGoUnseen, TRUST_WINDOW, XP_EVENTS } from './levels';
import { asMailbox, MAILBOX_IDS, regionOf, WRITER_SLUGS, writerSlug, type MailboxId, type Region } from './outbox-types';
import { forgetPassword, mailPassKey, NO_PASSWORD_HERE, passwordReadable } from './mail-reach';
import { letterTopic } from './quality';

export type { MailboxId, Region };
export { MAILBOX_IDS, regionOf, writerSlug };
export const REGIONS: Region[] = ['us', 'pl'];

/** when the writers' old declines were last read into the leads (OutboxService.settleOldDeclines) */
const lastDeclineSweep = new WeakMap<AppContext, number>();

import type { MailboxInfo, OutboxItem } from './outbox-types';
export type { MailboxInfo, OutboxItem };

export interface MailboxSave {
  /** which mailbox; older callers name only the region, which is the region's first mailbox */
  id?: MailboxId | undefined;
  region?: Region | undefined;
  preset?: string | undefined;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  fromName: string;
  fromEmail: string;
  perDay: number;
  enabled: boolean;
  password?: string | undefined;
}

export const PRESETS: Record<string, { host: string; port: number; secure: boolean; note: string }> = {
  proton: { host: '127.0.0.1', port: 1025, secure: false, note: 'Proton Mail Bridge на этом компьютере (нужен платный план Proton и запущенный Bridge); логин и пароль берутся из Bridge, не от сайта' },
  outlook: { host: 'smtp-mail.outlook.com', port: 587, secure: false, note: 'Outlook.com: нужен пароль приложения (включи двухэтапную проверку в аккаунте Microsoft)' },
  gmail: { host: 'smtp.gmail.com', port: 465, secure: true, note: 'Gmail: пароль приложения (двухэтапная проверка включена)' },
  wp: { host: 'smtp.wp.pl', port: 465, secure: true, note: 'WP Poczta: в настройках ящика включи доступ для программ (IMAP/SMTP); логин = полный адрес, пароль от ящика' },
  interia: { host: 'poczta.interia.pl', port: 465, secure: true, note: 'Interia: в настройках включи доступ по IMAP/SMTP; логин = полный адрес' },
  onet: { host: 'smtp.poczta.onet.pl', port: 465, secure: true, note: 'Onet Poczta: включи доступ для программ (IMAP/SMTP) в настройках ящика; логин = полный адрес' },
  gmx: { host: 'mail.gmx.com', port: 587, secure: false, note: 'GMX (gmx.com): в настройках ящика включи POP3/IMAP («разрешить доступ»); логин = полный адрес, пароль от ящика' },
  aol: { host: 'smtp.aol.com', port: 465, secure: true, note: 'AOL: включи двухэтапную проверку и создай пароль приложения (Account Security → App password); логин = полный адрес' },
  yahoo: { host: 'smtp.mail.yahoo.com', port: 465, secure: true, note: 'Yahoo: нужен пароль приложения (Account Security → Generate app password); у новых аккаунтов его может не быть' },
  custom: { host: '', port: 587, secure: false, note: 'любой SMTP: хост, порт, логин, пароль' },
};

interface Mailer {
  sendMail(message: { from: string; to: string; subject: string; text: string; headers?: Record<string, string> }): Promise<unknown>;
  verify(): Promise<unknown>;
}
export interface MailerConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}
type MailerFactory = (cfg: MailerConfig) => Mailer;

const defaultFactory: MailerFactory = (cfg) =>
  nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: { user: cfg.user, pass: cfg.pass },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    // Proton Bridge talks from localhost with its own certificate
    ...(cfg.host === '127.0.0.1' || cfg.host === 'localhost' ? { tls: { rejectUnauthorized: false } } : {}),
  }) as unknown as Mailer;

let factory: MailerFactory = defaultFactory;
/** Tests plug a fake mailer in here. */
export function setMailerFactory(f: MailerFactory | null): void {
  factory = f ?? defaultFactory;
}

const passKey = mailPassKey;
const MAX_FAILS = 3;
/** Pause between two letters of ONE mailbox (05.11: 3 minutes, plus a minute every other letter so it is not a metronome). */
const MIN_GAP_MIN = 3;
const HOLD_MS = 3 * 3_600_000;
/** The words of a writer's run that found nobody to write to (recipes.ts lettersBatch: «empty» and «exhausted»). */
const NO_LEADS = /нет подходящих лидов|не осталось лидов/;
/** How long such a writer rests unless new leads come (the day's circle still starts it every morning). */
const EMPTY_REST_MS = 12 * 3_600_000;

/**
 * Warm-up of a mailbox (decided 2026-11-03): days since the first letter it sent → letters a day. A free proton.me address
 * stays at 25 at most; more needs an own domain. The owner's cap and the brake on bounces still apply on top.
 */
export const WARMUP: readonly [number, number][] = [
  [0, 6],
  [3, 10],
  [7, 15],
  [14, 20],
  [21, 25],
];
export function warmupCap(days: number): number {
  let cap = WARMUP[0]![1];
  for (const [from, n] of WARMUP) if (days >= from) cap = n;
  return cap;
}
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

/** Weekday and hour in Warsaw (the owner's clock), whatever the machine's own zone. */
function warsaw(now: Date): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Warsaw', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(now);
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  return { weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(wd), hour };
}

/** US mornings are evenings in Warsaw: the USA mailbox works 15:00–22:00 Warsaw time, the Polish one 09:00–17:00. */
const WINDOWS: Record<Region, [number, number]> = { us: [15, 22], pl: [9, 17] };
export const windowText = (region: Region): string => `пн–пт, ${WINDOWS[region][0]}:00–${WINDOWS[region][1]}:00 по Варшаве`;

/** How long a held draft keeps its place in the mailbox's day while it waits for the owner's look. */
export const HELD_KEEPS_PLACE_MS = 24 * 3_600_000;

/** Marks a letter the last look held: once the owner releases it, it is not looked at again. */
export const PRESEND_MARK = '[перепроверка]';
/** 14.12: the same letter again to the business's other address, because the first one reached a dead box (held for the owner) */
export const RESEND_MARK = '[новый адрес]';

/**
 * The send-time test (14.12, Lelouch: «нужен прогресс»): 101 letters, 0 replies, so the US mailbox splits its day. Until
 * 18:00 Warsaw (9–12 in the US east) it sends at most half its day, leads with an even id first; from 18:00 the rest, odd
 * ids first. The lead's id is the coin: the quality screen compares replies by the hour the letter actually went.
 */
export const US_LATE_FROM = 18;
export const sendSlotOf = (sentAt: Date): 'early' | 'late' => (warsaw(sentAt).hour < US_LATE_FROM ? 'early' : 'late');

export function inWindow(region: Region, now: Date): boolean {
  const { weekday, hour } = warsaw(now);
  return weekday >= 1 && weekday <= 5 && hour >= WINDOWS[region][0] && hour < WINDOWS[region][1];
}

/** The footer comes back from the model on one line with slashes: put it on separate lines as in a real letter. */
/**
 * Every letter shows our work (16.11, Lelouch): if the writer left the portfolio out, one line goes before the closing
 * question (US) or before «Pozdrawiam» (PL).
 */
export function withPortfolio(body: string, region: 'us' | 'pl'): string {
  const cut = region === 'us' ? body.search(/\n\s*Lulu,\s*madetobetouched/i) : body.search(/\n[^\n]*Pozdrawiam/i);
  const main = cut >= 0 ? body.slice(0, cut) : body;
  if (/madetobetouched\.pages\.dev/.test(main)) return body;
  const rest = cut >= 0 ? body.slice(cut) : '';
  const line = region === 'us' ? 'You can see my work at madetobetouched.pages.dev.' : 'Moje realizacje: madetobetouched.pages.dev';
  const paras = main.replace(/\s+$/, '').split(/\n\s*\n/);
  if (region === 'us' && paras.length > 1) paras.splice(paras.length - 1, 0, line);
  else paras.push(line);
  return `${paras.join('\n\n')}${rest}`;
}

/**
 * The portfolio link of a letter carries the lead (28.11, Lelouch: агентов писем учить быстрее): 84 letters, 0 replies
 * gave the writers nothing to learn from, a visit from a letter is a signal long before a reply. The site keeps ?src=
 * (portfolio-v2 visits.ts), REVERSE ties `l<lead id>` back to the lead (portfolio matchOf).
 */
export function withTag(body: string, leadId: number): string {
  return body.replace(/(?:https?:\/\/)?madetobetouched\.pages\.dev\/?(?![\w?/-])/, `https://madetobetouched.pages.dev/?src=l${leadId}`);
}

/** The portfolio address in any spelling a letter has had (bare, https, with the lead tag ?src=l123). */
const PORTFOLIO_URL = String.raw`(?:https?:\/\/)?madetobetouched\.pages\.dev(?:\/(?:\?src=[\w-]+)?)?`;

/**
 * A US letter without the portfolio link (01.12, a test in Lelouch's Gmail: the same letter from studio@ went to Spam
 * with madetobetouched.pages.dev and to the Inbox without it). Takes out every way the writers' introduction carried the
 * link («…; you can see my work at …», «(my work: …)», «Some of my work: …», a line of its own) and keeps the rest of the
 * sentence. The letters already queued with the link go out through this too. What it cannot take out stays, and the
 * caller holds the letter (`portfolioLeft`).
 */
export function withoutLinks(body: string): string {
  const u = PORTFOLIO_URL;
  return (
    body
      // «(my work: …)», «(examples: …)»
      .replace(new RegExp(String.raw`[ \t]*\((?:my work|examples|portfolio|some of my work)\s*:?\s*${u}\)`, 'gi'), '')
      // «…; you can see my work at …», «…; my portfolio is …», «…; my sites are at …»
      .replace(new RegExp(String.raw`[ \t]*[;,][ \t]*(?:you can see my work at|see my work at|my portfolio is|my portfolio:|my sites are at|my work is at|my work:)[ \t]*${u}`, 'gi'), '')
      // «… small businesses. Some of my work: ….»
      .replace(new RegExp(String.raw`[ \t]*(?:some of my work|my work|examples|portfolio|my portfolio)[ \t]*:[ \t]*${u}\.?`, 'gi'), '')
      // a sentence of its own («You can see my work at ….»)
      .replace(new RegExp(String.raw`[ \t]*(?:you can see my work at|see my work at|my portfolio is|my work is at|you can see some of my work at)[ \t]*${u}[.!]?`, 'gi'), '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/ +([.,;])/g, '$1')
      .trim()
  );
}

/** The part of a US letter above its footer still names a pages.dev address (the letter waits for a hand). */
export const portfolioLeft = (body: string): boolean => /pages\.dev/i.test(body.split(/\n\s*Lulu,\s*madetobetouched/i)[0]!);

/** A subject as a person writes it: no quotes or markdown around it, the first letter capital («angel's tattoos …»). */
export function tidySubject(subject: string): string {
  let s = subject.replace(/^[\s*«»“”]+|[\s*«»“”]+$/g, '').replace(/\s+/g, ' ');
  // quotes around the whole subject go; a quote the subject itself opened stays closed (01.12: «shows "Not secure» lost its end)
  if (/^["'].*["']$/.test(s) && (s.match(/"/g) ?? []).length === 2) s = s.slice(1, -1);
  else if (((s.match(/"/g) ?? []).length) % 2 === 1) s = s.startsWith('"') ? s.slice(1) : s.endsWith('"') ? s.slice(0, -1) : `${s}"`;
  s = s.trim();
  // a domain stays as it is written (01.12: «kirkbyhouse.com on a phone» reads like a machine); a word gets its capital
  if (!s || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/.test(s)) return s;
  return s[0]!.toUpperCase() + s.slice(1);
}

/** An English letter without long dashes: «… — $129» → «…, for $129», any other « — » → «, »; «themselves for $129» → «themselves, for $129». */
export function usDashes(text: string): string {
  return text.replace(/,?\s*[—–]\s*(?=\$\d)/g, ', for ').replace(/\s*—\s*/g, ', ').replace(/for for \$/g, 'for $').replace(/([a-z]) for \$(\d)/g, '$1, for $$$2');
}

export function tidyBody(text: string): string {
  return text
    .replace(/(Lulu, madetobetouched) \/ (https:\/\/madetobetouched\.pages\.dev) \/ (ul\. Przykładowa 1, 00-001 Wrocław, Poland) \/ (If you'd rather not hear from me, reply "no" and I won't write again\.)/g, '$1\n$2\n$3\n\n$4')
    // the recipe's own list of skipped leads («Пропущено без письма:») can land between the text and the footer (04.11)
    // and the runner's «Пропущены: #id — движок вернул пустой ответ» (09.11: landed inside a held letter)
    .replace(/\n\s*Пропущен[оы](?: без письма)?:[\s\S]*?(?=\n\s*Lulu, madetobetouched|$)/, '')
    // a writer's report after the letter («---», «**Что сделано:**») is not part of it
    .replace(/\n\s*(?:-{3,}|\*{3,}|_{3,})[\s\S]*$/, '')
    .replace(/\n\s*\*\*(?:Итог|Сделано|Что сделано|Осталось|Что осталось|Ждёт решения)[\s\S]*$/, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export interface ParsedDraft {
  leadId: number;
  name: string;
  subject: string;
  body: string;
  channel: string;
}

/** Pre-review: what the reviewer must check with own eyes, because the site check cannot know it. */
export function reviewFlags(screenDetail: string, notes: string): string[] {
  let problems: string[] = [];
  try {
    problems = (JSON.parse(screenDetail || '{}') as { problems?: string[] }).problems ?? [];
  } catch {
    problems = [];
  }
  const out: string[] = [];
  if (problems.some((p) => p === 'parked' || p === 'unreachable')) out.push('ПРОВЕРИТЬ В КАРТАХ: сайт не открывается или домен припаркован — работает ли бизнес, не сменил ли название');
  if (/\bclosed\b|закрыт/i.test(notes)) out.push('ПРОВЕРИТЬ В КАРТАХ: в заметках лида есть «closed»');
  // the deeper check (05.11) reads the inner pages and says so in the notes («записи/заказа нет: смотрел главную и …»);
  // only a lead looked at the old way, home page only, still needs the reviewer's own look at the site
  if (problems.includes('no_booking') && !/записи\/заказа нет: смотрел главную/.test(notes)) out.push('ПРОВЕРИТЬ НА САЙТЕ: правда ли нет записи/заказа (магазин или запись может быть на внешней платформе)');
  return out;
}

/** whyNotWrite for a lead's url and its screen_detail JSON (the queue's own filter, asked again when the draft comes). */
export function notWorthWhy(url: string, screenDetail: string): string | null {
  let d: { problems?: string[]; signals?: SiteSignals } = {};
  try {
    d = JSON.parse(screenDetail || '{}') as typeof d;
  } catch {
    d = {};
  }
  if (!url) return null;
  return whyNotWrite(url, d.problems ?? [], activityOf(d.signals).score);
}

/**
 * Facts the letter states that the site check contradicts. A writer working on three leads at once mixes them up
 * («your website does not load» to a site that opens); such a letter must never go out as it is.
 */
export function factFlags(screenDetail: string, text: string): string[] {
  let d: { problems?: SiteProblem[]; reachable?: boolean } = {};
  try {
    d = JSON.parse(screenDetail || '{}') as typeof d;
  } catch {
    d = {};
  }
  const out: string[] = [];
  // 11.12: the same reading of the letter as the last look before sending (leads/presend.ts), every fact the letter
  // states, each remark with the sentence it stands on. Until then three patterns of their own read three facts here,
  // and one took «an image … doesn't load» for «the site is down»: six honest letters were taken off for it.
  if (Array.isArray(d.problems)) {
    const problems = d.problems;
    const down = problems.includes('unreachable') || problems.includes('parked');
    for (const { claim, sentence } of claimEvidence(text)) {
      if (claim === 'slow') continue; // measured before sending, not looked up
      if (claim === 'unreachable') {
        if (d.reachable === true && !down) out.push(`ЛОЖЬ: письмо говорит, что сайт не открывается, а проверка его открыла${quoteOf(sentence)}`);
        continue;
      }
      if (!supports(claim, problems)) out.push(`ЛОЖЬ: письмо говорит «${CLAIM_SAY[claim]}», а проверка сайта этого не нашла${quoteOf(sentence)}`);
    }
  }
  if (/\*\*(?:Итог|Сделано|Осталось)|Ждёт решения|черновик|Lelouch|Пропущен[оы]:|движок/i.test(text)) out.push('в письмо попал отчёт агента');
  return out;
}

/** One block of a writer's answer → the structured letter, or null when it is not a sendable e-mail. */
export function parseDraft(block: { heading: string; body: string }): ParsedDraft | null {
  const id = /#(\d+)/.exec(block.heading)?.[1] ?? '0';
  // without an id the lead is found by its name in the heading («3. Peony Lake (email)»)
  const name = block.heading.replace(/^Лид\s*#\d+\s*:?\s*/, '').replace(/^\d+\.\s*/, '').replace(/\s*\((?:email|e-mail|instagram|facebook)\)\s*$/i, '').trim();
  const channel = (/\*\*Канал:\*\*\s*([^\n*]+)/i.exec(block.body)?.[1] ?? '').trim().toLowerCase();
  const subject = (/\*\*Тема:\*\*\s*([^\n]+)/i.exec(block.body)?.[1] ?? '').trim();
  const at = block.body.search(/\*\*(?:Текст|Черновик|Письмо):\*\*/i);
  if (at < 0) return null;
  const body = tidyBody(block.body.slice(at).replace(/^\*\*(?:Текст|Черновик|Письмо):\*\*\s*/i, ''));
  if (!subject || /^не нужна|^\(?не нужн/i.test(subject) || !body) return null;
  return { leadId: Number(id), name, subject, body, channel };
}

/**
 * What a writer said about a lead it wrote NO letter for (11.12). The model judges the lead before writing: «Пропущены:
 * #2181 — сайт не живой…», «⚠ проверить: сайт ведёт на …», «Письмо не написано. …». Nothing kept that judgment: the lead
 * stayed «queued» and strong, the finder counted it as stock and slept (25 of the 30 queued US leads on 11.12, no search
 * since 08.12), and a week later the writer spent another model call to say the same. A writer's decline is read only from
 * its own block (the code's «Пропущено без письма:» list and an engine that answered nothing are not its judgment).
 */
const DECLINED = /Пропущен|письмо не (?:написано|пишу|готовлю)|не пишу|черновик не (?:писал|написан)|⚠\s*проверить/i;
const NO_JUDGMENT = /движок вернул пустой ответ|нет свободного движка/i;

export function declinesOf(text: string): { leadId: number; reason: string }[] {
  const out = new Map<number, string>();
  for (const block of splitDrafts(text)) {
    if (parseDraft(block)) continue;
    const id = Number(/Лид\s*#\s*(\d+)/.exec(block.heading)?.[1] ?? 0);
    if (!id || out.has(id)) continue;
    // the block ends where the code's own list of skipped leads begins (the runner appends it after the last lead)
    const own = block.body.split('\n').slice(1).join('\n').split(/^\s*Пропущено без письма:/m)[0]!;
    const lines = own
      .split('\n')
      .filter((l) => !NO_JUDGMENT.test(l))
      .map((l) => l.replace(/[*_`>]+/g, '').replace(/^\s*[-–•]\s*/, '').trim())
      .filter(Boolean);
    if (!lines.some((l) => DECLINED.test(l))) continue;
    const line = lines.find((l) => /Пропущен/i.test(l)) ?? lines.find((l) => /⚠\s*проверить/i.test(l)) ?? lines.find((l) => DECLINED.test(l))!;
    const reason = line
      .replace(/^Пропущен\S*\s*:?\s*/i, '')
      .replace(new RegExp(`^#\\s*${id}\\b\\s*[—–:-]?\\s*`), '')
      .trim();
    out.set(id, reason.length > 220 ? `${reason.slice(0, 219)}…` : reason);
  }
  return [...out].map(([leadId, reason]) => ({ leadId, reason }));
}

interface MailboxRow {
  id: MailboxId;
  region: Region;
  preset: string;
  host: string;
  port: number;
  secure: number;
  user: string;
  from_name: string;
  from_email: string;
  per_day: number;
  enabled: number;
  auto: number;
  verified_at: string | null;
  last_error: string;
  fails: number;
}

interface OutboxRow {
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
}

/** The issue line of a practice draft: held for review, not counted against the mailbox's day. */
export const PRACTICE_MARK = '[учебный] черновик тренировки: сам не уйдёт, только после проверки';

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/**
 * A draft whose length is far from the letters that went out (half or less, twice or more of their median): a model that
 * ran on, or cut itself short, shows first in the length. Needs five sent letters to compare with; no model.
 */
export function lengthIssue(body: string, sent: readonly string[]): string | null {
  if (sent.length < 5) return null;
  const counts = sent.map(words).sort((a, b) => a - b);
  const median = counts[Math.floor(counts.length / 2)]!;
  const n = words(body);
  if (median <= 0 || (n >= median * 0.5 && n <= median * 2)) return null;
  return `длина не как у ушедших писем: ${n} слов, обычно около ${median}`;
}

/** why a draft from a marked task waits (see TAINT_MARK in tools.ts) */
export const TAINTED_ISSUE = 'задача читала чужой текст (страницы, письма): посмотри перед отправкой';

export class OutboxService {
  constructor(
    private readonly ctx: AppContext,
    private readonly svc: AgentsService,
  ) {}

  private get db() {
    return this.ctx.db;
  }

  private now(): string {
    return this.ctx.clock.now().toISOString();
  }

  private note(text: string): void {
    this.svc.decide('autorun', 'fire', null, null, text);
  }

  /** «США», «США · ящик 2»: how the owner sees a mailbox in notes and toasts. */
  private label(id: MailboxId): string {
    const n = id.split('.')[1];
    return `${regionOf(id) === 'us' ? 'США' : 'Польша'}${n ? ` · ящик ${n}` : ''}`;
  }

  /** One mailbox. The region's first one is made on first use; extra ones exist only after addMailbox. */
  private row(id: MailboxId): MailboxRow {
    if (id === 'us' || id === 'pl') {
      const d = id === 'us' ? { preset: 'proton', ...PRESETS['proton']!, perDay: 5 } : { preset: 'outlook', ...PRESETS['outlook']!, perDay: 3 };
      this.db.prepare('INSERT OR IGNORE INTO agent_mailboxes (id, region, preset, host, port, secure, per_day) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, id, d.preset, d.host, d.port, d.secure ? 1 : 0, d.perDay);
    }
    const r = this.db.prepare('SELECT * FROM agent_mailboxes WHERE id = ?').get(id) as MailboxRow | undefined;
    if (!r) throw new DeskError('NOT_FOUND', 'такого ящика нет');
    return r;
  }

  /** The mailboxes of a region (or all), the first one of each region first. */
  private rows(region?: Region): MailboxRow[] {
    this.row('us');
    this.row('pl');
    const all = (this.db.prepare('SELECT * FROM agent_mailboxes').all() as MailboxRow[]).sort((a, b) => MAILBOX_IDS.indexOf(a.id) - MAILBOX_IDS.indexOf(b.id));
    return region ? all.filter((r) => r.region === region) : all;
  }

  private sentToday(id: MailboxId): number {
    const day = this.now().slice(0, 10);
    return (this.db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE mailbox = ? AND status = 'sent' AND substr(sent_at, 1, 10) = ?").get(id, day) as { n: number }).n;
  }

  private writer(id: MailboxId) {
    return this.svc.overview().find((a) => a.slug === writerSlug(id));
  }

  /** The last letters of this mailbox's writer the owner decided on: released or sent = approved, skipped = rejected. */
  reviewed(id: MailboxId): { approved: number; rejected: number } {
    // a letter the reviewer had to rewrite is neither the writer's success nor its failure: it does not count
    const rows = this.db.prepare("SELECT status FROM agent_outbox WHERE mailbox = ? AND status IN ('sent', 'ready', 'skipped') AND issues NOT LIKE '%[правка Глаза]%' AND error NOT LIKE '%[правка Глаза]%' ORDER BY id DESC LIMIT ?").all(id, TRUST_WINDOW) as { status: string }[];
    const rejected = rows.filter((r) => r.status === 'skipped').length;
    return { approved: rows.length - rejected, rejected };
  }

  /** May this mailbox's writer send without the owner's look? Each writer earns that trust by itself. */
  trusted(id: MailboxId): boolean {
    const agent = this.writer(id);
    return agent ? mayGoUnseen(levelOf(agent).layer.index, this.reviewed(id)) : false;
  }

  /** The writer of this mailbox: its layer is a ceiling over the owner's own cap. */
  private writerLayerCap(id: MailboxId): number {
    const agent = this.writer(id);
    return agent ? levelOf(agent).layer.letters : 2;
  }

  private writerId(id: MailboxId): number | null {
    return this.writer(id)?.id ?? null;
  }

  /** One mailbox's day: its own warm-up and its own bounces (each mailbox is a separate platform with its own reputation). */
  private capToday(id: MailboxId, perDay: number): number {
    const first = this.db.prepare("SELECT MIN(sent_at) AS t FROM agent_outbox WHERE mailbox = ? AND status = 'sent'").get(id) as { t: string | null };
    const now = this.ctx.clock.now().getTime();
    const days = first.t ? Math.floor((now - new Date(first.t).getTime()) / 86_400_000) : 0;
    let base = warmupCap(days);
    // brake: bounces of OUR letters (sent by this mailbox) — more than 5% in a week, or any spam-filter bounce in two days, halves the day
    const since = (d: number): string => new Date(now - d * 86_400_000).toISOString();
    const sent7 = (this.db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE mailbox = ? AND status = 'sent' AND sent_at > ?").get(id, since(7)) as { n: number }).n;
    // a bounce from an address that was never the business's own (a font author's mail scraped from the site's CSS, 04.11)
    // says nothing about how mailboxes treat us: the reviewer marks it misaddressed and the brake ignores it
    const ours = "ref_id IN (SELECT lead_id FROM agent_outbox WHERE mailbox = ? AND status = 'sent') AND params NOT LIKE '%\"misaddressed\":true%'";
    const bounced7 = (this.db.prepare(`SELECT COUNT(*) AS n FROM activity WHERE kind = 'lead.bounced' AND at > ? AND ${ours}`).get(since(7), id) as { n: number }).n;
    const spam2 = (this.db.prepare(`SELECT COUNT(*) AS n FROM activity WHERE kind = 'lead.bounced' AND at > ? AND params LIKE '%spam_filter%' AND ${ours}`).get(since(2), id) as { n: number }).n;
    if (spam2 > 0 || (sent7 >= 10 && bounced7 / sent7 > 0.05)) base = Math.max(2, Math.floor(base / 2));
    return Math.min(perDay, base);
  }

  /** Today's day of one mailbox: its warm-up and the owner's cap, under the ceiling of its own writer's layer. */
  private dayOf(r: MailboxRow): number {
    return Math.min(this.capToday(r.id, r.per_day), this.writerLayerCap(r.id));
  }

  /**
   * Takes off the queue the letters that can never go: their lead asked not to be written to, the address bounced or does
   * not exist, or the lead is already past «new». Before 05.11 such a letter was dropped only at the moment of sending and
   * until then it counted as waiting, so the writer saw a full mailbox and wrote nothing (the day ended with 4 of 6).
   */
  private sweepDead(mailbox: string): void {
    const dead = this.db
      .prepare(
        `SELECT o.id, o.region, l.do_not_contact AS dnc, l.email_state AS es, l.status AS st, l.last_contact_on AS lc, l.notes FROM agent_outbox o JOIN leads l ON l.id = o.lead_id
         WHERE o.mailbox = ? AND o.status IN ('ready', 'held')`,
      )
      .all(mailbox) as { id: number; region: string; dnc: number; es: string | null; st: string; lc: string | null; notes: string }[];
    for (const d of dead) {
      const abroad = foreignCountry(d.region, d.notes ?? '');
      const gone = d.dnc === 1 || d.es === 'bad' || d.es === 'blocked' || !canWriteFirst({ status: d.st, lastContactOn: d.lc });
      if (!abroad && !gone) continue;
      const why = abroad ? `бизнес не в стране ящика (страна сайта ${abroad})` : d.dnc ? 'лид просил не писать' : d.es === 'bad' ? 'адрес не существует' : d.es === 'blocked' ? 'адрес уже отбивал письмо' : d.lc ? `лиду уже писали ${d.lc}` : `лид уже ${d.st}`;
      this.db.prepare("UPDATE agent_outbox SET status = 'skipped', error = ? WHERE id = ?").run(why, d.id);
      this.closeTask(d.id);
    }
  }

  /** The mailbox's own room today, without looking at the others: its day, minus what it sent and what waits. */
  private ownRoom(r: MailboxRow): { room: number; cap: number; open: number } {
    this.sweepDead(r.id);
    // a held draft nobody has decided on for a day stops taking a place: 21–26.11 seventeen of them filled the whole day
    // of studio@, its writer answered «mailbox full» 36 times running and 4–5 letters a day went instead of 20
    const stale = new Date(this.ctx.clock.now().getTime() - HELD_KEEPS_PLACE_MS).toISOString();
    const open = (
      this.db
        .prepare(`SELECT COUNT(*) AS n FROM agent_outbox WHERE mailbox = ? AND (status = 'ready' OR (status = 'held' AND created_at >= ?)) AND issues NOT LIKE '%${PRACTICE_MARK}%'`)
        .get(r.id, stale) as { n: number }
    ).n;
    const cap = this.dayOf(r);
    return { room: Math.max(0, cap - this.sentToday(r.id) - open), cap, open };
  }

  /**
   * How many new drafts this mailbox's writer may prepare now: its mailbox's day, minus the letters sent today and the ones
   * waiting (ready or held). The writers of a country work at the same time (05.11), each for its own mailbox; a lead is
   * reserved by the writer that takes it (holdLead), so two of them never write to the same business. A mailbox that is off
   * or unchecked takes nothing, so its writer rests instead of writing letters nobody can send.
   */
  draftRoom(id: MailboxId): { room: number; cap: number; open: number; reason: string } {
    const r = this.db.prepare('SELECT * FROM agent_mailboxes WHERE id = ?').get(id) as MailboxRow | undefined;
    if (!r && id !== regionOf(id)) return { room: 0, cap: 0, open: 0, reason: 'этого ящика больше нет' };
    const row = r ?? this.row(id);
    const own = this.ownRoom(row);
    if (!row.enabled || !row.verified_at) return { room: 0, cap: 0, open: own.open, reason: 'ящик не подключён или не проверен' };
    // checked and on, but its password cannot be read on this computer: nothing can go out, so nothing is written (09.12)
    if (!passwordReadable(this.ctx, row.id)) return { room: 0, cap: 0, open: own.open, reason: NO_PASSWORD_HERE };
    return { ...own, reason: own.room ? '' : `ящик на сегодня занят: отправлено ${this.sentToday(row.id)}, ждут ${own.open}, день ${own.cap}` };
  }

  /**
   * Why this lead gets no new draft: its letter was already sent, or the owner/the Eye skipped it (wrong fact, wrong lead,
   * bad address). `ingest` drops a draft for such a lead anyway, so writing one only burns an engine (14.11: 7 of 24 US
   * drafts in a week went to leads whose letter had been skipped, and vanished without a word). Null = the lead is open.
   */
  decidedFor(leadId: number): string | null {
    // a practice draft taken off after its review says nothing about the lead (16.11: four good leads were shut out so)
    const row = this.db.prepare("SELECT id, status FROM agent_outbox WHERE lead_id = ? AND (status = 'sent' OR (status = 'skipped' AND issues NOT LIKE ?)) ORDER BY id DESC LIMIT 1").get(leadId, `%${PRACTICE_MARK}%`) as { id: number; status: string } | undefined;
    if (!row) return null;
    return row.status === 'sent' ? `письмо #${row.id} ему уже ушло` : `письмо #${row.id} ему снято при проверке`;
  }

  /**
   * Reserves a lead for this mailbox's writer. False when another writer holds it (for the next few hours) or another
   * mailbox already has a letter for it waiting; the writer then takes the next lead.
   */
  holdLead(leadId: number, box: MailboxId): boolean {
    const now = this.ctx.clock.now();
    const held = this.db.prepare('SELECT mailbox, until FROM agent_lead_holds WHERE lead_id = ?').get(leadId) as { mailbox: string; until: string } | undefined;
    if (held && held.mailbox !== box && held.until > now.toISOString()) return false;
    const waiting = this.db.prepare("SELECT mailbox FROM agent_outbox WHERE lead_id = ? AND status IN ('ready', 'held')").get(leadId) as { mailbox: string | null } | undefined;
    if (waiting && waiting.mailbox && waiting.mailbox !== box) return false;
    this.db
      .prepare('INSERT INTO agent_lead_holds (lead_id, mailbox, until) VALUES (?, ?, ?) ON CONFLICT(lead_id) DO UPDATE SET mailbox = excluded.mailbox, until = excluded.until')
      .run(leadId, box, new Date(now.getTime() + HOLD_MS).toISOString());
    return true;
  }

  /**
   * The writer of an extra mailbox gets its task by itself (only with autorun on): the day's circle starts the first writer
   * of each country, and the others start on the next free leads whenever their mailbox has room. One nudge per mailbox per
   * three hours, so a writer that found no leads is not asked again every minute.
   */
  nudge(): number {
    if (this.svc.meta('autorun') !== '1') return 0;
    const now = this.ctx.clock.now();
    let made = 0;
    for (const r of this.rows()) {
      if (this.draftRoom(r.id).room === 0) continue;
      const agent = this.writer(r.id);
      if (!agent) continue;
      // the first writer of a region starts with the day's circle; after it has run, a place that frees up during the day
      // (a letter dropped, a draft rejected) is refilled the same way as for the extra mailboxes (05.11: the day ended 4 of 6)
      if (r.id === r.region) {
        const today = `${now.toISOString().slice(0, 10)}T00:00:00.000Z`;
        if (!this.db.prepare('SELECT 1 FROM agent_tasks WHERE agent_id = ? AND created_at >= ? LIMIT 1').get(agent.id, today)) continue;
      }
      const busy = this.db.prepare("SELECT 1 FROM agent_tasks WHERE agent_id = ? AND status IN ('queued', 'running') LIMIT 1").get(agent.id);
      const last = Number(this.svc.meta(`nudge.${r.id}`) || 0);
      if (busy || now.getTime() - last < 3 * 3_600_000) continue;
      if (this.restsWithoutLeads(agent.id, now)) continue;
      this.svc.setMeta(`nudge.${r.id}`, String(now.getTime()));
      this.svc.createTask(agent.id, `Письма следующим лидам (${this.label(r.id)})`, `Очередь дошла до ящика «${this.label(r.id)}»: письма следующим свободным лидам, только для этого ящика. Ничего не отправлять.`);
      made += 1;
    }
    return made;
  }

  /**
   * The writer's last run found no lead it could write to, and no new lead has come since: it is not woken again for half a
   * day. Before 09.12 it was asked every three hours, each empty run waited for the owner's «да» and the board of США 2 filled
   * with twelve identical «Письма следующим лидам» that all said «в очереди нет подходящих лидов». A run that wrote letters
   * changes nothing here: the mailbox's room still decides (its drafts are in the outbox already, the «да» is for the board).
   */
  private restsWithoutLeads(agentId: number, now: Date): boolean {
    const last = this.db
      .prepare("SELECT result, updated_at FROM agent_tasks WHERE agent_id = ? AND status IN ('done', 'waiting') ORDER BY id DESC LIMIT 1")
      .get(agentId) as { result: string; updated_at: string } | undefined;
    if (!last || !NO_LEADS.test(last.result)) return false;
    if (now.getTime() - Date.parse(last.updated_at) >= EMPTY_REST_MS) return false;
    return !this.db.prepare('SELECT 1 FROM leads WHERE created_at > ? LIMIT 1').get(last.updated_at);
  }

  mailboxes(): MailboxInfo[] {
    return this.rows().map((r) => ({
      id: r.id,
      region: r.region,
      main: r.id === r.region,
      preset: r.preset,
      host: r.host,
      port: r.port,
      secure: r.secure === 1,
      user: r.user,
      fromName: r.from_name,
      fromEmail: r.from_email,
      perDay: r.per_day,
      capToday: this.capToday(r.id, r.per_day),
      sentToday: this.sentToday(r.id),
      enabled: r.enabled === 1,
      auto: r.auto === 1,
      verifiedAt: r.verified_at,
      lastError: r.last_error,
      // the list is asked on every refresh of the screen: a password this computer cannot read is not decrypted each time
      hasPassword: passwordReadable(this.ctx, r.id),
      window: windowText(r.region),
    }));
  }

  /** One more mailbox for the region (up to four): off and empty until the owner fills it and checks the connection. */
  addMailbox(region: Region): MailboxInfo[] {
    const used = new Set(this.rows(region).map((r) => r.id));
    const free = MAILBOX_IDS.find((id) => regionOf(id) === region && !used.has(id));
    if (!free) throw new DeskError('LIMIT', 'у региона уже 4 ящика');
    this.db.prepare("INSERT INTO agent_mailboxes (id, region, preset, host, port, secure, per_day) VALUES (?, ?, 'custom', '', 587, 0, 5)").run(free, region);
    // every mailbox has its own writer, with its own level and training (05.11)
    this.svc.ensureWriter(writerSlug(free));
    this.note(`добавлен ящик: ${this.label(free)}, у него свой автор писем`);
    return this.mailboxes();
  }

  /** Removes an extra mailbox with its password. Its sent letters stay in the history; a new mailbox in the same slot starts its warm-up from zero. */
  removeMailbox(id: MailboxId): MailboxInfo[] {
    if (id === regionOf(id)) throw new DeskError('CONFLICT', 'первый ящик региона не удаляется: его можно выключить');
    this.row(id);
    this.ctx.secrets.clear(passKey(id));
    forgetPassword(this.ctx, id);
    // letters still waiting go to the region's first mailbox (they were written to the same rules); the sent ones keep the trace
    this.db.prepare("UPDATE agent_outbox SET mailbox = ? WHERE mailbox = ? AND status IN ('ready', 'held', 'failed')").run(regionOf(id), id);
    this.db.prepare('UPDATE agent_outbox SET mailbox = ? WHERE mailbox = ?').run(`${id}~${this.now().slice(0, 10)}`, id);
    this.db.prepare('DELETE FROM agent_mailboxes WHERE id = ?').run(id);
    this.svc.dropWriter(writerSlug(id));
    this.note(`удалён ящик: ${this.label(id)}`);
    return this.mailboxes();
  }

  saveMailbox(input: MailboxSave): MailboxInfo[] {
    const id = input.id ?? input.region;
    if (!id) throw new DeskError('VALIDATION', 'какой ящик сохранить?');
    const before = this.row(id);
    this.db
      .prepare('UPDATE agent_mailboxes SET preset = ?, host = ?, port = ?, secure = ?, user = ?, from_name = ?, from_email = ?, per_day = ?, enabled = ? WHERE id = ?')
      .run(input.preset ?? 'custom', input.host.trim(), input.port, input.secure ? 1 : 0, input.user.trim(), input.fromName.trim() || 'Lulu', input.fromEmail.trim(), input.perDay, input.enabled ? 1 : 0, id);
    if (input.password) {
      this.ctx.secrets.set(passKey(id), input.password);
      forgetPassword(this.ctx, id);
    }
    // other access data or a new password: the connection must be checked again, and the autosender stops until it is
    if (input.password || before.host !== input.host.trim() || before.port !== input.port || before.user !== input.user.trim() || before.secure !== (input.secure ? 1 : 0)) {
      this.db.prepare("UPDATE agent_mailboxes SET verified_at = NULL, auto = 0, fails = 0, last_error = '' WHERE id = ?").run(id);
    }
    if (!input.enabled) this.db.prepare('UPDATE agent_mailboxes SET auto = 0 WHERE id = ?').run(id);
    return this.mailboxes();
  }

  clearPassword(id: MailboxId): MailboxInfo[] {
    this.row(id);
    this.ctx.secrets.clear(passKey(id));
    forgetPassword(this.ctx, id);
    this.db.prepare('UPDATE agent_mailboxes SET verified_at = NULL, auto = 0 WHERE id = ?').run(id);
    return this.mailboxes();
  }

  /** The autosender may be switched on only for a mailbox whose connection was checked. */
  setAuto(id: MailboxId, on: boolean): MailboxInfo[] {
    const r = this.row(id);
    if (on && (!r.enabled || !r.verified_at)) throw new DeskError('CONFLICT', 'сначала включи ящик и проверь соединение');
    this.db.prepare('UPDATE agent_mailboxes SET auto = ?, fails = 0 WHERE id = ?').run(on ? 1 : 0, id);
    this.note(`автоотправка (${this.label(id)}) ${on ? 'включена' : 'выключена'}`);
    return this.mailboxes();
  }

  /** Login for reading replies (IMAP) of an enabled, checked mailbox; null when it cannot be read. */
  imapAccess(id: MailboxId): { host: string; port: number; secure: boolean; user: string; pass: string } | null {
    const row = this.db.prepare('SELECT * FROM agent_mailboxes WHERE id = ?').get(id) as MailboxRow | undefined;
    if (!row) return null;
    // the reply reader asks every round: an unreadable password is not tried again each time (each try logs a warning: 09.12)
    const pass = passwordReadable(this.ctx, id) ? this.ctx.secrets.get(passKey(id)) : null;
    const imap = imapOf(row.preset);
    if (!row.verified_at || !row.user || !pass || !imap) return null;
    return { ...imap, user: row.user, pass };
  }

  /** Every mailbox whose replies can be read, for the inbox reader. */
  readable(): { id: MailboxId; region: Region; label: string }[] {
    return this.rows()
      .filter((r) => this.imapAccess(r.id) !== null)
      .map((r) => ({ id: r.id, region: r.region, label: this.label(r.id) }));
  }

  private mailer(id: MailboxId): { mailer: Mailer; row: MailboxRow } {
    const row = this.row(id);
    const pass = this.ctx.secrets.get(passKey(id));
    if (!row.host || !row.user || !row.from_email) throw new DeskError('VALIDATION', 'заполни хост, логин и адрес отправителя');
    if (!pass) throw new DeskError('VALIDATION', 'пароль ящика не введён');
    return { mailer: factory({ host: row.host, port: row.port, secure: row.secure === 1, user: row.user, pass }), row };
  }

  /** Opens the connection and logs in; sends nothing. */
  async verify(id: MailboxId): Promise<MailboxInfo[]> {
    try {
      await this.mailer(id).mailer.verify();
      this.db.prepare("UPDATE agent_mailboxes SET verified_at = ?, last_error = '', fails = 0 WHERE id = ?").run(this.now(), id);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.db.prepare('UPDATE agent_mailboxes SET verified_at = NULL, auto = 0, last_error = ? WHERE id = ?').run(truncate(message, 300), id);
      if (e instanceof DeskError) throw e;
    }
    return this.mailboxes();
  }

  /** A test letter to an address the owner names (usually his own). Not counted anywhere. */
  async testSend(id: MailboxId, to: string, copyOf?: number): Promise<{ ok: true }> {
    if (!EMAIL.test(to)) throw new DeskError('VALIDATION', 'нужен адрес получателя');
    const { mailer, row } = this.mailer(id);
    if (copyOf !== undefined) {
      // the same letter a lead got (subject, body, headers), so the test lands where real letters land;
      // it goes to the owner's address only and changes nothing in the queue or the day's count
      const item = this.db.prepare('SELECT subject, body, region FROM agent_outbox WHERE id = ?').get(copyOf) as { subject: string; body: string; region: string } | undefined;
      if (!item) throw new DeskError('NOT_FOUND', `письма #${copyOf} нет`);
      await mailer.sendMail({
        from: `${row.from_name} <${row.from_email}>`,
        to,
        subject: item.subject,
        text: item.body,
        headers: item.region === 'us' ? { 'List-Unsubscribe': `<mailto:${row.from_email}?subject=unsubscribe>` } : {},
      });
      return { ok: true };
    }
    await mailer.sendMail({ from: `${row.from_name} <${row.from_email}>`, to, subject: 'REVERSE: проверка ящика', text: `Это тестовое письмо из REVERSE. Ящик «${this.label(id)}» работает.\n\n${row.from_name}` });
    return { ok: true };
  }

  items(status?: OutboxItem['status']): OutboxItem[] {
    const rows = (status
      ? this.db.prepare('SELECT * FROM agent_outbox WHERE status = ? ORDER BY id DESC LIMIT 200').all(status)
      : this.db.prepare("SELECT * FROM agent_outbox ORDER BY CASE status WHEN 'ready' THEN 0 WHEN 'held' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END, id DESC LIMIT 200").all()) as OutboxRow[];
    const lead = this.db.prepare('SELECT name FROM leads WHERE id = ?');
    return rows.map((r) => ({
      id: r.id,
      region: r.region,
      leadId: r.lead_id,
      leadName: (lead.get(r.lead_id) as { name: string } | undefined)?.name ?? `лид #${r.lead_id}`,
      to: r.to_addr,
      subject: r.subject,
      body: r.body,
      status: r.status,
      issues: r.issues ? r.issues.split('\n') : [],
      error: r.error,
      createdAt: r.created_at,
      sentAt: r.sent_at,
      mailbox: r.mailbox,
    }));
  }

  /**
   * The finished drafts of a letter writer's task go into the queue of ITS mailbox (e-mail only; the rest stay as text for
   * hand work): a letter written by the second mailbox's writer goes only from the second mailbox.
   */
  /** The bodies of the region's last letters (sent, waiting or held): the writers vary their words against these. */
  recentBodies(region: string, n = 20): string[] {
    return (this.db.prepare("SELECT body FROM agent_outbox WHERE region = ? AND status IN ('sent', 'ready', 'held') ORDER BY id DESC LIMIT ?").all(region, n) as { body: string }[]).map((r) => r.body);
  }

  ingest(taskId: number, box: MailboxId, text: string, brandHit: (t: string) => boolean, opts: { tainted?: boolean } = {}): number {
    const region = regionOf(box);
    const leads = leadsService(this.ctx);
    let practice = false;
    try {
      practice = /учебн|тренировк/i.test(this.svc.task(taskId).title);
    } catch {
      // the task is gone: an ordinary draft
    }
    let added = 0;
    for (const block of splitDrafts(text)) {
      const d = parseDraft(block);
      if (!d) continue;
      let leadId = d.leadId;
      if (!leadId && d.name) {
        const hits = this.db.prepare('SELECT id FROM leads WHERE lower(name) = lower(?)').all(d.name) as { id: number }[];
        if (hits.length === 1) leadId = hits[0]!.id;
      }
      let lead;
      try {
        lead = leads.get(leadId);
      } catch {
        continue;
      }
      // 16.11: the models keep writing «… themselves — $129»; a long dash reads as machine-made in an English e-mail
      // 01.12: no link in a US letter (it took the letter to Gmail's Spam); the Polish letters keep theirs for now
      if (region === 'us') d.body = withUsFooter(withoutLinks(usDashes(d.body)));
      else d.body = withPortfolio(d.body, 'pl');
      d.subject = tidySubject(d.subject);
      // «blocked» = this address already bounced a letter for a reason other than «no such user»: writing again hurts the mailbox
      if (lead.channel !== 'email' || lead.doNotContact || lead.emailState === 'bad' || lead.emailState === 'blocked') continue;
      if ((region === 'pl') !== (lead.language === 'pl')) continue;
      // a Russian-speaking lead (01.12) is never a US mailbox's: it is written to by hand
      if (region === 'us' && lead.language !== 'en') continue;
      // the US mailboxes write to the USA only (05.11, Lelouch): an English lead of another country is never theirs
      if (region === 'us' && countryOfCity(lead.city) === 'GB') continue;
      const to = EMAIL.exec(lead.contact)?.[0];
      if (!to) continue;
      if (region !== 'us') d.body = withTag(d.body, lead.id);
      const issues = lintDraft({ heading: block.heading, body: `**Канал:** email\n**Тема:** ${d.subject}\n**Текст:**\n${d.body}` }, region, this.ctx.settings.get().outreach.fixPrices);
      if (brandHit(`${d.subject}\n${d.body}`)) issues.push('в письме слова из мира бренда');
      // an office line in Russian inside an English letter (09.11: «Пропущены: #538 — движок вернул пустой ответ» in #91)
      if (region === 'us' && /[А-Яа-яЁё]/.test(`${d.subject}\n${d.body}`)) issues.push('в английском письме русский текст (служебная строка офиса?) — убери перед отправкой');
      // the domain says OK to any made-up address (catch-all): usually it delivers, but once it bounced (09.11 BarberQ),
      // so such a letter waits for Lelouch's look instead of leaving by itself
      if (isAcceptAll(lead.emailState, lead.emailDetail)) issues.push('сервер принимает любой адрес (catch-all): проверка ящика ничего не значит, глянь адрес на сайте');
      // a near copy of a recent letter: spam filters group such letters, so it waits for a rewrite (05.11: 0.89–1.0 alike)
      // the shape of the letters that went out: one far shorter or far longer waits for the owner's look
      const shape = lengthIssue(d.body, (this.db.prepare("SELECT body FROM agent_outbox WHERE region = ? AND status = 'sent' ORDER BY id DESC LIMIT 12").all(region) as { body: string }[]).map((r) => r.body));
      if (shape) issues.push(shape);
      const twin = (this.db.prepare("SELECT id, body FROM agent_outbox WHERE region = ? AND lead_id != ? AND status IN ('sent', 'ready', 'held') ORDER BY id DESC LIMIT 30").all(region, lead.id) as { id: number; body: string }[])
        .map((r) => ({ id: r.id, k: likeness(d.body, r.body) }))
        .sort((a, b) => b.k - a.k)[0];
      if (twin && twin.k >= LIKENESS_LIMIT) issues.push(`почти копия письма #${twin.id} (${Math.round(twin.k * 100)} % совпадает): перепиши своими словами`);
      const detail = (this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(lead.id) as { screen_detail: string } | undefined)?.screen_detail ?? '';
      issues.push(...reviewFlags(detail, lead.notes), ...factFlags(detail, `${d.subject}\n${d.body}`));
      // 01.12: a lead the queue would no longer offer (not their site, a chain's branch, only «no booking» on a dead site)
      if (region === 'us') {
        const notWorth = notWorthWhy(lead.url, detail);
        if (notWorth) issues.push(`не стоит письма: ${notWorth}`);
      }
      const existing = this.db.prepare('SELECT id, status, issues FROM agent_outbox WHERE lead_id = ? ORDER BY id DESC').get(lead.id) as { id: number; status: string; issues: string } | undefined;
      if (existing && (existing.status === 'sent' || (existing.status === 'skipped' && !existing.issues.includes(PRACTICE_MARK)))) continue;
      // a draft waits for the owner's eyes unless the writer has earned trust (⟡03 FLOW and the owner keeps approving)
      // a practice draft never goes out by itself, even from a trusted writer: the reviewer releases it or rejects it
      if (practice) issues.unshift(PRACTICE_MARK);
      // the task that wrote it read text nobody vouched for (a page, a letter): never leaves unseen (22.11)
      if (opts.tainted) issues.push(TAINTED_ISSUE);
      const status = !issues.length && this.trusted(box) ? 'ready' : 'held';
      if (existing) {
        this.db.prepare('UPDATE agent_outbox SET region = ?, mailbox = ?, task_id = ?, to_addr = ?, subject = ?, body = ?, status = ?, issues = ?, error = ?, created_at = ? WHERE id = ?').run(region, box, taskId, to, d.subject, d.body, status, issues.join('\n'), '', this.now(), existing.id);
      } else {
        this.db.prepare('INSERT INTO agent_outbox (region, mailbox, lead_id, task_id, to_addr, subject, body, status, issues, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(region, box, lead.id, taskId, to, d.subject, d.body, status, issues.join('\n'), this.now());
      }
      added += 1;
    }
    if (added > 0) this.svc.appendLog(taskId, `в очередь отправки добавлено писем: ${added}`, 'result');
    if (!practice) {
      const out = this.settleDeclines(taskId, text);
      if (out.length) this.svc.appendLog(taskId, `без письма по решению автора, из очереди убраны: ${out.map((id) => `#${id}`).join(', ')} (причина записана в заметки лида)`, 'result');
    }
    return added;
  }

  /**
   * A lead the writer declined leaves the queue with the writer's reason in its notes (11.12), as the code's own checks do
   * («убран из очереди»). Only a lead still «queued» with no letter of its own sent or waiting; a lead whose notes already
   * carry this task's line is left alone (the owner may have put it back). Returns the lead ids taken out.
   */
  settleDeclines(taskId: number, text: string): number[] {
    const leads = leadsService(this.ctx);
    const day = this.now().slice(0, 10).split('-').reverse().slice(0, 2).join('.');
    const out: number[] = [];
    for (const d of declinesOf(text)) {
      let lead;
      try {
        lead = leads.get(d.leadId);
      } catch {
        continue;
      }
      if (lead.status !== 'queued' || lead.notes.includes(`задача #${taskId}]`)) continue;
      const letter = this.db.prepare("SELECT 1 FROM agent_outbox WHERE lead_id = ? AND status IN ('sent', 'ready', 'held')").get(lead.id);
      if (letter) continue;
      const line = `[автор писем ${day}, задача #${taskId}] письма нет: ${d.reason || 'автор не стал писать'}`;
      leads.update(lead.id, { status: 'new', notes: lead.notes ? `${lead.notes}\n${line}` : line });
      out.push(lead.id);
    }
    return out;
  }

  /**
   * The same for the writers' answers of the last three weeks (11.12): the declines written before this was kept. Cheap
   * (text only), at most once an hour from the autosender's minute.
   */
  settleOldDeclines(now: Date, days = 21): number {
    const since = new Date(now.getTime() - days * 86_400_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT t.id, t.result, t.title FROM agent_tasks t JOIN agents a ON a.id = t.agent_id
         WHERE a.slug IN (${WRITER_SLUGS.map((s) => `'${s}'`).join(', ')}) AND t.status IN ('waiting', 'done') AND t.updated_at >= ? AND t.result LIKE '%Лид #%'
         ORDER BY t.id`,
      )
      .all(since) as { id: number; result: string; title: string }[];
    let n = 0;
    for (const r of rows) if (!/учебн|тренировк/i.test(r.title)) n += this.settleDeclines(r.id, r.result).length;
    return n;
  }

  skip(id: number): OutboxItem[] {
    this.db.prepare("UPDATE agent_outbox SET status = 'skipped' WHERE id = ? AND status IN ('ready', 'held', 'failed')").run(id);
    this.closeTask(id);
    return this.items();
  }

  /**
   * Releases every held draft no check has a remark on (style, facts, the site, practice): the reviewer reads the list
   * and lets them go at once instead of one by one. Drafts with remarks stay held.
   */
  /**
   * The letter that went to `leadId` reached a dead box and the lead now has the site's other address: the same letter goes
   * back to «held» with the new address, so the owner decides (one letter per business still holds: the first reached nobody).
   */
  resendToNewAddress(leadId: number, deadAddress: string, why: string): number | null {
    // one row per lead (the base keeps one letter per business): the sent letter itself goes back to «held» with the new
    // address; its first sending stays in the outreach log
    const last = this.db.prepare("SELECT * FROM agent_outbox WHERE lead_id = ? AND status = 'sent'").get(leadId) as (OutboxRow & { overridden?: string }) | undefined;
    if (!last) return null;
    // one second try per business: a resend that reached a dead box too is the end of the e-mail road for it
    if ([last.error, last.issues, last.overridden ?? ''].some((t) => (t ?? '').includes(RESEND_MARK))) return null;
    const lead = leadsService(this.ctx).get(leadId);
    const to = extractEmail(lead.contact);
    if (!to || to === deadAddress.toLowerCase()) return null;
    const issue = `${RESEND_MARK} первое письмо (${(last.sent_at ?? '').slice(0, 10)}) не дошло: ${deadAddress} — ${why}. То же письмо на ${to} (адрес с сайта). Отпустить, если согласен`;
    this.db.prepare("UPDATE agent_outbox SET status = 'held', to_addr = ?, issues = ?, error = ?, sent_at = NULL WHERE id = ?").run(to, issue, `${RESEND_MARK} ${deadAddress}`, last.id);
    this.note(`${lead.name}: ${deadAddress} мёртв (${why}), то же письмо ждёт на ${to}`);
    return last.id;
  }

  releaseClean(): OutboxItem[] {
    this.db.prepare("UPDATE agent_outbox SET status = 'ready' WHERE status = 'held' AND issues = ''").run();
    return this.items();
  }

  /**
   * Releases a held draft for the autosender after the owner read it. The checks' remarks it was held with are kept in
   * `overridden` (11.12): a reviewer who lets a letter go over a remark says the check was wrong this time, and the
   * office counts that per check (check-audit.ts) — a check that is wrong more often than right is found by itself.
   */
  release(id: number): OutboxItem[] {
    this.db
      .prepare("UPDATE agent_outbox SET status = 'ready', overridden = CASE WHEN issues <> '' THEN issues ELSE overridden END, issues = '' WHERE id = ? AND status IN ('held', 'failed')")
      .run(id);
    return this.items();
  }

  /**
   * A letters task waits for the owner only while it has a letter to decide on. One whose drafts were all sent, skipped
   * or deleted, or that wrote none at all («no leads today»), is finished: after two quiet hours it is closed, so the
   * «waiting» list shows only what really needs a «yes».
   */
  closeSettled(now: Date): number {
    const before = new Date(now.getTime() - 2 * 3_600_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT t.id FROM agent_tasks t JOIN agents a ON a.id = t.agent_id
         WHERE t.status = 'waiting' AND a.slug IN (${WRITER_SLUGS.map((s) => `'${s}'`).join(', ')}) AND t.updated_at < ?
           AND NOT EXISTS (SELECT 1 FROM agent_outbox o WHERE o.task_id = t.id AND o.status IN ('ready', 'held', 'failed'))`,
      )
      .all(before) as { id: number }[];
    for (const r of rows) {
      try {
        this.svc.appendLog(r.id, 'закрыта: открытых писем у задачи нет (отправлены, отклонены или не было лидов)', 'result');
        this.svc.setTask(r.id, 'done');
      } catch {
        // gone meanwhile
      }
    }
    return rows.length;
  }

  private closeTask(outboxId: number): void {
    const t = this.db.prepare('SELECT task_id FROM agent_outbox WHERE id = ?').get(outboxId) as { task_id: number | null } | undefined;
    if (!t?.task_id) return;
    const open = (this.db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE task_id = ? AND status IN ('ready', 'held', 'failed')").get(t.task_id) as { n: number }).n;
    if (open > 0) return;
    try {
      if (this.svc.task(t.task_id).status === 'waiting') this.svc.setTask(t.task_id, 'done');
    } catch {
      // the task is gone or already finished
    }
  }

  /**
   * Sends one queued letter, always from the mailbox its writer wrote it for (a letter never changes mailbox on the way).
   * `byHand` = the owner pressed the button, so the working-hours window and the pause do not apply.
   */
  async send(id: number, byHand = true): Promise<OutboxItem[]> {
    const item = this.db.prepare('SELECT * FROM agent_outbox WHERE id = ?').get(id) as OutboxRow | undefined;
    if (!item) throw new DeskError('NOT_FOUND', 'письма нет в очереди');
    if (item.status === 'sent') throw new DeskError('CONFLICT', 'письмо уже отправлено');
    const leads = leadsService(this.ctx);
    let lead = leads.get(item.lead_id);
    // a resend to the other address after a dead one: the first letter reached nobody, so «already written to» does not hold
    const resend = (item.error ?? '').startsWith(RESEND_MARK) && !lead.doNotContact && !['replied', 'call', 'won', 'lost'].includes(lead.status);
    if (lead.emailState === 'bad' || lead.emailState === 'blocked' || !(resend || canWriteFirst(lead))) {
      this.db.prepare("UPDATE agent_outbox SET status = 'skipped', error = ? WHERE id = ?").run(lead.doNotContact ? 'лид просил не писать' : lead.emailState === 'bad' ? 'адрес не существует' : lead.emailState === 'blocked' ? 'адрес уже отбивал письмо' : lead.lastContactOn ? `лиду уже писали ${lead.lastContactOn}` : `лид уже ${lead.status}`, id);
      this.closeTask(id);
      throw new DeskError('CONFLICT', 'этому лиду писать нельзя: письмо снято с очереди');
    }
    const abroad = foreignCountry(item.region, lead.notes);
    if (abroad) {
      this.db.prepare("UPDATE agent_outbox SET status = 'skipped', error = ? WHERE id = ?").run(`бизнес не в стране ящика (страна сайта ${abroad})`, id);
      this.closeTask(id);
      throw new DeskError('CONFLICT', `сайт лида показывает страну ${abroad}: письмо снято с очереди`);
    }
    const meter = leads.snapshot().meters.find((m) => m.channel === 'email');
    if (meter && meter.sent >= meter.limit) throw new DeskError('LIMIT', 'дневной лимит писем по e-mail исчерпан');
    // 14.12: the address itself, right before the letter: checked if it never was, moved to the site's next live address
    // when it is dead or a webmaster's box (Harborlight, Velvetloom: two of nineteen letters went to dead boxes)
    const addr = await leads.confirmAddress(lead.id);
    if (!addr.ok) {
      this.db.prepare("UPDATE agent_outbox SET status = 'skipped', error = ? WHERE id = ?").run(`адрес: ${addr.reason}`, id);
      this.closeTask(id);
      throw new DeskError('CONFLICT', `не отправлено: ${addr.reason}`);
    }
    if (addr.address && addr.address !== item.to_addr.toLowerCase()) {
      this.db.prepare('UPDATE agent_outbox SET to_addr = ? WHERE id = ?').run(addr.address, id);
      item.to_addr = addr.address;
      lead = leads.get(lead.id);
      this.note(`адрес ${lead.name} заменён перед отправкой: ${addr.switched ?? 'старый'} → ${addr.address}`);
    }
    // the last look (14.11): a letter waits days in the queue and a site changes in that time, so the site is read again
    // and every fact the letter states must still hold, or the letter is held with the reason. A letter the owner released
    // after such a hold goes as it is: he has read the reason and decided.
    if (!(item.error ?? '').startsWith(PRESEND_MARK)) {
      const verdict = await leads.recheckBeforeSend(lead.id, item.body);
      if (!verdict.ok) {
        this.db.prepare("UPDATE agent_outbox SET status = 'held', issues = ?, error = ? WHERE id = ?").run(`перед отправкой: ${verdict.reason}`, `${PRESEND_MARK} ${verdict.reason}`, id);
        throw new DeskError('CONFLICT', `не отправлено, факт письма не подтвердился: ${verdict.reason}`);
      }
    }
    // US letters go without the portfolio link (01.12: with it Gmail put the letter in Spam), also the ones queued before;
    // Polish ones get the lead's link as before (28.11). What is kept is what was sent.
    const body = item.region === 'us' ? withoutLinks(item.body) : withTag(item.body, item.lead_id);
    if (item.region === 'us' && portfolioLeft(body)) {
      const why = 'в письме осталась ссылка pages.dev (письма со ссылкой Gmail кладёт в Спам): убери её из текста';
      this.db.prepare("UPDATE agent_outbox SET status = 'held', issues = ? WHERE id = ?").run(why, id);
      throw new DeskError('CONFLICT', `не отправлено: ${why}`);
    }
    const subject = tidySubject(item.subject);
    if (body !== item.body || subject !== item.subject) {
      this.db.prepare('UPDATE agent_outbox SET body = ?, subject = ? WHERE id = ?').run(body, subject, id);
      item.body = body;
      item.subject = subject;
    }
    const boxId: MailboxId = asMailbox(item.mailbox) ?? item.region;
    const { mailer, row } = this.mailer(boxId);
    const label = this.label(boxId);
    try {
      await mailer.sendMail({
        from: `${row.from_name} <${row.from_email}>`,
        to: item.to_addr,
        subject: item.subject,
        text: item.body,
        headers: item.region === 'us' ? { 'List-Unsubscribe': `<mailto:${row.from_email}?subject=unsubscribe>` } : {},
      });
    } catch (e) {
      const message = truncate(e instanceof Error ? e.message : String(e), 300);
      this.db.prepare("UPDATE agent_outbox SET status = 'failed', error = ? WHERE id = ?").run(message, id);
      const fails = row.fails + 1;
      this.db.prepare('UPDATE agent_mailboxes SET fails = ?, last_error = ?, auto = CASE WHEN ? >= ? THEN 0 ELSE auto END WHERE id = ?').run(fails, message, fails, MAX_FAILS, boxId);
      if (fails >= MAX_FAILS) this.note(`автоотправка (${label}) остановлена: ${MAX_FAILS} сбоя подряд (${message})`);
      const auth = /\b535\b|auth|login|credentials/i.test(message);
      this.ctx.health.fail(`mail.${boxId}`, `отправка писем · ${label}`, {
        error: `${auth ? 'ящик не пускает: ' : ''}${message}`.slice(0, 200),
        hint: auth
          ? 'проверь пароль ящика: Офис → Почта (у Outlook нужен пароль приложения, у Interia — включённый доступ для программ)'
          : fails >= MAX_FAILS ? `автоотправка выключена после ${MAX_FAILS} сбоев: Офис → Почта → проверить соединение` : 'письмо осталось в очереди со статусом «не ушло»',
      });
      throw new DeskError('INTERNAL', `не отправилось: ${message}`);
    }
    this.db.prepare("UPDATE agent_outbox SET status = 'sent', sent_at = ?, error = '', mailbox = ? WHERE id = ?").run(this.now(), boxId, id);
    this.db.prepare("UPDATE agent_mailboxes SET fails = 0, last_error = '' WHERE id = ?").run(boxId);
    this.ctx.health.ok(`mail.${boxId}`, `отправка писем · ${label}`);
    try {
      leads.markSent(lead.id, 'initial', null, null);
    } catch (e) {
      this.ctx.log.warn('outbox: the letter went but the lead could not be marked', e);
    }
    const writer = this.writerId(boxId);
    if (writer !== null) this.svc.addXp(writer, XP_EVENTS.sent, `письмо отправлено: ${lead.name}`, `sent:${id}`);
    this.closeTask(id);
    void byHand;
    return this.items();
  }

  /** Real results of the world, a day or a week after the letter: an answer, a call and a deal add experience to the writer; a dead address takes some. Each event once. */
  awardOutcomes(): number {
    let n = 0;
    const rows = this.db
      .prepare("SELECT o.id, o.region, o.mailbox, o.lead_id, o.subject, o.body, l.name, l.status, l.email_state AS emailState FROM agent_outbox o JOIN leads l ON l.id = o.lead_id WHERE o.status = 'sent'")
      .all() as { id: number; region: Region; mailbox: string | null; lead_id: number; subject: string; body: string; name: string; status: string; emailState: string }[];
    for (const r of rows) {
      // the writer of the mailbox the letter went from gets the world's answer
      const writer = this.writerId(asMailbox(r.mailbox) ?? r.region);
      if (writer === null) continue;
      const before = (this.db.prepare('SELECT COUNT(*) AS n FROM agent_xp WHERE agent_id = ?').get(writer) as { n: number }).n;
      if (['replied', 'call', 'won'].includes(r.status)) {
        this.svc.addXp(writer, XP_EVENTS.replied, `ответил: ${r.name}`, `replied:${r.lead_id}`);
        this.learnFromReply(writer, r);
      }
      if (['call', 'won'].includes(r.status)) this.svc.addXp(writer, XP_EVENTS.call, `созвон: ${r.name}`, `call:${r.lead_id}`);
      if (r.status === 'won') this.svc.addXp(writer, XP_EVENTS.won, `сделка: ${r.name}`, `won:${r.lead_id}`);
      if (r.emailState === 'bad') this.svc.addXp(writer, XP_EVENTS.bounce, `адрес не существует: ${r.name}`, `bounce:${r.lead_id}`);
      const after = (this.db.prepare('SELECT COUNT(*) AS n FROM agent_xp WHERE agent_id = ?').get(writer) as { n: number }).n;
      n += after - before;
    }
    return n;
  }

  /**
   * The system learns from what worked too, not only from mistakes (13.12): a letter a lead answered becomes one of the
   * writer's «Что получилось хорошо» — its subject, its topic and how it opened — once per lead. Only a real answer
   * counts (a reply, a call, a deal); an auto-reply or a «no» does not. The owner can take it out like any mark.
   */
  private learnFromReply(writer: number, r: { lead_id: number; subject: string; body: string }): void {
    const tag = `[ответ лида #${r.lead_id}]`;
    if (this.db.prepare("SELECT 1 FROM agent_feedback WHERE agent_id = ? AND verdict = 'good' AND note LIKE ?").get(writer, `${tag}%`)) return;
    const opening = r.body.replace(/\s+/g, ' ').trim().slice(0, 220);
    const note = `${tag} лид ответил на письмо «${r.subject}» (тема: ${letterTopic(r.subject)}). Начало: «${opening}${r.body.length > 220 ? '…' : ''}» — этот заход сработал: держи тот же уровень, тон и длину, факты бери у своего лида.`;
    this.db.prepare("INSERT INTO agent_feedback (agent_id, task_id, verdict, note, created_at) VALUES (?, NULL, 'good', ?, ?)").run(writer, note, this.now());
  }

  /**
   * One minute of the autosender, only inside working hours: every mailbox sends its own next letter by itself, at the
   * same time as the others (05.11: two US mailboxes send twice as much in the same hour), each with its own pause between
   * its letters and its own day. Poland works the same way in its own hours.
   */
  async tick(): Promise<number> {
    let sent = 0;
    const now = this.ctx.clock.now();
    this.awardOutcomes();
    this.closeSettled(now);
    if (now.getTime() - (lastDeclineSweep.get(this.ctx) ?? 0) >= 3_600_000) {
      lastDeclineSweep.set(this.ctx, now.getTime());
      const n = this.settleOldDeclines(now);
      if (n) this.ctx.log.info(`outbox: ${n} leads the writers had declined left the queue`);
    }
    for (const region of REGIONS) {
      if (!inWindow(region, now)) continue;
      for (const box of this.rows(region)) {
        if (!box.enabled || !box.verified_at || !box.auto) continue;
        // a computer that cannot read this mailbox's password (it was saved on another one) does not try every minute
        if (!passwordReadable(this.ctx, box.id)) continue;
        const today = this.sentToday(box.id);
        const cap = this.dayOf(box);
        if (today >= cap) continue;
        // the US day is split in two halves for the send-time test: the early half sends at most half the day
        const split = region === 'us';
        const early = split && sendSlotOf(now) === 'early';
        if (early && today >= Math.ceil(cap / 2)) continue;
        const next = (
          split
            ? this.db.prepare("SELECT id FROM agent_outbox WHERE mailbox = ? AND status = 'ready' ORDER BY (lead_id % 2 = ?) DESC, id LIMIT 1").get(box.id, early ? 0 : 1)
            : this.db.prepare("SELECT id FROM agent_outbox WHERE mailbox = ? AND status = 'ready' ORDER BY id LIMIT 1").get(box.id)
        ) as { id: number } | undefined;
        if (!next) continue;
        const last = this.db.prepare("SELECT MAX(sent_at) AS t FROM agent_outbox WHERE mailbox = ? AND status = 'sent'").get(box.id) as { t: string | null };
        if (last.t && now.getTime() - new Date(last.t).getTime() < (MIN_GAP_MIN + (today % 2)) * 60_000) continue;
        try {
          await this.send(next.id, false);
          sent += 1;
        } catch (e) {
          this.ctx.log.warn(`outbox: autosend ${box.id} failed`, e);
        }
      }
    }
    try {
      this.nudge();
    } catch (e) {
      this.ctx.log.warn('outbox: could not pass the turn to the next writer', e);
    }
    return sent;
  }
}
