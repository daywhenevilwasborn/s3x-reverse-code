// `node scripts/repair-review.mjs <id> ok|bad --by Глаз|Лливель [--note "…"] [--lesson "…"]` — the terminal's verdict on
// a repair of the Repairer (src/modules/agents/cardinal/repair.ts). Writes one file into REVERSE's data folder; REVERSE
// takes it at its next pass (15 min): «bad» reverts an installed repair and keeps the lesson for the next repairs.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] ?? '' : '');
const id = Number(args[0]);
const verdict = args[1];
const by = opt('--by');
if (!Number.isInteger(id) || id <= 0 || !['ok', 'bad'].includes(verdict) || !by) {
  console.error('usage: node scripts/repair-review.mjs <id> ok|bad --by Глаз|Лливель [--note "…"] [--lesson "…"]');
  process.exit(1);
}
if (verdict === 'bad' && !opt('--note') && !opt('--lesson')) {
  console.error('«bad» needs --note or --lesson: what was wrong is what the next repairs learn');
  process.exit(1);
}
const dir = join(process.env.APPDATA, 'S3X DESK', 'repair', 'reviews');
mkdirSync(dir, { recursive: true });
const file = join(dir, `${id}-${Date.now()}.json`);
writeFileSync(file, JSON.stringify({ id, verdict, by, note: opt('--note'), lesson: opt('--lesson') }), 'utf8');
console.log(`verdict on repair #${id}: ${verdict} (${by}) → ${file}; REVERSE takes it within 15 minutes`);
