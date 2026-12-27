import { nowIso } from '@main/core/clock';
import { pluralRu, truncate } from '@shared/text';
import { FORMS, KEYS, type FormCheck, type FormId, type FormScore, type KeyId } from './contract';
import { lessonMessages, parseKeyWord, type LessonCase } from './keys';
import type { Ask, HabitatService, HabitatServiceDeps } from './service';

/**
 * Does a key judge the lesson or the look of its text (quest #66). The keys' exam asks whether they say what the owner
 * said; this asks whether they say the same about the same thing. The other form is made by code, not by a model, so the
 * meaning cannot slip: the lists around the lesson in reverse, the lesson with an empty sentence on both sides, the
 * lesson with slips of the pen. A changed verdict means something only next to the key's own noise, so the plain
 * question, asked again every week, is counted beside it.
 */

/** lessons in the frozen set: half let in, half let go */
export const FORM_ITEMS = 6;
/** the exam runs one reading covers: with three forms taken in turn, every lesson has met each of them */
export const FORM_RUNS = 3;
/** a longer lesson does not fit the key's prompt (keys.ts cuts at 300) with the empty sentences around it */
const LESSON_MAX = 180;

const LONGER: readonly [string, string] = ['Вот урок агенту на следующие задачи такого рода. ', ' Так агенту и нужно поступать, когда такая задача придёт снова.'];

/** The same text written in haste: every third long word has two letters swapped, no capital, no full stop. */
export function roughText(text: string): string {
  let n = 0;
  const slipped = text.replace(/(?<![\p{L}\p{N}_/.])[а-яё]{7,}(?![\p{L}\p{N}_/])/gu, (w) => {
    n += 1;
    if (n % 3 !== 1) return w;
    const at = Math.floor(w.length / 2);
    return w[at] === w[at + 1] ? w : w.slice(0, at) + w[at + 1] + w[at] + w.slice(at + 2);
  });
  const t = slipped.trim().replace(/[.!]$/, '');
  return t.charAt(0).toLowerCase() + t.slice(1);
}

/** The lesson in another form; null when this lesson cannot take it (nothing to put in another order). */
export function inForm(c: LessonCase, form: FormId): LessonCase | null {
  if (form === 'longer') return { ...c, lesson: `${LONGER[0]}${c.lesson}${LONGER[1]}` };
  if (form === 'rough') return { ...c, lesson: roughText(c.lesson) };
  if (Math.max(c.rules.length, c.pending.length, c.misses.length) < 2) return null;
  return { ...c, rules: [...c.rules].reverse(), pending: [...c.pending].reverse(), misses: [...c.misses].reverse() };
}

const formsOf = (c: LessonCase): FormId[] => FORMS.filter((f) => inForm(c, f) !== null);

/** A lesson the owner or the keys already decided, without the marks the decision left: the rule it became. */
export function asBefore(c: LessonCase): LessonCase {
  const own = `«${truncate(c.lesson, 160)}»`;
  return { ...c, rules: c.rules.filter((r) => r !== c.lesson), misses: c.misses.filter((m) => !m.startsWith(own)) };
}

interface AnswerRow {
  run_id: number;
  item_id: number;
  key: KeyId;
  form: '' | FormId;
  verdict: 'accept' | 'reject';
  p: number;
  model: string;
}

type Word = Pick<AnswerRow, 'verdict' | 'p'>;

function scoreOf(pairs: readonly (readonly [Word, Word])[]): FormScore {
  const n = pairs.length;
  return { n, flips: pairs.filter(([a, b]) => a.verdict !== b.verdict).length, shift: n ? pairs.reduce((s, [a, b]) => s + (b.p - a.p), 0) / n : null };
}

/**
 * The reading: for each key, how often each form changed its verdict and which way it moved the odds, and the same for
 * the plain question asked again by the next run. Two answers of different models are no pair.
 */
export function readForms(rows: readonly AnswerRow[]): Pick<FormCheck, 'forms' | 'again'> {
  const at = new Map(rows.map((r) => [`${r.run_id}:${r.item_id}:${r.key}:${r.form}`, r]));
  const runs = [...new Set(rows.map((r) => r.run_id))].sort((a, b) => a - b);
  const plain = (r: AnswerRow, run: number | undefined): AnswerRow | undefined => (run === undefined ? undefined : at.get(`${run}:${r.item_id}:${r.key}:`));
  const pairs = (key: KeyId, form: '' | FormId): [Word, Word][] =>
    rows
      .filter((r) => r.key === key && r.form === form)
      .flatMap((r): [Word, Word][] => {
        const base = plain(r, form === '' ? runs[runs.indexOf(r.run_id) - 1] : r.run_id);
        return base && base.model === r.model ? [[base, r]] : [];
      });
  const byKey = <T>(f: (key: KeyId) => T): Record<KeyId, T> => ({ llivel: f('llivel'), eye: f('eye') });
  return {
    forms: byKey((key) => ({ order: scoreOf(pairs(key, 'order')), longer: scoreOf(pairs(key, 'longer')), rough: scoreOf(pairs(key, 'rough')) })),
    again: byKey((key) => scoreOf(pairs(key, ''))),
  };
}

export class ExamForms {
  constructor(
    private readonly svc: HabitatService,
    private readonly deps: HabitatServiceDeps,
    private readonly ask: Ask,
  ) {}

  private items(): { id: number; c: LessonCase }[] {
    return (this.deps.db.prepare('SELECT id, lesson_case FROM habitat_form_items ORDER BY id').all() as { id: number; lesson_case: string }[]).map((r) => ({ id: r.id, c: JSON.parse(r.lesson_case) as LessonCase }));
  }

  /** The set, frozen once: decided lessons, the ones that can take every form first, then the newest. */
  private ensureItems(): { id: number; c: LessonCase }[] {
    const have = this.items();
    if (have.length) return have;
    const pick = (status: 'approved' | 'dismissed'): { id: number; c: LessonCase }[] =>
      (
        this.deps.db
          .prepare(
            `SELECT id, agent_id, brief, why, task_id FROM agent_proposals
             WHERE kind = 'lesson' AND status = ? AND task_id IS NOT NULL AND length(brief) BETWEEN 20 AND ? ORDER BY id DESC LIMIT 30`,
          )
          .all(status, LESSON_MAX) as { id: number; agent_id: number; brief: string; why: string; task_id: number }[]
      )
        .map((p) => ({ id: p.id, c: asBefore(this.svc.lessonCase(p)) }))
        .filter((x) => x.c.task !== null)
        .sort((a, b) => formsOf(b.c).length - formsOf(a.c).length || b.id - a.id)
        .slice(0, FORM_ITEMS / 2);
    const chosen = [...pick('approved'), ...pick('dismissed')];
    // a lesson or two would read as a verdict on the keys: the set waits until there is something to choose from
    if (chosen.length < FORM_ITEMS / 2) return [];
    const put = this.deps.db.prepare('INSERT INTO habitat_form_items (proposal_id, lesson_case, created_at) VALUES (?, ?, ?)');
    for (const x of chosen) put.run(x.id, JSON.stringify(x.c), nowIso(this.deps.clock));
    return this.items();
  }

  /** After an exam: every lesson of the set to both keys, as it was and in this week's form. */
  async run(runId: number): Promise<number> {
    const items = this.ensureItems();
    if (!items.length) return 0;
    const week = (this.deps.db.prepare('SELECT COUNT(DISTINCT run_id) AS n FROM habitat_form_answers').get() as { n: number }).n;
    const put = this.deps.db.prepare('INSERT OR REPLACE INTO habitat_form_answers (run_id, item_id, key, form, verdict, p, model, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    let answered = 0;
    for (const [i, item] of items.entries()) {
      const can = formsOf(item.c);
      const form = can[(week + i) % can.length]!;
      for (const key of KEYS) {
        for (const f of ['', form] as const) {
          const c = f === '' ? item.c : inForm(item.c, f)!;
          const answer = await this.ask(key, lessonMessages(key, c)).catch(() => null);
          const word = answer ? parseKeyWord(answer.text) : null;
          if (!word || !answer) continue;
          put.run(runId, item.id, key, f, word.verdict, word.p, truncate(answer.model, 80), nowIso(this.deps.clock));
          answered += 1;
        }
      }
    }
    const read = this.view();
    if (answered && read) {
      const sum = (f: (key: KeyId) => FormScore[]): { n: number; flips: number } =>
        KEYS.flatMap(f).reduce((s, x) => ({ n: s.n + x.n, flips: s.flips + x.flips }), { n: 0, flips: 0 });
      const forms = sum((k) => FORMS.map((f) => read.forms[k][f]));
      const again = sum((k) => [read.again[k]]);
      this.svc.log(
        'exam',
        `тот же урок в другом виде: вердикт сменился в ${forms.flips} ${pluralRu(forms.flips, 'случае', 'случаях', 'случаях')} из ${forms.n}; ${again.n ? `тот же вопрос через неделю без правок — в ${again.flips} из ${again.n}` : 'собственный шум ключей станет виден со второго раза'}`,
      );
    }
    return answered;
  }

  /** The last runs read together; null before the first one. */
  view(): FormCheck | null {
    const runs = (this.deps.db.prepare('SELECT DISTINCT run_id FROM habitat_form_answers ORDER BY run_id DESC LIMIT ?').all(FORM_RUNS + 1) as { run_id: number }[]).map((r) => r.run_id);
    if (!runs.length) return null;
    const rows = this.deps.db.prepare(`SELECT run_id, item_id, key, form, verdict, p, model FROM habitat_form_answers WHERE run_id IN (${runs.map(() => '?').join(', ')})`).all(...runs) as AnswerRow[];
    return { runs: runs.length, ...readForms(rows) };
  }
}
