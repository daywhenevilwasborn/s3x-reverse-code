import { describe, expect, it } from 'vitest';
import en from '../i18n/en-dict.json';
import pl from '../i18n/pl-dict.json';
import { makeTranslator } from '../i18n/translator';

const polish = makeTranslator('pl', pl as Record<string, string>);
const english = makeTranslator('en', en as Record<string, string>);

describe('Polish interface layer', () => {
  it('translates whole texts, keeps the spaces around them', () => {
    expect(polish('Настройки')).toBe('Ustawienia');
    expect(polish('  Офис агентов ')).toBe('  Biuro agentów ');
  });
  it('translates texts with values inside, keeping the values', () => {
    expect(polish('Задача #12')).toBe('Zadanie #12');
    expect(polish('Проект #3 «Сайт MIRRA»: этап → правки')).toBe('Projekt #3 «Сайт MIRRA»: etap → poprawki');
  });
  it('translates the fixed piece of a text React split into nodes', () => {
    expect(polish('Задачи на сегодня ·')).toBe('Zadania na dziś ·');
  });
  it('lists, values inside, plural numbers and months', () => {
    expect(polish('E-mail · Телефон · Сайт')).toBe('E-mail · Telefon · Strona');
    expect(polish('Dolnośląskie · лидов: 120')).toBe('Dolnośląskie · leadów: 120');
    expect(polish('10 дней назад')).toBe('10 dni temu');
    expect(polish('3 варианта')).toBe('3 warianty');
    expect(polish('8 вариантов')).toBe('8 wariantów');
    expect(polish('14 окт')).toBe('14 paź');
    expect(polish('5 ждут «да»')).toBe('5 czeka na «tak»');
    expect(polish('сильная причина: 57')).toBe('mocny powód: 57');
  });
  it('a whole-text pattern wins over cutting the text at « · »', () => {
    expect(polish('сильных лидов: 313 · оферты молчат: 50 · ответили: 0')).toBe('mocnych leadów: 313 · oferty milczą: 50 · odpowiedzieli: 0');
    expect(polish('> 1 действие ждёт подтверждения')).toBe('> 1 działanie czeka na potwierdzenie');
  });
  it('a list inside a pattern value is translated piece by piece', () => {
    expect(polish('Лаборатория уже проверяет вперёд 6 стратегий с условием мира (сессия или SOL): если условия важны, они поднимутся по лестнице сами.'))
      .toBe('Laboratorium sprawdza już naprzód 6 strategii z warunkiem świata (sesja albo SOL): jeśli warunki są ważne, same wejdą wyżej po drabinie.');
    expect(polish('Сейчас не спят: Европа, США. Новых монет за час: 9 (120% от обычного часа за двое суток) — это пульс самих мемкоинов, главный «мировой» показатель для нас.'))
      .toContain('Teraz nie śpią: Europa, USA.');
  });
  it('leaves unknown and non-Russian texts alone', () => {
    expect(polish('Tidemark Tattoos')).toBeNull();
    expect(polish('какой-то текст из базы, которого нет в словаре')).toBeNull();
  });
});

describe('English interface layer', () => {
  it('whole texts, values, lists', () => {
    expect(english('Настройки')).toBe('Settings');
    expect(english('  Офис агентов ')).toBe("  Agents' office ");
    expect(english('Проект #3 «Сайт MIRRA»: этап → правки')).toMatch(/^Project #3 “Сайт MIRRA”: stage → /);
    expect(english('E-mail · Телефон · Сайт')).toBe('E-mail · Phone · Website');
  });
  it('counted words follow English, not Russian', () => {
    expect(english('1 день')).toBe('1 day');
    expect(english('21 день')).toBe('21 days');
    expect(english('1 лид')).toBe('1 lead');
    expect(english('14 окт')).toBe('14 Oct');
  });
  it('headings in capitals, a name with its state', () => {
    expect(english('КЛЮЧ ГЛАЗА')).toBe("THE EYE'S KEY");
    expect(english('Оценка: ключи и экзамены: экзамен ключей: 83 %; в норме')).toBe('Judging: keys and exams: exam of the keys: 83 %; normal');
    expect(english('Импульс +20% за 15 мин · +200/−20 · 2 ч')).toBe('Momentum +20% in 15 min · +200/−20 · 2 h');
  });
  it('half a sentence is not translated', () => {
    expect(english('Сайт: переделать шапку к пятнице')).toBeNull();
  });
  it('a text that is not in the dictionary stays Russian', () => {
    expect(english('какой-то текст из базы, которого нет в словаре')).toBeNull();
  });
});
