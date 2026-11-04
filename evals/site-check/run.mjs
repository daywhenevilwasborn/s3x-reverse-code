// `npm run eval:sites` — the live site check against sites the Eye checked by hand (cases.json).
// A false «no_booking» is the costly mistake: the letter then tells a business it has no booking when it has.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer, createServerModuleRunner } from 'vite';

const dir = (p) => fileURLToPath(new URL(p, import.meta.url));
const server = await createServer({ root: dir('../..'), configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true, include: [] } });
const runner = createServerModuleRunner(server.environments.ssr, { hmr: false });
try {
  const { checkSite } = await runner.import('/src/modules/leads/site-check.ts');
  const { cases } = JSON.parse(readFileSync(dir('cases.json'), 'utf8'));
  const only = process.argv[2];
  let wrong = 0;
  const results = await Promise.all(cases.filter((c) => !only || c.url.includes(only)).map(async (c) => {
    try {
      const r = await checkSite(c.url, 2026);
      const said = r.problems.includes('parked') || r.problems.includes('unreachable') ? 'parked' : r.problems.includes('no_booking') ? 'none' : 'booking';
      return { c, said, r };
    } catch (e) {
      return { c, said: 'error', r: { problems: [String(e)] } };
    }
  }));
  for (const { c, said, r } of results) {
    const ok = c.truth === 'other' || said === c.truth;
    if (!ok) wrong += 1;
    console.log(`${ok ? 'ok  ' : 'MISS'} ${c.truth.padEnd(7)} said ${said.padEnd(7)} ${c.url}  [${r.problems.join(', ')}]${r.evidence ? `  ← ${r.evidence}` : ''}`);
  }
  console.log(`\n${results.length - wrong}/${results.length} right`);
  process.exitCode = wrong ? 1 : 0;
} finally {
  await runner.close();
  await server.close();
}
