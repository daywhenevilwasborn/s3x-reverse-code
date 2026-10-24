import { addDays, isDayKey, weekdayIndex, type DayKey } from '@shared/dates';
import type { TaskPriority, TaskRepeat } from '@shared/domain';

/**
 * Quick-add parser for one-line tasks (Ctrl+N), Russian-first with English fallbacks:
 *   «Позвонить в пекарню завтра в 14:00 !1 #пекарня»
 *   «Счёт Northside 25.10»  «Отчёт каждую неделю пт»  «Бэкап через 3 дня»
 * Recognised fragments are removed from the title.
 */
export interface QuickTask {
  title: string;
  dueOn: DayKey | null;
  dueTime: string | null;
  priority: TaskPriority;
  repeat: TaskRepeat;
  /** `#word` — matched against project titles by the caller. */
  projectHint: string | null;
}

const B = '(?<=^|\\s)';
const E = '(?=\\s|$)';

const WEEKDAY_WORDS: [RegExp, number][] = [
  [/^(пн|понедельник|понедельника|mon|monday)$/i, 0],
  [/^(вт|вторник|вторника|tue|tuesday)$/i, 1],
  [/^(ср|среда|среду|среды|wed|wednesday)$/i, 2],
  [/^(чт|четверг|четверга|thu|thursday)$/i, 3],
  [/^(пт|пятница|пятницу|пятницы|fri|friday)$/i, 4],
  [/^(сб|суббота|субботу|субботы|sat|saturday)$/i, 5],
  [/^(вс|воскресенье|воскресенья|sun|sunday)$/i, 6],
];

function weekdayOf(word: string): number | null {
  for (const [re, idx] of WEEKDAY_WORDS) if (re.test(word)) return idx;
  return null;
}

/** Next date (today included) that falls on the given weekday (0 = Monday). */
export function nextWeekday(today: DayKey, weekday: number): DayKey {
  return addDays(today, (weekday - weekdayIndex(today) + 7) % 7);
}

export function parseQuickTask(input: string, today: DayKey): QuickTask {
  let text = ` ${input.trim()} `;
  let dueOn: DayKey | null = null;
  let dueTime: string | null = null;
  let priority: TaskPriority = 2;
  let repeat: TaskRepeat = 'none';
  let projectHint: string | null = null;

  const take = (re: RegExp, onMatch: (m: RegExpExecArray) => boolean | void): void => {
    const m = re.exec(text);
    if (!m) return;
    if (onMatch(m) === false) return;
    text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
  };

  take(new RegExp(`${B}(каждый день|ежедневно|every day|daily)${E}`, 'iu'), () => {
    repeat = 'daily';
  });
  take(new RegExp(`${B}(каждую неделю|еженедельно|every week|weekly)${E}`, 'iu'), () => {
    repeat = 'weekly';
  });
  take(new RegExp(`${B}!([123])${E}`, 'u'), (m) => {
    priority = Number(m[1]) as TaskPriority;
  });
  take(new RegExp(`${B}(!!!|!!)${E}`, 'u'), (m) => {
    priority = m[1] === '!!!' ? 1 : 2;
  });
  take(new RegExp(`${B}#([\\p{L}\\p{N}_.-]+)${E}`, 'u'), (m) => {
    projectHint = m[1]!;
  });
  take(new RegExp(`${B}(?:(?:в|at)\\s+)?([01]?\\d|2[0-3]):([0-5]\\d)${E}`, 'iu'), (m) => {
    dueTime = `${m[1]!.padStart(2, '0')}:${m[2]}`;
  });
  take(new RegExp(`${B}(?:через|in)\\s+(\\d{1,3})\\s+(дн[яеь]й?|день|days?)${E}`, 'iu'), (m) => {
    dueOn = addDays(today, Number(m[1]));
  });
  take(new RegExp(`${B}(?:через|in)\\s+(?:(\\d{1,2})\\s+)?(недел[юиь]|недель|weeks?)${E}`, 'iu'), (m) => {
    dueOn = addDays(today, 7 * Number(m[1] ?? 1));
  });
  take(new RegExp(`${B}(?:до\\s+)?(послезавтра)${E}`, 'iu'), () => {
    dueOn = addDays(today, 2);
  });
  take(new RegExp(`${B}(?:до\\s+)?(сегодня|today)${E}`, 'iu'), () => {
    dueOn = today;
  });
  take(new RegExp(`${B}(?:до\\s+)?(завтра|tomorrow)${E}`, 'iu'), () => {
    dueOn = addDays(today, 1);
  });
  take(new RegExp(`${B}(\\d{4}-\\d{2}-\\d{2})${E}`, 'u'), (m) => {
    if (!isDayKey(m[1])) return false;
    dueOn = m[1]!;
  });
  take(new RegExp(`${B}(?:до\\s+)?(\\d{1,2})[./](\\d{1,2})(?:[./](\\d{4}))?${E}`, 'u'), (m) => {
    const year = m[3] ? Number(m[3]) : Number(today.slice(0, 4));
    let key = `${year}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
    if (!isDayKey(key)) return false;
    if (!m[3] && key < today) key = `${year + 1}${key.slice(4)}`;
    if (!isDayKey(key)) return false;
    dueOn = key;
  });
  // weekday words may appear anywhere; scan word by word
  if (dueOn === null) {
    const words = text.split(/\s+/).filter(Boolean);
    for (let i = 0; i < words.length; i += 1) {
      const weekday = weekdayOf(words[i]!);
      if (weekday === null) continue;
      dueOn = nextWeekday(today, weekday);
      const prev = words[i - 1]?.toLowerCase();
      const remove = prev === 'в' || prev === 'во' || prev === 'до' || prev === 'on' ? 2 : 1;
      words.splice(i - (remove - 1), remove);
      text = ` ${words.join(' ')} `;
      break;
    }
  }
  if (dueTime !== null && dueOn === null) dueOn = today;

  return { title: text.replace(/\s+/g, ' ').trim(), dueOn, dueTime, priority, repeat, projectHint };
}

/**
 * Due date of the next occurrence of a repeating task completed on `completedOn`.
 * Daily: the day after max(due, completion). Weekly: keeps the weekday, first one after completion.
 */
export function nextOccurrence(dueOn: DayKey | null, repeat: TaskRepeat, completedOn: DayKey): DayKey | null {
  if (repeat === 'none') return null;
  const base = dueOn ?? completedOn;
  if (repeat === 'daily') return addDays(base > completedOn ? base : completedOn, 1);
  let next = addDays(base, 7);
  while (next <= completedOn) next = addDays(next, 7);
  return next;
}
