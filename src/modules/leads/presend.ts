import { placeholderQuotes, type SiteProblem, type SiteReport, type SiteSpeed } from './site-check';
import { fieldSlowness, type FieldSpeed } from './signals-shared';
import type { ScreenDetail } from './screen';

/**
 * The last look before a letter goes. A letter waits in the queue for days, and in that time a site can change:
 * two of ten queued US letters were wrong — one domain had become a slot-casino page, one barber had Square
 * booking that the first check missed. So right before sending, the site is read again and every fact the letter states
 * is checked against what the page shows now. A letter whose fact no longer holds is not sent: it is held with the reason.
 */

/** A fact a letter states about the site, as the site check names it. */
export type Claim = 'cert' | 'no_https' | 'raw_code' | 'placeholder' | 'broken_media' | 'broken_links' | 'no_booking' | 'slow' | 'no_mobile' | 'dated' | 'no_tel' | 'unreachable' | 'flash' | 'outdated_cms' | 'field_slow';

const CLAIMS: [Claim, RegExp][] = [
  ['cert', /certificate|security warning|certyfika[tc]/i],
  ['no_https', /without HTTPS|bez HTTPS|„?Niezabezpieczona|\bnot secure\b/i],
  ['raw_code', /code (?:shows|showing) (?:up )?as (?:plain )?text|as plain text|stray code|leftover (?:website |site )?code|piece of (?:website )?code|kawałek kodu|kod widoczny/i],
  ['placeholder', /template text|your custom text here|this block is invalid|aenean eu leo|consectetur adipiscing|\bplaceholder\b(?!_)|lorem ipsum|(?:filler|dummy|sample) text|leftover (?:template )?text|tekst (?:z szablonu|zastępczy|przykładowy)/i],
  ['broken_media', /images? (?:that |which )?(?:on [^!?\n]{0,40}?)?(?:do ?n[o']t|does ?n[o']t|don'?t|fail to) (?:load|show)|broken images?|empty boxes|(?:obraz\w*|zdjęci\w*)[^.!?\n]{0,20} nie (?:ładuj|wyświetlaj)\w*/i],
  ['broken_links', /Page not found|\berror page\b|broken links?|dead end|links? [^.!?\n]{0,40}(?:lead|go)s? to (?:an? )?(?:error|404)|bł[ąę]du? 404|nie działają linki/i],
  [
    'no_booking',
    // only as something missing: «I can set up online booking» and «your online booking button» are the offer, not a fact (#172)
    /(?:no|couldn'?t find (?:a|any)|could not find (?:a|any)|did not find (?:a|any)|didn'?t find (?:a|any)|without (?:a|any)) (?:way|option|button|place)[^.!?\n]{0,40}\b(?:book|order|reserve|schedule)|(?:could ?n[o']t|can'?t|cannot|did ?n[o']t) (?:find )?(?:any |an? )?(?:online )?(?:booking|ordering|reservations?)\b|\bno (?:online )?(?:booking|ordering|reservations?)\b|without (?:any )?online (?:booking|ordering)|(?:can'?t|cannot|could ?n[o']t) (?:book|order) (?:a \w+ )?online|brak (?:zapisów|zamówień|rezerwacji) online|nie (?:da się|można) (?:zapisać|zamówić|zarezerwować) online/i,
  ],
  // Google's data of the real visitors (letter-facts: «Google's data from real visitors…»); before 'slow', never with it
  ['field_slow', /real visitors|real-visitor|Chrome UX|real users/i],
  ['slow', /PageSpeed|\bslow(?:ly)?\b[^.!?\n]{0,20}\b(?:load|phones?)|loads? slow|wolne ładowanie|seconds? to (?:show|load|appear)|takes about [\d.,]+ s|ładuje się [\d.,]+ s|sekund/i],
  // «doesn't fit a phone screen» (the writers' usual words were not read as a claim at all)
  ['no_mobile', /(?:\bnot|n['’]t) (?:set up|built|made) for (?:phones|mobile)|(?:doesn['’]?t|does not|don['’]?t) fit (?:(?:a|the) small screen|a phone(?: screen)?|the screen|phones|on phones)|no (?:mobile|phone) (?:layout|version)|shrunken desktop|nie mieści się na telefonie|nie jest dostosowana do telefonów/i],
  ['dated', /copyright year|old ©|© ?\d{4}|stary rok w stopce/i],
  ['no_tel', /tap(?:-| )to(?:-| )call|can'?t be tapped|cannot be tapped|nie da się kliknąć/i],
  // every way the writers' check knew to say «the site is down» (the two readers are one now)
  ['unreachable', /does ?n[o']t load|did ?n[o']t load|won'?t load|isn'?t loading|not loading|can'?t be reached|inaccessible|(?:site|website) (?:is|was|went|goes) down\b|(?:domain )?parking page|parked domain|nie działa|nie otwiera się/i],
  ['flash', /\bFlash\b/],
  // «older versions with publicly known security holes», «an outdated piece of software» (half the letters said it so)
  ['outdated_cms', /outdated (?:version|software|piece of software)|software [^.!?\n]{0,40}\b(?:is|are) outdated|known (?:security )?holes|security holes|przestarzał|znan(?:e|ymi) luk/i],
];

const NOT_LOADING = /(?:does ?n[o']t|did ?n[o']t|won'?t|is ?n[o']t|not) load|not loading|inaccessible|can'?t be reached|(?:site|website) (?:is|was|went|goes) down\b/i;
/** a part of the page: when it is what does not load, that is a broken image, not a site that is down */
const PAGE_PART =
  /\b(?:images?|photos?|pictures?|logos?|graphics?|icons?|videos?|files?|fonts?|maps?|galler(?:y|ies)|sliders?|banners?|embeds?|widgets?|thumbnails?)\b|\.(?:png|jpe?g|gif|svg|webp|avif|mp4)\b|zdjęci|obraz(?:ek|ki|y)?\b|grafik|plik/i;
const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n+/);

/**
 * What the letter says does not load, sentence by sentence: the site itself, or a part of the page named before «does not
 * load» («an image on the hardwoodhue.com homepage doesn't load» was read as «the site does not load» — the writers'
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
 * («Lulu, madetobetouched», «Lulu» alone, «Pozdrawiam»), not any paragraph that starts with the name: «Lulu here,
 * I build…» in the middle of a letter cut off everything after it, and a true template-text letter was held as «no fact».
 */
export const aboveSignature = (body: string): string => body.split(/\n\s*\n(?=Lulu(?:\s*[,·]\s*madetobetouched|[ \t]*(?:\n|$))|Pozdrawiam|—\s*Lulu)/)[0] ?? body;

/** Every fact the letter states, in the order of the list. */
export function claimsOf(body: string): Claim[] {
  const text = aboveSignature(body).replace(/’/g, "'");
  const loading = notLoading(text);
  return CLAIMS.filter(([claim, re]) => {
    // «the image "blue-model.png" does not load»: a named image between the noun and the verb is still a broken image
    if (claim === 'broken_media') return re.test(text) || loading.part;
    // the template's own words, quoted («still says "click to edit"»)
    if (claim === 'placeholder') return re.test(text) || placeholderQuotes(text) !== null;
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
 * Each fact the letter states with the first sentence that states it. Every check that reads a letter reads it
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
export const supports = (claim: Exclude<Claim, 'slow' | 'field_slow'>, problems: readonly SiteProblem[]): boolean => HOLDS[claim](problems);

/** The numbers a speed letter quotes: seconds until the main content and the PageSpeed score. */
export function quotedSpeed(body: string): { lcp: number | null; score: number | null } {
  const lcp = body.match(/(?:about|around|nearly|almost|over|ok\.|około|prawie)?\s*([\d]+(?:[.,]\d+)?)\s*(?:seconds|second|sekund|s\b)/i)?.[1];
  const score = body.match(/(\d{1,3})\s*(?:out of|\/|na)\s*100/i)?.[1];
  return { lcp: lcp ? Number(lcp.replace(',', '.')) : null, score: score ? Number(score) : null };
}

/**
 * The letter with its PageSpeed figures brought up to date (23.12): the site is as slow as the letter says, only the
 * numbers moved (8.1 → 12.1 s), and three released letters stood held for days for that alone. English letters only:
 * a Polish one's «sekund/sekundy» depends on the number. Null when the figures cannot be found to replace.
 */
export function refreshSpeed(body: string, speed: SiteSpeed): string | null {
  const sec = /((?:about|around|nearly|almost|over)\s+)(\d+(?:\.\d+)?)(\s*seconds?\b)/i;
  const score = /(\d{1,3})(\s*out of\s*100)/i;
  if (!sec.test(body) || !score.test(body)) return null;
  const s = speed.lcp.toFixed(1).replace(/\.0$/, '');
  return body.replace(sec, (_, a: string, _n: string, c: string) => `${a}${s}${c}`).replace(score, (_, _n: string, c: string) => `${speed.score}${c}`);
}

const HOLDS: Record<Exclude<Claim, 'slow' | 'field_slow'>, (p: readonly SiteProblem[]) => boolean> = {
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

/**
 * Why a letter still in the queue is not true any more, by the last look a real browser had at the site after the letter
 * was written; null when nothing speaks against it. On 24.12 the browser cleared four sites of the very fault their
 * letters name, and the letters went on waiting (two of them were even given a picture that shows no fault). A site that
 * did not answer proves nothing: it may be back by the time of the send, where it is read once more.
 */
export function outlived(letter: { subject: string; body: string; createdAt: string }, detail: ScreenDetail | null, checkedAt: string | null): string | null {
  if (!detail?.proof || !checkedAt || checkedAt <= letter.createdAt) return null;
  const p = detail.problems;
  if (p.includes('closed')) return 'сайт пишет, что бизнес закрыт';
  if (p.includes('hijacked')) return 'по адресу сайта теперь чужой сайт';
  if (p.includes('blocked') || p.includes('unreachable') || p.includes('parked')) return null;
  const gone = [...new Set([...claimsOf(letter.body), ...claimsOf(letter.subject)])].find((c) => c !== 'slow' && c !== 'field_slow' && !HOLDS[c](p));
  return gone ? `в письме «${CLAIM_SAY[gone]}», а проверка сайта этого не подтвердила` : null;
}

/** The seconds a real-visitors letter quotes («takes 4.6 seconds or more»). */
export function quotedField(body: string): number | null {
  const m = /([\d]+(?:[.,]\d+)?)\s*seconds? or more/i.exec(body)?.[1];
  return m ? Number(m.replace(',', '.')) : null;
}

export const CLAIM_SAY: Record<Claim, string> = {
  cert: 'проблема с сертификатом',
  no_https: 'нет HTTPS',
  raw_code: 'код виден как текст',
  placeholder: 'текст-заглушка шаблона',
  broken_media: 'не грузятся картинки',
  broken_links: 'ссылки ведут на страницу ошибки',
  no_booking: 'нет записи/заказа онлайн',
  slow: 'сайт медленный',
  field_slow: 'у реальных посетителей на телефонах сайт медленный (данные Google)',
  no_mobile: 'сайт не подстроен под телефон',
  dated: 'старый год в подвале',
  no_tel: 'телефон нельзя нажать',
  unreachable: 'сайт не открывается',
  flash: 'сайт на Flash',
  outdated_cms: 'устаревшее ПО с известными дырами',
};

/** «your Google ad»: an ad tag on the page does not say that an ad runs today, and nobody checks it. */
export const AD_CLAIM = /\b(?:your|the|an?) (?:\w+ )?(?:google|facebook|instagram|meta|paid|search)(?: and (?:google|facebook|instagram|meta))? ads?\b|\byour ads?\b|\byou(?:'re| are)? (?:pay|paying|spend|spending|run|running) [^.!?\n]{0,25}\b(?:ads?|advertis\w*|clicks?)\b|\bpaid clicks?\b|waszej reklamy/i;

/** words of the letter's own, not of the page: what a browser writes, the answer it asks for */
const OWN_WORDS = /^(?:not secure|404|yes|no|ok|start|fix|nie|tak|niezabezpieczona)$/i;

/** Everything the letter puts in quotes as if the page said it. */
export function quotesIn(body: string): string[] {
  return [...aboveSignature(body).matchAll(/"([^"\n]{2,90})"|“([^”\n]{2,90})”|„([^”"\n]{2,90})[”"]/g)]
    .map((m) => (m[1] ?? m[2] ?? m[3] ?? '').replace(/(?:…|\.{3})$/, '').replace(/[.,!?]$/, '').trim())
    .filter((q) => q.length > 1 && !OWN_WORDS.test(q));
}

const GREETING = /^\s*(?:hi|hello|hey|dear|dzień dobry)\b[^\n.!?,]{0,40}[,!.]?\s*/i;
const NOTICED = /\b(?:also|I)\b[^.!?\n]{0,25}\b(?:notic|saw|found|spotted|see)\w*\b\s*(?:that\s+)?([^!?\n]*)/i;

/**
 * The sentences that state a fact about the site which no check of ours can read: the first paragraph (the reason of the
 * letter) and every item of «I also noticed …». A letter used to pass when one of its facts was confirmed, whatever the
 * others were: one praised template text nobody saw and went through on its true second fact.
 */
export function unreadFacts(body: string): string[] {
  const text = aboveSignature(body).replace(GREETING, '').trim();
  const [first = ''] = text.split(/\n\s*\n/);
  const out: string[] = [];
  if (first && !claimsOf(first).length) out.push(first);
  for (const sentence of sentencesOf(text)) {
    if (!/\balso\b/i.test(sentence)) continue;
    const items = NOTICED.exec(sentence)?.[1];
    if (!items) continue;
    const list = items
      .replace(/;.*$/, '')
      .replace(/,? so\b[^,;]*/gi, '')
      .split(/,\s*(?:and\s+)?|\s+and\s+/);
    if (!list.some((x) => claimsOf(x).length)) out.push(sentence);
    // «a link that opens "Page not found" and a bit of code …»: each part has to be a fact of its own
    else out.push(...list.filter((x) => x.trim().split(/\s+/).length > 2 && !claimsOf(x).length).map((x) => x.trim()));
  }
  return out;
}

/** «I couldn't find a website for …»: the one fact about a lead without an address of its own. */
export const claimsNoSite = (body: string): boolean => /(?:could ?n[o']t|couldn'?t|could not|did ?n[o']t|didn'?t) find (?:a|any|your)(?: own)? (?:web ?site|web ?page)|(?:no|without a) (?:web ?site|web ?page)\b|(?:własnej )?strony (?:www )?nie ma|brak(?: własnej)? strony/i.test(aboveSignature(body));

export interface PresendVerdict {
  ok: boolean;
  /** the letter as it should go: its facts hold, its figures were brought up to date (refreshSpeed) */
  body?: string;
  /** why it must not go, in Russian for the owner; empty when ok */
  reason: string;
  /** what was looked at, one line for the lead's notes */
  checked: string;
}

/**
 * Pure part: the letter's facts against a fresh look at the site (and a fresh speed, when one could be measured).
 * `speed` undefined = could not be measured now (no key, quota): the speed fact is then not held against the letter.
 * The subject line states facts too («x.com shows "Not secure"»): they are held to the same proof.
 */
export function judge(body: string, report: SiteReport, speed?: SiteSpeed | null, subject = '', field?: FieldSpeed | null): PresendVerdict {
  const p = report.problems;
  const claims = [...new Set([...claimsOf(body), ...claimsOf(subject)])];
  const fail = (reason: string): PresendVerdict => ({ ok: false, reason, checked: `${p.join(', ') || 'без проблем'}` });
  if (p.includes('hijacked')) return fail('по адресу сайта теперь чужой сайт, бизнеса там нет');
  if (p.includes('closed')) return fail('сайт пишет, что бизнес закрыт');
  if (report.nameSeen === false) return fail('на сайте больше нет названия этого бизнеса: похоже, адрес теперь чужой');
  if (p.includes('blocked')) return fail('сайт не пустил проверку (ошибка сервера): факт письма нечем подтвердить');
  if (!claimsOf(body).length) return fail('не понял, какой факт о сайте утверждает письмо: проверь сам');
  const ad = sentencesOf(aboveSignature(body)).find((x) => AD_CLAIM.test(x));
  if (ad) return fail(`письмо говорит про их рекламу, а идёт ли она сейчас, никто не проверял${quoteOf(ad)}`);
  const unread = unreadFacts(body);
  if (unread.length) return fail(`факт, который проверить нечем${quoteOf(unread[0]!)}`);
  const alive = !p.includes('unreachable') && !p.includes('parked');
  if (!alive && !claims.includes('unreachable')) return fail('сайт сейчас не открывается, а письмо говорит о другом');
  for (const c of claims) {
    if (c === 'slow' || c === 'field_slow') continue;
    if (!HOLDS[c](p)) return fail(`в письме «${CLAIM_SAY[c]}», а на сайте сейчас этого нет${c === 'no_booking' && report.evidence ? ` (${report.evidence})` : ''}${quoteOf(claimEvidence(body).find((e) => e.claim === c)?.sentence || subject)}`);
  }
  const invented = report.screen ? [...quotesIn(subject), ...quotesIn(body)].find((q) => !report.screen!.includes(q.replace(/\s+/g, ' ').toLowerCase())) : undefined;
  if (invented) return fail(`письмо цитирует «${invented.slice(0, 60)}», а на экране такого текста нет`);
  let refreshed: { body: string; note: string } | null = null;
  if (claims.includes('slow') && speed && speed.score >= 0) {
    const q = quotedSpeed(body);
    if (speed.lcp < 4 || speed.score >= 70) return fail(`в письме «сайт медленный», а сейчас PageSpeed ${speed.score}/100, ${speed.lcp} с: сайт уже не медленный`);
    const lcpOff = q.lcp !== null && Math.abs(speed.lcp - q.lcp) / q.lcp > 0.35;
    const scoreOff = q.score !== null && Math.abs(speed.score - q.score) > 12;
    if (lcpOff || scoreOff) {
      // still slow, only the numbers moved: the letter goes with today's numbers (a subject with figures is held as before)
      const sq = quotedSpeed(subject);
      const fresh = sq.lcp === null && sq.score === null ? refreshSpeed(body, speed) : null;
      if (!fresh) return fail(`цифры в письме устарели: сейчас PageSpeed ${speed.score}/100, ${speed.lcp} с (в письме ${q.score ?? '—'}/100, ${q.lcp ?? '—'} с)`);
      refreshed = { body: fresh, note: `; цифры обновлены: было ${q.score ?? '—'}/100, ${q.lcp ?? '—'} с` };
    }
  }
  if (claims.includes('field_slow') && field !== undefined) {
    const now = fieldSlowness(field);
    if (!now) return fail(`в письме «${CLAIM_SAY.field_slow}», а сейчас у Google ${field ? `${field.lcp ?? '—'} с до содержимого, ${field.inp ?? '—'} мс на нажатие` : 'нет данных о посещениях с телефонов'}: уже не медленный`);
    const said = quotedField(body);
    const is = now === 'lcp' ? field!.lcp! : field!.inp! / 1000;
    if (said !== null && Math.abs(is - said) / said > 0.35) return fail(`цифры в письме устарели: сейчас у Google ${now === 'lcp' ? `${field!.lcp} с до содержимого` : `${field!.inp} мс на нажатие`} (в письме ${said} с)`);
  }
  const speedNote = claims.includes('slow') ? (speed && speed.score >= 0 ? `; скорость сейчас ${speed.score}/100, ${speed.lcp} с` : '; скорость перемерить не удалось') : '';
  const checked = `факты подтверждены: ${claims.map((c) => CLAIM_SAY[c]).join(', ')}${speedNote}${refreshed?.note ?? ''}`;
  return refreshed ? { ok: true, reason: '', checked, body: refreshed.body } : { ok: true, reason: '', checked };
}
