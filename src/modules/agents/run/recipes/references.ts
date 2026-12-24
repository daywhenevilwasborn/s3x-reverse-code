import { vaultService } from '@modules/notes/api';
import type { Ctx, Recipe } from './recipe';

/** Design references: new interfaces from a public gallery and the notes we already have. */

/** The interface works on the first page of recent.design's Interface section: `{ id, title }`, newest first, once each. */
export function parseRecentInterface(html: string): { id: string; title: string }[] {
  const ids = [...new Set([...html.matchAll(/href="\/i\/([a-z0-9]{7}-[a-z0-9-]+)"/g)].map((m) => m[1]!))];
  return ids.map((id) => ({ id, title: id.replace(/^[a-z0-9]{7}-/, '').replace(/-/g, ' ') }));
}

const RD_NOTE = 'recent.design · интерфейсы';

const RD_UA = 'S3X-REVERSE/0.1 (personal desk; reads public pages)';

const htmlText = (s: string): string => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

/**
 * The curator's weekly catch: the new work of recent.design's Interface section goes into one note of the system
 * folder, with what each piece is and its link. When the owner comes back to the look of REVERSE, the references wait there.
 * Code only: no model, one page and a description per new piece, with a pause between requests.
 */
export async function interfaceRefs(c: Ctx): Promise<Recipe> {
  const head = '**Референсы интерфейсов (recent.design)**';
  const res = await c.ctx.http('https://recent.design/?category=interface', { headers: { 'user-agent': RD_UA }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) return { ask: null, evidence: `HTTP ${res.status}`, final: `${head}\n\n- сайт не ответил (HTTP ${res.status}); следующая попытка через неделю` };
  const items = parseRecentInterface(await res.text()).slice(0, 24);
  const vault = vaultService(c.ctx);
  const rel = `${vault.zones().system}/${RD_NOTE}.md`;
  let note: { content: string; mtimeMs: number } | null = null;
  try {
    note = vault.read(rel);
  } catch {
    note = null;
  }
  const fresh = items.filter((i) => !note?.content.includes(`/i/${i.id}`));
  c.emit('tool', `на странице ${items.length}, новых для заметки ${fresh.length}`);
  const lines: string[] = [];
  for (const [n, item] of fresh.entries()) {
    if (n > 0) await c.ctx.clock.wait(1500);
    let desc = '';
    try {
      const page = await c.ctx.http(`https://recent.design/i/${item.id}`, { headers: { 'user-agent': RD_UA }, signal: AbortSignal.timeout(30_000) });
      if (page.ok) desc = htmlText(/<meta name="description" content="([^"]+)"/.exec(await page.text())?.[1] ?? '');
    } catch {
      desc = '';
    }
    lines.push(`- **${item.title}** — ${desc || 'без описания'} · https://recent.design/i/${item.id}`);
  }
  const day = c.ctx.clock.now().toISOString().slice(0, 10);
  if (lines.length) {
    const block = `\n## ${day}\n\n${lines.join('\n')}\n`;
    if (note) vault.write(rel, note.content + block, note.mtimeMs);
    else vault.create(RD_NOTE, `# ${RD_NOTE}\n\nКуратор раз в неделю кладёт сюда новые работы раздела Interface: материал к дизайну REVERSE, когда Lelouch к нему вернётся. Смотреть кадры удобнее на самих страницах.\n${block}`);
  }
  const body = lines.length ? lines.slice(0, 12).join('\n') + (lines.length > 12 ? `\n- …и ещё ${lines.length - 12}` : '') : '- новых работ за неделю нет';
  return { ask: null, evidence: body, final: `${head}\n\n${body}\n\n${lines.length ? `Добавлено в заметку «${RD_NOTE}» (папка системы): ${lines.length}.` : 'Заметка не менялась.'}` };
}

/** What lies in the references folder, by facts: titles, tags, the opening lines. The model groups it. */
export function referenceInventory(c: Ctx): Recipe {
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
