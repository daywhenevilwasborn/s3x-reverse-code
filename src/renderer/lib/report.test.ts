import { describe, expect, it } from 'vitest';
import { hollowReport, numberOf, paginate, parseReport, worthPresenting, youtubeId } from './report';
import { easeForm, FORMS, formOf, placeOf, settledForm, springForm, stillForm, type OrbForm } from './presence';

describe('report blocks', () => {
  it('reads numbers the way people write them', () => {
    expect(numberOf('1 200 zł')).toBe(1200);
    expect(numberOf('35%')).toBe(35);
    expect(numberOf('$19')).toBe(19);
    expect(numberOf('1,2 млн')).toBe(1_200_000);
    expect(numberOf('4.5k')).toBe(4500);
    expect(numberOf('нет цифр')).toBeNull();
  });

  it('finds YouTube links', () => {
    expect(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(youtubeId('https://youtu.be/dQw4w9WgXcQ?t=3')).toBe('dQw4w9WgXcQ');
    expect(youtubeId('https://example.com/x')).toBeNull();
  });

  it('pages long text on sentence ends', () => {
    const text = Array.from({ length: 20 }, (_, i) => `Предложение номер ${i} про рынок и цены.`).join(' ');
    const pages = paginate(text);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((p) => p.length <= 460)).toBe(true);
    expect(pages.join(' ')).toBe(text);
  });

  it('turns a table with numbers into a chart and keeps the sources', () => {
    const text = [
      '# Рынок таблиц',
      '## Цены по нишам',
      '| Ниша | Цена |',
      '|---|---|',
      '| Риелторы | $19 |',
      '| Тренеры | $22 |',
      '| Тату | $17 |',
      '',
      'Источник: https://example.com/etsy-report.',
    ].join('\n');
    const r = parseReport(text);
    expect(r.title).toBe('Рынок таблиц');
    const chart = r.blocks.find((b) => b.kind === 'chart');
    expect(chart).toMatchObject({ kind: 'chart', title: 'Цены по нишам' });
    expect(chart && chart.kind === 'chart' ? chart.rows.map((x) => x.value) : []).toEqual([19, 22, 17]);
    expect(r.sources).toEqual(['https://example.com/etsy-report']);
  });

  it('makes a chart from «label — number» lines, a list from plain bullets, media from links', () => {
    const text = [
      '## Доли',
      '- Quest — 70%',
      '- Pico — 12%',
      '- Vision Pro — 5%',
      '## Что важно',
      '- игры и фитнес',
      '- соцсети',
      '## Видео',
      'Трейлер https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      '![шлем](https://example.com/headset.png)',
    ].join('\n');
    const kinds = parseReport(text).blocks.map((b) => b.kind);
    expect(kinds).toEqual(['chart', 'list', 'video', 'image']);
  });

  it('does not put every short answer on the screen', () => {
    expect(worthPresenting('Готово, письмо в черновиках.')).toBe(false);
    expect(worthPresenting('a'.repeat(950))).toBe(true);
  });
});

describe('presence', () => {
  it('takes its form from what it does', () => {
    const base = { mode: 'idle' as const, mine: true, phase: 'sleep' as const, mood: 'idle' as const, task: false };
    expect(formOf(base)).toBe('sleep');
    expect(formOf({ ...base, phase: 'awake' })).toBe('idle');
    expect(formOf({ ...base, mode: 'listening' })).toBe('listening');
    expect(formOf({ ...base, mode: 'speaking', mood: 'paused' })).toBe('speaking');
    expect(formOf({ ...base, task: true })).toBe('working');
    expect(formOf({ ...base, phase: 'presenting', task: true })).toBe('presenting');
    expect(formOf({ ...base, mood: 'paused', task: true })).toBe('paused');
    expect(formOf({ ...base, mood: 'attention' })).toBe('sleep');
    expect(formOf({ ...base, mood: 'attention', phase: 'awake' })).toBe('attention');
    expect(formOf({ ...base, mood: 'working' })).toBe('sleep');
  });

  it('flows between forms instead of switching', () => {
    const half = easeForm(FORMS.sleep, FORMS.thinking, 0.5);
    expect(half.wobble).toBeCloseTo((0.7 + 0.25) / 2);
    expect(half.twist).toBeCloseTo(0.5);
    expect(half.spin).toBeCloseTo((0.22 + 2.2) / 2);
  });

  it('springs between forms: a gentle start, no overshoot, settled in about a second', () => {
    let cur = { ...FORMS.sleep };
    let vel = stillForm();
    const twists: number[] = [];
    for (let i = 0; i < 90; i++) {
      ({ form: cur, vel } = springForm(cur, vel, FORMS.thinking, 1 / 60));
      twists.push(cur.twist);
    }
    // the first frame moves less than the plain ease did (it jumped 4 % of the way at once)
    expect(twists[0]!).toBeLessThan(0.01);
    // always rising toward 1, never past it
    for (let i = 1; i < twists.length; i++) expect(twists[i]!).toBeGreaterThanOrEqual(twists[i - 1]!);
    expect(Math.max(...twists)).toBeLessThanOrEqual(1);
    expect(cur.twist).toBeGreaterThan(0.95);
    // a long frame (window behind others) does not blow up
    const big = springForm(FORMS.idle, stillForm(), FORMS.speaking, 2);
    expect(big.form.ripple).toBeGreaterThan(0.9);
    expect(big.form.ripple).toBeLessThanOrEqual(1);
  });

  it('a flicker of the state does not reshape the glass', () => {
    const st: { shown: OrbForm; next: OrbForm; since: number } = { shown: 'idle', next: 'idle', since: 0 };
    expect(settledForm(st, 'thinking', 1.0)).toBe('idle');
    expect(settledForm(st, 'idle', 1.05)).toBe('idle');
    expect(settledForm(st, 'thinking', 1.1)).toBe('idle');
    expect(settledForm(st, 'thinking', 1.2)).toBe('idle');
    expect(settledForm(st, 'thinking', 1.26)).toBe('thinking');
  });

  it('lives on the stage when the tab is open, bigger in its corner when awake elsewhere, small in the corner otherwise', () => {
    const view = { w: 1600, h: 900 };
    const stage = { x: 500, y: 200, w: 400, h: 400 };
    expect(placeOf('sleep', view, stage)).toEqual(stage);
    expect(placeOf('awake', view, stage)).toEqual(stage);
    expect(placeOf('presenting', view, stage).w).toBeLessThan(100);
    const awake = placeOf('awake', view, null);
    expect(awake.w).toBeGreaterThan(120);
    expect(awake.x + awake.w).toBeGreaterThan(1500); // the corner, not over the screen's content
    expect(placeOf('working', view, null).x).toBeGreaterThan(1400);
  });
});

describe('the name', () => {
  it('acts only on phrases that start with a name', async () => {
    const { addressedPhrase } = await import('./presence');
    expect(addressedPhrase('Лливель, найди цены на таблицы')).toEqual({ text: 'Лливель, найди цены на таблицы', bare: false });
    expect(addressedPhrase('ливель покажи отчёт')).toEqual({ text: 'Лливель, покажи отчёт', bare: false });
    expect(addressedPhrase('Эй, Глаз!')).toEqual({ text: 'Глаз', bare: true });
    expect(addressedPhrase('Ливэль, что нового?')).toEqual({ text: 'Лливель, что нового?', bare: false });
    expect(addressedPhrase('ивель покажи отчёт')?.bare).toBe(false);
    expect(addressedPhrase('Левель')).toEqual({ text: 'Лливель', bare: true });
    expect(addressedPhrase('а глаз у меня болит')).toBeNull();
    expect(addressedPhrase('сегодня хорошая погода')).toBeNull();
  });
});

describe('session screen', () => {
  it('sees the unanswered trust question and nothing else', async () => {
    const { trustPending, plainScreen } = await import('./session-screen');
    const ask = '\x1b[2J\x1b[1mAccessing\x1b[1Cworkspace:\x1b[m ... \x1b[14;2H>\x1b[1CNo,\x1b[1Cexit\x1b[15;4HYes,\x1b[1CI\x1b[1Ctrust\x1b[1Cthis\x1b[1Cfolder\x1b[17;2HEnter to confirm';
    expect(plainScreen(ask)).toContain('Yes, I trust this folder');
    // the raw bytes have cursor moves between the words: the check works on the plain screen
    expect(trustPending(plainScreen(ask))).toBe(true);
    expect(trustPending(plainScreen(ask) + ' ── сессия закрыта (код 1) ──')).toBe(false);
    // answered: the whole session screen follows, whatever its footer says
    expect(trustPending(plainScreen(ask) + ' Welcome back! ' + 'история разговора '.repeat(40))).toBe(false);
    expect(trustPending('> привет\n? for shortcuts')).toBe(false);
  });
});

describe('session questions', () => {
  it('sees a permission question waiting at the bottom of the screen', async () => {
    const { questionPending } = await import('./session-screen');
    expect(questionPending('Bash command\n npm test\nDo you want to proceed?\n❯ 1. Yes\n 2. No, and tell Claude what to do differently (esc)')).toBe(true);
    expect(questionPending('● Готово, тесты зелёные.\n> \n? for shortcuts')).toBe(false);
  });
});

describe('show marks', () => {
  it('takes «[[показать: …]]» out of the words and keeps the section', async () => {
    const { showMarks } = await import('./presence');
    expect(showMarks('Открываю лиды [[показать: Лиды]] и смотрю, кто ответил.')).toEqual({ clean: 'Открываю лиды и смотрю, кто ответил.', targets: ['Лиды'], links: [] });
    expect(showMarks('Без меток.')).toEqual({ clean: 'Без меток.', targets: [], links: [] });
    expect(showMarks('Вот статья [[открыть: https://example.com/h1]] про заголовки.')).toEqual({ clean: 'Вот статья про заголовки.', targets: [], links: ['https://example.com/h1'] });
  });
});

describe('sections by name', () => {
  it('knows the sections a session may show', async () => {
    const { parseIntent } = await import('./intents');
    for (const name of ['Лиды', 'Алтарь', 'Офис', 'Шаблоны', 'Рынок']) {
      const i = parseIntent(`открой ${name}`);
      expect(i.kind, name).toBe('open');
    }
  });
});

describe('questions heard', () => {
  it('knows a question in three languages', async () => {
    const { isQuestion } = await import('./presence');
    expect(isQuestion('Чем отличается h1 от h6?')).toBe(true);
    expect(isQuestion('Czym się różni h1 od h6')).toBe(true);
    expect(isQuestion('what is the difference between h1 and h6')).toBe(true);
    expect(isQuestion('ну давай, пошли дальше')).toBe(false);
    expect(isQuestion('ок')).toBe(false);
  });
});

describe('hollow reports (2026-11-14)', () => {
  it('knows a report that only says the data is missing', () => {
    expect(hollowReport('## Рынок: куда входить\n\n**Недостающие данные** Для формирования ежедневного отчёта мне нужны актуальные измерения из инструмента market board.')).toBe(true);
    expect(hollowReport('Не удалось получить данные рынка: инструмент вернул ошибку.')).toBe(true);
    expect(hollowReport('## Рынок: куда входить\n\nЛучшая ниша недели: budget planner, 4504 продаж в год. Данных достаточно.')).toBe(false);
  });
});
