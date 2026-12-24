import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { MechanicsSchema } from '@shared/settings';
import { agentsService } from '../services';
import { Archive } from './archive';
import { CARDINAL_AREAS, pickArea } from './cardinal-map';
import { knowledgeTree, treeText } from './knowledge-tree';
import { applyQuests } from './system-learning';
import { branchesOf, ensureBranches, noteVisit, pickBranch, placeOfTopic, topicOf, type Branch } from './tree-branches';
import { answerBud, TREE, treePass } from './tree-growth';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const start = (): TestApp => (app = createTestApp({ now: '2026-12-23T10:00:00Z', modules: ['agents', 'habitat'] }));
const area = (key: string) => CARDINAL_AREAS.find((a) => a.key === key)!;
const OFF = MechanicsSchema.parse({});

/** A checked, useful find of the scout on this branch. */
function card(t: TestApp, key: string, branch: number, title: string): number {
  const a = area(key);
  const archive = new Archive(t.ctx.db, () => t.clock.now());
  const { id } = archive.add({ title, what: `${title}: факт`, benefit: 'польза', url: `https://docs.example/${encodeURIComponent(title)}`, topic: topicOf(a, a.grow[branch]!) }, { foundBy: 'разведчик' });
  archive.judge([{ id, score: 2, official: true, foreign: false, duplicateOf: null, verdict: 'ок', benefit: 'польза' }], 'сито');
  return id;
}
const treeOf = (t: TestApp) => knowledgeTree(t.ctx.db, t.clock.now(), {});
const node = (t: TestApp, id: string) => treeOf(t).nodes.find((n) => n.id === id);
const undoLast = (t: TestApp, kind: string): void => {
  const row = t.ctx.db.prepare('SELECT id FROM decision_journal WHERE kind = ? ORDER BY id DESC LIMIT 1').get(kind) as { id: number };
  t.ctx.actions.undo(row.id);
};

describe('the Cardinal’s tree (23.12)', () => {
  it('hangs a card on the branch it was found on, also under a topic cut short', () => {
    const t = start();
    const a = area('memory');
    const id = card(t, 'memory', 1, 'Правило с условием');
    expect(node(t, `card:${id}`)).toMatchObject({ area: 'memory', state: 'bud', parent: `branch:memory:${a.grow[1]}` });
    expect(node(t, `branch:memory:${a.grow[1]}`)?.state).toBe('bud');
    expect(node(t, `branch:memory:${a.grow[2]}`)?.state).toBe('dark');
    const cut = `${topicOf(a, a.grow[1]!).slice(0, 60)}…`;
    expect(placeOfTopic(t.ctx.db, CARDINAL_AREAS, cut)).toMatchObject({ branch: a.grow[1] });
    expect(placeOfTopic(t.ctx.db, CARDINAL_AREAS, 'из терминала')).toBeNull();
  });

  it('a bud grows into a quest by a click, is taken when done, and bears fruit only when its goal holds', () => {
    const t = start();
    const svc = agentsService(t.ctx);
    const id = card(t, 'stability', 0, 'Самопочинка');
    expect(answerBud(t.ctx, svc, id, 'grow')).toMatch(/квест #\d+ ждёт/);
    const quest = (t.ctx.db.prepare('SELECT proposal_id AS id FROM archive_quests').get() as { id: number }).id;
    expect(node(t, `quest:${quest}`)).toMatchObject({ state: 'growing', parent: `card:${id}`, area: 'stability' });
    expect(() => answerBud(t.ctx, svc, id, 'grow')).toThrow(/уже получила ответ/);
    // the card under its quest is one thing, counted once
    expect(treeOf(t).counts).toMatchObject({ growing: 1, buds: 0, taken: 0 });

    t.ctx.db.prepare("UPDATE archive_quests SET done_at = ?, note = 'commit abc', goal = 'job:probe' WHERE proposal_id = ?").run(t.clock.now().toISOString(), quest);
    expect(node(t, `quest:${quest}`)?.state).toBe('taken');
    t.ctx.health.ok('probe', 'проба');
    expect(node(t, `quest:${quest}`)?.state).toBe('fruit');
    t.ctx.health.fail('probe', 'проба', { error: 'снова', hint: '', after: 1 });
    expect(node(t, `quest:${quest}`)).toMatchObject({ state: 'hollow' });
    expect(treeText(t.ctx.db, t.clock.now(), {})).toContain('Пустые узлы');
  });

  it('a quest closed as already there grows nothing, and its card is no bud any more', () => {
    const t = start();
    const svc = agentsService(t.ctx);
    const id = card(t, 'stability', 0, 'Уже есть');
    answerBud(t.ctx, svc, id, 'grow');
    t.ctx.db.prepare("UPDATE archive_quests SET done_at = ?, note = 'уже сделано, закрыт без «да»: давно в коде', closed_by = 'terminal'").run(t.clock.now().toISOString());
    expect(treeOf(t).nodes.filter((n) => n.kind !== 'branch')).toHaveLength(0);
    expect(treeOf(t).counts.withered).toBe(2);
  });

  it('a mechanic bears fruit by what it changed in the journal, and is not drawn while off', () => {
    const t = start();
    const id = card(t, 'memory', 0, 'Лишнее');
    answerBud(t.ctx, agentsService(t.ctx), id, 'drop');
    const on = knowledgeTree(t.ctx.db, t.clock.now(), OFF);
    expect(on.nodes.find((n) => n.id === 'mech:treeGrowth')).toMatchObject({ state: 'fruit', area: 'knowledge' });
    expect(on.nodes.find((n) => n.id === 'mech:repairer')).toMatchObject({ state: 'taken' });
    expect(knowledgeTree(t.ctx.db, t.clock.now(), { ...OFF, repairer: false }).nodes.some((n) => n.id === 'mech:repairer')).toBe(false);
    undoLast(t, 'mech.tree.answer');
    expect(node(t, `card:${id}`)?.state).toBe('bud');
  });

  it('the headquarters grows a branch out of a real card only, never one the part has, and the scout goes there first', () => {
    const t = start();
    const svc = agentsService(t.ctx);
    const id = card(t, 'engines', 0, 'Пакетная обработка');
    const other = card(t, 'memory', 0, 'Закрытое');
    const say = (o: unknown) => applyQuests(t.ctx, svc, 1, `План.\n\`\`\`json\n${JSON.stringify(o)}\n\`\`\``);
    const text = 'ночные пакетные запросы со скидкой';
    const lines = say({
      quests: [],
      lessons: [],
      branches: [
        { area: 'engines', text: 'что-то без знания', query: 'x', card: 999, why: '' },
        { area: 'engines', text: area('engines').grow[1], query: 'x', card: id, why: '' },
        { area: 'engines', text, query: 'LLM batch API discount', card: id, why: 'дешевле' },
      ],
      answers: [{ card: other, why: 'коротко' }, { card: other, why: 'уже есть: ночной сон сводит память' }],
    });
    expect(lines.at(-1)).toBe('древо: новых веток 1, знаний с ответом «не нужно» 1');
    const grown = branchesOf(t.ctx.db, area('engines')).at(-1)!;
    expect(grown).toMatchObject({ text, grown: true, dry: false, card: id });
    // the code's own directions were visited, the new one was not
    for (const g of area('engines').grow) noteVisit(t.ctx.db, 'engines', g);
    ensureBranches(t.ctx.db, CARDINAL_AREAS, t.clock.now());
    for (const g of area('engines').grow) noteVisit(t.ctx.db, 'engines', g);
    const pick = pickArea(t.ctx.db, t.clock.now(), (k) => (k === 'engines' ? null : t.clock.now().toISOString()), () => 0);
    expect(pick).toMatchObject({ direction: text });
    expect(pick.queries[0]).toBe('LLM batch API discount');
    undoLast(t, 'mech.tree.grow');
    expect(branchesOf(t.ctx.db, area('engines')).at(-1)?.dry).toBe(true);
    say({ branches: [{ area: 'engines', text, query: 'q', card: id, why: '' }] });
    expect(branchesOf(t.ctx.db, area('engines')).filter((b) => b.grown && !b.dry)).toHaveLength(0);
  });

  it('a branch with no use after several visits dries up, two a day at most; a card nobody needed is let go; the switch stops both', () => {
    const t = start();
    ensureBranches(t.ctx.db, CARDINAL_AREAS, t.clock.now());
    t.ctx.db.prepare('UPDATE cardinal_branches SET visits = ?').run(TREE.dryAfter);
    const id = card(t, 'compute', 0, 'Полезное ядро');
    t.ctx.settings.update('reverse', { mechanics: { ...t.ctx.settings.get().reverse.mechanics, treeGrowth: false } });
    expect(treePass(t.ctx, t.clock.now())).toEqual({ dried: 0, letGo: 0 });
    t.ctx.settings.update('reverse', { mechanics: { ...t.ctx.settings.get().reverse.mechanics, treeGrowth: true } });
    expect(treePass(t.ctx, t.clock.now()).dried).toBe(TREE.dryPerDay);
    expect(treePass(t.ctx, t.clock.now()).dried).toBe(0);
    for (let i = 0; i < 40; i += 1) {
      t.clock.advanceDays(1);
      treePass(t.ctx, t.clock.now());
    }
    // the parts keep something to grow from, and the branch that gave a card lives
    for (const a of CARDINAL_AREAS) expect(branchesOf(t.ctx.db, a).filter((b) => !b.dry).length).toBeGreaterThanOrEqual(TREE.keepLive);
    expect(branchesOf(t.ctx.db, area('compute'))[0]!.dry).toBe(false);
    expect(node(t, `card:${id}`)?.state).toBe('bud');
    t.clock.advanceDays(6);
    expect(treePass(t.ctx, t.clock.now()).letGo).toBe(1);
    expect(node(t, `card:${id}`)).toBeUndefined();
    undoLast(t, 'mech.tree.answer');
    t.clock.advanceDays(46);
    expect(treePass(t.ctx, t.clock.now()).letGo).toBe(0);
    expect(treeOf(t).days.length).toBeGreaterThan(30);
  });

  it('the scout takes the least visited branch with room, and a part nobody looked into for a week comes up', () => {
    const b = (text: string, visits: number, dry = false): Branch => ({ text, visits, dry, query: '', why: '', card: null, grown: false, at: null });
    expect(pickBranch([b('a', 2), b('b', 1), b('c', 0, true)], new Map(), 0).text).toBe('b');
    expect(pickBranch([b('a', 2), b('b', 1)], new Map([['b', 3]]), 0).text).toBe('a');
    expect(pickBranch([b('a', 1), b('b', 1)], new Map(), 1).text).toBe('b');
    const t = start();
    const day = t.clock.now().toISOString();
    const old = new Date(t.clock.now().getTime() - 8 * 86_400_000).toISOString();
    expect(pickArea(t.ctx.db, t.clock.now(), (k) => (k === 'security' ? old : day), () => 0).area.key).toBe('security');
  });

  it('counts the visits made before the tree from the part’s own turn', () => {
    const t = start();
    const grow = area('memory').grow;
    t.ctx.db.prepare("INSERT OR REPLACE INTO agent_meta (key, value) VALUES ('scout.turn:memory', ?)").run(String(grow.length + 1));
    ensureBranches(t.ctx.db, CARDINAL_AREAS, t.clock.now());
    ensureBranches(t.ctx.db, CARDINAL_AREAS, t.clock.now());
    expect(branchesOf(t.ctx.db, area('memory')).map((b) => b.visits)).toEqual([2, ...grow.slice(1).map(() => 1)]);
  });
});
