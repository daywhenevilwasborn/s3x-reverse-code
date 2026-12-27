import { hasTable } from '@main/db/util';
import { ownerHour } from '@shared/dates';
import { truncate } from '@shared/text';
import { Archive, DEPARTMENT_INFO, outcomeOf } from '@modules/agents/api';
import { KEYS, KEY_ABOUT, KEY_TITLE, type ExamSummary, type HabitatEvent, type HabitatKey, type HabitatLesson, type HabitatLoop, type HabitatState, type HabitatUnit, type KeyVerdict, type Outcome, type RuleStatus } from './contract';
import { GATE, type Pair } from './keys';
import { DAY } from './numbers';
import { type RuleRow } from './records';
import type { AgentsService } from '@modules/agents/api';
import type { HabitatService, HabitatServiceDeps } from './service';

/** What the habitat screen shows, part of the habitat service: one read of the rules, keys, exam and stream. */
export class HabitatScreen {
  constructor(
    private readonly svc: HabitatService,
    private readonly deps: HabitatServiceDeps,
    private readonly agents: AgentsService,
  ) {}

  private ago(days: number): string {
    return new Date(this.deps.clock.now().getTime() - days * DAY).toISOString();
  }


  state(resting: string | null): HabitatState {
    const now = this.deps.clock.now();
    const since14 = this.ago(14);
    const since7 = this.ago(7);
    const agents = this.deps.db.prepare('SELECT id, slug, name, department, role FROM agents ORDER BY sort, id').all() as { id: number; slug: string; name: string; department: string; role: string }[];
    const tasks = this.deps.db
      .prepare(
        `SELECT t.agent_id, t.status, substr(t.result, 1, 2000) AS result, t.updated_at, t.engine_model AS model,
           (SELECT COUNT(*) FROM agent_feedback f WHERE f.task_id = t.id AND f.verdict = 'bad') AS bad
         FROM agent_tasks t WHERE t.engine_slot IS NOT NULL AND t.status IN ('done', 'waiting', 'failed') AND t.updated_at >= ? ORDER BY t.updated_at`,
      )
      .all(this.ago(30)) as { agent_id: number; status: string; result: string; updated_at: string; model: string | null; bad: number }[];
    const running = new Map((this.deps.db.prepare("SELECT agent_id, title FROM agent_tasks WHERE status = 'running' ORDER BY id").all() as { agent_id: number; title: string }[]).map((r) => [r.agent_id, r.title]));
    const ruleCounts = new Map<number, { proven: number; trial: number }>();
    for (const r of this.deps.db.prepare("SELECT agent_id, status, COUNT(*) AS n FROM habitat_rules WHERE status IN ('trial', 'proven') GROUP BY agent_id, status").all() as { agent_id: number; status: string; n: number }[]) {
      const x = ruleCounts.get(r.agent_id) ?? { proven: 0, trial: 0 };
      if (r.status === 'proven') x.proven += r.n;
      else x.trial += r.n;
      ruleCounts.set(r.agent_id, x);
    }
    const ownerRules = new Map((this.deps.db.prepare("SELECT agent_id, COUNT(*) AS n FROM agent_feedback WHERE verdict = 'bad' GROUP BY agent_id").all() as { agent_id: number; n: number }[]).map((r) => [r.agent_id, r.n]));
    const lastLessons = new Map<number, { text: string; at: string; state: string }>();
    for (const l of this.deps.db.prepare("SELECT agent_id, brief, created_at, status FROM agent_proposals WHERE kind = 'lesson' ORDER BY id").all() as { agent_id: number; brief: string; created_at: string; status: string }[])
      lastLessons.set(l.agent_id, { text: truncate(l.brief, 200), at: l.created_at, state: l.status === 'proposed' ? 'ждёт' : l.status === 'approved' ? 'принят' : 'отпущен' });

    const loop: HabitatLoop = { tasks: 0, useful: 0, empty: 0, failed: 0, lessons: 0, reviewed: 0, accepted: 0, rejected: 0, split: 0, trials: 0, proven: 0, rolled: 0, vetoed: 0, owner: 0 };
    const per = new Map<number, { strip: Outcome[]; runs7: number; runs14: number; useful14: number; empty14: number; failed14: number; bad14: number; lastAt: string | null; model: string | null }>();
    for (const t of tasks) {
      const o = outcomeOf(t.status, t.result);
      const u = per.get(t.agent_id) ?? { strip: [], runs7: 0, runs14: 0, useful14: 0, empty14: 0, failed14: 0, bad14: 0, lastAt: null, model: null };
      u.strip.push(o === 'useful' ? 'u' : o === 'empty' ? 'e' : 'f');
      if (u.strip.length > 14) u.strip.shift();
      u.lastAt = t.updated_at;
      if (t.model) u.model = t.model;
      if (t.updated_at >= since14) {
        u.runs14 += 1;
        if (o === 'useful') u.useful14 += 1;
        else if (o === 'empty') u.empty14 += 1;
        else u.failed14 += 1;
        if (t.bad > 0) u.bad14 += 1;
      }
      if (t.updated_at >= since7) {
        u.runs7 += 1;
        loop.tasks += 1;
        loop[o] += 1;
      }
      per.set(t.agent_id, u);
    }
    const units: HabitatUnit[] = agents.map((a) => {
      const u = per.get(a.id);
      const rc = ruleCounts.get(a.id) ?? { proven: 0, trial: 0 };
      return {
        id: a.id,
        slug: a.slug,
        name: a.name,
        department: a.department,
        role: truncate(a.role, 240),
        running: running.has(a.id),
        current: running.get(a.id) ?? null,
        runs7: u?.runs7 ?? 0,
        runs14: u?.runs14 ?? 0,
        useful14: u?.useful14 ?? 0,
        empty14: u?.empty14 ?? 0,
        failed14: u?.failed14 ?? 0,
        bad14: u?.bad14 ?? 0,
        stability: u && u.runs14 >= 3 ? u.useful14 / u.runs14 : null,
        strip: u?.strip ?? [],
        rules: { proven: rc.proven, trial: rc.trial, owner: ownerRules.get(a.id) ?? 0 },
        lastLesson: lastLessons.get(a.id) ?? null,
        lastAt: u?.lastAt ?? null,
        model: u?.model ?? null,
      };
    });

    loop.lessons = (this.deps.db.prepare("SELECT COUNT(*) AS n FROM agent_proposals WHERE kind = 'lesson' AND created_at >= ?").get(since7) as { n: number }).n;
    for (const r of this.deps.db.prepare("SELECT pair, COUNT(*) AS n FROM habitat_lessons WHERE created_at >= ? AND pair <> '' GROUP BY pair").all(since7) as { pair: Pair; n: number }[]) {
      loop.reviewed += r.n;
      if (r.pair === 'accept') loop.accepted += r.n;
      else if (r.pair === 'reject') loop.rejected += r.n;
      else loop.split += r.n;
    }
    loop.trials = (this.deps.db.prepare('SELECT COUNT(*) AS n FROM habitat_rules WHERE created_at >= ?').get(since7) as { n: number }).n;
    for (const r of this.deps.db.prepare('SELECT status, COUNT(*) AS n FROM habitat_rules WHERE decided_at >= ? GROUP BY status').all(since7) as { status: RuleStatus; n: number }[]) {
      if (r.status === 'proven') loop.proven += r.n;
      else if (r.status === 'rolled') loop.rolled += r.n;
      else if (r.status === 'vetoed') loop.vetoed += r.n;
    }
    loop.owner = (this.deps.db.prepare("SELECT COUNT(*) AS n FROM habitat_lessons WHERE owner_at >= ?").get(since7) as { n: number }).n;

    const ruleRows = this.deps.db
      .prepare(
        `SELECT r.*, a.name AS agent FROM habitat_rules r JOIN agents a ON a.id = r.agent_id
         WHERE r.status IN ('trial', 'proven') OR r.updated_at >= ? ORDER BY (r.status = 'trial') DESC, (r.status = 'proven') DESC, r.id DESC LIMIT 80`,
      )
      .all(this.ago(30)) as RuleRow[];
    const lessons: HabitatLesson[] = (
      this.deps.db
        .prepare(
          `SELECT p.id, p.agent_id, a.name, p.brief, p.why, p.status, p.created_at, l.pair, l.decided_by, l.agreed FROM agent_proposals p
           JOIN agents a ON a.id = p.agent_id LEFT JOIN habitat_lessons l ON l.proposal_id = p.id
           WHERE p.kind = 'lesson' AND (p.status = 'proposed' OR p.created_at >= ?) ORDER BY (p.status = 'proposed') DESC, p.id DESC LIMIT 40`,
        )
        .all(since14) as { id: number; agent_id: number; name: string; brief: string; why: string; status: string; created_at: string; pair: Pair | '' | null; decided_by: string | null; agreed: number | null }[]
    ).map((p) => ({
      proposalId: p.id,
      agentId: p.agent_id,
      agent: p.name,
      text: p.brief,
      why: truncate(p.why, 300),
      status: p.status === 'proposed' ? 'waiting' : p.status === 'approved' ? 'approved' : 'dismissed',
      pair: p.pair ?? '',
      decidedBy: p.decided_by === 'keys' || p.decided_by === 'owner' ? p.decided_by : '',
      agreed: p.agreed === null ? null : p.agreed === 1,
      words: this.svc.words(p.id),
      createdAt: p.created_at,
    }));

    const exam = this.svc.latestDone();
    const keys: HabitatKey[] = KEYS.map((k) => {
      const v = this.deps.db.prepare("SELECT COUNT(*) AS n, SUM(verdict = 'accept') AS yes FROM habitat_reviews WHERE key = ?").get(k) as { n: number; yes: number | null };
      const vs = this.deps.db
        .prepare("SELECT SUM((r.verdict = 'accept') = (l.owner_verdict = 'approved')) AS same, COUNT(*) AS n FROM habitat_reviews r JOIN habitat_lessons l ON l.proposal_id = r.item_id WHERE r.key = ? AND r.item = 'lesson' AND l.owner_verdict <> ''")
        .get(k) as { same: number | null; n: number };
      const lastModel =
        (this.deps.db.prepare("SELECT model, at FROM habitat_reviews WHERE key = ? AND model <> '' ORDER BY at DESC LIMIT 1").get(k) as { model: string; at: string } | undefined) ??
        (this.deps.db.prepare("SELECT model, at FROM habitat_exam_answers WHERE key = ? AND model <> '' ORDER BY at DESC LIMIT 1").get(k) as { model: string; at: string } | undefined);
      return {
        id: k,
        title: KEY_TITLE[k],
        about: KEY_ABOUT[k],
        model: lastModel?.model ?? null,
        reviewed: v.n,
        accepts: v.yes ?? 0,
        rejects: v.n - (v.yes ?? 0),
        withOwner: vs.same ?? 0,
        againstOwner: vs.n - (vs.same ?? 0),
        exam: exam ? exam.keys[k] : null,
        recent: (
          this.deps.db
            .prepare(
              "SELECT r.verdict, r.p, r.reason, r.at, COALESCE(p.title, '') AS title FROM habitat_reviews r LEFT JOIN agent_proposals p ON p.id = r.item_id WHERE r.key = ? AND r.item = 'lesson' ORDER BY r.at DESC, r.id DESC LIMIT 3",
            )
            .all(k) as { verdict: KeyVerdict; p: number | null; reason: string; at: string; title: string }[]
        ).map((r) => ({ ...r, title: r.title || 'урок без названия' })),
      };
    });
    const history = (this.deps.db.prepare("SELECT started_at, summary FROM habitat_exam_runs WHERE status = 'done' ORDER BY id DESC LIMIT 10").all() as { started_at: string; summary: string }[])
      .reverse()
      .map((r) => {
        try {
          const s = JSON.parse(r.summary) as ExamSummary;
          return { at: r.started_at, n: s.pair.n, pair: s.pair.agree, brier: s.pair.brier };
        } catch {
          return { at: r.started_at, n: 0, pair: null, brier: null };
        }
      });
    const events: HabitatEvent[] = (this.deps.db.prepare('SELECT id, at, kind, text, agent_id FROM habitat_log ORDER BY id DESC LIMIT 40').all() as { id: number; at: string; kind: string; text: string; agent_id: number | null }[]).map((e) => ({
      id: e.id,
      at: e.at,
      kind: e.kind,
      text: e.text,
      agentId: e.agent_id,
    }));
    let lines: string[] = [];
    try {
      lines = JSON.parse(this.svc.meta('sleep_lines') ?? '[]') as string[];
    } catch {
      lines = [];
    }
    const archive = hasTable(this.deps.db, 'archive_items') ? new Archive(this.deps.db, () => now).counts() : { raw: 0, checked: 0, knowledge: 0, rule: 0, dropped: 0 };
    const hour = ownerHour(now);
    return {
      now: now.toISOString(),
      mode: this.svc.mode(),
      autonomy: this.svc.autonomy(),
      phase: hour < 6 ? 'night' : 'day',
      sleep: { lastAt: this.svc.meta('sleep_at'), lines },
      keys,
      overrides14: this.svc.overrides14(),
      exam: {
        latest: this.svc.exam.latestRun(),
        history,
        items: this.svc.exam.examCounts(),
        gate: { ...GATE },
        forms: this.svc.exam.forms.view(),
      },
      loop,
      units,
      departments: Object.entries(DEPARTMENT_INFO).map(([id, d]) => ({ id, title: d.title })),
      rules: ruleRows.map((r) => this.svc.toRule(r)),
      lessons,
      events,
      archive,
      selfdev: this.agents.meta('selfdev') !== '0',
      resting,
    };
  }
}
