import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { defineAction, type ActionKind } from '@main/core/actions';
import type { AppContext } from '@main/core/context';
import { LeadCreateSchema } from '@modules/leads/contract';
import { leadsService } from '@modules/leads/api';
import { NICHES } from './catalog';
import { leadFromPlace, type FinderService } from './service';
import { domainGuesses, parseCorp, screenFirm } from './sunbiz';

/**
 * New Florida companies as leads (the mechanic «Новые фирмы»). The owner puts the state's corporate data files
 * (the daily filings) into the data folder's import\sunbiz; each file is read once. The shop-like new firms of the
 * finder's niches go on a watch list, and their likely domains are looked at on the day and again after 1, 3 and 6
 * weeks: a new company's site often comes weeks after the filing. A site that names the company and Florida, with a
 * way to write, becomes a lead like the finder's, marked as found here. Every lead made here is a system change with
 * an undo (it is removed while nobody has touched it); nothing is sent.
 */
export const FIRMS = {
  /** filings older than this are not new any more (a full file dropped by mistake is not a flood) */
  maxAgeDays: 45,
  /** firms taken from one file at most */
  perFile: 400,
  /** firms watched at once at most */
  watchMax: 800,
  /** firms looked at per pass (every 20 minutes) */
  perPass: 6,
  /** days after the filing on which the domains are looked at */
  lookDays: [0, 7, 21, 42],
  /** a file bigger than this is the state's full file, not a day's */
  maxFileMb: 60,
} as const;

export const firmsFolder = (ctx: AppContext): string => join(ctx.paths.dataDir, 'import', 'sunbiz');

const titleCase = (s: string): string => s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
const dayMs = 86_400_000;

/** Reads the new files of the folder once each; returns how many firms went on the watch list. */
export function importFirms(ctx: AppContext): number {
  const dir = firmsFolder(ctx);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  // 17.12: the first real files were read with the state taken as blank = not Florida; files read before that are read again once
  if (ctx.state.get('finder.firms.reader') !== '2') {
    ctx.state.set('finder.firms.files', '[]');
    ctx.state.set('finder.firms.reader', '2');
  }
  const read = new Set(JSON.parse(ctx.state.get('finder.firms.files') ?? '[]') as string[]);
  const files = readdirSync(dir)
    .filter((f) => /\.txt$/i.test(f) && !read.has(f))
    .sort();
  const now = ctx.clock.now();
  const oldest = new Date(now.getTime() - FIRMS.maxAgeDays * dayMs).toISOString().slice(0, 10);
  const insert = ctx.db.prepare(
    "INSERT OR IGNORE INTO finder_new_firms (number, name, niche, city, file_date, found_at, next_check_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'watch')",
  );
  let watched = (ctx.db.prepare("SELECT COUNT(*) AS n FROM finder_new_firms WHERE status = 'watch'").get() as { n: number }).n;
  let added = 0;
  for (const f of files) {
    read.add(f);
    const path = join(dir, f);
    if (statSync(path).size > FIRMS.maxFileMb * 1024 * 1024) {
      ctx.log.warn(`новые фирмы: ${f} — это полный файл штата, не дневной; пропущен`);
      continue;
    }
    let taken = 0;
    for (const line of readFileSync(path, 'latin1').split(/\r?\n/)) {
      if (taken >= FIRMS.perFile || watched >= FIRMS.watchMax) break;
      const rec = parseCorp(line);
      if (!rec || !rec.fileDate || rec.fileDate < oldest) continue;
      const { firm } = screenFirm(rec);
      if (!firm) continue;
      const r = insert.run(rec.number, rec.name, firm.niche.id, `${titleCase(rec.city)}, FL`, rec.fileDate, now.toISOString(), now.toISOString());
      taken += r.changes;
      watched += r.changes;
    }
    added += taken;
    ctx.activity.add('finder', 'finder.firms.file', { file: f, firms: taken });
  }
  ctx.state.set('finder.firms.files', JSON.stringify([...read].slice(-400)));
  return added;
}

interface FirmRow {
  number: string;
  name: string;
  niche: string;
  city: string;
  file_date: string;
  checks: number;
}

/** When a firm is looked at next, or null when its last look is done. */
export function nextLook(fileDate: string, checks: number, now: Date): string | null {
  const days = FIRMS.lookDays[checks];
  if (days === undefined) return null;
  const at = Math.max(Date.parse(`${fileDate}T00:00:00Z`) + days * dayMs, now.getTime());
  return new Date(at).toISOString();
}

/** One pass over the firms due: their likely domains are looked at; returns how many leads were made. */
export async function lookAtFirms(ctx: AppContext, finder: FinderService): Promise<number> {
  const now = ctx.clock.now();
  const due = ctx.db
    .prepare("SELECT number, name, niche, city, file_date, checks FROM finder_new_firms WHERE status = 'watch' AND next_check_at <= ? ORDER BY next_check_at LIMIT ?")
    .all(now.toISOString(), FIRMS.perPass) as FirmRow[];
  const siteKey = (u: string) => u.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '');
  let made = 0;
  for (const f of due) {
    const niche = NICHES.find((n) => n.id === f.niche);
    let found = null;
    if (niche)
      for (const d of domainGuesses(f.name)) {
        found = await finder.firmSite(`https://${d}`, { name: f.name, city: f.city.replace(/, FL$/, '') }, niche);
        if (found) break;
      }
    const checks = f.checks + 1;
    if (found && niche && (found.email || found.instagram)) {
      const known = ctx.db.prepare('SELECT id FROM leads WHERE lower(url) LIKE ? OR (lower(name) = lower(?) AND city = ?) LIMIT 1').get(`%${siteKey(found.website)}%`, found.name, f.city);
      if (known) {
        ctx.db.prepare("UPDATE finder_new_firms SET status = 'gone', site = ?, checks = ? WHERE number = ?").run(found.website, checks, f.number);
        continue;
      }
      const lead = leadFromPlace(found, found.website, f.city, niche, 'US', now.toISOString().slice(0, 10), 'новая фирма FL');
      lead.notes = `${lead.notes}\nзарегистрирована ${f.file_date} (№ ${f.number} в реестре штата)`;
      if (ctx.actions.systemChange('mech.firms.lead', { number: f.number, lead })) made++;
      continue;
    }
    const next = nextLook(f.file_date, checks, now);
    ctx.db
      .prepare('UPDATE finder_new_firms SET checks = ?, next_check_at = COALESCE(?, next_check_at), status = ?, site = COALESCE(?, site) WHERE number = ?')
      .run(checks, next, next ? 'watch' : 'gone', found?.website ?? null, f.number);
  }
  return made;
}

/** The pass of the 20-minute finder tick: read new files, then look at the firms due. Off: nothing. */
export async function newFirmsPass(ctx: AppContext, finder: FinderService): Promise<number> {
  if (!ctx.settings.get().reverse.mechanics.newFirms) return 0;
  importFirms(ctx);
  return lookAtFirms(ctx, finder);
}

export function firmActions(ctx: AppContext): ActionKind[] {
  return [
    defineAction({
      kind: 'mech.firms.lead',
      module: 'finder',
      outbound: false,
      assistant: false,
      schema: z.object({ number: z.string().min(1).max(12), lead: LeadCreateSchema }),
      describe: (p) => ({ title: `Новая фирма FL → лид: ${p.lead.name}`, preview: p.lead.url ?? '' }),
      execute: (p) => `лид ${p.lead.name}`,
      autonomy: {
        level: 4,
        run: (p) => {
          const lead = leadsService(ctx).create(p.lead);
          ctx.db.prepare("UPDATE finder_new_firms SET status = 'lead', lead_id = ?, site = ? WHERE number = ?").run(lead.id, p.lead.url ?? null, p.number);
          return { message: `лид ${lead.name}`, undo: { leadId: lead.id, number: p.number } };
        },
        undo: (data) => {
          const { leadId, number } = data as { leadId: number; number: string };
          ctx.db.prepare("UPDATE finder_new_firms SET status = 'undone' WHERE number = ?").run(number);
          const lead = leadsService(ctx).find(leadId);
          if (!lead) return 'лида уже нет';
          // a lead someone has worked with stays: the undo takes back only what the system did alone
          if (lead.status !== 'new' || lead.lastContactAt) return `лид ${lead.name} уже в работе — оставлен`;
          leadsService(ctx).remove(leadId);
          return `лид ${lead.name} убран`;
        },
      },
    }),
  ];
}
