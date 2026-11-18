import { describe, expect, it } from 'vitest';
import { buildGraph, directionMatches, fragmentIndex, layoutRows, neighboursOf, pathBetween, seeded, viewOf, type GraphInput, type LeadRow } from './graph';

const lead = (id: number, over: Partial<LeadRow> = {}): LeadRow => ({ id, name: `Lead ${id}`, status: 'new', url: `https://x${id}.example`, notes: '', nextFollowUpOn: null, followUpsSent: 0, updatedAt: '2026-10-15T10:00:00Z', ...over });

const input = (over: Partial<GraphInput> = {}): GraphInput => ({
  today: '2026-10-16',
  leads: [],
  projects: [],
  tasks: [],
  signals: [],
  ...over,
});

describe('archetypes', () => {
  it('hush = quiet, pulse = activity, frame = scheduled, glitch = anomaly', () => {
    const g = buildGraph(
      input({
        leads: [
          lead(1, { status: 'queued' }),
          lead(2, { status: 'replied' }),
          lead(3, { status: 'sent', nextFollowUpOn: '2026-10-18', url: 'https://a' }),
          lead(4, { status: 'sent', nextFollowUpOn: '2026-10-10', url: 'https://b' }),
          lead(5, { name: 'Unknown sender', url: 'https://c' }),
          lead(6, { notes: 'delivery failed: mailbox full', url: 'https://d' }),
          lead(7, { status: 'paused', url: 'https://e' }),
        ],
      }),
    );
    const kind = (id: number) => g.nodes.find((n) => n.id === `lead:${id}`)!;
    expect(kind(1).kind).toBe('hush');
    expect(kind(2).kind).toBe('pulse');
    expect(kind(3).kind).toBe('frame');
    expect(kind(4).kind).toBe('glitch');
    expect(kind(4).anomaly).toBe('overdue');
    expect(kind(5).anomaly).toBe('unknown sender');
    expect(kind(6).anomaly).toBe('delivery failure');
    expect(kind(7).kind).toBe('hush');
  });

  it('a follow-up one day late is not yet an anomaly; a duplicate is', () => {
    const g = buildGraph(
      input({
        leads: [
          lead(1, { status: 'sent', nextFollowUpOn: '2026-10-15', url: 'https://a' }),
          lead(2, { url: 'https://dup.example/' }),
          lead(3, { url: 'http://www.dup.example' }),
        ],
      }),
    );
    expect(g.nodes.find((n) => n.id === 'lead:1')!.anomaly).toBeNull();
    expect(g.nodes.find((n) => n.id === 'lead:2')!.anomaly).toBe('duplicate');
    expect(g.nodes.find((n) => n.id === 'lead:3')!.anomaly).toBe('duplicate');
  });

  it('a copy already set aside (paused) does not raise a duplicate', () => {
    const g = buildGraph(input({ leads: [lead(4, { url: 'https://twin.example' }), lead(5, { url: 'https://twin.example', status: 'paused' })] }));
    expect(g.nodes.find((n) => n.id === 'lead:4')!.anomaly).toBeNull();
  });
});

describe('edges', () => {
  const g = buildGraph(
    input({
      projects: [
        { id: 1, title: 'Piekarnia site', stage: 'design', deadline: null, clientId: 7, clientName: 'Piekarnia Zakwas', updatedAt: '2026-10-15T10:00:00Z' },
        { id: 2, title: 'Banners', stage: 'paid', deadline: null, clientId: 7, clientName: 'Piekarnia Zakwas', updatedAt: '2026-10-01T10:00:00Z' },
        { id: 3, title: 'Other', stage: 'build', deadline: null, clientId: null, clientName: null, updatedAt: '2026-10-15T10:00:00Z' },
      ],
      leads: [lead(10, { name: 'piekarnia zakwas' }), lead(11, { name: 'Somebody' })],
      tasks: [
        { id: 5, title: 'send mockup', dueOn: '2026-10-16', priority: 1, projectId: 1, updatedAt: '2026-10-15T10:00:00Z' },
        { id: 6, title: 'call Somebody about price', dueOn: null, priority: 2, projectId: null, updatedAt: '2026-10-15T10:00:00Z' },
      ],
      signals: [{ id: 9, title: 'reply from Somebody', body: '', read: false, receivedAt: '2026-10-16T08:00:00Z' }],
    }),
  );
  const has = (a: string, b: string) => g.edges.some((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a));

  it('links tasks to projects, leads to the projects of the same client, projects by shared client', () => {
    expect(has('task:5', 'project:1')).toBe(true);
    expect(has('lead:10', 'project:1')).toBe(true);
    expect(has('lead:10', 'project:2')).toBe(true);
    expect(has('project:1', 'project:2')).toBe(true);
    expect(has('project:1', 'project:3')).toBe(false);
  });

  it('links signals and tasks to the lead or project they name', () => {
    expect(has('signal:9', 'lead:11')).toBe(true);
    expect(has('task:6', 'lead:11')).toBe(true);
  });

  it('finds the thread between two entities', () => {
    expect(pathBetween(g.edges, 'lead:10', 'task:5')).toEqual(['lead:10', 'project:1', 'task:5']);
    expect(pathBetween(g.edges, 'lead:10', 'project:3')).toBeNull();
    expect(neighboursOf(g, 'project:1').sort()).toEqual(['lead:10', 'project:2', 'task:5']);
  });
});

describe('view: scale, clusters, layout', () => {
  const many = buildGraph(input({ leads: Array.from({ length: 150 }, (_, i) => lead(i + 1, { status: i % 3 === 0 ? 'sent' : 'new' })) }));

  it('caps the scene and folds the rest into cluster nodes', () => {
    const v = viewOf(many, { cap: 60 });
    expect(v.nodes.filter((n) => n.type !== 'cluster')).toHaveLength(60);
    const cluster = v.nodes.find((n) => n.type === 'cluster')!;
    expect(cluster.count).toBe(90);
    expect(cluster.members).toHaveLength(90);
    expect(v.fragments).toBe(150);
    expect(v.hidden).toBe(90);
  });

  it('a cluster as focus shows its members', () => {
    const v = viewOf(many, { cap: 10 });
    const cluster = v.nodes.find((n) => n.type === 'cluster')!;
    const inside = viewOf(many, { focus: cluster.id, clusterMembers: { [cluster.id]: cluster.members } });
    expect(inside.nodes.length).toBe(48);
  });

  it('is deterministic: the same data gives the same positions', () => {
    const a = viewOf(many, { cap: 40 }).nodes.map((n) => [n.id, n.x, n.y, n.z]);
    const b = viewOf(many, { cap: 40 }).nodes.map((n) => [n.id, n.x, n.y, n.z]);
    expect(a).toEqual(b);
    expect(seeded('x')()).toBe(seeded('x')());
    expect(fragmentIndex(3, 49)).toBe(fragmentIndex(3, 49));
  });

  it('keeps nodes inside the scene bounds and rows apart', () => {
    const v = viewOf(many, { cap: 60 });
    for (const n of v.nodes) {
      expect(Math.abs(n.x)).toBeLessThan(6.5);
      expect(n.y).toBeGreaterThan(-9); // the camera fits the real bounds
    }
    const rows = layoutRows(
      Array.from({ length: 3 }, (_, i) => ({ id: `project:${i}`, type: 'project' as const, code: '', label: '', kind: 'project' as const, anomaly: null, state: '', count: 1, members: [], focus: false })),
    );
    expect(new Set(rows.map((r) => r.x)).size).toBe(3);
  });

  it('layer view: the entity with its neighbours, edges only among them', () => {
    const g = buildGraph(
      input({
        projects: [{ id: 1, title: 'Proj', stage: 'build', deadline: null, clientId: null, clientName: null, updatedAt: '2026-10-15T10:00:00Z' }],
        tasks: [
          { id: 1, title: 'a', dueOn: null, priority: 2, projectId: 1, updatedAt: '2026-10-15T10:00:00Z' },
          { id: 2, title: 'b', dueOn: null, priority: 2, projectId: null, updatedAt: '2026-10-15T10:00:00Z' },
        ],
      }),
    );
    const v = viewOf(g, { focus: 'project:1' });
    expect(v.nodes.map((n) => n.id).sort()).toEqual(['project:1', 'task:1']);
    expect(v.edges).toHaveLength(1);
  });

  it('reports FAULT only when an anomaly exists and highlights the direction project', () => {
    const calm = buildGraph(input({ leads: [lead(1)], projects: [{ id: 1, title: 'imauto · stage 1', stage: 'build', deadline: null, clientId: null, clientName: null, updatedAt: '2026-10-15T10:00:00Z' }] }));
    expect(viewOf(calm).fault).toBe(false);
    expect(viewOf(calm, { direction: 'imauto' }).nodes.find((n) => n.id === 'project:1')!.focus).toBe(true);
    expect(directionMatches(calm, 'nothing here').size).toBe(0);
    expect(viewOf(buildGraph(input({ leads: [lead(1, { name: 'unknown sender' })] }))).fault).toBe(true);
  });
});
