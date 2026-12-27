import { truncate } from '@shared/text';
import { outcomeOf } from '../dispatch';
import type { Ctx, Recipe } from './recipe';

/**
 * The end of a goal: an answer, not a stack of cuttings. Until 27.12 the last stage glued the first 420 characters of
 * every stage together and wrote «Всё внутреннее, ничего не ждёт»: the owner approved two goals, both came back with
 * «не нашлось» in the middle, and nothing said that the question was still open. Now the headquarters reads the results
 * whole, answers the goal and says by its sign of done whether it is reached.
 */
export function goalSummary(c: Ctx, taskBrief: string): Recipe | null {
  const run = Number(/запуск #(\d+)/.exec(taskBrief)?.[1] ?? 0);
  if (!run) return null;
  const goal = c.ctx.db.prepare('SELECT input FROM agent_runs WHERE id = ?').get(run) as { input: string } | undefined;
  const rows = c.ctx.db
    .prepare("SELECT t.stage, t.title, t.status, t.result, a.name AS agent FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.run_id = ? AND t.id <> COALESCE((SELECT MAX(id) FROM agent_tasks WHERE run_id = ? AND title LIKE 'Итог конвейера%'), 0) ORDER BY t.stage, t.id")
    .all(run, run) as { stage: number; title: string; status: string; result: string; agent: string }[];
  if (!goal || !rows.length) return null;
  const hollow = rows.filter((r) => outcomeOf(r.status, r.result) !== 'useful').map((r) => r.stage + 1);
  const waiting = rows.filter((r) => r.status === 'waiting').length;
  c.emit('tool', `Штаб: свожу итог по ${rows.length} стадиям${hollow.length ? `, без результата: ${hollow.join(', ')}` : ''}`);
  return {
    ask: [
      'Ты Штаб офиса. Стадии закончены: ответь владельцу на его ЦЕЛЬ. Не пересказывай стадии по очереди и не хвали работу.',
      'ПЕРВАЯ строка строго одна из трёх: «ЦЕЛЬ: достигнута — <чем это видно>», «ЦЕЛЬ: частично — <чего не хватает>», «ЦЕЛЬ: не достигнута — <почему>».',
      'Мерка — признак готовности из цели («Готово, когда…»), а без него — получил ли владелец ответ на то, что спросил. Стадия, которая ничего не нашла, цель не приближает. Сомневаешься между двумя словами — бери худшее.',
      'Дальше по-русски, коротко: 1) ответ на цель в 2–5 фразах, каждое число — только из РЕЗУЛЬТАТОВ СТАДИЙ; 2) «Не выяснено:» чего в результатах нет; 3) «Дальше:» один шаг, который даст больше всего, и кто его делает.',
    ].join('\n'),
    evidence: [
      `ЦЕЛЬ:\n${truncate(goal.input, 3000)}`,
      hollow.length ? `БЕЗ РЕЗУЛЬТАТА (проверено кодом): стадии ${hollow.join(', ')}` : '',
      waiting ? `ЖДЁТ «ДА» ВЛАДЕЛЬЦА: стадий ${waiting}, наружу ничего не ушло` : '',
      `РЕЗУЛЬТАТЫ СТАДИЙ:\n${rows.map((r) => `### ${r.stage + 1}. ${r.agent}: ${r.title} (${r.status})\n${truncate(r.result.trim(), 4000) || '— пусто —'}`).join('\n\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}
