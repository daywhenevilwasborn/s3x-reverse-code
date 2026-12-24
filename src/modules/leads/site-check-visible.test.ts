import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { claimsOf, judge } from './presend';
import { analyzeHtml, brokenParts, findingFor, pageImages, pageLinks, placeholderQuotes, rawCodeQuote, type SiteReport } from './site-check';

/** the check finds what a visitor SEES broken, and quotes it, so the letter can point at it exactly. */
describe('visible faults, quoted', () => {
  it('finds a builder template left on the page and quotes it (Mossley Cake Studio, 16.11)', () => {
    const page = `<html><head><meta name="viewport" content="width=device-width"></head><body><h1>Mossley Cake Studio</h1><p>Your Custom Text Here</p>
      <p>${'We bake cakes with real butter and vanilla. '.repeat(10)}</p><div>Summary Block This block is invalid. Please check the block settings.</div>
      <p>Aenean eu leo Quam Quisque iaculis facilisis lacinia.</p><a href="/order">Order</a></body></html>`;
    const r = analyzeHtml(page, 2026, 'https://mossleycakestudio.com/');
    expect(r.problems).toContain('placeholder');
    expect(r.seen.placeholder).toMatch(/"Your Custom Text Here"/i);
    expect(r.seen.placeholder).toMatch(/This block is invalid/i);
  });

  it('a real page with «Sample Page» as a title alone is not a template leftover', () => {
    expect(placeholderQuotes('Our Sample Page of cakes and prices')).toBeNull();
    expect(placeholderQuotes('Welcome. Lorem ipsum dolor sit amet, consectetur adipiscing elit.')).toMatch(/lorem ipsum/i);
  });

  it('quotes the code a visitor sees (Peony Lake, 16.11)', () => {
    expect(rawCodeQuote('Peony Lake Flowers and Events !-- Event snippet for Purchase conversion page --> Weddings')).toMatch(/^"!-- Event snippet/);
  });

  it('reads the images and own links a visitor can click, without tracking pixels, mail or files', () => {
    const html = `<img src="/img/hero.jpg"><img src="data:image/gif;base64,R0"><img src="https://www.facebook.com/tr?id=1">
      <a href="/menu">Menu</a><a href="/menu/">Menu again</a><a href="mailto:a@b.c">Mail</a><a href="/files/menu.pdf">PDF</a><a href="https://other.com/x">Other</a><a href="#top">Top</a>`;
    expect(pageImages(html, 'https://cafe.com/')).toEqual(['https://cafe.com/img/hero.jpg']);
    expect(pageLinks(html, 'https://cafe.com/')).toEqual([{ url: 'https://cafe.com/menu', label: 'Menu' }]);
  });

  it('skips images in commented-out code and reads the picture a lazy loader swaps in, not its placeholder (11.12)', () => {
    // lumenry.com: the old logo is commented out; wickhamlane.com: Slider Revolution shows data-lazyload over dummy.png
    const html = `<!--<img src="/images/logo.svg" width="674">--><img decoding="async" src="//www.brows.example/wp-content/plugins/revslider/sr6/assets/assets/dummy.png" class="rev-slidebg rs-lazyload" data-lazyload="//www.brows.example/wp-content/uploads/2018/03/slide.jpg">
      <img alt="" data-src="https://images.squarespace-cdn.com/content/v1/1/image-asset.jpeg"><img src="/img/hero.jpg">`;
    expect(pageImages(html, 'https://www.brows.example/')).toEqual([
      'https://www.brows.example/wp-content/uploads/2018/03/slide.jpg',
      'https://images.squarespace-cdn.com/content/v1/1/image-asset.jpeg',
      'https://www.brows.example/img/hero.jpg',
    ]);
  });

  it('reads a mail address hidden as character codes as mail, not as a dead page «/&» (rushtonplace.com, 26.11)', () => {
    const html = '<a href="&#x6d;&#x61;&#x69;&#x6c;&#x74;&#x6f;&#x3a;&#x73;&#x40;&#x63;&#x2e;&#x63;">&#x73;&#x65;&#x72;&#x76;&#x69;</a><a href="&#x2f;about">About</a>';
    expect(pageLinks(html, 'https://rushtonplace.com/')).toEqual([{ url: 'https://rushtonplace.com/about', label: 'About' }]);
  });

  it('counts only «not found» twice in a row as broken, never a timeout or a firewall', async () => {
    const html = '<img src="/a.jpg"><img src="/b.jpg"><img src="/c.jpg"><a href="/gallery">Gallery</a><a href="/about">About</a>';
    const status: Record<string, number> = { '/a.jpg': 404, '/b.jpg': 0, '/c.jpg': 403, '/gallery': 404, '/about': 200 };
    const r = await brokenParts(html, 'https://cafe.com/', async (u) => status[new URL(u).pathname] ?? 200);
    expect(r.images).toEqual(['a.jpg']);
    expect(r.links).toEqual([{ label: 'Gallery', url: 'https://cafe.com/gallery' }]);
  });

  it('never asks this computer or the router for an «image» a stranger wrote into the page', async () => {
    const asked: string[] = [];
    const server = createServer((req, res) => {
      asked.push(req.url ?? '');
      res.writeHead(404).end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;
    // by number, and by a name that leads to this computer: the second is stopped in the socket's own lookup
    const page = `<img src="http://127.0.0.1:${port}/reboot.png"><img src="http://localhost:${port}/off.png">`;
    const stranger = await brokenParts(page, 'https://cafe.example/');
    expect(asked).toEqual([]);
    expect(stranger.images).toEqual([]);
    // a site that itself runs on this computer is checked as before, at its own address only
    const own = await brokenParts(page, `http://127.0.0.1:${port}/`);
    await new Promise((done) => server.close(done));
    expect(own.images).toEqual(['reboot.png']);
    expect(new Set(asked)).toEqual(new Set(['/reboot.png']));
  });

  it('the finding names a visible fault before a slow page and before a missing booking', () => {
    expect(findingFor(['no_booking', 'placeholder'], null, null)).toMatch(/template text/);
    expect(findingFor(['slow', 'broken_links'], null, null, { score: 20, lcp: 12 })).toMatch(/Page not found/);
  });

  it('the last look before sending checks the new facts too', () => {
    const report = (problems: SiteReport['problems']): SiteReport => ({ url: 'x.com', problems, builder: null, year: null, finding: '' });
    const body = 'Hi,\n\nThe x.com homepage still shows leftover template text ("Your Custom Text Here"). I\'m Lulu.\n\nLulu, madetobetouched';
    expect(claimsOf(body)).toContain('placeholder');
    expect(judge(body, report(['placeholder'])).ok).toBe(true);
    expect(judge(body, report([])).ok).toBe(false);
    expect(claimsOf('Hi, the "Gallery" link on x.com opens "Page not found". I\'m Lulu.')).toContain('broken_links');
    expect(claimsOf("Hi, some images on x.com don't load. I'm Lulu.")).toContain('broken_media');
  });
});
