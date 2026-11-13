import { demoUrl, FO_OFFERS, nicheOf, type FoOffer } from './logic';
import { CALL_RULES, OBJECTIONS, SCRIPT } from './script';

/** What the page needs of a company (a FoProspect fits). */
export interface DeskRow {
  id: number;
  name: string;
  niche: string;
  city: string;
  phone: string;
  website: string;
  aiAsked: number;
  aiMentioned: number;
  competitors: string[];
  pitch: string;
  offer: FoOffer;
  need: number;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tel = (phone: string): string => {
  const d = phone.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  return d.length === 10 ? `+1${d}` : `+${d}`;
};

const MARKS: [string, string][] = [
  ['callback', 'No answer / call back'],
  ['interested', 'Interested'],
  ['demo', 'Demo sent'],
  ['won', 'Said yes'],
  ['no', 'Not interested'],
  ['dnc', "Don't call"],
];

/**
 * The caller's desk as one page: for the friend who has no REVERSE. Everything he needs is plain HTML (the numbers are
 * tap-to-call, the opening line and the offer are on the card), so it works even where scripts are off (a file preview
 * on a phone). With scripts on, he marks how each call went, keeps a note (saved in his browser) and copies the results
 * to send back. Nothing leaves the page by itself.
 */
export function callerPage(rows: DeskRow[], made: Date): string {
  const cities = [...new Set(rows.map((r) => r.city))];
  const card = (r: DeskRow, i: number): string => {
    const demo = demoUrl(r);
    const main = FO_OFFERS[r.offer.main];
    const backup = FO_OFFERS[r.offer.backup];
    const ai = r.aiAsked > 0 ? `AI check: named in ${r.aiMentioned} of ${r.aiAsked} answers${r.competitors.length ? `; AI recommends instead: ${r.competitors.slice(0, 3).join(', ')}` : ''}.` : '';
    const sms = `sms:${tel(r.phone)}?&body=${encodeURIComponent(`Hi, this is the example I mentioned for ${r.name}: ${demo}`)}`;
    return `<article class="card" data-id="${r.id}" data-city="${esc(r.city)}">
  <header><span class="n">${i + 1}</span><div><h2>${esc(r.name)}</h2><p class="sub">${esc(nicheOf(r.niche)?.search ?? r.niche)} · ${esc(r.city)}, FL</p></div><span class="state" data-state></span></header>
  <a class="call" href="tel:${tel(r.phone)}">Call ${esc(r.phone)}</a>
  <p class="links"><a href="${esc(r.website)}" target="_blank" rel="noopener">their site</a> · <a href="${esc(demo)}" target="_blank" rel="noopener">their demo</a> · <a href="${esc(sms)}">text the demo</a></p>
  <p class="offer"><b>Offer: ${esc(main.en)}</b> — ${esc(main.price)}<br><span>Why: ${esc(r.offer.whyEn)}. If no: ${esc(backup.en)} (${esc(backup.price)}).</span></p>
  <p class="say"><b>Opening:</b> ${esc(r.pitch)}</p>
  ${ai ? `<p class="ai">${esc(ai)}</p>` : ''}
  <div class="marks js">${MARKS.map(([k, label]) => `<button type="button" data-mark="${k}">${esc(label)}</button>`).join('')}</div>
  <textarea class="js" data-note rows="2" placeholder="Note: owner's name, best cell, what they said"></textarea>
</article>`;
  };
  const list = (title: string, items: string[]): string => `<details><summary>${esc(title)}</summary><ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul></details>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<title>Call desk · ${rows.length} companies</title>
<style>
:root{--bg:#f4f2ee;--card:#fff;--ink:#14161a;--muted:#676c75;--line:#dedad3;--go:#1f9d6b;--warn:#b4542a}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;padding:16px max(16px,env(safe-area-inset-right)) 96px max(16px,env(safe-area-inset-left))}
main{max-width:720px;margin:0 auto}
h1{font-size:24px;margin:8px 0 4px;letter-spacing:-.02em}
.lead{color:var(--muted);margin:0 0 14px;font-size:14px}
details{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px 14px;margin:0 0 8px}
summary{font-weight:600;cursor:pointer}
details ul{margin:8px 0 2px;padding-left:18px}
details li{margin:0 0 6px;font-size:15px}
.filter{display:flex;flex-wrap:wrap;gap:6px;margin:14px 0}
.filter button,.marks button{font:inherit;font-size:14px;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:99px;padding:9px 13px;min-height:44px;cursor:pointer}
.filter button.on,.marks button.on{background:var(--ink);color:#fff;border-color:var(--ink)}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px;margin:0 0 12px}
.card.done{opacity:.55}
.card header{display:flex;gap:10px;align-items:flex-start}
.card .n{flex:none;width:28px;height:28px;border-radius:50%;background:var(--bg);display:grid;place-items:center;font-size:13px;color:var(--muted)}
.card h2{font-size:18px;margin:0;line-height:1.25}
.sub{margin:2px 0 0;color:var(--muted);font-size:14px}
.state{margin-left:auto;font-size:12px;color:var(--go);font-weight:600;white-space:nowrap}
.call{display:block;text-align:center;background:var(--go);color:#fff;text-decoration:none;font-weight:700;font-size:18px;border-radius:12px;padding:13px;margin:12px 0 8px}
.links{margin:0 0 10px;font-size:14px}
.links a{color:var(--ink)}
.offer,.say,.ai{margin:0 0 10px;font-size:15px}
.offer span,.ai{color:var(--muted);font-size:14px}
.say{background:var(--bg);border-radius:10px;padding:10px 12px}
.marks{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px}
textarea{width:100%;font:inherit;font-size:16px;border:1px solid var(--line);border-radius:10px;padding:9px 11px;background:#fbfaf8}
.bar{position:fixed;left:0;right:0;bottom:0;background:rgba(244,242,238,.96);border-top:1px solid var(--line);padding:10px 16px max(10px,env(safe-area-inset-bottom));display:flex;gap:10px;align-items:center;justify-content:center}
.bar button{font:inherit;font-weight:600;background:var(--ink);color:#fff;border:0;border-radius:12px;padding:12px 18px;min-height:44px}
.bar span{font-size:14px;color:var(--muted)}
#out{display:none;width:100%;margin-top:8px}
.js{display:none}
.on-js .js{display:flex}
.on-js textarea.js{display:block}
</style>
</head>
<body>
<main>
<h1>Call desk · ${rows.length} companies</h1>
<p class="lead">Made ${made.toISOString().slice(0, 10)}. Tap a number to call. Your marks and notes stay in this browser; press "Copy results" at the end of the day and send them over.</p>
${list('The rules', CALL_RULES.map(esc))}
${list('How a call goes', SCRIPT.map((s) => `<b>${esc(s.step)}</b> — ${esc(s.say)}`))}
${list('If they say…', OBJECTIONS.map((o) => `<b>${esc(o.q)}</b> — ${esc(o.a)}`))}
<div class="filter js" id="filter"><button type="button" data-city="all" class="on">All</button>${cities.map((c) => `<button type="button" data-city="${esc(c)}">${esc(c)}</button>`).join('')}<button type="button" data-city="open">Hide finished</button></div>
${rows.map(card).join('\n')}
<textarea id="out" rows="8" readonly></textarea>
</main>
<div class="bar js"><span id="count"></span><button type="button" id="copy">Copy results</button></div>
<script>
(function () {
  document.documentElement.classList.add('on-js');
  var KEY = 'fo-desk-v1', LABEL = ${JSON.stringify(Object.fromEntries(MARKS))}, DONE = { won: 1, no: 1, dnc: 1 };
  var store = {};
  try { store = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
  var save = function () { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e) {} };
  var cards = [].slice.call(document.querySelectorAll('.card'));
  var city = 'all', hide = false;
  function paint() {
    var marked = 0;
    cards.forEach(function (c) {
      var s = store[c.dataset.id] || {};
      if (s.mark) marked++;
      c.querySelector('[data-state]').textContent = s.mark ? LABEL[s.mark] : '';
      c.classList.toggle('done', !!DONE[s.mark]);
      [].forEach.call(c.querySelectorAll('[data-mark]'), function (b) { b.classList.toggle('on', b.dataset.mark === s.mark); });
      c.style.display = (city === 'all' || c.dataset.city === city) && !(hide && DONE[s.mark]) ? '' : 'none';
    });
    document.getElementById('count').textContent = 'marked ' + marked + ' of ' + cards.length;
  }
  cards.forEach(function (c) {
    var id = c.dataset.id, note = c.querySelector('[data-note]');
    note.value = (store[id] || {}).note || '';
    note.addEventListener('input', function () { store[id] = store[id] || {}; store[id].note = note.value; save(); });
    c.addEventListener('click', function (e) {
      var b = e.target.closest('[data-mark]');
      if (!b) return;
      store[id] = store[id] || {};
      store[id].mark = store[id].mark === b.dataset.mark ? '' : b.dataset.mark;
      store[id].at = new Date().toISOString().slice(0, 16);
      save(); paint();
    });
  });
  document.getElementById('filter').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.city === 'open') { hide = !hide; b.classList.toggle('on', hide); }
    else { city = b.dataset.city; [].forEach.call(this.querySelectorAll('button:not([data-city=open])'), function (x) { x.classList.toggle('on', x === b); }); }
    paint();
  });
  document.getElementById('copy').addEventListener('click', function () {
    var lines = ['Call results ' + new Date().toISOString().slice(0, 10)];
    cards.forEach(function (c) {
      var s = store[c.dataset.id] || {};
      if (!s.mark && !s.note) return;
      lines.push([c.querySelector('h2').textContent, c.querySelector('.call').textContent.replace('Call ', ''), s.mark ? LABEL[s.mark] : '-', s.note || ''].join(' | '));
    });
    var text = lines.join('\\n'), out = document.getElementById('out'), btn = this;
    var shown = function () { out.style.display = 'block'; out.value = text; out.focus(); out.select(); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { btn.textContent = 'Copied'; setTimeout(function () { btn.textContent = 'Copy results'; }, 1500); }, shown);
    else shown();
  });
  paint();
})();
</script>
</body>
</html>
`;
}
