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
