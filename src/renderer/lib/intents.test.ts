import { describe, expect, it } from 'vitest';
import { parseIntent } from './intents';

describe('parseIntent', () => {
  it('hears the commands of a voice assistant', () => {
    expect(parseIntent('Покажи отчёт')).toEqual({ kind: 'present' });
    expect(parseIntent('покажи мне последние отчеты')).toEqual({ kind: 'present' });
    expect(parseIntent('Что готово?')).toEqual({ kind: 'present' });
    expect(parseIntent('поставь на паузу')).toEqual({ kind: 'pause' });
    expect(parseIntent('Продолжай работать')).toEqual({ kind: 'resume' });
    expect(parseIntent('сними с паузы')).toEqual({ kind: 'resume' });
    expect(parseIntent('Замолчи')).toEqual({ kind: 'hush' });
    expect(parseIntent('Дальше')).toEqual({ kind: 'next' });
    expect(parseIntent('закрой отчёт')).toEqual({ kind: 'close' });
    expect(parseIntent('что сейчас в офисе?')).toEqual({ kind: 'status' });
    expect(parseIntent('Доложи')).toEqual({ kind: 'status' });
  });

  it('opens a section and starts a conveyor by name', () => {
    expect(parseIntent('открой лиды')).toEqual({ kind: 'open', module: 'leads', label: 'Лиды' });
    expect(parseIntent('перейди на настройки')).toEqual({ kind: 'open', module: 'settings', label: 'Настройки' });
    expect(parseIntent('покажи поиск лидов')).toMatchObject({ kind: 'open', module: 'finder' });
    expect(parseIntent('запусти конвейер письма')).toEqual({ kind: 'pipeline', slug: 'letters', label: 'Письма лидам' });
    expect(parseIntent('запусти здоровье офиса')).toMatchObject({ kind: 'pipeline', slug: 'health' });
  });

  it('leaves everything else to the model', () => {
    expect(parseIntent('Помоги придумать подпись к рилсу про MIRRA')).toEqual({ kind: 'ask', text: 'Помоги придумать подпись к рилсу про MIRRA' });
    expect(parseIntent('открой мне глаза на проблему с рассылкой письмами по всему городу')).toMatchObject({ kind: 'ask' });
    expect(parseIntent('')).toMatchObject({ kind: 'ask' });
  });

  it('routes real work to the agent whose area it names, and keeps questions and unclear asks with the quick model', () => {
    expect(parseIntent('сделай мне три идеи для рилс про хром')).toMatchObject({ kind: 'work', agent: 'scriptwriter' });
    expect(parseIntent('Лливель, найди свежие заказы на сайты')).toMatchObject({ kind: 'ask' }); // two areas: orders and sites
    expect(parseIntent('найди свежие заказы по 3d')).toMatchObject({ kind: 'ask' });
    expect(parseIntent('подготовь письмо лиду из Вроцлава')).toMatchObject({ kind: 'work', agent: 'letters' });
    expect(parseIntent('Лливель, цель: найти трёх клиентов на лендинг во Вроцлаве за неделю')).toMatchObject({ kind: 'work', agent: 'llivel', title: 'Цель: найти трёх клиентов на лендинг во Вроцлаве за неделю' });
    expect(parseIntent('исследуй цены веб-студий в Польше на лендинги')).toMatchObject({ kind: 'work', agent: 'researcher' });
    expect(parseIntent('сделай исследование рынка сайтов для барберов')).toMatchObject({ kind: 'work', agent: 'researcher' });
    expect(parseIntent('цель')).not.toMatchObject({ agent: 'llivel' });
    expect(parseIntent('Cel: krótki raport o cenach landing page w Polsce')).toMatchObject({ kind: 'work', agent: 'llivel', title: 'Цель: krótki raport o cenach landing page w Polsce' });
    expect(parseIntent('zbadaj ceny stron internetowych w Polsce')).toMatchObject({ kind: 'work', agent: 'researcher' });
    expect(parseIntent('что такое хром?')).toMatchObject({ kind: 'ask' });
    expect(parseIntent('сделай красиво')).toMatchObject({ kind: 'ask' });
  });
});

describe('presence commands', () => {
  it('reads answers to «показать?» and the screen commands', () => {
    expect(parseIntent('Да, покажи')).toEqual({ kind: 'yes' });
    expect(parseIntent('потом')).toEqual({ kind: 'no' });
    expect(parseIntent('разложи')).toEqual({ kind: 'tidy' });
    expect(parseIntent('история')).toEqual({ kind: 'history' });
    expect(parseIntent('очисти экран')).toEqual({ kind: 'close' });
    expect(parseIntent('не слушай')).toEqual({ kind: 'wake', on: false });
    expect(parseIntent('слушай имя')).toEqual({ kind: 'wake', on: true });
    expect(parseIntent('да, но сначала проверь письма').kind).not.toBe('yes');
  });
});

describe('looking at the screen (2026-11-14)', () => {
  it('hears a request to look at the screen and keeps the question', () => {
    for (const said of ['Посмотри на экран', 'посмотри на экран, что тут не так?', 'глянь на мой экран', 'что у меня на экране', 'Что ты видишь?', 'прочитай с экрана ошибку']) {
      expect(parseIntent(said)).toEqual({ kind: 'look', source: 'screen', text: said });
    }
  });
  it('hears a request to look through the camera', () => {
    for (const said of ['Посмотри на меня', 'что у меня в руке?', 'глянь в камеру', 'что я держу']) {
      expect(parseIntent(said)).toEqual({ kind: 'look', source: 'camera', text: said });
    }
  });
  it('does not take other requests for a look', () => {
    expect(parseIntent('посмотри лиды').kind).not.toBe('look');
    expect(parseIntent('что на рынке').kind).not.toBe('look');
    expect(parseIntent('открой экран настроек').kind).not.toBe('look');
  });
  it('opens the new sections by voice', () => {
    expect(parseIntent('открой фронт-офис')).toMatchObject({ kind: 'open', module: 'frontoffice' });
    expect(parseIntent('открой деньги')).toMatchObject({ kind: 'open', module: 'money' });
    // «работы» never matched until 11.12: a JS word boundary does not hold after a Cyrillic letter
    expect(parseIntent('открой работы')).toMatchObject({ kind: 'open', module: 'works' });
  });
});

describe('browser commands', () => {
  it('opens the browser by voice', () => {
    expect(parseIntent('загугли разница h1 и h6')).toEqual({ kind: 'browse', query: 'разница h1 и h6' });
    expect(parseIntent('открой сайт example.com')).toEqual({ kind: 'browse', query: 'example.com' });
    expect(parseIntent('открой браузер').kind).toBe('browse');
  });
});

describe('who answers', () => {
  it('switches between Лливель and the Eye by voice', () => {
    expect(parseIntent('переключись на Глаза')).toEqual({ kind: 'persona', who: 'eye' });
    expect(parseIntent('позови Лливель')).toEqual({ kind: 'persona', who: 'llivel' });
    expect(parseIntent('Пожалуйста, браузер мне открой').kind).toBe('browse');
  });
});
