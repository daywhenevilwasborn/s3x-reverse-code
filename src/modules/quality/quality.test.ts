import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import type { RenderedPage } from '@main/core/context';
import { auditCode, auditCookies, auditHeaders, auditHtml, auditNpm, auditRendered, scoreOf } from './audit';
import { qualityContract } from './contract';
import { crossPage, pageMeta, psiFindings, sitemapLocs, sitemapProblems } from './crawl';
import { RULES, RULE_BY_ID } from './rules';

const ids = (list: { ruleId: string }[]) => new Set(list.map((f) => f.ruleId));

const GOOD = `<!doctype html><html lang="pl"><head><meta charset="utf-8">
<title>Barbershop SHEAR we Wrocławiu — rezerwacja online</title>
<meta name="description" content="Prywatny barber w hotelu: strzyżenie, broda, rezerwacja online w dwa stuknięcia. Wrocław, centrum, kilka kroków od Rynku.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="https://example.com/"><link rel="icon" href="/f.svg">
<meta property="og:title" content="SHEAR"><meta property="og:image" content="https://example.com/og.jpg">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"LocalBusiness","name":"SHEAR"}</script>
<script src="app.js" defer></script></head>
<body><h1>SHEAR</h1><h2>Usługi</h2>
<img src="a.jpg" alt="Salon" width="800" height="600">
<label for="e">E-mail</label><input id="e" type="email">
<a href="https://x.pl" target="_blank" rel="noopener noreferrer">Link</a>
<button>Zarezerwuj</button></body></html>`;

describe('quality: knowledge base', () => {
  it('has a complete entry for every rule', () => {
    expect(RULES.length).toBeGreaterThan(40);
    expect(new Set(RULES.map((r) => r.id)).size).toBe(RULES.length);
    for (const rule of RULES) {
      expect(rule.title.length).toBeGreaterThan(5);
      expect(rule.why.length).toBeGreaterThan(20);
      expect(rule.fix.length).toBeGreaterThan(10);
      expect(rule.source).toMatch(/^https:\/\//);
    }
  });

  it('only reports rules that exist', () => {
    const found = [...auditHtml('<html><body><img src=x></body></html>', 'p'), ...auditCode('f.js', 'eval("x")', 'js'), ...auditHeaders({}, 'p', true, 5000)];
    for (const f of found) expect(RULE_BY_ID.has(f.ruleId), f.ruleId).toBe(true);
  });
});

describe('quality: HTML checks', () => {
  it('passes a well made page without serious findings', () => {
    const found = ids(auditHtml(GOOD, 'p', { https: true, host: 'example.com' }));
    expect([...found].filter((id) => !['perf.img.lazy'].includes(id))).toEqual([]);
  });

  it('finds the classic SEO and accessibility gaps', () => {
    const bad = `<html><head><script src="x.js"></script><meta name="viewport" content="width=device-width, user-scalable=no"><meta name="robots" content="noindex"></head>
<body><h1>A</h1><h1>B</h1><h4>C</h4><img src="a.jpg"><a href="/x"></a><a href="https://e.com" target="_blank">e</a><button></button><input type="text"><div id="d"></div><div id="d"></div>
<form action="http://evil.example/post"></form></body></html>`;
    const found = ids(auditHtml(bad, 'p', { https: true, host: 'example.com' }));
    for (const id of ['seo.title.missing', 'seo.desc.missing', 'seo.lang.missing', 'seo.canonical.missing', 'seo.og.missing', 'seo.robots.noindex', 'a11y.zoom.disabled', 'seo.h1.multiple', 'seo.heading.skip', 'seo.img.alt', 'seo.link.empty', 'sec.blank.noopener', 'a11y.button.name', 'a11y.input.label', 'a11y.dup.id', 'sec.form.http', 'perf.script.blocking', 'perf.img.dims']) expect(found.has(id), id).toBe(true);
  });

  it('reports mixed content only on https pages and bad JSON-LD', () => {
    const page = '<html lang="pl"><head><title>Strona testowa do sprawdzenia</title><script type="application/ld+json">{bad</script></head><body><img src="http://cdn.example.com/a.jpg" alt="a"></body></html>';
    expect(ids(auditHtml(page, 'p', { https: true, host: 'x.pl' })).has('sec.mixed')).toBe(true);
    expect(ids(auditHtml(page, 'p', { https: false, host: 'x.pl' })).has('sec.mixed')).toBe(false);
    expect(ids(auditHtml(page, 'p', { https: true, host: 'x.pl' })).has('seo.jsonld.invalid')).toBe(true);
  });

  it('flags a page drawn by a script instead of blaming it for a missing h1', () => {
    const spa = '<html lang="en"><head><title>Veilcast — Cast in Fog, new collection</title><script type="module" src="/a.js"></script></head><body><div id="root"></div></body></html>';
    const found = ids(auditHtml(spa, 'p'));
    expect(found.has('seo.spa')).toBe(true);
    expect(found.has('seo.h1.missing')).toBe(false);
  });

  it('checks external scripts for integrity and ignores own ones', () => {
    const page = '<html lang="en"><head><title>Page with external scripts for testing</title><script src="https://cdn.example.com/a.js" defer></script><script src="https://x.pl/own.js" defer></script></head><body></body></html>';
    const f = auditHtml(page, 'p', { https: true, host: 'x.pl' }).find((x) => x.ruleId === 'sec.sri.missing');
    expect(f?.count).toBe(1);
  });
});

describe('quality: headers', () => {
  it('asks for the security headers and compression', () => {
    expect(ids(auditHeaders({}, 'p', true, 50_000))).toEqual(new Set(['sec.csp.missing', 'sec.hsts.missing', 'sec.xcto.missing', 'sec.frame.missing', 'sec.referrer.missing', 'sec.permissions.missing', 'perf.compress']));
    const ok = { 'content-security-policy': "default-src 'self'; frame-ancestors 'self'", 'strict-transport-security': 'max-age=1', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'permissions-policy': 'camera=()', 'content-encoding': 'br' };
    expect(auditHeaders(ok, 'p', true, 50_000)).toEqual([]);
  });
});

describe('quality: code checks', () => {
  it('finds dangerous JavaScript and leaves safe code alone', () => {
    const bad = `eval(x); new Function('a', 'return a'); el.innerHTML = userText; document.write('a'); const k = "AKIAABCDEFGHIJKLMNOP"; fetch('http://api.example.org/x'); console.log(1)`;
    const found = ids(auditCode('a.js', bad, 'js'));
    for (const id of ['code.eval', 'code.newfunction', 'code.innerhtml', 'code.docwrite', 'code.secret', 'code.http.url', 'code.console']) expect(found.has(id), id).toBe(true);
    expect(auditCode('c.ts', `const Token: 'VerificationTokenCreateInput' = 1; const secret = 'abcdefghijklmnopqrstuvwxyz'`, 'js')).toEqual([]);
    const safe = `el.textContent = t; el.innerHTML = ''; el.innerHTML = '<b>fixed</b>'; page.eval('x'); // eval(x)`;
    expect(auditCode('b.js', safe, 'js')).toEqual([]);
  });

  it('finds PHP and WordPress holes', () => {
    const bad = `<?php echo $_GET['q']; echo get_post_meta($id,'x',true); $wpdb->query("DELETE FROM t WHERE id = $id"); unserialize($_COOKIE['a']); $h = md5($password); if ($_POST['a']) { }`;
    const found = ids(auditCode('t.php', bad, 'php'));
    for (const id of ['php.echo.unescaped', 'php.meta.unescaped', 'php.sql.concat', 'php.unserialize', 'php.weakhash', 'php.nonce.missing']) expect(found.has(id), id).toBe(true);
  });

  it('accepts escaped output, prepared queries and compared values', () => {
    const good = `<?php echo esc_html( $_GET['q'] ?? '' ); echo esc_html( get_post_meta($id,'x',true) ); $wpdb->query( $wpdb->prepare( "DELETE FROM t WHERE id = %d", $id ) );
      if (isset($_GET['sent'])) echo $_GET['sent'] === '1' ? 'ok' : 'no'; if ( wp_verify_nonce($_POST['n'], 'a') ) { $x = $_POST['y']; }`;
    expect(auditCode('t.php', good, 'php')).toEqual([]);
  });
});

describe('quality: score', () => {
  it('is 100 for a clean result and falls with serious findings', () => {
    expect(scoreOf([]).score).toBe(100);
    const high = scoreOf([{ ruleId: 'code.eval', where: 'a', count: 1 }]);
    const low = scoreOf([{ ruleId: 'code.console', where: 'a', count: 1 }]);
    expect(high.score).toBeLessThan(low.score);
    expect(high.counts.high).toBe(1);
    expect(scoreOf(Array.from({ length: 200 }, () => ({ ruleId: 'code.console', where: 'a', count: 5 }))).score).toBeGreaterThan(90);
  });
});

describe('quality: service', () => {
  let app: TestApp;
  let dir = '';
  afterEach(() => {
    app?.close?.();
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  it('checks a folder: pages, code and the missing robots.txt', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'q-'));
    writeFileSync(path.join(dir, 'index.html'), GOOD);
    mkdirSync(path.join(dir, 'node_modules'));
    writeFileSync(path.join(dir, 'node_modules', 'x.js'), 'eval(1)');
    writeFileSync(path.join(dir, 'main.js'), 'eval(userInput)');
    app = createTestApp({ modules: ['quality'] });
    const quality = app.client(qualityContract);
    const report = await quality.run({ target: dir });
    expect(report.kind).toBe('folder');
    expect(report.pages).toBe(1);
    expect(report.files).toBe(2);
    expect(ids(report.findings).has('code.eval')).toBe(true);
    expect(ids(report.findings).has('seo.robotstxt.missing')).toBe(true);
    expect(report.findings.some((f) => f.where.includes('node_modules'))).toBe(false);
    expect((await quality.history())[0]?.id).toBe(report.id);
  });

  it('robots.txt and the sitemap in public/ count, and a 404.html is not judged as a page for search', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'q-'));
    writeFileSync(path.join(dir, 'index.html'), GOOD);
    writeFileSync(path.join(dir, '404.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Not found</title></head><body>Not found</body></html>');
    mkdirSync(path.join(dir, 'public'));
    writeFileSync(path.join(dir, 'public', 'robots.txt'), 'User-agent: *\nAllow: /');
    writeFileSync(path.join(dir, 'public', 'sitemap.xml'), '<urlset></urlset>');
    app = createTestApp({ modules: ['quality'] });
    const report = await app.client(qualityContract).run({ target: dir });
    expect(ids(report.findings).has('seo.robotstxt.missing')).toBe(false);
    expect(ids(report.findings).has('seo.sitemap.missing')).toBe(false);
    expect(report.findings.some((f) => f.where === '404.html' && f.ruleId.startsWith('seo.'))).toBe(false);
  });

  it('checks a web address through the http layer', async () => {
    app = createTestApp({ modules: ['quality'] });
    app.http.handler = (url) => {
      if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nSitemap: https://example.com/sitemap.xml', { headers: { 'content-type': 'text/plain' } });
      if (url.endsWith('/sitemap.xml')) return new Response('<?xml version="1.0"?><urlset></urlset>', { headers: { 'content-type': 'application/xml' } });
      return new Response(GOOD, { headers: { 'content-type': 'text/html' } });
    };
    const quality = app.client(qualityContract);
    const report = await quality.run({ target: 'https://example.com/' });
    expect(report.kind).toBe('url');
    expect(ids(report.findings).has('sec.csp.missing')).toBe(true);
    expect(ids(report.findings).has('seo.robotstxt.missing')).toBe(false);
    expect(ids(report.findings).has('seo.sitemap.missing')).toBe(false);
  });

  it('refuses something that is neither an address nor a folder', async () => {
    app = createTestApp({ modules: ['quality'] });
    await expect(app.client(qualityContract).run({ target: 'D:/no/such/folder/for/sure' })).rejects.toThrow();
  });
});


const PAGE_OK: RenderedPage = {
  html: '<html lang="en"><head><title>A page that was drawn by a script in a browser</title></head><body><h1>Hello</h1></body></html>',
  finalUrl: 'https://example.com/',
  consoleErrors: [],
  failedRequests: [],
  requestCount: 12,
  transferBytes: 400_000,
  lcpMs: 900,
  cls: 0.01,
  domNodes: 300,
  images: { total: 3, broken: 0, oversized: 0 },
  mobile: { overflowX: false, smallTargets: 0 },
};

describe('quality: measurements of a real browser', () => {
  it('finds nothing in a fast, clean page', () => {
    expect(auditRendered(PAGE_OK, 'p')).toEqual([]);
  });

  it('reports errors, failed files, slow paint, shifts, weight, phone overflow and bad images', () => {
    const bad: RenderedPage = { ...PAGE_OK, consoleErrors: ['Uncaught TypeError: x is undefined'], failedRequests: [{ url: 'https://example.com/a.png', status: 404 }], lcpMs: 4200, cls: 0.31, transferBytes: 9 * 1024 * 1024, domNodes: 4000, images: { total: 5, broken: 2, oversized: 1 }, mobile: { overflowX: true, smallTargets: 3 } };
    const found = ids(auditRendered(bad, 'p'));
    for (const id of ['run.console', 'run.requests', 'run.lcp', 'run.cls', 'run.weight', 'perf.dom.size', 'run.img.broken', 'run.img.oversized', 'run.mobile.overflow', 'run.tap.small']) expect(found.has(id), id).toBe(true);
  });

  it('catches what an iPhone visitor runs into: stretched or blocky photos, stutter, heavy fixed layers, tiny text', () => {
    const phone: RenderedPage = {
      ...PAGE_OK,
      mobile: {
        overflowX: false,
        smallTargets: 0,
        stretched: { count: 2, example: 'detail-corset.jpg' },
        lowRes: { count: 1, example: 'look1.jpg (300 px на 343 px экрана)' },
        smallText: 9,
        scroll: { frames: 200, slow: 60, worstMs: 220 },
        longTasksMs: 1400,
        heavyFixed: { count: 1, example: 'canvas.veil-canvas' },
      },
    };
    const got = ids(auditRendered(phone, 'p'));
    for (const id of ['run.mobile.img.stretched', 'run.mobile.img.lowres', 'run.mobile.text.small', 'run.mobile.jank', 'run.mobile.blocking', 'run.mobile.fixed.heavy']) expect(got.has(id), id).toBe(true);
    // a smooth phone page with a couple of small captions stays clean
    const calm: RenderedPage = { ...PAGE_OK, mobile: { overflowX: false, smallTargets: 0, stretched: { count: 0, example: '' }, lowRes: { count: 0, example: '' }, smallText: 3, scroll: { frames: 200, slow: 4, worstMs: 90 }, longTasksMs: 120, heavyFixed: { count: 0, example: '' } } };
    expect(auditRendered(calm, 'p')).toEqual([]);
  });

  it('flags cookies without protection and accepts good ones', () => {
    expect(ids(auditCookies(['session=abc; Path=/'], 'p', true)).has('sec.cookie.flags')).toBe(true);
    expect(auditCookies(['session=abc; Secure; HttpOnly; SameSite=Lax; Path=/', 'theme=dark; Secure; SameSite=Lax'], 'p', true)).toEqual([]);
  });

  it('turns an npm audit answer into findings by severity', () => {
    const json = { vulnerabilities: { lodash: { severity: 'high' }, minimist: { severity: 'critical' }, debug: { severity: 'low' } } };
    const found = auditNpm(json, 'package-lock.json');
    expect(ids(found)).toEqual(new Set(['dep.critical', 'dep.high', 'dep.low']));
    expect(auditNpm({}, 'x')).toEqual([]);
    expect(auditNpm(null, 'x')).toEqual([]);
  });
});

describe('quality: a page checked in a browser through the service', () => {
  let app: TestApp;
  afterEach(() => app?.close?.());

  it('judges a script-drawn page by what it drew, measures it and finds broken links', async () => {
    app = createTestApp({ modules: ['quality'] });
    const spaShell = '<html lang="en"><head><title>Veilcast — Cast in Fog, new collection</title><script type="module" src="/a.js"></script></head><body><div id="root"></div></body></html>';
    app.http.handler = (url, init) => {
      if (url.endsWith('/robots.txt')) return new Response('Sitemap: https://example.com/sitemap.xml', { headers: { 'content-type': 'text/plain' } });
      if (url.endsWith('/sitemap.xml')) return new Response('<?xml version="1.0"?><urlset></urlset>');
      if (url.endsWith('/gone')) return new Response('nope', { status: 404 });
      if (url.endsWith('/fine')) return new Response('ok', { status: init?.method === 'HEAD' ? 200 : 200 });
      return new Response(spaShell, { headers: { 'content-type': 'text/html', 'set-cookie': 'sid=1; Path=/' } });
    };
    // the browser sees an h1 missing and two links
    (app.platform as unknown as { renderPage: (url: string) => Promise<RenderedPage> }).renderPage = async () => ({
      ...PAGE_OK,
      html: '<html lang="en"><head><title>Veilcast — Cast in Fog, new collection</title></head><body><a href="/gone">a</a><a href="/fine">b</a><img src="x.jpg" alt="x"></body></html>',
      lcpMs: 3000,
    });
    const report = await app.client(qualityContract).run({ target: 'https://example.com/' });
    const found = ids(report.findings);
    expect(report.rendered).toBe(true);
    expect(found.has('seo.spa')).toBe(true);
    expect(found.has('seo.h1.missing')).toBe(true);
    expect(found.has('run.lcp')).toBe(true);
    expect(found.has('seo.link.broken')).toBe(true);
    expect(found.has('sec.cookie.flags')).toBe(true);
  });

  it('falls back to the plain HTML when the browser check is not available', async () => {
    app = createTestApp({ modules: ['quality'] });
    app.http.handler = () => new Response(GOOD, { headers: { 'content-type': 'text/html' } });
    const report = await app.client(qualityContract).run({ target: 'https://example.com/' });
    expect(report.rendered).toBe(false);
  });
});

describe('quality: history, comparison and live checks', () => {
  let app: TestApp;
  afterEach(() => app?.close?.());

  const page = (extra = '') => `<!doctype html><html lang="pl"><head><title>Strona testowa do sprawdzenia, wersja pierwsza</title>${extra}</head><body><h1>Test</h1></body></html>`;

  it('keeps the history in the database and compares a check with the one before it', async () => {
    app = createTestApp({ modules: ['quality'] });
    let html = page();
    app.http.handler = (url) => (url.endsWith('/robots.txt') || url.endsWith('/sitemap.xml') ? new Response('', { status: 404 }) : new Response(html, { headers: { 'content-type': 'text/html' } }));
    const quality = app.client(qualityContract);
    const first = await quality.run({ target: 'https://example.com/' });
    expect(first.change).toBeNull();
    html = page('<meta name="description" content="Prywatny barber w hotelu: strzyżenie, broda, rezerwacja online w dwa stuknięcia. Wrocław, centrum.">');
    const second = await quality.run({ target: 'https://example.com' });
    expect(second.change?.previousId).toBe(first.id);
    expect(second.change?.fixed).toContain('seo.desc.missing');
    expect(second.score).toBeGreaterThan(first.score);
    const history = await quality.history();
    expect(history.map((r) => r.id)).toEqual([second.id, first.id]);
    expect(history[0]!.findings.length).toBeLessThan(history[1]!.findings.length);
  });

  it('flags a site that stays on http, answers on www too and gives 200 for a made-up page', async () => {
    app = createTestApp({ modules: ['quality'] });
    app.http.handler = (url) => (url.endsWith('/robots.txt') || url.endsWith('/sitemap.xml') ? new Response('', { status: 404 }) : new Response(page(), { headers: { 'content-type': 'text/html' } }));
    const report = await app.client(qualityContract).run({ target: 'https://example.com/' });
    const found = ids(report.findings);
    expect(found.has('sec.https.redirect')).toBe(true);
    expect(found.has('seo.www.split')).toBe(true);
    expect(found.has('seo.404.soft')).toBe(true);
  });

  it('accepts a correct site: http redirects to https, www redirects, unknown page is 404', async () => {
    app = createTestApp({ modules: ['quality'] });
    app.http.handler = (url) => {
      if (url.startsWith('http://')) return new Response(null, { status: 301, headers: { location: 'https://example.com/' } });
      if (url.startsWith('https://www.')) return new Response(null, { status: 301, headers: { location: 'https://example.com/' } });
      if (url.endsWith('/robots.txt') || url.endsWith('/sitemap.xml')) return new Response('', { status: 404 });
      if (url.includes('/reverse-check-')) return new Response('not found', { status: 404, headers: { 'content-type': 'text/html' } });
      return new Response(page(), { headers: { 'content-type': 'text/html' } });
    };
    const found = ids((await app.client(qualityContract).run({ target: 'https://example.com/' })).findings);
    expect(found.has('sec.https.redirect')).toBe(false);
    expect(found.has('seo.www.split')).toBe(false);
    expect(found.has('seo.404.soft')).toBe(false);
  });

  it('builds a paragraph for the first letter from the real findings, in the language of the lead, and says nothing for a good site', async () => {
    app = createTestApp({ modules: ['quality'] });
    app.http.handler = (url) => (url.endsWith('/robots.txt') || url.endsWith('/sitemap.xml') ? new Response('', { status: 404 }) : new Response('<html><body><p>Stara strona bez niczego</p></body></html>', { headers: { 'content-type': 'text/html' } }));
    const quality = app.client(qualityContract);
    const report = await quality.run({ target: 'https://www.salon-test.pl/' });
    const pl = await quality.pitch({ id: report.id, language: 'pl' });
    expect(pl.host).toBe('salon-test.pl');
    expect(pl.items.length).toBe(3);
    expect(pl.text).toContain(`wynik ${report.score}/100`);
    expect(pl.text).toContain('1)');
    const en = await quality.pitch({ id: report.id, language: 'en' });
    expect(en.text).toContain('quick automated audit');
    app.http.handler = () => new Response(GOOD, { headers: { 'content-type': 'text/html' } });
    const good = await quality.run({ target: 'https://example.com/' });
    if (good.score >= 90) expect((await quality.pitch({ id: good.id, language: 'pl' })).text).toBe('');
  });
});

describe('deep SEO check', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.close?.();
    app = null;
  });

  it('reads what a page says about itself', () => {
    const m = pageMeta('<head><title> Shop &amp; Co </title><meta name="description" content="Buty i torby"><meta name="robots" content="noindex,follow"></head>', 'https://a.pl/x');
    expect(m).toEqual({ url: 'https://a.pl/x', title: 'Shop & Co', desc: 'Buty i torby', noindex: true });
    expect(pageMeta('<title>a</title>', 'u', 'noindex').noindex).toBe(true);
  });

  it('reads a sitemap and a sitemap index', () => {
    expect(sitemapLocs('<urlset><url><loc>https://a.pl/</loc></url><url><loc> https://a.pl/b </loc></url></urlset>').pages).toEqual(['https://a.pl/', 'https://a.pl/b']);
    expect(sitemapLocs('<sitemapindex><sitemap><loc>https://a.pl/s1.xml</loc></sitemap></sitemapindex>')).toEqual({ pages: [], nested: ['https://a.pl/s1.xml'] });
  });

  it('finds the same title and description on several pages, ignoring noindex pages', () => {
    const f = crossPage([
      { url: 'https://a.pl/', title: 'Sklep', desc: 'Opis', noindex: false },
      { url: 'https://a.pl/b', title: 'sklep', desc: 'Opis', noindex: false },
      { url: 'https://a.pl/c', title: 'Inny', desc: 'Opis', noindex: true },
    ]);
    expect(f.map((x) => [x.ruleId, x.count])).toEqual([['seo.title.duplicate', 2], ['seo.desc.duplicate', 2]]);
  });

  it('flags sitemap entries that fail or are noindex', () => {
    const f = sitemapProblems(['https://a.pl/', 'https://a.pl/old/', 'https://a.pl/hidden'], [{ url: 'https://a.pl/hidden', title: 't', desc: '', noindex: true }], [{ url: 'https://a.pl/old', status: 404 }]);
    expect(f.map((x) => x.ruleId)).toEqual(['seo.sitemap.broken', 'seo.sitemap.noindex']);
  });

  it('turns a PageSpeed answer into findings with the web.dev thresholds', () => {
    const json = { lighthouseResult: { categories: { performance: { score: 0.42 }, seo: { score: 0.85 }, accessibility: { score: 0.95 } }, audits: { 'largest-contentful-paint': { numericValue: 4100 }, 'cumulative-layout-shift': { numericValue: 0.02 }, 'total-blocking-time': { numericValue: 350 } } } };
    expect(psiFindings(json, 'https://a.pl/').map((x) => x.ruleId)).toEqual(['perf.psi.low', 'perf.psi.lcp', 'perf.psi.tbt', 'seo.psi.low']);
    expect(psiFindings({}, 'x')).toEqual([]);
  });

  it('every finding of the deep check has a rule', () => {
    for (const id of ['seo.title.duplicate', 'seo.desc.duplicate', 'seo.sitemap.broken', 'seo.sitemap.noindex', 'seo.psi.low', 'perf.psi.low', 'perf.psi.mid', 'perf.psi.lcp', 'perf.psi.cls', 'perf.psi.tbt', 'a11y.psi.low']) expect(RULE_BY_ID.has(id)).toBe(true);
  });

  it('walks the sitemap and the links of every page on a deep run', async () => {
    app = createTestApp({ modules: ['quality'] });
    const opened: string[] = [];
    const html = (title: string, links = '') => `<!doctype html><html lang="pl"><head><title>${title}</title><meta name="description" content="Opis strony testowej, wystarczająco długi, żeby nie było uwag o długości opisu w wynikach."></head><body><h1>x</h1>${links}</body></html>`;
    app.http.handler = (url) => {
      opened.push(url);
      if (url.endsWith('/robots.txt')) return new Response('Sitemap: https://example.com/sitemap.xml', { headers: { 'content-type': 'text/plain' } });
      if (url.endsWith('/sitemap.xml')) return new Response('<?xml version="1.0"?><urlset><url><loc>https://example.com/a</loc></url><url><loc>https://example.com/gone</loc></url></urlset>', { headers: { 'content-type': 'application/xml' } });
      if (url.endsWith('/gone')) return new Response('nie ma', { status: 404, headers: { 'content-type': 'text/html' } });
      if (url.endsWith('/a')) return new Response(html('Ta sama strona testowa sklepu', '<a href="/deep">d</a>'), { headers: { 'content-type': 'text/html' } });
      if (url.endsWith('/deep')) return new Response(html('Ta sama strona testowa sklepu'), { headers: { 'content-type': 'text/html' } });
      if (url.includes('/reverse-check-')) return new Response('', { status: 404 });
      return new Response(html('Strona główna sklepu testowego'), { headers: { 'content-type': 'text/html' } });
    };
    const report = await app.client(qualityContract).run({ target: 'https://example.com/', deep: true });
    const found = ids(report.findings);
    expect(opened.some((u) => u.endsWith('/deep'))).toBe(true);
    expect(report.pages).toBe(3);
    expect(found.has('seo.title.duplicate')).toBe(true);
    expect(found.has('seo.sitemap.broken')).toBe(true);
  });
});
