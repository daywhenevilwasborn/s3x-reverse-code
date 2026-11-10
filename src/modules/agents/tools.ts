import type { SourcePage } from './fact-check';
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { truncate } from '@shared/text';
import type { AppContext } from '@main/core/context';
import type { AssistantTool } from '@main/system/tool-types';
import { vaultService } from '../notes/main';
import { leadsService } from '../leads/main';
import { qualityService } from '../quality/main';
import type { AgentInfo } from './contract';
import type { AgentsService } from './service';
import { fixOffers } from './letter-style';
import { studySite } from './site-study';
import { assertPublicUrl, PAGE_CHARS, readableText, webRead, webSearch } from './web-research';

/** Vault notes that belong to the S.3.X. world: agents of client work never read them (the boundary is enforced here, not only asked for). */
const BRAND_PATH = /(projects\/s3x-|br3nd|s3x-lore|тенеллия|sigil|collection1|brand-direction|clothing-refs|office-props|hero-video|\/memory\/)/i;

export const allowedPath = (agent: Pick<AgentInfo, 'scope'>, rel: string): boolean => agent.scope !== 'client' || !BRAND_PATH.test(rel.replace(/\\/g, '/'));

const PAGE = 6000;

/** Code an agent may read (never write): a virtual prefix → a folder. The brand site is closed to client-work agents. */
export const CODE_ROOTS: { id: string; dir: string; brand: boolean }[] = [
  { id: 'reverse', dir: 'D:/cloud-workbench-reverse/s3x-reverse/src', brand: false },
  { id: 'demos', dir: 'D:/lab-showcase', brand: false },
  { id: 'site', dir: 'D:/s3x-website', brand: true },
];
const CODE_DENY = /(^|\/)(node_modules|\.git|dist|build|out|release|\.next|\.vercel|coverage|db-backups|backups)(\/|$)|(^|\/)\.env|secrets?\.json|\.(db|db-wal|db-shm|pem|key|p12|pfx|zip|png|jpe?g|webp|gif|mp4|webm|mp3|glb|woff2?|ttf)$/i;

/** virtual path ("reverse/modules/x.ts") → a real path inside an allowed root, or null */
export function resolveCode(agent: Pick<AgentInfo, 'scope'>, virtual: string): { real: string; rel: string } | null {
  const clean = virtual.replace(/\\/g, '/').replace(/^\/+/, '');
  const [id, ...rest] = clean.split('/');
  const root = CODE_ROOTS.find((r) => r.id === id);
  if (!root || (root.brand && agent.scope === 'client')) return null;
  const rel = rest.join('/');
  if (CODE_DENY.test(rel)) return null;
  const base = path.resolve(root.dir);
  const real = path.resolve(base, rel);
  if (real !== base && !real.startsWith(base + path.sep)) return null;
  return { real, rel: `${root.id}/${rel}`.replace(/\/$/, '') };
}

/** What an agent may do beyond the read-only record tools: hand work on, run the quality check, read the vault. */
export interface AgentToolbox {
  specs: { name: string; description: string; parameters: Record<string, unknown> }[];
  call(name: string, rawArgs: string): Promise<{ ok: boolean; result: unknown } | null>;
  /** The pages read in this task with their source numbers and full text: the report's figures are checked against them. */
  pages?(): SourcePage[];
}

const jsonSchema = (schema: z.ZodType): Record<string, unknown> => {
  const out = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  delete out['$schema'];
  return out;
};

interface Entry<A> {
  name: string;
  description: string;
  args: z.ZodType<A>;
  run: (a: A) => unknown | Promise<unknown>;
}

export function agentToolbox(ctx: AppContext, svc: AgentsService, agent: AgentInfo, taskId: number, allowQuality = false, allowCode = false, allowChecks = false, allowStudy = false, allowLeadSite = false, allowWeb = false): AgentToolbox {
  let handoffs = 0;
  // every page read in this task gets a number for good: the report cites [n], the list of sources is built from here
  const sources = new Map<string, { n: number; title: string; text: string }>();
  let searches = 0;
  let reads = 0;
  const vault = () => vaultService(ctx);

  const tool = <A>(e: Entry<A>): Entry<unknown> => e as unknown as Entry<unknown>;
  const entries: Entry<unknown>[] = [
    tool({
      name: 'web_search',
      description:
        'Search the open web (a public search engine). Returns up to 8 results: title, address, snippet. Snippets are NOT sources: open the pages you will rely on with web_read. Write the query in the language of the market you research (en / pl / ru). At most 12 searches per task.',
      args: z.object({ query: z.string().min(2).max(200), lang: z.enum(['en', 'pl', 'ru']).optional() }),
      run: async (a: { query: string; lang?: 'en' | 'pl' | 'ru' | undefined }) => {
        if (!allowWeb) throw new Error('web_search is not available for this agent');
        if (searches >= 12) throw new Error('at most 12 searches per task: write the report from what you have read');
        searches += 1;
        const hits = await webSearch((u, i) => fetch(u, i), a.query, a.lang ?? 'en');
        return { query: a.query, results: hits, hint: hits.length ? 'open the useful ones with web_read' : 'nothing found: rephrase' };
      },
    }),
    tool({
      name: 'web_read',
      description:
        'Read one public web page: its title and readable text (up to ~7000 characters). The page gets a source number [n] for this task: cite it as [n] after every claim taken from it. Only public http(s) pages. At most 25 pages per task.',
      args: z.object({ url: z.string().url().max(2000) }),
      run: async (a: { url: string }) => {
        if (!allowWeb) throw new Error('web_read is not available for this agent');
        if (reads >= 25) throw new Error('at most 25 pages per task: write the report from what you have read');
        reads += 1;
        let page: Awaited<ReturnType<typeof webRead>>;
        // the app's own Chromium: sees pages that refuse a plain request (403) or are drawn by scripts. Public addresses only.
        const viaBrowser = async (): Promise<Awaited<ReturnType<typeof webRead>> | null> => {
          if (!ctx.platform.renderPage) return null;
          const safe = await assertPublicUrl(a.url);
          const r = await ctx.platform.renderPage(safe.toString());
          const { title, text } = readableText(r.html);
          return text.length >= 200 ? { url: r.finalUrl, title, text: text.slice(0, PAGE_CHARS), cut: text.length > PAGE_CHARS } : null;
        };
        try {
          page = await webRead((u, i) => fetch(u, i), a.url);
        } catch (e) {
          const m = e instanceof Error ? e.message : String(e);
          const real = /HTTP 40[13]|HTTP 429|not a text page/.test(m) ? await viaBrowser().catch(() => null) : null;
          if (!real) throw new Error(/HTTP 40[13]|HTTP 429|not a text page/.test(m) && allowStudy ? `${m}; open it in the real browser with study_site` : m);
          page = real;
        }
        if (page.text.length < 200) page = (await viaBrowser().catch(() => null)) ?? page;
        if (allowStudy && page.text.length < 200) {
          return { source: null, url: page.url, title: page.title, text: page.text, hint: 'almost no text: the page is drawn by scripts; open it with study_site (a real Chrome)' };
        }
        let src = sources.get(page.url);
        if (!src) {
          src = { n: sources.size + 1, title: page.title || page.url, text: page.text };
          sources.set(page.url, src);
        }
        return { source: src.n, cite_as: `[${src.n}]`, url: page.url, title: page.title, text: page.text, cut: page.cut, all_sources: [...sources].map(([u, s]) => `[${s.n}] ${s.title} — ${u}`) };
      },
    }),
    tool({
      name: 'office_handoff',
      description: 'Put a task into the queue of another agent of the office (by its slug). At most 3 per run. Use it to pass your result on, not to do your own work.',
      args: z.object({ agent: z.string().min(1).max(40), title: z.string().min(1).max(200), brief: z.string().max(4000).optional() }),
      run: (a: { agent: string; title: string; brief?: string | undefined }) => {
        if (handoffs >= 3) throw new Error('at most 3 hand-offs per run');
        const target = svc.overview().find((x) => x.slug === a.agent);
        if (!target) throw new Error(`no such agent "${a.agent}"; slugs: ${svc.overview().map((x) => x.slug).join(', ')}`);
        if (target.id === agent.id) throw new Error('hand the work to someone else');
        // a hallway is an authorised hand-off lane: only to the agents this one feeds (the orchestrators may reach anyone)
        const lanes = new Set([...agent.feeds, 'llivel']);
        if (!['llivel', 'eye', 'dispatcher'].includes(agent.slug) && !lanes.has(target.slug)) throw new Error(`no hand-off lane from ${agent.slug} to ${target.slug}; allowed: ${[...lanes].join(', ')}`);
        handoffs += 1;
        const t = svc.createTask(target.id, a.title, `${a.brief ?? ''}\n(передано от «${agent.name}», задача #${taskId})`.trim());
        svc.appendLog(taskId, `передала «${target.name}»: ${a.title}`, 'handoff', target.id);
        return { queued: true, task_id: t.id, agent: target.name };
      },
    }),
    tool({
      name: 'quality_run',
      description:
        'Run the quality check (SEO, security, accessibility, performance, code) of the "Контроль качества" module on a site address (https://…) or a local site folder. Returns the score and the main findings.',
      args: z.object({ target: z.string().min(3).max(500) }),
      run: async (a: { target: string }) => {
        if (!allowQuality) throw new Error('quality_run is not available for this agent');
        const report = await qualityService(ctx).run(a.target);
        return {
          id: report.id,
          target: report.target,
          score: report.score,
          counts: report.counts,
          change: report.change ? { fixed: report.change.fixed.length, added: report.change.added.length, previousScore: report.change.previousScore } : null,
          findings: report.findings.slice(0, 15).map((f) => ({ rule: f.ruleId, where: truncate(f.where, 120), count: f.count })),
        };
      },
    }),
    tool({
      name: 'code_list',
      description: 'List a folder of the code you may read. Start with "" to see the roots (reverse = the REVERSE app source, demos = demo sites, site = the brand site when allowed). Read only.',
      args: z.object({ dir: z.string().max(300) }),
      run: (a: { dir: string }) => {
        if (!allowCode) throw new Error('code tools are not available for this agent');
        if (!a.dir.trim()) return CODE_ROOTS.filter((r) => !(r.brand && agent.scope === 'client')).map((r) => `${r.id}/`);
        const hit = resolveCode(agent, a.dir);
        if (!hit) throw new Error('this folder is closed or does not exist');
        return readdirSync(hit.real, { withFileTypes: true })
          .filter((d) => !CODE_DENY.test(`${hit.rel}/${d.name}`.split('/').slice(1).join('/')))
          .slice(0, 200)
          .map((d) => `${hit.rel}/${d.name}${d.isDirectory() ? '/' : ''}`);
      },
    }),
    tool({
      name: 'code_read',
      description: `Read a source file by its virtual path (e.g. reverse/modules/agents/main.ts). Pages of ${PAGE} characters; pass offset to continue. Read only.`,
      args: z.object({ path: z.string().min(1).max(300), offset: z.number().int().min(0).optional() }),
      run: (a: { path: string; offset?: number | undefined }) => {
        if (!allowCode) throw new Error('code tools are not available for this agent');
        const hit = resolveCode(agent, a.path);
        if (!hit) throw new Error('this file is closed or does not exist');
        const st = statSync(hit.real);
        if (!st.isFile() || st.size > 1_500_000) throw new Error('not a readable text file');
        const text = readFileSync(hit.real, 'utf8');
        const from = a.offset ?? 0;
        return { path: hit.rel, total: text.length, offset: from, text: text.slice(from, from + PAGE), more: from + PAGE < text.length };
      },
    }),
    tool({
      name: 'code_grep',
      description: 'Search a word in the files of a code folder (recursive, max 30 lines). Example: dir "reverse/modules", query "execFile".',
      args: z.object({ query: z.string().min(2).max(80), dir: z.string().min(1).max(300) }),
      run: (a: { query: string; dir: string }) => {
        if (!allowCode) throw new Error('code tools are not available for this agent');
        const start = resolveCode(agent, a.dir);
        if (!start) throw new Error('this folder is closed or does not exist');
        const q = a.query.toLowerCase();
        const hits: { file: string; line: number; text: string }[] = [];
        const walk = (dir: string, rel: string): void => {
          if (hits.length >= 30) return;
          for (const d of readdirSync(dir, { withFileTypes: true })) {
            if (hits.length >= 30) return;
            const childRel = `${rel}/${d.name}`;
            if (CODE_DENY.test(childRel.split('/').slice(1).join('/'))) continue;
            if (d.isDirectory()) walk(path.join(dir, d.name), childRel);
            else if (/\.(ts|tsx|js|jsx|mjs|css|html|sql|json|md)$/i.test(d.name)) {
              const full = path.join(dir, d.name);
              if (statSync(full).size > 600_000) continue;
              readFileSync(full, 'utf8')
                .split('\n')
                .forEach((line, i) => {
                  if (hits.length < 30 && line.toLowerCase().includes(q)) hits.push({ file: childRel, line: i + 1, text: truncate(line.trim(), 160) });
                });
            }
          }
        };
        walk(start.real, start.rel);
        return hits;
      },
    }),
    tool({
      name: 'lead_site',
      description:
        'Check the website of one lead by its id (the same check as the «Проверить сайты» button): returns the problems found (cert, no_https, unreachable, parked, flash, no_mobile, legacy, dated, no_booking, raw_code = code shows as text on the page, closed = the business says it is closed: do not write), the site builder, the copyright year a ready one-sentence finding in English and `offer` = the one fix to sell with its price from the price list (use it as is; "none" = one line about a simple new site and a short question). A lead without a site of its own returns an error: then the reason to write is "no website". Takes up to a minute.',
      args: z.object({ lead_id: z.number().int().min(1) }),
      run: async (a: { lead_id: number }) => {
        if (!allowLeadSite) throw new Error('lead_site is not available for this agent');
        const r = await leadsService(ctx).analyzeSite(a.lead_id);
        const region = r.lead.language === 'pl' ? 'pl' : 'us';
        const offers = fixOffers(r.problems, region, r.lead.niche, ctx.settings.get().outreach.fixPrices);
        const offer = offers[0];
        const abroad = region === 'us' && r.country && r.country !== 'US' ? r.country : null;
        return {
          lead_id: a.lead_id,
          name: r.lead.name,
          url: r.lead.url,
          problems: r.problems,
          finding: r.finding,
          builder: r.builder,
          year: r.year,
          ...(abroad ? { do_not_write: `the business is in ${abroad}, not the USA: skip this lead` } : {}),
          offer: offer ?? 'none: no fix from the price list, offer a simple new site in one line and ask a short question, no preview promise',
          also_noticed: offers.slice(1, 3).map((o) => o.also),
        };
      },
    }),
    tool({
      name: 'study_site',
      description:
        'Study a PUBLIC reference site with REA (a passive, read-only reverse-engineering reader): what the page is made of: scripts, styles, fonts, images, third-party hosts, likely libraries (three.js, GSAP…), DOM shape. Static view only, animations are not visible. One site at a time, takes about 15 seconds. Only https/http addresses of public sites.',
      args: z.object({ url: z.string().min(8).max(500) }),
      run: async (a: { url: string }) => {
        if (!allowStudy) throw new Error('study_site is not available for this agent');
        return studySite(a.url);
      },
    }),
    tool({
      name: 'run_check',
      description: 'Run one of the two fixed checks of the REVERSE project: "typecheck" (tsc) or "test" (vitest). Returns the exit code and the tail of the output. No other commands exist.',
      args: z.object({ name: z.enum(['typecheck', 'test']) }),
      run: (a: { name: 'typecheck' | 'test' }) => {
        if (!allowChecks) throw new Error('run_check is not available for this agent');
        return new Promise((resolve) => {
          execFile('cmd.exe', ['/c', 'npm', 'run', a.name], { cwd: 'D:/cloud-workbench-reverse/s3x-reverse', timeout: 240_000, maxBuffer: 4_000_000, windowsHide: true }, (error, stdout, stderr) => {
            const out = `${stdout}
${stderr}`.trim();
            resolve({ check: a.name, exit_code: error ? ((error as { code?: number }).code ?? 1) : 0, output_tail: out.slice(-2500) });
          });
        });
      },
    }),
    tool({
      name: 'vault_find',
      description: 'Find notes in the Obsidian vault by words from the path or title (several words or a|b|c: a note matches if it has any of them; best matches first). Up to 20 results.',
      args: z.object({ query: z.string().min(1).max(120) }),
      run: (a: { query: string }) => {
        const words = a.query.toLowerCase().split(/[\s|,;]+/).filter((w) => w.length >= 2);
        if (words.length === 0) throw new Error('give at least one word of two letters or more');
        return vault()
          .scan()
          .notes.filter((n) => allowedPath(agent, n.path))
          .map((n) => ({ n, hits: words.filter((w) => `${n.path} ${n.title}`.toLowerCase().includes(w)).length }))
          .filter((x) => x.hits > 0)
          .sort((p, q) => q.hits - p.hits)
          .slice(0, 20)
          .map((x) => ({ path: x.n.path, title: x.n.title }));
      },
    }),
    tool({
      name: 'vault_list',
      description: 'List the notes of a vault folder (default ⚡Llivel/inspo/): path and title. Up to 80.',
      args: z.object({ folder: z.string().max(200).optional() }),
      run: (a: { folder?: string | undefined }) => {
        const folder = (a.folder ?? '⚡Llivel/inspo/').replace(/\\/g, '/');
        return vault()
          .scan()
          .notes.filter((n) => n.path.startsWith(folder) && allowedPath(agent, n.path))
          .slice(0, 80)
          .map((n) => ({ path: n.path, title: n.title }));
      },
    }),
    tool({
      name: 'vault_read',
      description: `Read a vault note by path. Long notes come in pages of ${PAGE} characters: pass offset to continue.`,
      args: z.object({ path: z.string().min(1).max(500), offset: z.number().int().min(0).optional() }),
      run: (a: { path: string; offset?: number | undefined }) => {
        if (!allowedPath(agent, a.path)) throw new Error('this note belongs to another world and is not available for this agent');
        const text = vault().read(a.path).content;
        const from = a.offset ?? 0;
        return { path: a.path, total: text.length, offset: from, text: text.slice(from, from + PAGE), more: from + PAGE < text.length };
      },
    }),
    tool({
      name: 'vault_grep',
      description: 'Search lines containing a word inside the notes of a vault folder (default ⚡Llivel/inspo/). Returns up to 25 lines with their file.',
      args: z.object({ query: z.string().min(2).max(80), folder: z.string().max(200).optional() }),
      run: (a: { query: string; folder?: string | undefined }) => {
        const words = a.query.toLowerCase().split(/[|,;]+|\s+/).filter((w) => w.length >= 2);
        const folder = (a.folder ?? '⚡Llivel/inspo/').replace(/\\/g, '/');
        const hits: { path: string; line: string }[] = [];
        for (const n of vault().scan().notes) {
          if (hits.length >= 25) break;
          if (!n.path.startsWith(folder) || !allowedPath(agent, n.path)) continue;
          let text = '';
          try {
            text = vault().read(n.path).content;
          } catch {
            continue;
          }
          for (const line of text.split('\n')) {
            if (words.some((w) => line.toLowerCase().includes(w))) hits.push({ path: n.path, line: truncate(line.trim(), 200) });
            if (hits.length >= 25) break;
          }
        }
        return hits;
      },
    }),
  ];

  const byName = new Map(entries.map((e) => [e.name, e]));
  return {
    pages: () => [...sources].map(([url, s]) => ({ n: s.n, url, text: s.text })),
    specs: entries.map((e) => ({ name: e.name, description: e.description, parameters: jsonSchema(e.args as z.ZodType) })),
    call: async (name, raw) => {
      const entry = byName.get(name);
      if (!entry) return null;
      let json: unknown;
      try {
        json = raw.trim() === '' ? {} : JSON.parse(raw);
      } catch {
        return { ok: false, result: { error: 'arguments are not valid JSON' } };
      }
      const parsed = entry.args.safeParse(json);
      if (!parsed.success) return { ok: false, result: { error: truncate(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '), 300) } };
      try {
        const out = await entry.run(parsed.data);
        return { ok: true, result: out };
      } catch (e) {
        return { ok: false, result: { error: e instanceof Error ? e.message : String(e) } };
      }
    },
  };
}

export type { AssistantTool };
