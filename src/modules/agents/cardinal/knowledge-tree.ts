import type { KnowledgeTree, TreeCounts, TreeNode, TreeState } from '@shared/cardinal-tree';
import { MECHANICS, type MechanicId } from '@shared/mechanics';
import type { Mechanics } from '@shared/settings';
import { truncate } from '@shared/text';
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { CARDINAL_AREAS, painArea } from './cardinal-map';
import { systemDrives } from './drives';
import { branchesOf, placeOfTopic } from './tree-branches';

/**
 * The Cardinal's map as a tree of knowledge: progress that can be seen, and only the progress that really bears fruit.
 * A branch is a direction the scout looks into; on it hang the cards it brought, the quests built on
 * them and the rules the agents learned; the system's own mechanics grow on the part they serve. Nothing is set by hand
 * and nothing is drawn without a record: a node is «в деле» when a record says it went into the system, and bears fruit
 * only when another record shows it works — a rule's replays, a quest's goal that holds, a mechanic's changes in the
 * journal. What was looked at and not needed leaves the tree and is only counted.
 */

/** The part of REVERSE each mechanic serves. The finder's and the pulse's own are the business, not the system. */
const MECHANIC_AREA: Partial<Record<MechanicId, string>> = {
  painLadder: 'stability',
  repairer: 'stability',
  skillBook: 'memory',
  sleepMemory: 'memory',
  thirdKey: 'judging',
  shield: 'security',
  intent: 'office',
  nightPrep: 'office',
  idleDuties: 'office',
  holidays: 'office',
  pictureAsk: 'office',
  attention: 'terminals',
  questGoals: 'self',
  questAutostart: 'self',
  risingBar: 'self',
  treeGrowth: 'knowledge',
  vaultCopy: 'knowledge',
};

/** The part a quest without a card belongs to, by the deficit it aims at (drives.ts). */
const DRIVE_AREA: Record<string, string> = { competence: 'office', outcome: 'office', curiosity: 'knowledge', coherence: 'stability', calibration: 'judging', energy: 'engines' };

/** a mechanic bears fruit when it changed something this lately */
const TRACE_DAYS = 30;
/** a terminal closed the quest as work the system already had: nothing new grew */
const WAS_THERE = 'уже сделано';
const DAY = 86_400_000;

const plain = (t: string): string => t.replace(/^Квест для терминала:\s*/, '').replace(/^Цель:\s*/, '');
const pct = (v: number): string => `${Math.round(v * 100)}\u202f%`;

interface Card {
  id: number;
  layer: string;
  title: string;
  summary: string;
  benefit: string;
  url: string;
  topic: string;
  proposal_id: number | null;
  settled: string;
  settled_note: string;
  settled_at: string | null;
  updated_at: string;
}
interface Quest {
  id: number;
  who: string;
  cards: string;
  created_at: string;
  done_at: string | null;
  note: string;
  goal: string;
  closed_by: string;
  status: string;
  title: string;
  brief: string;
}
interface Rule {
  id: number;
  proposal_id: number | null;
  text: string;
  why: string;
  status: string;
  runs: number;
  bad: number;
  created_at: string;
  decided_at: string | null;
  verdict: string | null;
  tested: string | null;
}

const cardIds = (raw: string): number[] => {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : [];
  } catch {
    return [];
  }
};

/** Whether the quest's goal holds now, by the records it was aimed at. */
function goalProof(db: Db, now: Date): (goal: string) => { state: TreeState; proof: string } {
  const drives = new Map(systemDrives(db, now).map((d) => [d.id as string, d]));
  const job = hasTable(db, 'job_health') ? db.prepare('SELECT label, ok FROM job_health WHERE job = ?') : null;
  return (goal) => {
    const [kind, id = ''] = goal.split(/:(.*)/s);
    if (kind === 'job') {
      const j = job?.get(id) as { label: string; ok: number } | undefined;
      if (!j) return { state: 'taken', proof: 'сделано; работа, которую чинили, ещё не отчиталась' };
      return j.ok === 1 ? { state: 'fruit', proof: `«${j.label}» снова работает` } : { state: 'hollow', proof: `«${j.label}» снова сломана` };
    }
    if (kind === 'drive') {
      const d = drives.get(id);
      if (!d || d.deficit === null) return { state: 'taken', proof: 'сделано; показатель, на который нацелен квест, ещё не измерен' };
      return d.deficit === 0 ? { state: 'fruit', proof: `цель держится: «${d.title}» без отставания` } : { state: 'taken', proof: `сделано, но «${d.title}» отстаёт на ${pct(d.deficit)}: плод не показан` };
    }
    return { state: 'taken', proof: 'сделано; числа, по которому виден плод, у квеста нет' };
  };
}

/** A rule's state is what its replays and the agent's work say, not that it was written down. */
function ruleState(r: Rule): { state: TreeState; proof: string } {
  if (r.verdict === 'broken') return { state: 'hollow', proof: 'повторы своего случая: ошибка остаётся и с правилом' };
  if (r.verdict === 'holds') return { state: 'fruit', proof: 'повторы своего случая: с правилом ошибка уходит' };
  if (r.status === 'proven') return { state: 'taken', proof: `закреплено; польза повторами пока не доказана` };
  return { state: 'growing', proof: `на пробе: запусков ${r.runs}, плохих ${r.bad}` };
}

const RANK: Record<TreeState, number> = { fruit: 6, taken: 5, growing: 4, bud: 3, hollow: 2, seen: 1, dark: 0 };

export function knowledgeTree(db: Db, now: Date, mechanics: Partial<Mechanics> = {}): KnowledgeTree {
  const nodes: TreeNode[] = [];
  let withered = 0;
  const branchId = (area: string, text: string): string => `branch:${area}:${text}`;
  const areas = new Set(CARDINAL_AREAS.map((a) => a.key));
  const proofOf = goalProof(db, now);

  const quests = hasTable(db, 'archive_quests')
    ? (db
        .prepare(
          `SELECT q.proposal_id AS id, q.who, q.cards, q.created_at, q.done_at, COALESCE(q.note, '') AS note, COALESCE(q.goal, '') AS goal, COALESCE(q.closed_by, '') AS closed_by, p.status, p.title, p.brief
             FROM archive_quests q JOIN agent_proposals p ON p.id = q.proposal_id ORDER BY q.proposal_id`,
        )
        .all() as Quest[])
    : [];
  const stateOfQuest = (q: Quest): { state: TreeState; proof: string; at: string } =>
    q.done_at
      ? { ...proofOf(q.goal), at: q.done_at }
      : q.status === 'approved'
        ? { state: 'growing', proof: q.who === 'office' ? 'в работе у Офиса' : 'ждёт терминал: Лливель или Глаз', at: q.created_at }
        : { state: 'bud', proof: 'квест ждёт твоего «да» на Алтаре', at: q.created_at };
  const alive = quests.filter((q) => q.who !== 'lesson' && q.status !== 'dismissed' && q.closed_by !== 'merged' && !q.note.startsWith(WAS_THERE));
  withered += quests.filter((q) => q.who !== 'lesson').length - alive.length;
  const questOf = new Map(alive.map((q) => [q.id, q]));
  // proposals decided without anything growing: a quest the system already had, a lesson whose rule was taken back
  const closed = new Set(quests.filter((q) => q.who !== 'lesson' && !questOf.has(q.id)).map((q) => q.id));

  const rules = hasTable(db, 'habitat_rules')
    ? (db
        .prepare(
          `SELECT r.id, r.proposal_id, r.text, r.why, r.status, r.runs, r.bad, r.created_at, r.decided_at, t.verdict, t.at AS tested FROM habitat_rules r
             LEFT JOIN habitat_rule_tests t ON t.id = (SELECT MAX(id) FROM habitat_rule_tests WHERE rule_id = r.id AND verdict IN ('holds', 'quiet', 'broken'))
            WHERE r.status IN ('trial', 'proven') ORDER BY r.id`,
        )
        .all() as Rule[])
    : [];
  if (hasTable(db, 'habitat_rules')) {
    for (const r of db.prepare("SELECT proposal_id AS id FROM habitat_rules WHERE status NOT IN ('trial', 'proven')").all() as { id: number | null }[]) {
      withered += 1;
      if (r.id !== null) closed.add(r.id);
    }
  }
  const ruleOf = new Map(rules.flatMap((r) => (r.proposal_id === null ? [] : [[r.proposal_id, r] as const])));

  // --- the cards, on the branch they were found on
  const cards = hasTable(db, 'archive_items')
    ? (db
        .prepare("SELECT id, layer, title, summary, benefit, url, topic, proposal_id, settled, settled_note, settled_at, updated_at FROM archive_items WHERE layer IN ('knowledge', 'rule') ORDER BY id")
        .all() as Card[])
    : [];
  const cardArea = new Map<number, string>();
  for (const c of cards) {
    if (c.settled === 'dropped' || (c.settled === '' && c.proposal_id !== null && closed.has(c.proposal_id))) {
      withered += 1;
      continue;
    }
    const at = placeOfTopic(db, CARDINAL_AREAS, c.topic);
    // the scout's topics before the map, and the finds brought from a terminal, are about the terminals' own tools
    const area = at?.area.key ?? (/claude/i.test(`${c.topic} ${c.title}`) ? 'terminals' : 'knowledge');
    cardArea.set(c.id, area);
    const quest = c.proposal_id === null ? undefined : questOf.get(c.proposal_id);
    const rule = c.proposal_id === null ? undefined : ruleOf.get(c.proposal_id);
    const s: { state: TreeState; proof: string; at: string } =
      c.settled === 'taken'
        ? { state: 'taken', proof: c.settled_note, at: c.settled_at ?? c.updated_at }
        : quest
          ? { ...stateOfQuest(quest), proof: `на нём стоит квест #${quest.id}` }
          : rule
            ? { ...ruleState(rule), at: rule.decided_at ?? rule.created_at }
            : c.layer === 'rule'
              ? { state: 'taken', proof: 'твоё «да»; своего следа в записях нет', at: c.updated_at }
              : { state: 'bud', proof: 'проверено и полезно, ждёт ответа', at: c.updated_at };
    nodes.push({ id: `card:${c.id}`, area, parent: at?.branch ? branchId(area, at.branch) : null, kind: 'card', title: c.title, detail: c.benefit || c.summary, url: c.url, ...s });
  }

  // --- the quests: on the card they stand on, else on the part whose number they aim at
  for (const q of alive) {
    const card = cardIds(q.cards).find((id) => cardArea.has(id));
    const [kind, id = ''] = q.goal.split(/:(.*)/s);
    const area = card !== undefined ? cardArea.get(card)! : kind === 'job' ? painArea(id) : (DRIVE_AREA[id] ?? 'self');
    nodes.push({ id: `quest:${q.id}`, area, parent: card === undefined ? null : `card:${card}`, kind: 'quest', title: truncate(plain(q.title), 160), detail: truncate(q.note || q.brief, 400), url: '', ...stateOfQuest(q) });
  }

  // --- the rules of the agents
  for (const r of rules) {
    const card = r.proposal_id === null ? undefined : cards.find((c) => c.proposal_id === r.proposal_id && cardArea.has(c.id));
    nodes.push({ id: `rule:${r.id}`, area: 'memory', parent: card ? `card:${card.id}` : null, kind: 'rule', title: r.text, detail: r.why, url: '', at: r.tested ?? r.decided_at ?? r.created_at, ...ruleState(r) });
  }

  // --- the mechanics that are on, by what they changed
  const trace = hasTable(db, 'decision_journal')
    ? db.prepare("SELECT COUNT(*) AS n, MAX(at) AS last FROM decision_journal WHERE status = 'done' AND at >= ? AND substr(kind, 1, length(?)) = ?")
    : null;
  const since = new Date(now.getTime() - TRACE_DAYS * DAY).toISOString();
  for (const m of MECHANICS) {
    const area = MECHANIC_AREA[m.id];
    if (!area || !mechanics[m.id]) continue;
    const t = trace?.get(since, m.prefix, m.prefix) as { n: number; last: string | null } | undefined;
    nodes.push({
      id: `mech:${m.id}`,
      area,
      parent: null,
      kind: 'mechanic',
      state: t?.n ? 'fruit' : 'taken',
      title: '',
      detail: '',
      proof: t?.n ? `сработала за ${TRACE_DAYS} дней: ${t.n}` : `включена; следов в журнале за ${TRACE_DAYS} дней нет`,
      at: t?.last ?? null,
      url: '',
    });
  }

  // --- the branches, last: each is as far as the best node on it
  const finds = hasTable(db, 'archive_items') ? new Set((db.prepare("SELECT DISTINCT topic FROM archive_items WHERE topic LIKE 'Кардинал · %'").all() as { topic: string }[]).map((r) => {
    const at = placeOfTopic(db, CARDINAL_AREAS, r.topic);
    return at?.branch ? branchId(at.area.key, at.branch) : '';
  })) : new Set<string>();
  const branches: TreeNode[] = CARDINAL_AREAS.flatMap((a) =>
    branchesOf(db, a).map((b) => {
      const id = branchId(a.key, b.text);
      const best = nodes.filter((n) => n.parent === id).sort((x, y) => RANK[y.state] - RANK[x.state])[0];
      const state: TreeState = best?.state ?? (b.visits > 0 || finds.has(id) ? 'seen' : 'dark');
      const visits = b.visits > 0 ? `разведчик был здесь: ${b.visits}` : 'разведчик здесь ещё не был';
      return { id, area: a.key, parent: null, kind: 'branch' as const, state, title: b.text, detail: b.why, proof: b.dry ? `${visits}; ветка высохла: полезного не нашлось` : visits, at: b.at, url: '', grown: b.grown, dry: b.dry, visits: b.visits };
    }),
  );

  const all = [...branches, ...nodes].filter((n) => areas.has(n.area));
  return { nodes: all, counts: countsOf(all, withered), days: treeDays(db) };
}

/** A card and the quest on it are one thing done: the quest is counted, the card under it is not. */
function countsOf(nodes: readonly TreeNode[], withered: number): TreeCounts {
  const carried = new Set(nodes.map((n) => n.parent).filter((p): p is string => !!p && !p.startsWith('branch:')));
  const own = nodes.filter((n) => n.kind !== 'branch' && !carried.has(n.id));
  const n = (s: TreeState): number => own.filter((x) => x.state === s).length;
  return { taken: n('taken') + n('fruit') + n('hollow'), fruit: n('fruit'), growing: n('growing'), buds: n('bud'), hollow: n('hollow'), withered };
}

export function treeDays(db: Db, limit = 60): KnowledgeTree['days'] {
  if (!hasTable(db, 'cardinal_tree_days')) return [];
  return (db.prepare('SELECT day, taken, fruit FROM cardinal_tree_days ORDER BY day DESC LIMIT ?').all(limit) as KnowledgeTree['days']).reverse();
}

/** Today's row of the tree (the latest count of the day stays): the progress the map draws. */
export function snapshotTree(db: Db, now: Date, mechanics: Partial<Mechanics>): void {
  if (!hasTable(db, 'cardinal_tree_days')) return;
  const c = knowledgeTree(db, now, mechanics).counts;
  db.prepare('INSERT OR REPLACE INTO cardinal_tree_days (day, taken, fruit, growing, buds, hollow) VALUES (?, ?, ?, ?, ?, ?)').run(now.toISOString().slice(0, 10), c.taken, c.fruit, c.growing, c.buds, c.hollow);
}

/** The tree for the headquarters: what does not work, where a part has nowhere left to grow, the branches it has. */
export function treeText(db: Db, now: Date, mechanics: Partial<Mechanics>): string {
  const t = knowledgeTree(db, now, mechanics);
  const hollow = t.nodes.filter((n) => n.state === 'hollow' && n.kind !== 'branch');
  return [
    `ДРЕВО КАРТЫ: в деле ${t.counts.taken}, с плодом ${t.counts.fruit}, почек без ответа ${t.counts.buds}, пустых ${t.counts.hollow}.`,
    hollow.length ? `Пустые узлы (в системе есть, а не работают):\n${hollow.map((n) => `- ${truncate(n.title, 120)} — ${n.proof}`).join('\n')}` : '',
    `Ветки (область [id]: куда она растёт):\n${CARDINAL_AREAS.map((a) => {
      const own = branchesOf(db, a);
      const live = own.filter((b) => !b.dry);
      const dry = own.length - live.length;
      return `- ${a.name} [${a.key}]: ${live.map((b) => b.text).join('; ')}${dry ? ` (высохло: ${dry})` : ''}${live.length < 3 ? ' — РАСТИ НЕКУДА, нужна новая ветка' : ''}`;
    }).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n');
}
