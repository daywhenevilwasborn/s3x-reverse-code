import { afterEach, describe, expect, it } from 'vitest';
import type { DeskEvent } from '@shared/events';
import { viewOf } from '@shared/graph';
import { runSchedulerTick } from '@main/scheduler';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from '@modules/leads/contract';
import { loadDemoData } from '@modules/settings/main';
import { dashboardContract } from './contract';

let app: TestApp;
afterEach(() => app?.close());

describe('dashboard graph', () => {
  it('reads projects, leads, tasks and signals from the real modules', async () => {
    app = createTestApp();
    loadDemoData(app.ctx);
    const { graph, today } = await app.client(dashboardContract).graph();
    expect(today).toBe('2026-10-15');
    const types = new Set(graph.nodes.map((n) => n.type));
    expect(types).toEqual(new Set(['project', 'lead', 'task', 'signal']));
    // demo: a follow-up one day late is not an anomaly yet, a duplicate-free lead set is calm
    expect(viewOf(graph).fragments).toBe(graph.nodes.length);
    expect(graph.edges.some((e) => e.a.startsWith('task:') && e.b.startsWith('project:'))).toBe(true);
  });

  it('marks an overdue follow-up as an anomaly (glitch)', async () => {
    app = createTestApp();
    const leads = app.client(leadsContract);
    const lead = await leads.create({ name: 'Late Studio', channel: 'email', url: 'https://late.example' });
    await leads.markSent({ leadId: lead.id, kind: 'initial', templateId: null, variantId: null });
    app.clock.advanceDays(12);
    const { graph } = await app.client(dashboardContract).graph();
    const node = graph.nodes.find((n) => n.id === `lead:${lead.id}`)!;
    expect(node.kind).toBe('glitch');
    expect(node.anomaly).toBe('overdue');
  });

  it('works with only the dashboard module (no data modules)', async () => {
    app = createTestApp({ modules: ['dashboard'] });
    expect((await app.client(dashboardContract).graph()).graph.nodes).toEqual([]);
  });
});

describe('real events', () => {
  it('a due follow-up and a surfaced task are announced once, never on idle', async () => {
    app = createTestApp();
    loadDemoData(app.ctx);
    const seen: DeskEvent[] = [];
    app.ctx.events.addSink((e) => e.type === 'activity:added' && seen.push(e));
    runSchedulerTick(app.ctx);
    const kinds = seen.map((e) => (e.type === 'activity:added' ? e.kind : ''));
    expect(kinds).toContain('lead.followup_due');
    expect(kinds).toContain('task.surfaced');
    const count = seen.length;
    runSchedulerTick(app.ctx);
    expect(seen.length).toBe(count);
  });

  it('every activity entry is also a live event with its record id', async () => {
    app = createTestApp();
    const seen: DeskEvent[] = [];
    app.ctx.events.addSink((e) => e.type === 'activity:added' && seen.push(e));
    const lead = await app.client(leadsContract).create({ name: 'Live', channel: 'email' });
    expect(seen.find((e) => e.type === 'activity:added' && e.kind === 'lead.created')).toMatchObject({ refId: lead.id, module: 'leads' });
  });
});
