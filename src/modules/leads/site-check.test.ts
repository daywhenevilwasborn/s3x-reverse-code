import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { LeadsService } from './service';
import { analyzeHtml, findingFor, type SiteReport } from './site-check';

describe('analyzeHtml', () => {
  const page = (head: string, body: string) => `<html><head>${head}${'<!-- pad -->'.repeat(60)}</head><body>${body}</body></html>`;

  it('reads a phone-ready, current site with booking as clean', () => {
    const r = analyzeHtml(page('<meta name="viewport" content="width=device-width">', '<a href="/book">Book now</a> © 2026 Shop'), 2026);
    expect(r.problems).toEqual([]);
  });

  it('flags missing viewport, old copyright year and the builder', () => {
    const r = analyzeHtml(page('<script src="https://static.wixstatic.com/x.js"></script>', 'Call us. © 2016 Old Shop. Book a table'), 2026);
    expect(r.problems).toContain('dated');
    expect(r.problems).not.toContain('no_mobile');
    expect(r.builder).toBe('Wix');
    expect(r.year).toBe(2016);
    const plain = analyzeHtml(page('', 'Call us. © 2012 Old Shop. Book a table'), 2026);
    expect(plain.problems).toEqual(expect.arrayContaining(['no_mobile', 'dated']));
    expect(analyzeHtml(page('', '© 2020 Modern enough. Book now'), 2026).problems).not.toContain('dated');
  });

  it('flags Flash and parked pages', () => {
    expect(analyzeHtml(page('<meta name="viewport" content="x">', '<embed src="intro.swf">'), 2026).problems).toContain('flash');
    expect(analyzeHtml(page('<meta name="viewport" content="x">', 'This domain is for sale'), 2026).problems).toContain('parked');
  });

  it('only says there is no booking when the page is big enough to judge', () => {
    expect(analyzeHtml('<meta name="viewport" content="x"> hi', 2026).problems).not.toContain('no_booking');
    expect(analyzeHtml(page('<meta name="viewport" content="x">', 'Our story. '.repeat(100)), 2026).problems).toContain('no_booking');
  });
});

describe('findingFor', () => {
  it('leads with the strongest problem and continues "I came across X and …"', () => {
    expect(findingFor(['cert', 'no_mobile'], null, null)).toMatch(/^noticed that your website shows a browser security warning/);
    expect(findingFor(['dated', 'no_booking'], 'Wix', 2016)).toContain('© 2016, built on Wix');
    expect(findingFor(['dated', 'no_booking'], 'Wix', 2016)).toContain('I also could not find a way to book');
    expect(findingFor(['no_booking'], null, null)).toMatch(/^could not find a way to book or order online/);
    expect(findingFor([], null, null)).toBe('');
  });
});

describe('analyzeSite in the lead notes', () => {
  let app: TestApp;
  afterEach(() => app?.close());

  const fake = (report: Partial<SiteReport>) => async (url: string): Promise<SiteReport> => ({ url, problems: [], builder: null, year: null, finding: '', ...report });

  it('writes a finding line, replaces its own earlier one, and never overwrites a manual one', async () => {
    app = createTestApp({ now: '2026-10-20T10:00:00', modules: ['leads', 'templates'] });
    const svc = new LeadsService(app.ctx, undefined, fake({ problems: ['cert'], finding: 'noticed that A.' }));
    const lead = svc.create({ name: 'Bakery', channel: 'email', url: 'https://bakery.example', contact: 'a@bakery.example', notes: 'note' });
    const first = await svc.analyzeSite(lead.id);
    expect(first.lead.notes).toContain('finding: noticed that A.');
    expect(first.lead.notes).toContain('site-check [2026-10-20]: cert');

    const second = await new LeadsService(app.ctx, undefined, fake({ problems: ['no_mobile'], finding: 'noticed that B.' })).analyzeSite(lead.id);
    expect(second.lead.notes).toContain('finding: noticed that B.');
    expect(second.lead.notes).not.toContain('noticed that A.');
    expect(second.lead.notes.match(/site-check/g)).toHaveLength(1);

    const manual = svc.create({ name: 'Cafe', channel: 'email', url: 'https://cafe.example', notes: 'finding: written by hand' });
    const kept = await svc.analyzeSite(manual.id);
    expect(kept.lead.notes).toContain('finding: written by hand');
    expect(kept.lead.notes).not.toContain('noticed that A.');
    const forced = await svc.analyzeSite(manual.id, true);
    expect(forced.lead.notes).toContain('finding: noticed that A.');
  });

  it('refuses a lead without a site of its own and batches the rest', async () => {
    app = createTestApp({ now: '2026-10-20T10:00:00', modules: ['leads', 'templates'] });
    const svc = new LeadsService(app.ctx, undefined, fake({ problems: ['unreachable'], finding: 'noticed that C.' }));
    const insta = svc.create({ name: 'Insta only', channel: 'instagram', url: 'https://instagram.com/x' });
    await expect(svc.analyzeSite(insta.id)).rejects.toMatchObject({ code: 'VALIDATION' });
    svc.create({ name: 'One', channel: 'email', url: 'https://one.example' });
    svc.create({ name: 'Two', channel: 'email', url: 'https://two.example' });
    expect(await svc.analyzeBatch()).toEqual({ checked: 2, withFinding: 2 });
    expect(await svc.analyzeBatch()).toEqual({ checked: 0, withFinding: 0 });
  });
});
