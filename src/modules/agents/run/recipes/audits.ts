import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { vaultService } from '@modules/notes/api';
import { truncate } from '@shared/text';
import { lintDraft, splitDrafts } from '../../mail/letter-style';
import { lettersCount } from '../letters-count';
import { OWNER_WAITS } from '../../owner-waits';
import { CODE_ROOTS } from '../tools';
import type { Ctx, Recipe } from './recipe';

/** The office checks itself: leaks of the brand, claims against facts, stale work, its own screens. */

export const BRAND_TERMS = ['S.3.X', 'S3X', 'Лливель', 'Llivel', 'Ossorio', 'Tenellia', 'Qennora', 'Void Chrome', 'сигил', 'sigil', 'Sacrum', 'Мастерская 47', 'layer00', 'ты внутри'];

/** Brand-world words inside the client demo sites (code and texts): leaks found by code, then judged. */
export function leakScan(c: Ctx): Recipe {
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
export function truthAudit(c: Ctx): Recipe {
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
  const stale = rows<{ id: number; title: string }>(`SELECT t.id, t.title FROM agent_tasks t WHERE ${OWNER_WAITS} AND t.updated_at < ?`, ago(24 * 60));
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
export function pivotMemo(c: Ctx): Recipe {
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

/** a question about the letters sent («писем» has no «письм» in it) */
const LETTERS = /пис(?:ьм|ем)|рассыл/i;

/** What the Analyst counts by code alone: the week, or the letters sent; null = another question. */
export function analystCount(title: string): 'week' | 'letters' | null {
  const t = title.toLowerCase();
  if (/недел/.test(t)) return 'week';
  return LETTERS.test(t) ? 'letters' : null;
}

/** The Strategist inside a goal's plan: that goal's own question on the same facts, not one more memo of the week. */
export function stageJudgement(c: Ctx): Recipe {
  const facts = pivotMemo(c).evidence;
  const letters = LETTERS.test(`${c.taskTitle} ${c.taskBrief}`) ? `\n\n${lettersCount(c.ctx.db)}` : '';
  return {
    ask: 'Ты стратег. Реши именно эту задачу, записку недели не пиши. Опирайся на вход задачи и на ДАННЫЕ. Порядок: 1) ответ в двух-трёх фразах; 2) причины или варианты по убыванию вероятности, у каждого — на какой цифре держится и как дёшево проверить; 3) что сделать первым и каким числом это измерить. Группу с пометкой «мало» доказательством не считай. Чего в данных нет, так и назови: «не измерено».',
    evidence: `${facts}${letters}`,
  };
}

/** The office as a user sees it: the same reads the window makes, timed. */
export function dogfoodRun(c: Ctx): Recipe {
  const checks: [string, () => unknown][] = [
    ['карта офиса (агенты)', () => c.svc.overview()],
    ['очередь задач', () => c.svc.tasks()],
    ['лента событий', () => c.svc.feed(80)],
    ['движки', () => c.svc.engineBook.engines((slot) => c.hasKey(slot))],
    ['«пока тебя не было»', () => c.svc.officeDay.away()],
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
  // the background jobs (speed checks, lead screening, mail): what broke silently is red here too
  const jobs = c.ctx.health.list();
  const broken = jobs.filter((j) => !j.ok && !j.outside);
  const when = (iso: string | null): string => iso?.slice(0, 16).replace('T', ' ') ?? '—';
  const pulse = jobs.length
    ? jobs.map((j) => `- ${j.label}: ${j.ok ? `ок (последний раз ${when(j.lastOkAt)})` : `${j.outside ? 'ЗАКРЫТО С ТОЙ СТОРОНЫ' : 'НЕ РАБОТАЕТ'} с ${when(j.failingSince)}: ${j.lastError}${j.hint ? ` → ${j.hint}` : ''}`}`)
    : ['- фоновые работы ещё ни разу не отчитались (после запуска нужно пару минут)'];
  const body = `${lines.join('\n')}\n\n**Фоновые работы**\n${pulse.join('\n')}`;
  return {
    ask: null,
    evidence: body,
    final: `**Испытание офиса как пользователем**\n\n${body}\n\nИтого: падает ${bad}, медленнее 300 мс ${slow} из ${checks.length}; фоновых работ сломано ${broken.length} из ${jobs.length}. Меряла в главном процессе, без окна.`,
  };
}

/** Weekly tidy-up report: what grows silently. */
export function janitorReport(c: Ctx): Recipe {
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
export function pipelineSummary(c: Ctx, taskBrief: string): Recipe | null {
  const m = /запуск #(\d+)/.exec(taskBrief);
  if (!m) return null;
  const rows = c.ctx.db.prepare("SELECT t.stage, t.title, t.status, t.result, a.name AS agent FROM agent_tasks t JOIN agents a ON a.id = t.agent_id WHERE t.run_id = ? AND t.status != 'running' ORDER BY t.stage").all(Number(m[1])) as { stage: number; title: string; status: string; result: string; agent: string }[];
  const lines = rows.filter((r) => r.title.indexOf('Итог конвейера') !== 0).map((r) => `**${r.stage + 1}. ${r.agent}: ${r.title}** (${r.status === 'waiting' ? 'ждёт «да»' : r.status === 'done' ? 'готово' : r.status})\n${truncate(r.result.replace(/\s+/g, ' '), 420)}`);
  const waiting = rows.filter((r) => r.status === 'waiting').length;
  return { ask: null, evidence: lines.join('\n'), final: `**Итог конвейера**\n\n${lines.join('\n\n')}\n\n${waiting ? `Ждёт твоего «да»: ${waiting}. Ничего не отправлено.` : 'Всё внутреннее, ничего не ждёт.'}` };
}

/** The border agent as the second stage of the letter conveyor: brand words in client drafts, by code. */
export function draftBorderCheck(c: Ctx, taskBrief: string): Recipe | null {
  const at = taskBrief.indexOf('Результат предыдущей стадии:');
  if (at < 0) return null;
  const text = taskBrief.slice(at + 'Результат предыдущей стадии:'.length);
  const found = BRAND_TERMS.filter((t) => text.toLowerCase().includes(t.toLowerCase()));
  c.emit('step', found.length ? `в черновиках найдено слов бренда: ${found.length}` : 'в черновиках слов бренда нет');
  const region = /Польш/.test(taskBrief) ? 'pl' : /США/.test(taskBrief) ? 'us' : null;
  const lint = region ? splitDrafts(text).flatMap((b) => lintDraft(b, region).map((i) => `${b.heading}: ${i}`)) : [];
  if (region) c.emit('step', lint.length ? `по стилю писем замечаний: ${lint.length}` : 'письма соответствуют стилю');
  const styleNote = region ? (lint.length ? `\n\n**Стиль писем: ЕСТЬ ЗАМЕЧАНИЯ**\n${lint.map((l) => `- ${l}`).join('\n')}\nПеред отправкой вернуть автору с замечанием.` : '\n\n**Стиль писем: чисто** (длина, цены, подвал, комплименты, родовые формы, подпись).') : '';
  const verdict0 = found.length ? `**Проверка границ: ЕСТЬ ЗАМЕЧАНИЯ.** В черновиках встречаются слова из мира бренда: ${found.join(', ')}. Убрать до отправки.` : '**Проверка границ: чисто.** Слов из мира бренда S.3.X. в клиентских черновиках нет.';
  const verdict = verdict0 + styleNote;
  return { ask: null, evidence: verdict, final: `${verdict}\n\n---\n${text.trim()}` };
}
