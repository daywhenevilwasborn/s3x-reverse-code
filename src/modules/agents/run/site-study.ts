import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { truncate } from '@shared/text';

/**
 * Studying a reference site the way a reverse engineer would: a separate, headless Chrome (its own profile on D:, never the
 * person's own browser) opens the public page, and REA (https://github.com/morluto/rea, read-only, passive) reports what the page
 * is made of: scripts, styles, fonts, images, third-party hosts, the shape of the DOM. Nothing is executed or changed.
 */
export const STUDY = {
  node: 'D:/Claude-work/node24/node-v24.22.2-win-x64/node.exe',
  rea: 'D:/Claude-work/rea-tool/node_modules/rea-agents/scripts/rea.mjs',
  chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  profile: 'D:/Claude-work/chrome-ref',
  port: 9444,
} as const;

const endpoint = `http://127.0.0.1:${STUDY.port}`;

/** Why a URL may not be studied, or null. Only public http(s) pages: never the machine itself or the local network. */
export function studyUrlProblem(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'not a valid address';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'only http(s) pages';
  if (u.username || u.password) return 'no credentials in the address';
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h === '[::1]' || h.startsWith('[')) return 'local addresses are closed';
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return 'private addresses are closed';
  }
  return null;
}

interface Inspection {
  target?: { title?: string; url?: string };
  dom?: { total_nodes?: number; nodes?: { node_name?: string; node_type?: number }[] };
  scripts?: { total?: number; items?: { url?: string; length?: number; source_map_url?: string | null; is_module?: boolean }[] };
  resources?: { url?: string; type?: string; origin?: string; content_size?: number }[];
  network?: { requests?: unknown[] };
}

const VENDORS: [RegExp, string][] = [
  [/three(\.module)?(\.min)?\.js|\/three[@/-]/i, 'three.js'],
  [/gsap|scrolltrigger/i, 'GSAP'],
  [/framer-motion|motion\.dev/i, 'Framer Motion'],
  [/lenis/i, 'Lenis smooth scroll'],
  [/react(-dom)?[@./-]/i, 'React'],
  [/vue[@./-]/i, 'Vue'],
  [/_next\//i, 'Next.js'],
  [/_astro\//i, 'Astro'],
  [/webflow/i, 'Webflow'],
  [/tailwind/i, 'Tailwind'],
  [/barba/i, 'Barba (page transitions)'],
  [/swiper/i, 'Swiper'],
  [/lottie/i, 'Lottie'],
  [/spline/i, 'Spline 3D'],
];

/** A compact, deterministic summary of one REA page inspection (what a model can read in one go). */
export function summarizeInspection(evidence: { normalized_result?: Inspection }): Record<string, unknown> {
  const r = evidence.normalized_result ?? {};
  const tags = new Map<string, number>();
  for (const n of r.dom?.nodes ?? []) if (n.node_type === 1 && n.node_name) tags.set(n.node_name.toLowerCase(), (tags.get(n.node_name.toLowerCase()) ?? 0) + 1);
  const topTags = [...tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([t, n]) => `${t}×${n}`);
  const byType = new Map<string, { n: number; bytes: number }>();
  const hosts = new Map<string, number>();
  for (const x of r.resources ?? []) {
    const k = x.type ?? 'Other';
    const cur = byType.get(k) ?? { n: 0, bytes: 0 };
    byType.set(k, { n: cur.n + 1, bytes: cur.bytes + (x.content_size ?? 0) });
    if (x.origin) hosts.set(x.origin, (hosts.get(x.origin) ?? 0) + 1);
  }
  const pageOrigin = (() => {
    try {
      return new URL(r.target?.url ?? '').origin;
    } catch {
      return '';
    }
  })();
  const scriptUrls = (r.scripts?.items ?? []).map((s) => s.url ?? '').filter(Boolean);
  const all = [...scriptUrls, ...(r.resources ?? []).map((x) => x.url ?? '')].join('\n');
  const stack = VENDORS.filter(([re]) => re.test(all)).map(([, name]) => name);
  const biggest = (r.resources ?? [])
    .slice()
    .sort((a, b) => (b.content_size ?? 0) - (a.content_size ?? 0))
    .slice(0, 8)
    .map((x) => `${x.type ?? '?'} ${Math.round((x.content_size ?? 0) / 1024)} КБ ${truncate(x.url ?? '', 110)}`);
  return {
    title: r.target?.title ?? '',
    url: r.target?.url ?? '',
    dom_nodes: r.dom?.total_nodes ?? 0,
    top_tags: topTags,
    resources: Object.fromEntries([...byType.entries()].map(([k, v]) => [k, `${v.n} шт, ${Math.round(v.bytes / 1024)} КБ`])),
    stack_guess: stack,
    third_party_hosts: [...hosts.entries()].filter(([o]) => o !== pageOrigin).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([o, n]) => `${o} (${n})`),
    scripts: (r.scripts?.items ?? []).slice(0, 12).map((s) => `${truncate(s.url ?? 'inline', 110)} ${Math.round((s.length ?? 0) / 1024)} КБ${s.source_map_url ? ' +sourcemap' : ''}${s.is_module ? ' module' : ''}`),
    biggest_resources: biggest,
    note: 'Статический срез: структура и состав страницы. Анимации и поведение по нему не видны, их смотри глазами или по скрипту.',
  };
}

const run = (file: string, args: string[], timeout: number): Promise<{ code: number; out: string; err: string }> =>
  new Promise((resolve) => {
    execFile(file, args, { timeout, maxBuffer: 30_000_000, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: String(stdout), err: String(stderr) });
    });
  });

const alive = async (): Promise<boolean> => {
  try {
    return (await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(2500) })).ok;
  } catch {
    return false;
  }
};

/** Starts the study browser if it is not up (a headless Chrome of its own, loopback only). */
async function ensureBrowser(): Promise<void> {
  if (await alive()) return;
  if (!existsSync(STUDY.chrome)) throw new Error('Chrome не найден');
  const child = spawn(STUDY.chrome, ['--headless=new', `--remote-debugging-port=${STUDY.port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${STUDY.profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  for (let i = 0; i < 20; i += 1) {
    await new Promise((r) => setTimeout(r, 750));
    if (await alive()) return;
  }
  throw new Error('браузер для изучения не запустился');
}

/** Opens a public page in the study browser, lets REA read it passively and closes the tab. */
export async function studySite(url: string): Promise<Record<string, unknown>> {
  const problem = studyUrlProblem(url);
  if (problem) throw new Error(problem);
  if (!existsSync(STUDY.node) || !existsSync(STUDY.rea)) throw new Error('REA не установлена (D:/Claude-work/rea-tool)');
  await ensureBrowser();
  const opened = (await (await fetch(`${endpoint}/json/new?${encodeURIComponent(url)}`, { method: 'PUT', signal: AbortSignal.timeout(10_000) })).json()) as { id?: string };
  if (!opened.id) throw new Error('страница не открылась');
  try {
    await new Promise((r) => setTimeout(r, 5000));
    const res = await run(STUDY.node, [STUDY.rea, 'inspect-web-page', endpoint, opened.id, '--format', 'json', '--observation-ms', '1500'], 90_000);
    if (res.code !== 0 && !res.out.trim()) throw new Error(truncate(res.err || 'REA ответила ошибкой', 300));
    const evidence = JSON.parse(res.out) as { normalized_result?: Inspection; message?: string };
    if (!evidence.normalized_result) throw new Error(truncate(String(evidence.message ?? res.out), 300));
    return summarizeInspection(evidence);
  } finally {
    await fetch(`${endpoint}/json/close/${opened.id}`, { signal: AbortSignal.timeout(5000) }).catch(() => undefined);
  }
}
