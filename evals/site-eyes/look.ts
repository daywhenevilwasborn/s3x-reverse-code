/**
 * `npm run look -- https://site.example [niche]` — one real site through the same hidden browser as the letters: what is
 * proved, the first sentence and subject a US letter would get, and the picture that goes beside it (saved next to the
 * printed path). `npm run look -- --list sites.txt` — many of them (a line each: address, niche and name between tabs), without
 * pictures but with the buttons on the screen: how the rules judge a whole queue. Nothing is written to the app's data.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import type { Logger } from '@main/core/logger';
import type { SiteSight } from '@main/core/context';
import { lookAtSite, opensPage, photograph } from '@main/page-sight';
import { hardenApp } from '@main/security';
import { domainOf, letterFact } from '@modules/agents/mail/letter-facts';
import { fixOffers, isOrderingNiche } from '@modules/agents/mail/letter-style';
import { checkSite } from '@modules/leads/site-check';
import { photoPlan } from '@modules/leads/site-photo';
import { needsEyes, proveReport } from '@modules/leads/visitor-eyes';

const YEAR = new Date().getFullYear();
const AT_ONCE = 3;

async function look(url: string, niche: string, picturesTo: string | null, name?: string): Promise<string> {
  const out: string[] = [url];
  const read = await checkSite(url, YEAR, name);
  let sight: SiteSight | null = null;
  const eyes = { opensPage, lookAtSite: async (...a: Parameters<typeof lookAtSite>) => (sight = await lookAtSite(...a)) };
  const report = needsEyes(read) ? await proveReport(read, eyes, name, YEAR) : read;
  out.push(`  the code suspects: ${read.problems.join(', ') || 'nothing'}`, `  a browser proves:  ${report.problems.join(', ') || 'nothing'}${report.builder ? ` (${report.builder})` : ''}`);
  if (report.movedTo || report.nameSeen === false) out.push(`  whose site:        ${report.movedTo ? `theirs, moved to ${report.movedTo}` : 'the name is not on it'}`);
  if (report.evidence) out.push(`  how: ${report.evidence}`);
  for (const [p, said] of Object.entries(report.seen ?? {})) out.push(`  seen ${p}: ${said}`);
  const links = (sight as SiteSight | null)?.computer.links.map((l) => l.label).filter(Boolean) ?? [];
  if (!picturesTo && links.length) out.push(`  on the screen: ${[...new Set(links)].join(' | ').slice(0, 900)}`);
  const problem = fixOffers(report.problems, 'us', niche)[0]?.problem ?? report.problems[0];
  if (!problem) return out.join('\n');
  const seen = report.seen?.[problem as keyof typeof report.seen];
  const ready = letterFact({ problem, domain: domainOf(report.movedTo ?? url), ordering: isOrderingNiche(niche), salt: 0, ...(seen ? { seen } : {}), ...(report.certKind ? { certKind: report.certKind } : {}) });
  if (ready) out.push(`  subject: ${ready.subject}`, `  fact:    ${ready.fact}`);
  const plan = picturesTo ? photoPlan(problem, seen ?? '', report.movedTo ?? url) : null;
  if (picturesTo && plan) {
    mkdirSync(picturesTo, { recursive: true });
    const file = join(picturesTo, `${domainOf(url)}.jpg`);
    const picture = await photograph(plan.url, plan.ask);
    if (picture) writeFileSync(file, picture);
    out.push(picture ? `  picture: ${file} (${plan.caption})` : '  picture: the fault is not on the screen, nothing to photograph');
  }
  return out.join('\n');
}

async function main(): Promise<number> {
  const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined } as unknown as Logger;
  hardenApp((url) => url.startsWith('file:'), quiet);
  const [first = '', second = ''] = (process.env.LOOK ?? '').split('\n');
  if (first !== '--list') {
    console.log(await look(first, second, process.env.LOOK_OUT ?? '.'));
    return 0;
  }
  const sites = readFileSync(second, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  const next = async (): Promise<void> => {
    for (let line = sites.shift(); line; line = sites.shift()) {
      const [url = '', niche = '', name] = line.split('\t');
      console.log(await look(url, niche, null, name).catch((e: unknown) => `${url}\n  could not look: ${String(e instanceof Error ? e.message : e)}`));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, next));
  return 0;
}

app.on('window-all-closed', () => undefined);
void app
  .whenReady()
  .then(main)
  .catch((e: unknown) => {
    console.error(e);
    return 1;
  })
  .then((code) => app.exit(code));
