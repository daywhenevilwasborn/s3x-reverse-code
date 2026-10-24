import { describe, expect, it } from 'vitest';
import { formatSignalNumber, lintDraft, lintSignalLog, MODEL_SIGN, nextModel, nextNumber, type LogEntryLike } from './signal-log';

const e = (number: number, model: LogEntryLike['model'], over: Partial<LogEntryLike> = {}): LogEntryLike => ({ number, platform: 'telegram', thread: '', model, sign: MODEL_SIGN[model], ...over });

describe('signal log rules', () => {
  it('numbers read 001, 002 … and the next one follows the highest', () => {
    expect(formatSignalNumber(7)).toBe('007');
    expect(formatSignalNumber(1042)).toBe('1042');
    expect(nextNumber([])).toBe(1);
    expect(nextNumber([{ number: 3 }, { number: 9 }, { number: 4 }])).toBe(10);
  });

  it('flags the same model twice in a row in one thread, but not across threads or with a gap', () => {
    const log = [e(1, 'Ossorio'), e(2, 'Ossorio'), e(3, 'Qennora'), e(4, 'Ossorio', { platform: 'discord' }), e(5, 'Ossorio', { platform: 'discord' }), e(6, 'Qennora', { platform: 'discord' }), e(7, 'Ossorio', { thread: 'drop-2' }), e(8, 'Ossorio', { thread: 'drop-2' })];
    expect(lintSignalLog(log).map((i) => [i.number, i.rule])).toEqual([
      [2, 'repeat'],
      [5, 'repeat'],
      [8, 'repeat'],
    ]);
  });

  it('flags a sign that does not match the model as an error', () => {
    const [issue] = lintSignalLog([e(1, 'Qennora', { sign: '♠' })]);
    expect(issue).toMatchObject({ number: 1, rule: 'sign', severity: 'error' });
    expect(lintSignalLog([e(1, 'Llivel'), e(2, 'Tenellia')])).toEqual([]);
  });

  it('works whatever the order the entries arrive in, and judges a draft against the others', () => {
    const log = [e(3, 'Qennora'), e(1, 'Ossorio'), e(2, 'Ossorio')];
    expect(lintSignalLog(log).map((i) => i.number)).toEqual([2]);
    expect(lintDraft([e(1, 'Ossorio')], e(2, 'Ossorio'))).toHaveLength(1);
    expect(lintDraft([e(1, 'Ossorio')], e(2, 'Llivel'))).toEqual([]);
  });

  it('suggests a model that is not the last one, preferring the one used longest ago', () => {
    expect(nextModel([], 'telegram')).toBe('Llivel');
    const log = [e(1, 'Llivel'), e(2, 'Ossorio'), e(3, 'Qennora')];
    expect(nextModel(log, 'telegram')).toBe('Tenellia');
    expect(nextModel([...log, e(4, 'Tenellia')], 'telegram')).toBe('Llivel');
    expect(nextModel(log, 'discord')).toBe('Llivel');
    // a suggestion never breaks the rotation rule
    for (let i = 0; i < 12; i += 1) {
      const history: LogEntryLike[] = [];
      for (let n = 1; n <= i; n += 1) history.push(e(n, nextModel(history, 'telegram')));
      expect(lintSignalLog(history)).toEqual([]);
    }
  });
});
