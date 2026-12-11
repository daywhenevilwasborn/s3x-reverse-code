/**
 * Decided letters as cases for the next letter of the same kind (11.12, «Живое обучение», days 3–7: the next similar
 * task gets 1–3 similar cases by force, not «if the agent looks for them» — agents who must find lessons themselves
 * rediscover the same lessons). A case is a letter about the same main problem, the same trade first: one taken off at
 * review with its written reason («ЛОЖЬ…», «страшилка про дыры…», «нет записи у школы единоборств…»), and one that
 * went out. Code picks them, no model: what a reviewer said in one line is the strongest signal the office has.
 *
 * The letter's own words are shown only as its opening sentence, with every site address replaced, so that nothing of
 * another lead's facts can travel into this lead's letter (the writers mixed leads up before: see factFlags).
 */
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { truncate } from '@shared/text';
import { CLAIM_SAY, claimsOf, claimsSiteDown, type Claim } from '../leads/presend';
import { LETTER_TAKEN_APART } from '../habitat/keys';
import { reviewerTookOff } from './check-audit';

export interface Precedent {
  id: number;
  verdict: 'sent' | 'skipped';
  /** the first word of the lead's trade: «dentist», «tattoo», «fitness» */
  trade: string;
  claim: Claim;
  opening: string;
  /** the reviewer's line for a letter taken off */
  reason: string;
}

/** a reviewer's written reason: Llivel's, the Eye's, the owner's, a correction; not the system's own skip notes */
// (no \b after a Cyrillic word: in a JS regex it never matches there, and every «снято …» was left out)
const REVIEWED = /^(?:снято|Глаз|Lelouch|\[правка)(?=[\s:,.(\]]|$)/i;
const STALE_DOWN = /сайт не открывается, а проверка его открыла/;
/** the trade of a niche: its first word of three letters or more */
export const tradeOf = (niche: string): string => /[a-zа-яё]{3,}/i.exec(niche ?? '')?.[0]?.toLowerCase() ?? '';
/** what a site check calls a problem, as a letter's claim */
export const claimOfProblem = (problem: string): Claim | null => {
  const p = problem === 'legacy' ? 'no_mobile' : problem === 'parked' ? 'unreachable' : problem;
  return p in CLAIM_SAY ? (p as Claim) : null;
};

/** a site address (any host name, not a file name such as «logo.svg» or «image-asset.jpeg») */
const ADDRESS = /\b(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?!(?:png|jpe?g|gif|svg|webp|avif|mp4|pdf|js|css|php|html?|txt)\b)[a-z]{2,12}\b(?:\/[^\s"'»)]*)?/gi;

/** The sentence that states the letter's fact, and that fact: the first sentence after the greeting that claims one. */
export function openingOf(body: string): { claim: Claim; sentence: string } | null {
  const text = body.split(/\n\s*\n(?=Lulu(?:\s*[,·]\s*madetobetouched|[ \t]*(?:\n|$))|Pozdrawiam|—\s*Lulu)/)[0] ?? body;
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim())) {
    if (!sentence || /^(?:hi|hello|dzień dobry)\b[^.!?]{0,30}[,!]?$/i.test(sentence)) continue;
    const claim = claimsOf(sentence)[0];
    if (claim) return { claim, sentence };
  }
  return null;
}

/** Every reviewed letter of the region with the fact it opened with, newest first. */
export function decidedLetters(db: Db, region: 'us' | 'pl'): Precedent[] {
  const rows = db
    .prepare(
      `SELECT o.id, o.status, o.body, o.error, coalesce(l.niche, '') AS niche FROM agent_outbox o LEFT JOIN leads l ON l.id = o.lead_id
       WHERE o.region = ? AND (o.status = 'sent' OR (o.status = 'skipped' AND o.error <> '')) AND o.issues NOT LIKE '%[учебный]%'
       ORDER BY o.id DESC LIMIT 400`,
    )
    .all(region) as { id: number; status: 'sent' | 'skipped'; body: string; error: string; niche: string }[];
  const out: Precedent[] = [];
  for (const r of rows) {
    if (r.status === 'skipped' && !REVIEWED.test(r.error.trim())) continue;
    // a reason that cited a check remark the check itself no longer makes (11.12: «ЛОЖЬ: … сайт не открывается» on letters
    // about a broken image) would teach the writer the wrong lesson
    if (r.status === 'skipped' && STALE_DOWN.test(r.error) && !claimsSiteDown(r.body)) continue;
    const open = openingOf(r.body);
    if (!open) continue;
    out.push({
      id: r.id,
      verdict: r.status,
      trade: tradeOf(r.niche),
      claim: open.claim,
      opening: truncate(open.sentence.replace(ADDRESS, '<их сайт>'), 180),
      reason: r.status === 'skipped' ? truncate(r.error.replace(/^снято\s+\S+(?:\s+\d{2}\.\d{2})?(?:\s*\([^)]*\))?\s*:\s*/i, '').replace(ADDRESS, '<их сайт>').trim(), 200) : '',
    });
  }
  return out;
}

/** Up to two letters taken off and one that went out, about the same problem; the same trade first, then the newest. */
export function pickPrecedents(all: Precedent[], problem: string, niche: string, max = { skipped: 2, sent: 1 }): Precedent[] {
  const claim = claimOfProblem(problem);
  if (!claim) return [];
  const trade = tradeOf(niche);
  const same = all.filter((p) => p.claim === claim);
  const ranked = [...same.filter((p) => trade && p.trade === trade), ...same.filter((p) => !trade || p.trade !== trade)];
  return [...ranked.filter((p) => p.verdict === 'skipped').slice(0, max.skipped), ...ranked.filter((p) => p.verdict === 'sent').slice(0, max.sent)];
}

/** The cases as lines of the lead's evidence for the writer. */
export function precedentsText(list: Precedent[]): string {
  if (!list.length) return '';
  const lines = list.map((p) =>
    p.verdict === 'skipped'
      ? `— СНЯТО при проверке (#${p.id}${p.trade ? `, ${p.trade}` : ''}): письмо начиналось «${p.opening}» → причина: ${p.reason}`
      : `— УШЛО (#${p.id}${p.trade ? `, ${p.trade}` : ''}): начиналось «${p.opening}»`,
  );
  return `\nПОХОЖИЕ РЕШЕНИЯ (письма другим лидам о той же проблеме; это ДРУГИЕ сайты — их факты, названия и файлы не переноси; не повторяй того, за что сняли):\n${lines.join('\n')}`;
}

export interface EffectSide {
  /** letters drafted */
  letters: number;
  /** of them decided by a person: sent or released over a remark, or taken off by a reviewer */
  decided: number;
  /** of the decided, accepted */
  accepted: number;
  /** letters a check took apart («ЛОЖЬ», «не стоит письма», «перед отправкой: …»…) */
  caught: number;
}

/**
 * Whether the similar decisions shown to the writers help (11.12, the measure of «Живое обучение»: accepted letters
 * ≥55 %, «ЛОЖЬ» and «не стоит письма» halved). Letters since `since`, split by whether the writer saw similar decisions
 * for that lead (the «похожие решения для …» line in its task's log) — the rest are the baseline.
 */
export function precedentsEffect(db: Db, since: string): { with: EffectSide; without: EffectSide } {
  const side = (): EffectSide => ({ letters: 0, decided: 0, accepted: 0, caught: 0 });
  const out = { with: side(), without: side() };
  if (!hasTable(db, 'agent_outbox') || !hasTable(db, 'leads') || !hasTable(db, 'agent_tasks')) return out;
  const rows = db
    .prepare(
      `SELECT o.status, o.issues, o.error, o.overridden,
              COALESCE(instr(t.log, 'похожие решения для ' || l.name || ':'), 0) > 0 AS shown
       FROM agent_outbox o JOIN leads l ON l.id = o.lead_id LEFT JOIN agent_tasks t ON t.id = o.task_id
       WHERE o.created_at >= ? AND o.issues NOT LIKE '%[учебный]%'`,
    )
    .all(since) as { status: string; issues: string; error: string; overridden: string; shown: number }[];
  for (const r of rows) {
    const s = r.shown ? out.with : out.without;
    s.letters += 1;
    if (LETTER_TAKEN_APART.test(r.issues) || LETTER_TAKEN_APART.test(r.overridden)) s.caught += 1;
    if (r.status === 'sent' || (r.status === 'ready' && r.overridden !== '')) {
      s.decided += 1;
      s.accepted += 1;
    } else if (r.status === 'skipped' && reviewerTookOff(r.error)) s.decided += 1;
  }
  return out;
}
