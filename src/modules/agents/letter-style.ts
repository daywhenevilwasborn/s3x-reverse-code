/**
 * How the letter writers write. The style is taken from the letters that were really sent (batches of 15–21 Oct 2026),
 * not invented: short, one concrete reason, a free preview, no prices in the first USA message, a different wording for every lead.
 * `lintDraft` checks a finished draft by code, so a letter that breaks the style is flagged before a human sees it.
 */

import { FixPricesSchema, type FixPrices } from '@shared/settings';

export type LetterRegion = 'us' | 'pl';

/** The countries each mailbox may write to (the law of the recipient's country applies: CAN-SPAM covers the USA only). */
const ALLOWED_COUNTRY: Record<LetterRegion, string> = { us: 'US', pl: 'PL' };

/**
 * The country a letter must not go to: the lead's site showed a business outside the mailbox's country (the line
 * «страна сайта: XX» that the site check writes into the lead's notes). Null = nothing against writing.
 */
export function foreignCountry(region: string, notes: string): string | null {
  const allowed = ALLOWED_COUNTRY[region as LetterRegion];
  const m = /^страна сайта:\s*([A-Z]{2})/m.exec(notes);
  return allowed && m && m[1] !== allowed ? m[1]! : null;
}

/** The CAN-SPAM footer of every US e-mail: added by code when a draft is queued, so no letter can go without it. */
export const US_FOOTER = `Lulu, madetobetouched
https://madetobetouched.pages.dev
ul. Przykładowa 1, 00-001 Wrocław, Poland

If you'd rather not hear from me, reply "no" and I won't write again.`;

/** The body with whatever footer the writer typed cut off and the exact US footer put at the end. */
export function withUsFooter(body: string): string {
  const cut = body.search(/\n[ \t]*(?:\*\*)?Lulu,\s*madetobetouched|\n[^\n]*Przykładowa 1|\n[^\n]*reply\s*"?no"?\s*and I/i);
  const main = (cut >= 0 ? body.slice(0, cut) : body).replace(/\s+$/, '');
  return `${main}\n\n${US_FOOTER}`;
}

/** How every writer must lay out its answer (the queue reads exactly this). */
export const DRAFT_FORMAT =
  'ФОРМАТ ОТВЕТА строго, на каждого лида отдельный блок:\n## Лид #<id>: <имя>\n**Канал:** email\n**Тема:** <тема>\n**Текст:**\n<текст письма>\nБез нумерации «1.», без «Черновик:», id лида обязателен (из queue_leads). Пропущенных лидов перечисли в конце одной строкой «Пропущены: #id — причина».';

/**
 * The fix offer (decided with Lelouch 2026-11-03): a site that exists and works for its owner is not replaced, the one
 * problem we found is fixed for a fixed price; a full new site is mentioned in one line only. Prices are the price list,
 * agents never invent their own. A missing site keeps the old offer (a free preview of a new site).
 */
export interface FixOffer {
  problem: string;
  price: string;
  /** what we do, in the letter's language, ready to paste */
  what: string;
  /** the problem in a few words, for the «I also noticed …» line */
  also: string;
}

const ORDER_NICHE = /bak|piekar|cukier|cake|tort|cafe|coffee|kawiar|restaur|pizza|sushi|bistro|deli|florist|kwiac|flower|brew|brow/i;
/** Businesses whose clients book a time: only these (and the ordering ones) are offered online booking (05.11: a gallery got it). */
const BOOKING_NICHE = /salon|spa\b|nail|lash|brow|beauty|barber|hair|tattoo|pierc|massage|yoga|pilates|fitness|gym|studio|dental|dentist|orthodon|clinic|chiro|physio|therap|vet\b|veterin|groom|photograph|esthetic|wax|tann|lesson|tutor|dance|martial|boxing|climb|escape|fryzjer|kosmet|paznok|masaż|joga|gabinet|klinik|dentyst|weteryn|tatua/i;

/** fixes sold only next to a bigger one, never as the reason to write */
const MINOR_FIXES = ['dated', 'no_tel'];

export const DEFAULT_FIX_PRICES: FixPrices = FixPricesSchema.parse({});

/** A price as the letter writes it: «$149» or «449 zł». */
export const priceText = (region: LetterRegion, n: number): string => (region === 'us' ? `$${n}` : `${n} zł`);

/** Every price of the region as written in a letter (what the check lets through). */
export function priceList(region: LetterRegion, prices: FixPrices = DEFAULT_FIX_PRICES): string[] {
  return Object.values(prices[region]).map((n) => priceText(region, n));
}

/** The one fix to offer for what the site check found (the most visible problem first), or null: then offer a new site. */
export function fixOffer(problems: readonly string[], region: LetterRegion, niche = '', prices: FixPrices = DEFAULT_FIX_PRICES): FixOffer | null {
  return fixOffers(problems, region, niche, prices)[0] ?? null;
}

/**
 * Every fix from the price list the site needs, the most visible first. The letter sells the first one (one price) and
 * names up to two more in one line, so the owner sees everything we found and picks what matters (decided with Lelouch 05.11).
 */
export function fixOffers(problems: readonly string[], region: LetterRegion, niche = '', prices: FixPrices = DEFAULT_FIX_PRICES): FixOffer[] {
  if (problems.some((p) => ['closed', 'unreachable', 'parked', 'flash', 'legacy'].includes(p))) return [];
  const ordering = ORDER_NICHE.test(niche);
  const booking = ordering || BOOKING_NICHE.test(niche);
  const order = ['cert', 'no_https', 'raw_code', 'no_booking', 'slow', 'no_mobile', 'dated', 'no_tel'].filter((p) => p !== 'no_booking' || booking);
  const found = order.filter((p) => problems.includes(p));
  // an old © year or a phone you cannot tap is too small to write about on its own: only an extra next to a real fix
  if (found.every((p) => MINOR_FIXES.includes(p))) return [];
  return found.map((problem) => offerOf(problem, region, ordering, prices));
}

function offerOf(problem: string, region: LetterRegion, ordering: boolean, prices: FixPrices): FixOffer {
  const what: Record<LetterRegion, Record<string, string>> = {
    us: {
      cert: 'fix the security certificate on your current site, so browsers stop warning your visitors',
      no_https: 'switch your current site to HTTPS, so browsers stop marking it "Not secure"',
      raw_code: 'remove the stray code from your homepage and check the rest of the site while I am there',
      no_booking: ordering ? 'set up online ordering on your current site, so customers order themselves' : 'set up online booking on your current site, so clients book themselves without calling',
      no_mobile: 'make your current site fit phones properly',
      // honest: we do not know yet what the platform lets us change, so no «caching» or other promise we may not keep
      slow: "find what slows your site down on phones, fix what can be fixed on your platform and send you the PageSpeed numbers before and after",
      dated: 'update the old copyright year and the outdated bits at the bottom of your site',
      no_tel: 'make the phone number on your site tap-to-call on phones',
    },
    pl: {
      cert: 'naprawię certyfikat na obecnej stronie, żeby przeglądarka przestała ostrzegać klientów',
      no_https: 'przełączę obecną stronę na HTTPS, żeby przeglądarka nie pisała „Niezabezpieczona”',
      raw_code: 'usunę kawałek kodu widoczny na stronie głównej i sprawdzę przy okazji resztę',
      no_booking: ordering ? 'dodam zamówienia online do obecnej strony, żeby klienci zamawiali sami' : 'dodam zapisy online do obecnej strony, żeby klienci umawiali się sami, bez dzwonienia',
      no_mobile: 'dopasuję obecną stronę do telefonów',
      slow: 'sprawdzę, co spowalnia stronę na telefonach, poprawię to, co da się poprawić na tej platformie, i pokażę wynik PageSpeed przed i po',
      dated: 'zaktualizuję stary rok w stopce i nieaktualne informacje na dole strony',
      no_tel: 'sprawię, że numer telefonu na stronie da się kliknąć, żeby od razu zadzwonić',
    },
  };
  const also: Record<LetterRegion, Record<string, string>> = {
    us: {
      cert: 'a browser security warning on the site',
      no_https: 'the site opens without HTTPS, so browsers say "Not secure"',
      raw_code: 'a bit of code showing as text on the homepage',
      no_booking: ordering ? 'no way to order online' : 'no way to book online',
      slow: 'slow loading on phones',
      no_mobile: "the layout doesn't fit phones",
      dated: 'an old copyright year at the bottom, so the site looks abandoned',
      no_tel: "the phone number can't be tapped to call",
    },
    pl: {
      cert: 'ostrzeżenie przeglądarki o certyfikacie',
      no_https: 'strona otwiera się bez HTTPS („Niezabezpieczona”)',
      raw_code: 'kawałek kodu widoczny jako tekst na stronie głównej',
      no_booking: ordering ? 'brak zamówień online' : 'brak zapisów online',
      slow: 'wolne ładowanie na telefonach',
      no_mobile: 'układ nie mieści się na telefonie',
      dated: 'stary rok w stopce, strona wygląda na porzuconą',
      no_tel: 'numeru telefonu nie da się kliknąć',
    },
  };
  return { problem, price: priceText(region, prices[region][problem as keyof FixPrices['us']]), what: what[region][problem]!, also: also[region][problem]! };
}

/**
 * Words a writer must vary (05.11: the letters about speed were 89–100 % the same, which spam filters notice). The system,
 * not the model, picks each slot for each lead: the variant used least in the last letters, so no two letters in a row
 * open, close or mention a redesign the same way. The writer keeps the meaning and writes the rest in its own words.
 */
export const US_VOICE = {
  open: [
    "Hi, I'm Lulu, an independent web designer working remotely from Europe.",
    'Hi there, Lulu here, a freelance web designer based in Europe.',
    'Hello, my name is Lulu; I fix and build websites for small businesses, working from Europe.',
    'Hi, this is Lulu, an independent web designer (I work remotely from Poland).',
    "Hi! I'm Lulu, a web designer who works with small businesses, remotely from Europe.",
    "Hello from Europe, I'm Lulu, an independent web designer.",
  ],
  refresh: [
    "If you'd ever want a full refresh instead, I do that too.",
    "I also build complete new sites, if that's ever on the table.",
    'A full redesign is an option too, whenever you want one.',
    'And if a complete refresh is ever on your list, I do that as well.',
    'New sites from scratch are part of what I do too.',
  ],
  ask: ['Want me to do it?', 'Should I go ahead?', 'Would that be useful?', 'Shall I take care of it?', 'Want me to handle it?', 'Would you like that?'],
  askMany: ['Which of these would you like fixed first?', 'Want me to start with the first one?', 'Which one matters most to you?', 'Should I start with that and look at the rest too?'],
  /**
   * What we do about a slow site (06.11: one fixed sentence of ~25 words stood in every speed letter of every writer).
   * Same honest meaning in each: we speed up what the platform allows and show PageSpeed before/after; no «caching» promise.
   */
  slow: [
    'find what slows your site down on phones, fix what can be fixed on your platform and send you the PageSpeed numbers before and after',
    'speed up your current site on phones (heavy images and scripts first) and show you the PageSpeed score before and after',
    'make your site load faster on phones, as far as your platform allows, and send you the before/after PageSpeed results',
    'track down what makes the site slow on phones, fix it wherever your platform lets me, and send you PageSpeed numbers from before and after',
    'get your site loading faster on phones (lighter images, fewer heavy scripts) and send you the PageSpeed numbers before and after',
  ],
};

export interface Voice {
  open: string;
  refresh: string;
  ask: string;
  /** what we do for a slow site, in other words each time (only the US speed offer has variants) */
  slow: string;
}

/** The least-used variant of every slot in the recent letters (ties: by the lead id, so leads differ from each other). */
export function voiceFor(leadId: number, recent: readonly string[], many = false): Voice {
  const pick = (options: readonly string[], salt: number) => {
    const uses = options.map((o) => recent.filter((r) => r.includes(o)).length);
    const least = Math.min(...uses);
    const free = options.filter((_, i) => uses[i] === least);
    return free[(leadId + salt) % free.length]!;
  };
  return {
    open: pick(US_VOICE.open, 0),
    refresh: pick(US_VOICE.refresh, 3),
    ask: pick(many ? US_VOICE.askMany : US_VOICE.ask, 5),
    slow: pick(US_VOICE.slow, 7),
  };
}

/** How alike two letter bodies are (word triples in common, 0..1); the footer is cut off first. */
export function likeness(a: string, b: string): number {
  const cut = (t: string) => t.split(/\n\s*Lulu,\s*madetobetouched/i)[0]!;
  const sh = (t: string) => {
    const w = cut(t).toLowerCase().match(/[a-ząćęłńóśźż']+/g) ?? [];
    const s = new Set<string>();
    for (let i = 0; i + 2 < w.length; i += 1) s.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
    return s;
  };
  const x = sh(a);
  const y = sh(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const t of x) if (y.has(t)) common += 1;
  return common / (x.size + y.size - common);
}

/** Above this a draft is flagged as a near copy of a recent letter (the letters of 05.11 measured 0.3 apart, 0.9 when copied). */
export const LIKENESS_LIMIT = 0.6;

export const US_STYLE = [
  'СТИЛЬ США (так писали реально отправленные письма, держись его).',
  'E-mail: 4–5 предложений, не больше 90 слов в теле. Тема короткая и конкретная, про их сайт («Fern Yoga website on phones», «Pinwheels: "Not secure" on your site», «A website for Lumen Salon & Spa»), без обмана и без «re:».',
  'Тело: представление → что именно заметила: домен и факт из lead_site → последствие для их клиента одной фразой → предложение → пустая строка → подвал.',
  'ГОЛОС: у каждого лида в данных есть строка «ГОЛОС» (начало, строка про новый сайт, вопрос в конце). Бери их дословно: система выбирает их так, чтобы соседние письма не совпадали. Остальное пиши своими словами, порядок фраз меняй от письма к письму (антиспам-фильтры ловят одинаковые тексты).',
  'НЕСКОЛЬКО ПРОБЛЕМ: если у лида есть строка «ЕЩЁ ЗАМЕТИЛА» (1–2 пункта), после предложения добавь ОДНУ фразу вида «I also noticed <пункт> (and <пункт>); happy to fix those too.», без цен, и закончи вопросом из ГОЛОСА. Цена в письме одна — у главной проблемы. Тема письма — про главную проблему, предложение — про неё же (не пиши о скорости в теме и не продавай запись в предложении).',
  'ПРЕДЛОЖЕНИЕ, два пути. (А) lead_site вернул offer (у них есть сайт и проблема из прайса): НЕ предлагаем новый сайт вместо их сайта. Пишем «I can <offer.what> for <offer.price>, usually done in 1–2 days.», потом строка про новый сайт из ГОЛОСА и вопрос из ГОЛОСА. Ничего сверх offer.what не обещай (никакого «caching», «faster hosting» и т.п.: мы ещё не знаем, что позволяет их платформа). Цена ровно одна и только offer.price, свою не придумывать. (Б) offer нет (сайта нет или проблема не из прайса: старый, не открывается): НЕ обещаем превью и ничего не высылаем, цель письма — получить ответ. Одной фразой, что могу сделать («I can put together a simple site with your real <menu/services/hours> and <a booking button/an order option>»), и короткий вопрос «Interested?» / «Would that help?». Без цены. Превью предлагаем только после ответа.',
  'Instagram и контактная форма: 3–4 предложения, начало «Hi! Lulu here, an independent web designer working from Europe.», без темы, без подвала, в конце короткий вопрос («Interested?»), без обещания превью.',
  'В ПЕРВОМ сообщении НЕ писать: любые цены кроме offer.price, тарифы (Starter/Standard/Plus называют только после ответа), демо-ссылки, сроки, «hosting is free», комплименты («great work», «strong reputation», «love your»), факты о бизнесе, которых нет в данных лида. Подписи в теле нет: представление «I\'m Lulu» уже в первой фразе.',
  'Каждому лиду свои слова: порядок и формулировки меняй, смысл один (антибот-проверки Gmail и Facebook цепляются за одинаковые тексты).',
  'Подвал CAN-SPAM (имя, сайт, адрес, «reply "no"») НЕ пиши: система сама добавит его дословно в конец каждого e-mail. Текст заканчивай вопросом.',
  'Домен пиши как имя (ashbyhub.com), не ссылкой с https:// и www. Оценку скорости называй полностью («Google PageSpeed gives it 22 out of 100»), не голое «(22/100)». Английский с артиклями («on a phone»).',
  'ПРИМЕРЫ (отправленные, начало/вопрос у тебя будут из ГОЛОСА): ',
  '— (путь А) Subject: Booking on ashbyhub.com. Hi, I\'m Lulu, an independent web designer working remotely from Europe. I couldn\'t find a way to book an appointment online on ashbyhub.com, so new patients have to call during office hours or pick another dentist. I can set up online booking on your current site, so patients book themselves, for $129, usually done in 1–2 days. If you\'d ever want a full refresh instead, I do that too. Want me to do it?',
  '— (путь Б) Subject: Fern Yoga website on phones. Hi, I\'m Lulu, an independent web designer working remotely from Europe. On a phone, wickhamhouse.yoga doesn\'t adapt to the screen and there\'s no booking on the page, so visitors may leave. I can put together a simple site with your classes and a booking button. Would that help?',
  '— Subject: A website for Lumen Salon & Spa. Hi, I\'m Lulu, an independent web designer working remotely from Europe. I couldn\'t find a website for Lumen, so new clients can\'t see your services or book from search. I can put together a clean page with your real menu of services and a booking button. Interested?',
  '— Instagram: Hi! Lulu here, an independent web designer working from Europe. I couldn\'t find a site for MAP Coffee, only Instagram, so someone searching "coffee near me" doesn\'t get your menu or hours. I can put together a simple page with your real menu and hours. Interested?',
].join('\n');

export const PL_STYLE = [
  'СТИЛЬ ПОЛЬШИ (так писали реально отправленные сообщения студиям Вроцлава).',
  'Начало «Dzień dobry!», дальше «Piszę do <nazwa> — <причина>». Причина одна и конкретная: «własnej strony nie ma, tylko Instagram/Facebook/Booksy» или факт из lead_site (strona nie działa na telefonie, brak certyfikatu HTTPS, brak zapisów online). Оценку в Google называй ТОЛЬКО если она есть в заметках лида, иначе не пиши.',
  'ЕСЛИ lead_site вернул offer (своя strona есть, проблема из прайса): НЕ предлагаем новую stronę zamiast ich strony. Пишем «Mogę <offer.what> — <offer.price>, zwykle w 1–2 dni.» и одну короткую строку «Robię też całe nowe strony, gdyby kiedyś była potrzeba.» Цена только offer.price, без демо и без «Strony od…». Дальше подпись. ИНАЧЕ (своей strony нет) — как ниже, с демо и ценой стron.',
  'Потом одна-две фразы: что делаю для их ниши (strony z mechaniką dla studia: wybór wzoru, zapis na termin) и ссылка на подходящее демо (дай одну, из строки «демо для ниши» в данных лида). Демо — это пример механики, не готовая работа для них.',
  'Цена одной строкой, цены как в портфолио (madetobetouched, PL): «Landing od 700 zł, strona od 1 200 zł.» Предложение: «Jeśli to coś dla Was, chętnie pokażę, jak mogłaby wyglądać Wasza.» Подпись: «Pozdrawiam, Lulu · madetobetouched».',
  'Форма «Wy/Wasza», живой разговорный польский без канцелярита, 4–6 коротких строк. Глаголы от первого лица БЕЗ рода: «Robię», «Buduję», «Powstało», «Piszę», «Widzę»; НИКОГДА «zrobiłem/zrobiłam», «zbudowałem», «napisałem» (отправитель не называет пол).',
  'НЕ добавлять: подвал CAN-SPAM, блок отписки, адрес, юридические приписки, английский. Каждому лиду свои слова (смысл один), без выдуманных фактов.',
  'ПРИМЕР (отправленный): Dzień dobry! Piszę do Nettle tattoo shop — 4,9 w Google, a własnej strony nie ma, tylko Instagram. Buduję strony dla studiów tatuażu z mechaniką: klient przypina wzory, zaznacza miejsce na mapie ciała, widzi wycenę i wolne terminy. Powstało pokazowe studio KRESKA, wystarczą dwie minuty: https://kreska-tatuaz.pages.dev. Landing od 700 zł, strona od 1 200 zł. Jeśli to coś dla Was, chętnie pokażę, jak mogłaby wyglądać Wasza. Pozdrawiam, Lulu · madetobetouched',
].join('\n');

/** The demo that shows the mechanic for a Polish niche (only these exist). */
export function demoForNiche(niche: string): string {
  const n = niche.toLowerCase();
  if (/tatua|tattoo|piercing/.test(n)) return 'https://kreska-tatuaz.pages.dev (studio tatuażu: wzory, mapa ciała, terminy)';
  if (/barber|fryzjer męski|golibroda/.test(n)) return 'https://ostrze-barber.pages.dev (barber: wybór mistrza i terminu)';
  if (/kwiac|kwiat|flor/.test(n)) return 'https://okwiat.pages.dev (kwiaciarnia i pielęgnacja: żywe animacje)';
  if (/kosmet|beauty|salon|spa|paznok|uroda/.test(n)) return 'https://okwiat.pages.dev (pielęgnacja skóry: żywy, subtelny świat)';
  if (/perfum|zapach/.test(n)) return 'https://mirra-perfumy.pages.dev (perfumy: 3D flakony)';
  if (/kawiar|kawa|cafe|piekarn|cukiern/.test(n)) return 'https://doba-kawa.pages.dev (kawiarnia: menu i zamówienie)';
  if (/foto/.test(n)) return 'https://ciemnia-foto.pages.dev (fotograf: galeria)';
  return 'https://madetobetouched.pages.dev (zbiór realizacji)';
}

export interface DraftBlock {
  heading: string;
  body: string;
}

/** Splits the writer's answer into one block per lead («## Лид #id: имя»). */
export function splitDrafts(text: string): DraftBlock[] {
  // «## Лид #12: Name» is the format; «#### **3. Name (email)**» from a careless model is read too
  const parts = text.split(/^(?=#{2,4}\s*(?:\*\*)?\s*(?:Лид\s*#|\d+\.\s))/m).filter((p) => /^#{2,4}\s*(?:\*\*)?\s*(?:Лид\s*#|\d+\.\s)/.test(p));
  return parts.map((p) => ({ heading: (p.split('\n', 1)[0] ?? '').replace(/^#{2,4}\s*/, '').replace(/\*\*/g, '').trim(), body: p }));
}

const FLATTERY = /great work|strong reputation|amazing|fantastic|impressive|love (what|your)|beautiful (shop|studio|cafe)|awesome|wonderful/i;
const GENDERED = /\b(zrobiłem|zrobiłam|zbudowałem|zbudowałam|napisałem|napisałam|widziałem|widziałam|trafiłem|trafiłam|stworzyłem|stworzyłam)(?=\s|[.,!?]|$)/i;

function textOf(body: string): string {
  const m = body.match(/\*\*Текст:\*\*\s*([\s\S]*)$/i) ?? body.match(/Текст:\s*([\s\S]*)$/i);
  return (m?.[1] ?? body).trim();
}

/** Style problems of one draft; an empty list means it follows the style. */
export function lintDraft(block: DraftBlock, region: LetterRegion, prices: FixPrices = DEFAULT_FIX_PRICES): string[] {
  const issues: string[] = [];
  const body = textOf(block.body);
  const isDm = /instagram|facebook|dm|форм/i.test(block.body.slice(0, 400));
  const words = body.replace(/\s+/g, ' ').split(' ').filter(Boolean).length;
  if (region === 'us') {
    const footer = /Przykładowa 1/.test(body) && /reply "no"|reply \\?"no\\?"/i.test(body);
    if (!isDm && !footer) issues.push('нет подвала CAN-SPAM (адрес и «reply "no"»)');
    if (isDm && /Przykładowa 1/.test(body)) issues.push('в Instagram/DM подвал не нужен');
    if (!isDm && !/(Тема|Subject)\s*:?\**\s*\S/i.test(block.body)) issues.push('нет темы письма');
    const usd = [...body.matchAll(/\$\s?(\d+)/g)].map((m) => `$${m[1]}`);
    const allowedUs = priceList('us', prices);
    if (usd.some((p) => !allowedUs.includes(p))) issues.push(`цена не из прайса: ${usd.join(', ')} (можно только ${allowedUs.join(' / ')})`);
    if (new Set(usd).size > 1) issues.push('в письме больше одной цены (нужна одна: offer.price)');
    if (/doba-kawa|pages\.dev/.test(body.replace(/madetobetouched\.pages\.dev/g, ''))) issues.push('в первом сообщении демо-ссылка (в США без ссылок)');
    if (FLATTERY.test(body)) issues.push('комплимент или похвала, которых нет в данных');
    if (words > 150) issues.push(`слишком длинно: ${words} слов (с подвалом, цель до 130)`);
    if (!/Lulu/.test(body)) issues.push('нет представления «Lulu»');
  } else {
    if (!/Lulu/.test(body)) issues.push('нет подписи «Lulu · madetobetouched»');
    if (/Przykładowa|reply "no"|CAN-SPAM|unsubscribe|wypisa/i.test(body)) issues.push('американский подвал или отписка в польском письме не нужны');
    if (GENDERED.test(body)) issues.push('родовая форма глагола от первого лица (нужна нейтральная: Robię, Buduję, Powstało)');
    if (/\$\s?\d/.test(body)) issues.push('цена в долларах в польском письме');
    if (!/^(?:\W*)Dzień dobry/i.test(body.replace(/^[^A-Za-zĄĆĘŁŃÓŚŹŻąćęłńóśźż]+/, ''))) issues.push('письмо должно начинаться с «Dzień dobry!»');
    if (words > 110) issues.push(`слишком длинно: ${words} слов (цель до 90)`);
    if (FLATTERY.test(body)) issues.push('комплимент, которого нет в данных');
  }
  return issues;
}
