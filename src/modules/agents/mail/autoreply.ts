/**
 * Automatic replies to our letters. An auto-reply is not an answer: nobody read the letter. It does not close the
 * lead either, it often names the channel the business does read ("please call", "message us on Facebook"), so the
 * lead gets a second channel and a short message that says why we write there (see secondChannelMessage).
 */

export type SecondChannel = 'facebook' | 'instagram' | 'email' | 'phone';

export interface FoundContact {
  channel: SecondChannel;
  value: string;
}

const SUBJECT =
  /\b(?:auto(?:matic|mated)?[ -]?(?:reply|response|responder|antwort)|autoreply|autoresponder|out of (?:the )?office|away from (?:the )?office|on vacation|automatyczna odpowied|odpowied[zź] automatyczna|nieobecno[sś][cć]|abwesenheit|r[ée]ponse automatique)/i;

const BODY = [
  /\bthis is an? auto(?:matic|mated)(?:ally generated)? (?:reply|response|message|e-?mail)/i,
  /\b(?:this|the) (?:inbox|mailbox|e-?mail(?: address)?) is (?:not monitored|unmonitored)/i,
  /\bplease do not reply to this (?:message|e-?mail)/i,
  /\bwiadomo[sś][cć] (?:zosta[lł]a )?wygenerowana automatycznie/i,
  /\bto jest automatyczna odpowied/i,
];

/**
 * From the raw headers: RFC 3834 `Auto-Submitted` (anything but "no"), the common autoresponder headers,
 * and `Precedence: auto_reply`. Bulk mail and lists are left to the subject check.
 */
export function autoHeaders(raw: string): boolean {
  const at = raw.search(/\r?\n\r?\n/);
  const head = (at >= 0 ? raw.slice(0, at) : '').replace(/\r?\n[ \t]+/g, ' ');
  return (
    /^auto-submitted:\s*(?!no\b)\S/im.test(head) ||
    /^x-auto(?:reply|respond|response-suppress)(?:-\w+)?:/im.test(head) ||
    /^precedence:\s*auto[_-]reply/im.test(head)
  );
}

export function isAutoReply(msg: { subject: string; raw?: string; text: string }): boolean {
  if (SUBJECT.test(msg.subject)) return true;
  if (msg.raw && autoHeaders(msg.raw)) return true;
  const own = msg.text.slice(0, 1500);
  return BODY.some((r) => r.test(own));
}

const FB = /\b(?:https?:\/\/)?(?:www\.|m\.)?(?:facebook|fb)\.(?:com|me)\/(?!sharer|share|plugins|tr\b|dialog|login)[A-Za-z0-9.\-_/?=&%]+/gi;
const IG = /\b(?:https?:\/\/)?(?:www\.)?instagram\.com\/(?!p\/|reel\/|explore\/)[A-Za-z0-9._]+\/?/gi;
const MAIL = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
// phone numbers with at least 9 digits, US and Polish forms (206.555.0157, (206) 555-0157, +48 600 100 200)
const PHONE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3}[\s.-]?\d{3,4}\b/g;

const tidyUrl = (u: string): string => {
  const s = u.replace(/[).,;:!?]+$/, '');
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
};

/** Every other way to reach the business named in the text, in the order found, without duplicates. */
export function contactsIn(text: string, own: { emails?: string[] } = {}): FoundContact[] {
  const out: FoundContact[] = [];
  const seen = new Set<string>();
  const add = (channel: SecondChannel, value: string) => {
    const key = `${channel}:${value.toLowerCase().replace(/\/+$/, '')}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ channel, value });
  };
  for (const m of text.match(FB) ?? []) add('facebook', tidyUrl(m));
  for (const m of text.match(IG) ?? []) add('instagram', tidyUrl(m));
  const mine = new Set((own.emails ?? []).map((e) => e.toLowerCase()));
  for (const m of text.match(MAIL) ?? []) {
    const e = m.toLowerCase();
    if (!mine.has(e) && !/noreply|no-reply|donotreply|mailer-daemon|postmaster/.test(e)) add('email', e);
  }
  for (const m of text.match(PHONE) ?? []) if (m.replace(/\D/g, '').length >= 9) add('phone', m.trim());
  return out;
}

/**
 * The channel we can write to ourselves, best first. A phone is kept in the notes but never picked:
 * calls are not something the app can prepare (and the owner does not make cold calls abroad).
 */
export function pickSecond(found: FoundContact[]): FoundContact | null {
  for (const ch of ['facebook', 'instagram', 'email'] as const) {
    const hit = found.find((f) => f.channel === ch);
    if (hit) return hit;
  }
  return null;
}

/**
 * The message for the second channel. It says first that this is the same offer: we wrote by e-mail, got an
 * automatic reply, so we write here. Short, one thing to answer, no pressure, same signature as the letters.
 */
export function secondChannelMessage(input: { language: 'en' | 'pl' | 'ru'; name: string; channel: SecondChannel; offer: string; sentOn: string | null }): string {
  const offer = input.offer.trim().replace(/\s+/g, ' ');
  const where = input.channel === 'email' ? '' : input.channel === 'facebook' ? ' on Facebook' : ' on Instagram';
  if (input.language === 'pl') {
    const gdzie = input.channel === 'email' ? 'na ten adres' : input.channel === 'facebook' ? 'na Facebooku' : 'na Instagramie';
    return [
      'Dzień dobry!',
      // neutral form on purpose: the account's texts carry no grammatical gender
      `Na mój e-mail${input.sentOn ? ` z ${input.sentOn}` : ''} przyszła automatyczna odpowiedź, więc piszę ${gdzie}.`,
      offer ? `W skrócie: ${offer}` : '',
      'Jeśli to ciekawe, wystarczy odpisać tutaj, prześlę szczegóły.',
      'Lulu',
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  return [
    'Hi!',
    `I emailed you${input.sentOn ? ` on ${input.sentOn}` : ''} and got an automatic reply, so I'm writing here${where} instead.`,
    offer ? `Short version: ${offer}` : '',
    "If it sounds useful, just reply here and I'll send the details.",
    'Lulu',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * One line of the offer from the letter we sent: the sentence that makes it ("I can …", "Mogę …"), else the one
 * with the price, else the subject. Signature, links and the opt-out line are never the offer.
 */
export function offerLine(subject: string, body: string): string {
  const sentences = body
    .replace(/\r/g, '')
    .split(/\n{2,}/)
    .filter((p) => !/^(?:lulu\b|https?:\/\/|ul\.|if you'd rather|je[sś]li nie chc)/i.test(p.trim()))
    .join(' ')
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.replace(/\s+/g, ' ').replace(/^(?:hi|hello|hey|dear|dzie[nń] dobry|witam)\b[^,.!]{0,30}[,.!]\s*/i, '').trim())
    .filter((x) => x.length > 20 && !/https?:\/\//.test(x));
  const pick =
    sentences.find((x) => /\b(?:I can|I could|I'd|I would|mog[eę]|m[oó]g[lł]?by[mś]?)(?![\wÀ-ɏ])/i.test(x)) ??
    sentences.find((x) => /[$€]|\bz[lł](?![\wÀ-ɏ])|\bPLN\b/i.test(x));
  if (pick) return pick.length > 220 ? `${pick.slice(0, 217).trimEnd()}…` : pick;
  return subject.replace(/^re:\s*/i, '').trim();
}
