import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { outboxService } from '../agents/services';
import { telegramService } from './main';
import type { TgUpdate } from './service';
import { commandOf } from './service';

let app: TestApp;
afterEach(() => app?.close());

const TOKEN = '123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ';
const OWNER = 555001;
const STRANGER = 777002;

interface Call {
  method: string;
  body: Record<string, unknown>;
}

function setup(): { calls: Call[]; svc: ReturnType<typeof telegramService> } {
  app = createTestApp({ modules: ['leads', 'agents', 'altar', 'telegram'], now: '2026-11-22T10:00:00' });
  app.ctx.secrets.set('telegram.token', TOKEN);
  const calls: Call[] = [];
  app.http.handler = (url, init) => {
    const method = url.split('/').pop() ?? '';
    calls.push({ method, body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return Response.json({ ok: true, result: method === 'getMe' ? { username: 'eye_bot' } : true });
  };
  return { calls, svc: telegramService(app.ctx) };
}

const msg = (chat: number, text: string, type = 'private'): TgUpdate => ({ update_id: 1, message: { message_id: 1, chat: { id: chat, type }, from: { id: chat }, text } });
const press = (from: number, data: string): TgUpdate => ({ update_id: 2, callback_query: { id: 'q1', from: { id: from }, data, message: { message_id: 9, chat: { id: from }, text: 'card' } } });
const now = () => app.ctx.clock.now();

async function paired(svc: ReturnType<typeof telegramService>): Promise<void> {
  const { code } = svc.pairStart(now());
  await svc.handle(msg(OWNER, `/start ${code}`), now());
}

describe('the Eye on the phone (22.11)', () => {
  it('pairs only the private chat that sends the live code; strangers and old codes get no answer', async () => {
    const { calls, svc } = setup();
    const { code } = svc.pairStart(now());
    expect(code).toMatch(/^[A-Z2-9]{10}$/);
    await svc.handle(msg(STRANGER, '/start AAAAAAAAAA'), now());
    await svc.handle(msg(STRANGER, `/start ${code}`, 'group'), now());
    expect(svc.owner()).toBe('');
    expect(calls).toHaveLength(0);
    // ten minutes later the code is dead
    const late = new Date(now().getTime() + 11 * 60_000);
    await svc.handle(msg(OWNER, `/start ${code}`), late);
    expect(svc.owner()).toBe('');
    // a fresh code, typed with a dash and in lower case, pairs
    const fresh = svc.pairStart(now()).code;
    await svc.handle(msg(OWNER, `/start ${fresh.slice(0, 5).toLowerCase()}-${fresh.slice(5)}`), now());
    expect(svc.owner()).toBe(String(OWNER));
    expect(calls.at(-1)!.method).toBe('sendMessage');
    expect(String(calls.at(-1)!.body['text'])).toContain('Связь с REVERSE установлена');
    // the code is spent: nobody else can use it
    await svc.handle(msg(STRANGER, `/start ${fresh}`), now());
    expect(svc.owner()).toBe(String(OWNER));
    // after pairing a stranger is still not answered
    const n = calls.length;
    await svc.handle(msg(STRANGER, 'статус'), now());
    expect(calls).toHaveLength(n);
  });

  it('answers the commands with the app’s own truth and switches the silence', async () => {
    const { calls, svc } = setup();
    await paired(svc);
    await svc.handle(msg(OWNER, 'статус'), now());
    expect(String(calls.at(-1)!.body['text'])).toContain('Тишина: нет');
    await svc.handle(msg(OWNER, '/silence on'), now());
    expect(app.ctx.settings.get().app.silence).toBe(true);
    await svc.handle(msg(OWNER, 'тишина'), now());
    expect(app.ctx.settings.get().app.silence).toBe(false);
    await svc.handle(msg(OWNER, 'алтарь'), now());
    expect(String(calls.at(-1)!.body['text'])).toBe('Ничего не ждёт «да».');
  });

  it('talk is not a command: a command word inside a sentence changes nothing (15.12)', async () => {
    const { calls, svc } = setup();
    await paired(svc);
    await svc.handle(msg(OWNER, 'тишина сегодня была хорошая?'), now());
    expect(app.ctx.settings.get().app.silence).toBe(false);
    expect(String(calls.at(-1)!.body['text'])).toContain('Не выполняю: «тишина»');
    await svc.handle(msg(OWNER, 'Тишина вкл!'), now());
    expect(app.ctx.settings.get().app.silence).toBe(true);
    expect(commandOf('пока, до завтра')).toEqual({ kind: 'talk', word: null });
    expect(commandOf('Пока?')).toEqual({ kind: 'away' });
    expect(commandOf('/silence off')).toEqual({ kind: 'silence', want: false });
    expect(commandOf('что там на алтаре')).toEqual({ kind: 'talk', word: 'алтаре' });
  });

  it('a held letter comes as a card; a press from the owner lets it go, a second press finds it decided', async () => {
    const { calls, svc } = setup();
    await paired(svc);
    const db = app.ctx.db;
    const lead = Number(
      db.prepare("INSERT INTO leads (name, channel, contact, city, language, status, search_text, created_at, updated_at) VALUES ('Cafe One', 'email', 'a@cafe.test', 'Austin, TX', 'en', 'queued', '', ?, ?)").run('2026-11-22T09:00:00Z', '2026-11-22T09:00:00Z').lastInsertRowid,
    );
    const id = Number(
      db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', 'us.2', ?, 'a@cafe.test', 'Your booking page', 'Hi there', 'held', '', ?)").run(lead, '2026-11-22T09:30:00Z').lastInsertRowid,
    );
    expect(await svc.cards(now())).toBe(1);
    const card = calls.at(-1)!;
    expect(String(card.body['text'])).toContain('Тема: Your booking page');
    expect(JSON.stringify(card.body['reply_markup'])).toContain(`L:${id}:y`);
    // the same card is not sent twice
    expect(await svc.cards(now())).toBe(0);
    // a stranger's press does nothing
    await svc.handle(press(STRANGER, `L:${id}:y`), now());
    expect(outboxService(app.ctx).items('held').some((o) => o.id === id)).toBe(true);
    await svc.handle(press(OWNER, `L:${id}:y`), now());
    expect(outboxService(app.ctx).items('ready').some((o) => o.id === id)).toBe(true);
    expect(calls.some((c) => c.method === 'answerCallbackQuery' && c.body['text'] === 'письмо отпущено')).toBe(true);
    await svc.handle(press(OWNER, `L:${id}:n`), now());
    expect(calls.filter((c) => c.method === 'answerCallbackQuery').at(-1)!.body['text']).toBe('уже решено');
    expect(outboxService(app.ctx).items('ready').some((o) => o.id === id)).toBe(true);
  });

  it('repeats a toast on the phone only while the owner is away from the computer', async () => {
    const { calls, svc } = setup();
    await paired(svc);
    let idle = 30;
    (app.ctx.platform as { idleSeconds?: () => number }).idleSeconds = () => idle;
    const hot = { title: 'Горячий лид', body: 'Cafe One: Interested', kind: 'signals' as const };
    expect(svc.forward(hot, now())).toBe(false);
    idle = 20 * 60;
    expect(svc.forward(hot, now())).toBe(true);
    // the same toast again is not repeated, a reminder kind is not forwarded
    expect(svc.forward(hot, now())).toBe(false);
    expect(svc.forward({ title: 'Follow-up', body: 'x', kind: 'followUps' }, now())).toBe(false);
    await Promise.resolve();
    expect(calls.filter((c) => c.method === 'sendMessage').at(-1)!.body['text']).toBe('Горячий лид\nCafe One: Interested');
  });

  it('never shows the token in an error', async () => {
    const { svc } = setup();
    app.http.handler = () => Response.json({ ok: false, description: `Unauthorized for bot${TOKEN}` }, { status: 401 });
    await expect(svc.api('getMe', {})).rejects.toThrow(/<token>/);
    await expect(svc.api('getMe', {})).rejects.not.toThrow(new RegExp(TOKEN.slice(12, 30)));
  });
});
