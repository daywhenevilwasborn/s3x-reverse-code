import { hasTable } from '@main/db/util';
import { newsRecipe, reviewerRecipe, scoutRecipe, traderRecipe } from '@modules/pulse/api';
import { QUEST_TASK, questRecipe, SCOUT_SLUG, SIEVE_SLUG, systemScoutRecipe, systemSieveRecipe } from '../../cardinal/system-learning';
import { mailboxOfWriter } from '../../mail/outbox-types';
import { gitOf, REVIEW_SLUG, REVIEW_TASK, reviewRecipe } from '../code-review';
import { GOAL_SUMMARY } from '../goal-verdict';
import { lettersCount } from '../letters-count';
import { analystCount, dogfoodRun, draftBorderCheck, janitorReport, leakScan, pipelineSummary, pivotMemo, stageJudgement, truthAudit } from './audits';
import { demoReview, qaChecks, securityScan } from './code-checks';
import { foAudit, foHunt } from './front-office';
import { freshGigs } from './gigs';
import { goalSummary } from './goal-summary';
import { DM_TASK, lettersBatch, PRACTICE, REPLY_TASK, replyDraft } from './letters';
import { goalPlan, NOT_PLANNED } from './plan';
import type { Ctx, Recipe } from './recipe';
import { interfaceRefs, referenceInventory } from './references';
import { enginesReport, ledgerDay, memoryDigest, morningSummary, weeklyStats } from './reports';

/** Which recipe a task gets: what code prepares for the model, or does without one. */

/** True when the task is finished by code alone, so it can run even when every engine is resting. */
export function isCodeOnly(slug: string, title: string, brief: string): boolean {
  const text = `${title} ${brief}`.toLowerCase();
  if (slug === 'fo-hunter' || slug === 'fo-auditor') return true;
  if (slug === 'curator' && /recent\.design|интерфейс/.test(title.toLowerCase())) return true;
  return (slug === 'qa' && /typecheck|run_check|тест/.test(text)) || slug === 'dispatcher' || (slug === 'llivel' && /сводк/.test(text)) || slug === 'auditor' || slug === 'dogfood' || slug === 'janitor' || slug === 'ledger' || (slug === 'analyst' && analystCount(title) !== null) || (slug === 'hunter' && /свеж\S* заказ|новые заказы|заказы за сутки/i.test(title)) || (slug === 'memory' && /памят|дайджест/i.test(text)) || (slug === 'border' && /Результат предыдущей стадии/.test(brief)) || (slug === 'llivel' && /Итог конвейера/.test(title) && !GOAL_SUMMARY.test(title));
}

/** The recipe for a task, or null when the agent should simply work with tools. */
export async function pickRecipe(slug: string, c: Ctx): Promise<Recipe | null> {
  // only the TITLE chooses a recipe: a brief may carry the result of a previous stage, and its words must not hijack a
  // free task of the headquarters' plan into a routine (e.g. «проверить, есть ли заказы на канале» is not «свежие заказы»)
  const text = c.taskTitle.toLowerCase();
  if (slug === 'fo-hunter') return foHunt(c);
  if (slug === 'fo-auditor') return foAudit(c);
  // S3X://SYSTEM learns by itself (system-learning.ts): the scout's day, the sieve, the headquarters' quests
  if (slug === SCOUT_SLUG) return systemScoutRecipe(c.ctx, c.emit, undefined, c.taskTitle);
  if (slug === SIEVE_SLUG) return systemSieveRecipe(c.ctx, c.emit);
  // every commit of REVERSE gets the Eye's second look (code-review.ts)
  if (slug === REVIEW_SLUG && REVIEW_TASK.test(c.taskTitle.trim())) return reviewRecipe(c.ctx, c.taskTitle, gitOf(), c.emit);
  if (slug === 'llivel' && QUEST_TASK.test(c.taskTitle.trim())) return questRecipe(c.ctx, c.svc, NOT_PLANNED, c.emit);
  // the Pulse department: code gathers the facts, the model judges them once (pulse/office.ts)
  if (slug.startsWith('pulse-') && hasTable(c.ctx.db, 'pulse_tokens')) {
    if (slug === 'pulse-news') return newsRecipe(c.ctx);
    if (slug === 'pulse-scout') return scoutRecipe(c.ctx);
    if (slug === 'pulse-trader') return traderRecipe(c.ctx);
    if (slug === 'pulse-reviewer') return reviewerRecipe(c.ctx);
  }
  if (slug === 'qa' && /typecheck|run_check|тест/.test(text)) return qaChecks(c);
  if (slug === 'demo-reviewer' && /демо|demo|quality_run/.test(text)) return demoReview(c);
  if (slug === 'security' && /аудит|owasp|код/.test(text)) return securityScan(c);
  if (slug === 'dispatcher') return enginesReport(c);
  if (slug === 'ledger') return ledgerDay(c);
  if (slug === 'analyst') {
    const count = analystCount(c.taskTitle);
    if (count === 'letters') return { ask: null, evidence: '', final: lettersCount(c.ctx.db) };
    // any other question of a plan: he works on it with his own tools, not with the week's numbers
    return count === 'week' ? weeklyStats(c) : null;
  }
  if (slug === 'hunter' && /свеж\S* заказ|новые заказы|заказы за сутки/.test(text)) return freshGigs(c);
  if (slug === 'memory' && /памят|дайджест/.test(text)) return memoryDigest(c);
  if (slug === 'auditor') return truthAudit(c);
  if (slug === 'dogfood') return dogfoodRun(c);
  if (slug === 'janitor') return janitorReport(c);
  if (slug === 'strategist') return /записк|недел/.test(text) ? pivotMemo(c) : stageJudgement(c);
  if (slug === 'curator' && /recent\.design|интерфейс/.test(text)) return interfaceRefs(c);
  if (slug === 'curator' && /библиот|референс|стил/.test(text)) return referenceInventory(c);
  if (slug === 'border') return draftBorderCheck(c, c.taskBrief) ?? leakScan(c);
  if (slug === 'llivel' && GOAL_SUMMARY.test(c.taskTitle)) return goalSummary(c, c.taskBrief);
  if (slug === 'llivel' && /Итог конвейера/.test(c.taskTitle)) return pipelineSummary(c, c.taskBrief);
  if (slug === 'llivel' && /^цель[:\s]/i.test(c.taskTitle.trim())) return goalPlan(c);
  const reply = REPLY_TASK.exec(c.taskTitle.trim());
  // every mailbox has its own writer: the recipe works for that writer's mailbox only
  const box = mailboxOfWriter(slug);
  if (box && reply) return replyDraft(c, Number(reply[1]));
  if (box && DM_TASK.test(text)) return lettersBatch(c, box, false, true);
  if (box && PRACTICE.test(text)) return lettersBatch(c, box, true);
  if (box && /письма\s+(?:тр\S*\s+)?(?:следующ\S*\s+)?лид|следующ\S* лид/.test(text)) return lettersBatch(c, box);
  if (slug === 'llivel' && /сводк/.test(text)) return morningSummary(c);
  return null;
}
