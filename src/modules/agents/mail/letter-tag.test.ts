import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { portfolioService } from '../../portfolio/main';
import { tidySubject, withTag } from './letter-text';

let app: TestApp;
afterEach(() => app?.close());

describe('letters the writers can learn from', () => {
  it('the portfolio link carries the lead, once, whatever form it was written in', () => {
    expect(withTag('my work: madetobetouched.pages.dev.\n\nLulu, madetobetouched', 110)).toBe('my work: https://madetobetouched.pages.dev/?src=l110.\n\nLulu, madetobetouched');
    expect(withTag('see https://madetobetouched.pages.dev/ and madetobetouched.pages.dev', 7)).toBe('see https://madetobetouched.pages.dev/?src=l7 and madetobetouched.pages.dev');
    // already tagged: left as it is
    expect(withTag('https://madetobetouched.pages.dev/?src=l7', 9)).toBe('https://madetobetouched.pages.dev/?src=l7');
  });

  it('a subject reads as a person wrote it', () => {
    expect(tidySubject(" **abbott's tattoos booking** ")).toBe("Abbott's tattoos booking");
    expect(tidySubject('"ordering on site.com"')).toBe('Ordering on site.com');
  });

  it('a visit through a letter link is tied to its lead', () => {
    app = createTestApp({ now: '2026-11-28T15:00:00', modules: ['leads', 'portfolio'] });
    const id = Number(app.ctx.db.prepare("INSERT INTO leads (name, channel, contact, status, created_at, updated_at) VALUES ('Abbott''s Tattoos', 'email', 'a@x.com', 'sent', '2026-11-28', '2026-11-28')").run().lastInsertRowid);
    const r = portfolioService(app.ctx).ingest([{ key: 'v:1:p1:view', kind: 'view', at: '2026-11-28T14:00:00.000Z', pid: 'pppppppp1', vid: 'v1', org: 'Comcast Cable', src: `l${id}` }]);
    expect(r.news.map((n) => n.matchName)).toEqual(["Abbott's Tattoos"]);
  });
});
