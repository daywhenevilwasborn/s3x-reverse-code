// `npm run screens` — the pictures of the README (docs/screens), always taken the same way: the interface in English,
// the look «Хром: тонкая кромка» (chrome-thin), demo data and a made-up memory. Needs `npm run preview:web` running and
// Edge. Look at every picture before committing it.
//
//   npm run screens                    all of them
//   npm run screens -- pulse memory    only these
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('D:/desk-eye/node_modules/playwright-core');
const OUT = fileURLToPath(new URL('../docs/screens', import.meta.url));
const URL_ = process.env.PREVIEW_URL || 'http://127.0.0.1:5199/src/renderer/index.html';
/** file → the menu item (in English), how long its scene needs to settle, the tab to open */
const SCREENS = { office: ["Agents' office", 4000], habitat: ['Habitat', 5000], pulse: ['Pulse', 7000, 'World'], leads: ['Leads', 4000], memory: ['Memory', 9000] };
/** the window stands inside the page with a transparent margin for its corner thorns: the picture ends at its edge */
const MARGIN = 12;
const SIZE = { width: 1600 + 2 * MARGIN, height: 940 + 2 * MARGIN };

const only = process.argv.slice(2);
const browser = await chromium.launch({
  executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-gpu-sandbox'],
});
const page = await browser.newPage({ viewport: SIZE, deviceScaleFactor: 1.5 });
await page.goto(URL_, { waitUntil: 'load' });
const set = await page.evaluate(() => window.desk.invoke('settings.update', { section: 'app', patch: { uiLanguage: 'en', skin: 'chrome-thin' } }));
if (!set.ok) throw new Error(set.error.message);
await page.reload({ waitUntil: 'load' });
await page.waitForTimeout(6000);
for (let i = 0; i < 20 && (await page.evaluate(() => 'title' in document.documentElement.dataset)); i++) {
  await page.keyboard.press('Space');
  await page.waitForTimeout(1000);
}
await page.addStyleTag({ content: 'html { background: #000 !important; }' });
for (const [file, [title, settle, tab]] of Object.entries(SCREENS)) {
  if (only.length && !only.includes(file)) continue;
  await page.locator('nav .navitem', { hasText: title }).first().click();
  if (tab) await page.locator('main [role="tab"]', { hasText: tab }).first().click();
  await page.mouse.move(SIZE.width / 2, MARGIN + 4);
  await page.waitForTimeout(settle);
  await page.screenshot({ path: join(OUT, `${file}.jpg`), type: 'jpeg', quality: 82, clip: { x: MARGIN, y: MARGIN, width: SIZE.width - 2 * MARGIN, height: SIZE.height - 2 * MARGIN } });
  console.log(`> docs/screens/${file}.jpg`);
}
await browser.close();
