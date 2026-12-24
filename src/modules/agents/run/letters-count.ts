import type { Db } from '@main/db/connection';
import { lettersOf } from '../cardinal/letters-fate';
import { placementLines, placementsOf } from '../mail/placement';

/**
 * What the letters already sent can tell, and what they cannot (24.12). The Analyst had one recipe, «numbers of the
 * week», and gave it to every question a goal asked him. Code only: the counts, the odds of a zero, and groups with a mark on those too small to mean anything.
 */

/** The chance of not one answer to n letters when each is answered with this chance. */
export const zeroOdds = (n: number, rate: number): number => (1 - rate) ** n;

/** After n letters without an answer the true rate is below this, 95 times of 100. */
export const rateCeiling = (n: number): number => (n > 0 ? 1 - 0.05 ** (1 / n) : 1);

/** a mailbox shared by the whole firm, against a person's own */
const SHARED_BOX = /^(?:info|contact|hello|hi|office|sales|support|admin|team|mail|frontdesk|reception|booking|bookings|service|enquiries|inquiries)@/i;

const pct = (x: number): string => `${x < 0.0995 ? (x * 100).toFixed(1).replace('.', ',') : Math.round(x * 100)} %`;

interface Sent {
  to: string;
  body: string;
  box: string;
  status: string | null;
  sentAt: string | null;
}

/** The rates a zero is measured against: guesses, named as such in the report. */
const RATES = [0.01, 0.02, 0.03] as const;

export function lettersCount(db: Db): string {
  const all = lettersOf(db);
  if (!all.sent) return '**Разбор писем**\n\n- отправленных писем нет: считать нечего';
  const rows = db
    .prepare("SELECT o.to_addr AS 'to', o.body, COALESCE(o.mailbox, o.region) AS box, l.status, o.sent_at AS sentAt FROM agent_outbox o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.status = 'sent' ORDER BY o.sent_at")
    .all() as Sent[];
  const o = all.outcomes;
  const reached = all.sent - o.bounce;
  const human = o.reply + o.optout;
  const seen = placementLines(placementsOf(db));
  const day = (iso: string | null | undefined): string => iso?.slice(0, 10) ?? '?';
  const groups = (title: string, of: (r: Sent) => string): string[] => {
    const by = new Map<string, { n: number; answered: number }>();
    for (const r of rows) {
      const g = by.get(of(r)) ?? { n: 0, answered: 0 };
      g.n += 1;
      if (['replied', 'call', 'won'].includes(r.status ?? '')) g.answered += 1;
      by.set(of(r), g);
    }
    return [`${title}:`, ...[...by].sort((a, b) => b[1].n - a[1].n).map(([name, g]) => line(name, g.n, g.answered))];
  };
  // a group says something only when a zero in it would be a rarity at 3 %
  const line = (name: string, n: number, answered: number): string => `- ${name}: ${n} писем, ответов ${answered}${!answered && zeroOdds(n, 0.03) > 0.05 ? ' (мало: ноль тут ничего не доказывает)' : ''}`;
  return [
    '**Разбор писем: только подсчёт, без догадок**',
    ['Что стало с письмами:', `- отправлено ${all.sent}, с ${day(rows[0]?.sentAt)} по ${day(rows.at(-1)?.sentAt)}`, `- живых ответов ${o.reply}, отказов «no» ${o.optout}, автоответов ${o.autoreply}, возвратов ${o.bounce}, тишина ${o.silent}`, `- не вернулось, то есть принято сервером: ${reached}. Входящие это или «Спам», отсюда не видно`].join('\n'),
    human
      ? `Доля живых ответов: ${pct(human / reached)} (${human} из ${reached}).`
      : [
          `Насколько странен ноль на ${reached} писем:`,
          ...RATES.map((r) => `- если бы отвечал ${pct(r)} людей, ноль выпал бы с вероятностью ${pct(zeroOdds(reached, r))}`),
          `- значит, настоящая доля ответов, скорее всего, ниже ${pct(rateCeiling(reached))} (уверенность 95 %)`,
        ].join('\n'),
    groups('По ящику отправителя', (r) => r.box).join('\n'),
    groups('По адресу', (r) => (SHARED_BOX.test(r.to) ? 'общий ящик фирмы (info@, sales@…)' : /@(?:gmail|yahoo|hotmail|outlook|aol|icloud)\./i.test(r.to) ? 'личная почта (gmail и другие)' : 'именной ящик на своём домене')).join('\n'),
    groups('Ссылка в письме', (r) => (/https?:\/\//.test(r.body) ? 'со ссылкой' : 'без ссылки')).join('\n'),
    ['О чём письмо:', ...all.topics.map((t) => line(t.topic, t.sent, t.answered))].join('\n'),
    seen.length
      ? ['Куда попадает письмо (копия настоящего на ящик владельца, уже проверено):', ...seen, '- другие почтовые службы не проверены. Проверку на этих ящиках заново не предлагай: ответ уже есть.'].join('\n')
      : 'Чего данные не покажут: попало ли письмо во «Входящие». Проверить это можно одним способом: послать то же письмо на свои ящики в Gmail, Outlook и Yahoo и посмотреть, в какой оно папке. Это отправка наружу, на неё нужно «да» владельца.',
  ].join('\n\n');
}
