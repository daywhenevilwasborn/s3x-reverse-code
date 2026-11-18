import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { frontofficeContract } from './contract';
import { callerKeyOf, callerLink, DESK_URL, deskPayload, statusOfMark, syncDesk } from './desk-sync';
import { FrontOfficeService } from './service';
import { FO_NICHES } from './logic';
import { NICHE_NOTES } from './niches';

let app: TestApp;
afterEach(() => app?.close());

const SECRET = 'a-long-desk-secret-for-tests-0123456789';

const seed = (a: TestApp, name: string, phone: string, extra = '') =>
  a.ctx.db.prepare(`INSERT INTO fo_prospects (niche, city, name, website, phone, created_at, updated_at, need${extra ? ', flag' : ''}) VALUES ('carpet', 'Tampa', ?, ?, ?, '2026-11-12T10:00:00', '2026-11-12T10:00:00', 8${extra ? ', ?' : ''})`).run(...[name, `https://${name.toLowerCase().replace(/\W/g, '')}.com/`, phone, ...(extra ? [extra] : [])]).lastInsertRowid as number;

/** the desk on Cloudflare, as far as REVERSE talks to it */
function fakeDesk(a: TestApp, marks: { id: number; mark: string; note: string; at: string }[], status = 200) {
  const pushed: unknown[] = [];
  const acked: unknown[] = [];
  a.http.handler = async (url, init) => {
    if ((init?.headers as Record<string, string>)?.authorization !== `Bearer ${SECRET}`) return new Response('no', { status: 401 });
    if (status !== 200) return new Response('x', { status });
    if (url === `${DESK_URL}/api/admin/marks` && !init?.method) return Response.json({ marks });
    if (url === `${DESK_URL}/api/admin/marks` && init?.method === 'POST') return (acked.push(JSON.parse(String(init.body))), Response.json({ ok: true }));
    if (url === `${DESK_URL}/api/admin/prospects` && init?.method === 'PUT') return (pushed.push(JSON.parse(String(init.body))), Response.json({ ok: true }));
    return new Response('?', { status: 404 });
  };
  return { pushed, acked };
}

describe('the online caller desk', () => {
  it('has a note for every trade the office collects, in both languages', () => {
    for (const n of FO_NICHES) expect(NICHE_NOTES[n.id]?.en.ask, n.id).toBeTruthy();
    for (const n of Object.values(NICHE_NOTES)) expect(n.ru.why.length).toBeGreaterThan(20);
  });

  it('derives the caller key from the one secret, so the friend’s link opens only his side', () => {
    expect(callerKeyOf(SECRET)).toMatch(/^[a-f0-9]{32}$/);
    expect(callerKeyOf(SECRET)).not.toBe(callerKeyOf(`${SECRET}x`));
    expect(callerLink(SECRET)).toBe(`${DESK_URL}/#k=${callerKeyOf(SECRET)}`);
    expect(callerLink(SECRET)).not.toContain(SECRET);
  });

  it('reads the marks the page sends', () => {
    expect(statusOfMark('callback')).toBe('callback');
    expect(statusOfMark('dnc')).toBe('no');
    expect(statusOfMark('')).toBe('call');
    expect(statusOfMark('drop table')).toBeNull();
  });

  it('pushes only companies to call: with a phone, without an agent’s flag, closed ones for a week', () => {
    app = createTestApp({ now: '2026-11-18T10:00:00', modules: ['agents', 'frontoffice'] });
    const svc = new FrontOfficeService(app.ctx);
    const a = seed(app, 'Sunshine Rug', '(813) 555-0142');
    seed(app, 'Sunshine Rug Tampa', '813-555-0142'); // the same number under another site: one card
    seed(app, 'No Phone Co', '');
    seed(app, 'Directory Inc', '(813) 555-0100', 'каталог');
    const old = seed(app, 'Old Refusal', '(813) 555-0111');
    app.ctx.db.prepare("UPDATE fo_prospects SET status = 'no', updated_at = '2026-11-01T10:00:00' WHERE id = ?").run(old);
    const p = deskPayload(svc.board().prospects, new Date('2026-11-18T10:00:00Z'));
    expect(p.rows.map((r) => r.id)).toEqual([a]);
    expect(p.rows[0]).toMatchObject({ tel: '+18135550142', city: 'Tampa, FL' });
    expect(p.rows[0]!.demo).toMatch(/^https:\/\//);
    expect(p.script.length).toBeGreaterThan(2);
    expect(p.home).toBe('Orlando, FL');
    expect(p.rows[0]!.offerId).toMatch(/^(frontdesk|visibility|website)$/);
    expect(p.guide.map((g) => g.title).join(' ')).toMatch(/What you sell/);
    // every trade he can be shown has its note, urgent ones first
    expect(p.rows[0]!.nicheId).toBe('carpet');
    expect(p.trades[0]!.fit).toBe('top');
    expect(p.trades.map((t) => t.id)).toEqual(expect.arrayContaining(['carpet', 'hvac', 'tree', 'rental']));
  });

  it('takes his marks into the front office as the caller’s, acknowledges them, and pushes the list once until it changes', async () => {
    app = createTestApp({ now: '2026-11-18T10:00:00', modules: ['agents', 'frontoffice'] });
    const svc = new FrontOfficeService(app.ctx);
    const a = seed(app, 'Sunshine Rug', '(813) 555-0142');
    const b = seed(app, 'Bay Steam', '(813) 555-0143');
    const desk = fakeDesk(app, [
      { id: a, mark: 'interested', note: 'owner Mike, call Fri', at: '2026-11-18T09:00:00.000Z' },
      { id: b, mark: 'dnc', note: '', at: '2026-11-18T09:05:00.000Z' },
      { id: 9999, mark: 'won', note: '', at: '2026-11-18T09:06:00.000Z' },
    ]);
    const port = { prospects: () => svc.board().prospects, has: (id: number) => svc.has(id), setStatus: (id: number, s: never, n: string, by: never) => void svc.setStatus(id, s, n, by) };
    const last = { hash: '', at: 0 };
    const r = await syncDesk(port, app.http.fetch, SECRET, new Date('2026-11-18T10:00:00Z'), last);
    expect(r).toEqual({ took: 3, pushed: 2 });
    expect(svc.get(a)).toMatchObject({ status: 'interested', statusBy: 'caller', note: 'owner Mike, call Fri' });
    expect(svc.get(b)).toMatchObject({ status: 'no', statusBy: 'caller', note: "Don't call." });
    // the unknown company's mark is acknowledged too, so it does not come back every round
    expect(desk.acked).toEqual([{ done: [{ id: a, at: '2026-11-18T09:00:00.000Z' }, { id: b, at: '2026-11-18T09:05:00.000Z' }, { id: 9999, at: '2026-11-18T09:06:00.000Z' }] }]);
    expect(desk.pushed).toHaveLength(1);

    // nothing new: no second push within the hour; a changed company is pushed again
    const quiet = fakeDesk(app, []);
    expect(await syncDesk(port, app.http.fetch, SECRET, new Date('2026-11-18T10:03:00Z'), last)).toEqual({ took: 0, pushed: null });
    expect(quiet.pushed).toHaveLength(0);
    svc.setStatus(a, 'demo', 'sent the demo');
    expect((await syncDesk(port, app.http.fetch, SECRET, new Date('2026-11-18T10:06:00Z'), last)).pushed).toBe(2);
  });

  it('says plainly when the desk does not take the key', async () => {
    app = createTestApp({ now: '2026-11-18T10:00:00', modules: ['agents', 'frontoffice'] });
    const svc = new FrontOfficeService(app.ctx);
    fakeDesk(app, []);
    const port = { prospects: () => svc.board().prospects, has: () => false, setStatus: () => undefined };
    await expect(syncDesk(port, app.http.fetch, 'another-secret-of-24-chars-xx', new Date(), { hash: '', at: 0 })).rejects.toThrow(/DESK_SECRET/);
  });

  it('shows the screen that the desk is not set up until the secret is entered', async () => {
    app = createTestApp({ now: '2026-11-18T10:00:00', modules: ['agents', 'frontoffice'] });
    const fo = app.client(frontofficeContract);
    expect(await fo.deskState()).toMatchObject({ configured: false, link: '' });
    app.ctx.secrets.set('calldesk.secret', SECRET);
    expect((await fo.deskState()).link).toBe(callerLink(SECRET));
  });
});
