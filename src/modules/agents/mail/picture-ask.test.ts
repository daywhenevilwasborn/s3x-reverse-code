import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { judge, leadsService, type SiteReport, unreadFacts } from '@modules/leads/api';
import { lettersOf } from '../cardinal/letters-fate';
import { agentsService } from '../services';
import { OutboxService } from './outbox';
import { likeness, LIKENESS_LIMIT, lintDraft, US_FOOTER } from './letter-style';
import { offersPicture, pictureAskPass, SHOWN, showsWhatItSays, STOP, withPicture } from './picture-ask';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});

const D = 'madeupvision.example';
const letter = (fact: string, moment: string, rest: string): string => `Hi,\n\n${fact}\n\n${moment}\n\n${rest}\n\n${US_FOOTER}`;
const OFFER = `I'm Lulu; I fix and build websites for local shops and studios. I can fix the broken links so every page opens, and check the whole website for others, for $49, usually in 1–2 days.\n\nIf you'd rather have a whole new site instead, that's an option too.\n\nWant it sorted this week?`;
const LINKS = letter(`On ${D}, the "schedule an appointment" and "your feedback" links both lead to an error page.`, 'A patient who sets out to book an eye exam hits a dead end there and has to call instead.', OFFER);

describe('a first letter that offers the screenshot instead of the repair', () => {
  it('keeps the fact, the moment and who writes, and asks one thing without a price', () => {
    const made = withPicture({ subject: `Links on ${D}`, body: LINKS }, D, 4)!;
    expect(made.problem).toBe('broken_links');
    expect(made.subject).toBe(`Links on ${D}`);
    const paras = made.body.split('\n\n');
    expect(paras.slice(0, 4)).toEqual(LINKS.split('\n\n').slice(0, 3).concat("I'm Lulu; I fix and build websites for local shops and studios."));
    expect(paras[4]).toMatch(/screenshot.*(?:\?|enough\.|"yes"\.)$/);
    expect(made.body).not.toMatch(/\$|new site|whole new|fix the broken/);
    expect(made.body.endsWith(US_FOOTER)).toBe(true);
    // once is enough
    expect(withPicture(made, D, 4)).toBeNull();
  });

  it('passes our own checks in every wording, for every fault a picture shows', () => {
    const facts = {
      broken_links: `The "Classes" link on ${D} opens an error page.`,
      no_mobile: `On a phone, ${D} shows a shrunken desktop version of the page.`,
      broken_media: `One of the images on ${D} doesn't load.`,
      placeholder: `${D} still shows template text to visitors: "Lorem ipsum dolor".`,
      raw_code: `On ${D}, a piece of website code shows up as plain text: "<!-- hero -->".`,
    } as const;
    for (const [problem, fact] of Object.entries(facts) as [keyof typeof facts, string][]) {
      expect(SHOWN).toContain(problem);
      for (let lead = 0; lead < 8; lead += 1) {
        const made = withPicture({ subject: `a page on ${D}`, body: letter(fact, 'Someone new to the shop gets nothing there.', OFFER) }, D, lead)!;
        const issues = lintDraft({ heading: 'Лид #1: X', body: `**Канал:** email\n**Тема:** ${made.subject}\n**Текст:**\n${made.body}` }, 'us');
        expect(issues, made.body).toEqual([]);
        expect(unreadFacts(made.body), made.body).toEqual([]);
        const report: SiteReport = { url: `https://${D}/`, problems: [problem], builder: null, year: null, finding: '', screen: 'classes lorem ipsum dolor <!-- hero -->' };
        expect(judge(made.body, report, undefined, made.subject).reason, made.body).toBe('');
      }
    }
  });

  it('leaves alone what a picture does not show and what is not laid out as our letters', () => {
    const no = (fact: string) => withPicture({ subject: 's', body: letter(fact, 'Someone waits.', OFFER) }, D, 1);
    expect(no(`I couldn't find a way to book online on ${D}.`)).toBeNull();
    expect(no(`Browsers label ${D} "Not secure", because it opens without HTTPS.`)).toBeNull();
    expect(no(`Google's phone test (PageSpeed) gives ${D} 23 out of 100, and the main content takes about 9 seconds to appear on a typical mobile connection.`)).toBeNull();
    expect(withPicture({ subject: 's', body: `The "Classes" link on ${D} opens an error page. Want it fixed for $49?` }, D, 1)).toBeNull();
  });

  it('puts right a subject cut in the address or made of a button’s words, and a name said twice', () => {
    const subject = (s: string) => withPicture({ subject: s, body: LINKS }, D, 1)!.subject;
    expect(subject('The follow this link for more info! link on madeupvis')).toBe(`A link on ${D}`);
    expect(subject(`Learn more page on ${D}`)).toBe(`A link on ${D}`);
    expect(subject(`Journal page on ${D}`)).toBe(`Journal page on ${D}`);
    const twice = withPicture({ subject: 's', body: letter(`On ${D}, the "LEARN MORE" and "LEARN MORE" links both lead to an error page.`, 'Someone taps one.', OFFER) }, D, 1)!;
    expect(twice.body).toContain(`On ${D}, the "LEARN MORE" link leads to an error page.`);
    // words the site check cut in the middle are not quoted; the picture may then be of any of the links
    const cut = withPicture({ subject: 's', body: letter(`On ${D}, the "Learn more about our used and" link leads to an error page.`, 'Someone taps it.', OFFER) }, D, 1)!;
    expect(cut.body).toContain(`One of the links on ${D} leads to an error page.`);
    expect(showsWhatItSays({ caption: 'ссылка «Learn more about our used and» ведёт сюда: /used', problem: 'broken_links' }, cut)).toBe(true);
  });

  it('the picture has to be of the very link the letter names', () => {
    const link = (caption: string, body: string, of = 'broken_links') => showsWhatItSays({ caption, problem: of }, { body, problem: 'broken_links' });
    expect(link('ссылка «Classes» ведёт сюда: /classes', 'the "classes" link')).toBe(true);
    expect(link('ссылка «Prices» ведёт сюда: /prices', 'the "Classes" link')).toBe(false);
    expect(link('одна из ссылок ведёт сюда: /map', 'the link to the map page')).toBe(true);
    // a picture of another fault, one from before the problem was kept, none at all
    expect(link('так сайт выглядит на телефоне', 'the "Classes" link', 'no_mobile')).toBe(false);
    expect(link('ссылка «Classes» ведёт сюда: /classes', 'the "Classes" link', '')).toBe(false);
    expect(showsWhatItSays(null, { body: 'x', problem: 'no_mobile' })).toBe(false);
  });

  it('two letters of the same fault do not read alike', () => {
    const moments = ['A parent curious about lessons clicks it and only gets an error.', 'A rider with a flat tire who wants the opening hours has nowhere to go but back.', 'Someone who wants to know the prices before the first visit has to call and ask.'];
    const recent: string[] = [];
    for (const [i, m] of moments.entries()) {
      const made = withPicture({ subject: 's', body: letter(`The "Classes${i}" link on shop${i}.example opens an error page.`, m, OFFER.replace("I'm Lulu; I fix and build websites for local shops and studios.", '')) }, `shop${i}.example`, i, recent)!;
      for (const r of recent) expect(likeness(r, made.body)).toBeLessThan(LIKENESS_LIMIT);
      recent.push(made.body);
    }
  });
});

function seed(a: TestApp, body: string, over: { status?: string; sentAt?: string; lead?: string } = {}): { id: number; lead: number } {
  const n = (a.ctx.db.prepare('SELECT COUNT(*) AS n FROM leads').get() as { n: number }).n;
  const lead = Number(
    a.ctx.db
      .prepare("INSERT INTO leads (name, channel, url, contact, niche, city, language, status, notes, search_text, created_at, updated_at) VALUES (?, 'email', ?, ?, 'optician', 'Austin', 'en', ?, 'site-check видно broken_links: «schedule an appointment» → /book', 'x', '2026-12-14', '2026-12-14')")
      .run(`Made Up ${n}`, `https://${D}`, `hi${n}@${D}`, over.lead ?? 'queued').lastInsertRowid,
  );
  const id = Number(
    a.ctx.db
      .prepare("INSERT INTO agent_outbox (region, mailbox, lead_id, to_addr, subject, body, status, issues, error, created_at, sent_at) VALUES ('us', 'us', ?, ?, ?, ?, ?, '', '', '2026-12-14T10:00:00Z', ?)")
      .run(lead, `hi${n}@${D}`, `Links on ${D}`, body, over.status ?? 'ready', over.sentAt ?? null).lastInsertRowid,
  );
  return { id, lead };
}
const on = (a: TestApp, value = true): void => void a.ctx.settings.update('reverse', { mechanics: { ...a.ctx.settings.get().reverse.mechanics, pictureAsk: value } });
const bodyOf = (a: TestApp, id: number): string => (a.ctx.db.prepare('SELECT body FROM agent_outbox WHERE id = ?').get(id) as { body: string }).body;

describe('a new draft', () => {
  it('comes into the queue with the picture’s question when the picture is there, and with its price when it is not', () => {
    app = createTestApp({ now: '2026-12-24T21:00:00Z', modules: ['agents', 'leads'] });
    on(app);
    const box = new OutboxService(app.ctx, agentsService(app.ctx));
    const of = vi.spyOn(leadsService(app.ctx).site.photos, 'of').mockReturnValue({ image: '', caption: 'ссылка «schedule an appointment» ведёт сюда: /book', problem: 'broken_links', at: '' });
    const writer = agentsService(app.ctx).overview().find((a) => a.slug === 'letters')!;
    const come = (): string => {
      const { lead } = seed(app!, 'x', { status: 'skipped' });
      app!.ctx.db.prepare('DELETE FROM agent_outbox WHERE lead_id = ?').run(lead);
      const task = agentsService(app!.ctx).createTask(writer.id, 'Письма США', '');
      box.ingest(task.id, 'us', `## Лид #${lead}: X\n**Канал:** email\n**Тема:** Links on ${D}\n**Текст:**\n${LINKS}`, () => false);
      return (app!.ctx.db.prepare('SELECT body FROM agent_outbox WHERE lead_id = ?').get(lead) as { body: string }).body;
    };
    expect(offersPicture(come())).toBe(true);
    of.mockReturnValue(null);
    expect(come()).toContain('$49');
    of.mockReturnValue({ image: '', caption: 'ссылка «schedule an appointment» ведёт сюда: /book', problem: 'broken_links', at: '' });
    // stopped by its own rule: new drafts stop too
    app.ctx.state.set('mail.picask.stopped', '2027-02-01T00:00:00Z');
    expect(come()).toContain('$49');
  });
});

describe('the letters already waiting', () => {
  it('change only after the owner’s yes, only with a picture, once, and go back with one undo', async () => {
    app = createTestApp({ now: '2026-12-24T21:00:00Z', modules: ['agents', 'leads'] });
    const photos = leadsService(app.ctx).site.photos;
    const take = vi.spyOn(photos, 'take').mockResolvedValue(true);
    vi.spyOn(photos, 'of').mockReturnValue({ image: '', caption: 'ссылка «schedule an appointment» ведёт сюда: /book', problem: 'broken_links', at: '' });
    const { id } = seed(app, LINKS);
    expect(await pictureAskPass(app.ctx, app.clock.now(), false)).toBe(0);
    expect(take).not.toHaveBeenCalled();
    on(app);
    expect(await pictureAskPass(app.ctx, app.clock.now(), true)).toBe(0);
    expect(await pictureAskPass(app.ctx, app.clock.now(), false)).toBe(1);
    expect(take).toHaveBeenCalledWith(expect.any(Number), 'broken_links', '«schedule an appointment» → /book', `https://${D}`);
    expect(offersPicture(bodyOf(app, id))).toBe(true);
    expect(await pictureAskPass(app.ctx, app.clock.now(), false)).toBe(0);
    expect(app.ctx.actions.undoMechanic('mech.picask.')).toEqual({ undone: 1, failed: 0 });
    expect(bodyOf(app, id)).toBe(LINKS);
    // undone by hand is not done again by the next pass
    expect(await pictureAskPass(app.ctx, app.clock.now(), false)).toBe(0);
  });

  it('a letter without a picture, or with a picture of another link, keeps its text', async () => {
    app = createTestApp({ now: '2026-12-24T21:00:00Z', modules: ['agents', 'leads'] });
    on(app);
    const photos = leadsService(app.ctx).site.photos;
    vi.spyOn(photos, 'take').mockResolvedValueOnce(false).mockResolvedValue(true);
    vi.spyOn(photos, 'of').mockReturnValue({ image: '', caption: 'ссылка «Prices» ведёт сюда: /prices', problem: 'broken_links', at: '' });
    const a = seed(app, LINKS);
    const b = seed(app, LINKS);
    expect(await pictureAskPass(app.ctx, app.clock.now(), false)).toBe(0);
    expect([bodyOf(app, a.id), bodyOf(app, b.id)]).toEqual([LINKS, LINKS]);
  });

  it('stops by itself after enough letters without one answer, and is counted apart from the letters with a price', async () => {
    app = createTestApp({ now: '2027-02-01T10:00:00Z', modules: ['agents', 'leads'] });
    on(app);
    const take = vi.spyOn(leadsService(app.ctx).site.photos, 'take').mockResolvedValue(true);
    const made = withPicture({ subject: 's', body: LINKS }, D, 1)!.body;
    for (let i = 0; i < STOP.letters; i += 1) seed(app, made, { status: 'sent', sentAt: '2027-01-10T15:00:00Z', lead: 'sent' });
    const waiting = seed(app, LINKS);
    expect(await pictureAskPass(app.ctx, app.clock.now(), false)).toBe(0);
    expect(take).not.toHaveBeenCalled();
    expect(bodyOf(app, waiting.id)).toBe(LINKS);
    expect(lettersOf(app.ctx.db).variants.find((v) => v.axis === 'вопрос')).toMatchObject({ label: 'прислать снимок', sent: STOP.letters, answered: 0 });
  });
});
