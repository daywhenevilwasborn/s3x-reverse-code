/**
 * What was said, as a command (Rose-style) or as a question for the model. Pure text in, intent out: easy to test, nothing here touches the app.
 */
export type Intent =
  | { kind: 'present' }
  | { kind: 'status' }
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'hush' }
  | { kind: 'next' }
  | { kind: 'back' }
  | { kind: 'close' }
  | { kind: 'yes' }
  | { kind: 'no' }
  | { kind: 'tidy' }
  | { kind: 'history' }
  | { kind: 'look'; source: 'screen' | 'camera'; text: string }
  | { kind: 'wake'; on: boolean }
  | { kind: 'browse'; query: string }
  | { kind: 'persona'; who: 'llivel' | 'eye' }
  | { kind: 'open'; module: string; label: string }
  | { kind: 'pipeline'; slug: string; label: string }
  | { kind: 'work'; agent: string; label: string; title: string; text: string; confidence: number }
  | { kind: 'ask'; text: string };

const norm = (text: string): string =>
  text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[.,!?;:«»"'()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Words people say → modules of the app. */
const MODULES: [RegExp, string, string][] = [
  [/поиск лидов|искать лидов|финдер/, 'finder', 'Поиск лидов'],
  [/лид/, 'leads', 'Лиды'],
  [/шаблон/, 'templates', 'Шаблоны'],
  [/оферт|предложени/, 'bids', 'Оферты'],
  [/заказ/, 'gigs', 'Заказы'],
  [/задач/, 'tasks', 'Задачи'],
  [/проект/, 'projects', 'Проекты'],
  [/алтар|одобр/, 'altar', 'Алтарь'],
  [/пульс|мемкоин|крипт/, 'pulse', 'Пульс'],
  [/разведк|осинт|досье/, 'osint', 'Разведка'],
  [/рын/, 'market', 'Рынок'],
  [/сегодня/, 'today', 'Сегодня'],
  [/сводк|главн|дашборд/, 'dashboard', 'Сводка'],
  [/памят|заметк/, 'notes', 'Память'],
  [/сигнал/, 'signals', 'Сигналы'],
  [/контент|пост/, 'content', 'Контент'],
  [/сайт\S* с портфолио|портфолио|посещаемост|кто (за)?ходил/, 'portfolio', 'Сайт с портфолио'],
  [/работ(ы|ах)(?![а-яё])/, 'works', 'Работы'],
  [/сайт/, 'site', 'Сайт'],
  [/контрол|качеств|проверк/, 'quality', 'Контроль качества'],
  [/настройк/, 'settings', 'Настройки'],
  [/фронт|звонк|флорид/, 'frontoffice', 'Фронт-офис США'],
  [/деньг|финанс|расход|доход/, 'money', 'Деньги'],
  [/систем/, 'system', 'Система'],
  [/офис|агент/, 'agents', 'Офис агентов'],
];

const PIPELINES: [RegExp, string, string][] = [
  [/здоровь|испытан|проверк[ауи]? офис/, 'health', 'Здоровье офиса'],
  [/письм|рассылк/, 'letters', 'Письма лидам'],
  [/недел|стратег/, 'weekly', 'Недельный круг'],
  [/демо|сайты/, 'demos', 'Демо под показ'],
];

export function parseIntent(raw: string): Intent {
  const t = norm(raw);
  if (!t) return { kind: 'ask', text: raw.trim() };
  if (/^(замолчи|тихо|хватит|молчи|стоп|не надо говорить|помолчи)$/.test(t)) return { kind: 'hush' };
  if (/^(закрой|закрыть|убери|свернуть|сверни|назад|выйти|выход|очисти|очистить|очисти экран)( отчет| витрину| это| экран)?$/.test(t)) return { kind: 'close' };
  // short answers to «показать?» (the caller only uses them while something is offered)
  if (/^(да|ага|давай|конечно|покажи|показывай|выведи|да покажи|да давай|давай покажи|угу|ок|окей)$/.test(t)) return { kind: 'yes' };
  if (/^(нет|не надо|потом|позже|не сейчас|не|нет спасибо)$/.test(t)) return { kind: 'no' };
  if (/^(разложи|разложить|разложи по полочкам|приберись|упорядочь)( все| отчет| блоки)?$/.test(t)) return { kind: 'tidy' };
  if (/^(история|покажи историю|прошлые отчеты|что ты показывала)$/.test(t)) return { kind: 'history' };
  // «посмотри на экран», «что у меня на экране», «глянь, что тут не так»: she looks at the screen and answers about it
  if (/(посмотри|взгляни|глянь|посмотреть|смотри)( сюда| ка)?( на| в)? (мой |этот )?(экран|монитор)|что (у меня |сейчас |тут )*(на|в) (экране|мониторе)|что ты видишь( на экране)?$|видишь (мой )?экран|(прочитай|прочти) (с|что на) экран/.test(t)) return { kind: 'look', source: 'screen', text: raw.trim() };
  // «посмотри на меня», «что у меня в руке», «глянь в камеру»: one camera frame (only when the camera is switched on in Settings)
  if (/(посмотри|взгляни|глянь|смотри)( ка)? (на меня|в камеру|через камеру|сюда в камеру)|что (у меня|я держу) в рук|что я держу|что (ты )?видишь (в|через) камер|видишь меня|как я выгляжу|(включи|открой) камеру/.test(t)) return { kind: 'look', source: 'camera', text: raw.trim() };
  // the browser inside REVERSE: «загугли …», «найди в интернете …», «открой сайт …», «открой браузер»
  const web = /^(?:загугли|погугли|найди в интернете|поищи в интернете|открой сайт|открой в браузере|открой страницу)\s+(.+)$/.exec(raw.trim().replace(/^[^\wа-яё]+/i, ''));
  if (web) return { kind: 'browse', query: web[1]!.trim() };
  if (/браузер/.test(t) && /(открой|покажи|включи|запусти|^браузер)/.test(t) && t.split(' ').length <= 5) return { kind: 'browse', query: 'https://duckduckgo.com' };
  // «переключись на Глаза», «дай Глаза», «позови Llivel»
  const who = /^(?:переключись|переключи|перейди|дай|позови|давай)(?: на| мне)?\s+(глаз[ау]?|лливель|ливель)$/.exec(t);
  if (who) return { kind: 'persona', who: /глаз/.test(who[1]!) ? 'eye' : 'llivel' };
  if (/^(не слушай|перестань слушать|выключи слух|не слушай меня)$/.test(t)) return { kind: 'wake', on: false };
  if (/^(слушай (меня|имя|свое имя)|слушай всегда|включи слух)$/.test(t)) return { kind: 'wake', on: true };
  if (/^(дальше|далее|следующий|следующее|следующий блок|давай дальше)$/.test(t)) return { kind: 'next' };
  if (/^(предыдущий|предыдущее|вернись|прошлый|обратно)$/.test(t)) return { kind: 'back' };
  if (/(поставь на паузу|пауза|останови (офис|работу|все|агентов)|приостанови)/.test(t) && !/сними|продолж/.test(t)) return { kind: 'pause' };
  if (/(продолж|возобнови|сними с паузы|снова работай|запусти офис|включи офис)/.test(t)) return { kind: 'resume' };
  const run = /^(запусти|запуск|включи|стартуй|начни)( конвейер)?\s+(.+)$/.exec(t);
  if (run) {
    const hit = PIPELINES.find(([re]) => re.test(run[3]!));
    if (hit) return { kind: 'pipeline', slug: hit[1], label: hit[2] };
  }
  if (/(покажи|выведи|открой|представь|презентуй|давай).*(отчет|отчеты|отчетов|витрин|результат|что готово)|^что готово$|^покажи что готово$/.test(t)) return { kind: 'present' };
  const open = /^(открой|перейди( в| на| к)?|покажи|зайди в|давай)\s+(раздел |вкладку |страницу )?(.+)$/.exec(t);
  if (open) {
    const hit = MODULES.find(([re]) => re.test(open[4]!));
    if (hit && open[4]!.split(' ').length <= 3) return { kind: 'open', module: hit[1], label: hit[2] };
  }
  if (/(что (сейчас )?(в|на) офис|сводк[ауи] (по )?офис|как дела в офисе|что ждет (моего )?да|что в работе|доложи|статус офиса|что нового|что с офисом)/.test(t) || t === 'статус' || t === 'доклад') return { kind: 'status' };
  const work = classifyWork(raw, t);
  if (work) return work;
  return { kind: 'ask', text: raw.trim() };
}

/**
 * Tier 3 of the router (a classifier picks among fixed options with a probability): a request that asks for real work
 * (make / write / collect / analyse) goes to the agent whose area it names, as a task. Questions and chat stay with the quick model.
 * Code only, no model: instant and free. Returns null unless the match is clear (confidence ≥ 0.6).
 */
const WORK_VERB = /^(?:лливель |слушай |так |ну |давай |пожалуйста |можешь |сможешь )*(сделай|создай|собери|подготовь|напиши|составь|разбери|проанализируй|проверь|найди|сверстай|набросай|придумай|сформируй|оформи|сгенерируй|исследуй)(?=\s|$)\s*(.*)$/;
const AREAS: [RegExp, string, string][] = [
  [/заказ|useme|fiverr/, 'hunter', 'Охотник'],
  [/письм|оферт|рассылк|ответ клиент/, 'letters', 'Автор писем'],
  [/рилс|reels|tiktok|тикток|пост|сценари|тгк|телеграм|дискорд/, 'scriptwriter', 'Сценарист'],
  [/промпт|nano banana|картинк|изображени|видео для/, 'prompter', 'Промпт-мастер'],
  [/референс|inspo|вдохновен/, 'curator', 'Куратор референсов'],
  [/сайт|лендинг|страниц|демо|верстк/, 'web', 'Веб-сборщик'],
  [/3d|blender|glb|модел[ьи]/, 'model3d', '3D-сборщик'],
  [/конкурент|рынок|ниш/, 'scout', 'Разведчик'],
  [/безопасност|уязвимост|owasp|утечк/, 'security', 'Страж безопасности'],
  [/тест|typecheck|качеств|код/, 'qa', 'Контролёр качества'],
  [/недел|цифр|статистик|метрик/, 'analyst', 'Аналитик'],
  [/памят|заметк|obsidian/, 'memory', 'Хранитель'],
];

const GOAL = /^(?:лливель |llivel |слушай |так |давай )*(?:цель|задача офису|поставь цель|cel|zadanie dla biura)\s*[:\-—]?\s*(.+)$/;
const RESEARCH = /^(?:лливель |слушай |так |ну |давай |пожалуйста |можешь |сможешь )*(?:исследуй|сделай исследование|проведи исследование|собери исследование|изучи в интернете|найди в интернете|zbadaj|zrób research|zrób badanie|sprawdź w internecie)(?=\s|$)\s*(.*)$/;

export function classifyWork(raw: string, normalized = norm(raw)): Extract<Intent, { kind: 'work' }> | null {
  const clean = raw.trim().replace(/^(?:лливель|llivel)[,\s]*/i, '');
  // a goal goes to the headquarters (Llivel plans it into a conveyor of agents)
  const g = GOAL.exec(normalized);
  if (g && (g[1] ?? '').trim().split(' ').length >= 2) {
    const goal = clean.replace(/^(?:слушай|так|давай)[,\s]+/i, '').replace(/^(?:цель|задача офису|поставь цель|cel|zadanie dla biura)\s*[:\-—]?\s*/i, '');
    return { kind: 'work', agent: 'llivel', label: 'Штаб', title: `Цель: ${goal}`.slice(0, 160), text: raw.trim(), confidence: 0.95 };
  }
  // research on the open web goes to the researcher, whatever the topic
  const r = RESEARCH.exec(normalized);
  if (r && (r[1] ?? '').trim().split(' ').length >= 2) {
    return { kind: 'work', agent: 'researcher', label: 'Исследователь', title: clean.slice(0, 120), text: raw.trim(), confidence: 0.9 };
  }
  const m = WORK_VERB.exec(normalized);
  if (!m) return null;
  const hits = AREAS.filter(([re]) => re.test(m[2] ?? ''));
  if (hits.length !== 1) return null; // none or ambiguous: the quick model decides what to do
  const [, agent, label] = hits[0]!;
  const rest = (m[2] ?? '').trim();
  const confidence = rest.split(' ').length >= 3 ? 0.9 : 0.6;
  return { kind: 'work', agent, label, title: raw.trim().replace(/^лливель[,\s]*/i, '').slice(0, 120), text: raw.trim(), confidence };
}
