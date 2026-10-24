import { describe, expect, it } from 'vitest';
import { nextOccurrence, parseQuickTask } from './quick-add';

const today = '2026-10-15'; // Thursday

describe('quick-add parser', () => {
  it('extracts date, time, priority and project', () => {
    expect(parseQuickTask('Позвонить в пекарню завтра в 14:00 !1 #пекарня', today)).toEqual({
      title: 'Позвонить в пекарню',
      dueOn: '2026-10-16',
      dueTime: '14:00',
      priority: 1,
      repeat: 'none',
      projectHint: 'пекарня',
    });
  });

  it('understands dd.mm (rolling over to next year), ISO dates and relative days', () => {
    expect(parseQuickTask('Счёт Northside 25.10', today).dueOn).toBe('2026-10-25');
    expect(parseQuickTask('Налоги до 10.01', today)).toMatchObject({ title: 'Налоги', dueOn: '2027-01-10' });
    expect(parseQuickTask('Бэкап 2026-11-02', today).dueOn).toBe('2026-11-02');
    expect(parseQuickTask('Бэкап через 3 дня', today)).toMatchObject({ title: 'Бэкап', dueOn: '2026-10-18' });
    expect(parseQuickTask('Отчёт через неделю', today).dueOn).toBe('2026-10-22');
  });

  it('maps weekdays to the next matching date and repeats', () => {
    expect(parseQuickTask('Созвон с Ольгой в пятницу', today)).toMatchObject({ title: 'Созвон с Ольгой', dueOn: '2026-10-16' });
    expect(parseQuickTask('Планёрка пн каждую неделю', today)).toMatchObject({ title: 'Планёрка', dueOn: '2026-10-19', repeat: 'weekly' });
    expect(parseQuickTask('Разбор почты ежедневно', today)).toMatchObject({ title: 'Разбор почты', repeat: 'daily', dueOn: null });
  });

  it('a time alone means today; plain text stays untouched', () => {
    expect(parseQuickTask('Отправить макет 18:30', today)).toMatchObject({ dueOn: today, dueTime: '18:30' });
    expect(parseQuickTask('Купить нитки для бирок', today)).toEqual({
      title: 'Купить нитки для бирок',
      dueOn: null,
      dueTime: null,
      priority: 2,
      repeat: 'none',
      projectHint: null,
    });
  });
});

describe('repeating tasks', () => {
  it('daily: the day after the later of due date and completion', () => {
    expect(nextOccurrence('2026-10-10', 'daily', today)).toBe('2026-10-16');
    expect(nextOccurrence('2026-10-20', 'daily', today)).toBe('2026-10-21');
    expect(nextOccurrence(null, 'daily', today)).toBe('2026-10-16');
  });

  it('weekly: keeps the weekday and lands after the completion day', () => {
    expect(nextOccurrence('2026-10-13', 'weekly', today)).toBe('2026-10-20');
    expect(nextOccurrence('2026-09-29', 'weekly', today)).toBe('2026-10-20');
    expect(nextOccurrence('2026-10-15', 'weekly', today)).toBe('2026-10-22');
    expect(nextOccurrence('2026-10-15', 'none', today)).toBeNull();
  });
});
