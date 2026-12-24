import { describe, expect, it } from 'vitest';
import { imapOf } from './imap-host';
import { classify, ownText } from './inbox';

const raw = (body: string) => `From: Owner <owner@cafe.com>\r\nSubject: Re: Booking on cafe.com\r\nContent-Type: text/plain\r\n\r\n${body}`;

describe('inbox: reading replies', () => {
  it('takes only what the reader wrote above the quote', () => {
    const t = ownText(raw('Sounds good, how does it work?\r\n\r\nOn Mon, Nov 3, 2026 at 10:00 Lulu <hello@proton.me> wrote:\r\n> Hi, I\'m Lulu'));
    expect(t).toBe('Sounds good, how does it work?');
  });

  it('a "no" opts out, a question is a reply, an out-of-office is an auto-reply, a daemon is a bounce', () => {
    expect(classify({ from: 'owner@cafe.com', subject: 'Re: x', text: 'No' })).toBe('optout');
    expect(classify({ from: 'owner@cafe.com', subject: 'Re: x', text: 'Not interested, thanks' })).toBe('optout');
    expect(classify({ from: 'kontakt@salon.pl', subject: 'Re: x', text: 'Nie, dziękujemy' })).toBe('optout');
    expect(classify({ from: 'owner@cafe.com', subject: 'Re: x', text: 'How much would the whole site cost?' })).toBe('reply');
    expect(classify({ from: 'owner@cafe.com', subject: 'Re: x', text: 'Nobody told me about this, tell me more' })).toBe('reply');
    expect(classify({ from: 'owner@cafe.com', subject: 'Automatic reply: x', text: 'I am away' })).toBe('autoreply');
    expect(classify({ from: 'MAILER-DAEMON@proton.me', subject: 'Undelivered Mail Returned to Sender', text: '' })).toBe('bounce');
  });

  it('knows where each mailbox is read', () => {
    expect(imapOf('proton')).toEqual({ host: '127.0.0.1', port: 1143, secure: false });
    expect(imapOf('outlook')?.port).toBe(993);
    expect(imapOf('wp')?.host).toBe('imap.wp.pl');
    expect(imapOf('interia')?.port).toBe(993);
    expect(imapOf('custom')).toBeNull();
  });
});
