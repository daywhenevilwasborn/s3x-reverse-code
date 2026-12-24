import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '../services';
import { scoutRhythm, SCOUT_EVERY_HOURS } from '../background';
import { areaCard, areaStates, CARDINAL_AREAS, cardinalMapMarkdown, painArea, pickArea } from './cardinal-map';
import { cardinalMapOf } from './quality';
import { CARDINAL_SCOUT_TITLE } from './system-learning';
import { snapshotAreas } from './cardinal-map';
import { cardinalMapView } from '@modules/habitat/cardinal-view';
import { core, noteCompute, resetComputeUse } from '@main/native/core';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('the Cardinal’s map (14.12)', () => {
  it('describes every part of REVERSE: why, how, where to grow, what to search', () => {
    expect(CARDINAL_AREAS.length).toBeGreaterThanOrEqual(9);
    expect(new Set(CARDINAL_AREAS.map((a) => a.key)).size).toBe(CARDINAL_AREAS.length);
    for (const a of CARDINAL_AREAS) {
      expect(a.why.length).toBeGreaterThan(40);
      expect(a.now.length).toBeGreaterThan(30);
      expect(a.grow.length).toBeGreaterThanOrEqual(3);
      expect(a.queries.length).toBeGreaterThanOrEqual(3);
      for (const q of a.queries) expect(q).toMatch(/^[\x20-\x7e]+$/); // the field writes in English
    }
  });

  it('sends the scout where the gap is biggest, never twice in a row, with new queries each visit', () => {
    app = createTestApp({ now: '2026-12-14T10:00:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    const seen: Record<string, string> = {};
    const turns: Record<string, number> = {};
    // a broken job is the clearest gap in an empty office
    db.prepare("INSERT INTO job_health (job, label, ok, fails, last_error, hint, checked_at) VALUES ('x', 'x', 0, 3, 'e', '', ?)").run('2026-12-14T09:00:00Z');
    db.prepare("INSERT INTO job_health (job, label, ok, fails, last_error, hint, checked_at) VALUES ('y', 'y', 0, 3, 'e', '', ?)").run('2026-12-14T09:00:00Z');
    // knowledge nobody answered for a week is the biggest gap, then the two broken jobs; a part not looked into for 20
    // hours comes back
    for (let i = 0; i < 3; i += 1)
      db.prepare("INSERT INTO archive_items (fingerprint, layer, title, summary, url, created_at, updated_at) VALUES (?, 'knowledge', ?, 's', ?, '2026-12-01T09:00:00Z', '2026-12-01T09:00:00Z')").run(`f${i}`, `t${i}`, `https://a.example/${i}`);
    const pick = () => pickArea(db, app!.clock.now(), (k) => seen[k] ?? null, (k) => turns[k] ?? 0);
    const visit = (key: string) => {
      seen[key] = app!.clock.now().toISOString();
      turns[key] = (turns[key] ?? 0) + 1;
    };
    const first = pick();
    expect(first.area.key).toBe('knowledge');
    expect(first.queries).toHaveLength(3);
    visit('knowledge');
    const second = pick();
    expect(second.area.key).toBe('stability');
    visit('stability');
    expect(pick().area.key).not.toMatch(/^(knowledge|stability)$/);
    app.clock.advanceMinutes(21 * 60);
    const again = pick();
    expect(again.area.key).toBe('knowledge');
    expect(again.queries).not.toEqual(first.queries);
    visit('knowledge');
    const card = areaCard(pick(), areaStates(db, app.clock.now()));
    expect(card).toContain('сломанных фоновых работ: 2');
    expect(card).toContain('Куда расти');
    expect(cardinalMapMarkdown(db, app.clock.now())).toContain('## 1. Офис агентов и распределитель');
    expect(cardinalMapOf(db, app.clock.now()).find((m) => m.name === 'Стабильность и скорость')).toMatchObject({ deficit: 0.5, scoutedAt: null });
  });

  it('the scout goes out every few hours of the owner’s day, one task at a time', () => {
    app = createTestApp({ now: '2026-12-14T09:00:00Z', modules: ['agents', 'habitat'] }); // 10:00 Warsaw
    const svc = agentsService(app.ctx);
    expect(scoutRhythm(app.ctx, svc, app.clock.now())).toBeNull(); // autorun off
    svc.setMeta('autorun', '1');
    const id = scoutRhythm(app.ctx, svc, app.clock.now());
    expect(id).not.toBeNull();
    expect(svc.task(id!).title.startsWith(CARDINAL_SCOUT_TITLE)).toBe(true);
    svc.setTaskState(id!, 'done', 'ok');
    app.clock.advanceMinutes(60);
    expect(scoutRhythm(app.ctx, svc, app.clock.now())).toBeNull(); // too soon
    app.clock.advanceMinutes(SCOUT_EVERY_HOURS * 60);
    expect(scoutRhythm(app.ctx, svc, app.clock.now())).not.toBeNull();
    app.clock.set(new Date('2026-12-14T23:00:00Z')); // midnight in Warsaw: the scout sleeps
    expect(scoutRhythm(app.ctx, svc, app.clock.now())).toBeNull();
  });

  it('keeps the map’s history by day, so «Среда» draws the progress', () => {
    app = createTestApp({ now: '2026-12-14T10:00:00Z', modules: ['agents', 'habitat'] });
    const db = app.ctx.db;
    db.prepare("INSERT INTO job_health (job, label, ok, fails, last_error, hint, checked_at) VALUES ('x', 'x', 0, 3, 'e', '', ?)").run('2026-12-14T09:00:00Z');
    snapshotAreas(db, app.clock.now());
    app.clock.advanceMinutes(24 * 60);
    db.prepare("UPDATE job_health SET ok = 1 WHERE job = 'x'").run(); // repaired the next day
    const v = cardinalMapView(db, app.clock.now());
    expect(v.areas).toHaveLength(CARDINAL_AREAS.length);
    const stability = v.areas.find((a) => a.key === 'stability')!;
    expect(stability.history).toEqual([
      { day: '2026-12-14', readiness: 0.75 },
      { day: '2026-12-15', readiness: 1 },
    ]);
    expect(v.progress.map((p) => p.day)).toEqual(['2026-12-14', '2026-12-15']);
    expect(v.readiness).not.toBeNull();
    expect(v.scout).toMatchObject({ busy: null, held: 'автозапуск офиса выключен' });
  });
});

describe('painArea', () => {
  it('puts every broken job on a part of the map that exists', () => {
    const keys = new Set(CARDINAL_AREAS.map((a) => a.key));
    expect(painArea('engine.6')).toBe('engines');
    expect(painArea('engines')).toBe('engines');
    expect(painArea('agents.stall.1u2bp1f')).toBe('office');
    expect(painArea('crux')).toBe('stability');
    expect(painArea('leads.supply.us')).toBe('stability');
    expect(painArea('pulse.world-ships')).toBe('stability');
    expect(painArea('enginesmith')).toBe('stability');
    for (const job of ['engine.1', 'agents.stall.x', 'backup', 'mail.us', 'gigs.useme']) expect(keys.has(painArea(job))).toBe(true);
  });
  it('the terminals’ part counts quests left undecided or undone for a week: the loop stalls at the gate', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    const db = app.ctx.db;
    const agent = (db.prepare('SELECT id FROM agents LIMIT 1').get() as { id: number }).id;
    let n = 0;
    const quest = (status: string, at: string, doneAt: string | null = null) => {
      const id = Number(db.prepare("INSERT INTO agent_proposals (fingerprint, agent_id, title, brief, why, status, created_at) VALUES (?, ?, 'Квест для терминала: q', '', '', ?, ?)").run(`fp-${n++}`, agent, status, at).lastInsertRowid);
      db.prepare("INSERT INTO archive_quests (proposal_id, who, created_at, done_at) VALUES (?, 'terminal', ?, ?)").run(id, at, doneAt);
    };
    const terminals = () => areaStates(db, app!.clock.now()).find((a) => a.key === 'terminals')!.state;
    expect(terminals().deficit).toBeNull();
    quest('approved', '2026-12-10T10:00:00Z', '2026-12-12T10:00:00Z');
    quest('proposed', '2026-12-13T10:00:00Z');
    quest('approved', '2026-12-13T10:00:00Z');
    quest('proposed', '2026-12-20T10:00:00Z');
    expect(terminals()).toMatchObject({ value: 'квестов терминалу за 30 дней: 4, сделано 1; ждут «да» дольше недели: 1; одобрены и не сделаны за неделю: 1', deficit: 0.5 });
  });
  it('the core’s part says how much of the heavy work ran on the core since the start', () => {
    app = createTestApp({ now: '2026-12-22T10:00:00Z', modules: ['agents'] });
    expect(core()).not.toBeNull();
    resetComputeUse();
    const compute = () => areaStates(app!.ctx.db, app!.clock.now()).find((a) => a.key === 'compute')!.state;
    expect(compute().deficit).toBeNull();
    for (let i = 0; i < 3; i += 1) noteCompute('лаборатория Пульса', true);
    noteCompute('модель ценности лидов', false);
    expect(compute()).toMatchObject({ value: 'на ядре 75 % расчётов с запуска (лаборатория Пульса, модель ценности лидов); на запасном пути: модель ценности лидов 1', deficit: 0.25 });
    resetComputeUse();
  });
});
