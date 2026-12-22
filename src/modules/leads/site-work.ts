import type { DayKey } from '@shared/dates';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import { searchSite } from '@modules/finder/api';
import { checkSite, type SiteReport, findingFor, isSlow, readSignals, type SiteSpeed } from './site-check';
import { activityLine, shopifyProducts, signalsLine, sitemapFreshness, type SiteSignals } from './signals';
import type { FieldSpeed } from './signals-shared';
import { runSeoAudit, type SeoReport } from './seo-audit';
import { claimsNoSite, claimsOf, judge, type PresendVerdict } from './presend';
import { parseDetail, screenOf, withFieldSlow } from './screen';
import { SitePhotos } from './site-photo';
import { needsEyes, PROOF_VERSION, proveReport } from './visitor-eyes';
import type { Lead, LeadPatch, LeadWork, SiteAnalysis } from './contract';
import type { LeadsServiceDeps } from './service';

/** What the site work needs from the service it belongs to. */
export interface SiteHost {
  readonly deps: LeadsServiceDeps;
  get(id: number): Lead;
  update(id: number, patch: LeadPatch): Lead;
  today(): DayKey;
  tracked<T>(job: Omit<LeadWork, 'done'>, run: (step: () => void) => Promise<T>): Promise<T>;
}

/** The human part of a Google API error body ({ error: { message } }), short. */
function googleMessage(body: string): string {
  try {
    const m = (JSON.parse(body) as { error?: { message?: string } }).error?.message;
    if (m) return m.slice(0, 140);
  } catch {
    // not JSON
  }
  return body.replace(/\s+/g, ' ').slice(0, 140);
}

export class LeadSiteWork {
  constructor(
    private readonly host: SiteHost,
    private readonly siteChecker: typeof checkSite = checkSite,
  ) {
    const { paths, platform, clock } = host.deps;
    this.photos = new SitePhotos({ paths, now: () => clock.now(), ...(platform ? { platform } : {}) });
  }

  /** Pictures of the faults letters are about (site-photo.ts). */
  readonly photos: SitePhotos;

  private get db() {
    return this.host.deps.db;
  }

  // social profiles and link-in-bio cards are not a site of the business: nothing there to fix (a dot.cards card got a
  // «speed up your site» letter)
  private static readonly SOCIAL = /\b(?:instagram|facebook|tiktok|linktr|linktree|yelp)\.|\b(?:dot\.cards|beacons\.ai|lnk\.bio|bio\.link|linkin\.bio|taplink\.(?:cc|at|ws)|campsite\.bio|solo\.to|msha\.ke|hoo\.be|linkr\.bio|direct\.me|snipfeed\.co)\b/i;

  hasOwnSite(lead: Lead): boolean {
    return lead.url.trim() !== '' && !LeadSiteWork.SOCIAL.test(lead.url);
  }

  /**
   * The site check, then a real browser's proof of everything it suspects (visitor-eyes.ts). Without a browser (tests)
   * the report stays as it is; a look that failed is an error, so no letter is written or sent on a guess.
   */
  private async lookAt(lead: Lead): Promise<SiteReport> {
    const report = await this.siteChecker(lead.url, undefined, lead.name);
    const platform = this.host.deps.platform;
    if (!platform?.lookAtSite || !platform.opensPage) return report;
    // «slow» is measured elsewhere and needs no proof, but whose site it is does: a franchise's branch and a moved address
    // stood in the queue with nothing but a speed against them
    const speed = parseDetail((this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(lead.id) as { screen_detail: string } | undefined)?.screen_detail ?? '')?.speed;
    if (!needsEyes(report) && !(speed && isSlow(speed) && !report.problems.length)) return { ...report, proof: PROOF_VERSION };
    return proveReport(report, { lookAtSite: (url, look) => platform.lookAtSite!(url, look), opensPage: (url) => platform.opensPage!(url) }, lead.name, this.host.deps.clock.now().getFullYear());
  }

  async analyzeSite(id: number, force = false): Promise<SiteAnalysis> {
    const lead = this.host.get(id);
    if (!this.hasOwnSite(lead)) throw new DeskError('VALIDATION', 'this lead has no website of its own to look at');
    const report = await this.lookAt(lead);
    // the speed is measured by a separate, slower look (speedBatch): a fresh check of the page keeps what it found
    const before = parseDetail((this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(id) as { screen_detail: string } | undefined)?.screen_detail ?? '');
    if (before?.speed) {
      report.speed = before.speed;
      const alive = !report.problems.some((p) => ['unreachable', 'parked', 'blocked', 'closed'].includes(p));
      if (alive && isSlow(before.speed) && !report.problems.includes('slow')) {
        report.problems = [...report.problems, 'slow'];
        report.finding = findingFor(report.problems, report.builder, report.year, report.speed);
      }
    }
    // Google's data of the real visitors is read by a separate pass (fieldBatch): a fresh look at the page keeps it
    const field = before?.signals?.field;
    if (field !== undefined) {
      report.signals = { ...(report.signals ?? before!.signals!), field };
      const problems = withFieldSlow(report.problems, report.signals, report.builder);
      if (problems.length !== report.problems.length) report.problems = problems;
    }
    const lines = lead.notes.split('\n');
    const auto = lines.some((l) => /^site-check\b/i.test(l));
    const manualFinding = !auto && lines.some((l) => /^\s*finding\s*:/i.test(l));
    const kept = lines.filter((l) => !/^site-check\b/i.test(l) && !l.startsWith('страна сайта:') && !l.startsWith('сигналы:') && !(auto && /^\s*finding\s*:/i.test(l)) && !(force && /^\s*finding\s*:/i.test(l)));
    const add = [`site-check [${this.host.today()}]: ${report.problems.length ? report.problems.join(', ') : 'no problems found'}${report.evidence ? ` (${report.evidence})` : ''}`];
    if (report.movedTo) kept.push(`сайт переехал [${this.host.today()}]: ${lead.url} → ${report.movedTo}`);
    if (report.nameSeen === false) add.push('внимание: на странице нет названия этого бизнеса, адрес может быть уже чужим');
    if (report.finding && (!manualFinding || force)) add.push(`finding: ${report.finding}`);
    if (report.seen) for (const [k, v] of Object.entries(report.seen)) add.push(`site-check видно ${k}: ${v}`);
    // the country the site itself shows: the letter guards read this line (a US mailbox never writes outside the USA)
    if (report.country) add.push(`страна сайта: ${report.country} (${report.countryWhy ?? ''})`);
    // the buying signals (ads, AI readiness, who made the site): the writers and the office read them from the notes
    const signalNote = report.signals ? signalsLine(report.signals) : '';
    if (signalNote) add.push(signalNote);
    const notes = [...kept.filter((l) => l.trim() !== ''), ...add].join('\n').slice(0, 5000);
    this.host.update(id, report.movedTo ? { notes, url: report.movedTo } : { notes });
    this.recordScreen(id, report);
    this.host.deps.activity.add('leads', 'lead.site_checked', { name: lead.name, problems: report.problems.length }, id);
    return {
      lead: this.host.get(id),
      problems: report.problems,
      finding: report.finding,
      builder: report.builder,
      year: report.year,
      ...(report.evidence ? { evidence: report.evidence } : {}),
      ...(report.seen ? { seen: report.seen } : {}),
      ...(report.speed ? { speed: { score: report.speed.score, lcp: report.speed.lcp } } : {}),
      ...(report.signals?.field ? { field: report.signals.field } : {}),
      ...(report.certKind ? { certKind: report.certKind } : {}),
      ...(report.country ? { country: report.country, countryWhy: report.countryWhy ?? '' } : {}),
      ...(report.about ? { about: report.about } : {}),
    };
  }

  /**
   * The last look before a letter to this lead goes (see presend.ts): the site is read again and the letter's facts are
   * checked against it, the speed is measured again when the letter quotes it. A network error counts as «could not
   * confirm», so the letter waits for a human instead of going out on a guess. The result is written to the lead's notes.
   */
  async recheckBeforeSend(id: number, body: string, subject = ''): Promise<PresendVerdict> {
    const lead = this.host.get(id);
    if (!this.hasOwnSite(lead)) return claimsNoSite(body) ? this.recheckNoSite(id) : { ok: true, reason: '', checked: 'своего сайта нет, проверять нечего' };
    let verdict: PresendVerdict;
    try {
      const report = await this.lookAt(lead);
      const speed = claimsOf(body).includes('slow') && !report.problems.some((p) => ['unreachable', 'parked', 'blocked', 'hijacked'].includes(p)) ? await this.measureSpeed(lead.url) : undefined;
      // the real visitors' numbers are asked of Google again (they move every day over 28 days); undefined = could not ask
      const field = [...claimsOf(body), ...claimsOf(subject)].includes('field_slow') ? await this.fieldNow(lead.url) : undefined;
      verdict = judge(body, report, speed, subject, field);
    } catch (error) {
      verdict = { ok: false, reason: `сайт не удалось перепроверить (${String(error instanceof Error ? error.message : error).slice(0, 80)})`, checked: 'ошибка проверки' };
    }
    const kept = lead.notes.split('\n').filter((l) => !/^presend\b/i.test(l) && l.trim() !== '');
    this.host.update(id, { notes: [...kept, `presend [${this.host.today()}]: ${verdict.ok ? verdict.checked : `НЕ ОТПРАВЛЕНО: ${verdict.reason}`}`].join('\n').slice(0, 5000) });
    return verdict;
  }

  /** «I couldn't find a website for …» is a fact too: it stands on a web search that was made, not on an empty field. */
  private recheckNoSite(id: number): PresendVerdict {
    const { screen_detail: detail } = this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(id) as { screen_detail: string };
    return /"searched":\s*true/.test(detail)
      ? { ok: true, reason: '', checked: 'своего сайта нет: поиск его не нашёл' }
      : { ok: false, reason: 'письмо говорит, что сайта нет, а в сети его ещё не искали', checked: 'сайт не искали' };
  }

  /** One fresh PageSpeed look (phone); undefined when it cannot be had now (no key, quota, Google down). */
  private async measureSpeed(rawUrl: string): Promise<SiteSpeed | undefined> {
    const key = this.host.deps.secrets?.get('pagespeed.key');
    if (!key) return undefined;
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    try {
      const res = await this.host.deps.http(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=mobile&category=performance&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(90_000) });
      if (!res.ok) return undefined;
      const j = (await res.json()) as { lighthouseResult?: { categories?: { performance?: { score?: number | null } }; audits?: Record<string, { numericValue?: number }> } };
      const score = j.lighthouseResult?.categories?.performance?.score;
      const lcp = j.lighthouseResult?.audits?.['largest-contentful-paint']?.numericValue;
      return typeof score === 'number' && typeof lcp === 'number' ? { score: Math.round(score * 100), lcp: Math.round(lcp / 100) / 10 } : undefined;
    } catch {
      return undefined;
    }
  }

  /** An agent's Instagram/Facebook draft for this lead (one at a time); «Следующий лид» starts from it. */
  saveDmDraft(id: number, text: string): void {
    const lead = this.host.get(id);
    const kept = lead.notes.split('\n').filter((l) => !/^dm-draft\b/i.test(l) && l.trim() !== '');
    this.host.update(id, { notes: [...kept, `dm-draft [${this.host.today()}]: ${text.replace(/\s+/g, ' ').trim()}`].join('\n').slice(0, 5000) });
  }

  /**
   * claude-seo looks at the lead's site (page checks + AI readiness, ~10 s): the report is kept, and the notes get one
   * short «seo-аудит» line with the top findings, where the letter writers and the office read it.
   */
  async seoAudit(id: number, run: (url: string, at: string) => Promise<SeoReport> = (u, at) => runSeoAudit(u, at)): Promise<SeoReport> {
    const lead = this.host.get(id);
    if (!this.hasOwnSite(lead)) throw new DeskError('VALIDATION', 'у этого лида нет своего сайта для аудита');
    let report: SeoReport;
    try {
      report = await run(lead.url, nowIso(this.host.deps.clock));
    } catch (e) {
      throw new DeskError('UNAVAILABLE', String(e instanceof Error ? e.message : e).slice(0, 200));
    }
    this.db.prepare('INSERT INTO seo_reports (lead_id, url, at, report) VALUES (?, ?, ?, ?)').run(id, report.url, report.at, JSON.stringify(report));
    const top = [...report.agent, ...report.page].slice(0, 3).map((f) => f.text.replace(/\s+/g, ' ').slice(0, 90));
    const line = `seo-аудит [${this.host.today()}]: на странице замечаний ${report.page.length}, для ИИ ${report.agent.length}${top.length ? ` (${top.join('; ')})` : ''}`;
    // startsWith, not /\b/: a word boundary never falls after a Cyrillic letter, and the old line stayed
    const notes = [...lead.notes.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('seo-аудит')), line].join('\n').slice(0, 5000);
    this.host.update(id, { notes });
    this.host.deps.activity.add('leads', 'lead.seo_audit', { name: lead.name, page: report.page.length, agent: report.agent.length }, id);
    return report;
  }

  /** The lead's latest claude-seo report. */
  seoReport(id: number): SeoReport | null {
    const row = this.db.prepare('SELECT report FROM seo_reports WHERE lead_id = ? ORDER BY at DESC, id DESC LIMIT 1').get(id) as { report: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.report) as SeoReport;
    } catch {
      return null;
    }
  }

  /**
   * The buying signals for leads whose site was looked at before (their detail has none yet): a few per pass, the
   * home page and robots.txt only. The signals go into the detail and one «сигналы:» line into the notes, where the letter
   * writers and the office read them. A site that does not answer is marked with empty signals so it is not asked again.
   */
  async signalsBatch(limit = 4, read: (url: string) => Promise<SiteSignals | null> = readSignals): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT id, url, notes, screen_detail FROM leads
          WHERE do_not_contact = 0 AND status IN ('new', 'queued', 'sent', 'replied', 'call') AND screen_state IN ('strong', 'weak')
            AND screen_detail NOT LIKE '%"signals"%' AND NOT ${LeadSiteWork.NO_SITE_SQL}
          ORDER BY CASE status WHEN 'queued' THEN 0 WHEN 'new' THEN 1 ELSE 2 END, id LIMIT ?`,
      )
      .all(limit) as { id: number; url: string; notes: string; screen_detail: string }[];
    let done = 0;
    for (const row of rows) {
      const detail = parseDetail(row.screen_detail);
      if (!detail || !this.hasOwnSite({ url: row.url } as Lead)) continue;
      let signals: SiteSignals | null = null;
      try {
        signals = await read(row.url);
      } catch {
        signals = null;
      }
      // no answer: an empty record (words -1) so the batch moves on; a later full check fills it in
      const stored: SiteSignals = signals ?? { googleAds: false, metaAds: false, schema: [], aiBlocked: [], agency: null, words: -1, h1: false };
      this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...detail, signals: stored }), row.id);
      const line = signals ? signalsLine(signals) : '';
      if (line) {
        const notes = [...row.notes.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('сигналы:')), line].join('\n').slice(0, 5000);
        this.host.update(row.id, { notes });
      }
      done += 1;
    }
    return done;
  }

  /** CrUX refused the key (its API is not switched on): asked again after this moment (ms), PageSpeed stands in meanwhile. */
  private cruxOffUntil = 0;
  /** PageSpeed looks per pass when CrUX is off: one look runs a whole Lighthouse test (10–40 s). */
  static readonly PSI_TRAFFIC_PER_PASS = 2;

  /**
   * How much each lead USES its site: the
   * home page again for the shop/ordering/analytics traces, Google's Chrome UX Report for real visits (needs the
   * PageSpeed key with the CrUX API on), the sitemap's newest date, and a Shopify store's product count. A few leads per
   * pass, the ones that can still get a letter first. The result goes into the detail's signals and one «активность»
   * line in the notes; the letter queue puts the busiest sites first (readCandidates).
   */
  async activityBatch(limit = 5, read: (url: string) => Promise<SiteSignals | null> = readSignals): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT id, url, notes, screen_detail FROM leads
          WHERE do_not_contact = 0 AND status IN ('new', 'queued') AND screen_state IN ('strong', 'weak', 'pending')
            AND screen_detail <> '' AND screen_detail NOT LIKE '%"activityAt"%' AND NOT ${LeadSiteWork.NO_SITE_SQL}
          ORDER BY CASE language WHEN 'en' THEN 0 ELSE 1 END, CASE status WHEN 'queued' THEN 0 ELSE 1 END, CASE channel WHEN 'email' THEN 0 ELSE 1 END, screen_score DESC, id LIMIT ?`,
      )
      .all(limit) as { id: number; url: string; notes: string; screen_detail: string }[];
    const today = this.host.today();
    const key = this.host.deps.secrets?.get('pagespeed.key') ?? '';
    const psi = { left: LeadSiteWork.PSI_TRAFFIC_PER_PASS };
    let done = 0;
    for (const row of rows) {
      const detail = parseDetail(row.screen_detail);
      if (!detail || !this.hasOwnSite({ url: row.url } as Lead)) continue;
      let host: string;
      try {
        host = new URL(/^https?:\/\//i.test(row.url) ? row.url : `https://${row.url}`).hostname.toLowerCase();
      } catch {
        continue;
      }
      // the page traces: read again when the stored signals are older than the activity fields
      let signals: SiteSignals | null = detail.signals && detail.signals.words >= 0 && detail.signals.store !== undefined ? detail.signals : null;
      if (!signals) {
        try {
          signals = await read(row.url);
        } catch {
          signals = null;
        }
      }
      const s: SiteSignals = { ...(signals ?? detail.signals ?? { googleAds: false, metaAds: false, schema: [], aiBlocked: [], agency: null, words: -1, h1: false }), activityAt: today };
      if (key) {
        const traffic = await this.trafficOf(host, key, psi);
        if (traffic) s.traffic = traffic;
      }
      const sitemap = await this.readText(`https://${host}/sitemap.xml`, 1_500_000);
      s.fresh = sitemap ? sitemapFreshness(sitemap, new Date(nowIso(this.host.deps.clock))) : null;
      if (s.store === 'Shopify') {
        const shop = shopifyProducts((await this.readText(`https://${host}/products.json?limit=250`, 2_000_000)) ?? '');
        if (shop) {
          s.products = shop.products;
          if (shop.fresh && (!s.fresh || shop.fresh > s.fresh)) s.fresh = shop.fresh;
        }
      }
      this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...detail, signals: s }), row.id);
      const line = activityLine(s, new Date(nowIso(this.host.deps.clock)));
      const notes = [...row.notes.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('активность')), ...(line ? [line] : [])].join('\n').slice(0, 5000);
      if (notes !== row.notes) this.host.update(row.id, { notes });
      done += 1;
    }
    // leads looked at while Google could not say their traffic get it now, the ones that can get a letter first
    if (key) {
      const missing = this.db
        .prepare(
          `SELECT id, url, notes, screen_detail FROM leads
            WHERE do_not_contact = 0 AND status IN ('new', 'queued') AND screen_detail LIKE '%"activityAt"%' AND screen_detail NOT LIKE '%"traffic"%'
            ORDER BY CASE language WHEN 'en' THEN 0 ELSE 1 END, CASE status WHEN 'queued' THEN 0 ELSE 1 END, screen_score DESC, id LIMIT ?`,
        )
        .all(Math.max(1, limit - rows.length)) as { id: number; url: string; notes: string; screen_detail: string }[];
      for (const row of missing) {
        const detail = parseDetail(row.screen_detail);
        if (!detail?.signals) continue;
        let host: string;
        try {
          host = new URL(/^https?:\/\//i.test(row.url) ? row.url : `https://${row.url}`).hostname.toLowerCase();
        } catch {
          continue;
        }
        const traffic = await this.trafficOf(host, key, psi);
        if (!traffic) break; // nobody can say it now: next pass
        const s: SiteSignals = { ...detail.signals, traffic };
        this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...detail, signals: s }), row.id);
        const line = activityLine(s, new Date(nowIso(this.host.deps.clock)));
        const notes = [...row.notes.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('активность')), ...(line ? [line] : [])].join('\n').slice(0, 5000);
        if (notes !== row.notes) this.host.update(row.id, { notes });
        done += 1;
      }
    }
    return done;
  }

  /**
   * Real visits: CrUX first (fast, 150 a minute); when the key may not use it, Google PageSpeed, whose answer carries the
   * same field data (`originLoadingExperience`), a few times a pass because each look runs a full Lighthouse test.
   */
  private async trafficOf(host: string, key: string, psi: { left: number }): Promise<'yes' | 'no' | null> {
    if (this.host.deps.clock.now().getTime() >= this.cruxOffUntil) {
      const crux = await this.cruxTraffic(host, key);
      if (crux !== 'off') return crux;
    }
    if (psi.left <= 0) return null;
    psi.left -= 1;
    return this.psiTraffic(host, key);
  }

  /** PageSpeed's own CrUX block: field data for the origin = real visits; an answer without it = too few visits. */
  private async psiTraffic(host: string, key: string): Promise<'yes' | 'no' | null> {
    try {
      const res = await this.host.deps.http(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(`https://${host}/`)}&strategy=mobile&category=performance&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(90_000) });
      if (!res.ok) return null;
      const j = (await res.json()) as { originLoadingExperience?: { metrics?: Record<string, unknown> }; loadingExperience?: { metrics?: Record<string, unknown>; origin_fallback?: boolean } };
      const field = j.originLoadingExperience?.metrics ?? j.loadingExperience?.metrics;
      return field && Object.keys(field).length > 0 ? 'yes' : 'no';
    } catch {
      return null;
    }
  }

  /**
   * Real visits of a site by Chrome users (Chrome UX Report): 'yes' when Google publishes field data for the origin (with
   * or without www), 'no' when it has too few visits for that, null when CrUX could not be asked now, 'off' when the key
   * may not use CrUX at all (one warning; asked again in 6 hours).
   */
  private async cruxTraffic(host: string, key: string): Promise<'yes' | 'no' | null | 'off'> {
    const bare = host.replace(/^www\./, '');
    let refused = false;
    for (const origin of [`https://${bare}`, `https://www.${bare}`]) {
      try {
        const res = await this.host.deps.http(`https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ origin }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          this.host.deps.health?.ok('crux', 'трафик сайтов лидов (Google CrUX)');
          return 'yes';
        }
        const why = await res.text().catch(() => '');
        if (res.status === 404) continue; // «chrome ux report data not found»: too few visits for this origin
        if (res.status === 403 || /API[_ ]?key|PERMISSION_DENIED|SERVICE_DISABLED|has not been used/i.test(why)) {
          this.cruxOffUntil = this.host.deps.clock.now().getTime() + 6 * 3_600_000;
          this.host.deps.health?.fail('crux', 'трафик сайтов лидов (Google CrUX)', {
            error: `Google не пускает ключ к Chrome UX Report (${res.status}): ${googleMessage(why)}`,
            hint: 'в Google Cloud для ключа PageSpeed включи «Chrome UX Report API» (бесплатно, быстрее); пока трафик узнаётся медленнее через PageSpeed (2 лида в минуту)',
          });
          return 'off';
        }
        refused = true; // 429 / 5xx: ask again next pass
      } catch {
        refused = true;
      }
    }
    return refused ? null : 'no';
  }

  /**
   * Google's numbers of the real visitors on phones for the busy sites (traffic 'yes'), a batch a pass: CrUX answers fast.
   * A site Google calls slow for them gets 'field_slow' and is looked at again (pending), so the usual check, its proof
   * and the queue take it from there. The reason to write to a business whose site works and is used.
   */
  async fieldBatch(limit = 20): Promise<{ asked: number; slow: number }> {
    const key = this.host.deps.secrets?.get('pagespeed.key');
    if (!key || this.host.deps.clock.now().getTime() < this.cruxOffUntil) return { asked: 0, slow: 0 };
    const rows = this.db
      .prepare(
        `SELECT id, url, screen_state, screen_detail FROM leads
          WHERE do_not_contact = 0 AND status IN ('new', 'queued') AND language = 'en' AND screen_state IN ('weak', 'strong')
            AND screen_detail LIKE '%"traffic":"yes"%' AND screen_detail NOT LIKE '%"field":%'
          ORDER BY CASE screen_state WHEN 'weak' THEN 0 ELSE 1 END, id LIMIT ?`,
      )
      .all(limit) as { id: number; url: string; screen_state: string; screen_detail: string }[];
    let asked = 0;
    let slow = 0;
    for (const r of rows) {
      const detail = parseDetail(r.screen_detail);
      if (!detail?.signals) continue;
      const field = await this.fieldNow(r.url);
      if (field === undefined) break; // Google cannot say now: next pass
      asked += 1;
      const signals: SiteSignals = { ...detail.signals, field };
      const problems = withFieldSlow(detail.problems, signals, detail.builder);
      const now = problems.includes('field_slow') && !detail.problems.includes('field_slow');
      this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...detail, signals }), r.id);
      if (now) {
        slow += 1;
        // the whole look again: the check, the proof that the site is theirs and open, the notes, the queue
        this.db.prepare("UPDATE leads SET screen_state = 'pending' WHERE id = ?").run(r.id);
      }
    }
    if (asked) this.host.deps.activity.add('leads', 'lead.field_read', { asked, slow });
    return { asked, slow };
  }

  /** The real visitors' numbers on phones now: null = too few phone visits for Google, undefined = could not ask. */
  async fieldNow(url: string): Promise<FieldSpeed | null | undefined> {
    const key = this.host.deps.secrets?.get('pagespeed.key');
    if (!key) return undefined;
    let host: string;
    try {
      host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, '');
    } catch {
      return undefined;
    }
    let refused = false;
    for (const origin of [`https://${host}`, `https://www.${host}`]) {
      try {
        const res = await this.host.deps.http(`https://chromeuxreport.googleapis.com/v1/records:queryRecord?key=${encodeURIComponent(key)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ origin, formFactor: 'PHONE', metrics: ['largest_contentful_paint', 'interaction_to_next_paint'] }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 404) continue;
        if (!res.ok) {
          refused = true;
          continue;
        }
        const j = (await res.json()) as { record?: { metrics?: Record<string, { percentiles?: { p75?: number | string } }> } };
        const p75 = (m: string): number | null => {
          const v = Number(j.record?.metrics?.[m]?.percentiles?.p75);
          return Number.isFinite(v) && v > 0 ? v : null;
        };
        const lcp = p75('largest_contentful_paint');
        return { lcp: lcp === null ? null : Math.round(lcp / 100) / 10, inp: p75('interaction_to_next_paint'), at: this.host.today() };
      } catch {
        refused = true;
      }
    }
    return refused ? undefined : null;
  }

  /** A public text file of a site (sitemap, products.json), at most `cap` characters; null when it is not there. */
  private async readText(url: string, cap: number): Promise<string | null> {
    try {
      const res = await this.host.deps.http(url, {
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return null;
      const reader = res.body?.getReader();
      if (!reader) return (await res.text()).slice(0, cap);
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (size < cap) {
        const { done, value } = await reader.read();
        if (done || !value) break;
        chunks.push(value);
        size += value.length;
      }
      void reader.cancel().catch(() => undefined);
      const text = Buffer.concat(chunks).toString('utf8');
      // a site that answers every address with its home page is not a sitemap
      return /<html[\s>]/i.test(text.slice(0, 600)) ? null : text;
    } catch {
      return null;
    }
  }

  /**
   * Google PageSpeed (mobile) for weak leads with a site of their own, one look per lead: a site that needs 5+ seconds
   * to show its main content and scores under 40 becomes a strong lead, with a reason the owner can check on Google
   * himself. Needs the free key (Settings → secrets); without it nothing is asked, the shared quota is always used up.
   * A refusal (quota, outage) ends the batch; the next pass tries again.
   */
  async speedBatch(limit = 3): Promise<{ checked: number; slow: number }> {
    const key = this.host.deps.secrets?.get('pagespeed.key');
    if (!key) return { checked: 0, slow: 0 };
    const rows = this.db
      .prepare(
        `SELECT id, url FROM leads WHERE status = 'new' AND channel = 'email' AND do_not_contact = 0 AND screen_state = 'weak'
           AND screen_detail NOT LIKE '%"speed"%' AND NOT ${LeadSiteWork.NO_SITE_SQL} ORDER BY id LIMIT ?`,
      )
      .all(limit) as { id: number; url: string }[];
    let checked = 0;
    let slow = 0;
    for (const row of rows) {
      const url = /^https?:\/\//i.test(row.url) ? row.url : `https://${row.url}`;
      let speed: SiteSpeed;
      try {
        const res = await this.host.deps.http(`https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(url)}&strategy=mobile&category=performance&key=${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(90_000) });
        if (!res.ok) {
          const why = await res.text().catch(() => '');
          // Lighthouse could not open this lead's page (dead site, endless redirect, blank page): a fact about the page,
          // not a broken job. Remember «could not measure» so the queue moves on instead of asking about it every minute.
          // (Google answers 400 OR 500 for that, so the words decide, not the code; a bad key says «API key»)
          const keyProblem = res.status === 403 || /API[_ ]?key|API_KEY|PERMISSION_DENIED|SERVICE_DISABLED/i.test(why);
          if (!keyProblem && res.status !== 429 && /lighthouse|document|NO_FCP|PAGE_HUNG|DNS|ERR_|unable to (reliably )?load|invalid value/i.test(why)) {
            this.host.deps.health?.ok('pagespeed', 'замер скорости сайтов (PageSpeed)');
            speed = { score: -1, lcp: 0 };
          } else {
            const quota = res.status === 429 || /quota|rate limit/i.test(why);
            const google = res.status >= 500 && !keyProblem;
            this.host.deps.health?.fail('pagespeed', 'замер скорости сайтов (PageSpeed)', {
              error: `${quota ? 'Google: суточный лимит ключа исчерпан' : google ? 'Google PageSpeed не отвечает' : keyProblem ? 'Google не принял ключ' : 'Google отказал'} (${res.status}): ${googleMessage(why)}`,
              hint: quota ? 'продолжит сам после сброса лимита' : google ? 'это у Google, продолжит сам' : !keyProblem ? 'сообщи Глазу, текст ошибки выше' : 'проверь ключ: Настройки → секреты → Ключ Google PageSpeed (и что PageSpeed Insights API включён в Google Cloud)',
              ...(google ? { after: 3 } : {}),
            });
            break;
          }
        } else {
          this.host.deps.health?.ok('pagespeed', 'замер скорости сайтов (PageSpeed)');
          const j = (await res.json()) as { lighthouseResult?: { categories?: { performance?: { score?: number | null } }; audits?: Record<string, { numericValue?: number }> } };
          const score = j.lighthouseResult?.categories?.performance?.score;
          const lcp = j.lighthouseResult?.audits?.['largest-contentful-paint']?.numericValue;
          if (typeof score !== 'number' || typeof lcp !== 'number') {
            speed = { score: -1, lcp: 0 }; // the page could not be measured: do not ask again
          } else speed = { score: Math.round(score * 100), lcp: Math.round(lcp / 100) / 10 };
        }
      } catch (error) {
        // one page that Google could not finish in 90 s is a fact about that page: remember it, move on
        if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
          this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...(parseDetail((this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(row.id) as { screen_detail: string }).screen_detail) ?? { problems: [], builder: null, year: null, reachable: true, checkAlive: false }), speed: { score: -1, lcp: 0 } }), row.id);
          checked += 1;
          continue;
        }
        // no answer at all (network down, DNS): three passes in a row before it counts as broken
        this.host.deps.health?.fail('pagespeed', 'замер скорости сайтов (PageSpeed)', { error: `нет ответа от Google: ${String(error instanceof Error ? error.message : error).slice(0, 100)}`, hint: 'проверь интернет; если не пройдёт, сообщи Глазу', after: 3 });
        break;
      }
      checked += 1;
      const row2 = this.db.prepare('SELECT screen_detail FROM leads WHERE id = ?').get(row.id) as { screen_detail: string };
      const detail = parseDetail(row2.screen_detail) ?? { problems: [], builder: null, year: null, reachable: true, checkAlive: false };
      if (speed.score >= 0 && isSlow(speed)) {
        slow += 1;
        const problems = [...detail.problems.filter((p) => p !== 'slow'), 'slow' as const];
        const report: SiteReport = { url, problems, builder: detail.builder, year: detail.year, speed, finding: findingFor(problems, detail.builder, detail.year, speed), ...(detail.proof ? { proof: detail.proof } : {}) };
        const lead = this.host.get(row.id);
        const lines = lead.notes.split('\n').filter((l) => !/^pagespeed\b/i.test(l));
        const manual = lines.some((l) => /^\s*finding\s*:/i.test(l)) && !lines.some((l) => /^site-check\b/i.test(l));
        const kept = manual ? lines : lines.filter((l) => !/^\s*finding\s*:/i.test(l));
        this.host.update(row.id, { notes: [...kept.filter((l) => l.trim() !== ''), `pagespeed [${this.host.today()}]: ${speed.score}/100, main content after ${speed.lcp} s (phone)`, ...(manual ? [] : [`finding: ${report.finding}`])].join('\n').slice(0, 5000) });
        this.recordScreen(row.id, report);
      } else {
        this.db.prepare('UPDATE leads SET screen_detail = ? WHERE id = ?').run(JSON.stringify({ ...detail, speed }), row.id);
      }
    }
    return { checked, slow };
  }

  /** Writes what the look at the site said (how strong a reason to write it is); a strong lead that is still "new" goes to the queue. */
  private recordScreen(id: number, report: SiteReport): void {
    const row = this.db.prepare('SELECT screen_detail, screen_checked_at FROM leads WHERE id = ?').get(id) as { screen_detail: string; screen_checked_at: string | null };
    const wasReachable = row.screen_checked_at ? (parseDetail(row.screen_detail)?.reachable ?? null) : null;
    const niche = (this.db.prepare('SELECT niche FROM leads WHERE id = ?').get(id) as { niche: string } | undefined)?.niche ?? '';
    const screen = screenOf(report, wasReachable, niche);
    // what only the activity pass knows (traffic, sitemap date, products) outlives a new look at the page
    const prev = parseDetail(row.screen_detail)?.signals;
    if (prev?.activityAt) {
      const kept = { traffic: prev.traffic, fresh: prev.fresh, products: prev.products, activityAt: prev.activityAt, field: prev.field };
      screen.detail.signals = { ...(screen.detail.signals ?? prev), ...Object.fromEntries(Object.entries(kept).filter(([, v]) => v !== undefined)) };
    }
    this.db
      .prepare('UPDATE leads SET screen_state = ?, screen_score = ?, screen_checked_at = ?, screen_detail = ? WHERE id = ?')
      .run(screen.state, screen.score, nowIso(this.host.deps.clock), JSON.stringify(screen.detail), id);
    const lead = this.host.get(id);
    if (screen.state === 'strong' && lead.status === 'new' && !lead.doNotContact && lead.emailState !== 'bad') this.host.update(id, { status: 'queued' });
    // the queue follows the latest look both ways: a lead whose reason fell apart (booking found after all, the business
    // closed, the site gone) leaves it again instead of waiting for a letter that would not be true (43 of 71)
    else if (lead.status === 'queued' && (screen.state === 'weak' || screen.state === 'gone')) this.host.update(id, { status: 'new' });
  }

  /**
   * The verdicts already written, judged again by today's weights (no look at any site): a change of the rules otherwise
   * reaches a lead only at its next look, and the stock the search counts stays wrong until then.
   */
  rejudge(): number {
    const rows = this.db
      .prepare("SELECT id, niche, url, screen_detail FROM leads WHERE status = 'queued' AND screen_state = 'strong'")
      .all() as { id: number; niche: string; url: string; screen_detail: string }[];
    let n = 0;
    for (const r of rows) {
      const detail = parseDetail(r.screen_detail);
      if (!detail?.problems.length) continue;
      const { state, score } = screenOf({ url: r.url, problems: detail.problems, builder: detail.builder, year: detail.year, finding: '', ...(detail.signals ? { signals: detail.signals } : {}) }, null, r.niche);
      if (state !== 'weak') continue;
      this.db.prepare("UPDATE leads SET screen_state = 'weak', screen_score = ? WHERE id = ?").run(score, r.id);
      this.host.update(r.id, { status: 'new' });
      n += 1;
    }
    // the other way: a busy site Google calls slow for its real visitors, put back to weak by the first evening's rejudge
    const up = this.db
      .prepare(`SELECT id, niche, url, screen_detail FROM leads WHERE status = 'new' AND screen_state = 'weak' AND do_not_contact = 0 AND screen_detail LIKE '%"field_slow"%'`)
      .all() as { id: number; niche: string; url: string; screen_detail: string }[];
    for (const r of up) {
      const detail = parseDetail(r.screen_detail);
      if (!detail) continue;
      const { state, score } = screenOf({ url: r.url, problems: detail.problems, builder: detail.builder, year: detail.year, finding: '', ...(detail.signals ? { signals: detail.signals } : {}) }, null, r.niche);
      if (state !== 'strong') continue;
      this.db.prepare("UPDATE leads SET screen_state = 'strong', screen_score = ? WHERE id = ?").run(score, r.id);
      const lead = this.host.get(r.id);
      if (lead.emailState !== 'bad') this.host.update(r.id, { status: 'queued' });
      n += 1;
    }
    return n;
  }

  private static readonly NO_SITE_SQL =
    "(url = '' OR url LIKE '%instagram.%' OR url LIKE '%facebook.%' OR url LIKE '%tiktok.%' OR url LIKE '%linktr%' OR url LIKE '%yelp.%' OR url LIKE '%booksy.%' OR url LIKE '%fresha.%' OR url LIKE '%fitssey.%' OR url LIKE '%znanylekarz.%' OR url LIKE '%mindbodyonline.%' OR url LIKE '%vagaro.%' OR url LIKE '%google.com/maps%' OR url LIKE '%business.site%' OR url LIKE '%simplybook.%' OR url LIKE '%setmore.%' OR url LIKE '%squareup.com/appointments%' OR url LIKE '%glossgenius.%' OR url LIKE '%styleseat.%')";

  /**
   * Looks at every lead still in play that nobody has looked at yet, a few at a time: the strong ones go to the queue (best first),
   * the weak ones wait, the ones without a site of their own are marked for a manual look. Nothing is ever deleted.
   * A strong lead whose reason was proved under older rules (or by the page's code alone) is looked at again: the queue
   * first of all, the rest after the leads nobody has seen.
   */
  async analyzeBatch(limit = 30): Promise<{ checked: number; withFinding: number; strong: number }> {
    const now = nowIso(this.host.deps.clock);
    this.db
      .prepare(`UPDATE leads SET screen_state = 'nosite', screen_checked_at = ? WHERE status IN ('new', 'queued') AND screen_state = 'pending' AND ${LeadSiteWork.NO_SITE_SQL}`)
      .run(now);
    const retryBefore = new Date(this.host.deps.clock.now().getTime() - 86_400_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT id FROM leads
         WHERE status IN ('new', 'queued') AND do_not_contact = 0 AND NOT ${LeadSiteWork.NO_SITE_SQL}
           AND (screen_state = 'pending' OR (screen_state = 'error' AND screen_checked_at < ?)
             OR (? AND screen_state = 'strong' AND COALESCE(json_extract(NULLIF(screen_detail, ''), '$.proof'), 0) < ?))
         ORDER BY (status = 'queued') DESC, (screen_state = 'pending') DESC, (notes LIKE '%★%') DESC, (channel = 'email') DESC, id LIMIT ?`,
      )
      .all(retryBefore, this.host.deps.platform?.lookAtSite ? 1 : 0, PROOF_VERSION, limit) as { id: number }[];
    const ids = rows.map((r) => r.id);
    let checked = 0;
    let withFinding = 0;
    let strong = 0;
    if (ids.length === 0) return { checked, withFinding, strong };
    await this.host.tracked({ key: 'screen', kind: 'screen', name: '', total: ids.length }, async (step) => {
      for (let i = 0; i < ids.length; i += 4) {
        const done = await Promise.all(
          ids.slice(i, i + 4).map(async (id) => {
            try {
              return await this.analyzeSite(id);
            } catch {
              // the look itself failed: tried again tomorrow
              this.db.prepare("UPDATE leads SET screen_state = 'error', screen_checked_at = ? WHERE id = ?").run(nowIso(this.host.deps.clock), id);
              return null;
            } finally {
              step();
            }
          }),
        );
        for (const r of done) {
          if (!r) continue;
          checked += 1;
          if (r.finding) withFinding += 1;
          if (r.lead.screenState === 'strong') strong += 1;
        }
      }
    });
    return { checked, withFinding, strong };
  }

  private searchPausedUntil = 0;

  /**
   * Leads marked "no site of their own" get one polite web search each (a few per pass). A site that looks like theirs goes back to
   * the screening; nothing found stays marked for a manual look and is not searched again. A search that fails pauses searching for half an hour.
   */
  async searchNoSite(limit = 3): Promise<{ searched: number; found: number }> {
    if (this.host.deps.clock.now().getTime() < this.searchPausedUntil) return { searched: 0, found: 0 };
    const rows = this.db
      .prepare(
        `SELECT id, name, city FROM leads
         WHERE status IN ('new', 'queued') AND do_not_contact = 0 AND screen_state = 'nosite' AND screen_detail NOT LIKE '%"searched":true%'
         ORDER BY (channel = 'email') DESC, id LIMIT ?`,
      )
      .all(limit) as { id: number; name: string; city: string }[];
    let searched = 0;
    let found = 0;
    if (rows.length === 0) return { searched, found };
    await this.host.tracked({ key: 'search', kind: 'search', name: '', total: rows.length }, async (step) => {
      for (const row of rows) {
        step();
        let site = '';
        try {
          // the part of a long name before a separator is what the domain is named after ("OFF TATTOO | laserowe usuwanie…")
          site = await searchSite(this.host.deps.http, this.host.deps.clock, row.name.split(/\s[|–-]\s|[,(]/)[0]!.trim(), row.city);
        } catch {
          this.searchPausedUntil = this.host.deps.clock.now().getTime() + 30 * 60_000;
          break;
        }
        searched += 1;
        if (site) {
          found += 1;
          this.db.prepare("UPDATE leads SET url = ?, screen_state = 'pending', screen_detail = '', notes = notes || ? WHERE id = ?").run(site, `
site found by search: ${site}`, row.id);
        } else {
          this.db.prepare("UPDATE leads SET screen_detail = '{\"searched\":true}' WHERE id = ?").run(row.id);
        }
        await this.host.deps.clock.wait(2_500);
      }
    });
    return { searched, found };
  }
}
