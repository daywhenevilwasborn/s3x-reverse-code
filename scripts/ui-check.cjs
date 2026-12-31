// `node scripts/ui-check.cjs [out-dir]` — a look over the whole interface before saying «готово» (the owner:
// small crooked things kept slipping through). Needs `npm run preview:web` running (the renderer in a browser with demo
// data) and Edge. For every section, at a big and a small window, it saves a screenshot and checks by itself:
//   covered   a button, field, checkbox or link whose middle is under something else (a thorn, a pill, a panel):
//             the click would not reach it (the leads' «select all» under the header's thorns);
//   clipped   a short label (button, tab, chip, menu item) cut off without an ellipsis meant for it;
//   picture   a live control or glass that lost its mark while its old picture shows again (pressing the microphone
//             showed the old lit photo);
//   errors    page errors and console errors;
//   blank     an empty screen: nothing to find fault with is not the same as clean.
// With `--lang en` (or pl) the interface is switched to that language first, in the look the pictures are taken in
// (chrome-thin), every tab of every section is opened too, and one more thing is checked:
//   russian   a text on the screen that is still Russian (no translation in i18n/en-dict.json or pl-dict.json).
// It prints one line per finding and writes report.md with the screenshots next to it. Dev only, not part of a build.
const { chromium } = require('D:/desk-eye/node_modules/playwright-core');
const fs = require('fs');
const path = require('path');

// Site mode, for the demo and client sites:
//   node scripts/ui-check.cjs OUT --site https://example.pages.dev / /about /contact
// checks every page at a desktop and a phone size: the same covered / clipped / errors, plus a page wider than the
// phone (sideways scroll), images that did not load, and links to the page itself that lead nowhere (#missing-id).
const args = process.argv.slice(2);
const langAt = args.indexOf('--lang');
const LANG = langAt >= 0 ? args.splice(langAt, 2)[1] : null;
// `--part 1/2`: only every second section, so that two runs side by side cover everything in half the time
const partAt = args.indexOf('--part');
const [PART, PARTS] = partAt >= 0 ? args.splice(partAt, 2)[1].split('/').map(Number) : [1, 1];
const siteAt = args.indexOf('--site');
const SITE = siteAt >= 0 ? args[siteAt + 1].replace(/\/$/, '') : null;
const PAGES = SITE ? (args.slice(siteAt + 2).length ? args.slice(siteAt + 2) : ['/']) : [];
const OUT = (siteAt === 0 ? null : args[0]) || fs.mkdtempSync(path.join(require('os').tmpdir(), SITE ? 'site-ui-check-' : 'reverse-ui-check-'));
const URL = process.env.PREVIEW_URL || 'http://127.0.0.1:5199/src/renderer/index.html';
const SIZES = SITE
  ? [
      [1440, 900],
      [390, 844],
    ]
  : [
      [1600, 960],
      [1100, 700],
    ];

/** runs in the page (site mode): what a phone or a browser shows wrong beyond the controls */
function inspectSite() {
  const out = [];
  if (document.documentElement.scrollWidth > innerWidth + 2) out.push(['wide', `страница шире экрана: ${document.documentElement.scrollWidth}px при ${innerWidth}px (боковая прокрутка)`]);
  for (const img of document.images) if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) out.push(['image', `не загрузилась картинка ${img.getAttribute('src').slice(0, 80)}`]);
  for (const a of document.querySelectorAll('a[href^="#"]')) {
    const id = a.getAttribute('href').slice(1);
    if (id && !document.getElementById(id)) out.push(['anchor', `ссылка #${id} ведёт в никуда`]);
  }
  return out;
}

/** runs in the page: the findings on the screen as it is now */
function inspect() {
  const out = [];
  // a page that went white has nothing wrong on it either: twelve blank pictures once passed as «чисто»
  const main = document.querySelector('main') || document.body;
  if ((main.innerText || '').trim().length < 3 && !main.querySelector('canvas, img, video')) out.push(['blank', 'на экране ничего нет']);
  const name = (el) => {
    const t = (el.getAttribute('aria-label') || el.title || el.textContent || el.placeholder || '').trim().replace(/\s+/g, ' ');
    return `${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}${t ? ` «${t.slice(0, 40)}»` : ''}`;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return null;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.05 || cs.pointerEvents === 'none') return null;
    return r;
  };
  // covered: the element under the middle of a clickable thing must be the thing or something inside it
  for (const el of document.querySelectorAll('button, a[href], input, select, textarea, [role="tab"], [role="button"]')) {
    if (el.closest('[aria-hidden="true"], .livectl')) continue;
    const r = visible(el);
    if (!r) continue;
    // a link that runs over two lines: the middle of its whole box lies between the lines, on the text around it
    const line = getComputedStyle(el).display === 'inline' ? el.getClientRects()[0] : r;
    const x = line.left + line.width / 2, y = line.top + line.height / 2;
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue;
    // scrolled out of its box (a list, the menu): hidden, not covered
    let clipped = false;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const b = a.getBoundingClientRect();
      // half out at the edge of a scrolling box counts as scrolled out too (a toggle 2 px above the bottom edge
      // of the settings list was reported as covered by the list itself)
      const edge = /(auto|scroll)/.test(cs.overflowY) ? Math.min(6, r.height / 2) : 0;
      if (x < b.left || x > b.right || y < b.top + edge || y > b.bottom - edge) {
        clipped = true;
        break;
      }
    }
    if (clipped) continue;
    const hit = document.elementFromPoint(x, y);
    if (!hit || el === hit || el.contains(hit) || hit.contains(el) && hit.tagName === 'LABEL') continue;
    if (el.labels && [...el.labels].some((l) => l.contains(hit))) continue;
    // under the floating orb or at the very edge of a list: a click reaches it once the list is scrolled. Covered is
    // only what stays covered with the thing brought to the middle of its box
    const boxes = [];
    for (let a = el.parentElement; a; a = a.parentElement) if (a.scrollHeight > a.clientHeight + 1) boxes.push([a, a.scrollTop]);
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const again = getComputedStyle(el).display === 'inline' ? el.getClientRects()[0] : el.getBoundingClientRect();
    const seen = document.elementFromPoint(again.left + again.width / 2, again.top + again.height / 2);
    for (const [a, top] of boxes) a.scrollTop = top;
    if (seen && (el === seen || el.contains(seen))) continue;
    // something scrolled under a sticky header is fine only if the header is what covers it
    out.push(['covered', `${name(el)} под ${name(hit)}`]);
  }
  // clipped: short labels that do not fit and were not meant to be cut
  for (const el of document.querySelectorAll('button, .tab__label, .chip, .navitem__label, .settings__item, th, label')) {
    const r = visible(el);
    if (!r) continue;
    const cs = getComputedStyle(el);
    if (cs.textOverflow === 'ellipsis' || el.querySelector('input, textarea, select')) continue;
    const text = (el.textContent || '').trim();
    if (!text || text.length > 40) continue;
    // the live chrome canvas is sized in 128 px steps and drawn in its corner (lib/live-controls.ts place): its clear
    // rest overflows on purpose and says nothing about the label (12 false «clipped» on the dropdowns)
    const live = el.querySelector(':scope > canvas.livectl');
    if (live) live.style.display = 'none';
    const over = el.scrollWidth > el.clientWidth + 2;
    if (live) live.style.display = '';
    if (over && cs.overflowX !== 'visible') out.push(['clipped', `${name(el)} (${el.scrollWidth} > ${el.clientWidth})`]);
  }
  // picture: with the live controls on, a control that has its canvas must keep its mark
  if (document.documentElement.dataset.controls === 'live' && document.documentElement.dataset.skin === 'chrome') {
    for (const c of document.querySelectorAll('canvas.livectl')) {
      const el = c.parentElement;
      if (!el || !visible(el)) continue;
      if (!el.classList.contains('is-live') && !el.classList.contains('is-glass')) out.push(['picture', `${name(el)}: холст есть, отметки is-live/is-glass нет — видна старая картинка`]);
    }
  }
  return out;
}

/** runs in the page (--lang): what is still Russian on the screen as it is now */
function inspectLanguage() {
  const out = [];
  const RU = /[а-яё]/i;
  const skip = 'script, style, textarea, input, [contenteditable="true"], [data-no-translate], [aria-hidden="true"]';
  const say = (what, text) => out.push(['russian', `${what} «${text.trim().replace(/\s+/g, ' ').slice(0, 220)}»`]);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!RU.test(n.data) || !el || el.closest(skip) || el.getClientRects().length === 0) continue;
    say(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`, n.data);
  }
  for (const el of document.querySelectorAll('[title], [placeholder], [aria-label]'))
    for (const a of ['title', 'placeholder', 'aria-label']) if (RU.test(el.getAttribute(a) || '') && !el.closest('[data-no-translate]')) say(`[${a}]`, el.getAttribute(a));
  return out;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    headless: true,
    ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'],
  });
  const report = ['# Проверка интерфейса', ''];
  let total = 0;
  if (SITE) {
    for (const [w, h] of SIZES) {
      const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1, isMobile: w < 600, hasTouch: w < 600 });
      const errors = new Set();
      page.on('pageerror', (e) => errors.add(e.message.slice(0, 200)));
      page.on('console', (m) => m.type() === 'error' && errors.add(m.text().slice(0, 200)));
      page.on('response', (r) => r.status() >= 400 && errors.add(`${r.status()} ${r.url().slice(0, 120)}`));
      report.push(`## ${w}×${h}`, '');
      for (const [i, p] of PAGES.entries()) {
        await page.goto(SITE + p, { waitUntil: 'networkidle', timeout: 60000 }).catch((e) => errors.add(`не открылась ${p}: ${e.message.slice(0, 80)}`));
        await page.waitForTimeout(2500);
        const shot = `${w}_${String(i + 1).padStart(2, '0')}.jpg`;
        await page.screenshot({ path: path.join(OUT, shot), type: 'jpeg', quality: 70, fullPage: true });
        const found = [...(await page.evaluate(inspect)), ...(await page.evaluate(inspectSite))].filter(([k]) => k !== 'picture');
        const uniq = [...new Map(found.map((f) => [f.join(' '), f])).values()];
        total += uniq.length;
        report.push(`### ${p} — ${uniq.length ? `${uniq.length} замечаний` : 'чисто'} ([снимок](${shot}))`);
        for (const [kind, what] of uniq) {
          report.push(`- **${kind}** ${what}`);
          console.log(`${w}x${h} · ${p} · ${kind} · ${what}`);
        }
        report.push('');
      }
      if (errors.size) {
        report.push('### ошибки', ...[...errors].map((e) => `- ${e}`), '');
        for (const e of errors) console.log(`${w}x${h} · errors · ${e}`);
        total += errors.size;
      }
      await page.close();
    }
    await browser.close();
    fs.writeFileSync(path.join(OUT, 'report.md'), report.join('\n'));
    console.log(`\n${total} замечаний · ${path.join(OUT, 'report.md')}`);
    return;
  }
  // a language is a matter of words, not of the window: one size is enough
  for (const [w, h] of LANG ? SIZES.slice(0, 1) : SIZES) {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const errors = new Set();
    page.on('pageerror', (e) => errors.add(e.message.slice(0, 200)));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.add(m.text().slice(0, 200));
    });
    await page.goto(URL, { waitUntil: 'load' });
    if (LANG) {
      // the preview's backend answers «invalid settings» for a few seconds after the page loads: ask again
      let set = { ok: false, error: { message: 'not asked' } };
      for (let i = 0; i < 6 && !set.ok; i++) {
        if (i) await page.waitForTimeout(1500);
        set = await page.evaluate((uiLanguage) => window.desk.invoke('settings.update', { section: 'app', patch: { uiLanguage, skin: 'chrome-thin' } }), LANG);
      }
      if (!set.ok) throw new Error(`the language did not switch: ${set.error.message} ${JSON.stringify(set.error.details ?? set.error).slice(0, 600)}`);
      await page.reload({ waitUntil: 'load' });
    }
    await page.waitForTimeout(6000);
    // the title screen stands over everything until one goes in (space), as a person would
    for (let i = 0; i < 20 && (await page.evaluate(() => 'title' in document.documentElement.dataset)); i++) {
      await page.keyboard.press('Space');
      await page.waitForTimeout(1000);
    }
    await page.waitForTimeout(1500);
    const sections = await page.evaluate(() => [...document.querySelectorAll('nav a, nav button, .rail a, .rail button')].map((e) => (e.textContent || e.title || '').trim()).filter(Boolean));
    report.push(`## ${w}×${h}`, '');
    for (const [i, sec] of sections.entries()) {
      if (i % PARTS !== PART - 1) continue;
      await page.evaluate((nm) => {
        const b = [...document.querySelectorAll('nav a, nav button, .rail a, .rail button')].find((e) => (e.textContent || e.title || '').trim() === nm);
        b && b.click();
      }, sec);
      await page.waitForTimeout(1800);
      const shot = `${w}_${String(i + 1).padStart(2, '0')}.jpg`;
      await page.screenshot({ path: path.join(OUT, shot), type: 'jpeg', quality: 70 });
      const found = await page.evaluate(inspect);
      if (LANG) {
        found.push(...(await page.evaluate(inspectLanguage)));
        const tabs = await page.locator('main [role="tab"]').count();
        for (let t = 0; t < tabs; t++) {
          await page.locator('main [role="tab"]').nth(t).click({ timeout: 2000 }).catch(() => {});
          await page.waitForTimeout(900);
          await page.screenshot({ path: path.join(OUT, shot.replace('.jpg', `_${String(t + 1).padStart(2, '0')}.jpg`)), type: 'jpeg', quality: 70 });
          found.push(...(await page.evaluate(inspectLanguage)));
        }
      }
      const uniq = [...new Map(found.map((f) => [f.join(' '), f])).values()];
      total += uniq.length;
      report.push(`### ${sec} — ${uniq.length ? `${uniq.length} замечаний` : 'чисто'} ([снимок](${shot}))`);
      for (const [kind, what] of uniq) {
        report.push(`- **${kind}** ${what}`);
        console.log(`${w}x${h} · ${sec} · ${kind} · ${what}`);
      }
      report.push('');
    }
    if (errors.size) {
      report.push('### ошибки страницы', ...[...errors].map((e) => `- ${e}`), '');
      for (const e of errors) console.log(`${w}x${h} · errors · ${e}`);
      total += errors.size;
    }
    await page.close();
  }
  await browser.close();
  fs.writeFileSync(path.join(OUT, 'report.md'), report.join('\n'));
  console.log(`\n${total} замечаний · ${path.join(OUT, 'report.md')}`);
})();
