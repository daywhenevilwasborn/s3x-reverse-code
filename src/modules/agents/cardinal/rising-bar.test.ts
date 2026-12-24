import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { areaStates } from './cardinal-map';
import { BAR_STEPS, barOf, risingBarPass } from './rising-bar';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

/** The map's history of one part: `n` days up to today with this gap. */
function held(t: TestApp, area: string, n: number, deficit = 0): void {
  const put = t.ctx.db.prepare("INSERT OR REPLACE INTO cardinal_area_days (day, area, value, deficit) VALUES (?, ?, '', ?)");
  for (let i = 0; i < n; i += 1) put.run(new Date(t.clock.now().getTime() - i * 86_400_000).toISOString().slice(0, 10), area, deficit);
}

describe('the bar rises (23.12)', () => {
  it('a part that held its bar for a week gets the next step, once a week, up to the last one', () => {
    app = createTestApp({ now: '2026-12-23T10:00:00Z', modules: ['agents', 'habitat'] });
    const pass = () => risingBarPass(app!.ctx, app!.clock.now());
    held(app, 'office', 6);
    expect(pass()).toBe(0); // six days are not a week
    held(app, 'office', 7);
    expect(pass()).toBe(1);
    expect(barOf(app.ctx.db, 'office.unseen')).toBe(0.4);
    expect(barOf(app.ctx.db, 'office.taken')).toBe(0.7);
    expect(barOf(app.ctx.db, 'judging.keys')).toBe(0.8);
    expect(pass()).toBe(0); // the new step has to be held a week too
    app.clock.advanceDays(7);
    held(app, 'office', 7, 0.1);
    expect(pass()).toBe(0); // a gap: nothing rises, nothing falls
    expect(barOf(app.ctx.db, 'office.unseen')).toBe(0.4);
    for (let i = 0; i < 5; i += 1) {
      app.clock.advanceDays(7);
      held(app, 'office', 7);
      pass();
    }
    expect(barOf(app.ctx.db, 'office.unseen')).toBe(BAR_STEPS['office.unseen'].at(-1));
  });

  it('an undone step stays down for a month, and the switch stops the rising', () => {
    app = createTestApp({ now: '2026-12-23T10:00:00Z', modules: ['agents', 'habitat'] });
    const pass = () => risingBarPass(app!.ctx, app!.clock.now());
    held(app, 'judging', 7);
    expect(pass()).toBe(1);
    const row = app.ctx.db.prepare("SELECT id FROM decision_journal WHERE kind = 'mech.bar.raise' ORDER BY id DESC LIMIT 1").get() as { id: number };
    app.ctx.actions.undo(row.id);
    expect(barOf(app.ctx.db, 'judging.keys')).toBe(0.8);
    app.clock.advanceDays(8);
    held(app, 'judging', 7);
    expect(pass()).toBe(0);
    app.clock.advanceDays(30);
    held(app, 'judging', 7);
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, risingBar: false } });
    expect(pass()).toBe(0);
    app.ctx.settings.update('reverse', { mechanics: { ...app.ctx.settings.get().reverse.mechanics, risingBar: true } });
    expect(pass()).toBe(1);
  });
});

describe('knowledge counts when somebody answered it (23.12)', () => {
  it('found is not enough: a card older than a week needs an answer; the answer is taken back in the journal', async () => {
    app = createTestApp({ now: '2026-12-23T10:00:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const put = db.prepare("INSERT INTO archive_items (fingerprint, layer, title, summary, url, created_at, updated_at) VALUES (?, ?, 't', 's', 'https://a.example', ?, ?)");
    const add = (n: string, at: string, layer = 'knowledge') => Number(put.run(n, layer, at, at).lastInsertRowid);
    const a = add('a', '2026-12-10T10:00:00Z');
    const b = add('b', '2026-12-11T10:00:00Z');
    add('c', '2026-12-12T10:00:00Z');
    add('d', '2026-12-12T10:00:00Z');
    add('fresh', '2026-12-22T10:00:00Z');
    const raw = add('raw', '2026-12-12T10:00:00Z', 'raw');
    const state = () => areaStates(db, app!.clock.now()).find((x) => x.key === 'knowledge')!.state;
    expect(state()).toMatchObject({ deficit: 1, value: 'знания старше недели: 4, получили ответ 0, из них изменили систему 0' });
    const settle = app.ctx.actions.definition('archive.settle')!;
    const run = (item: number, how: string) => settle.execute({ item, how, note: 'коммит abc1234', from: 'eye' } as never);
    run(a, 'taken');
    expect(state().deficit).toBe(0.5);
    run(b, 'dropped');
    expect(state()).toMatchObject({ deficit: 0, value: 'знания старше недели: 4, получили ответ 2, из них изменили систему 1' });
    expect(() => run(raw, 'taken')).toThrow(/не знание/);
  });
});
