import { truncate } from '@shared/text';
import type { Ctx, Recipe } from './recipe';

/** Headquarters: a goal in the owner's words becomes stages for the agents. */

/** Agents the headquarters never plans for: itself, the eye, and the ones that only look after the office. */
export const NOT_PLANNED = new Set(['llivel', 'eye', 'dispatcher', 'auditor', 'dogfood', 'janitor', 'ledger', 'sys-scout', 'sys-sieve', 'sys-reviewer']);

export interface PlanStep {
  agent: string;
  title: string;
  brief: string;
}

/**
 * The plan the headquarters wrote, taken from the first ```json block (or the first [...] in the text). Unknown agents and
 * empty steps are dropped, at most 6 stages, and an agent that sends things outside may only be the LAST stage, so that
 * nothing after it acts on an unapproved draft.
 */
export function parsePlan(answer: string, known: Set<string>, outbound: Set<string> = new Set()): { steps: PlanStep[]; dropped: string[] } {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(answer)?.[1];
  const bare = /\[[\s\S]*\]/.exec(answer)?.[0];
  const dropped: string[] = [];
  let raw: unknown = null;
  for (const text of [fenced, bare]) {
    if (!text) continue;
    try {
      raw = JSON.parse(text);
      break;
    } catch {
      /* try the next shape */
    }
  }
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { steps?: unknown }).steps) ? (raw as { steps: unknown[] }).steps : [];
  const steps: PlanStep[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const agent = String(o['agent'] ?? '').trim().toLowerCase();
    const title = String(o['title'] ?? '').trim().slice(0, 200);
    const brief = String(o['brief'] ?? '').trim().slice(0, 2000);
    if (!known.has(agent) || NOT_PLANNED.has(agent)) {
      dropped.push(agent || '(без агента)');
      continue;
    }
    if (!title) continue;
    steps.push({ agent, title, brief });
    if (steps.length >= 6) break;
  }
  const firstOut = steps.findIndex((s) => outbound.has(s.agent));
  if (firstOut >= 0 && firstOut < steps.length - 1) {
    for (const s of steps.splice(firstOut + 1)) dropped.push(`${s.agent} (после черновика, который ждёт «да»)`);
  }
  return { steps, dropped };
}

/** The headquarters («Штаб»): a goal → a plan of stages for the office's agents. */
export function goalPlan(c: Ctx): Recipe {
  const team = c.svc
    .overview()
    .filter((a) => !NOT_PLANNED.has(a.slug))
    .map((a) => `- ${a.slug} — ${a.name}: ${truncate(a.role, 150)}${a.outbound ? ' (готовит то, что уходит наружу: ждёт «да»)' : ''}`)
    .join('\n');
  c.emit('tool', 'Штаб: собираю план по цели');
  return {
    ask: [
      'Ты Штаб офиса. Разложи цель на 2–6 последовательных стадий для агентов из списка «КОМАНДА». Каждая стадия получает результат предыдущей.',
      'Бери только тех, кто реально нужен; не добавляй проверки ради проверок. Если нужны факты из интернета, первой ставь researcher или scout. Агент, чей результат уходит наружу, может быть только последней стадией.',
      'Итог по цели офис добавит сам, его в план не включай.',
      'Ответ: сначала 2–4 строки по-русски «как будем достигать цели», затем ОДИН блок ```json со списком объектов {"agent": "slug", "title": "что сделать", "brief": "конкретно: вход, что сдать, критерий готовности"}.',
    ].join('\n'),
    evidence: `ЦЕЛЬ: ${c.taskTitle.replace(/^цель[:\s]*/i, '')}
${c.taskBrief}

КОМАНДА:
${team}`,
  };
}
