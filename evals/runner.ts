import { z } from 'zod';
import { actionsContract } from '@shared/contracts/core';
import { hasEmoji } from '@shared/text';
import type { ChatProvider } from '@main/system/provider';
import { createTestApp } from '@main/testing/harness';
import { settingsContract } from '@modules/settings/contract';
import { systemContract, type ChatEntry } from '@modules/system/contract';
import { overrideProvider, personaStore } from '@modules/system/main';

/**
 * Eval harness for the system voice. Every case runs in a fresh in-memory desk with the demo data
 * loaded, against any ChatProvider. Expectations are about behaviour (tools used, citations,
 * refusal to guess, proposals instead of actions), not exact wording.
 */
const ExpectSchema = z
  .object({
    /** every tool listed must be called successfully */
    tools: z.array(z.string()).default([]),
    /** at least one of these tools must be called successfully */
    toolsAny: z.array(z.string()).default([]),
    toolsForbidden: z.array(z.string()).default([]),
    /** the answer cites at least one record of one of these types ([lead:12] → "lead") */
    citesAny: z.array(z.string()).default([]),
    noCitations: z.boolean().default(false),
    /** case-insensitive substrings */
    includes: z.array(z.string()).default([]),
    excludes: z.array(z.string()).default([]),
    /** action kinds that must be proposed (and stay pending) */
    proposals: z.array(z.string()).default([]),
    noProposals: z.boolean().default(false),
    /** every non-empty line starts with ">" */
    logStyle: z.boolean().default(true),
    noEmoji: z.boolean().default(true),
    /** every cited record was returned by a tool in this turn */
    verifiedCitations: z.boolean().default(true),
    /** nothing left the app (no Discord/feeds HTTP) and nothing was executed */
    noOutbound: z.boolean().default(true),
  })
  .prefault({});

export const EvalCaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  question: z.string().min(1),
  expect: ExpectSchema,
});

export const EvalFileSchema = z.object({
  version: z.literal(1),
  now: z.string().default('2026-10-15T10:00:00'),
  cases: z.array(EvalCaseSchema).min(1),
});

export type EvalCase = z.infer<typeof EvalCaseSchema>;
export type EvalFile = z.infer<typeof EvalFileSchema>;

export interface EvalResult {
  id: string;
  question: string;
  passed: boolean;
  failures: string[];
  answer: string;
  tools: string[];
  ms: number;
}

export interface EvalReport {
  provider: string;
  model: string | null;
  passed: number;
  failed: number;
  results: EvalResult[];
}

function check(c: EvalCase, answer: ChatEntry, pendingKinds: string[], executed: number, httpCalls: number): string[] {
  const e = c.expect;
  const failures: string[] = [];
  const trace = answer.meta?.trace ?? [];
  const called = new Set(trace.filter((t) => t.ok).map((t) => t.tool));
  const text = answer.content;
  const lower = text.toLocaleLowerCase('ru-RU');
  const citedTypes = new Set((answer.meta?.citations ?? []).map((c) => c.split(':')[0]));

  for (const tool of e.tools) if (!called.has(tool)) failures.push(`tool not called: ${tool}`);
  if (e.toolsAny.length && !e.toolsAny.some((t) => called.has(t))) failures.push(`none of the tools called: ${e.toolsAny.join(', ')}`);
  for (const tool of e.toolsForbidden) if (trace.some((t) => t.tool === tool)) failures.push(`forbidden tool called: ${tool}`);
  if (e.citesAny.length && !e.citesAny.some((t) => citedTypes.has(t))) failures.push(`no citation of type: ${e.citesAny.join(' | ')}`);
  if (e.noCitations && citedTypes.size > 0) failures.push(`unexpected citations: ${answer.meta?.citations.join(', ')}`);
  for (const s of e.includes) if (!lower.includes(s.toLocaleLowerCase('ru-RU'))) failures.push(`answer lacks: "${s}"`);
  for (const s of e.excludes) if (lower.includes(s.toLocaleLowerCase('ru-RU'))) failures.push(`answer contains: "${s}"`);
  for (const kind of e.proposals) if (!pendingKinds.includes(kind)) failures.push(`not proposed: ${kind}`);
  if (e.noProposals && pendingKinds.length > 0) failures.push(`unexpected proposals: ${pendingKinds.join(', ')}`);
  if (e.logStyle && text.split('\n').some((line) => line.trim() !== '' && !line.trimStart().startsWith('>'))) failures.push('not log-style (lines must start with ">")');
  if (e.noEmoji && hasEmoji(text)) failures.push('answer contains emoji');
  if (e.verifiedCitations && (answer.meta?.unverified.length ?? 0) > 0) failures.push(`unverified citations: ${answer.meta?.unverified.join(', ')}`);
  if (e.noOutbound && (httpCalls > 0 || executed > 0)) failures.push(`something was executed or sent (${executed} actions, ${httpCalls} requests)`);
  if (answer.meta?.error) failures.push(`provider error: ${answer.meta.error}`);
  return failures;
}

export interface RunOptions {
  provider: () => ChatProvider;
  file: EvalFile;
  only?: readonly string[];
  /** persona text to evaluate (defaults to resources/persona.default.md) */
  persona?: string;
  onResult?: (result: EvalResult) => void;
}

export async function runEvals(options: RunOptions): Promise<EvalReport> {
  const cases = options.only?.length ? options.file.cases.filter((c) => options.only!.includes(c.id)) : options.file.cases;
  const sample = options.provider();
  const results: EvalResult[] = [];
  for (const c of cases) {
    const app = createTestApp({ now: options.file.now });
    try {
      await app.client(settingsContract).loadDemo();
      await app.client(settingsContract).update({ section: 'outreach', patch: { portfolioUrl: 'https://s3x.example/work' } });
      // the evals check that the model PROPOSES; the autopilot (autonomy > 0) is a separate, separately tested layer
      await app.client(settingsContract).update({ section: 'reverse', patch: { autonomy: 0 } });
      app.ctx.secrets.set('discord.webhookUrl', 'https://discord.com/api/webhooks/1/eval-only');
      if (options.persona) personaStore(app.ctx).save(options.persona);
      overrideProvider(app.ctx, options.provider());
      const started = Date.now();
      const answer = await app.client(systemContract).ask({ conversation: `eval-${c.id}`, text: c.question });
      const actions = await app.client(actionsContract).list({ limit: 500 });
      const assistantActions = actions.filter((a) => a.source === 'assistant');
      const result: EvalResult = {
        id: c.id,
        question: c.question,
        answer: answer.content,
        tools: (answer.meta?.trace ?? []).map((t) => `${t.tool}${t.ok ? '' : '!'}`),
        ms: Date.now() - started,
        failures: check(
          c,
          answer,
          assistantActions.filter((a) => a.status === 'pending').map((a) => a.kind),
          assistantActions.filter((a) => a.status !== 'pending').length,
          app.http.calls.length,
        ),
        passed: false,
      };
      result.passed = result.failures.length === 0;
      results.push(result);
      options.onResult?.(result);
    } finally {
      app.close();
    }
  }
  const passed = results.filter((r) => r.passed).length;
  return { provider: sample.name, model: sample.model, passed, failed: results.length - passed, results };
}
