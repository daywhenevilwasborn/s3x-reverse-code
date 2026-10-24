import { describe, expect, it } from 'vitest';
import { buildGraph } from '@shared/graph';
import { pulseFor } from './pulses';

const graph = buildGraph({
  today: '2026-10-16',
  projects: [{ id: 1, title: 'imauto', stage: 'build', deadline: null, clientId: 3, clientName: 'Acme Studio', updatedAt: '2026-10-15T10:00:00Z' }],
  leads: [
    { id: 17, name: 'Acme Studio', status: 'replied', url: 'https://acme.example', notes: '', nextFollowUpOn: null, followUpsSent: 0, updatedAt: '2026-10-15T10:00:00Z' },
    { id: 18, name: 'Loner', status: 'new', url: 'https://loner.example', notes: '', nextFollowUpOn: null, followUpsSent: 0, updatedAt: '2026-10-15T10:00:00Z' },
  ],
  tasks: [{ id: 5, title: 'mock', dueOn: '2026-10-16', priority: 2, projectId: 1, updatedAt: '2026-10-15T10:00:00Z' }],
  signals: [],
});

describe('pulses come from real events only', () => {
  it('a reply lights the thread lead → project and says so in the system voice', () => {
    const p = pulseFor(graph, { module: 'leads', kind: 'lead.status', refId: 17, params: { status: 'replied' } })!;
    expect(p.path).toEqual(['lead:17', 'project:1']);
    expect(p.text).toBe('reply received · L-017 → P-01');
    expect(p.glance).toBe('project:1');
  });

  it('a lead without a thread only flashes; other status changes are silent', () => {
    expect(pulseFor(graph, { module: 'leads', kind: 'lead.followup_due', refId: 18, params: {} })!.path).toEqual(['lead:18']);
    expect(pulseFor(graph, { module: 'leads', kind: 'lead.status', refId: 18, params: { status: 'paused' } })).toBeNull();
    expect(pulseFor(graph, { module: 'core', kind: 'demo.loaded', refId: null, params: {} })).toBeNull();
  });

  it('task surfaced, executed action with a target, and one without', () => {
    expect(pulseFor(graph, { module: 'tasks', kind: 'task.surfaced', refId: 5, params: {} })!.text).toBe('task surfaced · T-05 → P-01');
    expect(pulseFor(graph, { module: 'core', kind: 'action.done', refId: 9, params: { ref: 'lead:17' } })!.path[0]).toBe('lead:17');
    expect(pulseFor(graph, { module: 'core', kind: 'action.done', refId: 9, params: {} })!.text).toBe('action executed · #9');
  });

  it('events about entities missing from the graph are ignored', () => {
    expect(pulseFor(graph, { module: 'signals', kind: 'signal.received', refId: 404, params: {} })).toBeNull();
  });
});
