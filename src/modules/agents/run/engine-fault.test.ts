import { describe, expect, it } from 'vitest';
import { engineFault } from './runner';

describe('no lesson from an engine’s failure (23.12)', () => {
  it('an empty answer, a limit or the network is the engine’s; links and figures are the agent’s', () => {
    expect(engineFault('пустой ответ даже после напоминания')).toBe(true);
    expect(engineFault('движок вернул 429')).toBe(true);
    expect(engineFault('ссылки без источника: 2')).toBe(false);
    expect(engineFault('цифры расходятся с источниками')).toBe(false);
    expect(engineFault('цикл остановлен: одно и то же 3 раза')).toBe(false);
  });
});
