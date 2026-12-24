import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { RULE_BY_ID } from '@modules/quality/api';
import { truncate } from '@shared/text';
import { CODE_ROOTS } from '../tools';
import type { Ctx, Recipe } from './recipe';

/** What code can say about our demos and programs before a model reads them: sizes, viewport units, risky patterns. */

/** Site name → folder under D:/lab-showcase. */
export const DEMO_MAP: Record<string, string> = {
  MIRRA: 'demo-perfume',
  OKWIAT: 'demo-skincare',
  KRESKA: 'demo-tattoo',
  CIEMNIA: 'demo-photo',
  VELVET: 'demo-music',
  SHEAR: 'demo-shear',
  VEILCAST: 'demo-veilcast',
  OSTRZE: 'demo-barber',
  DOBA: 'demo-coffee',
  NORTHLOT: 'demo-auto',
  HALDEN: 'demo-halden',
};

interface CodeFacts {
  files: number;
  sourceKb: number;
  heavyMedia: string[];
  mediaMb: number;
  checks: string[];
}

/** Facts about one demo's source: weight, media, responsive and mobile habits, accessibility, third parties. By code, nothing guessed. */
export function codeMetrics(dir: string): CodeFacts {
  const skip = /(^|\/)(node_modules|\.git|dist|build|out|_backup|\.vite|coverage)(\/|$)|mediapipe|wasm|\.min\./;
  const facts = { files: 0, srcBytes: 0, mediaBytes: 0, heavy: [] as string[], vh100: 0, svh: 0, media: 0, reduced: 0, consoleLog: 0, todo: 0, innerHTML: 0, tryCatch: 0, scrollListeners: 0, passive: 0 };
  const hosts = new Set<string>();
  let html = '';
  let imgs = 0;
  let imgsNoAlt = 0;
  const walk = (d: string, rel: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (skip.test(r)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, r);
      else {
        facts.files += 1;
        const size = statSync(full).size;
        if (/\.(png|jpe?g|webp|avif|gif|mp4|webm|glb|gltf|hdr|mp3|ogg|wav)$/i.test(e.name)) {
          facts.mediaBytes += size;
          if (size > 700_000) facts.heavy.push(`${r} ${(size / 1e6).toFixed(1)} МБ`);
        } else if (/\.(html|css|js|mjs|ts|tsx|jsx)$/i.test(e.name) && size < 600_000) {
          facts.srcBytes += size;
          const text = readFileSync(full, 'utf8');
          if (/\.html$/i.test(e.name)) {
            if (!html) html = text;
            for (const m of text.matchAll(/<img\b[^>]*>/gi)) {
              imgs += 1;
              if (!/\balt\s*=/.test(m[0])) imgsNoAlt += 1;
            }
          }
          facts.vh100 += (text.match(/\b100vh\b/g) ?? []).length;
          facts.svh += (text.match(/\b\d*\.?\d*(svh|dvh|lvh)\b/g) ?? []).length;
          facts.media += (text.match(/@media/g) ?? []).length;
          facts.reduced += (text.match(/prefers-reduced-motion/g) ?? []).length;
          facts.consoleLog += (text.match(/console\.(log|debug)\(/g) ?? []).length;
          facts.todo += (text.match(/\b(TODO|FIXME|XXX)\b/g) ?? []).length;
          facts.innerHTML += (text.match(/\.innerHTML\s*=/g) ?? []).length;
          facts.tryCatch += (text.match(/\btry\s*\{/g) ?? []).length;
          facts.scrollListeners += (text.match(/addEventListener\(\s*['"](scroll|wheel|touchmove)['"]/g) ?? []).length;
          facts.passive += (text.match(/passive\s*:\s*true/g) ?? []).length;
          for (const m of text.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) if (!/(w3\.org|localhost|example\.com|schema\.org)/i.test(m[1]!)) hosts.add(m[1]!.toLowerCase());
        }
      }
    }
  };
  walk(dir, '');
  const has = (re: RegExp): boolean => re.test(html);
  const checks = [
    `HTML: lang ${has(/<html[^>]*\blang=/i) ? 'есть' : 'НЕТ'}; viewport ${has(/name=["']viewport/i) ? 'есть' : 'НЕТ'}; title ${has(/<title>[^<]+/i) ? 'есть' : 'НЕТ'}; description ${has(/name=["']description/i) ? 'есть' : 'НЕТ'}; og:image ${has(/property=["']og:image/i) ? 'есть' : 'НЕТ'}; h1 ${(html.match(/<h1\b/gi) ?? []).length}`,
    `картинки в HTML: ${imgs}, без alt: ${imgsNoAlt}`,
    `высота экрана: 100vh ×${facts.vh100}, svh/dvh ×${facts.svh}${facts.vh100 > 0 && facts.svh === 0 ? ' (на телефоне 100vh прыгает от адресной строки)' : ''}`,
    `адаптивность: @media ×${facts.media}; prefers-reduced-motion ×${facts.reduced}`,
    `слушатели scroll/wheel/touchmove: ${facts.scrollListeners}, из них passive: ${facts.passive}`,
    `код: console.log ×${facts.consoleLog}, TODO ×${facts.todo}, innerHTML= ×${facts.innerHTML}, try/catch ×${facts.tryCatch}`,
    `внешние хосты в коде: ${hosts.size ? [...hosts].slice(0, 8).join(', ') : 'нет'}`,
  ];
  return { files: facts.files, sourceKb: Math.round(facts.srcBytes / 1024), heavyMedia: facts.heavy.slice(0, 6), mediaMb: Math.round((facts.mediaBytes / 1e6) * 10) / 10, checks };
}

const demoDone = (c: Ctx): string[] => (c.svc.meta('demo_reviewed') ?? '').split(',').filter(Boolean);

export async function demoReview(c: Ctx): Promise<Recipe> {
  const text = `${c.taskTitle} ${c.taskBrief}`.toUpperCase();
  const order = ['KRESKA', 'CIEMNIA', 'VELVET', 'SHEAR', 'VEILCAST', 'OSTRZE', 'DOBA', 'NORTHLOT', 'HALDEN', 'MIRRA', 'OKWIAT'];
  const named = Object.keys(DEMO_MAP).filter((n) => text.includes(n));
  const done = demoDone(c);
  let pool = order.filter((n) => !done.includes(n));
  if (pool.length === 0) pool = order; // a full round is finished: start again
  const targets = (named.length && named.length <= 3 ? named : pool).slice(0, 3);
  const blocks: string[] = [];
  for (const name of targets) {
    c.emit('tool', `quality_run(demos/${DEMO_MAP[name]}) — проверка ${name}`);
    const out = await c.box.call('quality_run', JSON.stringify({ target: `D:/lab-showcase/${DEMO_MAP[name]}` }));
    const r = out?.result as { score?: number; counts?: Record<string, number>; findings?: { rule: string; count: number }[]; error?: string } | undefined;
    if (!out?.ok || !r || r.error) {
      blocks.push(`## ${name}\nпроверка не удалась: ${r?.error ?? 'нет ответа'}`);
      continue;
    }
    const lines = (r.findings ?? []).slice(0, 10).map((f) => `- ${RULE_BY_ID.get(f.rule)?.title ?? f.rule} (×${f.count})`);
    blocks.push(`## ${name} (${DEMO_MAP[name]})\nоценка ${r.score}/100, замечаний: высоких ${r.counts?.high ?? 0}, средних ${r.counts?.medium ?? 0}, низких ${r.counts?.low ?? 0}\n${lines.join('\n')}`);
    c.emit('step', `${name}: ${r.score}/100`);
  }
  for (let i = 0; i < targets.length; i += 1) {
    const name = targets[i]!;
    try {
      const f = codeMetrics(path.resolve(CODE_ROOTS.find((x) => x.id === 'demos')!.dir, DEMO_MAP[name]!));
      c.emit('tool', `код ${name}: ${f.files} файлов, исходники ${f.sourceKb} КБ, медиа ${f.mediaMb} МБ`);
      blocks.push(`## Код ${name}\nфайлов ${f.files}, исходники ${f.sourceKb} КБ, медиа ${f.mediaMb} МБ${f.heavyMedia.length ? `; тяжёлое (>0,7 МБ): ${f.heavyMedia.join('; ')}` : ''}\n${f.checks.map((x) => `- ${x}`).join('\n')}`);
    } catch (error) {
      blocks.push(`## Код ${name}\nне удалось прочитать: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  c.svc.setMeta('demo_reviewed', [...new Set([...demoDone(c), ...targets])].join(','));
  return {
    ask: 'Это результаты автоматической проверки качества (SEO, безопасность, доступность, скорость) и метрики исходного кода трёх демо-сайтов (вес, медиа, мобильные привычки, адаптивность, доступность, внешние запросы). Для каждого демо дай: вердикт одной строкой (что в коде крепко, что слабо) и ровно 3 правки по приоритету, каждая с цифрой или фактом из данных (например «100vh ×4 без svh»). Про дизайн и впечатление не говори: этого в данных нет. Чего в данных нет, не утверждай.',
    evidence: blocks.join('\n\n'),
  };
}

export async function qaChecks(c: Ctx): Promise<Recipe> {
  const lines: string[] = [];
  for (const name of ['typecheck', 'test'] as const) {
    c.emit('tool', `run_check(${name})`);
    const out = await c.box.call('run_check', JSON.stringify({ name }));
    const r = out?.result as { exit_code?: number; output_tail?: string; error?: string } | undefined;
    if (!out?.ok || !r || r.error) {
      lines.push(`${name}: не запустился (${r?.error ?? 'нет ответа'})`);
      continue;
    }
    const text = r.output_tail ?? '';
    // oxlint-disable-next-line eslint/no-control-regex -- strips terminal colour codes
    const strip = (t: string): string => t.replace(/\u001b\[[0-9;]*m/g, '').trim();
    const pick = (re: RegExp): string => strip(re.exec(text)?.[1] ?? '');
    const files = pick(/Test Files\s+([^\n]+)/);
    const tests = pick(/Tests\s+([^\n]+)/);
    const facts =
      name === 'test'
        ? [files && `файлов: ${files}`, tests && `тестов: ${tests}`].filter(Boolean).join('; ')
        : r.exit_code === 0
          ? 'ошибок типов нет'
          : truncate(strip(text.split('\n').filter((l) => /error TS/.test(l)).slice(0, 3).join(' | ')), 300);
    lines.push(`${name}: ${r.exit_code === 0 ? 'ЗЕЛЁНЫЙ' : `КРАСНЫЙ (код ${r.exit_code})`}${facts ? ` — ${facts}` : ''}`);
    c.emit('step', lines.at(-1)!);
  }
  return { ask: null, evidence: lines.join('\n'), final: `**Проверка кода REVERSE**\n\n${lines.map((l) => `- ${l}`).join('\n')}\n\nЧисла взяты из вывода команд, ничего не добавлено.` };
}

const PATTERNS: { id: string; why: string; re: RegExp; multi?: RegExp }[] = [
  { id: 'проглоченные ошибки', why: 'пустой catch или catch только с комментарием: поломка остаётся незамеченной', re: /(?!)/, multi: /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*\n\s*)*\}/g },
  { id: 'запуск процессов', why: 'child_process / execFile / spawn: проверить, нет ли пользовательского ввода в команде', re: /\b(execFile|execSync|spawn|exec)\s*\(|child_process/ },
  { id: 'shell: true', why: 'запуск через оболочку = риск инъекции команд', re: /shell:\s*true/ },
  { id: 'eval / new Function', why: 'исполнение строки как кода', re: /\beval\s*\(|new Function\s*\(/ },
  { id: 'innerHTML', why: 'вставка HTML = XSS, если там данные извне', re: /innerHTML|dangerouslySetInnerHTML/ },
  { id: 'SQL со вставкой строки', why: 'prepare() с ${...} внутри = возможная SQL-инъекция', re: /\.(prepare|exec)\(\s*`[^`]*\$\{(?!\s*(?:[A-Z][A-Z_0-9]{2,}|placeholders\(|sqlWhere|where\b|order\b|columns\b|table\b|cols\b|sql\b))/ },
  { id: 'http без TLS', why: 'ключ или данные по открытому каналу', re: /['"`]http:\/\/(?!localhost|127\.0\.0\.1|\[::1\])/ },
  { id: 'ключи и токены', why: 'где читаются и куда уходят секреты', re: /secrets\.(get|set)\(|apiKey|authorization|Bearer / },
  { id: 'настройки окна Electron', why: 'nodeIntegration / contextIsolation / sandbox / webSecurity', re: /nodeIntegration|contextIsolation|sandbox:|webSecurity|allowRunningInsecureContent/ },
  { id: 'обработчики IPC', why: 'вход из окна в главный процесс: проверка аргументов', re: /ipcMain\.(handle|on)\(/ },
  { id: 'переменные окружения', why: 'process.env: чем управляют снаружи', re: /process\.env/ },
];

function scanCode(rootDir: string, rootId: string, limitPerPattern = 6): Map<string, string[]> {
  const found = new Map<string, string[]>(PATTERNS.map((p) => [p.id, []]));
  const deny = /(^|\/)(node_modules|\.git|dist|build|out|release|coverage)(\/|$)|\.test\.[tj]sx?$|agents\/recipes\.ts$/;
  const walk = (dir: string, rel: string): void => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      const childRel = `${rel}/${d.name}`;
      if (deny.test(childRel)) continue;
      if (d.isDirectory()) walk(path.join(dir, d.name), childRel);
      else if (/\.(ts|tsx|js|mjs)$/.test(d.name)) {
        const full = path.join(dir, d.name);
        if (statSync(full).size > 600_000) continue;
        const text = readFileSync(full, 'utf8');
        text.split('\n').forEach((line, i) => {
          for (const p of PATTERNS) {
            const bucket = found.get(p.id)!;
            if (bucket.length < limitPerPattern && p.re.test(line)) bucket.push(`${childRel}:${i + 1}  ${truncate(line.trim(), 130)}`);
          }
        });
        for (const p of PATTERNS) {
          if (!p.multi) continue;
          const bucket = found.get(p.id)!;
          for (const m of text.matchAll(p.multi)) {
            if (bucket.length >= limitPerPattern) break;
            const line = text.slice(0, m.index).split('\n').length;
            bucket.push(`${childRel}:${line}  ${truncate(m[0].replace(/\s+/g, ' '), 100)}`);
          }
        }
      }
    }
  };
  walk(rootDir, rootId);
  return found;
}

export async function securityScan(c: Ctx): Promise<Recipe> {
  const root = CODE_ROOTS.find((r) => r.id === 'reverse')!;
  c.emit('tool', 'сканирование кода reverse/ по 10 шаблонам риска');
  const found = scanCode(path.resolve(root.dir), 'reverse');
  const blocks = PATTERNS.map((p) => {
    const hits = found.get(p.id) ?? [];
    return `### ${p.id} — ${p.why}\n${hits.length ? hits.map((h) => `- ${h}`).join('\n') : '- совпадений нет'}`;
  });
  c.emit('step', `найдено строк: ${[...found.values()].reduce((n, h) => n + h.length, 0)}`);
  return {
    ask: 'Это автоматический поиск мест, где у приложения REVERSE (Electron + SQLite) обычно бывают дыры. Совпадение не значит уязвимость. Для каждого блока с совпадениями оцени: безопасно / проверить / риск, одним предложением, со ссылкой на файл:строку из списка. «Риск» ставь, только если из самой строки видно, что в запрос, команду или HTML попадает значение снаружи (ввод пользователя, ответ сети, содержимое файла); константы, имена таблиц из кода и фиксированные команды это «безопасно». Не выдумывай строки, которых нет в списке; чего не видишь, пиши «не проверено». В конце: три главных пункта по важности.',
    evidence: blocks.join('\n\n'),
  };
}
