import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import tls from 'node:tls';
import { homedir } from 'node:os';
import path from 'node:path';
import { DeskError } from '@shared/ipc';
import { nowIso } from '@main/core/clock';
import type { AppContext, RenderedPage } from '@main/core/context';
import { auditCode, auditCookies, auditHeaders, auditHtml, auditNpm, auditRendered, scoreOf } from './audit';
import type { Finding, QualityChange, QualityReport } from './contract';
import { crossPage, pageMeta, psiFindings, psiUrl, sitemapLocs, sitemapProblems, type PageMeta } from './crawl';
import { buildPitch, type PitchLanguage } from './pitch';
import { RULE_BY_ID } from './rules';
import type { Logger } from '@main/core/logger';
import { publicLookup } from '@main/web/public-address';
import { TooLongToRead, withinTime } from '@main/web/within-time';

type Deps = Pick<AppContext, 'db' | 'http' | 'clock' | 'log' | 'platform'>;

interface Row {
  id: number;
  target: string;
  kind: 'url' | 'folder';
  started_at: string;
  finished_at: string;
  score: number;
  pages: number;
  files: number;
  rendered: number;
  counts: string;
  findings: string;
  previous: string | null;
}

const KEEP = 60;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36 S3X-REVERSE-quality-check';
const MAX_PAGES = 6;
/** the deep check walks the sitemap and the links of every page it opens, up to this many pages */
const MAX_DEEP_PAGES = 40;
const MAX_SITEMAP_URLS = 200;
const MAX_FILES = 600;
const MAX_CODE_BYTES = 300_000;
const MAX_PAGE_BYTES = 2_000_000;
/** the owner waits for this check himself, so a big page gets more time than one the app reads in passing */
const PAGE_MS = 10_000;
const SKIP_DIRS = new Set(['dist', 'build', 'node_modules', '.git', '.hyperframes', '.next', '.nuxt', 'coverage', '__pycache__', 'vendor', 'wp-includes', 'wp-admin', 'release', 'out', '.cache', '.turbo', 'generated']);
const MAX_LINK_CHECKS = 40;
const SKIP_LINKS = /\.(?:pdf|jpe?g|png|gif|webp|avif|svg|ico|zip|mp4|webm|mp3|css|js|json|xml|txt|woff2?)$/i;

const lower = (h: Headers): Record<string, string> => {
  const out: Record<string, string> = {};
  h.forEach((value, key) => (out[key.toLowerCase()] = value));
  return out;
};

const toReport = (row: Row): QualityReport => ({
  id: row.id,
  target: row.target,
  kind: row.kind,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  score: row.score,
  pages: row.pages,
  files: row.files,
  rendered: row.rendered === 1,
  counts: JSON.parse(row.counts) as QualityReport['counts'],
  findings: JSON.parse(row.findings) as Finding[],
  change: row.previous ? (JSON.parse(row.previous) as QualityChange) : null,
});

/** The same address written in different ways is one site: https://a.pl and https://a.pl/ are the same check. */
const sameTarget = (target: string): string => target.trim().replace(/\/+$/, '').toLowerCase();

export class QualityService {
  constructor(private readonly deps: Deps) {}

  private get db() {
    return this.deps.db;
  }

  history(): QualityReport[] {
    return (this.db.prepare('SELECT * FROM quality_reports ORDER BY id DESC LIMIT ?').all(KEEP) as Row[]).map(toReport);
  }

  async run(rawTarget: string, deep = false): Promise<QualityReport> {
    const target = rawTarget.trim();
    const startedAt = nowIso(this.deps.clock);
    const isUrl = /^https?:\/\//i.test(target);
    const result: { findings: Finding[]; pages: number; files: number; rendered: boolean } = isUrl ? await this.runUrl(target, deep) : await this.runFolder(target);
    const { score, counts } = scoreOf(result.findings);

    // what changed since the last check of the same address
    const before = (this.db.prepare("SELECT * FROM quality_reports WHERE lower(rtrim(target, '/')) = ? ORDER BY id DESC LIMIT 1").get(sameTarget(target)) as Row | undefined) ?? null;
    let change: QualityChange | null = null;
    if (before) {
      const was = new Set((JSON.parse(before.findings) as Finding[]).map((f) => f.ruleId));
      const now = new Set(result.findings.map((f) => f.ruleId));
      change = { previousId: before.id, previousScore: before.score, previousAt: before.finished_at, fixed: [...was].filter((id) => !now.has(id)).sort(), added: [...now].filter((id) => !was.has(id)).sort() };
    }

    const finishedAt = nowIso(this.deps.clock);
    const info = this.db
      .prepare('INSERT INTO quality_reports (target, kind, started_at, finished_at, score, pages, files, rendered, counts, findings, previous) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(target, isUrl ? 'url' : 'folder', startedAt, finishedAt, score, result.pages, result.files, result.rendered ? 1 : 0, JSON.stringify(counts), JSON.stringify(result.findings), change ? JSON.stringify(change) : null);
    this.db.prepare('DELETE FROM quality_reports WHERE id NOT IN (SELECT id FROM quality_reports ORDER BY id DESC LIMIT ?)').run(KEEP);
    return toReport(this.db.prepare('SELECT * FROM quality_reports WHERE id = ?').get(Number(info.lastInsertRowid)) as Row);
  }

  private async fetchPage(url: string): Promise<{ html: string; headers: Record<string, string>; cookies: string[]; final: string; status: number; contentType: string }> {
    const response = await this.deps.http(url, { headers: { 'user-agent': UA, 'accept-language': 'pl,en;q=0.8' }, signal: AbortSignal.timeout(15_000), redirect: 'follow' });
    const text = (await response.text()).slice(0, MAX_PAGE_BYTES);
    const cookies = (response.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    return { html: text, headers: lower(response.headers), cookies, final: response.url || url, status: response.status, contentType: response.headers.get('content-type') ?? '' };
  }

  private async runUrl(target: string, deep = false): Promise<{ findings: Finding[]; pages: number; files: number; rendered: boolean }> {
    let first;
    try {
      first = await this.fetchPage(target);
    } catch (error) {
      throw new DeskError('UNAVAILABLE', `Не удалось открыть ${target}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (first.status >= 400) throw new DeskError('UNAVAILABLE', `Сайт ответил кодом ${first.status}`);
    const origin = new URL(first.final).origin;
    const host = new URL(first.final).hostname;
    const https = first.final.startsWith('https://');
    const findings: Finding[] = [];

    findings.push(...auditHeaders(first.headers, first.final, https, first.html.length), ...auditCookies(first.cookies, first.final, https));
    if (https) findings.push(...(await certFindings(host, first.final)));

    // the main page in a real browser: the drawn HTML (so pages built by a script are judged too) and measurements
    let rendered: RenderedPage | null = null;
    if (this.deps.platform.renderPage) {
      try {
        rendered = await this.deps.platform.renderPage(first.final);
      } catch (error) {
        this.deps.log.warn('quality: browser check failed, using the plain HTML', error);
      }
    }
    const audit = (html: string, where: string): Finding[] => withinTime(() => auditHtml(html, where, { https, host }), PAGE_MS);
    const plain = audit(first.html, first.final);
    if (rendered) {
      findings.push(...audit(rendered.html, first.final).filter((f) => f.ruleId !== 'seo.spa'), ...plain.filter((f) => f.ruleId === 'seo.spa'), ...auditRendered(rendered, first.final));
    } else {
      findings.push(...plain);
    }

    // robots.txt and the sitemap first: the deep check walks the pages the sitemap lists
    let robotsText = '';
    try {
      const robots = await this.fetchPage(`${origin}/robots.txt`);
      if (robots.status < 400 && !/html/i.test(robots.contentType)) robotsText = robots.html;
    } catch {
      // treated as missing
    }
    const mapUrls = [...robotsText.matchAll(/^[ \t]*sitemap:[ \t]*(\S+)/gim)].map((m) => m[1]!).concat([`${origin}/sitemap.xml`, `${origin}/wp-sitemap.xml`]);
    let hasMap = false;
    const listed: string[] = [];
    for (const url of mapUrls.slice(0, 3)) {
      try {
        const map = await this.fetchPage(url);
        if (map.status >= 400 || !/<\?xml|<urlset|<sitemapindex/i.test(map.html.slice(0, 400))) continue;
        hasMap = true;
        if (deep) {
          const locs = withinTime(() => sitemapLocs(map.html), PAGE_MS);
          listed.push(...locs.pages);
          for (const child of locs.nested.slice(0, 5)) {
            if (listed.length >= MAX_SITEMAP_URLS) break;
            try {
              const sub = await this.fetchPage(child);
              if (sub.status < 400) listed.push(...withinTime(() => sitemapLocs(sub.html), PAGE_MS).pages);
            } catch {
              // one broken child map does not stop the check
            }
          }
        }
        break;
      } catch {
        // try the next one
      }
    }
    listed.splice(MAX_SITEMAP_URLS);

    // internal pages: a few for a quick check, the whole site (sitemap + links of every page) for a deep one
    const limit = deep ? MAX_DEEP_PAGES : MAX_PAGES;
    const seen = new Set<string>([new URL(first.final).pathname]);
    const queue: string[] = [];
    const enqueue = (href: string, base: string) => {
      try {
        const u = new URL(href, base);
        u.hash = '';
        if (u.origin !== origin || SKIP_LINKS.test(u.pathname) || seen.has(u.pathname + u.search)) return;
        seen.add(u.pathname + u.search);
        queue.push(u.href);
      } catch {
        // a link that is not an address
      }
    };
    const linksOf = (html: string, base: string) =>
      withinTime(() => {
        for (const m of html.matchAll(/<a\b[^>]*\shref\s*=\s*["']([^"'#]+)["']/gi)) {
          if (queue.length >= limit * 3) break;
          enqueue(m[1]!, base);
        }
      }, PAGE_MS);
    for (const url of listed) enqueue(url, first.final);
    linksOf(rendered?.html ?? first.html, first.final);
    const metas: PageMeta[] = [pageMeta(rendered?.html ?? first.html, first.final, first.headers['x-robots-tag'] ?? '')];
    let pages = 1;
    const failed: { url: string; status: number }[] = [];
    while (queue.length && pages < limit) {
      const batch = queue.splice(0, Math.min(deep ? 4 : 1, limit - pages));
      const got = await Promise.all(
        batch.map(async (link) => {
          try {
            return { link, page: await this.fetchPage(link) };
          } catch (error) {
            this.deps.log.warn(`quality: ${link} failed`, error);
            return { link, page: null };
          }
        }),
      );
      for (const { link, page } of got) {
        if (!page || page.status >= 400) {
          failed.push({ url: link, status: page?.status ?? 0 });
          continue;
        }
        if (!/html/i.test(page.contentType)) continue;
        pages += 1;
        try {
          findings.push(...audit(page.html, page.final));
          metas.push(pageMeta(page.html, page.final, page.headers['x-robots-tag'] ?? ''));
          if (deep) linksOf(page.html, page.final);
        } catch (error) {
          if (!(error instanceof TooLongToRead)) throw error;
          this.deps.log.warn(`quality: ${link}: ${error.message}`);
        }
      }
    }
    if (deep) {
      findings.push(...crossPage(metas));
      // the sitemap entries that were not opened yet still get a status check
      const opened = new Set(metas.map((m) => m.url.replace(/\/+$/, '')).concat(failed.map((f) => f.url.replace(/\/+$/, ''))));
      const rest = listed.filter((u) => !opened.has(u.replace(/\/+$/, ''))).slice(0, MAX_LINK_CHECKS);
      findings.push(...sitemapProblems(listed, metas, [...failed, ...(await this.brokenLinks(rest))]));
      findings.push(...(await this.pageSpeed(first.final)));
    }

    // links of the main page: do they answer
    const linkSource = rendered?.html ?? first.html;
    const targets = new Set<string>();
    for (const m of linkSource.matchAll(/<a\b[^>]*\shref\s*=\s*["']([^"'#]+)["']/gi)) {
      try {
        const u = new URL(m[1]!, first.final);
        if (/^https?:$/.test(u.protocol)) targets.add(u.href);
      } catch {
        // not an address
      }
      if (targets.size >= MAX_LINK_CHECKS) break;
    }
    const broken = await this.brokenLinks([...targets]);
    if (broken.length) findings.push({ ruleId: 'seo.link.broken', where: first.final, count: broken.length, snippet: broken.slice(0, 3).map((b) => `${b.status || 'нет ответа'} ${b.url.slice(0, 60)}`).join(' · ') });

    // how the address behaves: the http version, the www twin, a made-up page
    findings.push(...(await this.liveChecks(first.final, origin, host)));

    if (!robotsText.trim()) findings.push({ ruleId: 'seo.robotstxt.missing', where: origin, count: 1 });
    if (!hasMap) findings.push({ ruleId: 'seo.sitemap.missing', where: origin, count: 1 });
    return { findings, pages, files: 0, rendered: rendered !== null };
  }

  /** Google PageSpeed Insights for the main page (mobile). Free without a key; a refusal or a timeout only skips it. */
  private async pageSpeed(url: string): Promise<Finding[]> {
    try {
      const r = await this.deps.http(psiUrl(url), { signal: AbortSignal.timeout(90_000) });
      if (!r.ok) {
        this.deps.log.warn(`quality: PageSpeed answered ${r.status}`);
        return [];
      }
      return psiFindings(await r.json(), url);
    } catch (error) {
      this.deps.log.warn('quality: PageSpeed failed', error);
      return [];
    }
  }

  /** One request that never follows redirects, so the first answer is judged. A site that does not answer gives null. */
  private async probe(url: string): Promise<{ status: number; location: string; html: boolean } | null> {
    try {
      const r = await this.deps.http(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8_000), redirect: 'manual' });
      return { status: r.status, location: r.headers.get('location') ?? '', html: /html/i.test(r.headers.get('content-type') ?? '') };
    } catch {
      return null;
    }
  }

  private async liveChecks(finalUrl: string, origin: string, host: string): Promise<Finding[]> {
    const out: Finding[] = [];
    const isIp = /^[\d.]+$/.test(host) || host === 'localhost' || host.endsWith('.localhost');
    if (finalUrl.startsWith('https://') && !isIp) {
      const plain = await this.probe(`http://${host}/`);
      // a closed port 80 is fine; an open one must send people to https
      if (plain && !(plain.status >= 300 && plain.status < 400 && /^https:\/\//i.test(plain.location))) out.push({ ruleId: 'sec.https.redirect', where: `http://${host}/`, count: 1, snippet: `ответ ${plain.status}` });
      const twin = host.startsWith('www.') ? host.slice(4) : host.split('.').length === 2 ? `www.${host}` : '';
      if (twin) {
        const other = await this.probe(`https://${twin}/`);
        if (other && other.status === 200 && other.html) out.push({ ruleId: 'seo.www.split', where: `https://${twin}/`, count: 1, snippet: 'отвечает сам, без редиректа' });
      }
    }
    const missing = await this.probe(`${origin}/reverse-check-${Math.random().toString(36).slice(2, 10)}`);
    if (missing && missing.status === 200 && missing.html) out.push({ ruleId: 'seo.404.soft', where: origin, count: 1 });
    return out;
  }

  /** Which of these addresses do not answer properly (404, 410, 5xx, no answer). Sites that refuse robots (401/403/429) are not counted. */
  private async brokenLinks(urls: string[]): Promise<{ url: string; status: number }[]> {
    const broken: { url: string; status: number }[] = [];
    let next = 0;
    const worker = async () => {
      while (next < urls.length) {
        const url = urls[next++]!;
        let status = 0;
        try {
          let r = await this.deps.http(url, { method: 'HEAD', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8_000), redirect: 'follow' });
          if ([403, 405, 501].includes(r.status)) r = await this.deps.http(url, { method: 'GET', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8_000), redirect: 'follow' });
          status = r.status;
        } catch {
          status = 0;
        }
        if (status === 0 || status === 404 || status === 410 || status >= 500) broken.push({ url, status });
      }
    };
    await Promise.all(Array.from({ length: Math.min(5, urls.length) }, worker));
    return broken;
  }

  /** `npm audit` (a child process that needs the network): connected by the module's start(), none before. */
  private audit: NpmAudit | null = null;

  auditWith(audit: NpmAudit): void {
    this.audit = audit;
  }

  private async npmAudit(root: string): Promise<Finding[]> {
    return this.audit ? this.audit(root, this.deps.log) : [];
  }

  private async runFolder(target: string): Promise<{ findings: Finding[]; pages: number; files: number; rendered: boolean }> {
    const root = path.resolve(target);
    let stat;
    try {
      stat = await fs.stat(root);
    } catch {
      throw new DeskError('VALIDATION', `Не нашла адрес или папку: ${target}`);
    }
    if (!stat.isDirectory()) throw new DeskError('VALIDATION', 'Нужна папка с сайтом или кодом, либо адрес https://…');
    const findings: Finding[] = [];
    let pages = 0;
    let files = 0;

    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (files >= MAX_FILES) return;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) await walk(full);
          continue;
        }
        const ext = path.extname(entry.name).toLowerCase();
        const kind = ['.html', '.htm'].includes(ext) ? 'html' : ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'].includes(ext) ? 'js' : ext === '.php' ? 'php' : '';
        if (!kind || /\.min\./i.test(entry.name) || entry.name.endsWith('.d.ts')) continue;
        let text: string;
        try {
          const info = await fs.stat(full);
          if (info.size > (kind === 'html' ? MAX_PAGE_BYTES : MAX_CODE_BYTES)) continue;
          text = await fs.readFile(full, 'utf8');
        } catch {
          continue;
        }
        files += 1;
        const where = path.relative(root, full).replace(/\\/g, '/');
        if (kind === 'html') {
          pages += 1;
          // an error page (404.html, 500.html) is a service page: search rules (title, description, canonical, indexing) do not apply
          const servicePage = /^(?:404|50\d)\.html?$/i.test(entry.name);
          findings.push(...auditHtml(text, where, { https: true, host: '' }).filter((f) => !(servicePage && f.ruleId.startsWith('seo.'))));
        } else if (kind === 'php' && /\.test\./.test(entry.name)) {
          continue;
        } else if (!/\.(?:test|spec)\./.test(entry.name)) {
          findings.push(...auditCode(where, text, kind === 'php' ? 'php' : 'js'));
        }
      }
    };
    await walk(root);

    // a built site: robots.txt and a sitemap next to index.html
    const exists = async (name: string) => fs.stat(path.join(root, name)).then(() => true, () => false);
    // in a Vite/Next/Astro project robots.txt and the sitemap live in public/ (or static/) and are copied to the build
    const shipped = async (name: string) => (await exists(name)) || (await exists(path.join('public', name))) || (await exists(path.join('static', name)));
    if (await exists('index.html')) {
      if (!(await shipped('robots.txt'))) findings.push({ ruleId: 'seo.robotstxt.missing', where: '.', count: 1 });
      if (!(await shipped('sitemap.xml')) && !(await shipped('sitemap-index.xml'))) findings.push({ ruleId: 'seo.sitemap.missing', where: '.', count: 1 });
    }
    if (await exists('package.json')) {
      // npm workspaces keep one lock file in the root, so look upwards too
      let lockDir = '';
      for (let dir = root, up = 0; up < 5 && !lockDir; up++, dir = path.dirname(dir)) {
        for (const name of ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']) if (await fs.stat(path.join(dir, name)).then(() => true, () => false)) lockDir = dir;
        if (path.dirname(dir) === dir) break;
      }
      if (!lockDir) findings.push({ ruleId: 'dep.lock.missing', where: 'package.json', count: 1 });
      else if (await fs.stat(path.join(lockDir, 'package-lock.json')).then(() => true, () => false)) findings.push(...(await this.npmAudit(lockDir)));
    }
    if (files === 0) throw new DeskError('VALIDATION', 'В папке нет файлов .html, .js, .ts или .php для проверки');
    return { findings, pages, files, rendered: false };
  }

  /** A paragraph for the first letter, built from a finished check of a lead's site. */
  pitch(id: number, language: PitchLanguage) {
    const report = this.history().find((r) => r.id === id);
    if (!report) throw new DeskError('NOT_FOUND', 'Отчёт не найден');
    return buildPitch(report, language);
  }

  /** The report as Markdown on the Desktop. */
  async exportReport(id: number): Promise<{ path: string }> {
    const report = this.history().find((r) => r.id === id);
    if (!report) throw new DeskError('NOT_FOUND', 'Отчёт не найден');
    const byRule = new Map<string, Finding[]>();
    for (const f of report.findings) byRule.set(f.ruleId, [...(byRule.get(f.ruleId) ?? []), f]);
    const order = { high: 0, medium: 1, low: 2 } as const;
    const rules = [...byRule.keys()].map((rid) => RULE_BY_ID.get(rid)).filter((r): r is NonNullable<typeof r> => !!r).sort((a, b) => order[a.severity] - order[b.severity] || a.id.localeCompare(b.id));
    const lines: string[] = [
      `# Проверка качества: ${report.target}`,
      '',
      `Оценка: **${report.score} / 100** · серьёзных: ${report.counts.high} · средних: ${report.counts.medium} · мелких: ${report.counts.low}`,
      `Проверено: ${report.pages} стр., ${report.files} файлов${report.rendered ? ' · главная страница открыта в браузере' : ''} · ${report.finishedAt.slice(0, 16).replace('T', ' ')}`,
      '',
    ];
    if (report.change) {
      const c = report.change;
      const name = (rid: string) => RULE_BY_ID.get(rid)?.title ?? rid;
      const delta = report.score - c.previousScore;
      lines.push(`## Что изменилось с прошлой проверки (${c.previousAt.slice(0, 10)}, было ${c.previousScore})`, '', `Оценка: ${delta > 0 ? '+' : ''}${delta}`, '');
      if (c.fixed.length) lines.push('Исправлено:', ...c.fixed.map((rid) => `- ${name(rid)}`), '');
      if (c.added.length) lines.push('Появилось:', ...c.added.map((rid) => `- ${name(rid)}`), '');
      if (!c.fixed.length && !c.added.length) lines.push('Набор замечаний тот же.', '');
    }
    const label = { high: 'СЕРЬЁЗНО', medium: 'СРЕДНЕ', low: 'МЕЛКО' } as const;
    for (const rule of rules) {
      const items = byRule.get(rule.id)!;
      const total = items.reduce((n, f) => n + f.count, 0);
      lines.push(`## [${label[rule.severity]}] ${rule.title}`, '', `Встречается: ${total} раз(а)`, '');
      for (const f of items.slice(0, 8)) lines.push(`- ${f.where}${f.count > 1 ? ` (×${f.count})` : ''}${f.snippet ? `: \`${f.snippet}\`` : ''}`);
      if (items.length > 8) lines.push(`- … и ещё ${items.length - 8}`);
      lines.push('', `**Почему важно.** ${rule.why}`, '', `**Как исправить.** ${rule.fix}`);
      if (rule.example) lines.push('', '```', rule.example, '```');
      lines.push('', `Подробнее: ${rule.source}`, '');
    }
    if (rules.length === 0) lines.push('Замечаний нет.');
    const safe = report.target.replace(/^https?:\/\//i, '').replace(/[^a-z0-9а-яё._-]+/gi, '_').slice(0, 50);
    const file = path.join(homedir(), 'Desktop', `quality-${safe}-${report.finishedAt.slice(0, 10)}.md`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, lines.join('\n'), 'utf8');
    return { path: file };
  }
}

/**
 * The site's https certificate as any browser sees it: one TLS handshake to port 443, nothing else sent. Expired, under
 * three weeks left, or not valid for this address (self-signed, another domain, an incomplete chain).
 */
export function certFindings(host: string, where: string, now = Date.now()): Promise<Finding[]> {
  return new Promise((resolve) => {
    const out: Finding[] = [];
    const done = () => {
      sock.destroy();
      resolve(out);
    };
    const sock = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: 8000, lookup: publicLookup }, () => {
      const cert = sock.getPeerCertificate();
      const until = cert?.valid_to ? Date.parse(cert.valid_to) : NaN;
      if (Number.isFinite(until)) {
        const days = Math.floor((until - now) / 86_400_000);
        if (days < 0) out.push({ ruleId: 'sec.tls.expired', where, count: 1, snippet: `истёк ${cert.valid_to}` });
        else if (days < 21) out.push({ ruleId: 'sec.tls.expiring', where, count: 1, snippet: `осталось ${days} дн. (до ${cert.valid_to})` });
      }
      if (!sock.authorized && !out.some((f) => f.ruleId === 'sec.tls.expired')) out.push({ ruleId: 'sec.tls.invalid', where, count: 1, snippet: String(sock.authorizationError ?? '') });
      done();
    });
    sock.on('timeout', done);
    sock.on('error', done);
  });
}

export type NpmAudit = (root: string, log: Pick<Logger, 'warn'>) => Promise<Finding[]>;

/** `npm audit --json` for the production dependencies of a project. */
export const runNpmAudit: NpmAudit = (root, log) =>
  new Promise((resolve) => {
    execFile('npm', ['audit', '--json', '--omit=dev'], { cwd: root, timeout: 90_000, maxBuffer: 20 * 1024 * 1024, windowsHide: true, shell: true }, (_error, stdout) => {
      try {
        resolve(auditNpm(JSON.parse(stdout), 'package-lock.json'));
      } catch {
        log.warn('quality: npm audit gave no usable answer');
        resolve([]);
      }
    });
  });
