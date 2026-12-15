import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { core } from '@main/native/core';
import { FEATURES, fit, fitTs, leadFeatures, leadValueState, score, scoreTs, trainLeadValue } from './lead-value';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const seed = (a: TestApp, answered: number, silent: number): void => {
  const db = a.ctx.db;
  const lead = db.prepare(
    "INSERT INTO leads (name, channel, contact, niche, language, status, notes, screen_detail, search_text, created_at, updated_at) VALUES (?, 'email', ?, ?, 'en', ?, '', ?, '', '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z')",
  );
  const letter = db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at, sent_at) VALUES ('us', 'us', ?, ?, 's', 'b', 'sent', '', '2026-11-02T10:00:00Z', '2026-11-02T15:00:00Z')");
  // answering leads: no booking at a bakery; silent ones: slow sites at a gym (a pattern the model must find)
  for (let i = 0; i < answered + silent; i += 1) {
    const yes = i < answered;
    const detail = JSON.stringify({ problems: yes ? ['no_booking'] : ['slow'], builder: yes ? null : 'Wix', year: 2019 });
    const id = Number(lead.run(`L${i}`, `l${i}@x.example`, yes ? 'bakery' : 'gym', yes ? 'replied' : 'sent', detail).lastInsertRowid);
    letter.run(id, `l${i}@x.example`);
  }
};

describe('the lead value model: which leads answer, on the Rust core (13.12)', () => {
  it('the core and its TypeScript twin give the same weights and scores', () => {
    const x: number[] = [];
    const y: number[] = [];
    for (let i = 0; i < 60; i += 1) {
      const row = FEATURES.map((_, j) => ((i * 7 + j * 3) % 5 === 0 ? 1 : 0));
      x.push(...row);
      y.push(row[0]! && i % 3 ? 1 : 0);
    }
    expect(core()?.value_fit).toBeTypeOf('function');
    const rust = fit(x, y, FEATURES.length, 3);
    expect(rust.engine).toBe('rust');
    const ts = fitTs(x, y, FEATURES.length, 0.05, 1500, 0.3, 3);
    rust.w.forEach((w, i) => expect(w).toBeCloseTo(ts[i]!, 9));
    score(rust.w, x, FEATURES.length).forEach((p, i) => expect(p).toBeCloseTo(scoreTs(ts, x, FEATURES.length)[i]!, 9));
  });

  it('waits without answers and says how many it needs; changes nothing', () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'leads'] });
    seed(app, 0, 50);
    const s = trainLeadValue(app.ctx.db, app.clock.now());
    expect(s).toMatchObject({ state: 'waiting', positives: 0, need: 8, rows: 50 });
    expect((app.ctx.db.prepare('SELECT COUNT(*) AS n FROM lead_value_models').get() as { n: number }).n).toBe(0);
  });

  it('trains once enough leads answered, finds the pattern, and judges itself on held-out leads', () => {
    app = createTestApp({ now: '2026-12-13T07:30:00Z', modules: ['agents', 'leads'] });
    seed(app, 10, 50);
    const s = trainLeadValue(app.ctx.db, app.clock.now());
    expect(s.state).toBe('useful');
    expect(s.auc!).toBeGreaterThan(0.9);
    expect(s.engine).toBe('rust');
    const names = s.top.map((t) => t.feature);
    expect(names).toContain('проблема no_booking');
    // the same day it does not train again
    trainLeadValue(app.ctx.db, app.clock.now());
    expect((app.ctx.db.prepare('SELECT COUNT(*) AS n FROM lead_value_models').get() as { n: number }).n).toBe(1);
    expect(leadValueState(app.ctx.db, app.clock.now()).trainedAt).not.toBeNull();
  });

  it('a lead’s features come from what the site check keeps', () => {
    const f = leadFeatures({ niche: 'Coffee & Bakery', screen_detail: JSON.stringify({ problems: ['slow', 'no_https'], builder: 'Squarespace', year: 2016, signals: { googleAds: true } }) }, new Date('2026-12-13T00:00:00Z'));
    const at = (name: string): number => f[FEATURES.indexOf(name)]!;
    expect(at('проблема slow')).toBe(1);
    expect(at('проблема no_booking')).toBe(0);
    expect(at('сайт на конструкторе')).toBe(1);
    expect(at('возраст © (лет, до 10)')).toBeCloseTo(1);
    expect(at('реклама Google')).toBe(1);
    expect(at('ниша: еда')).toBe(1);
  });
});
