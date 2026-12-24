import type { RenderedPage } from '@main/core/context';
import type { Finding, Severity } from './contract';
import { partVersions, versionExposed } from '@shared/web-versions';
import { RULE_BY_ID } from './rules';

/** Pure checks: HTML text, response headers, source files. No network and no disk, so they are easy to test. */

type Attrs = Record<string, string>;

const SEVERITY_WEIGHT: Record<Severity, number> = { high: 12, medium: 5, low: 2 };

export function scoreOf(findings: Finding[]): { score: number; counts: Record<Severity, number> } {
  const counts: Record<Severity, number> = { high: 0, medium: 0, low: 0 };
  // one rule costs once, a little more when it repeats (a hundred console.log do not sink a site on their own)
  const perRule = new Map<string, number>();
  for (const f of findings) perRule.set(f.ruleId, (perRule.get(f.ruleId) ?? 0) + f.count);
  let lost = 0;
  for (const [id, total] of perRule) {
    const rule = RULE_BY_ID.get(id);
    if (!rule) continue;
    counts[rule.severity] += 1;
    lost += SEVERITY_WEIGHT[rule.severity] * Math.min(2, 1 + (total - 1) * 0.05);
  }
  return { score: Math.max(0, Math.round(100 - lost)), counts };
}

function add(out: Finding[], ruleId: string, where: string, count = 1, snippet?: string): void {
  if (count <= 0) return;
  out.push(snippet ? { ruleId, where, count, snippet: snippet.slice(0, 140) } : { ruleId, where, count });
}

function parseAttrs(src: string): Attrs {
  const attrs: Attrs = {};
  for (const m of src.matchAll(/([a-zA-Z_:][-\w:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
    attrs[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return attrs;
}

interface Tag {
  attrs: Attrs;
  raw: string;
}

/** Opening tags of one element (`<img ...>`), with their attributes. */
function tags(html: string, name: string): Tag[] {
  const out: Tag[] = [];
  for (const m of html.matchAll(new RegExp(`<${name}\\b([^>]*)>`, 'gi'))) out.push({ attrs: parseAttrs(m[1] ?? ''), raw: m[0] });
  return out;
}

/** Elements with content (`<a ...>text</a>`). */
function blocks(html: string, name: string): { attrs: Attrs; inner: string; raw: string }[] {
  const out: { attrs: Attrs; inner: string; raw: string }[] = [];
  for (const m of html.matchAll(new RegExp(`<${name}\\b([^>]*)>([\\s\\S]*?)</${name}>`, 'gi'))) out.push({ attrs: parseAttrs(m[1] ?? ''), inner: m[2] ?? '', raw: m[0] });
  return out;
}

const textOf = (inner: string): string => inner.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const metaContent = (metas: Tag[], key: string, attr: 'name' | 'property' = 'name'): string | undefined => metas.find((t) => (t.attrs[attr] ?? '').toLowerCase() === key)?.attrs['content'];

export interface HtmlContext {
  /** the page is served over https (mixed content, hsts) */
  https: boolean;
  /** host of the page (to tell own scripts from external ones) */
  host: string;
}

/** Checks one HTML page. Inline scripts are passed on to the code checks. */
export function auditHtml(html: string, where: string, ctx: HtmlContext = { https: true, host: '' }): Finding[] {
  const out: Finding[] = [];
  const clean = html.replace(/<!--[\s\S]*?-->/g, '');
  const body = clean.replace(/<script\b[\s\S]*?<\/script\b[^>]*>/gi, '').replace(/<style\b[\s\S]*?<\/style\b[^>]*>/gi, '');
  const metas = tags(clean, 'meta');
  const headMatch = /<head\b[\s\S]*?<\/head>/i.exec(clean);
  const head = headMatch?.[0] ?? '';

  // a page drawn by a script: the static HTML says little, so the content rules would be wrong
  const spa = /<div[^>]+id=["'](root|app|__next|__nuxt)["'][^>]*>\s*<\/div>/i.test(clean) || (textOf(body).length < 80 && tags(clean, 'script').some((s) => s.attrs['type'] === 'module'));
  if (spa) add(out, 'seo.spa', where);

  const title = textOf(blocks(clean, 'title')[0]?.inner ?? '');
  if (!title) add(out, 'seo.title.missing', where);
  else if (title.length < 15 || title.length > 65) add(out, 'seo.title.length', where, 1, `${title.length} знаков: ${title}`);

  const desc = (metaContent(metas, 'description') ?? '').trim();
  if (!desc) add(out, 'seo.desc.missing', where);
  else if (desc.length < 70 || desc.length > 170) add(out, 'seo.desc.length', where, 1, `${desc.length} знаков`);

  const robots = (metaContent(metas, 'robots') ?? '').toLowerCase();
  if (robots.includes('noindex')) add(out, 'seo.robots.noindex', where, 1, robots);

  if (!/<html\b[^>]*\slang\s*=/i.test(clean)) add(out, 'seo.lang.missing', where);

  const viewport = metaContent(metas, 'viewport');
  if (viewport === undefined) add(out, 'seo.viewport.missing', where);
  else if (/user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0)?\b/i.test(viewport)) add(out, 'a11y.zoom.disabled', where, 1, viewport);

  if (!tags(clean, 'link').some((t) => (t.attrs['rel'] ?? '').toLowerCase().split(/\s+/).includes('canonical'))) add(out, 'seo.canonical.missing', where);
  if (!tags(clean, 'link').some((t) => /\bicon\b/i.test(t.attrs['rel'] ?? ''))) add(out, 'seo.favicon.missing', where);

  const missingOg = ['og:title', 'og:image'].filter((k) => !metaContent(metas, k, 'property'));
  if (missingOg.length) add(out, 'seo.og.missing', where, 1, `нет: ${missingOg.join(', ')}`);

  const ld = blocks(clean, 'script').filter((s) => (s.attrs['type'] ?? '').toLowerCase() === 'application/ld+json');
  if (ld.length === 0) add(out, 'seo.jsonld.missing', where);
  let badLd = 0;
  for (const s of ld) {
    try {
      JSON.parse(s.inner);
    } catch {
      badLd += 1;
    }
  }
  add(out, 'seo.jsonld.invalid', where, badLd);

  if (!spa) {
    const h1 = (body.match(/<h1\b/gi) ?? []).length;
    if (h1 === 0) add(out, 'seo.h1.missing', where);
    else if (h1 > 1) add(out, 'seo.h1.multiple', where, h1);
    const levels = [...body.matchAll(/<h([1-6])\b/gi)].map((m) => Number(m[1]));
    for (let i = 1; i < levels.length; i++) {
      if (levels[i]! > levels[i - 1]! + 1) {
        add(out, 'seo.heading.skip', where, 1, `h${levels[i - 1]} → h${levels[i]}`);
        break;
      }
    }
  }

  const imgs = tags(body, 'img');
  add(out, 'seo.img.alt', where, imgs.filter((t) => !('alt' in t.attrs)).length);
  add(out, 'perf.img.dims', where, imgs.filter((t) => !t.attrs['width'] || !t.attrs['height']).length);
  const eager = imgs.filter((t) => (t.attrs['loading'] ?? '').toLowerCase() !== 'lazy').length;
  if (imgs.length >= 6 && eager >= 6) add(out, 'perf.img.lazy', where, eager - 1);

  const anchors = blocks(body, 'a').filter((a) => 'href' in a.attrs);
  add(out, 'seo.link.empty', where, anchors.filter((a) => !textOf(a.inner) && !a.attrs['aria-label'] && !a.attrs['title'] && !/<img\b[^>]*\balt\s*=\s*["'][^"']+/i.test(a.inner) && !/<svg\b[\s\S]*<title/i.test(a.inner)).length);
  add(out, 'sec.blank.noopener', where, tags(body, 'a').filter((t) => (t.attrs['target'] ?? '').toLowerCase() === '_blank' && !/noopener|noreferrer/i.test(t.attrs['rel'] ?? '')).length);

  const buttons = blocks(body, 'button');
  add(out, 'a11y.button.name', where, buttons.filter((b) => !textOf(b.inner) && !b.attrs['aria-label'] && !b.attrs['aria-labelledby'] && !b.attrs['title'] && !/<img\b[^>]*\balt\s*=\s*["'][^"']+/i.test(b.inner)).length);

  const labelFor = new Set(tags(body, 'label').map((l) => l.attrs['for']).filter((v): v is string => !!v));
  const labelBlocks = blocks(body, 'label').map((l) => l.raw);
  const unlabeled = tags(body, 'input').filter((t) => {
    const type = (t.attrs['type'] ?? 'text').toLowerCase();
    if (['hidden', 'submit', 'button', 'image', 'reset'].includes(type)) return false;
    if (t.attrs['aria-label'] || t.attrs['aria-labelledby'] || t.attrs['title']) return false;
    if (t.attrs['id'] && labelFor.has(t.attrs['id'])) return false;
    return !labelBlocks.some((b) => b.includes(t.raw));
  });
  add(out, 'a11y.input.label', where, unlabeled.length);

  const seen = new Map<string, number>();
  for (const m of body.matchAll(/<[a-z][\w-]*\b[^>]*?\sid\s*=\s*["']([^"']+)["']/gi)) seen.set(m[1]!, (seen.get(m[1]!) ?? 0) + 1);
  add(out, 'a11y.dup.id', where, [...seen.values()].filter((n) => n > 1).length, [...seen].filter(([, n]) => n > 1).map(([id]) => id).slice(0, 5).join(', '));

  const scripts = tags(clean, 'script');
  const external = scripts.filter((s) => {
    const src = s.attrs['src'] ?? '';
    if (!/^(https?:)?\/\//i.test(src)) return false;
    try {
      return new URL(src.startsWith('//') ? `https:${src}` : src).hostname !== ctx.host;
    } catch {
      return true;
    }
  });
  add(out, 'sec.sri.missing', where, external.filter((s) => !s.attrs['integrity']).length);
  const headScripts = tags(head, 'script');
  add(out, 'perf.script.blocking', where, headScripts.filter((s) => s.attrs['src'] && !('defer' in s.attrs) && !('async' in s.attrs) && (s.attrs['type'] ?? '').toLowerCase() !== 'module').length);

  if (ctx.https) {
    const mixed: string[] = [];
    const check = (list: Tag[], attr: string) => {
      for (const t of list) {
        const v = t.attrs[attr] ?? '';
        if (/^http:\/\//i.test(v) && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(v)) mixed.push(v);
      }
    };
    check(tags(clean, 'script'), 'src');
    check(tags(clean, 'img'), 'src');
    check(tags(clean, 'iframe'), 'src');
    check(tags(clean, 'source'), 'src');
    check(tags(clean, 'link').filter((t) => /stylesheet|preload|icon/i.test(t.attrs['rel'] ?? '')), 'href');
    add(out, 'sec.mixed', where, mixed.length, mixed[0]);
    // old software the page shows (no probing)
    for (const v of partVersions(clean)) {
      if (!v.outdated) continue;
      add(out, v.part === 'WordPress' ? 'sec.cms.outdated' : 'sec.lib.vulnerable', where, 1, `${v.part} ${v.version}: ${v.why ?? ''}`);
    }
    if (versionExposed(clean)) add(out, 'sec.version.exposed', where);
  }
  const insecureForm = tags(clean, 'form').filter((t) => /^http:\/\//i.test(t.attrs['action'] ?? '') && !/^http:\/\/(localhost|127\.0\.0\.1)/i.test(t.attrs['action'] ?? ''));
  add(out, 'sec.form.http', where, insecureForm.length, insecureForm[0]?.attrs['action']);

  if (html.length > 200_000) add(out, 'perf.html.size', where, 1, `${Math.round(html.length / 1024)} КБ`);

  for (const s of blocks(clean, 'script')) {
    const type = (s.attrs['type'] ?? '').toLowerCase();
    if (s.attrs['src'] || (type && !['text/javascript', 'module', 'application/javascript'].includes(type))) continue;
    if (s.inner.trim()) out.push(...auditCode(`${where} (inline)`, s.inner, 'js'));
  }
  return out;
}

/** Checks the response headers of a page (names are lower case). */
export function auditHeaders(headers: Record<string, string>, where: string, https: boolean, size: number): Finding[] {
  const out: Finding[] = [];
  const csp = headers['content-security-policy'] ?? '';
  if (!csp) add(out, 'sec.csp.missing', where);
  if (https && !headers['strict-transport-security']) add(out, 'sec.hsts.missing', where);
  if (!/nosniff/i.test(headers['x-content-type-options'] ?? '')) add(out, 'sec.xcto.missing', where);
  if (!/frame-ancestors/i.test(csp) && !headers['x-frame-options']) add(out, 'sec.frame.missing', where);
  if (!headers['referrer-policy']) add(out, 'sec.referrer.missing', where);
  if (!headers['permissions-policy']) add(out, 'sec.permissions.missing', where);
  if (/noindex/i.test(headers['x-robots-tag'] ?? '')) add(out, 'seo.robots.noindex', where, 1, 'X-Robots-Tag');
  if (!headers['content-encoding'] && size > 1400) add(out, 'perf.compress', where);
  return out;
}

const SECRET_PATTERNS: RegExp[] = [
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
  /\bsk_live_[0-9a-zA-Z]{16,}/,
  /\bghp_[0-9A-Za-z]{30,}/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}/,
  // a name that suggests a secret and a long value mixing letters and digits (model names like `Token` have no digits)
  /(?:api[_-]?key|secret|passwd|password|token)["']?\s*[:=]\s*["'](?=[A-Za-z0-9_\-/+=]*\d)(?=[A-Za-z0-9_\-/+=]*[A-Za-z])[A-Za-z0-9_\-/+=]{16,}["']/i,
];

const mask = (s: string): string => `${s.slice(0, 6)}…`;

/** Checks a source file: JavaScript/TypeScript (`js`) or PHP (`php`). */
export function auditCode(where: string, text: string, kind: 'js' | 'php'): Finding[] {
  const out: Finding[] = [];
  // comments out (a `//` only counts as a comment after whitespace, so addresses like http://… stay)
  const src = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

  for (const re of SECRET_PATTERNS) {
    const m = re.exec(src);
    if (m) {
      add(out, 'code.secret', where, 1, mask(m[0]));
      break;
    }
  }
  const httpUrls = src.match(/['"`]http:\/\/(?!localhost|127\.0\.0\.1|0\.0\.0\.0|www\.w3\.org|schemas\.|json-schema|example\.)[^'"`\s]+/g) ?? [];
  add(out, 'code.http.url', where, httpUrls.length, httpUrls[0]?.slice(1));

  if (kind === 'js') {
    add(out, 'code.eval', where, (src.match(/(^|[^.\w$])eval\s*\(/g) ?? []).length);
    add(out, 'code.newfunction', where, (src.match(/\bnew\s+Function\s*\(/g) ?? []).length);
    let inner = 0;
    let first: string | undefined;
    for (const m of src.matchAll(/\.(?:innerHTML|outerHTML)\s*\+?=\s*([^;\n]+)/g)) {
      const rhs = (m[1] ?? '').trim();
      const plainLiteral = /^(['"`])[^'"`$]*\1,?$/.test(rhs) && !rhs.includes('${');
      if (plainLiteral) continue;
      inner += 1;
      first ??= m[0];
    }
    add(out, 'code.innerhtml', where, inner, first);
    add(out, 'code.react.dangerous', where, (src.match(/dangerouslySetInnerHTML/g) ?? []).length);
    add(out, 'code.docwrite', where, (src.match(/document\.write(?:ln)?\s*\(/g) ?? []).length);
    add(out, 'code.console', where, (src.match(/console\.(?:log|debug)\s*\(/g) ?? []).length);
  } else {
    add(out, 'php.eval', where, (src.match(/(^|[^.\w$>])eval\s*\(/g) ?? []).length);
    add(out, 'php.unserialize', where, (src.match(/(^|[^.\w$>])unserialize\s*\(/g) ?? []).length);
    add(out, 'php.weakhash', where, (src.match(/\b(?:md5|sha1)\s*\(\s*\$?\w*pass/gi) ?? []).length);

    // output of raw request data (a value only compared with something does not count)
    let raw = 0;
    let rawSnippet: string | undefined;
    for (const m of src.matchAll(/\b(?:echo|print)\b[^;]*;/g)) {
      const stmt = m[0];
      const noCompare = stmt.replace(/\$_(?:GET|POST|REQUEST|COOKIE)\[[^\]]*\]\s*[!=]==?\s*['"\w]+/g, '');
      if (/\$_(?:GET|POST|REQUEST|COOKIE|SERVER)\b/.test(noCompare) && !/esc_(?:html|attr|url|js|textarea)|htmlspecialchars|htmlentities|absint|intval|wp_kses|sanitize_/.test(noCompare)) {
        raw += 1;
        rawSnippet ??= stmt.replace(/\s+/g, ' ');
      }
    }
    add(out, 'php.echo.unescaped', where, raw, rawSnippet);
    add(out, 'php.meta.unescaped', where, (src.match(/\becho\s+(?:get_post_meta|get_field|get_option|get_term_meta|get_user_meta)\s*\(/g) ?? []).length);

    const sql = (src.match(/\$wpdb->(?:query|get_results|get_row|get_var|get_col)\s*\(\s*"[^"]*\$[a-zA-Z_]/g) ?? []).length + (src.match(/mysqli_query\s*\([^,]+,\s*"[^"]*\$[a-zA-Z_]/g) ?? []).length;
    add(out, 'php.sql.concat', where, sql);
    if (/\$_POST\s*\[/.test(src) && !/wp_verify_nonce|check_admin_referer|check_ajax_referer|wp_nonce_field/.test(src)) add(out, 'php.nonce.missing', where);
  }
  return out;
}

/** Measurements of a real browser (see `renderPage`) turned into findings. */
export function auditRendered(page: RenderedPage, where: string): Finding[] {
  const out: Finding[] = [];
  add(out, 'run.console', where, page.consoleErrors.length, page.consoleErrors[0]);
  add(out, 'run.requests', where, page.failedRequests.length, page.failedRequests.slice(0, 3).map((f) => `${f.status || 'нет ответа'} ${f.url.slice(0, 70)}`).join(' · '));
  if (page.lcpMs !== null && page.lcpMs > 2500) add(out, 'run.lcp', where, 1, `${(page.lcpMs / 1000).toFixed(1)} с`);
  if (page.cls > 0.1) add(out, 'run.cls', where, 1, String(page.cls));
  if (page.transferBytes > 3 * 1024 * 1024) add(out, 'run.weight', where, 1, `${(page.transferBytes / 1024 / 1024).toFixed(1)} МБ, запросов: ${page.requestCount}`);
  if (page.mobile.overflowX) add(out, 'run.mobile.overflow', where);
  add(out, 'run.tap.small', where, page.mobile.smallTargets);
  const m = page.mobile;
  if (m.stretched?.count) add(out, 'run.mobile.img.stretched', where, m.stretched.count, m.stretched.example);
  if (m.lowRes?.count) add(out, 'run.mobile.img.lowres', where, m.lowRes.count, m.lowRes.example);
  if ((m.smallText ?? 0) >= 5) add(out, 'run.mobile.text.small', where, m.smallText ?? 0);
  if (m.scroll && m.scroll.frames >= 20) {
    const share = m.scroll.slow / m.scroll.frames;
    if (share > 0.15 || m.scroll.worstMs > 400) add(out, 'run.mobile.jank', where, 1, `${Math.round(share * 100)}% кадров дольше 50 мс, худший ${m.scroll.worstMs} мс`);
  }
  if ((m.longTasksMs ?? 0) > 600) add(out, 'run.mobile.blocking', where, 1, `${m.longTasksMs} мс`);
  if (m.heavyFixed?.count) add(out, 'run.mobile.fixed.heavy', where, m.heavyFixed.count, m.heavyFixed.example);
  add(out, 'run.img.broken', where, page.images.broken);
  add(out, 'run.img.oversized', where, page.images.oversized);
  if (page.domNodes > 1500) add(out, 'perf.dom.size', where, 1, `${page.domNodes} элементов`);
  return out;
}

/** Cookie flags from the `Set-Cookie` headers of a response. */
export function auditCookies(setCookies: string[], where: string, https: boolean): Finding[] {
  const bad: string[] = [];
  for (const raw of setCookies) {
    const name = raw.split('=')[0]?.trim() ?? '?';
    const low = raw.toLowerCase();
    const needsHttpOnly = /sess|token|auth|jwt|sid|login/i.test(name);
    if ((https && !/;\s*secure/.test(low)) || !/;\s*samesite=/.test(low) || (needsHttpOnly && !/;\s*httponly/.test(low))) bad.push(name);
  }
  const out: Finding[] = [];
  add(out, 'sec.cookie.flags', where, bad.length, bad.slice(0, 4).join(', '));
  return out;
}

/** The answer of `npm audit --json` turned into findings: one per severity, with the package names. */
export function auditNpm(json: unknown, where: string): Finding[] {
  const vulns = (json as { vulnerabilities?: Record<string, { severity?: string }> } | null)?.vulnerabilities;
  if (!vulns) return [];
  const bySeverity: Record<string, string[]> = {};
  for (const [name, v] of Object.entries(vulns)) (bySeverity[v.severity ?? 'low'] ??= []).push(name);
  const out: Finding[] = [];
  for (const [severity, ruleId] of [['critical', 'dep.critical'], ['high', 'dep.high'], ['moderate', 'dep.moderate'], ['low', 'dep.low']] as const) {
    const names = bySeverity[severity] ?? [];
    add(out, ruleId, where, names.length, names.slice(0, 6).join(', '));
  }
  return out;
}
