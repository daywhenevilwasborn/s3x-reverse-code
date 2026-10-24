import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { gigsContract } from './contract';
import { gigsService } from './main';
import { parseForhire, parseJobicy, parseRemoteOk, parseRemotive, parseWorkingNomads, parseWwr, plain, scoreGig } from './sources';

let app: TestApp;
afterEach(() => app?.close());

const WWR = `<?xml version="1.0"?><rss><channel>
<item><title><![CDATA[Acme: Senior Next.js Developer]]></title><link>https://weworkremotely.com/remote-jobs/acme-nextjs</link><guid>https://weworkremotely.com/remote-jobs/acme-nextjs</guid><type>Contract</type><pubDate>Fri, 17 Oct 2026 10:00:00 +0000</pubDate><description><![CDATA[<p>Build a <b>landing page</b> &amp; dashboard</p>]]></description></item>
<item><title>no link here</title></item>
</channel></rss>`;

const FORHIRE = `<feed><entry><id>t3_abc</id><title>[Hiring] Logo designer for a coffee brand</title><link href="https://www.reddit.com/r/forhire/comments/abc/x/"/><updated>2026-10-17T09:00:00+00:00</updated><content type="html">&lt;p&gt;Budget $200&lt;/p&gt;</content></entry>
<entry><id>t3_def</id><title>[For Hire] Web developer, 5 years</title><link href="https://www.reddit.com/r/forhire/comments/def/y/"/><updated>2026-10-17T09:00:00+00:00</updated><content type="html"></content></entry></feed>`;

describe('feed parsers', () => {
  it('reads We Work Remotely items and unwraps the HTML', () => {
    const [gig, ...rest] = parseWwr(WWR);
    expect(rest).toEqual([]);
    expect(gig).toMatchObject({ company: 'Acme', title: 'Senior Next.js Developer', kind: 'contract', summary: 'Build a landing page & dashboard', postedAt: '2026-10-17T10:00:00.000Z' });
  });

  it('keeps only [Hiring] posts from r/forhire', () => {
    const gigs = parseForhire(FORHIRE);
    expect(gigs).toHaveLength(1);
    expect(gigs[0]).toMatchObject({ title: 'Logo designer for a coffee brand', kind: 'request', summary: 'Budget $200' });
  });

  it('reads the JSON feeds and survives garbage', () => {
    expect(parseRemoteOk(JSON.stringify([{ legal: 'notice' }, { id: 1, position: 'Webflow designer', company: 'Foo', url: 'https://remoteok.com/1', salary_min: 40000, salary_max: 60000, tags: ['webflow'], date: '2026-10-17T00:00:00Z' }]))).toMatchObject([{ title: 'Webflow designer', budget: '$40000–60000/год' }]);
    expect(parseRemotive(JSON.stringify({ jobs: [{ id: 2, title: 'React dev', company_name: 'Bar', url: 'https://remotive.com/2', job_type: 'contract', publication_date: '2026-10-17T00:00:00' }] }))).toMatchObject([{ kind: 'contract' }]);
    expect(parseJobicy(JSON.stringify({ jobs: [{ id: 3, jobTitle: 'Logo designer', companyName: 'Baz', url: 'https://jobicy.com/3', jobType: ['Freelance'] }] }))).toMatchObject([{ kind: 'contract' }]);
    expect(parseWorkingNomads(JSON.stringify([{ url: 'https://workingnomads.com/4', title: 'Scraper dev', description: '<p>x</p>', tags: 'python' }]))).toHaveLength(1);
    for (const parse of [parseRemoteOk, parseRemotive, parseJobicy, parseWorkingNomads, parseWwr, parseForhire]) expect(parse('not a feed at all')).toEqual([]);
  });

  it('turns HTML and entities into one clean line', () => {
    expect(plain('&lt;p&gt;Hello&nbsp;&amp;   <b>world</b>&lt;/p&gt;')).toBe('Hello & world');
  });

  it('scores listings by our topics, title hits counting double', () => {
    expect(scoreGig('Landing page designer', '')).toBeGreaterThanOrEqual(2);
    expect(scoreGig('Office assistant', 'we use figma sometimes')).toBe(1);
    expect(scoreGig('Truck driver', 'must have a licence')).toBe(0);
    // a project beats a job, a senior title weighs less, a direct request always shows
    expect(scoreGig('Landing page designer', '', 'contract')).toBe(scoreGig('Landing page designer', '') + 2);
    expect(scoreGig('Senior frontend developer', '')).toBe(scoreGig('Frontend developer', '') - 1);
    expect(scoreGig('Looking for device owners', '', 'request')).toBe(1);
    expect(scoreGig('Office manager', '', 'contract')).toBe(0);
  });

  it('repairs text that was decoded as Latin-1 twice', () => {
    expect(plain('QuÃ© es Deazy')).toBe('Qué es Deazy');
    expect(plain('plain ascii stays')).toBe('plain ascii stays');
  });
});

describe('gigs service', () => {
  it('stores new listings once, hides off-topic ones, and keeps working when a feed fails', async () => {
    app = createTestApp({ modules: ['gigs'] });
    app.http.handler = (url) => {
      if (url.includes('weworkremotely.com/categories/remote-programming')) return new Response(WWR);
      if (url.includes('reddit.com')) return new Response(FORHIRE);
      if (url.includes('remoteok')) return Response.json([{ id: 9, position: 'Truck dispatcher', company: 'X', url: 'https://remoteok.com/9' }]);
      return new Response('down', { status: 503 });
    };
    const client = app.client(gigsContract);

    const first = await client.refresh();
    expect(first.added).toBe(3);
    expect(first.errors.length).toBeGreaterThan(0);
    expect((await client.refresh()).added).toBe(0);

    const onTopic = await client.list({});
    expect(onTopic.map((g) => g.title).sort()).toEqual(['Logo designer for a coffee brand', 'Senior Next.js Developer']);
    expect((await client.list({ everything: true })).map((g) => g.title)).toContain('Truck dispatcher');

    const [gig] = onTopic;
    expect((await client.setStatus({ id: gig!.id, status: 'applied' })).status).toBe('applied');
    expect(await client.list({ status: 'applied' })).toHaveLength(1);
    expect(gigsService(app.ctx).freshCount()).toBe(1);

    const sources = await client.sources();
    expect(sources.find((s) => s.id === 'wwr-programming')).toMatchObject({ count: 1, lastError: null });
    expect(sources.find((s) => s.id === 'jobicy')?.lastError).toBe('HTTP 503');
  });
});
