import type { Ctx, Recipe } from './recipe';

/** The front office: the next niche and city to look at, and the revision of what was found. */

/** Florida cities the front office walks first (the caller lives in Orlando), and niches with night calls first. */
const FO_CITY_ORDER = ['Orlando', 'Tampa', 'Miami', 'Jacksonville', 'St. Petersburg', 'Fort Lauderdale', 'West Palm Beach', 'Sarasota', 'Fort Myers', 'Clearwater'];

const FO_NICHE_ORDER = ['hvac', 'plumber', 'water', 'locksmith', 'carpet', 'roofing', 'pest', 'garage', 'electrician', 'pool', 'cleaning', 'moving', 'appliance', 'tree', 'towing', 'autorepair', 'mold', 'septic', 'rental', 'autoglass', 'handyman', 'junk', 'lawn', 'washing'];

/**
 * The front office hunter: picks the markets nobody walked this week (a city or niche named in the task first) and runs
 * the whole round for each by code — the assistant's answers, the companies, their sites. No model at all.
 */
export async function foHunt(c: Ctx): Promise<Recipe> {
  const text = `${c.taskTitle} ${c.taskBrief}`.toLowerCase();
  const week = new Date(c.ctx.clock.now().getTime() - 7 * 86_400_000).toISOString();
  const walked = new Set((c.ctx.db.prepare('SELECT niche, city FROM fo_answers WHERE at > ? GROUP BY niche, city').all(week) as { niche: string; city: string }[]).map((m) => `${m.niche}|${m.city}`));
  for (const r of c.ctx.db.prepare('SELECT DISTINCT niche, city FROM fo_prospects WHERE created_at > ?').all(week) as { niche: string; city: string }[]) walked.add(`${r.niche}|${r.city}`);
  const cities = FO_CITY_ORDER.filter((x) => text.includes(x.toLowerCase()));
  const niches = FO_NICHE_ORDER.filter((x) => text.includes(x));
  const plan: { niche: string; city: string }[] = [];
  for (const city of cities.length ? cities : FO_CITY_ORDER)
    for (const niche of niches.length ? niches : FO_NICHE_ORDER) {
      if (plan.length < 2 && !walked.has(`${niche}|${city}`)) plan.push({ niche, city });
    }
  const lines: string[] = [];
  for (const m of plan) {
    const out = await c.box.call('fo_run', JSON.stringify({ niche: m.niche, city: m.city, limit: 15 }));
    if (!out?.ok) {
      lines.push(`- ${m.niche} / ${m.city}: не вышло — ${(out?.result as { error?: string } | undefined)?.error ?? 'нет ответа'}`);
      continue;
    }
    const x = out.result as { asked: number; found: number; added: number; errors: string[] };
    lines.push(`- ${m.niche} / ${m.city}: ИИ спрошен ${x.asked}×, сайтов ${x.found}, добавлено ${x.added}${x.errors.length ? ` (${x.errors[0]})` : ''}`);
    // real output, not a report: every company the caller can now ring counts (the galaxy shows it as light)
    const me = c.ctx.db.prepare("SELECT id FROM agents WHERE slug = 'fo-hunter'").get() as { id: number } | undefined;
    if (me && x.added > 0) c.svc.addXp(me.id, x.added, `компании для звонков: ${m.niche} / ${m.city} +${x.added}`, `fo:${m.niche}:${m.city}:${c.ctx.clock.now().toISOString().slice(0, 10)}`);
  }
  const hot = (c.ctx.db.prepare("SELECT COUNT(*) AS n FROM fo_prospects WHERE need >= 7 AND status IN ('new', 'call') AND flag = ''").get() as { n: number }).n;
  const body = plan.length ? lines.join('\n') : '- все пары ниша+город из списка уже пройдены за неделю: назови в задаче другой город или нишу';
  return { ask: null, evidence: body, final: `**Круг фронт-офиса**\n\n${body}\n\nВ списке для звонков с нуждой 7+: ${hot}. Звонит человек; Суфлёр пишет шпаргалки.` };
}

/** The front office auditor: asks the assistant again where the answers are older than a week and says who came in and who fell out. */
export async function foAudit(c: Ctx): Promise<Recipe> {
  const week = new Date(c.ctx.clock.now().getTime() - 7 * 86_400_000).toISOString();
  const markets = c.ctx.db.prepare('SELECT niche, city, MAX(at) AS at FROM fo_answers GROUP BY niche, city ORDER BY MAX(at)').all() as { niche: string; city: string; at: string }[];
  // markets named in the brief («pest / Tampa») are asked again whatever their age; otherwise the three oldest
  const named = markets.filter((m) => c.taskBrief.includes(`${m.niche} / ${m.city}`));
  const stale = (named.length ? named : markets.filter((m) => m.at < week)).slice(0, 3);
  const namesAt = (niche: string, city: string, at: string): Set<string> =>
    new Set((c.ctx.db.prepare('SELECT names FROM fo_answers WHERE niche = ? AND city = ? AND at = ?').all(niche, city, at) as { names: string }[]).flatMap((r) => JSON.parse(r.names) as string[]));
  const engineAt = (niche: string, city: string, at: string): string =>
    (c.ctx.db.prepare('SELECT engine FROM fo_answers WHERE niche = ? AND city = ? AND at = ? ORDER BY id LIMIT 1').get(niche, city, at) as { engine: string } | undefined)?.engine ?? '';
  const lines: string[] = [];
  for (const m of stale) {
    const before = namesAt(m.niche, m.city, m.at);
    const out = await c.box.call('fo_ask', JSON.stringify({ niche: m.niche, city: m.city }));
    if (!out?.ok) {
      lines.push(`- ${m.niche} / ${m.city}: не вышло — ${(out?.result as { error?: string } | undefined)?.error ?? 'нет ответа'}`);
      continue;
    }
    const last = (c.ctx.db.prepare('SELECT MAX(at) AS at FROM fo_answers WHERE niche = ? AND city = ?').get(m.niche, m.city) as { at: string }).at;
    const after = namesAt(m.niche, m.city, last);
    const came = [...after].filter((n) => !before.has(n));
    const left = [...before].filter((n) => !after.has(n));
    const was = engineAt(m.niche, m.city, m.at);
    const now = engineAt(m.niche, m.city, last);
    lines.push(`- ${m.niche} / ${m.city}: вошли ${came.length ? came.slice(0, 5).join(', ') : 'никто'}; выпали ${left.length ? left.slice(0, 5).join(', ') : 'никто'}${was !== now ? ` (раньше отвечал ${was}, теперь ${now}: разница может быть в ассистенте, а не в рынке)` : ''}`);
  }
  const body = stale.length ? lines.join('\n') : '- все рынки спрошены меньше недели назад: менять нечего';
  return { ask: null, evidence: body, final: `**Ревизия ИИ-ответов**\n\n${body}` };
}
