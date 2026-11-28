import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';

/**
 * The journal through lenses (28.11, Lelouch: «встраивай … чтобы можно было переключать»): the same journal as the list,
 * folded into five shapes, each answering one question (renderer/components/Lenses). Only time, part, kind and state
 * travel: no names, addresses or texts.
 */
export interface LensData {
  start: string;
  end: string;
  kinds: string[];
  depts: string[];
  /** per lead: [channel, site, address, result] as indexes of the lists in Lenses/scene.ts */
  leads: [number, number, number, number][];
  /** [minutes since start, part (0 leads · 1 office · 2 orders · 3 pulse · 4 system), kind, lead index | -1, failure 0/1, task index | -1] */
  events: [number, number, number, number, number, number][];
  /** [minutes since start, department, state (0 done · 1 waiting · 2 failed · 3 running · 4 other), minutes it took] */
  tasks: [number, number, number, number][];
}

const PART: Record<string, number> = { leads: 0, agents: 1, bids: 2, gigs: 2, pulse: 3 };
const CH = ['email', 'instagram', 'facebook'];
const SCR = ['strong', 'weak', 'nosite', 'gone', 'error'];
const EM = ['ok', 'risky', 'unknown', 'bad', 'blocked'];
const ST = ['sent', 'queued', 'new', 'paused', 'lost'];
const TS = ['done', 'waiting', 'failed', 'running'];
const ERR = new Set(['job.failed', 'lead.bounced', 'error']);
const MAX_EVENTS = 80_000;

const idx = (list: string[], v: string | null, other: number) => {
  const i = v === null ? -1 : list.indexOf(v);
  return i < 0 ? other : i;
};

export function lensData(db: Db): LensData {
  const kinds: string[] = [];
  const kindIx = new Map<string, number>();
  const k = (name: string) => {
    let i = kindIx.get(name);
    if (i === undefined) kindIx.set(name, (i = kinds.push(name) - 1));
    return i;
  };

  const leads: LensData['leads'] = [];
  const leadIx = new Map<number, number>();
  if (hasTable(db, 'leads')) {
    for (const l of db.prepare('SELECT id, channel, screen_state, email_state, status FROM leads ORDER BY id').all() as {
      id: number;
      channel: string;
      screen_state: string | null;
      email_state: string | null;
      status: string;
    }[]) {
      leadIx.set(l.id, leads.length);
      leads.push([idx(CH, l.channel, 3), idx(SCR, l.screen_state, 5), idx(EM, l.email_state, 2), idx(ST, l.status, 2)]);
    }
  }

  const raw: { t: number; g: number; k: number; li: number; err: number; ti: number }[] = [];
  for (const a of db.prepare('SELECT at, module, kind, ref_id FROM activity ORDER BY at DESC LIMIT ?').all(MAX_EVENTS) as { at: string; module: string; kind: string; ref_id: number | null }[]) {
    const t = Date.parse(a.at);
    if (Number.isNaN(t)) continue;
    const g = PART[a.module] ?? 4;
    raw.push({ t, g, k: k(a.kind), li: g === 0 && a.ref_id !== null ? (leadIx.get(a.ref_id) ?? -1) : -1, err: ERR.has(a.kind) ? 1 : 0, ti: -1 });
  }

  const depts: string[] = [];
  const tasksRaw: { t: number; d: number; s: number; dur: number }[] = [];
  if (hasTable(db, 'agent_tasks')) {
    const rows = db.prepare('SELECT t.created_at, t.updated_at, t.status, a.department FROM agent_tasks t JOIN agents a ON a.id = t.agent_id ORDER BY t.id').all() as {
      created_at: string;
      updated_at: string | null;
      status: string;
      department: string;
    }[];
    for (const r of rows) {
      const t0 = Date.parse(r.created_at);
      if (Number.isNaN(t0)) continue;
      const t1 = Date.parse(r.updated_at ?? '') || t0;
      let d = depts.indexOf(r.department);
      if (d < 0) d = depts.push(r.department) - 1;
      const s = idx(TS, r.status, 4);
      tasksRaw.push({ t: t0, d, s, dur: Math.round(Math.max(0, t1 - t0) / 6_000) / 10 });
      raw.push({ t: t0, g: 1, k: k(`task.${r.status}`), li: -1, err: r.status === 'failed' ? 1 : 0, ti: tasksRaw.length - 1 });
    }
  }

  if (hasTable(db, 'pulse_events')) {
    for (const p of db.prepare('SELECT at, kind FROM pulse_events ORDER BY at DESC LIMIT ?').all(MAX_EVENTS) as { at: string; kind: string }[]) {
      const t = Date.parse(p.at);
      if (!Number.isNaN(t)) raw.push({ t, g: 3, k: k(`pulse.${p.kind}`), li: -1, err: p.kind === 'error' ? 1 : 0, ti: -1 });
    }
  }

  raw.sort((a, b) => a.t - b.t);
  const t0 = raw[0]?.t ?? Date.now();
  const t1 = raw[raw.length - 1]?.t ?? t0;
  const min = (t: number) => Math.round((t - t0) / 60_000);
  return {
    start: new Date(t0).toISOString(),
    end: new Date(t1).toISOString(),
    kinds,
    depts,
    leads,
    events: raw.map((e) => [min(e.t), e.g, e.k, e.li, e.err, e.ti]),
    tasks: tasksRaw.map((x) => [min(x.t), x.d, x.s, x.dur]),
  };
}
