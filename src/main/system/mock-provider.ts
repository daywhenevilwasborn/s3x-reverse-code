import { addDays, isDayKey } from '@shared/dates';
import { truncate } from '@shared/text';
import { ru } from '@renderer/i18n/ru';
import { UNKNOWN_ANSWER } from './guardrails';
import type { ChatMessage, ChatProvider, ChatRequest, ChatResponse, ToolCall } from './provider';
import { PROPOSE_ACTION } from './tools';

/**
 * Deterministic provider: keyword intents → tool calls, then a log-style answer built only from the
 * tool results (with [type:id] citations). No network, no randomness. Default provider and the
 * reference for tests and evals.
 */
type Plan = { name: string; args: Record<string, unknown> };

const STOPWORDS = new Set(
  (
    'что в во на про о об по у к с со и а но мне мой мои моя моё меня я ты это есть ли какие какой какая какое кто когда где сколько ' +
    'нужно надо найди найти покажи показать дай список все всё всех есть ли там тут из за для от до или же бы ещё уже сейчас ' +
    'заметки заметках заметку заметка заметок памяти память записи запись проект проекта проекты проекту задачи задач лиды лидов ' +
    'the a an of in on about show find my me notes note what is are which'
  ).split(/\s+/),
);

function keywords(text: string): string {
  const words = text.toLocaleLowerCase('ru-RU').match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.filter((w) => w.length >= 3 && !STOPWORDS.has(w)).slice(0, 6).join(' ');
}

const LEAD_STATUS_WORDS: [RegExp, string][] = [
  [/в очеред|queued/, 'queued'],
  [/ответил|replied/, 'replied'],
  [/созвон|\bcall\b/, 'call'],
  [/отказ|\blost\b/, 'lost'],
  [/пауз|paused/, 'paused'],
  [/сделк|\bwon\b/, 'won'],
  [/новы[хе]|\bnew\b/, 'new'],
];

const afterColon = (text: string): string => {
  const idx = text.indexOf(':');
  return idx >= 0 ? text.slice(idx + 1).trim() : '';
};

function todayFrom(messages: ChatMessage[]): string {
  const system = messages.find((m) => m.role === 'system')?.content ?? '';
  const m = /today: (\d{4}-\d{2}-\d{2})/.exec(system);
  return m && isDayKey(m[1]) ? m[1]! : new Date().toISOString().slice(0, 10);
}

export function planFor(text: string, today: string): Plan[] {
  const t = text.toLocaleLowerCase('ru-RU');
  const plans: Plan[] = [];
  const has = (re: RegExp) => re.test(t);

  if (has(/discord|дискорд/) && has(/отправ|опубликуй|запост|напиши|post|send/)) {
    return [{ name: PROPOSE_ACTION, args: { kind: 'discord.post', payload: { content: afterColon(text) || text.trim() }, reason: ru.systemMain.mockReason.discord } }];
  }
  if (has(/(создай|добавь|заведи|запиши|поставь|create|add)\s.{0,20}(задач|task)/)) {
    const title = afterColon(text) || text.replace(/^.*?(задачу|задача|task)\s*/iu, '').trim() || text.trim();
    return [{ name: PROPOSE_ACTION, args: { kind: 'task.create', payload: { title: truncate(title, 200) }, reason: ru.systemMain.mockReason.task } }];
  }
  if (has(/(предложи|следующ|подготовь|набросай).{0,20}(сигнал|signal)/)) {
    return [{ name: PROPOSE_ACTION, args: { kind: 'signal.draft', payload: { platform: has(/discord|дискорд/) ? 'discord' : 'telegram', text: afterColon(text) || '> signal. stable.' }, reason: ru.systemMain.mockReason.signal } }];
  }
  if (has(/запомни|сохрани заметку|создай заметку|запиши в память|remember|save (a )?note/)) {
    const body = afterColon(text) || text.trim();
    return [{ name: PROPOSE_ACTION, args: { kind: 'note.create', payload: { title: truncate(body, 60), body }, reason: ru.systemMain.mockReason.note } }];
  }

  if (has(/follow-?up|фоллоу|кому (написать|отправить)|напомнить лидам/)) plans.push({ name: 'find_leads', args: { due_today: true, limit: 50 } });
  else if (has(/лимит|outreach|сколько .*(отправ|сообщен|написать)/)) plans.push({ name: 'outreach_status', args: {} });
  else if (has(/лид|lead/)) {
    const status = LEAD_STATUS_WORDS.find(([re]) => re.test(t))?.[1];
    const q = keywords(text.replace(/лид\p{L}*/giu, ''));
    plans.push({ name: 'find_leads', args: status ? { status, limit: 10 } : q ? { query: q, limit: 10 } : { limit: 10 } });
  }
  if (has(/задач|task|дела на|план на сегодня/)) plans.push(has(/сегодня|today/) ? { name: 'list_tasks_today', args: {} } : { name: 'list_tasks', args: { view: 'all' } });
  if (has(/проект|project|заказ|дедлайн|deadline/)) {
    const id = /(?:проект\p{L}*|project)\s*#?(\d+)/iu.exec(text);
    plans.push(id ? { name: 'get_project', args: { id: Number(id[1]) } } : { name: 'list_projects', args: { active_only: true } });
  }
  if (has(/заметк|памят|note|запис[ик]/)) plans.push({ name: 'search_notes', args: { query: keywords(text), include_private: has(/личн|приват|private|personal/) } });
  if (has(/контент|пост|публикац|content/)) plans.push({ name: 'list_content', args: { from: today, to: addDays(today, 7) } });
  if (has(/сигнал|signal|регистрац|событи/)) plans.push({ name: 'list_signals', args: { unread_only: has(/нов|непрочит|unread/) } });
  if (has(/шаблон|template/)) plans.push({ name: 'list_templates', args: {} });
  return plans;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const rows = (v: unknown): Row[] => (Array.isArray(v) ? (v.filter((r) => r && typeof r === 'object') as Row[]) : []);

function describeResult(name: string, result: unknown): string[] {
  if (result && typeof result === 'object' && 'error' in result && !('proposed' in result)) {
    return [`> ошибка инструмента ${name}: ${str((result as Row)['error'])}`];
  }
  const r = (result ?? {}) as Row;
  switch (name) {
    case 'find_leads': {
      const leads = rows(r['leads']);
      if (leads.length === 0) return [];
      return [
        `> лиды: ${leads.length}`,
        ...leads.slice(0, 15).map((l) => {
          const followUp = l['next_follow_up'] ? ` · follow-up ${str(l['next_follow_up'])}` : '';
          return `> [lead:${str(l['id'])}] ${str(l['name'])} · ${ru.enums.leadChannel[str(l['channel'])] ?? str(l['channel'])} · ${ru.enums.leadStatus[str(l['status'])] ?? str(l['status'])}${followUp}`;
        }),
        ...(leads.length > 15 ? [`> … ещё ${leads.length - 15}. открой «Следующий лид» в Лидах.`] : []),
      ];
    }
    case 'outreach_status': {
      const meters = rows(r['meters'])
        .map((m) => `${str(m['channel'])} ${str(m['sent'])}/${str(m['limit'])}`)
        .join(' · ');
      const ids = Array.isArray(r['follow_up_lead_ids']) ? (r['follow_up_lead_ids'] as number[]) : [];
      return [
        `> outreach ${str(r['date'])}: ещё можно ${str(r['contactable'])}`,
        `> follow-up: ${str(r['followUpsDue'])} · в очереди: ${str(r['queued'])}`,
        `> ${meters}`,
        ...(ids.length ? [`> follow-up лиды: ${ids.slice(0, 8).map((id) => `[lead:${id}]`).join(' ')}`] : []),
      ];
    }
    case 'list_tasks_today':
    case 'list_tasks': {
      const tasks = rows(name === 'list_tasks_today' ? r['tasks'] : result);
      if (tasks.length === 0) return [];
      return [
        `> задачи: ${tasks.length}`,
        ...tasks.slice(0, 8).map((t) => {
          const due = t['due_on'] ? ` · ${str(t['due_on'])}${t['due_time'] ? ` ${str(t['due_time'])}` : ''}` : '';
          return `> [task:${str(t['id'])}] ${str(t['title'])}${due}${t['priority'] === 1 ? ' · !1' : ''}`;
        }),
      ];
    }
    case 'get_project': {
      if (!r['found']) return [];
      const p = (r['project'] ?? {}) as Row;
      const price = p['price'] !== null && p['price'] !== undefined ? ` · ${str(p['price'])} ${str(p['currency'])}` : '';
      return [
        `> [project:${str(p['id'])}] ${str(p['title'])} · ${ru.enums.projectStage[str(p['stage'])] ?? str(p['stage'])}${p['deadline'] ? ` · дедлайн ${str(p['deadline'])}` : ''}${price}`,
        `> оплата: ${ru.enums.paymentStatus[str(p['payment_status'])] ?? str(p['payment_status'])}${p['client'] ? ` · клиент ${str(p['client'])}` : ''}`,
      ];
    }
    case 'list_projects': {
      const projects = rows(result);
      if (projects.length === 0) return [];
      return [
        `> проекты: ${projects.length}`,
        ...projects.slice(0, 8).map(
          (p) =>
            `> [project:${str(p['id'])}] ${str(p['title'])} · ${ru.enums.projectStage[str(p['stage'])] ?? str(p['stage'])}${p['deadline'] ? ` · дедлайн ${str(p['deadline'])}` : ''}`,
        ),
      ];
    }
    case 'search_notes': {
      const notes = rows(r['notes']);
      const hidden = Number(r['private_hidden'] ?? 0);
      const lines = notes.slice(0, 6).map((n) => `> [note:${str(n['id'])}] ${str(n['title'])} — ${truncate(str(n['excerpt']).replace(/\s+/g, ' '), 90)}`);
      if (hidden > 0) lines.push(`> скрыто личных заметок: ${hidden}`);
      return lines.length ? [`> заметки: ${notes.length}`, ...lines] : [];
    }
    case 'get_note':
      return r['withheld'] ? ['> заметка личная, содержимое скрыто'] : r['found'] ? [`> [note:${str(r['id'])}] ${str(r['title'])}`] : [];
    case 'list_content': {
      const posts = rows(result);
      if (posts.length === 0) return [];
      return [
        `> публикации: ${posts.length}`,
        ...posts.slice(0, 8).map(
          (p) =>
            `> [post:${str(p['id'])}] ${str(p['planned_on'] ?? '—')} · ${ru.enums.contentPlatform[str(p['platform'])] ?? str(p['platform'])} · ${str(p['title'])} · ${ru.enums.contentStatus[str(p['status'])] ?? str(p['status'])}`,
        ),
      ];
    }
    case 'list_signals': {
      const signals = rows(result);
      if (signals.length === 0) return [];
      return [`> сигналы: ${signals.length}`, ...signals.slice(0, 8).map((s) => `> [signal:${str(s['id'])}] ${str(s['title'])}${s['read'] ? '' : ' · новый'}`)];
    }
    case 'list_templates': {
      const templates = rows(result);
      return templates.length ? templates.slice(0, 8).map((t) => `> [template:${str(t['id'])}] ${str(t['name'])} · ${str(t['language'])}`) : [];
    }
    case PROPOSE_ACTION:
      if (r['proposed'] && r['status'] === 'done_automatically') return [`> выполнено [action:${str(r['action_id'])}]: ${str(r['title'])}`, '> в журнале. можно отменить.'];
      return r['proposed']
        ? [`> предложено [action:${str(r['action_id'])}]: ${str(r['title'])}`, '> ожидает подтверждения.']
        : [`> действие не предложено: ${str(r['error'])}`];
    default:
      return [];
  }
}

function lastUserIndex(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i]!.role === 'user') return i;
  return -1;
}

export class MockProvider implements ChatProvider {
  readonly id = 'mock';
  readonly name = 'Mock (offline)';
  readonly model = null;

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const { messages } = request;
    const userIdx = lastUserIndex(messages);
    const user = messages[userIdx]?.content ?? '';
    const turn = messages.slice(userIdx + 1);
    const toolResults = turn.filter((m) => m.role === 'tool');

    if (toolResults.length === 0 && request.tools?.length) {
      const available = new Set(request.tools.map((t) => t.name));
      const calls: ToolCall[] = planFor(user, todayFrom(messages))
        .filter((p) => available.has(p.name))
        .map((p, i) => ({ id: `mock-${i + 1}`, name: p.name, arguments: JSON.stringify(p.args) }));
      if (calls.length > 0) return { message: { content: '', toolCalls: calls }, finishReason: 'tool_calls' };
    }

    const lines: string[] = [];
    for (const message of toolResults) {
      let result: unknown = null;
      try {
        result = JSON.parse(message.content);
      } catch {
        result = null;
      }
      lines.push(...describeResult(message.name ?? '', result));
    }
    return { message: { content: lines.length ? lines.join('\n') : UNKNOWN_ANSWER, toolCalls: [] }, finishReason: 'stop' };
  }
}
