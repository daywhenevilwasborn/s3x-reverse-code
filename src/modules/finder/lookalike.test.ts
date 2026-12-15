import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { lookalikeOrder, replierProfile, REPLIES_TO_WAKE } from './lookalike';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

describe('lookalikes of those who answered', () => {
  it('counts real answers by niche and state, auto-replies and other statuses aside', () => {
    app = createTestApp();
    const add = app.ctx.db.prepare("INSERT INTO leads (name, channel, url, contact, niche, city, language, status, notes, search_text, created_at, updated_at) VALUES (?, 'email', '', '', ?, ?, 'en', ?, '', '', '2026-12-01', '2026-12-01')");
    add.run('A', 'dentist', 'Austin, TX', 'replied');
    add.run('B', 'dentist', 'Miami, FL', 'won');
    add.run('C', 'tattoo studio', 'Austin, TX', 'call');
    add.run('D', 'dentist', 'Austin, TX', 'sent');
    const p = replierProfile(app.ctx.db);
    expect(p.n).toBe(REPLIES_TO_WAKE);
    expect(Object.fromEntries(p.niches)).toEqual({ dentist: 2, tattoo: 1 });
    expect(p.states.get('TX')).toBe(2);
  });

  it('puts the answered first and keeps the rest in order; asleep it changes nothing', () => {
    const counts = new Map([['FL', 2], ['NY', 1]]);
    expect(lookalikeOrder(['TX', 'CA', 'FL', 'NY'], (x) => x, counts, true)).toEqual(['FL', 'NY', 'TX', 'CA']);
    expect(lookalikeOrder(['TX', 'CA', 'FL', 'NY'], (x) => x, counts, false)).toEqual(['TX', 'CA', 'FL', 'NY']);
  });
});
