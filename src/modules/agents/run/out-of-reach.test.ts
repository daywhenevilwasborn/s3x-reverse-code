import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { outOfReach } from './recipes/letters';
import { PRACTICE_MARK } from '../mail/outbox';

let app: TestApp;
afterEach(() => app?.close());

describe('the writer skips what it can never take before it counts tries (30.11)', () => {
  it('puts other-language, other-channel and decided queued leads aside, keeps fresh e-mail leads', () => {
    app = createTestApp({ modules: ['leads', 'agents'] });
    const db = app.ctx.db;
    const at = '2026-11-30T10:00:00Z';
    const add = db.prepare(
      "INSERT INTO leads (name, channel, contact, city, language, status, screen_state, email_state, search_text, created_at, updated_at) VALUES (?, ?, ?, 'Austin, TX', ?, 'queued', 'strong', 'ok', '', ?, ?)",
    );
    const lead = (name: string, channel: string, language: string) => Number(add.run(name, channel, `${name}@x.test`, language, at, at).lastInsertRowid);
    const letter = db.prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, created_at) VALUES ('us', 'us.2', ?, 'x@x.test', 's', 'b', ?, ?, ?)");
    const fresh = lead('fresh', 'email', 'en');
    const polish = lead('polish', 'email', 'pl');
    const insta = lead('insta', 'instagram', 'en');
    const sent = lead('sent', 'email', 'en');
    letter.run(sent, 'sent', '', at);
    const dropped = lead('dropped', 'email', 'en');
    letter.run(dropped, 'skipped', 'wrong fact', at);
    const practiced = lead('practiced', 'email', 'en');
    letter.run(practiced, 'skipped', PRACTICE_MARK, at);

    const r = outOfReach(db, 'en', false, false);
    expect(new Set(r.ids)).toEqual(new Set([polish, insta, sent, dropped]));
    expect(r.ids).not.toContain(fresh);
    expect(r.ids).not.toContain(practiced); // a practice draft taken off says nothing about the lead
    expect(r).toMatchObject({ dms: 1, decided: 2 });

    // the DM writer takes the Instagram lead and leaves the e-mail ones
    const dm = outOfReach(db, 'en', true, false);
    expect(dm.ids).not.toContain(insta);
    expect(dm.ids).toContain(fresh);
    // a practice run may write to decided leads
    expect(outOfReach(db, 'en', false, true).ids).not.toContain(sent);
  }, 30_000);
});
