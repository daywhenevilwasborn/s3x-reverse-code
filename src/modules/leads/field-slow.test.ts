import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { leadsContract } from './contract';
import { LeadsService } from './service';
import { fieldSlowness } from './signals-shared';
import { screenOf, withFieldSlow } from './screen';
import { claimsOf, judge } from './presend';
import type { SiteReport } from './site-check';
import { letterFact } from '@modules/agents/mail/letter-facts';
import { fixOffers } from '@modules/agents/mail/letter-style';

let app: TestApp;
afterEach(() => app?.close());

/*
 * (22.12) «предлагать им услуги, даже если сайт работает, но то, что им реально поможет». 1595 US businesses with real
 * visits had no letter: nothing on their sites was broken. Google's own data of their real visitors on phones (Chrome UX
 * Report) is a reason the owner can check on pagespeed.web.dev, and one Google uses in search.
 */
const field = (lcp: number | null, inp: number | null = 150) => ({ lcp, inp, at: '2026-12-22' });
const report = (over: Partial<SiteReport> = {}): SiteReport => ({ url: 'https://busy.example/', problems: [], builder: null, year: null, finding: '', ...over }) as SiteReport;

describe('slow for the real visitors (Google field data)', () => {
  it('uses Google’s own «poor» lines', () => {
    expect(fieldSlowness(field(4.6))).toBe('lcp');
    expect(fieldSlowness(field(3.1, 620))).toBe('inp');
    expect(fieldSlowness(field(2.4))).toBeNull();
    expect(fieldSlowness(null)).toBeNull();
  });

  it('makes a busy custom site a lead, never a builder’s or a broken one', () => {
    const signals = { googleAds: false, metaAds: false, schema: [], aiBlocked: [], agency: null, words: 400, h1: true, traffic: 'yes' as const, field: field(5.2) };
    expect(withFieldSlow([], signals, null)).toEqual(['field_slow']);
    expect(withFieldSlow([], signals, 'Squarespace')).toEqual([]);
    expect(withFieldSlow(['unreachable'], signals, null)).toEqual(['unreachable']);
    expect(withFieldSlow(['slow'], signals, null)).toEqual(['slow']);
    expect(screenOf(report({ signals }), true).state).toBe('strong');
    expect(screenOf(report({ signals, builder: 'Wix' }), true).state).toBe('weak');
  });

  it('writes the fact with Google’s numbers, a subject without a diagnosis, and the speed price', () => {
    const f = letterFact({ problem: 'field_slow', domain: 'busy.example', ordering: false, salt: 0, field: field(4.6) });
    expect(f?.fact).toBe("Google's data from real visitors shows that on phones, busy.example takes 4.6 seconds or more to show its main content in one visit out of four.");
    expect(f?.subject).not.toMatch(/\b(?:slow|no|bad|poor|broken)\b/i);
    expect(claimsOf(f!.fact)).toEqual(['field_slow']);
    const tap = letterFact({ problem: 'field_slow', domain: 'busy.example', ordering: false, salt: 1, field: field(2, 640) });
    expect(tap?.fact).toContain('takes 0.6 seconds or more to respond to a tap');
    const [offer] = fixOffers(['field_slow'], 'us');
    expect(offer?.price).toBe('$149');
    expect(offer?.what).toMatch(/a month later/);
  });

  it('before sending, asks Google again: still slow goes, fixed or moved numbers wait', () => {
    const body = "Hi,\n\nGoogle's data from real visitors shows that on phones, busy.example takes 4.6 seconds or more to show its main content in one visit out of four.\n\nLulu";
    const r = report({ problems: [] });
    expect(judge(body, r, undefined, 'busy.example for phone visitors', field(4.8)).ok).toBe(true);
    expect(judge(body, r, undefined, '', field(2.2)).reason).toMatch(/уже не медленный/);
    expect(judge(body, r, undefined, '', field(7.5)).reason).toMatch(/цифры в письме устарели/);
    // Google could not be asked now: the fact is not held against the letter
    expect(judge(body, r, undefined, '', undefined).ok).toBe(true);
  });

  it('reads the phone numbers of the busy sites and sends a slow one to a new look', async () => {
    app = createTestApp({ now: '2026-12-22T10:00:00', modules: ['leads'] });
    app.ctx.secrets.set('pagespeed.key', 'test-key');
    const leads = app.client(leadsContract);
    const slow = await leads.create({ name: 'Busy Dental', channel: 'email', url: 'https://slow.example/', contact: 'a@slow.example', city: 'Austin, TX', niche: 'dentist', language: 'en' });
    const fast = await leads.create({ name: 'Quick Dental', channel: 'email', url: 'https://fast.example/', contact: 'a@fast.example', city: 'Austin, TX', niche: 'dentist', language: 'en' });
    const detail = (traffic: string) => JSON.stringify({ problems: [], builder: null, year: null, reachable: true, checkAlive: false, signals: { googleAds: false, metaAds: false, schema: [], aiBlocked: [], agency: null, words: 400, h1: true, traffic, activityAt: '2026-12-20' } });
    app.ctx.db.prepare("UPDATE leads SET screen_state = 'weak', screen_score = 0, screen_detail = ? WHERE id IN (?, ?)").run(detail('yes'), slow.id, fast.id);
    const asked: string[] = [];
    app.http.handler = (url, init) => {
      if (!url.includes('chromeuxreport')) return new Response('', { status: 404 });
      const q = JSON.parse(String(init?.body)) as { origin: string; formFactor: string };
      asked.push(`${q.origin} ${q.formFactor}`);
      const lcp = q.origin === 'https://slow.example' ? 5300 : q.origin === 'https://fast.example' ? 1900 : 0;
      if (!lcp) return new Response('{}', { status: 404 });
      return Response.json({ record: { metrics: { largest_contentful_paint: { percentiles: { p75: lcp } }, interaction_to_next_paint: { percentiles: { p75: 180 } } } } });
    };
    const svc = new LeadsService(app.ctx);
    expect(await svc.site.fieldBatch(20)).toEqual({ asked: 2, slow: 1 });
    expect(asked.every((a) => a.endsWith('PHONE'))).toBe(true);
    const state = (id: number) => app.ctx.db.prepare('SELECT screen_state AS s, screen_detail AS d FROM leads WHERE id = ?').get(id) as { s: string; d: string };
    expect(state(slow.id).s).toBe('pending');
    expect(JSON.parse(state(slow.id).d).signals.field).toMatchObject({ lcp: 5.3, inp: 180 });
    expect(state(fast.id).s).toBe('weak');
    // once a lead: the next pass asks nothing
    expect(await svc.site.fieldBatch(20)).toEqual({ asked: 0, slow: 0 });
    // the new look keeps Google's numbers: the lead is strong, queued, with the reason in its notes for the writer
    const look = new LeadsService(app.ctx, undefined, async (url) => ({ url, problems: [], builder: null, year: null, finding: '', signals: { googleAds: false, metaAds: false, schema: [], aiBlocked: [], agency: null, words: 400, h1: true } }));
    const a = await look.site.analyzeSite(slow.id);
    expect(a.problems).toContain('field_slow');
    expect(a.field).toMatchObject({ lcp: 5.3 });
    expect(state(slow.id).s).toBe('strong');
    expect((await leads.get({ id: slow.id })).lead.status).toBe('queued');
    // the verdicts judged again by today's weights keep it (it went back to weak the first evening)
    look.site.rejudge();
    expect(state(slow.id).s).toBe('strong');
    // one put back to weak before the fix comes up again
    app.ctx.db.prepare("UPDATE leads SET screen_state = 'weak', status = 'new' WHERE id = ?").run(slow.id);
    look.site.rejudge();
    expect(state(slow.id).s).toBe('strong');
    expect((await leads.get({ id: slow.id })).lead.status).toBe('queued');
  });
});
