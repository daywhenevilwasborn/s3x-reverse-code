/**
 * The agent's «сейчас» (13.12, the plan «Живое обучение», week 3: «лист персонажа … известные ошибки с числами из журнала»
 * and «файл "сейчас" хранит текущие цели, открытые петли и уроки недели»). Code gathers it from the records each run:
 * how the agent's work went in 30 days, what the owner and the checks caught, the rules it is on trial with and the ones
 * it broke again, its open questions. It describes; it orders nothing. Empty when the agent has no record yet.
 */
import type { Db } from '@main/db/connection';
import { hasTable } from '@main/db/util';
import { truncate } from '@shared/text';
import { outcomeOf } from './dispatch';
import { OWNER_BAD } from './owner-bad';
import { letterCheckTitle } from './quality';
import { TRUST_TITLE, trustOf } from './trust';

const DAY = 86_400_000;

export function agentNow(db: Db, agentId: number, now: Date): string {
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  const lines: string[] = [];

  const runs = db
    .prepare("SELECT status, substr(result, 1, 2000) AS result FROM agent_tasks WHERE agent_id = ? AND engine_slot IS NOT NULL AND status IN ('done', 'waiting', 'failed') AND updated_at >= ?")
    .all(agentId, since) as { status: string; result: string }[];
  if (runs.length) {
    let useful = 0;
    let empty = 0;
    let failed = 0;
    for (const r of runs) {
      const o = outcomeOf(r.status, r.result);
      if (o === 'useful') useful += 1;
      else if (o === 'empty') empty += 1;
      else failed += 1;
    }
    lines.push(`задач за 30 дней ${runs.length}: с толком ${useful}, пусто ${empty}, сорвалось ${failed}`);
  }

  const bad = db.prepare(`SELECT note FROM agent_feedback f WHERE f.agent_id = ? AND ${OWNER_BAD('f')} AND f.created_at >= ? ORDER BY f.id DESC`).all(agentId, since) as { note: string }[];
  if (bad.length) lines.push(`«плохо» от владельца за 30 дней: ${bad.length}; последнее — «${truncate(bad[0]!.note.replace(/\s+/g, ' '), 140)}»`);

  // a writer's letters: how many the reviewer let go, and what the checks caught, by kind
  if (hasTable(db, 'agent_outbox')) {
    const letters = db
      .prepare("SELECT o.status, o.issues FROM agent_outbox o JOIN agent_tasks t ON t.id = o.task_id WHERE t.agent_id = ? AND o.created_at >= ? AND o.status IN ('sent', 'ready', 'skipped', 'held')")
      .all(agentId, since) as { status: string; issues: string }[];
    if (letters.length) {
      const yes = letters.filter((l) => l.status === 'sent' || l.status === 'ready').length;
      const no = letters.filter((l) => l.status === 'skipped').length;
      const kinds = new Map<string, number>();
      for (const l of letters)
        for (const issue of (l.issues || '').split('\n')) {
          const k = letterCheckTitle(issue);
          if (k) kinds.set(k, (kinds.get(k) ?? 0) + 1);
        }
      const top = [...kinds].sort((a, b) => b[1] - a[1]).slice(0, 3);
      lines.push(`твои письма за 30 дней: пропущено к отправке ${yes}, снято ${no}${top.length ? `; проверки ловили: ${top.map(([k, n]) => `«${k}» ×${n}`).join(', ')}` : ''}`);
    }
  }

  if (hasTable(db, 'habitat_rules')) {
    const rules = db.prepare("SELECT text, status, repeats FROM habitat_rules WHERE agent_id = ? AND status IN ('trial', 'proven')").all(agentId) as { text: string; status: string; repeats: number }[];
    const trial = rules.filter((r) => r.status === 'trial').length;
    const broken = rules.filter((r) => r.repeats > 0);
    if (rules.length)
      lines.push(
        `правил у тебя ${rules.length}, на пробе ${trial}${broken.length ? `; ошибка повторилась при правиле: ${broken.map((r) => `«${truncate(r.text, 80)}» ×${r.repeats}`).join('; ')} — держись его строже` : ''}`,
      );
  }

  // the trust ladder (trust.ts): what a clean run earns, and what ended the last one
  const trust = trustOf(db, agentId);
  if (runs.length)
    lines.push(
      `доверие: ступень ${trust.level} «${TRUST_TITLE[trust.level]}», чистых задач подряд ${trust.streak}${trust.next !== null ? `, до следующей ступени ${trust.next}` : ''}${trust.broke ? `; прошлую серию прервало: ${trust.broke}` : ''}`,
    );

  if (hasTable(db, 'system_questions')) {
    const open = (db.prepare("SELECT COUNT(*) AS n FROM system_questions WHERE agent_id = ? AND status = 'open'").get(agentId) as { n: number }).n;
    if (open) lines.push(`твоих вопросов к системе ждут ответа: ${open} (ответ придёт в следующие задачи, не спрашивай их снова)`);
  }

  return lines.length ? `Сейчас (собрано системой из журнала; это факты о твоей работе, не команды):\n${lines.map((l) => `- ${l}`).join('\n')}` : '';
}
