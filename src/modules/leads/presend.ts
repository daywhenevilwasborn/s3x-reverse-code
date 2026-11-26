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
  ['no_https', /without HTTPS|bez HTTPS|„?Niezabezpieczona/i],
  ['raw_code', /code (?:shows|showing) (?:up )?as (?:plain )?text|stray code|piece of (?:website )?code|kawałek kodu|kod widoczny/i],
  ['placeholder', /template text|placeholder|lorem ipsum|(?:filler|dummy|sample) text|leftover (?:template )?text|tekst (?:z szablonu|zastępczy|przykładowy)/i],
  ['broken_media', /images? (?:on [^!?\n]{0,40}?)?(?:do ?n[o']t|does ?n[o']t|don'?t|fail to) (?:load|show)|broken images?|empty boxes|obrazki? (?:się )?nie (?:ładują|wyświetlają)/i],
  ['broken_links', /Page not found|broken links?|dead end|links? [^.!?\n]{0,40}(?:lead|go)s? to (?:an? )?(?:error|404)|błąd 404|nie działają linki/i],
  [
    'no_booking',
    /(?:no|couldn'?t find (?:a|any)|could not find (?:a|any)|did not find (?:a|any)|didn'?t find (?:a|any)|without (?:a|any)) (?:way|option|button|place)[^.!?\n]{0,40}\b(?:book|order|reserve|schedule)|book or order online|online (?:booking|ordering)|(?:booking|ordering) online|brak (?:zapisów|zamówień|rezerwacji) online|(?:zapisy|zamówienia|rezerwacje) online/i,
  ],
  ['slow', /PageSpeed|seconds? to (?:show|load|appear)|takes about [\d.,]+ s|ładuje się [\d.,]+ s|sekund/i],
  ['no_mobile', /not (?:set up|built|made) for (?:phones|mobile)|(?:doesn'?t|does not|don'?t) fit (?:a small screen|phones|on phones)|no mobile (?:layout|version)|shrunken desktop|nie mieści się na telefonie|nie jest dostosowana do telefonów/i],
  ['dated', /copyright year|old ©|© ?\d{4}|stary rok w stopce/i],
  ['no_tel', /tap(?:-| )to(?:-| )call|can'?t be tapped|cannot be tapped|nie da się kliknąć/i],
  ['unreachable', /does not load right now|doesn'?t load|isn'?t loading|(?:domain )?parking page|parked domain|nie działa|nie otwiera się/i],
  ['flash', /\bFlash\b/],
  ['outdated_cms', /outdated (?:version|software)|known holes|przestarzał|znan(?:e|ymi) luk/i],
];

/** Every fact the letter states, in the order of the list. */
export function claimsOf(body: string): Claim[] {
  // the footer and the opt-out line say nothing about the site. The footer is the signature («Lulu, madetobetouched»,
  // «Lulu» alone, «Pozdrawiam»), not any paragraph that starts with the name: on 16.11 «Lulu here, I build…» in the middle
  // of a letter cut off everything after it, and a true template-text letter was held as «no fact»
  const text = body.split(/\n\s*\n(?=Lulu(?:\s*[,·]\s*madetobetouched|[ \t]*(?:\n|$))|Pozdrawiam|—\s*Lulu)/)[0] ?? body;
  return CLAIMS.filter(([, re]) => re.test(text)).map(([c]) => c);
}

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

const SAY: Record<Claim, string> = {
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
    if (!HOLDS[c](p)) return fail(`в письме «${SAY[c]}», а на сайте сейчас этого нет${c === 'no_booking' && report.evidence ? ` (${report.evidence})` : ''}`);
  }
  if (claims.includes('slow') && speed && speed.score >= 0) {
    const q = quotedSpeed(body);
    if (speed.lcp < 4 || speed.score >= 70) return fail(`в письме «сайт медленный», а сейчас PageSpeed ${speed.score}/100, ${speed.lcp} с: сайт уже не медленный`);
    const lcpOff = q.lcp !== null && Math.abs(speed.lcp - q.lcp) / q.lcp > 0.35;
    const scoreOff = q.score !== null && Math.abs(speed.score - q.score) > 12;
    if (lcpOff || scoreOff) return fail(`цифры в письме устарели: сейчас PageSpeed ${speed.score}/100, ${speed.lcp} с (в письме ${q.score ?? '—'}/100, ${q.lcp ?? '—'} с)`);
  }
  const speedNote = claims.includes('slow') ? (speed && speed.score >= 0 ? `; скорость сейчас ${speed.score}/100, ${speed.lcp} с` : '; скорость перемерить не удалось') : '';
  return { ok: true, reason: '', checked: `факты подтверждены: ${claims.map((c) => SAY[c]).join(', ')}${speedNote}` };
}
