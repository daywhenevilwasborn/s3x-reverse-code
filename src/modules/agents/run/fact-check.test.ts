import { describe, expect, it } from 'vitest';
import { checkFacts, factBlock } from './fact-check';

const pages = [
  { n: 1, url: 'https://a.pl/cennik', text: 'Cennik. Landing page od 1 500 zł. Hosting 240 zł rocznie. Wsparcie 99 zł miesięcznie.' },
  { n: 2, url: 'https://b.com/report', text: 'In 2025, 68% of small businesses had a website. Median price $2,400.' },
];

describe('fact check of a research report', () => {
  it('lets through figures that are on the cited page, in any spelling', () => {
    const report = '# Цены\n\nЛендинг стоит от 1500 zł [1]. 68% малого бизнеса имеют сайт [2], медиана $2 400 [2].\n\n## Источники\n[1] Cennik — https://a.pl/cennik';
    expect(checkFacts(report, pages)).toEqual([]);
  });

  it('flags a number that is not on the cited page', () => {
    const issues = checkFacts('Лендинг стоит от 3 000 zł [1].', pages);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ kind: 'missing', n: 1, number: '3 000' });
  });

  it('does not flag our own figures the task handed over, in a row that cites someone else’s page (23.12)', () => {
    const row = '| cert / SSL | от 1 500 zł (1 точка) | $49 / 149 zł | оставить | [1] |';
    expect(checkFacts(row, pages).map((i) => i.number)).toEqual(['49', '149']);
    const brief = 'Наши цены: cert $49, no_https $49. Польша: cert 149 zł, no_https 149 zł.';
    expect(checkFacts(row, pages, brief)).toEqual([]);
    // a figure that is neither on the page nor in the task is still flagged
    expect(checkFacts('| cert | от 3 000 zł | $49 / 149 zł | [1] |', pages, brief).map((i) => i.number)).toEqual(['3 000']);
  });

  it('lets a worked-out figure through only when it names the figures it comes from (27.12)', () => {
    const seen = (s: string) => checkFacts(s, pages).map((i) => i.number);
    expect(seen('| CMS | 99 – 240 zł, медиана 170 zł (посчитано: 99 и 240) | [1] |')).toEqual([]);
    expect(seen('| CMS | медиана 170 zł netto (посчитано из 99 zł и 240 zł) | [1] |')).toEqual([]);
    // no mark, a mark with nothing behind it, a figure outside its own base, an invented base: all still flagged
    expect(seen('| CMS | медиана 170 zł | [1] |')).toEqual(['170']);
    expect(seen('| CMS | медиана 170 zł (посчитано по рынку) | [1] |')).toEqual(['170']);
    expect(seen('| CMS | медиана 900 zł (посчитано: 99 и 240) | [1] |')).toEqual(['900']);
    expect(seen('| CMS | медиана 170 zł (посчитано: 99 и 310) | [1] |')).toEqual(['310']);
  });

  it('flags «в месяц» when the page says «rocznie»', () => {
    const issues = checkFacts('Хостинг обходится в 240 zł в месяц [1].', pages);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.kind).toBe('period');
    expect(issues[0]!.detail).toMatch(/в месяц.*в год/);
    expect(checkFacts('Хостинг 240 zł в год [1], поддержка 99 zł в месяц [1].', pages)).toEqual([]);
    // «в год» / «за год» / «/ч» were never read as a period until (a JS word boundary after a Cyrillic letter never holds)
    expect(checkFacts('Поддержка стоит 99 zł за год [1].', pages)[0]).toMatchObject({ kind: 'period' });
    expect(checkFacts('Поддержка стоит 99 zł/ч [1].', pages)[0]).toMatchObject({ kind: 'period' });
  });

  it('flags a citation of a page that was never read, and ignores list numbers, headings and the sources list', () => {
    const issues = checkFacts('## Блок 2: рынок\n1. Сайт есть у 68% [2]. Цены растут [7].\n\n## Источники\n[1] Cennik 2024 — https://a.pl', pages);
    expect(issues.map((i) => i.kind)).toEqual(['unknown']);
  });

  it('reads «2,4 тыс» as 2400 and stays quiet without read pages', () => {
    expect(checkFacts('Медиана около 2,4 тыс долларов [2].', pages)).toEqual([]);
    expect(checkFacts('Цена 9999 zł [1].', [])).toEqual([]);
  });

  it('writes a short block for the owner', () => {
    const block = factBlock(checkFacts('Хостинг 240 zł в месяц [1]. Лендинг от 3000 zł [1].', pages));
    expect(block).toMatch(/^⚠ Сверка цифр/);
    expect(block.split('\n')[1]).toMatch(/в месяц/);
  });
});
