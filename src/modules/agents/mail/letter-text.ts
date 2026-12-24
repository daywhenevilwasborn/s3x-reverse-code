import { activityOf, AD_CLAIM, CLAIM_SAY, claimEvidence, quoteOf, type SiteProblem, type SiteSignals, supports, whyNotWrite } from '@modules/leads/api';
import { splitDrafts } from './letter-style';

// The text of a letter: tidying a model's draft, the portfolio line and the tag, the checks that flag it for a human,
// and reading a writer's batch of drafts and declines.

/**
 * Every letter shows our work: if the writer left the portfolio out, one line goes before the closing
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
 * The portfolio link of a letter carries the lead, so the writers learn faster: 84 letters with 0 replies
 * gave the writers nothing to learn from, a visit from a letter is a signal long before a reply. The site keeps ?src=
 * (portfolio-v2 visits.ts), REVERSE ties `l<lead id>` back to the lead (portfolio matchOf).
 */
export function withTag(body: string, leadId: number): string {
  return body.replace(/(?:https?:\/\/)?madetobetouched\.pages\.dev\/?(?![\w?/-])/, `https://madetobetouched.pages.dev/?src=l${leadId}`);
}

/** The portfolio address in any spelling a letter has had (bare, https, with the lead tag ?src=l123). */
const PORTFOLIO_URL = String.raw`(?:https?:\/\/)?madetobetouched\.pages\.dev(?:\/(?:\?src=[\w-]+)?)?`;

/**
 * A US letter without the portfolio link (a test in the owner's Gmail: the same letter from studio@ went to Spam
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

/** A subject as a person writes it: no quotes or markdown around it, the first letter capital («abbott's tattoos …»). */
export function tidySubject(subject: string): string {
  let s = subject.replace(/^[\s*«»“”]+|[\s*«»“”]+$/g, '').replace(/\s+/g, ' ');
  // quotes around the whole subject go; a quote the subject itself opened stays closed («shows "Not secure» lost its end)
  if (/^["'].*["']$/.test(s) && (s.match(/"/g) ?? []).length === 2) s = s.slice(1, -1);
  else if (((s.match(/"/g) ?? []).length) % 2 === 1) s = s.startsWith('"') ? s.slice(1) : s.endsWith('"') ? s.slice(0, -1) : `${s}"`;
  s = s.trim();
  // a domain stays as it is written («Glossworks.com on a phone» reads like a machine); a word gets its capital
  if (!s || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/.test(s)) return s;
  return s[0]!.toUpperCase() + s.slice(1);
}

/** An English letter without long dashes: «… — $129» → «…, for $129», any other « — » → «, »; «themselves for $129» → «themselves, for $129». */
export function usDashes(text: string): string {
  return text.replace(/,?\s*[—–]\s*(?=\$\d)/g, ', for ').replace(/\s*—\s*/g, ', ').replace(/for for \$/g, 'for $').replace(/([a-z]) for \$(\d)/g, '$1, for $$$2');
}

/**
 * A draft as the model returned it, made a letter: the footer, which comes back on one line with slashes, goes on
 * separate lines as in a real letter; lists and reports that landed around the text are cut off.
 */
export function tidyBody(text: string): string {
  return text
    .replace(/(Lulu, madetobetouched) \/ (https:\/\/madetobetouched\.pages\.dev) \/ (ul\. Przykładowa 1, 00-001 Wrocław, Poland) \/ (If you'd rather not hear from me, reply "no" and I won't write again\.)/g, '$1\n$2\n$3\n\n$4')
    // the recipe's own list of skipped leads («Пропущено без письма:») can land between the text and the footer
    // and the runner's «Пропущены: #id — движок вернул пустой ответ» (landed inside a held letter)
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
  // the deeper check reads the inner pages and says so in the notes («записи/заказа нет: смотрел главную и …»);
  // only a lead looked at the old way, home page only, still needs the reviewer's own look at the site
  if (problems.includes('no_booking') && !/записи\/заказа нет: смотрел главную/.test(notes)) out.push('ПРОВЕРИТЬ НА САЙТЕ: правда ли нет записи/заказа (магазин или запись может быть на внешней платформе)');
  return out;
}

/** whyNotWrite for a lead's url and its screen_detail JSON (the queue's own filter, asked again when the draft comes). */
export function notWorthWhy(url: string, screenDetail: string, name = ''): string | null {
  let d: { problems?: string[]; signals?: SiteSignals } = {};
  try {
    d = JSON.parse(screenDetail || '{}') as typeof d;
  } catch {
    d = {};
  }
  if (!url) return null;
  return whyNotWrite(url, d.problems ?? [], activityOf(d.signals).score, 'en', name);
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
  // the same reading of the letter as the last look before sending (leads/presend.ts), every fact the letter
  // states, each remark with the sentence it stands on. Until then three patterns of their own read three facts here,
  // and one took «an image … doesn't load» for «the site is down»: six honest letters were taken off for it.
  if (Array.isArray(d.problems)) {
    const problems = d.problems;
    const down = problems.includes('unreachable') || problems.includes('parked');
    for (const { claim, sentence } of claimEvidence(text)) {
      if (claim === 'slow') continue; // measured before sending, not looked up
      if (claim === 'field_slow') {
        // Google's real-visitor numbers: asked of Google again before sending; here only that the check had them
        if (!problems.includes('field_slow')) out.push(`ЛОЖЬ: письмо говорит «${CLAIM_SAY[claim]}», а у Google таких данных об этом сайте нет${quoteOf(sentence)}`);
        continue;
      }
      if (claim === 'unreachable') {
        if (d.reachable === true && !down) out.push(`ЛОЖЬ: письмо говорит, что сайт не открывается, а проверка его открыла${quoteOf(sentence)}`);
        continue;
      }
      if (!supports(claim, problems)) out.push(`ЛОЖЬ: письмо говорит «${CLAIM_SAY[claim]}», а проверка сайта этого не нашла${quoteOf(sentence)}`);
    }
  }
  const ad = AD_CLAIM.exec(text);
  if (ad) out.push(`НЕ ДОКАЗАНО: письмо говорит про их рекламу («${ad[0]}»), а идёт ли она сейчас, никто не проверял`);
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
 * What a writer said about a lead it wrote NO letter for. The model judges the lead before writing: «Пропущены:
 * #2181 — сайт не живой…», «⚠ проверить: сайт ведёт на …», «Письмо не написано. …». Nothing kept that judgment: the lead
 * stayed «queued» and strong, the finder counted it as stock and slept (25 of the 30 queued US leads, no search
 * since), and a week later the writer spent another model call to say the same. A writer's decline is read only from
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
