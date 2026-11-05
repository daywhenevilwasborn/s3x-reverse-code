import type { AppContext } from '@main/core/context';
import type { DirectionUse } from './contract';

type Database = AppContext['db'];

/**
 * What each line of work costs and what it brings back, over the last days: engine requests, tokens and working
 * minutes of the agents behind it, next to its results (letters sent and answered, offers sent and won, work done).
 * The cost comes from the task journal: every engine answer is written there with its tokens.
 */
interface Direction {
  key: string;
  name: string;
  agents: string[];
  results(db: Database, since: string): { label: string; value: number }[];
  /** the result that counts for «cost per result» */
  main: string;
}

const letters = (region: 'us' | 'pl') => (db: Database, since: string) => {
  const sent = (db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE region = ? AND status = 'sent' AND sent_at >= ?").get(region, since) as { n: number }).n;
  const answered = (
    db
      .prepare(
        "SELECT COUNT(DISTINCT o.lead_id) AS n FROM agent_outbox o JOIN leads l ON l.id = o.lead_id WHERE o.region = ? AND o.status = 'sent' AND o.sent_at >= ? AND l.status IN ('replied', 'call', 'won')",
      )
      .get(region, since) as { n: number }
  ).n;
  const won = (
    db.prepare("SELECT COUNT(DISTINCT o.lead_id) AS n FROM agent_outbox o JOIN leads l ON l.id = o.lead_id WHERE o.region = ? AND o.status = 'sent' AND o.sent_at >= ? AND l.status = 'won'").get(region, since) as {
      n: number;
    }
  ).n;
  return [
    { label: 'писем ушло', value: sent },
    { label: 'ответов', value: answered },
    { label: 'заказов', value: won },
  ];
};

const doneTasks = (agents: string[]) => (db: Database, since: string) => {
  const marks = agents.map(() => '?').join(',');
  const done = (
    db.prepare(`SELECT COUNT(*) AS n FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE a.slug IN (${marks}) AND t.status = 'done' AND t.updated_at >= ?`).get(...agents, since) as { n: number }
  ).n;
  return [{ label: 'задач готово', value: done }];
};

export const DIRECTIONS: Direction[] = [
  { key: 'us', name: 'Письма США', agents: ['letters', 'letters-us2', 'letters-us3', 'letters-us4'], results: letters('us'), main: 'ответов' },
  { key: 'pl', name: 'Письма Польша', agents: ['letters-pl', 'letters-pl2', 'letters-pl3', 'letters-pl4'], results: letters('pl'), main: 'ответов' },
  {
    key: 'useme',
    name: 'Useme',
    agents: ['hunter'],
    main: 'выбрали',
    results: (db, since) => {
      const day = since.slice(0, 10);
      const sent = (db.prepare("SELECT COUNT(*) AS n FROM bids WHERE platform = 'useme' AND sent_on >= ?").get(day) as { n: number }).n;
      const chosen = (db.prepare("SELECT COUNT(*) AS n FROM bids WHERE platform = 'useme' AND sent_on >= ? AND status IN ('chosen', 'won')").get(day) as { n: number }).n;
      return [
        { label: 'оферт', value: sent },
        { label: 'выбрали', value: chosen },
      ];
    },
  },
  { key: 'research', name: 'Исследования', agents: ['researcher', 'scout', 'analyst', 'strategist'], results: doneTasks(['researcher', 'scout', 'analyst', 'strategist']), main: 'задач готово' },
  {
    key: 'content',
    name: 'Контент и бренд',
    agents: ['scriptwriter', 'voice', 'art-director', 'prompter', 'curator'],
    results: doneTasks(['scriptwriter', 'voice', 'art-director', 'prompter', 'curator']),
    main: 'задач готово',
  },
  {
    key: 'sites',
    name: 'Сайты и качество',
    agents: ['web', 'model3d', 'critic', 'demo-reviewer', 'qa', 'auditor'],
    results: doneTasks(['web', 'model3d', 'critic', 'demo-reviewer', 'qa', 'auditor']),
    main: 'задач готово',
  },
];

const TOKENS = /ответ,\s*(\d+)\s*ток/;

export function directionUse(db: Database, since: string): DirectionUse[] {
  const known = new Set(DIRECTIONS.flatMap((d) => d.agents));
  const rows = db
    .prepare(
      `SELECT a.slug AS slug, e.task_id AS task, e.kind AS kind, e.text AS text, e.created_at AS at
       FROM agent_events e JOIN agent_tasks t ON t.id = e.task_id JOIN agents a ON a.id = t.agent_id
       WHERE e.created_at >= ? AND e.kind IN ('engine', 'start', 'result', 'error')
       ORDER BY e.id`,
    )
    .all(since) as { slug: string; task: number; kind: string; text: string; at: string }[];

  // per agent: requests and tokens; per task: from the first start to the last result
  const use = new Map<string, { req: number; tokens: number; tasks: Set<number> }>();
  const span = new Map<number, { slug: string; from: number; to: number }>();
  for (const r of rows) {
    const u = use.get(r.slug) ?? { req: 0, tokens: 0, tasks: new Set<number>() };
    use.set(r.slug, u);
    u.tasks.add(r.task);
    const t = new Date(r.at).getTime();
    const s = span.get(r.task);
    if (r.kind === 'start' && !s) span.set(r.task, { slug: r.slug, from: t, to: t });
    else if (s) s.to = t;
    if (r.kind === 'engine') {
      const m = TOKENS.exec(r.text);
      if (m) {
        u.req += 1;
        u.tokens += Number(m[1]);
      }
    }
  }
  const minutes = new Map<string, number>();
  // a task left hanging (a pause, a restart) counts for at most an hour
  for (const s of span.values()) minutes.set(s.slug, (minutes.get(s.slug) ?? 0) + Math.min(60, (s.to - s.from) / 60_000));

  const sum = (agents: string[]) => {
    let req = 0;
    let tokens = 0;
    let min = 0;
    const tasks = new Set<number>();
    for (const a of agents) {
      const u = use.get(a);
      if (u) {
        req += u.req;
        tokens += u.tokens;
        u.tasks.forEach((t) => tasks.add(t));
      }
      min += minutes.get(a) ?? 0;
    }
    return { req, tokens, minutes: Math.round(min), tasks: tasks.size };
  };

  const out: DirectionUse[] = DIRECTIONS.map((d) => {
    const cost = sum(d.agents);
    const results = d.results(db, since);
    const main = results.find((r) => r.label === d.main)?.value ?? 0;
    return { key: d.key, name: d.name, ...cost, results, perResult: main > 0 ? Math.round(cost.tokens / main) : null, mainLabel: d.main };
  });
  const rest = [...use.keys()].filter((s) => !known.has(s));
  const office = sum(rest);
  out.push({ key: 'office', name: 'Офис (штаб, учёт, стражи)', ...office, results: [], perResult: null, mainLabel: '' });
  return out;
}
