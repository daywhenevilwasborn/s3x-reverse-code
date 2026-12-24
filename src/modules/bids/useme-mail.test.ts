import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { agentsService, inboxService } from '@modules/agents/services';
import { bidsContract } from './contract';
import { isUsemeMail, readClosedMail } from './useme-mail';

let app: TestApp;
afterEach(() => app?.close());

const AT = new Date('2026-12-21T09:15:00Z');
// no real letter was at hand when this was written: the same fact in the wordings Useme uses on its pages, and in others
const html = (inner: string) => `<html><head><style>.zlecenie{color:red}</style></head><body><p>Cześć,</p>${inner}<p>Zespół Useme</p></body></html>`;
const raw = (from: string, subject: string, body: string) =>
  `From: ${from}\r\nTo: owner@example.com\r\nSubject: ${subject}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(body, 'utf8').toString('base64')}`;

describe('letters of Useme', () => {
  const offers = [
    { id: 1, number: '900001', titles: ['Sklep z herbatą'] },
    { id: 2, number: '900002', titles: ['Logo'] },
    { id: 3, number: null, titles: ['Panel', 'Panel klienta dla biura rachunkowego'] },
  ];
  const read = (subject: string, text: string) => readClosedMail({ subject, text, on: '2026-12-21' }, offers);

  it('are known by the sender, or by the header above a letter forwarded by hand', () => {
    expect(isUsemeMail('no-reply@useme.com', '')).toBe(true);
    expect(isUsemeMail('powiadomienia@mail.useme.eu', '')).toBe(true);
    expect(isUsemeMail('someone@notuseme.com', 'useme.com')).toBe(false);
    expect(isUsemeMail('no-reply@useme.com.evil.example', '')).toBe(false);
    expect(isUsemeMail('me@example.com', '---------- Forwarded message ---------\r\nOd: Useme <no-reply@useme.com>\r\nDate: ...')).toBe(true);
    expect(isUsemeMail('me@example.com', '<div dir="ltr">---------- Forwarded message ---------<br>Od: <strong>Useme</strong> <span>&lt;<a href="mailto:no-reply@useme.com">no-reply@useme.com</a>&gt;</span><br>')).toBe(true);
    expect(isUsemeMail('me@example.com', 'Od: Useme <no-reply@useme.com.evil.example>')).toBe(false);
    expect(isUsemeMail('owner@shop.example', 'We found you on useme.com, write to me@useme.com')).toBe(false);
  });

  it('name the closed order by title, by its number, or in other words; other letters are left alone', () => {
    expect(read('Zlecenie zamknięte', html('Zlecenie <b>Sklep z herbatą</b> zostało zamknięte.'))).toEqual({ notices: [{ title: 'Sklep z herbatą', on: '2026-12-21' }], byNumber: [], byTitle: [1] });
    expect(read('Powiadomienie', html('Zlecenie, na które złożyłeś ofertę, zostało zamknięte. <a href="https://useme.com/pl/jobs/logo,900002/?utm=x">Zobacz</a>'))).toEqual({ notices: [], byNumber: [2], byTitle: [] });
    expect(read('Klient zamknął zlecenie „Panel klienta dla biura rachunkowego”', html('Szukaj dalej.'))).toEqual({ notices: [], byNumber: [], byTitle: [3] });
    // «Logo» stands in the words by chance
    expect(read('Zlecenie zostało zamknięte', html('Projekt z logotypem'))).toEqual({ notices: [], byNumber: [], byTitle: [] });
    expect(read('Nowa wiadomość od klienta', html('Klient pyta o Sklep z herbatą'))).toBeNull();
    expect(read('Zlecenie Sklep z herbatą zostało zmodyfikowane', html('Sprawdź zmiany'))).toBeNull();
  });
});

describe('a letter of Useme in a mailbox REVERSE reads', () => {
  const boot = async (autonomy = 1) => {
    app = createTestApp({ now: '2026-12-21T12:00:00', modules: ['bids', 'gigs', 'leads', 'agents'] });
    app.ctx.settings.update('reverse', { autonomy });
    const bids = app.client(bidsContract);
    const status = async (id: number) => (await bids.list({})).find((b) => b.id === id)!.status;
    const arrive = (from: string, subject: string, body: string, at = AT) => inboxService(app.ctx).handle('us', { from, subject, raw: raw(from, subject, body), at });
    return { bids, status, arrive };
  };
  const last = () => JSON.parse(app.ctx.state.get('bids.mail.last') ?? '{}') as { outcome?: string; sample?: string };

  it('ends the offer by itself, with an undo in the journal, and the same letter again changes nothing', async () => {
    const { bids, status, arrive } = await boot();
    const tea = await bids.create({ title: 'Sklep z herbatą', sentOn: '2026-12-15', url: 'https://useme.com/pl/jobs/sklep,900001/' });
    const other = await bids.create({ title: 'Strona pracowni', sentOn: '2026-12-15', url: 'https://useme.com/pl/jobs/strona,900003/' });
    // the letter also advertises an order he waits for
    const body = html('Zlecenie Sklep z herbatą zostało zamknięte. Podobne: <a href="https://useme.com/pl/jobs/strona,900003/">Strona pracowni</a>');
    expect(await arrive('no-reply@useme.com', 'Zlecenie zostało zamknięte', body)).toBe(false);
    expect([await status(tea.id), await status(other.id)]).toEqual(['lost', 'sent']);
    expect(last()).toMatchObject({ outcome: 'closed', sample: '' });

    await arrive('no-reply@useme.com', 'Zlecenie zostało zamknięte', body);
    expect([await status(tea.id), await status(other.id)]).toEqual(['lost', 'sent']);
    expect(last().outcome).toBe('known');

    const [entry] = app.ctx.actions.journal();
    expect(entry).toMatchObject({ kind: 'bids.closed', status: 'done' });
    app.ctx.actions.undo(entry!.id);
    expect(await status(tea.id)).toBe('sent');
  });

  it('never guesses: an unknown order is said, a letter about something else is only noted', async () => {
    const { bids, status, arrive } = await boot();
    const tea = await bids.create({ title: 'Sklep z herbatą', sentOn: '2026-12-15' });
    const tasks = agentsService(app.ctx).tasks().length;
    await arrive('no-reply@useme.com', 'Zlecenie zostało zamknięte', html('Zlecenie Czego nie znamy zostało zamknięte. https://useme.com/x?token=secret'));
    expect(last()).toMatchObject({ outcome: 'unknown' });
    expect(last().sample).toContain('Czego nie znamy');
    expect(last().sample).not.toContain('secret');
    await arrive('no-reply@useme.com', 'Nowa wiadomość', html('Klient pyta o Sklep z herbatą'));
    expect(last().outcome).toBe('other');
    expect(await status(tea.id)).toBe('sent');
    expect(agentsService(app.ctx).tasks()).toHaveLength(tasks);
  });

  it('a letter older than the offer, or forwarded by hand, does not end a newer offer under the same title', async () => {
    const { bids, status, arrive } = await boot();
    await bids.create({ title: 'Landing Page', sentOn: '2026-11-10', status: 'lost' });
    const fresh = await bids.create({ title: 'Landing Page', sentOn: '2026-12-18' });
    const body = html('Zlecenie Landing Page zostało zamknięte.');
    await arrive('no-reply@useme.com', 'Zamknięte', body, new Date('2026-12-16T09:00:00Z'));
    await arrive('me@example.com', 'Fwd: Zamknięte', `<div>Od: Useme &lt;no-reply@useme.com&gt;</div>${body}`);
    expect(await status(fresh.id)).toBe('sent');
    await arrive('no-reply@useme.com', 'Zamknięte', body, new Date('2026-12-20T09:00:00Z'));
    expect(await status(fresh.id)).toBe('lost');
  });

  it('knows an offer that ended before, whatever the wording, and an order by its number though the title is shared', async () => {
    const { bids, status, arrive } = await boot();
    await bids.create({ title: 'Landing Page', sentOn: '2026-11-10', status: 'lost', url: 'https://useme.com/pl/jobs/landing,900010/' });
    const fresh = await bids.create({ title: 'Landing Page', sentOn: '2026-12-18', url: 'https://useme.com/pl/jobs/landing,900011/' });
    const about = (number: string) => arrive('no-reply@useme.com', 'Zlecenie zostało zamknięte', html(`Zlecenie, na które złożyłeś ofertę, zostało zamknięte: <a href="https://useme.com/pl/jobs/landing,${number}/">Landing Page</a>`));
    await about('900010');
    expect([last().outcome, await status(fresh.id)]).toEqual(['known', 'sent']);
    await arrive('no-reply@useme.com', 'Zlecenie zostało zamknięte', html('Klient zamknął zlecenie Landing Page.'));
    expect([last().outcome, await status(fresh.id)]).toEqual(['unknown', 'sent']);
    await about('900011');
    expect([last().outcome, await status(fresh.id)]).toEqual(['closed', 'lost']);
  });

  it('waits for a click when the Eye may only propose', async () => {
    const { bids, status, arrive } = await boot(0);
    const tea = await bids.create({ title: 'Sklep z herbatą', sentOn: '2026-12-15' });
    await arrive('no-reply@useme.com', 'Zamknięte', html('Zlecenie Sklep z herbatą zostało zamknięte.'));
    expect(await status(tea.id)).toBe('sent');
    expect(app.ctx.actions.pendingCount()).toBe(1);
  });
});
