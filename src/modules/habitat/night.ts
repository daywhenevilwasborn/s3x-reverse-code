import { nowIso } from '@main/core/clock';
import { hasTable } from '@main/db/util';
import { toDayKey, ownerHour } from '@shared/dates';
import { pluralRu, truncate } from '@shared/text';
import { GATE, ruleLikeness, rulesContradict } from './keys';
import { selfReview } from '@modules/agents/api';
import type { Db } from '@main/db/connection';
import { TRIAL_RUNS, IDLE_DAYS, SLEEP_FROM_HOUR, MERGE_LIKENESS, LOG_KEEP, DAY } from './numbers';
import { pct, type RunRow } from './records';
import type { HabitatService, HabitatServiceDeps } from './service';

/**
 * The night, part of the habitat service: the sleep (code only, no model) that counts the guard, merges near copies and
 * trims the stream, once a day from SLEEP_FROM_HOUR; and the weekly «что выучено» from the records.
 */
export class HabitatNight {
  constructor(
    private readonly svc: HabitatService,
    private readonly deps: HabitatServiceDeps,
  ) {}

  private now(): string {
    return nowIso(this.deps.clock);
  }

  private ago(days: number): string {
    return new Date(this.deps.clock.now().getTime() - days * DAY).toISOString();
  }

  private changed(): void {
    this.deps.events.emit({ type: 'data:changed', namespace: 'habitat' });
  }


  sleepDue(now: Date): boolean {
    return ownerHour(now) >= SLEEP_FROM_HOUR && this.svc.meta('sleep_day') !== toDayKey(now);
  }

  /**
   * The night's consolidation (code only, no model): the guard's count, near copies merged (with each other and with
   * what the owner already taught the agent), trials with nothing to judge them by put aside, the stream trimmed.
   */
  sleep(): string[] {
    const lines: string[] = [];
    const t = this.svc.evaluateTrials();
    if (t.proven) lines.push(`закреплено правил: ${t.proven}`);
    if (t.rolled) lines.push(`страж снял правил: ${t.rolled}`);
    const now = this.now();
    const active = this.deps.db
      .prepare("SELECT r.id, r.agent_id, r.text, coalesce((SELECT brief FROM agent_proposals p WHERE p.id = r.proposal_id), '') AS own FROM habitat_rules r WHERE r.status IN ('trial', 'proven') ORDER BY r.id")
      .all() as { id: number; agent_id: number; text: string; own: string }[];
    const kept = new Map<number, { id: number; text: string }[]>();
    let merged = 0;
    for (const r of active) {
      const mine = kept.get(r.agent_id) ?? [];
      // the owner's corrections, but not the rule's own one (an approved lesson is on trial as itself)
      const owner = (this.deps.db.prepare("SELECT note FROM agent_feedback WHERE agent_id = ? AND verdict = 'bad' ORDER BY id DESC LIMIT 30").all(r.agent_id) as { note: string }[])
        .map((f) => f.note)
        .filter((n) => n !== r.own);
      // «do X» and «do not X» share their words: they are not copies
      const twin = mine.find((k) => ruleLikeness(k.text, r.text) >= MERGE_LIKENESS && !rulesContradict(k.text, r.text));
      const taught = owner.find((n) => ruleLikeness(n, r.text) >= MERGE_LIKENESS);
      if (twin || taught) {
        const note = twin ? `склеено с правилом #${twin.id}` : 'это уже есть в твоих правилах агента';
        this.deps.db.prepare("UPDATE habitat_rules SET status = 'merged', decided_at = ?, decided_by = 'sleep', note = ?, updated_at = ? WHERE id = ?").run(now, note, now, r.id);
        merged += 1;
        continue;
      }
      mine.push({ id: r.id, text: r.text });
      kept.set(r.agent_id, mine);
    }
    if (merged) lines.push(`склеено повторов: ${merged}`);
    // rules of one agent that pull apart: found by words, put to the owner, nothing is changed
    const pulls: string[] = [];
    for (const list of kept.values())
      for (let i = 0; i < list.length; i += 1)
        for (let j = i + 1; j < list.length; j += 1) if (rulesContradict(list[i]!.text, list[j]!.text)) pulls.push(`#${list[i]!.id} «${truncate(list[i]!.text, 70)}» и #${list[j]!.id} «${truncate(list[j]!.text, 70)}»`);
    if (pulls.length) {
      lines.push(`правила тянут в разные стороны (решаешь ты): ${pulls.slice(0, 3).join('; ')}`);
      this.svc.log('doubt', `сон нашёл правила, которые противоречат друг другу: ${pulls.slice(0, 3).join('; ')}`);
    }
    // shared memory: the same proven rule learned by two agents or more is a candidate for the common rules (he decides)
    const common = commonCandidates(this.deps.db);
    if (common.length) {
      lines.push(`кандидаты в общие правила (у нескольких агентов, решаешь ты): ${common.slice(0, 3).map((c) => `«${truncate(c.text, 70)}» ×${c.agents}`).join('; ')}`);
    }
    // a rule the agent keeps breaking: one repeat this week is a warning before the second one rewrites it
    const broken = this.deps.db.prepare("SELECT id, text, repeats FROM habitat_rules WHERE status IN ('trial', 'proven') AND repeats > 0 AND repeat_at >= ?").all(this.ago(7)) as { id: number; text: string; repeats: number }[];
    if (broken.length) lines.push(`ошибка повторилась при действующем правиле: ${broken.slice(0, 3).map((b) => `#${b.id} «${truncate(b.text, 70)}» (${b.repeats})`).join('; ')}`);
    // (a rule the owner approved is never put aside by code: only he takes his own rule out)
    const idle = this.deps.db
      .prepare("UPDATE habitat_rules SET status = 'idle', decided_at = ?, decided_by = 'sleep', note = ?, updated_at = ? WHERE status = 'trial' AND source <> 'owner' AND trial_from < ? AND runs < ?")
      .run(now, `за ${IDLE_DAYS} дней меньше ${TRIAL_RUNS} задач: не на чем проверить`, now, this.ago(IDLE_DAYS), TRIAL_RUNS).changes;
    if (idle) lines.push(`отложено проб без задач: ${idle}`);
    const cut = this.deps.db.prepare('SELECT id FROM habitat_log ORDER BY id DESC LIMIT 1 OFFSET ?').get(LOG_KEEP) as { id: number } | undefined;
    if (cut) this.deps.db.prepare('DELETE FROM habitat_log WHERE id <= ?').run(cut.id);
    if (lines.length === 0) lines.push('спокойная ночь: закреплять, склеивать и снимать нечего');
    const week = this.weekDue() ? this.weekLearned() : null;
    if (week) {
      lines.push(`за неделю: ${week}`);
      this.svc.setMeta('week_at', now);
      this.svc.log('week', `что система выучила за неделю: ${week}`);
      // the self-improvement review: what changed in rules, memory, code and quests, and what the map did (self-review.ts)
      const review = selfReview(this.deps.db, this.deps.clock.now());
      lines.push(`обзор самоулучшения: ${review.lines.join('; ')}`);
      this.svc.log('review', `обзор самоулучшения за неделю: ${review.lines.join('; ')}`);
    }
    // the living exam the Altar gives for free: how the keys' order of the letters matched what the reviewer did
    const letters = this.svc.exam.letterRecord();
    if (letters.decided) lines.push(`письма на Алтаре: ключи угадали ${pct(letters.agree)} из ${letters.decided} ${pluralRu(letters.decided, 'решённого письма', 'решённых писем', 'решённых писем')}`);
    this.svc.setMeta('sleep_day', toDayKey(this.deps.clock.now()));
    this.svc.setMeta('sleep_at', now);
    this.svc.setMeta('sleep_lines', JSON.stringify(lines));
    this.svc.log('sleep', `сон: ${lines.join('; ')}`);
    this.changed();
    this.deps.events.emit({ type: 'data:changed', namespace: 'agents' });
    return lines;
  }

  /** The weekly «что выучено» is due a week after the last one (the first one at once). */
  private weekDue(): boolean {
    const at = this.svc.meta('week_at');
    return !at || Date.parse(this.now()) - Date.parse(at) >= 7 * 86_400_000 - 3_600_000;
  }

  /**
   * What S3X://SYSTEM learned in the last seven days, from the records: the lessons and what became of them, the
   * rules on trial and their verdicts, the repeats, the archive's finds, the questions the agents asked, the exam.
   * One line of numbers; an empty week says so.
   */
  weekLearned(): string {
    const since = this.ago(7);
    const n = (sql: string, ...args: unknown[]): number => (this.deps.db.prepare(sql).get(...args) as { n: number } | undefined)?.n ?? 0;
    const parts: string[] = [];
    const lessons = n("SELECT COUNT(*) AS n FROM agent_proposals WHERE kind = 'lesson' AND created_at >= ?", since);
    if (lessons) {
      const approved = n("SELECT COUNT(*) AS n FROM agent_proposals WHERE kind = 'lesson' AND created_at >= ? AND status = 'approved'", since);
      const repeats = n('SELECT COUNT(*) AS n FROM habitat_lessons WHERE repeat_of IS NOT NULL AND updated_at >= ?', since);
      parts.push(`уроков ${lessons}, принято ${approved}${repeats ? `, повторов уже действующих правил ${repeats}` : ''}`);
    }
    const trials = n('SELECT COUNT(*) AS n FROM habitat_rules WHERE created_at >= ?', since);
    const verdicts = this.deps.db.prepare("SELECT status, decided_by AS by, COUNT(*) AS n FROM habitat_rules WHERE decided_at >= ? GROUP BY status, decided_by").all(since) as { status: string; by: string; n: number }[];
    const v = (status: string, by?: string): number => verdicts.filter((x) => x.status === status && (by === undefined || x.by === by)).reduce((a, x) => a + x.n, 0);
    const doubt = n("SELECT COUNT(*) AS n FROM habitat_rules WHERE status = 'trial' AND decided_by = 'guard' AND updated_at >= ?", since);
    if (trials || verdicts.length || doubt)
      parts.push(
        [`новых правил на пробе ${trials}`, v('proven') ? `закреплено ${v('proven')}` : '', v('rolled') ? `снято стражем ${v('rolled')}` : '', v('merged', 'repeat') ? `переписано после повторов ${v('merged', 'repeat')}` : '', doubt ? `под вопросом ${doubt}` : '']
          .filter(Boolean)
          .join(', '),
      );
    if (hasTable(this.deps.db, 'archive_items')) {
      const finds = this.deps.db.prepare('SELECT layer, COUNT(*) AS n FROM archive_items WHERE created_at >= ? GROUP BY layer').all(since) as { layer: string; n: number }[];
      const all = finds.reduce((a, f) => a + f.n, 0);
      const known = finds.filter((f) => f.layer === 'knowledge' || f.layer === 'rule').reduce((a, f) => a + f.n, 0);
      parts.push(all ? `архив: находок ${all}, из них проверено в знание ${known}` : 'архив: новых находок нет');
    }
    if (hasTable(this.deps.db, 'habitat_skills')) {
      const lines = n('SELECT COUNT(*) AS n FROM habitat_skills WHERE created_at >= ?', since);
      const active = n("SELECT COUNT(*) AS n FROM habitat_skills WHERE status = 'active'");
      if (lines || active) parts.push(`книга приёмов: новых строк ${lines}, всего действует ${active}`);
    }
    if (hasTable(this.deps.db, 'system_questions')) {
      const asked = n('SELECT COUNT(*) AS n FROM system_questions WHERE created_at >= ?', since);
      const answered = n("SELECT COUNT(*) AS n FROM system_questions WHERE status = 'answered' AND updated_at >= ?", since);
      if (asked || answered) parts.push(`вопросов агентов системе ${asked}, отвечено с источником ${answered}`);
    }
    const exam = this.deps.db.prepare("SELECT * FROM habitat_exam_runs WHERE status = 'done' AND finished_at >= ? ORDER BY id DESC LIMIT 1").get(since) as RunRow | undefined;
    const pair = exam ? this.svc.exam.toRun(exam).summary?.pair : null;
    if (pair && pair.agree !== null) parts.push(`экзамен ключей: ${pct(pair.agree)} на ${pair.n} вопросах (порог ${pct(GATE.pair)})`);
    return parts.length ? parts.join('; ') : 'неделя без уроков, правил и находок: учиться было не на чем';
  }
}

/**
 * Shared and personal memory: a rule each agent learned for itself stays its own, but the same proven rule found in
 * two agents or more says something about the work, not the agent — a candidate for the common rules. Words only; the
 * night names the candidates, the owner decides, nothing is moved. Pure but for the read.
 */
export function commonCandidates(db: Db): { text: string; agents: number }[] {
  const rules = db.prepare("SELECT agent_id AS agent, text FROM habitat_rules WHERE status = 'proven'").all() as { agent: number; text: string }[];
  const groups: { text: string; agents: Set<number> }[] = [];
  for (const r of rules) {
    const g = groups.find((x) => ruleLikeness(x.text, r.text) >= MERGE_LIKENESS && !rulesContradict(x.text, r.text));
    if (g) g.agents.add(r.agent);
    else groups.push({ text: r.text, agents: new Set([r.agent]) });
  }
  return groups.filter((g) => g.agents.size >= 2).map((g) => ({ text: g.text, agents: g.agents.size })).sort((a, b) => b.agents - a.agents);
}
