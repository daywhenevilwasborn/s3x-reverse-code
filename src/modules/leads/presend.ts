import type { SiteProblem, SiteReport, SiteSpeed } from './site-check';

/**
 * The last look before a letter goes (14.11). A letter waits in the queue for days, and in that time a site can change:
 * on 14.11 two of ten queued US letters were wrong — one domain had become a slot-casino page, one barber had Square
 * booking that the first check missed. So right before sending, the site is read again and every fact the letter states
 * is checked against what the page shows now. A letter whose fact no longer holds is not sent: it is held with the reason.
 */

/** A fact a letter states about the site, as the site check names it. */
export type Claim = 'cert' | 'no_https' | 'raw_code' | 'placeholder' | 'broken_media' | 'broken_links' | 'no_booking' | 'slow' | 'no_mobile' | 'dated' | 'no_tel' | 'unreachable' | 'flash' | 'outdated_cms';

const CLAIMS: [Claim, RegExp][] = [
  ['cert', /certificate|security warning|certyfikat/i],
  ['no_https', /without HTTPS|bez HTTPS|„?Niezabezpieczona|\bnot secure\b/i],
  ['raw_code', /code (?:shows|showing) (?:up )?as (?:plain )?text|as plain text|stray code|leftover (?:website |site )?code|piece of (?:website )?code|kawałek kodu|kod widoczny/i],
  ['placeholder', /template text|\bplaceholder\b(?!_)|lorem ipsum|(?:filler|dummy|sample) text|leftover (?:template )?text|tekst (?:z szablonu|zastępczy|przykładowy)/i],
  ['broken_media', /images? (?:on [^!?\n]{0,40}?)?(?:do ?n[o']t|does ?n[o']t|don'?t|fail to) (?:load|show)|broken images?|empty boxes|obrazki? (?:się )?nie (?:ładują|wyświetlają)/i],
  ['broken_links', /Page not found|broken links?|dead end|links? [^.!?\n]{0,40}(?:lead|go)s? to (?:an? )?(?:error|404)|błąd 404|nie działają linki/i],
  [
    'no_booking',
    // only as something missing: «I can set up online booking» and «your online booking button» are the offer, not a fact (11.12, #172)
    /(?:no|couldn'?t find (?:a|any)|could not find (?:a|any)|did not find (?:a|any)|didn'?t find (?:a|any)|without (?:a|any)) (?:way|option|button|place)[^.!?\n]{0,40}\b(?:book|order|reserve|schedule)|(?:could ?n[o']t|can'?t|cannot|did ?n[o']t) (?:find )?(?:any |an? )?(?:online )?(?:booking|ordering|reservations?)\b|\bno (?:online )?(?:booking|ordering|reservations?)\b|without (?:any )?online (?:booking|ordering)|(?:can'?t|cannot|could ?n[o']t) (?:book|order) (?:a \w+ )?online|brak (?:zapisów|zamówień|rezerwacji) online|nie (?:da się|można) (?:zapisać|zamówić|zarezerwować) online/i,
  ],
  ['slow', /PageSpeed|seconds? to (?:show|load|appear)|takes about [\d.,]+ s|ładuje się [\d.,]+ s|sekund/i],
  // «doesn't fit a phone screen» (11.12: the writers' usual words were not read as a claim at all)
  ['no_mobile', /not (?:set up|built|made) for (?:phones|mobile)|(?:doesn'?t|does not|don'?t) fit (?:a small screen|a phone(?: screen)?|the screen|phones|on phones)|no mobile (?:layout|version)|shrunken desktop|nie mieści się na telefonie|nie jest dostosowana do telefonów/i],
  ['dated', /copyright year|old ©|© ?\d{4}|stary rok w stopce/i],
  ['no_tel', /tap(?:-| )to(?:-| )call|can'?t be tapped|cannot be tapped|nie da się kliknąć/i],
  // every way the writers' check knew to say «the site is down» (11.12: the two readers are one now)
  ['unreachable', /does ?n[o']t load|did ?n[o']t load|won'?t load|isn'?t loading|not loading|can'?t be reached|inaccessible|(?:site|website) (?:is|was|went|goes) down\b|(?:domain )?parking page|parked domain|nie działa|nie otwiera się/i],
  ['flash', /\bFlash\b/],
  // «older versions with publicly known security holes», «an outdated piece of software» (11.12: half the letters said it so)
  ['outdated_cms', /outdated (?:version|software|piece of software)|known (?:security )?holes|security holes|przestarzał|znan(?:e|ymi) luk/i],
];

const NOT_LOADING = /(?:does ?n[o']t|did ?n[o']t|won'?t|is ?n[o']t|not) load|not loading|inaccessible|can'?t be reached|(?:site|website) (?:is|was|went|goes) down\b/i;
/** a part of the page: when it is what does not load, that is a broken image, not a site that is down */
const PAGE_PART =
  /\b(?:images?|photos?|pictures?|logos?|graphics?|icons?|videos?|files?|fonts?|maps?|galler(?:y|ies)|sliders?|banners?|embeds?|widgets?|thumbnails?)\b|\.(?:png|jpe?g|gif|svg|webp|avif|mp4)\b|zdjęci|obraz(?:ek|ki|y)?\b|grafik|plik/i;
const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n+/);

/**
 * What the letter says does not load, sentence by sentence: the site itself, or a part of the page named before «does not
 * load» (11.12: «an image on the paxtonshop2.com homepage doesn't load» was read as «the site does not load» — the writers'
 * check held six honest letters about a broken image as a lie, and this last look would have held them again).
 */
export function notLoading(text: string): { site: boolean; part: boolean } {
  const out = { site: false, part: false };
  for (const sentence of sentencesOf(text)) {
    const m = NOT_LOADING.exec(sentence);
    if (!m) continue;
    if (PAGE_PART.test(sentence.slice(0, m.index))) out.part = true;
    else out.site = true;
  }
  return out;
}

/** The letter says the site itself does not open. */
export const claimsSiteDown = (text: string): boolean => notLoading(text).site;

/**
 * The letter without its signature, footer and opt-out line: they say nothing about the site. The footer is the signature
 * («Lulu, madetobetouched», «Lulu» alone, «Pozdrawiam»), not any paragraph that starts with the name: on 16.11 «Lulu here,
 * I build…» in the middle of a letter cut off everything after it, and a true template-text letter was held as «no fact».
 */
export const aboveSignature = (body: string): string => body.split(/\n\s*\n(?=Lulu(?:\s*[,·]\s*madetobetouched|[ \t]*(?:\n|$))|Pozdrawiam|—\s*Lulu)/)[0] ?? body;

/** Every fact the letter states, in the order of the list. */
export function claimsOf(body: string): Claim[] {
  const text = aboveSignature(body);
  const loading = notLoading(text);
  return CLAIMS.filter(([claim, re]) => {
    // «the image "blue-model.png" does not load»: a named image between the noun and the verb is still a broken image
    if (claim === 'broken_media') return re.test(text) || loading.part;
    // «doesn't load» about an image is not the site being down; a parking page always is
    if (claim === 'unreachable')
      return sentencesOf(text).some((x) => {
        if (!re.test(x)) return false;
        const l = notLoading(x);
        return l.site || !l.part;
      });
    return re.test(text);
  }).map(([c]) => c);
}

/**
 * Each fact the letter states with the first sentence that states it (11.12). Every check that reads a letter reads it
 * here, and every remark quotes the sentence it stands on: a remark that misread the letter («an image … doesn't load»
 * taken for «the site is down») is then seen at once by whoever reads it, instead of being believed.
 */
export function claimEvidence(body: string): { claim: Claim; sentence: string }[] {
  const sentences = sentencesOf(aboveSignature(body)).map((x) => x.trim()).filter(Boolean);
  return claimsOf(body).map((claim) => ({ claim, sentence: sentences.find((x) => claimsOf(x).includes(claim)) ?? '' }));
}

/** « — «the sentence»» for a remark: one line, short. */
export const quoteOf = (sentence: string): string => {
  const one = sentence.replace(/\s+/g, ' ').trim();
  return one ? ` — «${one.length > 150 ? `${one.slice(0, 149)}…` : one}»` : '';
};

/** Whether what the site check found supports a fact the letter states (speed is measured, not looked up). */
export const supports = (claim: Exclude<Claim, 'slow'>, problems: readonly SiteProblem[]): boolean => HOLDS[claim](problems);

/** The numbers a speed letter quotes: seconds until the main content and the PageSpeed score. */
export function quotedSpeed(body: string): { lcp: number | null; score: number | null } {
  const lcp = body.match(/(?:about|around|nearly|almost|over|ok\.|około|prawie)?\s*([\d]+(?:[.,]\d+)?)\s*(?:seconds|second|sekund|s\b)/i)?.[1];
  const score = body.match(/(\d{1,3})\s*(?:out of|\/|na)\s*100/i)?.[1];
  return { lcp: lcp ? Number(lcp.replace(',', '.')) : null, score: score ? Number(score) : null };
}

const HOLDS: Record<Exclude<Claim, 'slow'>, (p: readonly SiteProblem[]) => boolean> = {
  cert: (p) => p.includes('cert'),
  no_https: (p) => p.includes('no_https') || p.includes('cert'),
  raw_code: (p) => p.includes('raw_code'),
  placeholder: (p) => p.includes('placeholder'),
  broken_media: (p) => p.includes('broken_media'),
  broken_links: (p) => p.includes('broken_links'),
  no_booking: (p) => p.includes('no_booking'),
  no_mobile: (p) => p.includes('no_mobile') || p.includes('legacy'),
  dated: (p) => p.includes('dated'),
  no_tel: (p) => p.includes('no_tel'),
  unreachable: (p) => p.includes('unreachable') || p.includes('parked'),
  flash: (p) => p.includes('flash'),
  outdated_cms: (p) => p.includes('outdated_cms'),
};

export const CLAIM_SAY: Record<Claim, string> = {
  cert: 'проблема с сертификатом',
  no_https: 'нет HTTPS',
  raw_code: 'код виден как текст',
  placeholder: 'текст-заглушка шаблона',
  broken_media: 'не грузятся картинки',
  broken_links: 'ссылки ведут на «Page not found»',
  no_booking: 'нет записи/заказа онлайн',
  slow: 'сайт медленный',
  no_mobile: 'сайт не подстроен под телефон',
  dated: 'старый год в подвале',
  no_tel: 'телефон нельзя нажать',
  unreachable: 'сайт не открывается',
  flash: 'сайт на Flash',
  outdated_cms: 'устаревшее ПО с известными дырами',
};

export interface PresendVerdict {
  ok: boolean;
  /** why it must not go, in Russian for the owner; empty when ok */
  reason: string;
  /** what was looked at, one line for the lead's notes */
  checked: string;
}

/**
 * Pure part: the letter's facts against a fresh look at the site (and a fresh speed, when one could be measured).
 * `speed` undefined = could not be measured now (no key, quota): the speed fact is then not held against the letter.
 */
export function judge(body: string, report: SiteReport, speed?: SiteSpeed | null): PresendVerdict {
  const p = report.problems;
  const claims = claimsOf(body);
  const fail = (reason: string): PresendVerdict => ({ ok: false, reason, checked: `${p.join(', ') || 'без проблем'}` });
  if (p.includes('hijacked')) return fail('на адресе сайта теперь чужой сайт (казино/спам), бизнеса там нет');
  if (p.includes('closed')) return fail('сайт пишет, что бизнес закрыт');
  if (report.nameSeen === false) return fail('на сайте больше нет названия этого бизнеса: похоже, адрес теперь чужой');
  if (p.includes('blocked')) return fail('сайт не пустил проверку (ошибка сервера): факт письма нечем подтвердить');
  if (!claims.length) return fail('не понял, какой факт о сайте утверждает письмо: проверь сам');
  const alive = !p.includes('unreachable') && !p.includes('parked');
  if (!alive && !claims.includes('unreachable')) return fail('сайт сейчас не открывается, а письмо говорит о другом');
  for (const c of claims) {
    if (c === 'slow') continue;
    if (!HOLDS[c](p)) return fail(`в письме «${CLAIM_SAY[c]}», а на сайте сейчас этого нет${c === 'no_booking' && report.evidence ? ` (${report.evidence})` : ''}${quoteOf(claimEvidence(body).find((e) => e.claim === c)?.sentence ?? '')}`);
  }
  if (claims.includes('slow') && speed && speed.score >= 0) {
    const q = quotedSpeed(body);
    if (speed.lcp < 4 || speed.score >= 70) return fail(`в письме «сайт медленный», а сейчас PageSpeed ${speed.score}/100, ${speed.lcp} с: сайт уже не медленный`);
    const lcpOff = q.lcp !== null && Math.abs(speed.lcp - q.lcp) / q.lcp > 0.35;
    const scoreOff = q.score !== null && Math.abs(speed.score - q.score) > 12;
    if (lcpOff || scoreOff) return fail(`цифры в письме устарели: сейчас PageSpeed ${speed.score}/100, ${speed.lcp} с (в письме ${q.score ?? '—'}/100, ${q.lcp ?? '—'} с)`);
  }
  const speedNote = claims.includes('slow') ? (speed && speed.score >= 0 ? `; скорость сейчас ${speed.score}/100, ${speed.lcp} с` : '; скорость перемерить не удалось') : '';
  return { ok: true, reason: '', checked: `факты подтверждены: ${claims.map((c) => CLAIM_SAY[c]).join(', ')}${speedNote}` };
}
