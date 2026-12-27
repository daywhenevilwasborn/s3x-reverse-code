import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { AppContext } from '@main/core/context';
import { isSilent } from '@main/core/silence';
import { hasTable } from '@main/db/util';
import { DeskError } from '@shared/ipc';
import type { ToastInput } from '@shared/toast';
import { agentsService, outboxService } from '@modules/agents/api';
import { AltarService } from '@modules/altar/api';
import { SUPPLY_FLOOR, writableFirstLetters } from '@modules/leads/api';

/**
 * The Eye on the phone (StarNet channels/telegram + owner-pairing + remote/approvals). A bot of the owner's own:
 *  - it listens to ONE chat, paired by a one-time code shown in REVERSE (10 minutes, only a salted digest is kept): a bot's
 *    name is easy to find, so «the first one to write owns it» is no identity check; strangers get no answer at all;
 *  - from the phone the owner lets a held letter go or takes it off, and says yes or no to the Altar's work. The Eye's
 *    own pending actions are NOT answered from the phone: the core executes them only from a click at the desk;
 *  - when he is away from the computer (no keyboard or mouse for 10 minutes) the important toasts and the new cards come to
 *    the phone; at the desk they stay on the screen, nothing is said twice;
 *  - «пока», «алтарь», «тишина», «статус» (or /away /altar /silence /status) answer with the same truth the app shows.
 * The token lives in the secrets and is never logged or sent anywhere but api.telegram.org.
 */

const API = 'https://api.telegram.org';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIR_TTL_MS = 10 * 60_000;
/** away = no input for 10 minutes: from then on the phone hears what the desk would have shown */
export const AWAY_S = 10 * 60;
const FORWARD_PER_HOUR = 15;
const CARDS_PER_TICK = 3;
export const LABEL = 'Telegram: связь с телефоном';

export interface TgUpdate {
  update_id: number;
  message?: { message_id: number; chat: { id: number; type?: string }; from?: { id: number; first_name?: string }; text?: string };
  callback_query?: { id: string; from: { id: number }; data?: string; message?: { message_id: number; chat: { id: number }; text?: string } };
}

interface Button {
  text: string;
  callback_data: string;
}

const digest = (salt: string, code: string): string => createHash('sha256').update(`${salt}:${code}`).digest('hex');
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const HELP = [
  'Я Глаз REVERSE. Слушаю только тебя.',
  '«пока» (/away) — что было, пока тебя не было',
  '«алтарь» (/altar) — что ждёт «да»: письма и работа, с кнопками',
  '«тишина» (/silence) — остановить или пустить фоновые работы',
  '«статус» (/status) — запас писем, сбои, тишина',
  'Действия Глаза из очереди подтверждений решаются только за компьютером.',
].join('\n');

export type TgCommand = { kind: 'away' | 'altar' | 'status' } | { kind: 'silence'; want: boolean | null } | { kind: 'talk'; word: string | null };

/**
 * Talk is not a command. A message is a command only when it is the command itself — the word, its slash form, and for
 * «тишина» an on/off — with nothing else but punctuation: «тишина сегодня была хорошая?» or «пока, до завтра» must not
 * switch the background off or pour a report on him. A message that only mentions a command word is talk, and the
 * answer says how to give the command exactly. Pure.
 */
export function commandOf(raw: string): TgCommand {
  const t = raw.trim().toLowerCase().replace(/ё/g, 'е').replace(/[.!?…]+$/u, '').trim();
  if (/^\/?(away|что нового)$/.test(t)) return { kind: 'away' };
  if (/^\/?(altar|алтарь|ждет)$/.test(t)) return { kind: 'altar' };
  if (/^\/?(status|статус)$/.test(t)) return { kind: 'status' };
  const s = /^\/?(silence|тишина)(?:\s+(on|off|вкл|выкл))?$/.exec(t);
  if (s) return { kind: 'silence', want: s[2] === 'on' || s[2] === 'вкл' ? true : s[2] === 'off' || s[2] === 'выкл' ? false : null };
  // «пока» alone asks what happened while he was away; with more words it is a goodbye
  if (/^\/?пока$/.test(t)) return { kind: 'away' };
  const word = /(^|[^\p{L}])(тишин\p{L}*|silence|алтар\p{L}*|статус\p{L}*)(?=[^\p{L}]|$)/u.exec(t)?.[2] ?? null;
  return { kind: 'talk', word };
}

export class TelegramService {
  readonly state = { polling: false, lastAt: null as string | null, lastError: '', fails: 0 };
  private abort: AbortController | null = null;
  private forwardedAt: number[] = [];
  private readonly recent = new Map<string, number>();

  constructor(private readonly ctx: AppContext) {}

  // ---- small store
  meta(key: string): string {
    return (this.ctx.db.prepare('SELECT value FROM tg_meta WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? '';
  }

  private setMeta(key: string, value: string): void {
    this.ctx.db.prepare('INSERT INTO tg_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  private sentOnce(key: string, now: Date): boolean {
    return this.ctx.db.prepare('INSERT OR IGNORE INTO tg_sent (key, at) VALUES (?, ?)').run(key, now.toISOString()).changes > 0;
  }

  token(): string | null {
    return this.ctx.secrets.get('telegram.token');
  }

  owner(): string {
    return this.meta('owner');
  }

  // ---- the wire
  private scrub(text: string): string {
    const t = this.token();
    return t ? text.split(t).join('<token>') : text;
  }

  async api<T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const token = this.token();
    if (!token) throw new DeskError('VALIDATION', 'нет токена бота: Настройки → Секреты → Telegram');
    let res: Response;
    try {
      res = await this.ctx.http(`${API}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    } catch (e) {
      // oxlint-disable-next-line eslint/preserve-caught-error -- the original holds the address with the bot's token in it; only its scrubbed text goes on
      throw new Error(this.scrub(`Telegram ${method}: ${e instanceof Error ? e.message : String(e)}`));
    }
    const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
    if (!res.ok || !json?.ok) throw new Error(this.scrub(`Telegram ${method}: ${json?.description ?? `HTTP ${res.status}`}`));
    return json.result as T;
  }

  async send(text: string, buttons: Button[][] = []): Promise<void> {
    const chat = this.owner();
    if (!chat) return;
    await this.api('sendMessage', {
      chat_id: chat,
      text: clip(text, 4000),
      disable_web_page_preview: true,
      ...(buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}),
    });
  }

  // ---- pairing
  pairStart(now: Date): { code: string; until: string } {
    const code = Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]!).join('');
    const salt = randomBytes(16).toString('hex');
    const until = new Date(now.getTime() + PAIR_TTL_MS).toISOString();
    this.setMeta('pair_salt', salt);
    this.setMeta('pair_hash', digest(salt, code));
    this.setMeta('pair_until', until);
    return { code, until };
  }

  private pairMatches(text: string, now: Date): boolean {
    const until = this.meta('pair_until');
    if (!until || Date.parse(until) < now.getTime()) return false;
    const code = text.trim().replace(/^\/start\s*/i, '').toUpperCase().replace(/[\s-]+/g, '');
    if (!/^[A-Z0-9]{10}$/.test(code)) return false;
    const a = Buffer.from(digest(this.meta('pair_salt'), code), 'hex');
    const b = Buffer.from(this.meta('pair_hash'), 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  unpair(): void {
    for (const k of ['owner', 'pair_salt', 'pair_hash', 'pair_until']) this.setMeta(k, '');
  }

  // ---- what comes from the phone
  async handle(u: TgUpdate, now: Date): Promise<void> {
    if (u.callback_query) return this.button(u.callback_query, now);
    const m = u.message;
    if (!m || typeof m.text !== 'string') return;
    const chat = String(m.chat.id);
    const owner = this.owner();
    if (!owner) {
      // only a private chat that sends the live code becomes the owner; anything else gets no answer at all
      if (m.chat.type !== 'private' || !this.pairMatches(m.text, now)) return;
      this.setMeta('owner', chat);
      for (const k of ['pair_salt', 'pair_hash', 'pair_until']) this.setMeta(k, '');
      this.ctx.activity.add('telegram', 'paired', { chat: chat.slice(-4) });
      await this.send(`Связь с REVERSE установлена.\n\n${HELP}`);
      return;
    }
    if (chat !== owner) return;
    const cmd = commandOf(m.text);
    if (cmd.kind === 'away') {
      const report = agentsService(this.ctx).officeDay.away(this.ctx.health.broken());
      await this.send(report ? report.text : 'Нового нет.');
    } else if (cmd.kind === 'altar') {
      const n = await this.cards(now, { all: true });
      if (n === 0) await this.send('Ничего не ждёт «да».');
    } else if (cmd.kind === 'silence') {
      const want = cmd.want ?? !isSilent(this.ctx);
      this.ctx.settings.update('app', { silence: want });
      this.ctx.activity.add('telegram', 'silence', { on: want });
      await this.send(want ? 'Тишина включена: агенты, рутины, автоотправка, поиск и круг фронт-офиса стоят.' : 'Тишина снята: фоновые работы идут.');
    } else if (cmd.kind === 'status') {
      await this.send(this.status());
    } else if (cmd.kind === 'talk' && cmd.word) {
      // a command word inside talk: nothing is done, he is told the exact form
      this.ctx.activity.add('telegram', 'talk', { word: cmd.word });
      await this.send(`Не выполняю: «${cmd.word}» здесь похоже на разговор, а не на команду. Команда — одним сообщением, без других слов (например «тишина вкл»).\n\n${HELP}`);
    } else {
      await this.send(HELP);
    }
  }

  status(): string {
    const db = this.ctx.db;
    const lines = [`Тишина: ${isSilent(this.ctx) ? 'включена' : 'нет'}`];
    if (hasTable(db, 'leads')) {
      const n = writableFirstLetters(db, 'en');
      lines.push(`Можно написать (США): ${n}${n < SUPPLY_FLOOR ? ' — мало' : ''}`);
    }
    if (hasTable(db, 'agent_outbox')) lines.push(`Писем ждут «отпустить»: ${(db.prepare("SELECT COUNT(*) AS n FROM agent_outbox WHERE status = 'held'").get() as { n: number }).n}`);
    if (hasTable(db, 'altar_items')) lines.push(`На Алтаре ждёт «да»: ${(db.prepare("SELECT COUNT(*) AS n FROM altar_items WHERE status = 'waiting'").get() as { n: number }).n}`);
    const broken = this.ctx.health.broken();
    lines.push(broken.length ? `Сломано: ${broken.map((b) => b.label).join('; ')}` : 'Сломанных фоновых работ нет');
    const outside = this.ctx.health.outside();
    if (outside.length) lines.push(`Закрыто с той стороны: ${outside.map((b) => b.label).join('; ')}`);
    return lines.join('\n');
  }

  private async button(q: NonNullable<TgUpdate['callback_query']>, now: Date): Promise<void> {
    const owner = this.owner();
    if (!owner || String(q.from.id) !== owner || (q.message && String(q.message.chat.id) !== owner)) return;
    const m = /^([LA]):(\d+):([yn])$/.exec(q.data ?? '');
    const asked = /^Q:(\d+):(\d|x)$/.exec(q.data ?? '');
    let said = 'кнопка устарела';
    if (asked) {
      const id = Number(asked[1]);
      try {
        const row = this.ctx.db.prepare("SELECT options FROM agent_proposals WHERE id = ? AND kind = 'question' AND status = 'proposed'").get(id) as { options: string } | undefined;
        if (!row) said = 'уже решено';
        else {
          const opts = JSON.parse(row.options || '[]') as string[];
          const choice = asked[2] === 'x' ? 'реши сама, как считаешь лучше, и в итоге коротко объясни почему' : opts[Number(asked[2])];
          if (!choice) said = 'нет такого варианта';
          else {
            agentsService(this.ctx).ownerDesk.answerQuestion(id, choice);
            said = asked[2] === 'x' ? 'пусть решает сама' : `ответ: ${clip(choice, 60)}`;
            this.ctx.activity.add('telegram', 'answer', { id, choice: clip(choice, 80) });
          }
        }
      } catch (e) {
        said = clip(e instanceof Error ? e.message : String(e), 150);
      }
    } else if (m) {
      const id = Number(m[2]);
      const yes = m[3] === 'y';
      try {
        if (m[1] === 'L') {
          const outbox = outboxService(this.ctx);
          if (!outbox.items('held').some((o) => o.id === id)) said = 'уже решено';
          else {
            if (yes) outbox.release(id);
            else outbox.skip(id);
            said = yes ? 'письмо отпущено' : 'письмо снято';
          }
        } else {
          const altar = new AltarService(this.ctx);
          if (altar.get(id).status !== 'waiting') said = 'уже решено';
          else {
            altar.decide(id, yes ? 'approve' : 'reject', 'с телефона');
            said = yes ? 'да' : 'нет';
          }
        }
        this.ctx.activity.add('telegram', 'decide', { what: m[1] === 'L' ? 'letter' : 'altar', id, yes, said });
      } catch (e) {
        said = clip(e instanceof Error ? e.message : String(e), 150);
      }
    }
    await this.api('answerCallbackQuery', { callback_query_id: q.id, text: said }).catch(() => undefined);
    if (q.message) {
      // the buttons go; the card keeps what was decided and when
      await this.api('editMessageText', {
        chat_id: owner,
        message_id: q.message.message_id,
        text: clip(`${q.message.text ?? ''}\n\n→ ${said} (${now.toISOString().slice(11, 16)} UTC, с телефона)`, 4000),
      }).catch(() => undefined);
    }
  }

  // ---- what goes to the phone
  idleSeconds(): number {
    return this.ctx.platform.idleSeconds?.() ?? 0;
  }

  /**
   * Cards with buttons for what waits for a yes: held letters, then the Altar's work. Each version of each card is sent once;
   * `all` (the «алтарь» command) shows everything waiting again, even what was sent before.
   */
  async cards(now: Date, opts: { all?: boolean } = {}): Promise<number> {
    if (!this.owner()) return 0;
    let sent = 0;
    const limit = opts.all ? 10 : CARDS_PER_TICK;
    if (hasTable(this.ctx.db, 'agent_proposals')) {
      const questions = this.ctx.db
        .prepare("SELECT p.id, p.title, p.options, p.why, a.name FROM agent_proposals p JOIN agents a ON a.id = p.agent_id WHERE p.kind = 'question' AND p.status = 'proposed' ORDER BY p.id")
        .all() as { id: number; title: string; options: string; why: string; name: string }[];
      for (const q of questions) {
        if (sent >= limit) break;
        if (!this.sentOnce(`Q:${q.id}`, now) && !opts.all) continue;
        let options: string[] = [];
        try {
          options = JSON.parse(q.options || '[]') as string[];
        } catch {
          options = [];
        }
        await this.send(`❓ ${q.name} спрашивает:\n${q.title}${q.why ? `\n(${q.why})` : ''}\n\nЗадача ждёт ответа.`, [
          ...options.map((o, i) => [{ text: clip(o, 60), callback_data: `Q:${q.id}:${i}` }]),
          [{ text: 'реши сама', callback_data: `Q:${q.id}:x` }],
        ]);
        sent += 1;
      }
    }
    if (hasTable(this.ctx.db, 'agent_outbox')) {
      for (const o of outboxService(this.ctx).items('held')) {
        if (sent >= limit) break;
        const key = `L:${o.id}:${o.createdAt}`;
        if (!this.sentOnce(key, now) && !opts.all) continue;
        const issues = o.issues.length ? `\n\nЗамечания проверки: ${o.issues.join('; ')}` : '';
        await this.send(`✉ Письмо ждёт «отпустить»\n${o.leadName} <${o.to}>\nТема: ${o.subject}\n\n${clip(o.body, 900)}${issues}`, [
          [
            { text: '✓ Отпустить', callback_data: `L:${o.id}:y` },
            { text: '✕ Снять', callback_data: `L:${o.id}:n` },
          ],
        ]);
        sent += 1;
      }
    }
    if (hasTable(this.ctx.db, 'altar_items')) {
      for (const it of new AltarService(this.ctx).list({ status: 'waiting' })) {
        if (sent >= limit) break;
        // a reworked piece is a new version: its card goes again
        const key = `A:${it.id}:${createHash('sha1').update(`${it.title}\n${it.body}`).digest('hex').slice(0, 12)}`;
        if (!this.sentOnce(key, now) && !opts.all) continue;
        await this.send(`⚜ Алтарь: ${it.title}\n${[it.kind, it.niche].filter(Boolean).join(' · ')}\n\n${clip(it.body.replace(/\s+/g, ' '), 700)}`, [
          [
            { text: '✓ Да', callback_data: `A:${it.id}:y` },
            { text: '✕ Нет', callback_data: `A:${it.id}:n` },
          ],
        ]);
        sent += 1;
      }
    }
    return sent;
  }

  /** A toast of the app, said on the phone too while the owner is away from the computer (and only then). */
  forward(n: ToastInput, now: Date): boolean {
    if (!this.owner() || !this.token()) return false;
    if (this.idleSeconds() < AWAY_S) return false;
    if (!['signals', 'agents', 'system'].includes(n.kind ?? '') || n.title === 'Пока тебя не было') return false;
    const t = now.getTime();
    const key = `${n.title}|${n.body}`;
    if (t - (this.recent.get(key) ?? 0) < 10 * 60_000) return false;
    this.forwardedAt = this.forwardedAt.filter((x) => t - x < 3_600_000);
    if (this.forwardedAt.length >= FORWARD_PER_HOUR) return false;
    this.recent.set(key, t);
    this.forwardedAt.push(t);
    void this.send(`${n.title}\n${n.body}`).catch(() => undefined);
    return true;
  }

  // ---- the long poll
  ensurePolling(): void {
    if (this.state.polling || !this.token()) return;
    this.state.polling = true;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    void this.loop(signal).finally(() => {
      this.state.polling = false;
    });
  }

  stop(): void {
    this.abort?.abort();
    this.abort = null;
  }

  private async loop(signal: AbortSignal): Promise<void> {
    try {
      const me = await this.api<{ username?: string }>('getMe', {}, signal);
      if (me.username) this.setMeta('bot', me.username);
      await this.api('setMyCommands', {
        commands: [
          { command: 'away', description: 'что было, пока тебя не было' },
          { command: 'altar', description: 'что ждёт «да»' },
          { command: 'silence', description: 'тишина: вкл / выкл' },
          { command: 'status', description: 'запас писем, сбои' },
        ],
      }).catch(() => undefined);
    } catch (e) {
      if (signal.aborted) return;
      this.state.lastError = e instanceof Error ? e.message : String(e);
      this.ctx.health.fail('telegram', LABEL, { error: clip(this.state.lastError, 160), hint: 'проверь токен бота: Настройки → Секреты' });
      return;
    }
    while (!signal.aborted && this.token()) {
      try {
        const offset = Number(this.meta('offset') || '0');
        const updates = await this.api<TgUpdate[]>('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, signal);
        for (const u of updates) {
          this.setMeta('offset', String(u.update_id + 1));
          try {
            await this.handle(u, this.ctx.clock.now());
          } catch (e) {
            this.ctx.log.warn('telegram: an update failed', e);
          }
        }
        this.state.fails = 0;
        this.state.lastAt = this.ctx.clock.now().toISOString();
        this.state.lastError = '';
        this.ctx.health.ok('telegram', LABEL);
      } catch (e) {
        if (signal.aborted) break;
        this.state.fails += 1;
        this.state.lastError = e instanceof Error ? e.message : String(e);
        if (this.state.fails >= 3) this.ctx.health.fail('telegram', LABEL, { error: clip(this.state.lastError, 160), hint: 'повторю сам; если долго — проверь интернет и токен' });
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, Math.min(60, 5 * this.state.fails) * 1000);
          signal.addEventListener('abort', () => {
            clearTimeout(t);
            resolve();
          }, { once: true });
        });
      }
    }
  }
}
