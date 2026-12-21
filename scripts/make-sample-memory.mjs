// node scripts/make-sample-memory.mjs <dir>
// A made-up shared memory (an index, theme shelves and notes that link each other) for the demo preview and the
// screenshots: the preview must never read the real memory of the computer it runs on.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DAY = 86_400_000;
const SHELVES = [
  ['work', 'Рабочий процесс', 34, ['Проверка перед отправкой', 'Чек-лист запуска', 'Отчёт недели', 'Порядок веток', 'Разбор ошибки']],
  ['design', 'Дизайн-система', 38, ['Палитра', 'Сетка', 'Состояния кнопок', 'Ритм анимаций', 'Типографика']],
  ['sites', 'Сайты-примеры', 30, ['Кофейня «Ziarno»', 'Пекарня «Zakwas»', 'Студия йоги', 'Портфолио фотографа', 'Магазин керамики']],
  ['code', 'Код и архитектура', 42, ['Границы модулей', 'Миграции', 'Два движка базы', 'Ядро на Rust', 'Очередь подтверждений']],
  ['agents', 'Агенты', 32, ['Экзамен', 'Лестница доверия', 'Уроки', 'Защита от чужих команд', 'Бюджет запросов']],
  ['research', 'Исследования', 26, ['Шейдеры', 'Доставляемость писем', 'Доступность', 'Скорость страниц', 'Поиск по заметкам']],
  ['refs', 'Справочник', 20, ['Горячие клавиши', 'Команды сборки', 'Форматы файлов', 'Часовые пояса', 'Словарь терминов']],
];

export function makeSampleMemory(dir, now = Date.now()) {
  let seed = 11;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  mkdirSync(dir, { recursive: true });
  const notes = SHELVES.flatMap(([id, , count, titles]) =>
    Array.from({ length: count }, (_, i) => ({ shelf: id, slug: `note_${id}_${i + 1}`, title: i < titles.length ? titles[i] : `${titles[i % titles.length]} · ${Math.floor(i / titles.length) + 1}` })),
  );
  for (const n of notes) {
    const near = notes.filter((x) => x.shelf === n.shelf && x !== n);
    const links = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => (rnd() < 0.7 ? pick(near) : pick(notes)).slug);
    const file = join(dir, `${n.slug}.md`);
    writeFileSync(file, `---\nname: ${n.slug}\ndescription: ${n.title}\n---\n\nПример заметки «${n.title}».\n\n${links.map((l) => `[[${l}]]`).join(' ')}\n`);
    const at = new Date(now - Math.floor(rnd() * 60) * DAY);
    utimesSync(file, at, at);
  }
  for (const [id] of SHELVES) writeFileSync(join(dir, `hub_${id}.md`), notes.filter((n) => n.shelf === id).map((n) => `- [${n.title}](${n.slug}.md)`).join('\n'));
  writeFileSync(join(dir, 'MEMORY.md'), SHELVES.map(([id, title]) => `- [${title}](hub_${id}.md)`).join('\n'));
  return notes.length;
}

if (process.argv[1]?.endsWith('make-sample-memory.mjs')) {
  if (!process.argv[2]) throw new Error('usage: node scripts/make-sample-memory.mjs <dir>');
  console.log(`> sample memory: ${makeSampleMemory(process.argv[2])} notes`);
}
