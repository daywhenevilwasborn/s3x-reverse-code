import { describe, expect, it } from 'vitest';
import { toPolish } from './live-translate';

describe('Polish interface layer', () => {
  it('translates whole texts, keeps the spaces around them', () => {
    expect(toPolish('Настройки')).toBe('Ustawienia');
    expect(toPolish('  Офис агентов ')).toBe('  Biuro agentów ');
  });
  it('translates texts with values inside, keeping the values', () => {
    expect(toPolish('Задача #12')).toBe('Zadanie #12');
    expect(toPolish('Проект #3 «Сайт MIRRA»: этап → правки')).toBe('Projekt #3 «Сайт MIRRA»: etap → poprawki');
  });
  it('translates the fixed piece of a text React split into nodes', () => {
    expect(toPolish('Задачи на сегодня ·')).toBe('Zadania na dziś ·');
  });
  it('lists, values inside, plural numbers and months', () => {
    expect(toPolish('E-mail · Телефон · Сайт')).toBe('E-mail · Telefon · Strona');
    expect(toPolish('Dolnośląskie · лидов: 120')).toBe('Dolnośląskie · leadów: 120');
    expect(toPolish('10 дней назад')).toBe('10 dni temu');
    expect(toPolish('3 варианта')).toBe('3 warianty');
    expect(toPolish('8 вариантов')).toBe('8 wariantów');
    expect(toPolish('14 окт')).toBe('14 paź');
    expect(toPolish('5 ждут «да»')).toBe('5 czeka na «tak»');
    expect(toPolish('сильная причина: 57')).toBe('mocny powód: 57');
  });
  it('a whole-text pattern wins over cutting the text at « · »', () => {
    expect(toPolish('сильных лидов: 313 · оферты молчат: 50 · ответили: 0')).toBe('mocnych leadów: 313 · oferty milczą: 50 · odpowiedzieli: 0');
    expect(toPolish('> 1 действие ждёт подтверждения')).toBe('> 1 działanie czeka na potwierdzenie');
  });
  it('a list inside a pattern value is translated piece by piece', () => {
    expect(toPolish('Лаборатория уже проверяет вперёд 6 стратегий с условием мира (сессия или SOL): если условия важны, они поднимутся по лестнице сами.'))
      .toBe('Laboratorium sprawdza już naprzód 6 strategii z warunkiem świata (sesja albo SOL): jeśli warunki są ważne, same wejdą wyżej po drabinie.');
    expect(toPolish('Сейчас не спят: Европа, США. Новых монет за час: 9 (120% от обычного часа за двое суток) — это пульс самих мемкоинов, главный «мировой» показатель для нас.'))
      .toContain('Teraz nie śpią: Europa, USA.');
  });
  it('leaves unknown and non-Russian texts alone', () => {
    expect(toPolish('Tidemark Tattoos')).toBeNull();
    expect(toPolish('какой-то текст из базы, которого нет в словаре')).toBeNull();
  });
});
