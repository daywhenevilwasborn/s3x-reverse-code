import { describe, expect, it } from 'vitest';
import { contactPages, DEAD_ADDRESS, mailsOnPage, mailTier, rankMails, spareLine, sparesOf, unescapeMail, copyrightYears, doubtfulMail } from './site-mail';

describe('addresses a site shows (14.12)', () => {
  it('reads an address out of JSON text without the «n» of «\\n» (ninfo@ bounced three times in November)', () => {
    const html = '<script type="application/ld+json">{"description":"Call us\\ninfo@crumbcrustbakery.com","email":"hello\\u0040crumbcrustbakery.com"}</script>';
    expect(mailsOnPage(html)).toEqual(['info@crumbcrustbakery.com', 'hello@crumbcrustbakery.com']);
    expect(unescapeMail('a\\/b \\ninfo@x.com')).toBe('a/b  info@x.com');
  });

  it('reads mailto links, entity codes and «[at] [dot]», and drops builder and image junk', () => {
    const html = `<a href="mailto:Owner@Cafe.com?subject=hi">mail</a> <p>book&#64;cafe.com</p> <p>events [at] cafe [dot] com</p>
      <img src="logo@2x.png"> <p>support@wixpress.com</p> <script>var a = "x@sentry.io"</script>`;
    expect(mailsOnPage(html)).toEqual(['owner@cafe.com', 'book@cafe.com', 'events@cafe.com']);
  });

  it('ranks the boxes a person reads first and a web designer’s box last (Harborlight: webmaster@ on the home page)', () => {
    expect(mailTier('webmaster@harborlight-oakland.com')).toBe(2);
    expect(mailTier('support@harborlight-oakland.com')).toBe(1);
    expect(mailTier('info@harborlight-oakland.com')).toBe(0);
    const site = 'http://www.harborlight-oakland.com/';
    expect(
      rankMails(
        ['webmaster@harborlight-oakland.com', 'support@harborlight-oakland.com', 'info@harborlight-oakland.com', 'sales@harborlight-oakland.com', 'someone@otherbiz.com'],
        site,
      ),
    ).toEqual(['info@harborlight-oakland.com', 'sales@harborlight-oakland.com', 'support@harborlight-oakland.com', 'webmaster@harborlight-oakland.com']);
  });

  it('keeps the free mailbox next to the domain one (Velvetloom: info@ dead, gmail alive)', () => {
    expect(rankMails(['info@Velvetloomrugs.com', 'info@velvetloomrugs.com', 'velvetloomrugs@gmail.com'], 'http://www.velvetloomrugs.com/')).toEqual([
      'info@velvetloomrugs.com',
      'velvetloomrugs@gmail.com',
    ]);
  });

  it('finds the contact page of the site itself', () => {
    const html = `<a href="/aboutus.html">About</a> <a href="contactus.html">Contact Us</a> <a href="https://facebook.com/x">FB</a> <a href="/menu.html">Menu</a>`;
    expect(contactPages(html, 'http://www.harborlight-oakland.com/')).toEqual([
      'http://www.harborlight-oakland.com/contactus.html',
      'http://www.harborlight-oakland.com/aboutus.html',
    ]);
  });

  it('keeps the spare addresses in one notes line; a site read with none is an empty list, never read is null', () => {
    expect(sparesOf(`x\n${spareLine(['a@b.com', 'c@b.com'])}`)).toEqual(['a@b.com', 'c@b.com']);
    expect(sparesOf('x\nадреса на сайте: —')).toEqual([]);
    expect(sparesOf('nothing here')).toBeNull();
  });

  it('tells «this address is dead» from an ordinary out-of-office', () => {
    expect(DEAD_ADDRESS.test('This email address is no longer valid. Please refer to our website contact information.')).toBe(true);
    expect(DEAD_ADDRESS.test('This inbox is not monitored. Please call us.')).toBe(true);
    expect(DEAD_ADDRESS.test('Thanks for your email! I am out of the office until Monday and will reply when I am back.')).toBe(false);
    expect(DEAD_ADDRESS.test('We received your message and will get back to you within 24 hours.')).toBe(false);
  });
});

describe('an address that is probably dead (17.12)', () => {
  it('holds a Yahoo box on a site untouched since 2012 (Elm House bounced)', () => {
    const years = copyrightYears('legacy; © 2012\n2809 South 6th Street');
    expect(years).toEqual([2012]);
    expect(doubtfulMail('frankie@yahoo.com', 'http://www.cresswellstudio.com/', years, 2026)).toMatch(/2012/);
  });
  it('holds a box on a near-twin of the site domain (Petra bounced)', () => {
    expect(doubtfulMail('robin@petracoffee.com', 'http://www.petrascoffee.com/home.html', [], 2026)).toMatch(/чужом домене/);
  });
  it('lets the usual addresses go', () => {
    expect(doubtfulMail('frankie@yahoo.com', 'cresswellstudio.com', [2024], 2026)).toBeNull();
    expect(doubtfulMail('shop@gmail.com', 'oldshop.com', [2009], 2026)).toBeNull();
    expect(doubtfulMail('info@shop.com', 'https://www.shop.com/', [2010], 2026)).toBeNull();
  });
});
