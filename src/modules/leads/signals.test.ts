import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from './contract';
import { agencyCredit, aiBlockedBy, jsonLdTypes, signalsLine, signalsOf } from './signals';
import { runSeoAudit, summarizeAgentic, summarizePage, type SeoReport } from './seo-audit';
import { LeadsService } from './service';

let app: TestApp;
afterEach(() => app?.close());

const PAGE = `<html><head>
<script async src="https://www.googletagmanager.com/gtag/js?id=AW-123456789"></script>
<script>gtag('config', 'AW-123456789');</script>
<script>!function(f,b,e,v,n,t,s){}(window, document,'script','https://connect.facebook.net/en_US/fbevents.js'); fbq('init', '1234');</script>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Dentist","name":"Smile"},{"@type":["WebSite","Thing"]}]}</script>
<script type="application/ld+json">{ broken json </script>
</head><body><h1>Smile Dental Wrocław</h1><p>${'Zęby bez bólu. '.repeat(30)}</p>
<footer>© 2024 Smile · Strona wykonana przez WebStudio Kraków | Polityka prywatności</footer></body></html>`;

describe('buying signals', () => {
  it('reads paid ads, schema types, the agency credit, words and the H1 from the page', () => {
    const s = signalsOf(PAGE, null);
    expect(s.googleAds).toBe(true);
    expect(s.metaAds).toBe(true);
    expect(s.schema.sort()).toEqual(['Dentist', 'Thing', 'WebSite']);
    expect(s.agency).toBe('WebStudio Kraków');
    expect(s.words).toBeGreaterThan(60);
    expect(s.h1).toBe(true);
    expect(signalsLine(s)).toBe('сигналы: на сайте метки рекламы Google и Meta (идёт ли она сейчас, неизвестно); сайт делал: WebStudio Kraków');
  });

  it('a JavaScript shell with no markup, crawlers shut out, a builder credit that is not an agency', () => {
    const shell = '<html><body><div id="root"></div><script src="/app.js"></script><footer>Powered by Wix</footer></body></html>';
    const robots = 'User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n\nUser-agent: ClaudeBot\nUser-agent: PerplexityBot\nDisallow: /';
    const s = signalsOf(shell, robots);
    expect(s.googleAds || s.metaAds).toBe(false);
    expect(s.schema).toEqual([]);
    expect(s.aiBlocked).toEqual(['GPTBot', 'ClaudeBot', 'PerplexityBot']);
    expect(s.agency).toBeNull();
    expect(s.h1).toBe(false);
    expect(signalsLine(s)).toMatch(/без JavaScript на главной \d+ слов.*robots.txt закрывает ИИ-ботов \(GPTBot, ClaudeBot, PerplexityBot\).*нет разметки schema.org/);
  });

  it('robots.txt: the bot’s own group wins over *, a site-wide Disallow under * blocks every AI bot without its own group', () => {
    expect(aiBlockedBy('User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nAllow: /')).not.toContain('GPTBot');
    expect(aiBlockedBy('User-agent: *\nDisallow: /')).toContain('ClaudeBot');
    expect(aiBlockedBy('User-agent: *\nDisallow: /admin')).toEqual([]);
    expect(aiBlockedBy(null)).toEqual([]);
    expect(jsonLdTypes('<p>none</p>')).toEqual([]);
    expect(agencyCredit('<footer>Designed by Pixel Crew © 2023</footer>')).toBe('Pixel Crew');
  });
});

describe('claude-seo in REVERSE', () => {
  const PAGE_JSON = {
    facts: { title: 'Smile', word_count: 0, h1_count: 0, jsonld_blocks: 0 },
    findings: [
      { id: 'thin-content', severity: 'Medium', message: 'Fewer than 200 words.' },
      { id: 'missing-title', severity: 'High', message: 'No title.' },
    ],
    summary: { checks_run: 47 },
  };
  const AGENT_JSON = {
    checks: [
      { id: 'llms-txt', title: 'llms.txt', status: 'info', priority: 'P1' },
      { id: 'server-rendered', title: 'Primary content present without JavaScript', status: 'fail', priority: 'P0', fix: 'Pre-render the content.' },
      { id: 'http-404', title: 'Real 404', status: 'fail', priority: 'P1' },
    ],
  };

  it('keeps the worst findings first and only the failed agent checks', () => {
    const p = summarizePage(PAGE_JSON);
    expect(p.page.map((f) => f.id)).toEqual(['missing-title', 'thin-content']);
    expect(p).toMatchObject({ title: 'Smile', words: 0, h1: 0, checks: 47 });
    expect(summarizeAgentic(AGENT_JSON).map((f) => f.id)).toEqual(['server-rendered', 'http-404']);
    expect(summarizeAgentic(AGENT_JSON)[0]!.fix).toBe('Pre-render the content.');
  });

  it('runs both scripts with claude-seo’s own Python and notes a half that failed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'seo-'));
    mkdirSync(join(root, '.venv', 'Scripts'), { recursive: true });
    writeFileSync(join(root, '.venv', 'Scripts', 'python.exe'), '');
    const calls: string[] = [];
    const report = await runSeoAudit('smile.example', '2026-11-20T10:00:00.000Z', async (_py, script, args) => {
      calls.push(`${script.split(/[\\/]/).pop()} ${args[0]}`);
      if (script.endsWith('agentic_check.py')) throw new Error('timeout');
      return PAGE_JSON;
    }, root);
    expect(calls.sort()).toEqual(['agentic_check.py https://smile.example', 'page_checks.py --url']);
    expect(report.page).toHaveLength(2);
    expect(report.agent).toEqual([]);
    expect(report.error).toMatch(/проверка для ИИ: timeout/);
    await expect(runSeoAudit('x.example', 'now', async () => ({}), mkdtempSync(join(tmpdir(), 'none-')))).rejects.toThrow(/claude-seo не установлен/);
  });

  it('a lead’s audit is kept, its notes get one line, the card and the office read it', async () => {
    app = createTestApp({ now: '2026-11-20T10:00:00', modules: ['leads'] });
    const leads = app.client(leadsContract);
    const lead = await leads.create({ name: 'Smile Dental', channel: 'email', url: 'https://smile.example/', contact: 'hi@smile.example', city: 'Wrocław', niche: 'dentist' });
    const svc = new LeadsService(app.ctx);
    const fake = async (url: string, at: string): Promise<SeoReport> => ({ url, at, title: 'Smile', words: 0, h1: 0, jsonld: 0, checks: 47, page: summarizePage(PAGE_JSON).page, agent: summarizeAgentic(AGENT_JSON) });
    const r = await svc.site.seoAudit(lead.id, fake);
    expect(r.agent[0]!.id).toBe('server-rendered');
    expect((await leads.seoReport({ id: lead.id }))?.page).toHaveLength(2);
    const notes = (await leads.get({ id: lead.id })).lead.notes;
    expect(notes).toMatch(/^seo-аудит \[2026-11-20\]: на странице замечаний 2, для ИИ 2 \(Primary content present without JavaScript;/m);
    // a second audit replaces the line, never stacks it
    await svc.site.seoAudit(lead.id, fake);
    expect((await leads.get({ id: lead.id })).lead.notes.match(/seo-аудит/g)).toHaveLength(1);
  });

  it('the background gives older leads their signals and the writers get them in queue_leads', async () => {
    app = createTestApp({ now: '2026-11-20T10:00:00', modules: ['leads'] });
    const leads = app.client(leadsContract);
    const lead = await leads.create({ name: 'Smile Dental', channel: 'email', url: 'https://smile.example/', contact: 'hi@smile.example', city: 'Wrocław', niche: 'dentist', language: 'pl' });
    app.ctx.db.prepare("UPDATE leads SET screen_state = 'strong', screen_score = 6, screen_detail = ? WHERE id = ?").run(JSON.stringify({ problems: ['no_booking'], builder: null, year: null, reachable: true, checkAlive: false }), lead.id);
    const svc = new LeadsService(app.ctx);
    expect(await svc.site.signalsBatch(4, async () => signalsOf(PAGE, null))).toBe(1);
    // done once: the next pass has nothing left
    expect(await svc.site.signalsBatch(4, async () => signalsOf(PAGE, null))).toBe(0);
    const got = (await leads.get({ id: lead.id })).lead;
    expect(got.signals?.googleAds).toBe(true);
    expect(got.notes).toMatch(/сигналы: на сайте метки рекламы Google и Meta/);
  });
});
