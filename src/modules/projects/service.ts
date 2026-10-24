import type { DayKey } from '@shared/dates';
import type { PaymentStatus, ProjectKind, ProjectStage } from '@shared/domain';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext } from '@main/core/context';
import { defined, likePattern, placeholders, searchText } from '@main/db/util';
import type { Client, ClientSave, IncomeTotal, Project, ProjectCreate, ProjectEvent, ProjectEventKind, ProjectIncome, ProjectLink, ProjectPatch, ProjectQuery } from './contract';

interface ProjectRow {
  id: number;
  client_id: number | null;
  client_name: string | null;
  title: string;
  kind: ProjectKind;
  stage: ProjectStage;
  price_cents: number | null;
  currency: string;
  deadline: string | null;
  links: string;
  payment_status: PaymentStatus;
  invoice_note: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

const parseLinks = (text: string): ProjectLink[] => {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value)
      ? value.filter((l): l is ProjectLink => !!l && typeof l === 'object' && typeof (l as ProjectLink).url === 'string').map((l) => ({ label: String(l.label ?? ''), url: l.url }))
      : [];
  } catch {
    return [];
  }
};

export const toCents = (price: number | null | undefined): number | null => (price === null || price === undefined ? null : Math.round(price * 100));

const toProject = (r: ProjectRow): Project => ({
  id: r.id,
  clientId: r.client_id,
  clientName: r.client_name,
  title: r.title,
  kind: r.kind,
  stage: r.stage,
  price: r.price_cents === null ? null : r.price_cents / 100,
  currency: r.currency,
  deadline: r.deadline,
  links: parseLinks(r.links),
  paymentStatus: r.payment_status,
  invoiceNote: r.invoice_note,
  notes: r.notes,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** Stages after which a deadline no longer matters. */
export const CLOSED_STAGES: readonly ProjectStage[] = ['delivered', 'paid'];

const SELECT = 'SELECT p.*, c.name AS client_name FROM projects p LEFT JOIN clients c ON c.id = p.client_id';

type Deps = Pick<AppContext, 'db' | 'clock' | 'activity'>;

const PAID_AT = `COALESCE((SELECT MAX(e.at) FROM project_events e WHERE e.project_id = p.id AND e.kind = 'payment' AND json_extract(e.params, '$.to') = 'paid'), p.updated_at)`;

export class ProjectsService {
  constructor(private readonly deps: Deps) {}

  private get db() {
    return this.deps.db;
  }

  list(query: ProjectQuery): Project[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.q) {
      where.push("(p.search_text LIKE ? ESCAPE '\\' OR c.search_text LIKE ? ESCAPE '\\')");
      params.push(likePattern(query.q), likePattern(query.q));
    }
    if (query.stages?.length) {
      where.push(`p.stage IN (${placeholders(query.stages.length)})`);
      params.push(...query.stages);
    }
    if (query.clientId) {
      where.push('p.client_id = ?');
      params.push(query.clientId);
    }
    if (query.activeOnly) where.push(`p.stage NOT IN ('delivered', 'paid')`);
    const rows = this.db
      .prepare(`${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.stage IN ('delivered', 'paid'), p.deadline IS NULL, p.deadline, p.updated_at DESC`)
      .all(...params) as ProjectRow[];
    return rows.map(toProject);
  }

  find(id: number): Project | null {
    const row = this.db.prepare(`${SELECT} WHERE p.id = ?`).get(id) as ProjectRow | undefined;
    return row ? toProject(row) : null;
  }

  get(id: number): Project {
    const project = this.find(id);
    if (!project) throw new DeskError('NOT_FOUND', `project #${id} not found`);
    return project;
  }

  events(projectId: number): ProjectEvent[] {
    const rows = this.db.prepare('SELECT * FROM project_events WHERE project_id = ? ORDER BY at DESC, id DESC').all(projectId) as {
      id: number;
      project_id: number;
      at: string;
      kind: ProjectEventKind;
      params: string;
      text: string;
    }[];
    return rows.map((r) => ({ id: r.id, projectId: r.project_id, at: r.at, kind: r.kind, params: safeParams(r.params), text: r.text }));
  }

  private addEvent(projectId: number, kind: ProjectEventKind, params: Record<string, string | null> = {}, text = ''): number {
    return Number(
      this.db
        .prepare('INSERT INTO project_events (project_id, at, kind, params, text) VALUES (?, ?, ?, ?, ?)')
        .run(projectId, nowIso(this.deps.clock), kind, JSON.stringify(params), text).lastInsertRowid,
    );
  }

  private assertClient(clientId: number | null | undefined): void {
    if (clientId && !this.db.prepare('SELECT 1 FROM clients WHERE id = ?').get(clientId)) {
      throw new DeskError('VALIDATION', 'client not found', [{ path: 'clientId', code: 'custom', message: 'required' }]);
    }
  }

  create(input: ProjectCreate): Project {
    this.assertClient(input.clientId);
    const now = nowIso(this.deps.clock);
    const notes = input.notes ?? '';
    const id = this.db.transaction(() => {
      const projectId = Number(
        this.db
          .prepare(
            `INSERT INTO projects (client_id, title, kind, stage, price_cents, currency, deadline, links, payment_status, invoice_note, notes,
                                   search_text, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.clientId ?? null,
            input.title,
            input.kind ?? 'project',
            input.stage ?? 'brief',
            toCents(input.price),
            input.currency ?? 'PLN',
            input.deadline ?? null,
            JSON.stringify(input.links ?? []),
            input.paymentStatus ?? 'unpaid',
            input.invoiceNote ?? '',
            notes,
            searchText(input.title, notes),
            now,
            now,
          ).lastInsertRowid,
      );
      this.addEvent(projectId, 'created', { stage: input.stage ?? 'brief' });
      return projectId;
    })();
    this.deps.activity.add('projects', 'project.created', { title: input.title }, id);
    return this.get(id);
  }

  update(id: number, rawPatch: ProjectPatch): Project {
    const current = this.get(id);
    const patch = defined(rawPatch);
    this.assertClient(patch.clientId);
    const next = { ...current, ...patch };
    // moving to the "paid" stage means the money arrived
    if (patch.stage === 'paid' && patch.paymentStatus === undefined) next.paymentStatus = 'paid';
    this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE projects SET client_id = ?, title = ?, kind = ?, stage = ?, price_cents = ?, currency = ?, deadline = ?, links = ?,
             payment_status = ?, invoice_note = ?, notes = ?, search_text = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          next.clientId,
          next.title,
          next.kind,
          next.stage,
          toCents(next.price),
          next.currency,
          next.deadline,
          JSON.stringify(next.links),
          next.paymentStatus,
          next.invoiceNote,
          next.notes,
          searchText(next.title, next.notes),
          nowIso(this.deps.clock),
          id,
        );
      if (next.stage !== current.stage) this.addEvent(id, 'stage', { from: current.stage, to: next.stage });
      if (next.paymentStatus !== current.paymentStatus) this.addEvent(id, 'payment', { from: current.paymentStatus, to: next.paymentStatus });
      if (next.deadline !== current.deadline) this.addEvent(id, 'deadline', { from: current.deadline, to: next.deadline });
    })();
    if (next.stage !== current.stage) this.deps.activity.add('projects', 'project.stage', { title: next.title, stage: next.stage }, id);
    if (next.paymentStatus !== current.paymentStatus) {
      this.deps.activity.add('projects', 'project.payment', { title: next.title, payment: next.paymentStatus }, id);
    }
    return this.get(id);
  }

  remove(id: number): void {
    const project = this.get(id);
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    this.deps.activity.add('projects', 'project.deleted', { title: project.title }, id);
  }

  addNote(id: number, text: string): ProjectEvent {
    this.get(id);
    const eventId = this.addEvent(id, 'note', {}, text);
    this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(nowIso(this.deps.clock), id);
    return this.events(id).find((e) => e.id === eventId)!;
  }

  /** Only manual notes can be removed; automatic events are the project's history. */
  removeEvent(eventId: number): void {
    const info = this.db.prepare("DELETE FROM project_events WHERE id = ? AND kind = 'note'").run(eventId);
    if (info.changes === 0) throw new DeskError('NOT_FOUND', `note #${eventId} not found`);
  }

  /** The earnings report: only projects with a price count; the money is counted on the day the status became "paid". */
  income(): ProjectIncome {
    const rows = this.db
      .prepare(
        `SELECT p.id, p.title, p.price_cents, p.currency, p.stage, p.payment_status, ${PAID_AT} AS paid_at, c.name AS client
         FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.price_cents IS NOT NULL`,
      )
      .all() as { id: number; title: string; price_cents: number; currency: string; stage: string; payment_status: string; paid_at: string; client: string | null }[];
    const totals = new Map<string, IncomeTotal>();
    const months = new Map<string, { month: string; currency: string; paid: number; count: number }>();
    const recent: ProjectIncome['recent'] = [];
    for (const r of rows) {
      const t = totals.get(r.currency) ?? { currency: r.currency, paid: 0, waiting: 0, inWork: 0, count: 0 };
      const amount = r.price_cents / 100;
      if (r.payment_status === 'paid') {
        t.paid += amount;
        t.count += 1;
        const month = r.paid_at.slice(0, 7);
        const key = `${month}|${r.currency}`;
        const m = months.get(key) ?? { month, currency: r.currency, paid: 0, count: 0 };
        m.paid += amount;
        m.count += 1;
        months.set(key, m);
        recent.push({ id: r.id, title: r.title, client: r.client, price: amount, currency: r.currency, paidAt: r.paid_at });
      } else if (r.stage === 'delivered') t.waiting += amount;
      else t.inWork += amount;
      totals.set(r.currency, t);
    }
    return {
      totals: [...totals.values()].sort((a, b) => b.paid - a.paid),
      months: [...months.values()].sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : a.currency.localeCompare(b.currency))),
      recent: recent.sort((a, b) => (a.paidAt < b.paidAt ? 1 : -1)).slice(0, 20),
    };
  }

  options(): { id: number; title: string }[] {
    return this.db.prepare(`SELECT id, title FROM projects WHERE stage NOT IN ('delivered', 'paid') ORDER BY title`).all() as { id: number; title: string }[];
  }

  clients(): Client[] {
    const rows = this.db
      .prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM projects p WHERE p.client_id = c.id) AS project_count FROM clients c ORDER BY c.name COLLATE NOCASE`,
      )
      .all() as { id: number; name: string; contact: string; email: string; notes: string; project_count: number; created_at: string; updated_at: string }[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      contact: r.contact,
      email: r.email,
      notes: r.notes,
      projectCount: r.project_count,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  saveClient(input: ClientSave): Client {
    const now = nowIso(this.deps.clock);
    let id = input.id;
    if (id) {
      const current = this.clients().find((c) => c.id === id);
      if (!current) throw new DeskError('NOT_FOUND', `client #${id} not found`);
      const next = { ...current, ...defined(input) };
      this.db
        .prepare('UPDATE clients SET name = ?, contact = ?, email = ?, notes = ?, search_text = ?, updated_at = ? WHERE id = ?')
        .run(next.name, next.contact, next.email, next.notes, searchText(next.name, next.contact, next.email), now, id);
    } else {
      id = Number(
        this.db
          .prepare('INSERT INTO clients (name, contact, email, notes, search_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(input.name, input.contact ?? '', input.email ?? '', input.notes ?? '', searchText(input.name, input.contact, input.email), now, now)
          .lastInsertRowid,
      );
      this.deps.activity.add('projects', 'client.created', { name: input.name }, id);
    }
    return this.clients().find((c) => c.id === id)!;
  }

  removeClient(id: number): void {
    const info = this.db.prepare('DELETE FROM clients WHERE id = ?').run(id);
    if (info.changes === 0) throw new DeskError('NOT_FOUND', `client #${id} not found`);
  }

  /** Active projects with a deadline in [from, to]. */
  deadlines(from: DayKey, to: DayKey): Project[] {
    return (
      this.db
        .prepare(`${SELECT} WHERE p.deadline BETWEEN ? AND ? AND p.stage NOT IN ('delivered', 'paid') ORDER BY p.deadline, p.id`)
        .all(from, to) as ProjectRow[]
    ).map(toProject);
  }
}

function safeParams(text: string): Record<string, string | null> {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, string | null>) : {};
  } catch {
    return {};
  }
}
