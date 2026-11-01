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
  | { kind: 'open'; module: string; label: string }
  | { kind: 'pipeline'; slug: string; label: string }
  | { kind: 'ask'; text: string };

const norm = (text: string): string =>
  text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[.,!?;:«»"'()\[\]]/g, ' ')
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
  [/сегодня/, 'today', 'Сегодня'],
  [/сводк|главн|дашборд/, 'dashboard', 'Сводка'],
  [/памят|заметк/, 'notes', 'Память'],
  [/сигнал/, 'signals', 'Сигналы'],
  [/контент|пост/, 'content', 'Контент'],
  [/работ(ы|ах)\b|портфолио/, 'works', 'Работы'],
  [/сайт/, 'site', 'Сайт'],
  [/контрол|качеств|проверк/, 'quality', 'Контроль качества'],
  [/настройк/, 'settings', 'Настройки'],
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
  if (/^(закрой|закрыть|убери|свернуть|сверни|назад|выйти|выход)( отчет| витрину| это)?$/.test(t)) return { kind: 'close' };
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
  return { kind: 'ask', text: raw.trim() };
}
