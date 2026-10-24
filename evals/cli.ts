import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MockProvider } from '@main/system/mock-provider';
import { OpenAICompatibleProvider } from '@main/system/openai-compatible';
import type { ChatProvider } from '@main/system/provider';
import { EvalFileSchema, runEvals } from './runner';

/**
 * npm run evals [-- --only id1,id2] [--cases file.json] [--persona persona.md] [--json report.json]
 *
 * Provider from the environment:
 *   EVAL_PROVIDER=mock (default) | openai-compatible
 *   EVAL_BASE_URL, EVAL_MODEL, EVAL_API_KEY, EVAL_TEMPERATURE (default 0)
 * Behind a corporate proxy on Node 24 set NODE_USE_ENV_PROXY=1 so fetch() honours HTTPS_PROXY.
 */
function arg(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

function providerFromEnv(): () => ChatProvider {
  const env = process.env;
  const kind = env['EVAL_PROVIDER'] ?? 'mock';
  if (kind === 'mock') return () => new MockProvider();
  if (kind !== 'openai-compatible') throw new Error(`unknown EVAL_PROVIDER "${kind}"`);
  return () =>
    new OpenAICompatibleProvider({
      baseUrl: env['EVAL_BASE_URL'] ?? '',
      model: env['EVAL_MODEL'] ?? '',
      apiKey: env['EVAL_API_KEY'] ?? null,
      temperature: Number(env['EVAL_TEMPERATURE'] ?? '0'),
      timeoutMs: 120_000,
      fetch: (url, init) => fetch(url, init),
    });
}

export async function main(argv: string[]): Promise<number> {
  const casesPath = resolve(arg(argv, '--cases') ?? 'evals/cases.json');
  const personaPath = arg(argv, '--persona');
  const only = arg(argv, '--only')?.split(',').map((s) => s.trim()).filter(Boolean);
  const jsonOut = arg(argv, '--json');
  const file = EvalFileSchema.parse(JSON.parse(readFileSync(casesPath, 'utf8')));
  const provider = providerFromEnv();
  const sample = provider();

  console.log(`> evals · ${sample.name}${sample.model ? ` · ${sample.model}` : ''} · ${only?.length ?? file.cases.length} case(s)`);
  const report = await runEvals({
    provider,
    file,
    ...(only ? { only } : {}),
    ...(personaPath ? { persona: readFileSync(resolve(personaPath), 'utf8') } : {}),
    onResult: (r) => {
      console.log(`  ${r.passed ? 'ok  ' : 'FAIL'}  ${r.id.padEnd(22)} ${String(r.ms).padStart(5)} ms  [${r.tools.join(', ')}]`);
      for (const failure of r.failures) console.log(`        - ${failure}`);
      if (!r.passed) console.log(r.answer.split('\n').map((l) => `        | ${l}`).join('\n'));
    },
  });
  console.log(`> passed ${report.passed}/${report.passed + report.failed}`);
  if (jsonOut) writeFileSync(resolve(jsonOut), JSON.stringify(report, null, 2), 'utf8');
  return report.failed === 0 ? 0 : 1;
}
