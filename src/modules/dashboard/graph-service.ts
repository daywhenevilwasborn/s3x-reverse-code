import { toDayKey } from '@shared/dates';
import { buildGraph, type Graph } from '@shared/graph';
import type { AppContext } from '@main/core/context';
import { hasTable } from '@main/db/util';

/** Reads the entities of every active module into the universe graph (missing modules are skipped). */
export function readGraph(ctx: AppContext): { today: string; graph: Graph } {
  const today = toDayKey(ctx.clock.now());
  const db = ctx.db;
  const leads = hasTable(db, 'leads')
    ? (db.prepare('SELECT id, name, status, url, notes, next_followup_on, followups_sent, updated_at FROM leads ORDER BY id LIMIT 1500').all() as Record<string, unknown>[]).map((r) => ({
        id: r['id'] as number,
        name: r['name'] as string,
        status: r['status'] as string,
        url: r['url'] as string,
        notes: r['notes'] as string,
        nextFollowUpOn: (r['next_followup_on'] as string | null) ?? null,
        followUpsSent: r['followups_sent'] as number,
        updatedAt: r['updated_at'] as string,
      }))
    : [];
  const projects = hasTable(db, 'projects')
    ? (db.prepare('SELECT p.id, p.title, p.stage, p.deadline, p.client_id, c.name AS client_name, p.updated_at FROM projects p LEFT JOIN clients c ON c.id = p.client_id ORDER BY p.id LIMIT 500').all() as Record<string, unknown>[]).map((r) => ({
        id: r['id'] as number,
        title: r['title'] as string,
        stage: r['stage'] as string,
        deadline: (r['deadline'] as string | null) ?? null,
        clientId: (r['client_id'] as number | null) ?? null,
        clientName: (r['client_name'] as string | null) ?? null,
        updatedAt: r['updated_at'] as string,
      }))
    : [];
  const tasks = hasTable(db, 'tasks')
    ? (db.prepare("SELECT id, title, due_on, priority, project_id, updated_at FROM tasks WHERE status = 'open' ORDER BY id LIMIT 800").all() as Record<string, unknown>[]).map((r) => ({
        id: r['id'] as number,
        title: r['title'] as string,
        dueOn: (r['due_on'] as string | null) ?? null,
        priority: r['priority'] as number,
        projectId: (r['project_id'] as number | null) ?? null,
        updatedAt: r['updated_at'] as string,
      }))
    : [];
  const signals = hasTable(db, 'signals')
    ? (db.prepare('SELECT id, title, body, read, received_at FROM signals ORDER BY received_at DESC, id DESC LIMIT 120').all() as Record<string, unknown>[]).map((r) => ({
        id: r['id'] as number,
        title: r['title'] as string,
        body: r['body'] as string,
        read: r['read'] === 1,
        receivedAt: r['received_at'] as string,
      }))
    : [];
  return { today, graph: buildGraph({ today, leads, projects, tasks, signals }) };
}
