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
});
