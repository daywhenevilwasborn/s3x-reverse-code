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
  if (problems.some((p) => ['closed', 'unreachable', 'parked', 'flash', 'legacy', 'hijacked'].includes(p))) return [];
  const ordering = ORDER_NICHE.test(niche);
  const booking = ordering || BOOKING_NICHE.test(niche);
  // 16.11 (Lelouch): what their customer SEES broken comes first (a warning page, code or template text on the page,
  // broken images and links, a page that does not fit the phone, a blank screen while it loads); what is not seen but
  // gets in the way (no online booking, a phone you cannot tap) comes second; the © year last
  const order = ['cert', 'raw_code', 'placeholder', 'broken_media', 'broken_links', 'no_mobile', 'slow', 'no_https', 'outdated_cms', 'no_booking', 'no_tel', 'dated'].filter((p) => p !== 'no_booking' || booking);
  const found = order.filter((p) => problems.includes(p));
  // an old © year or a phone you cannot tap is too small to write about on its own: only an extra next to a real fix
  if (found.every((p) => MINOR_FIXES.includes(p))) return [];
  return found.map((problem) => offerOf(problem, region, ordering, prices));
}

function offerOf(problem: string, region: LetterRegion, ordering: boolean, prices: FixPrices): FixOffer {
  const what: Record<LetterRegion, Record<string, string>> = {
    us: {
      cert: 'fix the security certificate on your current website, so browsers stop warning your visitors',
      no_https: 'switch your current website to HTTPS, so browsers stop marking it "Not secure"',
      raw_code: 'remove the stray code from your homepage and check the rest of the website while I am there',
      placeholder: 'replace the leftover template text with real text about your business and check the other pages for the same',
      broken_media: 'bring back the missing images (or replace them) and check every page for more',
      broken_links: 'fix the broken links so every page opens, and check the whole website for others',
      no_booking: ordering ? 'set up online ordering on your current website, so customers order themselves' : 'set up online booking on your current website, so clients book themselves without calling',
      no_mobile: 'make your current website fit phones properly',
      // honest: we do not know yet what the platform lets us change, so no «caching» or other promise we may not keep
      slow: "find what slows your website down on phones, fix what can be fixed on your platform and send you the PageSpeed numbers before and after",
      dated: 'update the old copyright year and the outdated bits at the bottom of your website',
      no_tel: 'make the phone number on your website tap-to-call on phones',
      outdated_cms: 'update the outdated software behind your website (with a backup first), close the known holes and send you a short report of what I changed',
    },
    pl: {
      cert: 'naprawię certyfikat na obecnej stronie, żeby przeglądarka przestała ostrzegać klientów',
      no_https: 'przełączę obecną stronę na HTTPS, żeby przeglądarka nie pisała „Niezabezpieczona”',
      raw_code: 'usunę kawałek kodu widoczny na stronie głównej i sprawdzę przy okazji resztę',
      placeholder: 'zamienię tekst zastępczy z szablonu na prawdziwy opis Waszej firmy i sprawdzę pozostałe podstrony',
      broken_media: 'przywrócę brakujące zdjęcia (albo podmienię je) i sprawdzę resztę stron',
      broken_links: 'naprawię linki prowadzące do błędu, żeby każda podstrona się otwierała',
      no_booking: ordering ? 'dodam zamówienia online do obecnej strony, żeby klienci zamawiali sami' : 'dodam zapisy online do obecnej strony, żeby klienci umawiali się sami, bez dzwonienia',
      no_mobile: 'dopasuję obecną stronę do telefonów',
      slow: 'sprawdzę, co spowalnia stronę na telefonach, poprawię to, co da się poprawić na tej platformie, i pokażę wynik PageSpeed przed i po',
      dated: 'zaktualizuję stary rok w stopce i nieaktualne informacje na dole strony',
      no_tel: 'sprawię, że numer telefonu na stronie da się kliknąć, żeby od razu zadzwonić',
      outdated_cms: 'zaktualizuję przestarzałe oprogramowanie strony (najpierw kopia zapasowa), zamknę znane luki i wyślę krótki raport, co zmieniłem',
    },
  };
  const also: Record<LetterRegion, Record<string, string>> = {
    us: {
      cert: 'a browser security warning on the website',
      no_https: 'the website opens without HTTPS, so browsers say "Not secure"',
      raw_code: 'a bit of code showing as text on the homepage',
      placeholder: 'leftover template text on the page',
      broken_media: "some images that don't load",
      broken_links: 'links that lead to "Page not found"',
      no_booking: ordering ? 'no way to order online' : 'no way to book online',
      slow: 'slow loading on phones',
      no_mobile: "the layout doesn't fit phones",
      dated: 'an old copyright year at the bottom, so the website looks abandoned',
      no_tel: "the phone number can't be tapped to call",
      outdated_cms: 'outdated software with publicly known holes behind the website',
    },
    pl: {
      cert: 'ostrzeżenie przeglądarki o certyfikacie',
      no_https: 'strona otwiera się bez HTTPS („Niezabezpieczona”)',
      raw_code: 'kawałek kodu widoczny jako tekst na stronie głównej',
      placeholder: 'tekst zastępczy z szablonu na stronie',
      broken_media: 'zdjęcia, które się nie ładują',
      broken_links: 'linki prowadzące do błędu 404',
      no_booking: ordering ? 'brak zamówień online' : 'brak zapisów online',
      slow: 'wolne ładowanie na telefonach',
      no_mobile: 'układ nie mieści się na telefonie',
      dated: 'stary rok w stopce, strona wygląda na porzuconą',
      no_tel: 'numeru telefonu nie da się kliknąć',
      outdated_cms: 'przestarzałe oprogramowanie strony ze znanymi lukami',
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
  /**
   * 16.11 (85 letters, 0 replies): the letter no longer opens with «Hi, I'm Lulu, a web designer from Europe» — the first
   * sentence is THEIR site. Who writes is one short line after the problem, before the offer. These are that line.
   */
  /**
   * 01.12 (test in Lelouch's Gmail): the same letter from studio@ landed in Spam WITH the madetobetouched.pages.dev link
   * and in the Inbox WITHOUT it («similar to messages identified as spam»: free *.pages.dev hosts are a phishing
   * favourite). So the first letter carries no link at all; the work is shown when they answer (one word costs them
   * nothing, and a reply is what warms the mailbox).
   */
  open: [
    "I'm Lulu, a web designer for small businesses.",
    "I'm Lulu; I fix and build websites for local shops and studios.",
    'Lulu here, I build and repair sites for small businesses (happy to send examples of my work).',
    "I'm Lulu, a freelance web designer working remotely from Poland.",
    "I'm Lulu, and fixing small-business websites is what I do; I can send examples if useful.",
    "I'm Lulu, a web designer working with small local businesses.",
  ],
  /** the other choice in the same letter: a whole new site instead of the fix */
  refresh: [
    "If you'd rather have a whole new site instead, that's an option too.",
    'Or, if the site is due for a full redo, I do that as well.',
    "A complete new site is the other option, if you've been thinking about one.",
    'If you prefer a fresh site altogether, I can do that too.',
    'New sites from scratch are also on the table, if that suits you better.',
  ],
  /** an answer that costs one word: no call, no meeting */
  ask: ['Want me to fix it? A one-word reply is enough.', 'Should I go ahead? Just reply "yes".', 'Want it sorted this week?', 'Shall I take care of it?', 'Want me to set it up?', 'Interested? A quick yes or no is fine.'],
  askMany: ['Which of these should I start with?', 'Want me to start with the first one, or do all of it?', 'Which one matters most to you? A one-word reply is enough.', 'Should I start with the first and look at the rest too?'],
  /**
   * What we do about a slow site (06.11: one fixed sentence of ~25 words stood in every speed letter of every writer).
   * Same honest meaning in each: we speed up the site and show PageSpeed before/after; no «caching» promise.
   * 16.11: never offered for a site on a builder (Square, Weebly, Wix, Squarespace, GoDaddy): there the weight is the platform's.
   */
  slow: [
    'find what slows your site down on phones, fix it and send you the PageSpeed numbers before and after',
    'speed up your current site on phones (heavy images and scripts first) and show you the PageSpeed score before and after',
    'make your site load faster on phones and send you the before/after PageSpeed results',
    'track down what makes the site slow on phones, fix it, and send you PageSpeed numbers from before and after',
    'get your site loading faster on phones (lighter images, fewer heavy scripts) and send you the PageSpeed numbers before and after',
  ],
};

/**
 * The moment of THEIR customer that the fact costs (16.11): picked by code per lead, so two bakeries in one day do not
 * both get «a birthday at 10 pm» (the first practice batches copied the example's moment into every letter). The writer
 * retells it in its own words, fitted to the fact; it states nothing about their site.
 */
export const US_MOMENTS: Record<string, readonly string[]> = {
  order: [
    'someone who wants a cake or a box for Saturday finds you late on Thursday and can only plan to call tomorrow',
    'a customer on a lunch break wants to order for pickup and has to call and hope someone picks up',
    'an office manager ordering for the whole team has to phone it in instead of a few taps',
    'someone choosing between two places at night is more likely to pick the one where they can order right away',
  ],
  book: [
    'a client who finds you at 11 pm cannot grab a free slot and has to remember to call tomorrow',
    'someone between meetings wants to book a time and can only do it by phone during your hours',
    'a new client comparing places on their phone cannot see a free time and take it',
    'a regular who wants the same slot next week has to call instead of booking it in a few seconds',
  ],
  slow: [
    'someone on the street searching for a place nearby is looking at a blank screen',
    'a customer checking your hours from the car keeps waiting for the page',
    'a first-time visitor from Google sees a white page for the first several seconds',
    'someone on a weak mobile signal gives up before your page shows anything',
  ],
  cert: [
    'a new visitor sees the browser warning before they see anything about you',
    'someone about to send you their details is told by the browser that the site is not safe',
    'a customer who clicks your link from Google gets a warning page instead of your site',
  ],
  no_mobile: [
    'on a phone the text is tiny, so a visitor has to zoom and scroll sideways to find your number',
    'someone checking you on their phone sees a shrunken desktop page and cannot tap anything easily',
  ],
  raw_code: ['the first thing a visitor sees is a line of code, which looks like the site is broken'],
  placeholder: [
    'a new customer reads template filler instead of a word about you and wonders if the business is still running',
    'someone comparing two places sees placeholder text on one of them and trusts the other a bit more',
  ],
  broken_media: [
    'someone deciding whether to come in sees empty boxes where your photos should be',
    'a first-time visitor looks for your work and gets broken-image icons instead',
  ],
  broken_links: [
    'someone clicks to see more and lands on an error page, and that is often the last click',
    'a visitor who wants your prices or hours clicks the link and gets "Page not found"',
  ],
};

/** The moment for this lead's main problem (null when there is none for it). */
export function momentFor(problem: string, ordering: boolean, leadId: number): string | null {
  const key = problem === 'no_booking' ? (ordering ? 'order' : 'book') : problem === 'no_https' ? 'cert' : problem;
  const list = US_MOMENTS[key];
  return list?.length ? list[leadId % list.length]! : null;
}

export const isOrderingNiche = (niche: string): boolean => ORDER_NICHE.test(niche);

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
  'СТИЛЬ США (16.11, после 85 писем без ответа: письмо продаёт, а не представляется). Ты пишешь как сильный копирайтер холодных писем: владелец малого бизнеса читает письмо 5 секунд на телефоне. Первая фраза решает, дочитает ли он.',
  'ТЕМА: 2–6 слов, строчными, как записка от человека, а не рассылка: домен или имя + суть («thornestudio.com shows "Not secure"», «ordering on redmereworks.com», «kestrelhouse.com on a phone», «booking at Nick\'s Barber Shop»). Не больше 60 знаков. Тема называет ТЕМУ, а не диагноз: «ordering on <домен>», а не «<домен> no ordering»; без слов no / slow / broken / bad (кроме цитаты "Not secure"). Без «website speed on phones», без заглавных в каждом слове, без «re:», без кликбейта.',
  'ТЕЛО, по порядку (60–100 слов без подвала, короткие абзацы по 1–2 предложения):',
  '1) Приветствие одним словом («Hi,» / «Hello,» / «Hi there,»), отдельной строкой.',
  'ГЛАВНАЯ ПРОБЛЕМА уже выбрана системой (строка ПРЕДЛОЖЕНИЕ): сначала то, что их клиент ВИДИТ сломанным (предупреждение браузера, код или текст-заглушка на странице, битые картинки и ссылки, страница не под телефон, пустой экран при загрузке), потом то, что не видно, но мешает (нет записи/заказа онлайн, телефон не нажимается). Не меняй этот порядок.',
  'ЦИТАТА: если у лида есть строка «ЧТО ВИДНО», процитируй её в факте дословно, в кавычках («the homepage still says "Your Custom Text Here"», «the "Gallery" link opens "Page not found"»). Цитата — самое убедительное в письме: владелец находит её за 10 секунд. Сколько нашла проверка, столько и пиши: одна битая ссылка — «a link», не «links» и не «other links» (16.11: одну битую ссылку письмо превратило в «other links lead to dead ends»).',
  '2) ФАКТ про их сайт — ПЕРВОЕ предложение, с доменом. Факт такой, чтобы владелец проверил его сам за 10 секунд (открыть сайт на телефоне, PageSpeed). Скорость: «Google\'s phone test (PageSpeed) gives <домен> <N> out of 100, and the main content takes about <S> seconds to appear on a typical mobile connection», можно добавить «you can check it yourself on Google\'s PageSpeed test» (словами, без адреса). Запись/заказ: предложение начинается прямо с «I couldn\'t find a way to book online on <домен>» или «I couldn\'t find a way to order online on <домен>» (по этим словам система перепроверяет факт перед отправкой; не «When I open …, I couldn\'t find»). Сертификат: слова «"Not secure"» или «certificate». Не начинай с «I noticed that» и не начинай с себя.',
  '3) ЦЕНА ПРОБЛЕМЫ для них — одно предложение: конкретный момент их клиента в ИХ нише, который логически следует из факта (кофейня: человек на улице ищет кофе рядом и смотрит на пустой экран; торты: кто-то планирует день рождения в 10 вечера и не может заказать до утра; барбер: клиент нашёл вас после закрытия и должен не забыть позвонить завтра; юрист: будущий клиент видит предупреждение безопасности прямо перед тем, как оставить свои данные; салон/студия: записаться можно только звонком в рабочие часы). Общие фразы ЗАПРЕЩЕНЫ (система их ловит): «go elsewhere», «lose customers», «many visitors leave», «can cause», «potential customers». Нужен момент: кто, когда, что делает и что у него не выходит. Не выдумывай статистику и не утверждай как факт, что клиенты ушли: «is unlikely to wait», «has to call», «can\'t order until you open» — да; «you are losing 40 % of customers» — нет.',
  '   Идея момента дана в строке «МОМЕНТ» у лида: перескажи её своими словами под факт, не дословно.',
  '   ДЕТАЛИ ПРИМЕРОВ НЕ ПЕРЕНОСИ: в письме про сайт лида может быть только то, что есть в ЕГО проверке. Не пиши «there\'s a menu», «only Instagram», «a contact form» и т.п., если проверка этого не назвала (16.11: «there\'s a menu» попало в письма двум пекарням без меню).',
  '4) КТО ПИШЕТ — строка «представление» из ГОЛОСА, дословно. В первом письме НЕТ НИ ОДНОЙ ССЫЛКИ (01.12, тест в Gmail: со ссылкой madetobetouched.pages.dev то же письмо ушло в Спам, без неё — во Входящие). Работы покажем, когда ответят.',
  '5) ПРЕДЛОЖЕНИЕ = результат для них + цена + срок: «I can <offer.what> for <offer.price>, usually in 1–2 days.» Цена ровно offer.price, одна на письмо. Ничего сверх offer.what не обещай.',
  '6) ВЫБОР: если есть «ЕЩЁ ЗАМЕТИЛА» — одна фраза «I also noticed <пункт> (and <пункт>); happy to fix those too.» без цен, только пункты из этой строки (конструктор сайта — GoDaddy, Wix, Square — это НЕ проблема и не пункт). Нет строки — фразы нет. Потом строка про новый сайт из ГОЛОСА. Так владелец видит всё, что мы нашли, и выбирает сам: починка, всё сразу или новый сайт.',
  '7) ВОПРОС из ГОЛОСА, дословно, последней строкой. Ответить на него можно одним словом.',
  'ГОЛОС: строки «представление», «новый сайт», «вопрос» система выбирает так, чтобы соседние письма не совпадали: бери их дословно. Факт и цену проблемы пиши каждый раз своими словами (антиспам-фильтры ловят одинаковые тексты).',
  'ПУТЬ Б (offer нет: своего сайта нет или проблема не из прайса): факт («I couldn\'t find a website for <Name>, only <Instagram/Yelp/…>» — только если это есть в данных), цена проблемы одним предложением, представление, «I can put together a simple site with your real <menu/services/hours> and <a booking button/an order option>.», короткий вопрос («Interested?»). Без цены, без превью.',
  'АКТИВНОСТЬ (01.12): у лида есть строка `activity` (живой трафик по Google, реклама, магазин или заказы на сайте, свежие обновления). Очередь уже ставит самых активных первыми: пиши им в первую очередь и делай письмо точным под то, как они пользуются сайтом. Магазин (Shopify, Squarespace Commerce, WooCommerce…): момент клиента — покупатель в их магазине («someone about to buy a pair of frames sees …», «a shopper adding to the cart …»). Живой трафик: можно сказать, что проблема попадается многим («this is the first thing every visitor sees»), но НЕ называй чисел и не пиши, что знаешь их трафик. Сайт без активности и только с «нет записи онлайн» — не пиши, верни «Пропущены: #id — сайт не живой» (такие письма: 0 ответов из 90).',
  'КОМУ НЕ ПИСАТЬ: страница не их сайта (каталог вроде thenearest.org, Yelp, профиль в соцсети), страница одного филиала сети (адрес вида /locations/…, /shops/…: письмо прочтёт не владелец), крупный бренд с магазинами в разных странах. Такого лида пропусти с причиной.',
  'ВЁРСТКА (01.12): каждый пункт 1)–7) — свой абзац, пустая строка между ними. Представление и предложение можно в одном абзаце, но тогда «I also noticed…» и строка про новый сайт идут отдельными абзацами. Абзац не длиннее 2 предложений и 40 слов: на телефоне сплошной блок не читают. Никаких строк из данных лида в тексте (цитата «ЧТО ВИДНО» — только внутри предложения о факте, не отдельной строкой в кавычках).',
  'РЕКЛАМА: если в сигналах лида «платит за рекламу в Google/Meta», момент клиента — человек, который кликнул их рекламу и попал на этот сайт («someone who taps your Google ad lands on …»): они платят за этот клик, и проблема съедает их деньги. Не утверждай сумму и число кликов, их мы не знаем.',
  'НЕЛЬЗЯ в первом письме: начинать с себя («Hi, I\'m Lulu…», «Hello from Europe»); любые цены кроме offer.price; тарифы; ЛЮБЫЕ ссылки (портфолио, демо, pages.dev; PageSpeed называй словами: «Google\'s PageSpeed test»); «hosting is free»; комплименты («great work», «love your»); факты о бизнесе, которых нет в данных; давление и срочность («limited offer», «only today»); пустые фразы («I hope this email finds you well», «I wanted to reach out», «just checking»).',
  'Instagram и контактная форма: 3–4 предложения, начало «Hi! Lulu here, an independent web designer working from Europe.», одна фраза со ссылкой на работы («my work: madetobetouched.pages.dev»), без темы, без подвала, в конце короткий вопрос («Interested?»), без обещания превью.',
  'Подвал CAN-SPAM (имя, сайт, адрес, «reply "no"») НЕ пиши: система сама добавит его в конец. Текст заканчивай вопросом.',
  'Домен пиши как имя (ashbyhub.com), не ссылкой. Оценку называй полностью («8 out of 100»). Английский живой, с артиклями, без длинных тире.',
  'ПРИМЕРЫ (держи структуру, не слова; представление и вопрос у тебя будут из ГОЛОСА; «|» = новый абзац):',
  '— Subject: thornestudio.com shows "Not secure" | Hi, | When I open thornestudio.com, the browser shows a "Not secure" warning before the page: the site uses a self-signed certificate. A potential client sees that warning right before they would send you their details. | I\'m Lulu, a web designer for small businesses. I can install a proper certificate so browsers stop warning your visitors, for $49, usually in 1–2 days. | I also noticed the layout doesn\'t fit phones; happy to fix that too. | Which one should I start with?',
  '— Subject: ordering on redmereworks.com | Hi there, | I couldn\'t find a way to order online on redmereworks.com, so every order is a phone call or a message. Someone who wants a cake for Saturday and finds you late on Thursday can only plan to call tomorrow. | I\'m Lulu; I fix and build websites for local shops and studios. I can set up online ordering on your current site, so customers order themselves, for $129, usually in 1–2 days. | A complete new site is the other option, if you\'ve been thinking about one. | Want me to set it up?',
  '— Subject: kestrelhouse.com on a phone | Hi, | Google\'s phone test (PageSpeed) gives kestrelhouse.com 8 out of 100, and the main content takes about 24 seconds to appear on a typical mobile connection. Someone on the street looking for coffee nearby is unlikely to wait that long; you can check it yourself on Google\'s PageSpeed test. | Lulu here, I build and repair sites for small businesses. I can find what slows your site down on phones, fix it and send you the PageSpeed numbers before and after, for $149, usually in 1–2 days. | I also noticed the phone number can\'t be tapped to call; happy to fix that too. | Should I go ahead? Just reply "yes".',
  '— (путь Б) Subject: a website for Lumen Salon & Spa | Hi, | I couldn\'t find a website for Lumen Salon & Spa, so someone choosing a salon on their phone can\'t see your services or book a time. | I\'m Lulu, a web designer working with small local businesses. I can put together a simple site with your real menu of services and a booking button. | Interested?',
].join('\n');

export const PL_STYLE = [
  'СТИЛЬ ПОЛЬШИ (так писали реально отправленные сообщения студиям Вроцлава).',
  'Начало «Dzień dobry!», дальше «Piszę do <nazwa> — <причина>». Причина одна и конкретная: «własnej strony nie ma, tylko Instagram/Facebook/Booksy» или факт из lead_site (strona nie działa na telefonie, brak certyfikatu HTTPS, brak zapisów online). Оценку в Google называй ТОЛЬКО если она есть в заметках лида, иначе не пиши.',
  'ЕСЛИ lead_site вернул offer (своя strona есть, проблема из прайса): НЕ предлагаем новую stronę zamiast ich strony. Пишем «Mogę <offer.what> — <offer.price>, zwykle w 1–2 dni.» и одну короткую строку «Robię też całe nowe strony, gdyby kiedyś była potrzeba.» Цена только offer.price, без демо и без «Strony od…». Дальше подпись. ИНАЧЕ (своей strony нет) — как ниже, с демо и ценой стron.',
  'Потом одна-две фразы: что делаю для их ниши (strony z mechaniką dla studia: wybór wzoru, zapis na termin) и ссылка на подходящее демо (дай одну, из строки «демо для ниши» в данных лида). Демо — это пример механики, не готовая работа для них.',
  'Цена одной строкой, цены как в портфолио (madetobetouched, PL): «Landing od 700 zł, strona od 1 200 zł.» Предложение: «Jeśli to coś dla Was, chętnie pokażę, jak mogłaby wyglądać Wasza.» Подпись: «Pozdrawiam, Lulu · madetobetouched».',
  'ПОРТФОЛИО в каждом письме: строка «Moje realizacje: madetobetouched.pages.dev» перед подписью (если в письме уже есть демо-ссылка, портфолио всё равно добавь).',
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
  // the channel line decides when there is one (01.12: «You run ads on Google and Facebook» made an e-mail a DM)
  const channel = /\*\*Канал:\*\*\s*([^\n]+)/i.exec(block.body)?.[1];
  const isDm = /instagram|facebook|\bdm\b|форм/i.test(channel ?? block.body.slice(0, 400));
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
    // 01.12: a link in the first e-mail sends it to Gmail's Spam (the same letter without it reached the Inbox); a DM may
    // show our work, never a demo
    const main = body.split(/\n\s*Lulu,\s*madetobetouched/i)[0]!;
    if (!isDm && /https?:\/\/|pages\.dev/i.test(main)) issues.push('ссылка в первом письме: Gmail кладёт такие письма в Спам (тест 01.12), работы покажем в ответе');
    if (isDm && /doba-kawa|pages\.dev/.test(body.replace(/madetobetouched\.pages\.dev/g, ''))) issues.push('в первом сообщении демо-ссылка (в США без ссылок)');
    if (FLATTERY.test(body)) issues.push('комплимент или похвала, которых нет в данных');
    if (words > 150) issues.push(`слишком длинно: ${words} слов (с подвалом, цель до 130)`);
    if (!isDm) {
      // 01.12: three letters came as one block («I'm Lulu… I can… I also noticed… If you'd rather…»): unread on a phone
      const paras = main.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
      const long = paras.find((x) => x.split(/\s+/).length > 45 || ((x.match(/[.!?](?=\s|$)/g) ?? []).length > 3 && x.split(/\s+/).length > 35));
      if (long) issues.push(`сплошной абзац (${long.split(/\s+/).length} слов): разбей по 1–2 предложения`);
      // a line of the lead's data pasted in as it is (01.12: «"the security certificate of your website has expired, …"» on its own line)
      if (paras.some((x) => /^["“«][^"”»]{20,}["”»]\.?$/.test(x))) issues.push('отдельная строка в кавычках: это кусок данных лида, а не текст письма');
    }
    if (!/Lulu/.test(body)) issues.push('нет представления «Lulu»');
    if (!isDm) {
      const subject = (/(?:Тема|Subject)\s*:?\**\s*([^\n]+)/i.exec(block.body)?.[1] ?? '').trim();
      if (subject.length > 60) issues.push(`тема длинная: ${subject.length} знаков (до 60, 2–6 слов)`);
      if (/\b(?:no|slow|broken|bad|poor)\b/i.test(subject.replace(/"[^"]*"/g, ''))) issues.push('тема звучит как диагноз (no/slow/broken): назови тему, например «ordering on <домен>»');
      if (/noticed[^.!?\n]{0,60}\b(?:GoDaddy|Wix|Squarespace|Weebly|Square)\b/i.test(body)) issues.push('конструктор сайта назван проблемой: это не проблема');
      if (/ — |—/.test(body.split(/\n\s*Lulu,\s*madetobetouched/i)[0]!)) issues.push('длинное тире в письме: в живом английском письме его не ставят');
      const generic = /go(?:es|ing)? elsewhere|lose (?:customers|clients)|many visitors leave|can cause|potential customers/i.exec(body);
      if (generic) issues.push(`общая фраза «${generic[0]}»: нужен конкретный момент их клиента`);
      // 16.11: the first sentence is their site, not us («Hi, I'm Lulu, a web designer from Europe» opened 85 letters, 0 replies)
      const first = body.replace(/^\s*(?:hi|hello|hey|dear)(?: there)?[^\n.!?]{0,40}?[,!]\s*/i, '').split(/(?<=[.!?])\s/)[0] ?? '';
      if (/\bLulu\b|web designer|from Europe|my name is/i.test(first)) issues.push('письмо начинается с представления: первой фразой — факт про их сайт');
    }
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
