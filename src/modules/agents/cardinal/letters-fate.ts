import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { offersPicture } from '../mail/picture-ask';
import { sendSlotOf, US_LATE_FROM } from '../mail/send-window';

export type LetterOutcome = 'reply' | 'optout' | 'autoreply' | 'bounce' | 'silent';
export interface QualityLetters {
  sent: number;
  /** letters released and waiting for the mailbox's hours */
  queued: number;
  lastSentAt: string | null;
  outcomes: Record<LetterOutcome, number>;
  /** by what the letter was about (its subject): which kind of problem gets answers */
  topics: { topic: string; sent: number; answered: number }[];
  /** the two tests: the hour it went (the lead's id is the coin) and whether it named a price */
  variants: { axis: string; label: string; sent: number; answered: number }[];
}

/** What a letter was about, from its subject (the writers name the problem there: «… on a phone», «Security warning on …»). */
export function letterTopic(subject: string): string {
  const s = subject.toLowerCase();
  if (/on a phone|mobile/.test(s)) return 'сайт на телефоне';
  if (/security|certificate|ssl/.test(s)) return 'предупреждение безопасности';
  if (/placeholder|homepage text|template|lorem/.test(s)) return 'текст шаблона';
  if (/booking|book|appointment|trial|class/.test(s)) return 'запись онлайн';
  if (/photo|image|picture/.test(s)) return 'картинки не грузятся';
  if (/page|link/.test(s)) return 'битая страница или ссылка';
  return 'другое';
}

/**
 * The fate of every letter sent, from what the reply reader marked on its lead (inbox.ts): an answer, a «no», an
 * auto-reply, a bounce, or nothing yet. Read from the leads, so a lead written to twice counts once per letter.
 */
export function lettersOf(db: Db): QualityLetters {
  const outcomes: Record<LetterOutcome, number> = { reply: 0, optout: 0, autoreply: 0, bounce: 0, silent: 0 };
  const none: QualityLetters = { sent: 0, queued: 0, lastSentAt: null, outcomes, topics: [], variants: [] };
  if (!hasTable(db, 'agent_outbox') || !hasTable(db, 'leads')) return none;
  const rows = db
    .prepare(
      `SELECT o.subject, o.body, o.region, o.sent_at AS sentAt, l.status, l.do_not_contact AS dnc, l.auto_reply_at AS auto, l.notes
       FROM agent_outbox o LEFT JOIN leads l ON l.id = o.lead_id WHERE o.status = 'sent' ORDER BY o.sent_at`,
    )
    .all() as { subject: string; body: string; region: string; sentAt: string | null; status: string | null; dnc: number | null; auto: string | null; notes: string | null }[];
  const topics = new Map<string, { sent: number; answered: number }>();
  const variants = new Map<string, { axis: string; label: string; sent: number; answered: number }>();
  const tally = (axis: string, label: string, answered: boolean): void => {
    const k = `${axis}|${label}`;
    const v = variants.get(k) ?? { axis, label, sent: 0, answered: 0 };
    v.sent++;
    if (answered) v.answered++;
    variants.set(k, v);
  };
  for (const r of rows) {
    const notes = r.notes ?? '';
    const out: LetterOutcome =
      r.status === 'replied' || r.status === 'call' || r.status === 'won'
        ? 'reply'
        : /ответил «no»/.test(notes)
          ? 'optout'
          : /письмо вернулось/.test(notes)
            ? 'bounce'
            : r.auto
              ? 'autoreply'
              : 'silent';
    outcomes[out]++;
    const t = letterTopic(r.subject);
    const x = topics.get(t) ?? { sent: 0, answered: 0 };
    x.sent++;
    if (out === 'reply' || out === 'optout') x.answered++;
    topics.set(t, x);
    if (r.region === 'us') {
      const answered = out === 'reply' || out === 'optout';
      tally('вопрос', offersPicture(r.body) ? 'прислать снимок' : 'починить', answered);
      tally('цена', /\$\s?\d/.test(r.body) ? 'с ценой починки' : 'без цены, вопрос', answered);
      if (r.sentAt) tally('время', sendSlotOf(new Date(r.sentAt)) === 'early' ? `до ${US_LATE_FROM}:00 по Варшаве (утро в США)` : `после ${US_LATE_FROM}:00 по Варшаве (день в США)`, answered);
    }
  }
  const queued = (db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE status = 'ready'").get() as { n: number }).n;
  return {
    sent: rows.length,
    queued,
    lastSentAt: rows.length ? rows[rows.length - 1]!.sentAt : null,
    outcomes,
    topics: [...topics.entries()].map(([topic, v]) => ({ topic, ...v })).sort((a, b) => b.sent - a.sent),
    variants: [...variants.values()].sort((a, b) => a.axis.localeCompare(b.axis) || b.sent - a.sent),
  };
}
