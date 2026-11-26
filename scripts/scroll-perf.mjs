// `node scripts/scroll-perf.mjs "Лиды,Оферты"` — scrolls sections of the RUNNING REVERSE (real data) over its debug port
// 127.0.0.1:9222 and prints frames, frames over 50 ms, the longest one, layout/style/script time (26.11: the freezes
// were found with this). PRE="<js>" runs an expression first (to switch something off and compare). Run it from the
// PowerShell tool and let it stay connected (the port guard looks the client up).
const want = (process.argv[2] || '').split(',').filter(Boolean);
const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = list.find((t) => t.type === 'page' && /REVERSE/.test(t.title));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  }
};
await new Promise((r) => (ws.onopen = r));
const send = (method, params = {}) => new Promise((res) => { const i = ++seq; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
console.log('visible', await ev('document.visibilityState + " focus=" + document.hasFocus()'));
if (process.env.PRE) console.log('pre', await ev(process.env.PRE));
const names = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('nav a, nav button')].map(e => (e.textContent || '').trim()).filter(Boolean))`));
for (const name of names) {
  if (want.length && !want.some((w) => name.startsWith(w))) continue;
  await ev(`[...document.querySelectorAll('nav a, nav button')].find(e => (e.textContent || '').trim() === ${JSON.stringify(name)})?.click()`);
  await sleep(2500);
  await send('Performance.enable');
  const m0 = Object.fromEntries((await send('Performance.getMetrics')).result.metrics.map((m) => [m.name, m.value]));
  await ev(`(() => { window.__f = []; let l = performance.now(); const t = (n) => { window.__f.push(n - l); l = n; if (window.__f.length < 3000) window.__r = requestAnimationFrame(t); }; window.__r = requestAnimationFrame(t); })()`);
  for (let i = 0; i < 16; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 800, y: 500, deltaX: 0, deltaY: 300 });
    await sleep(80);
  }
  for (let i = 0; i < 16; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 800, y: 500, deltaX: 0, deltaY: -300 });
    await sleep(80);
  }
  await sleep(500);
  const f = JSON.parse(await ev(`(() => { cancelAnimationFrame(window.__r); return JSON.stringify(window.__f.slice(1)); })()`));
  const m1 = Object.fromEntries((await send('Performance.getMetrics')).result.metrics.map((m) => [m.name, m.value]));
  const d = (k) => Math.round((m1[k] - m0[k]) * 1000);
  console.log(`   layout ${d('LayoutDuration')}ms style ${d('RecalcStyleDuration')}ms script ${d('ScriptDuration')}ms task ${d('TaskDuration')}ms layouts ${m1.LayoutCount - m0.LayoutCount} styles ${m1.RecalcStyleCount - m0.RecalcStyleCount}`);
  const long = f.filter((x) => x > 50);
  const counts = await ev(`JSON.stringify({live: document.querySelectorAll('.is-live').length, glass: document.querySelectorAll('.is-glass').length, canvases: document.querySelectorAll('canvas.livectl').length, nodes: document.getElementsByTagName('*').length})`);
  console.log(`${name.padEnd(22)} frames ${String(f.length).padStart(4)} >50ms ${String(long.length).padStart(3)} max ${Math.round(Math.max(...f, 0))}ms ${counts}`);
}
await sleep(2500);
ws.close();
