import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { frontofficeContract } from './contract';
import { callerKeyOf, callerLink, DESK_URL, deskPayload, isHotChange, statusOfMark, syncDesk } from './desk-sync';
import { FrontOfficeService } from './service';
import { FO_NICHES } from './logic';
import { NICHE_NOTES } from './niches';

let app: TestApp;
afterEach(() => app?.close());

const SECRET = 'a-long-desk-secret-for-tests-0123456789';

const seed = (a: TestApp, name: string, phone: string, extra = '') =>
  a.ctx.db.prepare(`INSERT INTO fo_prospects (niche, city, name, website, phone, created_at, updated_at, need${extra ? ', flag' : ''}) VALUES ('carpet', 'Tampa', ?, ?, ?, '2026-11-12T10:00:00', '2026-11-12T10:00:00', 8${extra ? ', ?' : ''})`).run(name, `https://${name.toLowerCase().replace(/\W/g, '')}.com/`, phone, ...(extra ? [extra] : [])).lastInsertRowid as number;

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
    const b = seed(app, 'Harbor Steam', '(813) 555-0143');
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
    expect(desk.acked).toEqual([{ done: [{ key: `p${a}`, id: a, at: '2026-11-18T09:00:00.000Z' }, { key: `p${b}`, id: b, at: '2026-11-18T09:05:00.000Z' }, { key: 'p9999', id: 9999, at: '2026-11-18T09:06:00.000Z' }] }]);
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

  it('tells the owner at once when the caller marks a company interested, wanting the demo or won, and not for a repeated mark', async () => {
    expect([isHotChange('call', 'interested'), isHotChange('interested', 'demo'), isHotChange(null, 'won')]).toEqual([true, true, true]);
    expect([isHotChange('interested', 'interested'), isHotChange('new', 'callback'), isHotChange('call', 'no')]).toEqual([false, false, false]);

    app = createTestApp({ now: '2026-11-18T10:00:00', modules: ['agents', 'frontoffice'] });
    app.ctx.secrets.set('calldesk.secret', SECRET);
    const fo = app.client(frontofficeContract);
    const a = seed(app, 'Sunshine Rug', '(813) 555-0142');
    const b = seed(app, 'Harbor Steam', '(813) 555-0143');
    fakeDesk(app, [
      { id: a, mark: 'interested', note: 'owner Mike, call Fri', at: '2026-11-18T09:00:00.000Z' },
      { id: b, mark: 'callback', note: '', at: '2026-11-18T09:05:00.000Z' },
    ]);
    await fo.deskSync();
    const fromCaller = () => app.notifier.shown.filter((t) => t.title.startsWith('> друг'));
    expect(fromCaller()).toHaveLength(1);
    expect(fromCaller()[0]).toMatchObject({ title: '> друг: интересно — Sunshine Rug', target: { screen: 'frontoffice', id: a } });
    expect(fromCaller()[0]!.body).toContain('owner Mike, call Fri');
    // the same mark taken again is not news; a step further (the demo) is
    fakeDesk(app, [{ id: a, mark: 'interested', note: 'owner Mike, call Fri', at: '2026-11-18T09:10:00.000Z' }]);
    await fo.deskSync();
    expect(fromCaller()).toHaveLength(1);
    fakeDesk(app, [{ id: a, mark: 'demo', note: 'send the demo link', at: '2026-11-18T09:20:00.000Z' }]);
    await fo.deskSync();
    expect(fromCaller().map((t) => t.title)).toEqual(['> друг: интересно — Sunshine Rug', '> друг: хочет демо — Sunshine Rug']);
  });

  it('shows the screen that the desk is not set up until the secret is entered', async () => {
    app = createTestApp({ now: '2026-11-18T10:00:00', modules: ['agents', 'frontoffice'] });
    const fo = app.client(frontofficeContract);
    expect(await fo.deskState()).toMatchObject({ configured: false, link: '' });
    app.ctx.secrets.set('calldesk.secret', SECRET);
    expect((await fo.deskState()).link).toBe(callerLink(SECRET));
  });
});

describe('the general US leads on the desk (2026-11-20)', () => {
  const lead = (a: TestApp, name: string, city: string, contact: string, extra: Record<string, unknown> = {}) => {
    const cols = { name, channel: 'email', url: `https://${name.toLowerCase().replace(/\W/g, '')}.com/`, contact, niche: 'cafe', city, language: 'en', status: 'new', created_at: '2026-11-01T10:00:00', updated_at: '2026-11-01T10:00:00', ...extra };
    const keys = Object.keys(cols);
    return a.ctx.db.prepare(`INSERT INTO leads (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(cols)).lastInsertRowid as number;
  };

  it('sends every US lead with a phone as a small job, says who was already written to, and keeps foreign ones out', async () => {
    app = createTestApp({ now: '2026-11-20T10:00:00', modules: ['agents', 'leads', 'frontoffice'] });
    const desk = fakeDesk(app, []);
    app.ctx.secrets.set('calldesk.secret', SECRET);
    const slow = lead(app, 'Bean There', 'Denver, CO', 'hi@beanthere.com  +1-303-555-0190', { screen_state: 'strong', screen_score: 4, screen_detail: '{"problems":["slow","no_booking"]}', status: 'sent' });
    app.ctx.db.prepare("INSERT INTO outreach_log (lead_id, channel, kind, sent_at, day) VALUES (?, 'email', 'initial', '2026-11-12T15:00:00.000Z', '2026-11-12')").run(slow);
    lead(app, 'No Phone Cafe', 'Austin, TX', 'hi@nophone.com');
    lead(app, 'Maple Cafe', 'Toronto, ON', '+1 416 555 0199');
    lead(app, 'Old Refusal', 'Austin, TX', '(512) 555-0100', { status: 'lost', do_not_contact: 1 });
    await app.client(frontofficeContract).deskSync();
    const rows = (desk.pushed[0] as { rows: { key: string; kind: string; track: string; name: string; state: string; emailed: string; offer: string; price: string; pitch: string }[] }).rows;
    expect(rows.map((r) => r.name)).toEqual(['Bean There']);
    expect(rows[0]).toMatchObject({ key: `l${slow}`, kind: 'lead', track: 'small', state: 'CO', emailed: '2026-11-12', offer: 'Website fix', price: '$149' });
    expect(rows[0]!.pitch).toMatch(/slow loading on phones.*\$149.*email about it on Nov 12/);
  });

  it('his mark on a lead comes back into the leads list: a talk takes it out of the letters, a no closes it for good', async () => {
    app = createTestApp({ now: '2026-11-20T10:00:00', modules: ['agents', 'leads', 'frontoffice'] });
    const id = lead(app, 'Bean There', 'Denver, CO', '+1-303-555-0190', { status: 'queued' });
    const no = lead(app, 'Grumpy Bakery', 'Denver, CO', '(303) 555-0101', { status: 'queued' });
    const desk = fakeDesk(app, [
      { key: `l${id}`, id, mark: 'interested', note: 'owner Sam, call Fri', at: '2026-11-20T09:00:00.000Z' },
      { key: `l${no}`, id: no, mark: 'dnc', note: '', at: '2026-11-20T09:01:00.000Z' },
    ] as never);
    app.ctx.secrets.set('calldesk.secret', SECRET);
    await app.client(frontofficeContract).deskSync();
    const get = (x: number) => app.ctx.db.prepare('SELECT status, do_not_contact AS dnc, notes FROM leads WHERE id = ?').get(x) as { status: string; dnc: number; notes: string };
    expect(get(id)).toMatchObject({ status: 'call', dnc: 0 });
    expect(get(id).notes).toContain('звонящий: интересно — owner Sam, call Fri');
    expect(get(no)).toMatchObject({ status: 'lost', dnc: 1 });
    expect((desk.acked[0] as { done: { key: string }[] }).done.map((d) => d.key)).toEqual([`l${id}`, `l${no}`]);
    // the next push shows his marks back on the cards; the refused one stays a week so he sees what became of it
    const rows = (desk.pushed.at(-1) as { rows: { key: string; status: string; note: string }[] }).rows;
    expect(rows.find((r) => r.key === `l${id}`)).toMatchObject({ status: 'interested', note: 'owner Sam, call Fri' });
    expect(rows.find((r) => r.key === `l${no}`)?.status).toBe('no');
  });

  it('one base: a front-office company becomes a general lead (no letters to it), and is not a second card on the desk', async () => {
    app = createTestApp({ now: '2026-11-20T10:00:00', modules: ['agents', 'leads', 'frontoffice'] });
    const p = seed(app, 'Sunshine Rug', '(813) 555-0142');
    seed(app, 'Directory Inc', '(813) 555-0100', 'каталог');
    const desk = fakeDesk(app, []);
    app.ctx.secrets.set('calldesk.secret', SECRET);
    await app.client(frontofficeContract).deskSync();
    const leads = app.ctx.db.prepare('SELECT id, name, channel, status, city FROM leads').all() as { id: number; name: string; channel: string; status: string; city: string }[];
    expect(leads).toEqual([expect.objectContaining({ name: 'Sunshine Rug', channel: 'other', status: 'new', city: 'Tampa, FL' })]);
    expect((app.ctx.db.prepare('SELECT lead_id FROM fo_prospects WHERE id = ?').get(p) as { lead_id: number }).lead_id).toBe(leads[0]!.id);
    const rows = (desk.pushed[0] as { rows: { key: string; track: string }[] }).rows;
    expect(rows.map((r) => r.key)).toEqual([`p${p}`]);
  });
});
