import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService } from '../services';
import { OutboxService } from '../mail/outbox';
import { checkAudit, checkLines, doubtfulChecks, remarkKind } from './check-audit';
import { dayReflection, reflectionText } from './reflection';

let app: TestApp;
afterEach(() => app?.close());

const NOW = '2026-12-12T07:30:00Z';
const DOWN = 'ЛОЖЬ: письмо говорит, что сайт не открывается, а проверка его открыла';

describe('who checks the checks (11.12)', () => {
  it('names one kind of remark the same way whatever sentence, numbers or site it quotes', () => {
    expect(remarkKind(`${DOWN} — «An image on the x.example homepage doesn't load: "a.png".»`)).toBe('ЛОЖЬ: сайт не открывается');
    expect(remarkKind(DOWN)).toBe('ЛОЖЬ: сайт не открывается');
    expect(remarkKind('ЛОЖЬ: письмо говорит «нет записи/заказа онлайн», а проверка сайта этого не нашла — «I couldn\'t find a way to book.»')).toBe('ЛОЖЬ: нет записи/заказа онлайн');
    expect(remarkKind('перед отправкой: в письме «не грузятся картинки», а на сайте сейчас этого нет — «…»')).toBe('перед отправкой: «не грузятся картинки» не подтвердилось');
    expect(remarkKind('письмо длиннее 120 слов (134)')).toBe(remarkKind('письмо длиннее 120 слов (151)'));
    // the last look's own reasons stay apart from each other
    expect(remarkKind('перед отправкой: цифры в письме устарели (было 7.1 с, сейчас 3.2 с)')).toBe('перед отправкой: цифры в письме устарели');
    expect(remarkKind('перед отправкой: сайт сейчас не открывается')).toBe('перед отправкой: сайт сейчас не открывается');
    // a reviewer's own note is not a check's remark
    expect(checkLines(`${DOWN}\n[правка Глаза] поправила тему\nвозвращено Лливель 11.12: …`)).toEqual([DOWN]);
  });

  it('a letter released over a remark keeps it; a check overruled more often than upheld is named in the morning', () => {
    app = createTestApp({ now: NOW, modules: ['agents', 'leads'] });
    const db = app.ctx.db;
    const svc = agentsService(app.ctx);
    const outbox = new OutboxService(app.ctx, svc);
    const lead = db.prepare(
      "INSERT INTO leads (name, channel, contact, city, language, status, screen_state, screen_detail, notes, email_state, search_text, created_at, updated_at) VALUES (?, 'email', ?, 'Austin, TX', 'en', 'queued', 'strong', '{}', '', 'ok', '', ?, ?)",
    );
    const held = (i: number, issues: string, error = '', status = 'held') => {
      const to = `l${i}@held.example`;
      const leadId = Number(lead.run(`Held ${i}`, to, NOW, NOW).lastInsertRowid);
      return Number(
        db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, error, created_at) VALUES ('us', 'us', ?, ?, 's', 'b', ?, ?, ?, ?)").run(leadId, to, status, issues, error, NOW).lastInsertRowid,
      );
    };
    const quoted = (s: string) => `${DOWN} — «${s}»`;
    const released = [held(1, quoted('An image on the a.example homepage doesn\'t load.')), held(2, quoted('The image "b.png" does not load.')), held(3, `${quoted('An image called "c.jpg" doesn\'t load.')}\nписьмо длиннее 120 слов (130)`)];
    for (const id of released) outbox.release(id);
    // one taken off by a reviewer with the same remark, one by the system for another reason (not counted)
    held(4, quoted('Your website does not load right now.'), 'снято Лливель 11.12: сайт правда лежит', 'skipped');
    held(5, quoted('Your website does not load right now.'), 'лид просил не писать', 'skipped');
    // the last look held one and the owner took it off: his no, though its error still carries the hold's mark
    held(6, 'перед отправкой: цифры в письме устарели (было 7.1 с, сейчас 3.2 с)', '[перепроверка] цифры в письме устарели', 'skipped');
    // released: the remark is kept where it can be counted, and the letter waits for the sender with no remark on it
    const row = db.prepare('SELECT status, issues, overridden FROM agent_outbox WHERE id = ?').get(released[2]) as { status: string; issues: string; overridden: string };
    expect(row.status).toBe('ready');
    expect(row.issues).toBe('');
    expect(row.overridden).toContain('письмо длиннее 120 слов');

    const audit = checkAudit(db, '2026-11-12T00:00:00Z');
    expect(audit.find((c) => c.kind === 'ЛОЖЬ: сайт не открывается')).toEqual({ kind: 'ЛОЖЬ: сайт не открывается', overruled: 3, upheld: 1, example: released[2] });
    expect(audit.find((c) => c.kind === 'перед отправкой: цифры в письме устарели')).toMatchObject({ overruled: 0, upheld: 1 });
    expect(doubtfulChecks(audit).map((c) => c.kind)).toEqual(['ЛОЖЬ: сайт не открывается']);
    const text = reflectionText(dayReflection(app.ctx, svc, new Date(NOW)), NOW);
    expect(text).toContain(`проверка писем «ЛОЖЬ: сайт не открывается» ошибается чаще, чем права: за 30 дней поверх её пометки отпустили 3 письма, с ней сняли 1 (последнее — письмо #${released[2]})`);
    expect(text).toContain('перепроверить эту проверку на настоящих письмах');
  });
});
