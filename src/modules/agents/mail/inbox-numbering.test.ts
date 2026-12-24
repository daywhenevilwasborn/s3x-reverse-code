import type { ImapFlow } from 'imapflow';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsService } from '@modules/leads/api';
import { agentsService } from '../services';
import { InboxService, readFrom } from './inbox';

const now = new Date('2026-12-24T16:00:00.000Z');

describe('inbox: where a folder is read from', () => {
  const at = '2026-12-24T08:00:00.000Z';
  it('goes on after the last number while the folder keeps its stamp', () => {
    expect(readFrom({ uid: 30, stamp: 'A', at }, { stamp: 'A', uidNext: 31 }, 21, now)).toEqual({ uid: 30, since: null, renumbered: false });
  });
  it('a folder numbered anew is read by date, from a day before the last good read', () => {
    expect(readFrom({ uid: 30, stamp: 'A', at }, { stamp: 'B', uidNext: 90 }, 21, now)).toEqual({ uid: 0, since: new Date('2026-12-23T08:00:00.000Z'), renumbered: true });
    // the same stamp but the counter is behind our number: numbered anew all the same
    expect(readFrom({ uid: 30, stamp: 'A', at }, { stamp: 'A', uidNext: 12 }, 21, now).since).toEqual(new Date('2026-12-23T08:00:00.000Z'));
  });
  it('a number kept from before the stamps looks three days back, a first read as far as its folder asks', () => {
    expect(readFrom({ uid: 30, stamp: null, at: null }, { stamp: 'A', uidNext: 40 }, 21, now)).toEqual({ uid: 0, since: new Date('2026-12-21T16:00:00.000Z'), renumbered: false });
    expect(readFrom({ uid: 0, stamp: null, at: null }, { stamp: 'A', uidNext: 40 }, 21, now).since).toEqual(new Date('2026-12-03T16:00:00.000Z'));
  });
});

/** A mailbox that answers like the server: by number or by date. */
interface Letter { uid: number; at: string; from: string; subject: string; body: string }
function fakeClient(stamp: string, letters: Letter[], uidNext = Math.max(0, ...letters.map((l) => l.uid)) + 1): { client: ImapFlow; asked: unknown[] } {
  const asked: unknown[] = [];
  const client = {
    mailbox: { uidValidity: BigInt(stamp), uidNext },
    getMailboxLock: () => Promise.resolve({ release: () => undefined }),
    // eslint-disable-next-line @typescript-eslint/require-await
    async *fetch(range: { uid?: string; since?: Date }) {
      asked.push(range);
      const from = range.uid ? Number(range.uid.split(':')[0]) : 0;
      for (const l of letters) {
        if (range.since && Date.parse(l.at) < range.since.getTime() - 86_400_000) continue;
        if (l.uid < from) continue;
        yield { uid: l.uid, envelope: { from: [{ address: l.from }], subject: l.subject, date: new Date(l.at) }, source: Buffer.from(`From: ${l.from}\r\nSubject: ${l.subject}\r\nContent-Type: text/plain\r\n\r\n${l.body}`) };
      }
    },
  };
  return { client: client as unknown as ImapFlow, asked };
}

describe('inbox: a mailbox numbered anew', () => {
  let app: TestApp;
  beforeEach(() => {
    app = createTestApp({ now: now.toISOString(), modules: ['agents', 'leads'] });
  });
  afterEach(() => app.close());
  const folder = { path: 'INBOX', key: 'inbox.us.uid', days: 21 };
  const read = (client: ImapFlow) => new InboxService(app.ctx, agentsService(app.ctx), () => [])['readFolder'](client, folder, 'us', 'us');
  const lead = (name: string, contact: string) => leadsService(app.ctx).create({ name, contact, channel: 'email', language: 'en' });
  const dead = (to: string): string => `Your message to <${to}> could not be delivered.\r\n550 5.1.1 The email account that you tried to reach does not exist.`;

  it('finds the answer whose new number is lower than the last one read', async () => {
    const svc = agentsService(app.ctx);
    const cafe = lead('Cafe One', 'owner@cafeone.com');
    svc.setMeta(folder.key, '30');
    svc.setMeta(`${folder.key}.stamp`, '1');
    svc.setMeta(`${folder.key}.at`, '2026-12-24T08:00:00.000Z');
    const box = fakeClient('2', [{ uid: 7, at: '2026-12-24T09:30:00.000Z', from: 'owner@cafeone.com', subject: 'Re: a page', body: 'How much would it cost?' }]);
    expect(await read(box.client)).toBe(1);
    expect(leadsService(app.ctx).get(cafe.id).status).toBe('replied');
    expect([svc.meta(folder.key), svc.meta(`${folder.key}.stamp`)]).toEqual(['7', '2']);
    // from here on by number again
    expect(await read(box.client)).toBe(0);
    expect(box.asked.at(-1)).toEqual({ uid: '8:*' });
  });

  it('a message read twice changes nothing: neither a bounce nor an answer of a lead closed since', async () => {
    const svc = leadsService(app.ctx);
    const gone = lead('Gone', 'info@gone.com');
    const closed = lead('Closed', 'hi@closed.com');
    const letters: Letter[] = [
      { uid: 1, at: '2026-12-24T10:00:00.000Z', from: 'MAILER-DAEMON@proton.me', subject: 'Undelivered Mail Returned to Sender', body: dead('info@gone.com') },
      { uid: 2, at: '2026-12-24T10:05:00.000Z', from: 'hi@closed.com', subject: 'Re: a page', body: 'Maybe next year, thank you for the note.' },
    ];
    expect(await read(fakeClient('1', letters).client)).toBe(2);
    svc.update(closed.id, { status: 'lost' });
    const before = [svc.get(gone.id).notes, svc.get(closed.id).notes];
    expect(await read(fakeClient('2', letters).client)).toBe(0);
    expect([svc.get(gone.id).notes, svc.get(closed.id).notes]).toEqual(before);
    expect(svc.get(closed.id).status).toBe('lost');
  });

  it('an empty folder is not read by date again and again', async () => {
    const svc = agentsService(app.ctx);
    const box = fakeClient('1', [], 12);
    await read(box.client);
    expect(svc.meta(folder.key)).toBe('11');
    await read(box.client);
    expect(box.asked).toEqual([{ since: new Date('2026-12-03T16:00:00.000Z') }, { uid: '12:*' }]);
  });
});
