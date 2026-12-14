import { describe, expect, it } from 'vitest';
import { classifyRcpt, extractEmail, parseBounce, SENDER_SIDE } from './email';

describe('extractEmail', () => {
  it('takes the first address out of a free-form contact', () => {
    expect(extractEmail('jordan@gmail.com  instagram.com/zimobakery  +1-839-486-1511')).toBe('jordan@gmail.com');
    expect(extractEmail('instagram.com/x  +1-418-330-9025')).toBeNull();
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

  it('reads the spam-filter bounce Lakemere gave (the sender stays out of it)', () => {
    const text = `This is the mail system at Proton Mail.
<sales@vanceco.com>: host mail.vanceco.com[203.0.113.25] said:
    550 High probability of spam (in reply to end of DATA command)
X-Postfix-Sender: rfc822; hello.northlight@proton.me
Final-Recipient: rfc822; sales@vanceco.com
Diagnostic-Code: smtp; 550 High probability of spam`;
    expect(parseBounce(text)).toEqual({ reason: 'spam_filter', address: 'sales@vanceco.com' });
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
