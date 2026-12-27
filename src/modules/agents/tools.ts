/** What the assistant and the terminals may read about the office. Reading only: a change is a proposal (proposals.ts). */
import { z } from 'zod';
import { truncate } from '@shared/text';
import type { AppContext } from '@main/core/context';
import { backgroundJobs } from '@main/core/jobs';
import { isSilent } from '@main/core/silence';
import { type AssistantTool, defineTool } from '@main/system/tool-types';
import { type Layer, LAYER_TITLE, LAYERS } from './cardinal/archive';
import { REPAIR_WORD, type RepairStatus } from './cardinal/repair';
import type { Department } from './contract';
import { KIND_TITLE, ledger, WORK_KINDS } from './run/dispatch';
import { OWNER_WAITS } from './owner-waits';
import { NOT_PLANNED } from './run/recipes/plan';
import { DEPARTMENT_INFO, ROSTER } from './run/roster';
import { agentsService } from './services';

export const officeTools = (ctx: AppContext): AssistantTool[] => [
  defineTool({
    name: 'office_status',
    recordType: 'office',
    description: 'State of the agent office right now: tasks by status, what runs, what waits for the human, engines and today\'s budget, pause.',
    args: z.object({}),
    run: (_args, t) => {
      const counts = t.db.all<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM agent_tasks GROUP BY status');
      const live = t.db.all<{ id: number; agent: string; title: string; status: string }>(
        `SELECT t.id, a.name AS agent, t.title, t.status FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.status = 'running' OR (${OWNER_WAITS}) ORDER BY t.status DESC, t.updated_at DESC LIMIT 12`,
      );
      const engines = t.db.all<{ name: string; model: string; enabled: number; day_req: number; req_cap: number; day_tokens: number; token_cap: number; cooldown_until: string | null }>(
        'SELECT name, model, enabled, day_req, req_cap, day_tokens, token_cap, cooldown_until FROM agent_engines ORDER BY priority',
      );
      // a rest that has ended is history («resting_until 03.12» made working engines look asleep)
      const paused = t.db.get<{ value: string }>("SELECT value FROM agent_meta WHERE key = 'paused'")?.value === '1';
      return {
        paused,
        tasks: Object.fromEntries(counts.map((c) => [c.status, c.n])),
        // of the waiting ones: what needs the owner's click; the rest are approved letters waiting for their mailbox
        waiting_for_owner: t.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM agent_tasks t WHERE ${OWNER_WAITS}`)?.n ?? 0,
        running_or_waiting: live,
        engines: engines.map((e) => ({ name: e.name, model: e.model, enabled: e.enabled === 1, today: `${e.day_req}${e.req_cap ? `/${e.req_cap}` : ''} запросов, ${e.day_tokens}${e.token_cap ? `/${e.token_cap}` : ''} токенов`, resting_until: e.cooldown_until && Date.parse(e.cooldown_until) > t.now.getTime() ? e.cooldown_until : null })),
      };
    },
  }),
  defineTool({
    name: 'office_feed',
    recordType: 'office',
    description: 'Latest events of the agent office (who did what, hand-offs, errors), newest first.',
    args: z.object({ limit: z.number().int().min(1).max(30).default(12), agent: z.string().max(40).optional() }),
    run: (args, t) =>
      t.db
        .all<{ at: string; agent: string; kind: string; text: string; peer: string | null }>(
          `SELECT e.created_at AS at, a.name AS agent, e.kind, e.text, p.name AS peer FROM agent_events e JOIN agents a ON a.id = e.agent_id LEFT JOIN agents p ON p.id = e.peer_id ${args.agent ? 'WHERE a.slug = ?' : ''} ORDER BY e.id DESC LIMIT ${args.limit}`,
          args.agent ? [args.agent] : [],
        )
        .map((e) => ({ at: e.at, agent: e.agent, kind: e.kind, to: e.peer, text: truncate(e.text, 160) })),
  }),
  defineTool({
    name: 'office_result',
    recordType: 'office',
    description: 'The result text of one office task by id (truncated), with its status and who made it.',
    args: z.object({ task_id: z.number().int().positive() }),
    run: (args, t) => {
      const r = t.db.get<{ id: number; title: string; status: string; agent: string; result: string }>(
        'SELECT t.id, t.title, t.status, a.name AS agent, t.result FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.id = ?',
        [args.task_id],
      );
      return r ? { id: r.id, title: r.title, status: r.status, agent: r.agent, result: truncate(r.result, 2500) } : { found: false, id: args.task_id };
    },
  }),
  defineTool({
    name: 'archive_items',
    recordType: 'office',
    description:
      "S3X://SYSTEM's archive, what the system learned, by layer: сырьё (raw, not confirmed yet, burns in 14 days), проверено (confirmed, of little use now), знание (confirmed and useful, waits for a quest), правило (the owner said «да»), отсеяно (dropped by the sieve: advert, duplicate, foreign text). Newest first, with the count of every layer. Add a find with propose_action archive.add.",
    args: z.object({ layer: z.enum(LAYERS).optional(), q: z.string().trim().max(80).optional(), limit: z.number().int().min(1).max(50).default(20) }),
    run: (args, t) => {
      type Row = { id: number; layer: string; title: string; summary: string; benefit: string; url: string; source_date: string; score: number | null; verdict: string; found_by: string; checked_by: string; proposal_id: number | null; settled: string; settled_note: string; created_at: string };
      const where: string[] = [];
      const params: unknown[] = [];
      if (args.layer) {
        where.push('layer = ?');
        params.push(args.layer);
      }
      if (args.q) {
        where.push('(title LIKE ? OR summary LIKE ? OR benefit LIKE ? OR url LIKE ?)');
        params.push(`%${args.q}%`, `%${args.q}%`, `%${args.q}%`, `%${args.q}%`);
      }
      params.push(args.limit);
      const title = (layer: string): string => LAYER_TITLE[layer as Layer] ?? layer;
      const rows = t.db.all<Row>(
        `SELECT id, layer, title, summary, benefit, url, source_date, score, verdict, found_by, checked_by, proposal_id, settled, settled_note, created_at FROM archive_items ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
        params,
      );
      return {
        counts: Object.fromEntries(t.db.all<{ layer: string; n: number }>('SELECT layer, COUNT(*) AS n FROM archive_items GROUP BY layer').map((r) => [title(r.layer), r.n])),
        items: rows.map((r) => ({ id: r.id, layer: title(r.layer), title: r.title, what: truncate(r.summary, 300), benefit: r.benefit, url: r.url, date: r.source_date, score: r.score, verdict: r.verdict, answer: r.settled === 'taken' ? `в деле: ${r.settled_note}` : r.settled === 'dropped' ? `не нужно: ${r.settled_note}` : '', found_by: r.found_by, checked_by: r.checked_by, quest: r.proposal_id, at: r.created_at })),
      };
    },
  }),
  defineTool({
    name: 'repairs',
    recordType: 'office',
    description:
      "The Repairer's journal (mechanic «Ремонтник»): troubles of the pain ladder that code can fix go to the Eye without a window; it fixes them in a worktree, the checks and a second look judge, a passed one is installed at night. Per repair: the trouble, status, cause, what changed, files, checks, the second look's verdict, the commit and the terminal's own verdict. Read it at the start of a terminal session: every repair without eye_verdict waits for the Eye or Llivel (git show <commit>), then `node scripts/repair-review.mjs <id> ok|bad --by Глаз|Лливель --note … [--lesson …]`; «bad» reverts an installed repair and teaches the next ones.",
    args: z.object({ unjudged: z.boolean().default(false), limit: z.number().int().min(1).max(50).default(15) }),
    run: (args, t) => {
      const rows = t.db.all<{ id: number; job: string; label: string; error: string; status: string; commit_sha: string | null; cause: string; summary: string; files: string; checks: string; review_verdict: string | null; review_note: string; eye_verdict: string | null; eye_by: string | null; eye_note: string; created_at: string; installed_at: string | null }>(
        `SELECT * FROM repairs ${args.unjudged ? "WHERE eye_verdict IS NULL AND status IN ('ready','installing','installed','rejected','failed','nofix')" : ''} ORDER BY id DESC LIMIT ?`,
        [args.limit],
      );
      const lessons = t.db.all<{ lesson: string; by: string; at: string }>('SELECT lesson, by, at FROM repair_lessons ORDER BY id DESC LIMIT 10');
      return {
        repairs: rows.map((r) => ({ id: r.id, trouble: r.label, job: r.job, error: r.error, status: REPAIR_WORD[r.status as RepairStatus] ?? r.status, commit: r.commit_sha?.slice(0, 7) ?? null, cause: r.cause, change: r.summary, files: r.files.split('\n').filter(Boolean), checks: r.checks, second_look: r.review_verdict ? `${r.review_verdict}: ${r.review_note}` : r.review_note || null, terminal: r.eye_verdict ? `${r.eye_verdict} (${r.eye_by}): ${r.eye_note}` : 'ждёт проверки', at: r.created_at, installed_at: r.installed_at })),
        lessons,
      };
    },
  }),
  defineTool({
    name: 'code_reviews',
    recordType: 'office',
    description:
      "The journal of code reviews (plan 04 §3.1): every new commit on main of REVERSE gets the Eye's second look by itself. Per commit: who wrote it, the verdict (ок / замечания / неясно / ждёт / только заметки / до журнала), the findings (file, line, «bug» = surely broken or «risk» = breaks in a named case, the problem) and the office task. Newest first; status «issues» lists only commits with findings. Off by default (Настройки → REVERSE): then every commit is «до журнала». When on, read it at the start of a terminal session and fix or answer what the reviewer found.",
    args: z.object({ status: z.enum(['issues', 'ok', 'unclear', 'new', 'skipped', 'baseline']).optional(), limit: z.number().int().min(1).max(50).default(15) }),
    run: (args, t) => {
      const title: Record<string, string> = { ok: 'ок', issues: 'замечания', unclear: 'неясно', new: 'ждёт', skipped: 'только заметки', baseline: 'до журнала' };
      const rows = t.db.all<{ sha: string; subject: string; author: string; committed_at: string; status: string; findings: string; summary: string; reviewer: string; task_id: number | null; reviewed_at: string | null }>(
        `SELECT sha, subject, author, committed_at, status, findings, summary, reviewer, task_id, reviewed_at FROM code_reviews ${args.status ? 'WHERE status = ?' : "WHERE status <> 'baseline'"} ORDER BY committed_at DESC LIMIT ?`,
        args.status ? [args.status, args.limit] : [args.limit],
      );
      const counts = Object.fromEntries(t.db.all<{ status: string; n: number }>('SELECT status, COUNT(*) AS n FROM code_reviews GROUP BY status').map((r) => [title[r.status] ?? r.status, r.n]));
      return {
        counts,
        commits: rows.map((r) => {
          let findings: unknown = [];
          try {
            findings = JSON.parse(r.findings);
          } catch {
            findings = r.findings;
          }
          return { sha: r.sha.slice(0, 7), subject: r.subject, author: r.author, at: r.committed_at, verdict: title[r.status] ?? r.status, summary: r.summary, findings, reviewer: r.reviewer, task: r.task_id, reviewed_at: r.reviewed_at };
        }),
      };
    },
  }),
  defineTool({
    name: 'archive_quests',
    recordType: 'office',
    description:
      "The quests and lessons S3X://SYSTEM's headquarters put on the Altar from its archive: a quest for the office (on «да» it becomes a goal), a quest for the terminal (code of REVERSE: work for Llivel or the Eye), a lesson for an agent; the owner's decision (ждёт / да / нет, or closed by itself when its goal — a job working again or a deficit at its set point — held a day, or by a terminal that found it already done), the plan, the knowledge it stands on, the office task it became, and whether a terminal quest is done. A terminal quest with «да» and not done waits for Llivel or the Eye; when it is done: propose_action archive.quest_done. A waiting quest a terminal finds already done is closed the same way, with from llivel/eye and what shows it.",
    args: z.object({ status: z.enum(['waiting', 'approved', 'dismissed', 'all']).default('all'), limit: z.number().int().min(1).max(30).default(15) }),
    run: (args, t) => {
      const map = { waiting: 'proposed', approved: 'approved', dismissed: 'dismissed' } as const;
      const rows = t.db.all<{ id: number; who: string; title: string; brief: string; why: string; status: string; agent: string; task_id: number | null; cards: string; done_at: string | null; note: string; created_at: string; closed_by: string; goal: string }>(
        `SELECT p.id, q.who, p.title, p.brief, p.why, p.status, a.name AS agent, q.task_id, q.cards, q.done_at, q.note, q.created_at, q.closed_by, q.goal FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id JOIN agents a ON a.id = p.agent_id ${args.status === 'all' ? '' : 'WHERE p.status = ?'} ORDER BY q.proposal_id DESC LIMIT ?`,
        args.status === 'all' ? [args.limit] : [map[args.status], args.limit],
      );
      return rows.map((r) => {
        let ids: number[] = [];
        try {
          ids = (JSON.parse(r.cards) as unknown[]).filter((x): x is number => Number.isInteger(x));
        } catch {
          ids = [];
        }
        const cards = ids.length ? t.db.all<{ id: number; title: string; url: string; layer: string }>(`SELECT id, title, url, layer FROM archive_items WHERE id IN (${ids.map(() => '?').join(', ')})`, ids) : [];
        return {
          id: r.id,
          kind: r.who === 'lesson' ? `урок агенту «${r.agent}»` : r.who === 'office' ? 'квест для Офиса' : 'квест для терминала',
          title: r.title,
          decision: r.closed_by === 'goal' ? 'закрыт сам: цель достигнута' : r.closed_by === 'terminal' ? 'закрыт терминалом: уже сделано' : r.closed_by === 'merged' ? 'снят сам: заменён новым с той же целью' : r.status === 'proposed' ? 'ждёт' : r.status === 'approved' ? 'да' : 'нет',
          goal: r.goal,
          plan: truncate(r.brief, 800),
          why: r.why,
          cards: cards.map((c) => ({ id: c.id, title: c.title, url: c.url, layer: LAYER_TITLE[c.layer as Layer] ?? c.layer })),
          task_id: r.task_id,
          done: r.done_at ? { at: r.done_at, note: r.note } : null,
          at: r.created_at,
        };
      });
    },
  }),
  defineTool({
    name: 'office_agents',
    recordType: 'office',
    description:
      "The office team, for plans: each agent's slug, name, department, what it does, what it may use (web, code, checks, heavy = big models first), whether it prepares things for outside (then it may only be the last stage of a plan), whether plans may include it, and its own engine if one is set. Use the slugs in agent.task and agent.plan.",
    args: z.object({}),
    run: (_args, t) => {
      const engines = new Map(t.db.all<{ slot: number; name: string }>('SELECT slot, name FROM agent_engines').map((e) => [e.slot, e.name]));
      return t.db.all<{ slug: string; name: string; department: string; role: string; outbound: number; prefer_slot: number }>('SELECT slug, name, department, role, outbound, prefer_slot FROM agents ORDER BY sort, id').map((a) => {
        const stock = ROSTER.find((r) => r.slug === a.slug);
        return {
          id: a.slug,
          name: a.name,
          department: DEPARTMENT_INFO[a.department as Department]?.title ?? a.department,
          does: truncate(stock?.plain ?? a.role, 160),
          can: [stock?.web ? 'web' : '', stock?.code ? 'code' : '', stock?.checks ? 'checks' : '', stock?.heavy ? 'heavy' : ''].filter(Boolean),
          outbound: a.outbound === 1,
          plannable: !NOT_PLANNED.has(a.slug),
          engine: a.prefer_slot ? (engines.get(a.prefer_slot) ?? null) : null,
        };
      });
    },
  }),
  defineTool({
    name: 'office_job',
    recordType: 'office',
    description:
      "One job of S3X://SYSTEM by the id of its goal task (agent.task without an agent and agent.plan return it): the plan's stages in order with agent, status, kind of work, the engine and model that answered and an excerpt of each result, then the summary once the conveyor is done. For an ordinary task id: that task with its kind and engine.",
    args: z.object({ task_id: z.number().int().positive() }),
    run: (args, t) => {
      type Row = { id: number; title: string; status: string; result: string; origin: string; kind: string; engine: string | null; model: string; agent: string; stage: number };
      const cols = 't.id, t.title, t.status, t.result, t.origin, t.kind, e.name AS engine, t.engine_model AS model, a.name AS agent, t.stage';
      const from = 'FROM agent_tasks t JOIN agents a ON a.id = t.agent_id LEFT JOIN agent_engines e ON e.slot = t.engine_slot';
      const engineOf = (r: Row): string | null => (r.engine ? `${r.engine}${r.model ? ` (${r.model})` : ''}` : null);
      const goal = t.db.get<Row>(`SELECT ${cols} ${from} WHERE t.id = ?`, [args.task_id]);
      if (!goal) return { found: false, id: args.task_id };
      const pipe = t.db.get<{ id: number; steps: string }>('SELECT id, steps FROM agent_pipelines WHERE slug = ?', [`goal-${goal.id}`]);
      if (!pipe) {
        const planning = /^цель[:\s]/i.test(goal.title) && (goal.status === 'queued' || goal.status === 'running');
        return { id: goal.id, title: goal.title, agent: goal.agent, status: goal.status, ...(planning ? { note: 'штаб ещё составляет план' } : {}), kind: goal.kind, engine: engineOf(goal), origin: goal.origin || 'reverse', result: truncate(goal.result, 2500) };
      }
      const run = t.db.get<{ id: number; status: string; verdict: string }>('SELECT id, status, verdict FROM agent_runs WHERE pipeline_id = ? ORDER BY id DESC LIMIT 1', [pipe.id]);
      const steps = JSON.parse(pipe.steps) as { agent: string; title: string }[];
      const tasks = run ? t.db.all<Row>(`SELECT ${cols} ${from} WHERE t.run_id = ? ORDER BY t.stage`, [run.id]) : [];
      const last = tasks.find((x) => x.stage === steps.length - 1);
      return {
        id: goal.id,
        title: goal.title,
        origin: goal.origin || 'reverse',
        plan: truncate(goal.result, 1200),
        conveyor: run ? { id: run.id, status: run.status, verdict: run.verdict || null } : null,
        stages: steps.map((st, i) => {
          const x = tasks.find((y) => y.stage === i);
          return { stage: i + 1, agent: x?.agent ?? st.agent, title: st.title, status: x?.status ?? 'pending', task_id: x?.id ?? null, kind: x?.kind ?? '', engine: x ? engineOf(x) : null, excerpt: x?.result ? truncate(x.result, 300) : '' };
        }),
        summary: last && (last.status === 'done' || last.status === 'waiting') ? truncate(last.result, 2500) : null,
      };
    },
  }),
  defineTool({
    name: 'office_jobs',
    recordType: 'office',
    description: "S3X://SYSTEM's latest goals, from REVERSE and from the terminals, newest first: the goal task id (for office_job), its title, where it came from and how far its conveyor got.",
    args: z.object({ limit: z.number().int().min(1).max(30).default(10) }),
    run: (args, t) =>
      t.db
        .all<{ id: number; title: string; status: string; origin: string; created_at: string }>(
          "SELECT t.id, t.title, t.status, t.origin, t.created_at FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE a.slug = 'llivel' AND t.title LIKE 'Цель:%' ORDER BY t.id DESC LIMIT ?",
          [args.limit],
        )
        .map((g) => {
          const run = t.db.get<{ id: number; status: string; verdict: string; steps: string }>('SELECT r.id, r.status, r.verdict, p.steps FROM agent_pipelines p JOIN agent_runs r ON r.pipeline_id = p.id WHERE p.slug = ? ORDER BY r.id DESC LIMIT 1', [`goal-${g.id}`]);
          const done = run ? (t.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM agent_tasks WHERE run_id = ? AND status IN ('done', 'waiting')", [run.id])?.n ?? 0) : 0;
          const total = run ? (JSON.parse(run.steps) as unknown[]).length : 0;
          return { id: g.id, title: g.title, origin: g.origin || 'reverse', at: g.created_at, conveyor: run ? `${run.status}: ${done}/${total}${run.verdict ? ` · ${run.verdict}` : ''}` : g.status === 'done' ? 'без конвейера' : 'план составляется' };
        }),
  }),
  defineTool({
    name: 'office_quality',
    recordType: 'office',
    description:
      "S3X://SYSTEM's quality ledger: for each kind of work (план, код, текст, поиск, сортировка, общее), engine and model, the tasks it answered in the last days — useful, empty, failed — the owner's good/bad marks and letters sent or skipped from them, with a score. The dispatcher reads it to put engines that keep failing a kind last.",
    args: z.object({ days: z.number().int().min(1).max(60).default(14), kind: z.enum(WORK_KINDS).optional() }),
    run: (args, t) => {
      const names = new Map(t.db.all<{ slot: number; name: string }>('SELECT slot, name FROM agent_engines').map((e) => [e.slot, e.name]));
      const rows = ledger((sql, params) => t.db.all(sql, params), new Date(t.now.getTime() - args.days * 86_400_000).toISOString()).filter((r) => !args.kind || r.kind === args.kind);
      return {
        days: args.days,
        rows: rows.map((r) => ({ id: `${r.kind}:${r.slot}:${r.model}`, kind: KIND_TITLE[r.kind], engine: names.get(r.slot) ?? `#${r.slot}`, model: r.model, runs: r.runs, useful: r.useful, empty: r.empty, failed: r.failed, good: r.good, bad: r.bad, letters_sent: r.sent, letters_skipped: r.skipped, score: Math.round(r.score * 100) / 100 })),
      };
    },
  }),
  defineTool({
    name: 'away_report',
    recordType: 'task',
    description:
      "What happened in REVERSE since the owner last looked: the office's tasks, the friend's call marks, leads that replied, letters sent and held, offers that moved, portfolio visits, orders worth a look, new leads, the Altar, broken background jobs. Plain text; every number is a count of real rows.",
    args: z.object({}),
    run: () => ({ report: agentsService(ctx).officeDay.away(ctx.health.broken())?.text ?? 'Нового нет.' }),
  }),
  defineTool({
    name: 'reverse_health',
    recordType: 'task',
    description: 'The pulse of REVERSE right now: background jobs that are broken (label, error, hint, failing since), the scheduled background jobs (every N min, running now, last pass ms, passes skipped while one was still going) and whether «Тишина» (everything the app does by itself held) is on.',
    args: z.object({}),
    run: () => ({
      silence: isSilent(ctx),
      broken: ctx.health.broken().map((b) => ({ label: b.label, error: b.lastError, hint: b.hint, since: b.failingSince })),
      // the other side refuses and said so itself: watched once a day, nothing to repair here
      shut_outside: ctx.health.outside().map((b) => ({ label: b.label, error: b.lastError, since: b.failingSince })),
      // what the app does by itself: how often, whether it is running now, how long the last pass took (core/jobs.ts)
      jobs: backgroundJobs.list(),
    }),
  }),
];
