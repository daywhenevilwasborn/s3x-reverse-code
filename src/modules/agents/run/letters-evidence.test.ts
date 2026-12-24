import { describe, expect, it } from 'vitest';
import { writerNotes } from './recipes/letters';

describe('what a writer reads about a lead', () => {
  it('the owner’s notes, without what was guessed about the site from its code', () => {
    const notes = [
      '[finder 2026-12-11] score 5: нет мобильной версии; © 2019',
      'active on Instagram',
      'site-check [2026-12-11]: placeholder, no_tel (записи/заказа нет)',
      'finding: noticed leftover template text on your homepage',
      'site-check видно placeholder: "Your Custom Text Here"',
      'страна сайта: US (GA 30316)',
      'сигналы: платит за рекламу в Google (тег AW-)',
      'активность 6: платит за рекламу в Google',
      'presend [2026-12-12]: факты подтверждены',
    ].join('\n');
    expect(writerNotes(notes)).toBe('[finder 2026-12-11]\nactive on Instagram\nстрана сайта: US (GA 30316)');
    expect(writerNotes('finding: x')).toBe('—');
  });
});
