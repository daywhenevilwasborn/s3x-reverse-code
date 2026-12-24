/**
 * What a letter's writer is given about one lead after its site check: the ready first sentence and subject, the offer
 * with its price, the second finding, the moment, the voice. One builder for the work (run/recipes.ts) and for the
 * agents' exam (habitat/agent-exam.ts): the exam kept its own copy of these lines, the work moved on (17.12, the code
 * writes the fact and the subject), and on 20.12 the exam asked for a letter nobody writes any more and gave both sides 0.
 */
import type { FixPrices } from '@shared/settings';
import { alsoFact, domainOf, letterFact, type FactInput, type LetterFact } from './letter-facts';
import { type FixOffer, fixOffers, isOrderingNiche } from '@shared/fix-offers';
import { momentFor, voiceFor } from './letter-style';

export interface BriefInput {
  leadId: number;
  niche: string;
  /** the address the check ended at */
  address: string;
  lang: 'en' | 'pl';
  problems: readonly string[];
  builder: string | null;
  seen?: Partial<Record<string, string>>;
  speed?: FactInput['speed'];
  field?: FactInput['field'];
  certKind?: FactInput['certKind'];
  prices: FixPrices;
  /** the last letters' texts and the voices of this batch: the next letter does not sound like them */
  recent: readonly string[];
}

export interface LetterBrief {
  offer: FixOffer | undefined;
  /** the problem the letter is about: the offer's, else the one a site cannot be fixed from; none = nothing to offer */
  main: string | undefined;
  /** the subject and the first sentence made by code (US only) */
  ready: LetterFact | null;
  /** the lines of the lead's block up to the examples of decided letters */
  facts: string;
  /** the last line: the phrases to take word for word; '' for a Polish letter */
  voice: string;
  /** what this letter will sound like, for `recent` of the next one; '' for a Polish letter */
  said: string;
}

/** On a site builder the speed and the template's old software are the platform's: we cannot fix them, so never offer them. */
export const platformProblem = (builder: string | null, problem: string): boolean => !!builder && (problem === 'slow' || problem === 'field_slow' || problem === 'outdated_cms');

/** The faults a new site is offered for; any other fault without a price is nothing to write about. */
const BEYOND_REPAIR = ['unreachable', 'parked', 'flash', 'legacy'] as const;

export function letterBrief(i: BriefInput): LetterBrief {
  const us = i.lang === 'en';
  const ordering = isOrderingNiche(i.niche);
  const offers = fixOffers(
    i.problems.filter((p) => !platformProblem(i.builder, p)),
    us ? 'us' : 'pl',
    i.niche,
    i.prices,
  );
  const offer = offers[0];
  const main = offer?.problem ?? BEYOND_REPAIR.find((p) => i.problems.includes(p));
  const seenOf = (p: string): string | undefined => i.seen?.[p];
  const more = offers.slice(1, 3).map((o) => (us ? alsoFact(o.problem, seenOf(o.problem), o.also) : o.also));
  const seen = main ? seenOf(main) : undefined;
  const ready =
    us && main
      ? letterFact({
          problem: main,
          domain: domainOf(i.address),
          ordering,
          salt: i.leadId,
          ...(seen ? { seen } : {}),
          ...(i.speed ? { speed: i.speed } : {}),
          ...(i.field ? { field: i.field } : {}),
          ...(i.certKind ? { certKind: i.certKind } : {}),
        })
      : null;
  const v = us ? voiceFor(i.leadId, [...i.recent], more.length > 0 && !!offer) : null;
  // the speed offer in other words each time, the same meaning and price
  const what = offer && v && offer.problem === 'slow' ? v.slow : (ready?.what ?? offer?.what);

  let facts = ready ? `\nФАКТ (первое предложение письма, дословно): ${ready.fact}\nТЕМА (дословно): ${ready.subject}` : '';
  facts += offer
    ? `\nПРЕДЛОЖЕНИЕ (путь А, цена из прайса, менять нельзя): ${what} — ${offer.price}`
    : '\nПРЕДЛОЖЕНИЕ: починки из прайса нет → путь Б (простой сайт одной фразой + короткий вопрос, без цены и без обещания превью)';
  if (offer && more.length) facts += `\nЕЩЁ ЗАМЕТИЛА (одной фразой, без цен): ${more.join('; ')}`;
  const quote = offer && seenOf(offer.problem);
  if (quote && !ready) facts += `\nЧТО ВИДНО (цитируй в факте дословно, в кавычках): ${quote}`;
  const moment = us && main ? momentFor(main, ordering, i.leadId, i.niche) : null;
  if (moment) facts += `\nМОМЕНТ (идея, перескажи под дело этого бизнеса): ${moment}`;
  return {
    offer,
    main,
    ready,
    facts,
    voice: v ? `\nГОЛОС (бери дословно): представление после факта «${v.open}»${offer ? `; строка про новый сайт «${v.refresh}»` : ''}; вопрос в конце «${v.ask}»` : '',
    said: v ? `${v.open} ${v.refresh} ${v.ask} ${what ?? ''}` : '',
  };
}
