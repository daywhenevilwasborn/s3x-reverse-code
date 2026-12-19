import { describe, expect, it } from 'vitest';
import { classifyRcpt, extractEmail, parseBounce, SENDER_SIDE } from './email';

describe('extractEmail', () => {
  it('takes the first address out of a free-form contact', () => {
    expect(extractEmail('OvenBirdBakERY@gmail.com  instagram.com/ovenbirdbakery  +1-813-555-0116')).toBe('ovenbirdbakery@gmail.com');
    expect(extractEmail('instagram.com/x  +1-404-555-0190')).toBeNull();
  });
});

describe('parseBounce', () => {
  it('reads a dead mailbox', () => {
    const text = `Your email could not be delivered.
<ghost@example.com>: host mx.example.com[1.2.3.4] said:
    550 5.1.1 The email account that you tried to reach does not exist.
Final-Recipient: rfc822; ghost@example.com
Action: failed`;
    expect(parseBounce(text)).toEqual({ reason: 'no_user', address: 'ghost@example.com' });
  });

  it('reads the spam-filter bounce Petalpress gave (the sender stays out of it)', () => {
    const text = `This is the mail system at Proton Mail.
<sales@petalpressflorist.com>: host mail.petalpressflorist.com[203.0.113.25] said:
    550 High probability of spam (in reply to end of DATA command)
X-Postfix-Sender: rfc822; hello.studio@proton.me
Final-Recipient: rfc822; sales@petalpressflorist.com
Diagnostic-Code: smtp; 550 High probability of spam`;
    expect(parseBounce(text)).toEqual({ reason: 'spam_filter', address: 'sales@petalpressflorist.com' });
  });

  it('reads Yahoo «mailbox not found» as a dead mailbox, not a spam filter (Elm House, 17.12)', () => {
    const text = `This is the mail system at Proton Mail.
The most common reasons for undelivered email are wrong recipient address or wrong configuration on the recipient mail server.
<frankie@yahoo.com>: host mta7.am0.yahoodns.net[98.136.96.76] said: 552 1
    Requested mail action aborted, mailbox not found (in reply to end of DATA command)
X-Postfix-Sender: rfc822; studio.northlight@proton.me
Final-Recipient: rfc822; frankie@yahoo.com
Diagnostic-Code: smtp; 552 1 Requested mail action aborted, mailbox not found`;
    expect(parseBounce(text)).toEqual({ reason: 'no_user', address: 'frankie@yahoo.com' });
  });

  it('reads a full mailbox and falls back to the first foreign address', () => {
    expect(parseBounce('552 5.2.2 mailbox full for owner@shop.example')).toEqual({ reason: 'mailbox_full', address: 'owner@shop.example' });
    expect(parseBounce('something odd happened').address).toBeNull();
  });
});

describe('classifyRcpt', () => {
  it('maps the server answer to a state', () => {
    expect(classifyRcpt(250, '2.1.5 OK').state).toBe('ok');
    expect(classifyRcpt(451, 'try later').state).toBe('risky');
    expect(classifyRcpt(550, '5.1.1 The email account does not exist').state).toBe('bad');
    expect(classifyRcpt(554, 'policy rejection').state).toBe('blocked');
  });

  it('reads «no such recipient» and «unrouteable» as a dead box, and a refusal of our own network as nothing about theirs (14.12)', () => {
    expect(classifyRcpt(550, 'No such recipient here').state).toBe('bad');
    expect(classifyRcpt(550, 'Unrouteable address').state).toBe('bad');
    expect(SENDER_SIDE.test('550 5.7.25 Forward-confirmed reverse DNS failed tnmpmscs')).toBe(true);
    expect(SENDER_SIDE.test('550 "JunkMail rejected - [203.0.113.20] is in an RBL: https://lookup.abusix.com"')).toBe(true);
    expect(SENDER_SIDE.test('550 5.5.1 Mail_from_domain_does_not_match_with_valid_sender_source')).toBe(true);
    expect(SENDER_SIDE.test('550 5.1.1 The email account that you tried to reach does not exist')).toBe(false);
  });
});
