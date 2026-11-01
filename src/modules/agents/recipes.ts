import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { truncate } from '@shared/text';
import { RULE_BY_ID } from '../quality/rules';
import type { AppContext } from '@main/core/context';
import { leadsService } from '../leads/main';
import { vaultService } from '../notes/main';
import type { AgentsService } from './service';
import type { AgentToolbox } from './tools';
import { CODE_ROOTS } from './tools';

/**
 * Recipes: for work a program can do, a program does it. The model is asked once, at the end, to judge
 * what was found — instead of spending a dozen steps (and the day's tokens) walking there itself.
 */
export interface Recipe {
  /** what the model is asked to do with the evidence; null = the recipe's own text is the whole answer (no model at all) */
  ask: string | null;
  evidence: string;
  /** the final text when no model is needed */
  final?: string;
}

interface Ctx {
  ctx: AppContext;
  svc: AgentsService;
  hasKey: (slot: number) => boolean;
  taskTitle: string;
  taskBrief: string;
  box: AgentToolbox;
  emit: (kind: string, text: string) => void;
}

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

async function demoReview(c: Ctx): Promise<Recipe> {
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

async function qaChecks(c: Ctx): Promise<Recipe> {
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
  { id: 'проглоченные ошибки', why: 'пустой catch или catch только с комментарием: поломка остаётся незамеченной', re: /(?!)/, multi: /catch\s*(?:\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*\s*)*\}/g },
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

async function securityScan(c: Ctx): Promise<Recipe> {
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


/** Engines and today's budget, straight from the table: no model needed. */
function enginesReport(c: Ctx): Recipe {
  const rows = c.svc.engines((slot) => c.hasKey(slot));
  const lines = rows.map((e) => {
    const state = !e.enabled ? 'выключен' : !e.hasKey ? 'нет ключа' : e.cooldownUntil && new Date(e.cooldownUntil).getTime() > Date.now() ? `отдыхает до ${e.cooldownUntil}` : 'готов';
    const reqs = e.reqCap ? `${e.dayReq}/${e.reqCap} запросов` : `${e.dayReq} запросов`;
    const toks = e.tokenCap ? `${e.dayTokens}/${e.tokenCap} токенов` : `${e.dayTokens} токенов`;
    return `- №${e.slot} ${e.name} (${e.model}): ${state}; сегодня ${reqs}, ${toks}; всего ок ${e.ok}, сбоев ${e.fail}${e.lastError ? `; последняя ошибка: ${truncate(e.lastError.replace(/\s+/g, ' '), 120)}` : ''}`;
  });
  const ready = rows.filter((e) => e.enabled && e.hasKey).length;
  return { ask: null, evidence: lines.join('\n'), final: `**Движки**\n\n${lines.join('\n') || '- движков нет'}\n\nСо своим ключом и включено: ${ready}. Когда дневной лимит выбран, движок сам пропускается, работа идёт дальше на следующем.` };
}

/** The morning summary of the office: counts and what waits for a human. */
function morningSummary(c: Ctx): Recipe {
  const tasks = c.svc.tasks();
  const by = (st: string) => tasks.filter((t) => t.status === st);
  const waiting = by('waiting');
  const engines = enginesReport(c).final ?? '';
  const lines = [
    `в очереди ${by('queued').length}, в работе ${by('running').length}, ждут «да» ${waiting.length}, готово ${by('done').length}, сбоев ${by('failed').length}`,
    ...waiting.slice(0, 8).map((t) => `- ждёт «да»: ${t.agentName} — ${t.title}`),
    ...by('failed').slice(0, 5).map((t) => `- сбой: ${t.agentName} — ${t.title}`),
  ];
  return { ask: null, evidence: lines.join('\n'), final: `**Сводка офиса**\n\n${lines.join('\n')}\n\n${engines}` };
}

/** Next three leads within today's limits, with the letter REVERSE already composes for each: the model only checks and sharpens. Nothing is marked as sent. */
function lettersBatch(c: Ctx): Recipe {
  const leads = leadsService(c.ctx);
  const skip: number[] = [];
  const blocks: string[] = [];
  let state = 'ok';
  for (let i = 0; i < 3; i += 1) {
    const next = leads.next(skip);
    state = next.status;
    if (next.status !== 'ok' || !next.lead || !next.compose) break;
    skip.push(next.lead.id);
    const l = next.lead;
    const m = next.compose;
    c.emit('tool', `следующий лид: ${l.name} (${l.channel})`);
    blocks.push(
      [
        `## Лид #${l.id}: ${l.name}`,
        `канал: ${l.channel}; город: ${l.city || '—'}; ниша: ${l.niche || '—'}; язык: ${l.language}; сайт/ссылка: ${l.url || '—'}; контакт: ${l.contact || '—'}`,
        l.notes ? `заметки: ${truncate(l.notes, 400)}` : 'заметок нет',
        `вид отправки: ${m.kind}${m.followUpNumber ? ` №${m.followUpNumber}` : ''}; шаблон: ${m.templates.find((t) => t.id === m.templateId)?.name ?? '—'}`,
        m.missing.length ? `НЕ ЗАПОЛНЕНО в шаблоне: ${m.missing.join(', ')}` : '',
        m.unknown.length ? `неизвестные метки: ${m.unknown.join(', ')}` : '',
        m.subject ? `Тема: ${m.subject}` : '',
        `Текст:\n${m.text}`,
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  if (blocks.length === 0) {
    const why = state === 'limit' ? 'дневной лимит отправок исчерпан' : state === 'empty' ? 'в очереди нет лидов' : 'лиды не выбраны';
    return { ask: null, evidence: why, final: `**Письма лидов**\n\nСегодня писем не готовлю: ${why}.` };
  }
  return {
    ask: 'Выше черновики писем, которые REVERSE собрал из шаблонов для следующих лидов. Для КАЖДОГО лида: 1) одной строкой проверь: подставлены ли данные, нет ли пустых меток, подходит ли язык и тон канала; 2) дай улучшенную версию (тема + текст), добавь одну конкретную причину обращения ТОЛЬКО из данных лида (ниша, город, заметки, ссылка). Ничего не выдумывай про их бизнес: если данных нет, оставь общий текст. Одно письмо, без напоминаний. Подпись, подвал, цены, условия и ссылки из шаблона оставь дословно, ничего не добавляй от себя о нас (кто мы, где работали, что делали): таких данных у тебя нет. Метки вроде [Your Name] не изобретай: если подпись в шаблоне есть, оставь её как есть. Отправку не выполняй: это черновики для подтверждения.',
    evidence: blocks.join('\n\n'),
  };
}

/** What lies in the references folder, by facts: titles, tags, the opening lines. The model groups it. */
function referenceInventory(c: Ctx): Recipe {
  const vault = vaultService(c.ctx);
  const notes = vault.scan().notes.filter((n) => n.path.startsWith('⚡Llivel/inspo/') && !n.path.includes('/owasp-cheatsheets/') && !n.path.endsWith('agent-rules.md'));
  c.emit('tool', `в папке references: ${notes.length} заметок`);
  const lines: string[] = [];
  for (const n of notes.slice(0, 48)) {
    let head = '';
    try {
      head = vault.read(n.path).content.replace(/^---[\s\S]*?---/, '').replace(/\s+/g, ' ').trim().slice(0, 110);
    } catch {
      head = '';
    }
    lines.push(`- ${n.path.replace('⚡Llivel/inspo/', '')} | ${n.title}${n.tags.length ? ` | #${n.tags.slice(0, 4).join(' #')}` : ''} | ${head}`);
  }
  return {
    ask: 'Это инвентаризация папки референсов Lelouch (названия, теги, начало текста). Сгруппируй по темам (сайты, видео и motion, одежда и бренд, кофейня, лого, инструменты и шаблоны, прочее). Для каждой группы: что там есть (по названиям), какой механизм или приём там главный (если это видно из строк), чей это мир: бренд S.3.X. / клиентские работы / нейтрально. В конце предложи структуру библиотеки: 5-7 папок или тегов и по какому правилу файл туда попадает. Опирайся только на строки списка; чего по ним не понять, пометь «нужно открыть файл».',
    evidence: lines.join('\n') || 'папка пуста или закрыта',
  };
}

const BRAND_TERMS = ['S.3.X', 'S3X', 'Лливель', 'Llivel', 'Ossorio', 'Tenellia', 'Qennora', 'Void Chrome', 'сигил', 'sigil', 'Sacrum', 'Мастерская 47', 'layer00', 'ты внутри'];

/** Brand-world words inside the client demo sites (code and texts): leaks found by code, then judged. */
function leakScan(c: Ctx): Recipe {
  const root = CODE_ROOTS.find((r) => r.id === 'demos')!;
  const dir = path.resolve(root.dir);
  const deny = /(^|\/)(node_modules|\.git|dist|build|out|release|_backup|_covers|_covers169|_covers_en|_rec|_refs|audio_refs|deploy-extra|hub\/assets|mediapipe|wasm|vendor|draco|basis)(\/|$)|\.min\.|\.wasm|-bundle\./;
  const hits = new Map<string, string[]>(BRAND_TERMS.map((t) => [t, []]));
  let files = 0;
  const walk = (d: string, rel: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const childRel = `${rel}/${e.name}`;
      if (deny.test(childRel)) continue;
      if (e.isDirectory()) {
        if (rel === 'demos' && !/^(demo-|hub$)/.test(e.name)) continue;
        walk(path.join(d, e.name), childRel);
      } else if (/\.(html|tsx?|jsx?|css|json|md|txt)$/i.test(e.name)) {
        const full = path.join(d, e.name);
        if (statSync(full).size > 150_000 || /package-lock/.test(e.name)) continue;
        files += 1;
        readFileSync(full, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            const low = line.toLowerCase();
            for (const term of BRAND_TERMS) {
              const bucket = hits.get(term)!;
              if (bucket.length < 5 && low.includes(term.toLowerCase())) bucket.push(`${childRel}:${i + 1}  ${truncate(line.trim(), 110)}`);
            }
          });
      }
    }
  };
  walk(dir, 'demos');
  c.emit('tool', `просмотрено файлов: ${files}`);
  const found = [...hits.entries()].filter(([, v]) => v.length);
  const blocks = found.map(([term, v]) => `### «${term}»\n${v.map((x) => `- ${x}`).join('\n')}`);
  if (found.length === 0) return { ask: null, evidence: 'утечек не найдено', final: `**Карта границ**\n\nПросмотрено файлов демо-сайтов: ${files}. Слов из мира бренда (${BRAND_TERMS.length} шаблонов) не найдено: утечек нет.` };
  c.emit('step', `совпадений по ${found.length} словам`);
  return {
    ask: `Выше строки из клиентских демо-сайтов, где встречаются слова из мира бренда S.3.X. (просмотрено файлов: ${files}). Для каждого блока оцени: «утечка» (бренд-референс виден посетителю или прямо назван в коде для клиента), «случайное совпадение» (обычное слово или служебное имя) или «проверить». Дай ссылку файл:строка из списка. Не придумывай строки вне списка. В конце: что исправить в первую очередь.`,
    evidence: blocks.join('\n\n'),
  };
}

/** Daily truth audit: what the office shows vs what the database proves. By code only. */
function truthAudit(c: Ctx): Recipe {
  const db = c.ctx.db;
  const now = c.ctx.clock.now();
  const ago = (minutes: number): string => new Date(now.getTime() - minutes * 60_000).toISOString();
  const rows = <T,>(sql: string, ...p: unknown[]): T[] => db.prepare(sql).all(...p) as T[];
  const findings: string[] = [];
  const ideas: string[] = [];

  const stuck = rows<{ id: number; title: string }>("SELECT id, title FROM agent_tasks WHERE status = 'running' AND updated_at < ?", ago(20));
  if (stuck.length) {
    findings.push(`зависшие задачи «в работе» дольше 20 минут: ${stuck.map((t) => `#${t.id} ${t.title}`).join('; ')}`);
    ideas.push('Сбросить зависшие задачи в очередь автоматически, если нет событий дольше 20 минут.');
  }
  const stale = rows<{ id: number; title: string }>("SELECT id, title FROM agent_tasks WHERE status = 'waiting' AND updated_at < ?", ago(24 * 60));
  if (stale.length) findings.push(`ждут «да» больше суток: ${stale.map((t) => `#${t.id} ${t.title}`).join('; ')}`);
  const empty = rows<{ id: number; title: string }>("SELECT id, title FROM agent_tasks WHERE status = 'done' AND length(result) < 20");
  if (empty.length) {
    findings.push(`«готово» без результата: ${empty.map((t) => `#${t.id} ${t.title}`).join('; ')}`);
    ideas.push('Не позволять статус «готово» при пустом результате.');
  }
  const old = rows<{ n: number }>("SELECT COUNT(*) AS n FROM agent_tasks WHERE status = 'queued' AND created_at < ?", ago(24 * 60))[0]?.n ?? 0;
  if (old > 3) findings.push(`в очереди дольше суток: ${old} задач`);
  const dead = rows<{ name: string; ok_count: number; fail_count: number; last_error: string }>('SELECT name, ok_count, fail_count, last_error FROM agent_engines WHERE ok_count = 0 AND fail_count >= 3');
  for (const e of dead) {
    findings.push(`движок «${e.name}»: 0 удач при ${e.fail_count} сбоях (${truncate(e.last_error.replace(/\s+/g, ' '), 100)})`);
    ideas.push(`Проверить ключ и модель у движка «${e.name}» или убрать его.`);
  }
  const errors = rows<{ name: string; n: number }>("SELECT a.name AS name, COUNT(*) AS n FROM agent_events e JOIN agents a ON a.id = e.agent_id WHERE e.kind = 'error' AND e.created_at > ? GROUP BY a.name ORDER BY n DESC LIMIT 5", ago(24 * 60));
  if (errors.length) findings.push(`ошибки за сутки: ${errors.map((e) => `${e.name} ×${e.n}`).join(', ')}`);
  const idle = rows<{ name: string }>("SELECT a.name AS name FROM agents a WHERE NOT EXISTS (SELECT 1 FROM agent_tasks t WHERE t.agent_id = a.id AND t.created_at > ?)", ago(7 * 24 * 60));
  if (idle.length) {
    findings.push(`агенты без задач за неделю: ${idle.map((a) => a.name).join(', ')}`);
    ideas.push('Дать простаивающим агентам регулярную рутину или объединить роли.');
  }
  const slugs = new Set(rows<{ slug: string }>('SELECT slug FROM agents').map((a) => a.slug));
  const badLanes = rows<{ slug: string; feeds: string }>('SELECT slug, feeds FROM agents').flatMap((a) => (JSON.parse(a.feeds) as string[]).filter((f) => !slugs.has(f)).map((f) => `${a.slug}→${f}`));
  if (badLanes.length) findings.push(`линии передачи в никуда: ${badLanes.join(', ')}`);
  const unread = rows<{ n: number }>("SELECT COUNT(*) AS n FROM agent_tasks WHERE status = 'failed'")[0]?.n ?? 0;
  if (unread) {
    findings.push(`задач в сбое: ${unread}`);
    ideas.push('Разобрать сбойные задачи: вернуть в очередь с замечанием или закрыть.');
  }

  const body = findings.length ? findings.map((f) => `- ${f}`).join('\n') : '- расхождений не найдено: всё, что офис показывает, подтверждено базой';
  const next = ideas.length ? `\n\n**Предложения (ждут решения человека):**\n${ideas.map((i, n) => `${n + 1}. ${i}`).join('\n')}` : '';
  return { ask: null, evidence: body, final: `**Аудит правды офиса**\n\n${body}${next}\n\nВсе числа взяты из базы на момент запуска. Красное не закрашено.` };
}

/** Weekly pivot memo: facts about outreach and offers, then one model call for the judgement. */
function pivotMemo(c: Ctx): Recipe {
  const db = c.ctx.db;
  const q = <T,>(sql: string): T[] => db.prepare(sql).all() as T[];
  const leads = q<{ channel: string; status: string; n: number }>('SELECT channel, status, COUNT(*) AS n FROM leads GROUP BY channel, status ORDER BY channel, n DESC');
  const sent = q<{ channel: string; kind: string; n: number }>("SELECT channel, kind, COUNT(*) AS n FROM outreach_log WHERE sent_at > datetime('now', '-30 days') GROUP BY channel, kind");
  const bids = q<{ status: string; n: number; sum: number }>('SELECT status, COUNT(*) AS n, ROUND(SUM(price)) AS sum FROM bids GROUP BY status');
  const lines = [
    'ЛИДЫ по каналу и статусу:',
    ...leads.map((l) => `- ${l.channel} / ${l.status}: ${l.n}`),
    'ОТПРАВЛЕНО за 30 дней:',
    ...(sent.length ? sent.map((s) => `- ${s.channel} / ${s.kind}: ${s.n}`) : ['- ничего']),
    'ОФЕРТЫ по статусу (сумма):',
    ...(bids.length ? bids.map((b) => `- ${b.status}: ${b.n} шт, ${b.sum ?? 0}`) : ['- нет']),
  ];
  c.emit('tool', `лидов: ${leads.reduce((n, l) => n + l.n, 0)}, отправок за 30 дней: ${sent.reduce((n, s) => n + s.n, 0)}`);
  return {
    ask: 'Ты стратег небольшой студии сайтов (один человек + офис агентов). Ниже цифры из REVERSE: лиды, отправленные письма, оферты. Составь записку на неделю: 1) три вывода строго по цифрам (если выборка мала, так и скажи); 2) что удвоить; 3) что остановить или переделать; 4) один недельный эксперимент с критерием успеха. Доход не обещай. Если данных мало, предложи, какие данные начать собирать.',
    evidence: lines.join('\n'),
  };
}

/** The office as a user sees it: the same reads the window makes, timed. */
function dogfoodRun(c: Ctx): Recipe {
  const checks: [string, () => unknown][] = [
    ['карта офиса (агенты)', () => c.svc.overview()],
    ['очередь задач', () => c.svc.tasks()],
    ['лента событий', () => c.svc.feed(80)],
    ['движки', () => c.svc.engines((slot) => c.hasKey(slot))],
    ['«пока тебя не было»', () => c.svc.away()],
    ['одна карточка агента', () => c.svc.detail(c.svc.overview()[0]!.id)],
    ['бриф агента', () => c.svc.brief(c.svc.overview()[0]!.id)],
  ];
  const lines: string[] = [];
  let bad = 0;
  let slow = 0;
  for (const [name, fn] of checks) {
    const t0 = performance.now();
    try {
      fn();
      const ms = Math.round(performance.now() - t0);
      if (ms > 300) slow += 1;
      lines.push(`- ${name}: ${ms > 300 ? 'МЕДЛЕННО' : 'ок'} (${ms} мс)`);
    } catch (error) {
      bad += 1;
      lines.push(`- ${name}: ПАДАЕТ (${truncate(error instanceof Error ? error.message : String(error), 120)})`);
    }
  }
  c.emit('step', `запросов: ${checks.length}, падают: ${bad}, медленные: ${slow}`);
  return { ask: null, evidence: lines.join('\n'), final: `**Испытание офиса как пользователем**\n\n${lines.join('\n')}\n\nИтого: падает ${bad}, медленнее 300 мс ${slow} из ${checks.length}. Меряла в главном процессе, без окна.` };
}

/** Weekly tidy-up report: what grows silently. */
function janitorReport(c: Ctx): Recipe {
  const db = c.ctx.db;
  const n = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;
  const old = new Date(c.ctx.clock.now().getTime() - 30 * 86_400_000).toISOString();
  const lines = [
    `событий в ленте: ${n('SELECT COUNT(*) AS n FROM agent_events')} (хранится до 2000 последних)`,
    `задач всего: ${n('SELECT COUNT(*) AS n FROM agent_tasks')}, старше 30 дней и закрытых: ${(db.prepare("SELECT COUNT(*) AS n FROM agent_tasks WHERE status IN ('done','failed') AND updated_at < ?").get(old) as { n: number }).n}`,
    `обратной связи записано: ${n('SELECT COUNT(*) AS n FROM agent_feedback')}`,
    `в очереди с сохранённым шагом (контрольные точки): ${n("SELECT COUNT(*) AS n FROM agent_tasks WHERE checkpoint != ''")}`,
  ];
  let notes = 0;
  try {
    notes = vaultService(c.ctx).scan().notes.filter((x) => x.path.includes('/REVERSE/office')).length;
  } catch {
    notes = 0;
  }
  lines.push(`заметок-результатов в Obsidian (REVERSE/office): ${notes}`);
  const ideas: string[] = [];
  if (n("SELECT COUNT(*) AS n FROM agent_tasks WHERE status = 'failed'") > 5) ideas.push('Закрыть или вернуть в очередь накопившиеся сбойные задачи.');
  if (notes > 60) ideas.push('Разобрать старые заметки-результаты в Obsidian: перенести важное в проекты, остальное в архив.');
  if (n('SELECT COUNT(*) AS n FROM agent_events') > 1800) ideas.push('Лента близка к пределу 2000: старые события вытесняются, если нужна история, выгрузить.');
  const body = lines.map((l) => `- ${l}`).join('\n');
  const tail = ideas.length ? `\n\n**Что можно убрать (решает человек):**\n${ideas.map((i, k) => `${k + 1}. ${i}`).join('\n')}` : '\n\nПока чистить нечего.';
  return { ask: null, evidence: body, final: `**Уборка: что копится**\n\n${body}${tail}` };
}

/** The last stage of a conveyor: one page from the real results of its stages. */
function pipelineSummary(c: Ctx, taskBrief: string): Recipe | null {
  const m = /запуск #(\d+)/.exec(taskBrief);
  if (!m) return null;
  const rows = c.ctx.db.prepare("SELECT t.stage, t.title, t.status, t.result, a.name AS agent FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.run_id = ? AND t.status != 'running' ORDER BY t.stage").all(Number(m[1])) as { stage: number; title: string; status: string; result: string; agent: string }[];
  const lines = rows.filter((r) => r.title.indexOf('Итог конвейера') !== 0).map((r) => `**${r.stage + 1}. ${r.agent}: ${r.title}** (${r.status === 'waiting' ? 'ждёт «да»' : r.status === 'done' ? 'готово' : r.status})\n${truncate(r.result.replace(/\s+/g, ' '), 420)}`);
  const waiting = rows.filter((r) => r.status === 'waiting').length;
  return { ask: null, evidence: lines.join('\n'), final: `**Итог конвейера**\n\n${lines.join('\n\n')}\n\n${waiting ? `Ждёт твоего «да»: ${waiting}. Ничего не отправлено.` : 'Всё внутреннее, ничего не ждёт.'}` };
}

/** The border agent as the second stage of the letter conveyor: brand words in client drafts, by code. */
function draftBorderCheck(c: Ctx, taskBrief: string): Recipe | null {
  const at = taskBrief.indexOf('Результат предыдущей стадии:');
  if (at < 0) return null;
  const text = taskBrief.slice(at + 'Результат предыдущей стадии:'.length);
  const found = BRAND_TERMS.filter((t) => text.toLowerCase().includes(t.toLowerCase()));
  c.emit('step', found.length ? `в черновиках найдено слов бренда: ${found.length}` : 'в черновиках слов бренда нет');
  const verdict = found.length ? `**Проверка границ: ЕСТЬ ЗАМЕЧАНИЯ.** В черновиках встречаются слова из мира бренда: ${found.join(', ')}. Убрать до отправки.` : '**Проверка границ: чисто.** Слов из мира бренда S.3.X. в клиентских черновиках нет.';
  return { ask: null, evidence: verdict, final: `${verdict}\n\n---\n${text.trim()}` };
}

/** Sends and meters of today straight from the leads module: nothing guessed. */
function ledgerDay(c: Ctx): Recipe {
  const snap = leadsService(c.ctx).snapshot();
  const meters = snap.meters.map((m) => `- ${m.channel}: отправлено ${m.sent} из ${m.limit}`);
  const db = c.ctx.db;
  const day = (offset: number): string => new Date(c.ctx.clock.now().getTime() - offset * 86_400_000).toISOString().slice(0, 10);
  const sent = (d: string): number => (db.prepare("SELECT COUNT(*) AS n FROM outreach_log WHERE substr(sent_at, 1, 10) = ?").get(d) as { n: number }).n;
  const lines = [`сегодня отправлено: ${sent(day(0))}, вчера: ${sent(day(1))}`, `follow-up к сроку: ${snap.followUpsDue}, в очереди: ${snap.queued}, ещё можно сегодня: ${snap.contactable}`, ...meters];
  const body = lines.map((l) => (l.startsWith('-') ? l : `- ${l}`)).join('\n');
  return { ask: null, evidence: body, final: `**Учёт отправок**\n\n${body}\n\nЧисла из REVERSE (лиды, журнал отправок). Отметки об отправке ставит человек.` };
}

/** Last 7 days vs the 7 before, by channel and by results. Code only; the strategist judges it. */
function weeklyStats(c: Ctx): Recipe {
  const db = c.ctx.db;
  const since = (d: number): string => new Date(c.ctx.clock.now().getTime() - d * 86_400_000).toISOString();
  const rows = (a: number, b: number): { channel: string; n: number }[] =>
    db.prepare('SELECT channel, COUNT(*) AS n FROM outreach_log WHERE sent_at > ? AND sent_at <= ? GROUP BY channel ORDER BY n DESC').all(since(a), since(b)) as { channel: string; n: number }[];
  const fmt = (r: { channel: string; n: number }[]): string => (r.length ? r.map((x) => `${x.channel} ${x.n}`).join(', ') : 'ничего');
  const status = db.prepare('SELECT status, COUNT(*) AS n FROM leads GROUP BY status ORDER BY n DESC').all() as { status: string; n: number }[];
  const bids = db.prepare('SELECT status, COUNT(*) AS n FROM bids GROUP BY status').all() as { status: string; n: number }[];
  const lines = [`отправлено за последние 7 дней: ${fmt(rows(7, 0))}`, `за 7 дней до этого: ${fmt(rows(14, 7))}`, `лиды по статусам: ${status.map((x) => `${x.status} ${x.n}`).join(', ') || 'нет'}`, `оферты: ${bids.map((x) => `${x.status} ${x.n}`).join(', ') || 'нет'}`];
  const body = lines.map((l) => `- ${l}`).join('\n');
  return { ask: null, evidence: body, final: `**Цифры недели**\n\n${body}\n\nСравнение без выводов: выводы делает Стратег.` };
}

/** Fresh orders worth a look, scored by the gigs module. */
function freshGigs(c: Ctx): Recipe {
  const since = new Date(c.ctx.clock.now().getTime() - 36 * 3_600_000).toISOString();
  const rows = c.ctx.db.prepare("SELECT title, company, budget, url, score, source FROM gigs WHERE status = 'new' AND fetched_at > ? ORDER BY score DESC LIMIT 8").all(since) as { title: string; company: string; budget: string; url: string; score: number; source: string }[];
  const body = rows.length ? rows.map((g) => `- [${g.score}] ${g.title}${g.company ? ` · ${g.company}` : ''}${g.budget ? ` · ${g.budget}` : ''} (${g.source}) ${g.url}`).join('\n') : '- свежих заказов за последние сутки нет (или ленты не отвечали)';
  return { ask: null, evidence: body, final: `**Свежие заказы**\n\n${body}\n\nОценка и фильтр у модуля «Заказы»; отклик отправляет человек.` };
}

/** What changed in the vault this week: titles only, nothing private is opened. */
function memoryDigest(c: Ctx): Recipe {
  const notes = vaultService(c.ctx).scan().notes;
  const week = c.ctx.clock.now().getTime() - 7 * 86_400_000;
  const fresh = notes.filter((n) => n.mtimeMs > week).sort((a, b) => b.mtimeMs - a.mtimeMs);
  const byFolder = new Map<string, number>();
  for (const n of fresh) byFolder.set(n.folder || '.', (byFolder.get(n.folder || '.') ?? 0) + 1);
  const lines = [`заметок в зоне системы: ${notes.length}, изменено за неделю: ${fresh.length}`, ...[...byFolder.entries()].slice(0, 6).map(([f, n]) => `папка ${f}: ${n}`), ...fresh.slice(0, 10).map((n) => `• ${n.title} (${n.path})`)];
  const body = lines.join('\n');
  return { ask: null, evidence: body, final: `**Память за неделю**\n\n${body}\n\nСмотрю только то, что открыто системе. Личное в корне хранилища не читается.` };
}

/** True when the task is finished by code alone, so it can run even when every engine is resting. */
export function isCodeOnly(slug: string, title: string, brief: string): boolean {
  const text = `${title} ${brief}`.toLowerCase();
  return (slug === 'qa' && /typecheck|run_check|тест/.test(text)) || slug === 'dispatcher' || (slug === 'llivel' && /сводк/.test(text)) || slug === 'auditor' || slug === 'dogfood' || slug === 'janitor' || slug === 'ledger' || slug === 'analyst' || (slug === 'hunter' && /заказ/i.test(text)) || (slug === 'memory' && /памят|дайджест/i.test(text)) || (slug === 'border' && /Результат предыдущей стадии/.test(brief)) || (slug === 'llivel' && /Итог конвейера/.test(title));
}

/** The recipe for a task, or null when the agent should simply work with tools. */
export async function pickRecipe(slug: string, c: Ctx): Promise<Recipe | null> {
  const text = `${c.taskTitle} ${c.taskBrief}`.toLowerCase();
  if (slug === 'qa' && /typecheck|run_check|тест/.test(text)) return qaChecks(c);
  if (slug === 'demo-reviewer' && /демо|demo|quality_run/.test(text)) return demoReview(c);
  if (slug === 'security' && /аудит|owasp|код/.test(text)) return securityScan(c);
  if (slug === 'dispatcher') return enginesReport(c);
  if (slug === 'ledger') return ledgerDay(c);
  if (slug === 'analyst') return weeklyStats(c);
  if (slug === 'hunter' && /заказ/.test(text)) return freshGigs(c);
  if (slug === 'memory' && /памят|дайджест/.test(text)) return memoryDigest(c);
  if (slug === 'auditor') return truthAudit(c);
  if (slug === 'dogfood') return dogfoodRun(c);
  if (slug === 'janitor') return janitorReport(c);
  if (slug === 'strategist') return pivotMemo(c);
  if (slug === 'curator' && /библиот|референс|стил/.test(text)) return referenceInventory(c);
  if (slug === 'border') return draftBorderCheck(c, c.taskBrief) ?? leakScan(c);
  if (slug === 'llivel' && /Итог конвейера/.test(c.taskTitle)) return pipelineSummary(c, c.taskBrief);
  if (slug === 'letters' && /лид|письм/.test(text)) return lettersBatch(c);
  if (slug === 'llivel' && /сводк/.test(text)) return morningSummary(c);
  return null;
}
