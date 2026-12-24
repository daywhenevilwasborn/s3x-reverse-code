/**
 * `npm run eval:eyes` — the site check in a real browser against pages made to fool it. Each trap is a mistake that went
 * into a letter (or nearly did); the pages are served from this computer, so the exam does not age as live sites do.
 * `code` = what the page's code alone makes the check suspect, `eyes` = what is left once a browser has looked.
 */
import { writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { app, dialog, nativeImage, shell, type BrowserWindow } from 'electron';
import type { Logger } from '@main/core/logger';
import { lookAtSite, photograph } from '@main/page-sight';
import { hardenApp } from '@main/security';
import { analyzeHtml, brokenParts, type SiteProblem, type SiteReport } from '@modules/leads/site-check';
import { signalsOf } from '@modules/leads/signals';
import { lookFor, throughEyes } from '@modules/leads/visitor-eyes';

interface Reply {
  status?: number;
  html: string;
}
interface Trap {
  name: string;
  page: string | ((req: IncomingMessage) => string);
  /** inner pages by their last path part */
  inner?: Record<string, Reply>;
  code: SiteProblem[];
  eyes: SiteProblem[];
  /** what the letter may quote */
  said?: Partial<Record<SiteProblem, string>>;
}

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const TEXT = `<p>${'We bake bread and cakes by hand in this town and love to show people around our small kitchen. '.repeat(8)}</p>`;
const doc = (body: string, head = VIEWPORT): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Trap Bakery</title>${head}</head><body>${TEXT}${body}</body></html>`;
/** booking stands on every page that is not about booking */
const BOOK = '<a href="https://calendly.com/trap">Book now</a>';
const NOT_FOUND: Reply = { status: 404, html: doc('<h1>Page not found</h1>') };
const script = (js: string): string => `<script>addEventListener('load', () => setTimeout(() => { ${js} }, 400));</script>`;

const TRAPS: Trap[] = [
  { name: 'nothing wrong', page: doc(BOOK), code: [], eyes: [] },
  { name: 'template text in a closed side tray (Red Kiln, Quillmark)', page: doc(`${BOOK}<aside style="display:none"><p>Lorem ipsum dolor sit amet</p></aside>`), code: ['placeholder'], eyes: [] },
  { name: 'template text on the page', page: doc(`${BOOK}<h2 style="text-transform:uppercase">Your custom text here</h2>`), code: ['placeholder'], eyes: ['placeholder'], said: { placeholder: '"YOUR CUSTOM TEXT HERE"' } },
  { name: 'a dead link in a switched-off menu (Ormsby Town Aquarium)', page: doc(`${BOOK}<nav style="display:none"><a href="gone">Locations</a></nav>`), inner: { gone: NOT_FOUND }, code: ['broken_links'], eyes: [] },
  { name: 'a dead link a visitor can click (Harbor Heights)', page: doc(`${BOOK}<a href="gone">Trial lesson</a>`), inner: { gone: NOT_FOUND }, code: ['broken_links'], eyes: ['broken_links'] },
  { name: 'a dead link in a drop-down menu', page: doc(`${BOOK}<ul><li>Menu<ul style="display:none"><li><a href="gone">Pies</a></li></ul></li></ul>`), inner: { gone: NOT_FOUND }, code: ['broken_links'], eyes: ['broken_links'] },
  { name: 'a dead link in a folder that opens from the button beside it (Squarespace)', page: doc(`${BOOK}<div><button aria-expanded="false">About</button><div style="display:none"><a href="gone">FAQ</a></div></div>`), inner: { gone: NOT_FOUND }, code: ['broken_links'], eyes: ['broken_links'] },
  { name: 'the server says 404 and shows the page', page: doc(`${BOOK}<a href="there">Our story</a>`), inner: { there: { status: 404, html: doc('<h1>Our story</h1>') } }, code: ['broken_links'], eyes: [] },
  { name: 'a missing picture that leaves a hole (Alder & Hue)', page: doc(`${BOOK}<img src="oak.png" width="300" height="200" alt="oak">`), code: ['broken_media'], eyes: ['broken_media'], said: { broken_media: 'oak.png' } },
  { name: 'a missing picture without a description', page: doc(`${BOOK}<img src="oak.png" width="300" height="200">`), code: ['broken_media'], eyes: ['broken_media'] },
  { name: 'a missing picture nobody sees', page: doc(`${BOOK}<div style="display:none"><img src="oak.png" width="300" height="200"></div>`), code: ['broken_media'], eyes: [] },
  { name: 'a missing picture a script replaces', page: doc(`${BOOK}<img id="i" src="oak.png" width="300" height="200">${script("document.getElementById('i').src = 'data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA='")}`), code: ['broken_media'], eyes: [] },
  { name: 'the badge of the site builder in the footer', page: doc(`${BOOK}<footer><a href="https://builder.example/web-design"><img src="badge" alt="Builder Web Design"></a></footer>`), code: ['broken_media'], eyes: [] },
  { name: 'a wide strip and a small icon nobody misses', page: doc(`${BOOK}<img src="scroll.png" width="1200" height="36"><p>Call us <img src="phone.png" width="32" height="32" alt=""></p>`), code: ['broken_media'], eyes: [] },
  { name: 'an empty block in a gallery', page: doc(`${BOOK}<div style="display:flex"><div style="width:240px;height:240px"><img src="work.jpg" alt=""></div><div style="width:240px;height:240px">Rose</div></div>`), code: ['broken_media'], eyes: ['broken_media'], said: { broken_media: 'work.jpg' } },
  { name: 'a school that closed and says so', page: doc(`${BOOK}<h2>Trap Bakery has closed</h2><p>We are no longer teaching classes. Please reach out to our sister schools.</p>`, ''), code: ['closed', 'no_mobile'], eyes: ['closed', 'no_mobile'] },
  { name: 'phones get a page of their own (Fernwood, The Dunmore Project)', page: (req) => (/iPhone/.test(req.headers['user-agent'] ?? '') ? doc(BOOK) : doc(BOOK, '')), code: ['no_mobile'], eyes: [] },
  { name: 'a script adds the phone layout', page: doc(`<script>const m = document.createElement('meta'); m.setAttribute('na' + 'me', 'viewport'); m.content = 'width=device-width'; document.head.append(m)</script>${BOOK}`, ''), code: ['no_mobile'], eyes: [] },
  { name: 'no phone layout at all', page: doc(`${BOOK}<table width="960" bgcolor="white"><tr><td>Bread</td></tr></table>`, ''), code: ['legacy', 'no_mobile'], eyes: ['legacy', 'no_mobile'] },
  { name: 'a wide page of big type reads well on a phone', page: doc(`<style>body{font-size:36px;width:900px;margin:0}</style>${BOOK}<table width="900"><tr><td>Bread, cakes and coffee every day of the week from seven in the morning</td></tr></table>`, ''), code: ['legacy', 'no_mobile'], eyes: [] },
  { name: 'a number without a link: phones link it by themselves', page: doc(`${BOOK}<p>Call (212) 555-0142</p>`), code: ['no_tel'], eyes: [] },
  { name: 'a number the page forbids phones to link', page: doc(`${BOOK}<p>Call (212) 555-0142</p>`, `${VIEWPORT}<meta name="format-detection" content="telephone=no">`), code: ['no_tel'], eyes: ['no_tel'] },
  { name: 'a script writes this year after the ©', page: doc(`${BOOK}<footer id="y">© 2014</footer>${script("document.getElementById('y').textContent = String.fromCharCode(169) + ' 2026'")}`), code: ['dated'], eyes: [] },
  { name: 'an old year on the screen', page: doc(`${BOOK}<footer>Copyright © 2009 - 2014 Trap Bakery</footer>`), code: ['dated'], eyes: ['dated'], said: { dated: '© 2014' } },
  { name: 'a shop of tiles with prices, drawn by a script (a bakery)', page: doc(`<div id="s"></div>${script("document.getElementById('s').innerHTML = ['Rye $ 8.50', 'Bun $ 2.95', 'Loaf $ 7.50'].map((x) => '<a href=\"#\">' + x + '</a>').join(' ')")}`), code: ['no_booking'], eyes: [] },
  { name: 'a request form instead of «Book now» (a tattoo parlor)', page: doc('<a href="ask">Tattoo Request</a>'), inner: { ask: { html: doc('<h1>Tell us about it</h1>') } }, code: ['no_booking'], eyes: [] },
  { name: 'a second site that sends visitors to the main one by a script (a massage studio)', page: doc(`<a style="cursor:pointer" onclick="window.open('https://main.example/', '_newtab')">VIEW MAIN WEBSITE</a>`), code: ['no_booking'], eyes: [] },
  { name: 'a «book» that is a link without an address', page: doc(`<div id="w"></div>${script("document.getElementById('w').innerHTML = '<' + 'a class=btn>Bo' + 'ok now</' + 'a>'")}`), code: ['no_booking'], eyes: [] },
  { name: 'a school whose way in is called «Register», one studio of many', page: doc('<a href="join">REGISTER</a> <a href="all">Change your location</a>'), inner: { join: { html: doc('<h1>Classes</h1>') }, all: { html: doc('<h1>Studios</h1>') } }, code: ['no_booking'], eyes: ['chain'] },
  { name: 'a first page that only lets one choose a city', page: doc('<a href="portland">Portland</a>'), inner: { portland: { html: doc('<a href="x">Book now</a>') } }, code: ['no_booking'], eyes: [] },
  { name: 'an address taken over: dozens of links nobody sees', page: doc([1, 2, 3, 4, 5, 6].map((n) => `<a style="display:none" href="/4628${n}-rock-channel.html">radio</a>`).join('')), code: ['broken_links', 'no_booking'], eyes: ['no_booking', 'hijacked'] },
  { name: 'no way to order', page: doc('<a href="menu">Menu</a>'), inner: { menu: { html: doc('<h1>Menu</h1>') } }, code: ['no_booking'], eyes: ['no_booking'] },
  { name: 'a button drawn by a script', page: doc(`<div id="w"></div>${script("document.getElementById('w').innerHTML = '<but' + 'ton>Book now</button>'")}`), code: ['no_booking'], eyes: [] },
  { name: 'ordering drawn by a script on an inner page', page: doc('<a href="order">How to order</a>'), inner: { order: { html: doc(`<div id="w"></div>${script("document.getElementById('w').innerHTML = '<but' + 'ton>Order now</button>'")}`) } }, code: ['no_booking'], eyes: [] },
  { name: 'old jQuery in a file name, a new one running', page: doc(`${BOOK}<script src="jquery-1.12.4.min.js"></script><script>window.jQuery = { fn: { jquery: '3.7.1' } }</script>`), inner: { 'jquery-1.12.4.min.js': { html: '' } }, code: ['outdated_cms'], eyes: [] },
  { name: 'old jQuery running', page: doc(`${BOOK}<script src="jquery-1.12.4.min.js"></script>`), inner: { 'jquery-1.12.4.min.js': { html: "window.jQuery = { fn: { jquery: '1.12.4' } }" } }, code: ['outdated_cms'], eyes: ['outdated_cms'], said: { outdated_cms: 'jQuery 1.12.4' } },
  { name: 'code among the words', page: doc(BOOK).replace('<body>', '<body><p>&lt;!-- header widget</p>'), code: ['raw_code'], eyes: ['raw_code'] },
  {
    name: 'a page that forwards itself by script (it used to open in the owner’s browser)',
    page: `<!doctype html><html lang="en"><head>${VIEWPORT}<title>Trap Bakery</title></head><body><p>${'One moment, we are taking you to our bakery. '.repeat(12)}</p><script>setTimeout(() => { location.href = 'home'; }, 900)</script></body></html>`,
    inner: { home: { html: doc(BOOK) } },
    code: ['no_booking'],
    eyes: [],
  },
  {
    name: 'a page that calls for windows, programs and answers',
    page: doc(`${BOOK}<iframe src="itms-apps://apps.example/1"></iframe><iframe src="tel:+12125550142"></iframe>${script("alert('hi'); confirm('stay?'); prompt('name?'); print(); open('https://bakery.example/'); navigator.credentials && navigator.credentials.get({ password: true }).catch(() => {}); addEventListener('beforeunload', (e) => e.preventDefault()); location.href = 'tel:+12125550142'; setTimeout(() => { location.href = 'intent://x#Intent;end'; }, 300);")}`),
    code: [],
    eyes: [],
  },
  { name: 'a wall for robots', page: doc('<h1>Verify you are human</h1>').replace(TEXT, '<p>Please wait while we check your connection, this takes a few seconds. Do not close this page, it will open by itself when the check is done and you can go on reading about our bread, our cakes and the people who bake them every morning before the town wakes up. Thank you for your patience today.</p>').replace('Trap Bakery', 'Just a moment...'), code: ['no_booking'], eyes: ['blocked'] },
  { name: 'a parked domain', page: doc('<p>This domain is for sale</p>').replace(TEXT, ''), code: ['parked'], eyes: ['parked'] },
  { name: 'a big site that mentions a domain for sale', page: doc(`${BOOK}<p>This domain is for sale, said the poem.</p>${TEXT}${TEXT}`), code: ['parked'], eyes: [] },
];

const sorted = (p: readonly string[]): string => [...p].sort().join(', ') || '—';

/** What reached the owner's desktop while the exam ran: it must stay empty. */
const outside: string[] = [];

/** The app's own rules about links, and a watch on every way out: his browser, a message box, a window that shows. */
function watchTheWaysOut(): void {
  const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined } as unknown as Logger;
  hardenApp((url) => url.startsWith('file:'), quiet);
  shell.openExternal = async (url: string) => void outside.push(`браузер: ${url}`);
  for (const name of ['showMessageBox', 'showMessageBoxSync', 'showOpenDialog', 'showSaveDialog'] as const) (dialog as unknown as Record<string, unknown>)[name] = () => void outside.push(name);
  app.on('browser-window-created', (_event, win: BrowserWindow) => win.on('show', () => outside.push('окно показалось')));
}

/** A long page that scrolls smoothly: a green band at the very top, template text far below. */
const LONG_PAGE = '<!doctype html><meta name="viewport" content="width=device-width"><style>html{scroll-behavior:smooth}body{margin:0}</style><div style="height:120px;background:#00c000"></div><div style="height:2600px"></div><p>Lorem ipsum dolor</p><div style="height:2600px"></div><img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=#/logo" width="90" height="90">';

/** The pictures beside the letters: the top of the page is the top, the fault is in its frame, on both screens. */
async function pictures(url: string): Promise<string[]> {
  const wrong: string[] = [];
  for (const screen of ['computer', 'phone'] as const) {
    for (const text of [undefined, 'lorem ipsum']) {
      const what = `${screen}, ${text ? 'the template text' : 'the top'}`;
      const picture = await photograph(url, { screen, ...(text ? { text } : {}) }).catch((e: unknown) => String(e));
      if (typeof picture === 'string' || !picture) {
        wrong.push(`${what}: ${picture ?? 'nothing to photograph'}`);
        continue;
      }
      if (process.env.SHOTS) writeFileSync(join(process.env.SHOTS, `${screen}${text ? '-text' : ''}.jpg`), picture);
      const bitmap = nativeImage.createFromBuffer(picture).toBitmap();
      let green = 0;
      let red = 0;
      let framed = 0; // points of the words after the frame's upper line
      for (let i = 0; i < bitmap.length; i += 4) {
        const [b, g, r] = [bitmap[i]!, bitmap[i + 1]!, bitmap[i + 2]!];
        if (g > 150 && r < 80 && b < 80) green += 1;
        if (r > 180 && g < 120 && b < 140) red += 1;
        if (red > 300 && r < 90 && g < 90 && b < 90) framed += 1;
      }
      if (text ? red < 300 || green > 0 || framed < 20 : green < 5000) wrong.push(`${what}: ${green} green and ${red} red points, ${framed} of the words in the frame`);
    }
  }
  // what is not on the screen makes no picture: words that are gone, a picture that did load
  for (const ask of [{ text: 'your custom text here' }, { image: 'logo' }]) if (await photograph(url, { screen: 'computer', ...ask })) wrong.push(`a picture of ${JSON.stringify(ask)}, which is not broken on the page`);
  return wrong;
}

async function main(): Promise<number> {
  watchTheWaysOut();
  const server = createServer((req, res) => {
    if (req.url === '/long') return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(LONG_PAGE);
    const [, n, last = ''] = /^\/(\d+)\/([^?]*)/.exec(req.url ?? '') ?? [];
    const trap = TRAPS[Number(n)];
    const inner = last && trap?.inner?.[last];
    const reply: Reply = !trap ? NOT_FOUND : !last ? { html: typeof trap.page === 'string' ? trap.page : trap.page(req) } : inner || NOT_FOUND;
    res.writeHead(reply.status ?? 200, { 'content-type': last.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8' });
    res.end(reply.html);
  });
  await new Promise<void>((up) => server.listen(0, '127.0.0.1', up));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const only = process.env.ONLY;
  let wrong = 0;
  let asked = 0;
  // the whole exam runs as several programs side by side, each with its own share of the traps (run.mjs)
  const [part = 0, parts = 1] = (process.env.PART ?? '').split('/').filter(Boolean).map(Number);
  for (const [i, trap] of TRAPS.entries()) {
    if (only ? !trap.name.includes(only) : i % parts !== part) continue;
    asked += 1;
    const url = `${base}/${i}/`;
    const html = await (await fetch(url)).text();
    const page = analyzeHtml(html, 2026, url);
    const broken = page.problems.includes('parked') ? { images: [], links: [] } : await brokenParts(html, url);
    const signals = signalsOf(html, null);
    const problems: SiteProblem[] = [...page.problems, ...(broken.images.length ? (['broken_media'] as const) : []), ...(broken.links.length ? (['broken_links'] as const) : []), ...(signals.outdated?.length ? (['outdated_cms'] as const) : [])];
    const report: SiteReport = { url, problems, builder: page.builder, year: page.year, finding: '', evidence: page.evidence, broken, signals };
    const out = throughEyes(report, await lookAtSite(url, lookFor(report)), null, 'Trap Bakery', 2026);
    const said = Object.entries(trap.said ?? {}).filter(([k, v]) => out.seen?.[k as SiteProblem] !== v);
    const ok = sorted(problems) === sorted(trap.code) && sorted(out.problems) === sorted(trap.eyes) && !said.length;
    if (!ok) wrong += 1;
    console.log(`${ok ? 'ok  ' : 'MISS'} ${trap.name}: the code says ${sorted(problems)}${ok ? '' : ` (expected ${sorted(trap.code)})`}, the eyes say ${sorted(out.problems)}${ok ? '' : ` (expected ${sorted(trap.eyes)}); ${JSON.stringify(out.seen)}; ${out.evidence}`}`);
  }
  if (only ? 'pictures'.includes(only) : part === 0) {
    asked += 1;
    const bad = await pictures(`${base}/long`);
    if (bad.length) wrong += 1;
    console.log(bad.length ? `MISS pictures: ${bad.join('; ')}` : 'ok   pictures: the top and the framed fault, on a computer and a phone');
  }
  server.close();
  console.log(`\n${asked - wrong}/${asked} right; reached the owner's desktop: ${outside.join(', ') || 'nothing'}`);
  return wrong || outside.length ? 1 : 0;
}

app.on('window-all-closed', () => undefined);
void app
  .whenReady()
  .then(main)
  .catch((e: unknown) => {
    console.error(e);
    return 1;
  })
  .then((code) => app.exit(code));
