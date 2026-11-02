/**
 * How the letter writers write. The style is taken from the letters that were really sent (batches of 15–21 Oct 2026),
 * not invented: short, one concrete reason, a free preview, no prices in the first USA message, a different wording for every lead.
 * `lintDraft` checks a finished draft by code, so a letter that breaks the style is flagged before a human sees it.
 */

export type LetterRegion = 'us' | 'pl';

export const US_STYLE = [
  'СТИЛЬ США (так писали реально отправленные письма, держись его).',
  'E-mail: 4–5 предложений, не больше 90 слов в теле. Тема короткая и конкретная, про их сайт («Fern Yoga website on phones», «Pinwheels: "Not secure" on your site», «A website for Lumen Salon & Spa»), без обмана и без «re:».',
  'Тело: «Hi, I\'m Lulu, an independent web designer working remotely from Europe.» → что именно заметила: домен и факт из lead_site (предупреждение браузера о сертификате, «Not secure» без HTTPS, © год и сборщик вроде Wix, не подстроен под телефон, нет записи или заказа онлайн) или «I couldn\'t find a website for <Name>» → последствие для их клиента одной фразой → «I can build a free preview with your real <menu/services/hours> and <a booking button/an order option>. Want me to send it?» → пустая строка → подвал.',
  'Instagram и контактная форма: 3–4 предложения, начало «Hi! Lulu here, an independent web designer working from Europe.», без темы, без подвала, в конце вопрос «Want me to send it?».',
  'В ПЕРВОМ сообщении НЕ писать: цены и тарифы (Starter/Standard/Plus называют только после ответа), демо-ссылки, сроки, «hosting is free», комплименты («great work», «strong reputation», «love your»), факты о бизнесе, которых нет в данных лида. Подписи в теле нет: представление «I\'m Lulu» уже в первой фразе.',
  'Каждому лиду свои слова: порядок и формулировки меняй, смысл один (антибот-проверки Gmail и Facebook цепляются за одинаковые тексты).',
  'Подвал в каждом e-mail, дословно и последним: «Lulu, madetobetouched / https://madetobetouched.pages.dev / ul. Przykładowa 1, 00-001 Wrocław, Poland / If you\'d rather not hear from me, reply "no" and I won\'t write again.»',
  'ПРИМЕРЫ (отправленные): ',
  '— Subject: Fern Yoga website on phones. Hi, I\'m Lulu, an independent web designer working remotely from Europe. On a phone, wickhamhouse.yoga doesn\'t adapt to the screen and there\'s no booking on the page, so visitors may leave. I can build a free preview with your classes and a booking button so you can compare. Want me to send it?',
  '— Subject: A website for Lumen Salon & Spa. Hi, I\'m Lulu, an independent web designer working remotely from Europe. I couldn\'t find a website for Lumen, so new clients can\'t see your services or book from search. I can make a free preview of a clean page with your real menu of services and a booking button. Want to see it?',
  '— Instagram: Hi! Lulu here, an independent web designer working from Europe. I couldn\'t find a site for MAP Coffee, only Instagram, so someone searching "coffee near me" doesn\'t get your menu or hours. I\'d like to build a free preview of a first page with your real details so you can see how it would look. Interested?',
].join('\n');

export const PL_STYLE = [
  'СТИЛЬ ПОЛЬШИ (так писали реально отправленные сообщения студиям Вроцлава).',
  'Начало «Dzień dobry!», дальше «Piszę do <nazwa> — <причина>». Причина одна и конкретная: «własnej strony nie ma, tylko Instagram/Facebook/Booksy» или факт из lead_site (strona nie działa na telefonie, brak certyfikatu HTTPS, brak zapisów online). Оценку в Google называй ТОЛЬКО если она есть в заметках лида, иначе не пиши.',
  'Потом одна-две фразы: что делаю для их ниши (strony z mechaniką dla studia: wybór wzoru, zapis na termin) и ссылка на подходящее демо (дай одну, из строки «демо для ниши» в данных лида). Демо — это пример механики, не готовая работа для них.',
  'Цена одной строкой, как в отправленных: «Strony od 1 500 zł, z zapisami od 3 500 zł.» Предложение: «Jeśli to coś dla Was, chętnie pokażę, jak mogłaby wyglądać Wasza.» Подпись: «Pozdrawiam, Lulu · madetobetouched».',
  'Форма «Wy/Wasza», живой разговорный польский без канцелярита, 4–6 коротких строк. Глаголы от первого лица БЕЗ рода: «Robię», «Buduję», «Powstało», «Piszę», «Widzę»; НИКОГДА «zrobiłem/zrobiłam», «zbudowałem», «napisałem» (отправитель не называет пол).',
  'НЕ добавлять: подвал CAN-SPAM, блок отписки, адрес, юридические приписки, английский. Каждому лиду свои слова (смысл один), без выдуманных фактов.',
  'ПРИМЕР (отправленный): Dzień dobry! Piszę do Nettle tattoo shop — 4,9 w Google, a własnej strony nie ma, tylko Instagram. Buduję strony dla studiów tatuażu z mechaniką: klient przypina wzory, zaznacza miejsce na mapie ciała, widzi wycenę i wolne terminy. Powstało pokazowe studio KRESKA, wystarczą dwie minuty: https://kreska-tatuaz.pages.dev. Strony od 1 500 zł, z zapisami od 3 500 zł. Jeśli to coś dla Was, chętnie pokażę, jak mogłaby wyglądać Wasza. Pozdrawiam, Lulu · madetobetouched',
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
  const parts = text.split(/^(?=##\s*Лид\s*#)/m).filter((p) => /^##\s*Лид\s*#/.test(p));
  return parts.map((p) => ({ heading: (p.split('\n', 1)[0] ?? '').replace(/^##\s*/, '').trim(), body: p }));
}

const FLATTERY = /great work|strong reputation|amazing|fantastic|impressive|love (what|your)|beautiful (shop|studio|cafe)|awesome|wonderful/i;
const GENDERED = /\b(zrobiłem|zrobiłam|zbudowałem|zbudowałam|napisałem|napisałam|widziałem|widziałam|trafiłem|trafiłam|stworzyłem|stworzyłam)(?=\s|[.,!?]|$)/i;

function textOf(body: string): string {
  const m = body.match(/\*\*Текст:\*\*\s*([\s\S]*)$/i) ?? body.match(/Текст:\s*([\s\S]*)$/i);
  return (m?.[1] ?? body).trim();
}

/** Style problems of one draft; an empty list means it follows the style. */
export function lintDraft(block: DraftBlock, region: LetterRegion): string[] {
  const issues: string[] = [];
  const body = textOf(block.body);
  const isDm = /instagram|facebook|dm|форм/i.test(block.body.slice(0, 400));
  const words = body.replace(/\s+/g, ' ').split(' ').filter(Boolean).length;
  if (region === 'us') {
    const footer = /Przykładowa 1/.test(body) && /reply "no"|reply \\?"no\\?"/i.test(body);
    if (!isDm && !footer) issues.push('нет подвала CAN-SPAM (адрес и «reply "no"»)');
    if (isDm && /Przykładowa 1/.test(body)) issues.push('в Instagram/DM подвал не нужен');
    if (!isDm && !/(Тема|Subject)\s*:?\**\s*\S/i.test(block.body)) issues.push('нет темы письма');
    if (/\$\s?\d/.test(body)) issues.push('в первом сообщении названа цена (цены только после ответа)');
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
