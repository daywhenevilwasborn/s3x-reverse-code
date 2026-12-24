import http from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkSite } from '@modules/leads/site-check';
import { webRead, withoutAgentNote } from './page';
import { TooLongToRead, withinTime } from './within-time';

/** 600 KB on which an ordinary «drop the tags» rule needs minutes */
const HOSTILE = '<'.repeat(600_000);
const slow = (): string => HOSTILE.replace(/<[^>]+>/g, ' ');

/** Every request of the site check gets this page. */
function siteAnswers(html: string): void {
  const answer = ((_target: unknown, _options: unknown, cb: (res: unknown) => void) => {
    const res = Object.assign(Readable.from([Buffer.from(html)]), { statusCode: 200, headers: { 'content-type': 'text/html' } });
    setImmediate(() => cb(res));
    const req = { on: () => req, once: () => req, end: () => req, destroy: () => req, setTimeout: () => req };
    return req;
  }) as never;
  vi.spyOn(https, 'request').mockImplementation(answer);
  vi.spyOn(http, 'request').mockImplementation(answer);
}

afterEach(() => vi.restoreAllMocks());

describe('a page built to be read for ever', () => {
  it('is stopped, and the next reading works', () => {
    const t = performance.now();
    expect(() => withinTime(slow, 200)).toThrow(TooLongToRead);
    expect(performance.now() - t).toBeLessThan(3000);
    expect(withinTime(() => 'the next page')).toBe('the next page');
  });

  it('passes results and errors of the job through, also from a reading inside a reading', () => {
    expect(withinTime(() => withinTime(() => [1, 2]).concat(withinTime(() => [3])))).toEqual([1, 2, 3]);
    expect(() => withinTime(() => JSON.parse('{'))).toThrow(SyntaxError);
    expect(() => withinTime(() => withinTime(slow, 100))).toThrow(TooLongToRead);
  });

  it('does not hold an agent that opens it', async () => {
    const answer = async () => new Response(`<title>x</title>${HOSTILE}`, { headers: { 'content-type': 'text/html' } });
    await expect(webRead(answer, 'https://example.com/', async () => ['93.184.216.34'])).rejects.toThrow(TooLongToRead);
  }, 15_000);

  it('gives the site check no fault to write about, while an ordinary page still does', async () => {
    siteAnswers(`<html><title>Northgate Bakery</title><body>${HOSTILE}`);
    expect(await checkSite('https://northgate.example', 2026)).toMatchObject({ problems: ['blocked'], finding: '' });
    siteAnswers(`<html><title>Northgate Bakery</title><body><font>Bread and cakes since 1998.</font><p>${'Fresh every day. '.repeat(40)}</p></body></html>`);
    expect((await checkSite('https://northgate.example', 2026)).problems).toEqual(expect.arrayContaining(['legacy', 'no_booking']));
  }, 15_000);

  it('drops the note for AI agents however its tags and comments are mixed', () => {
    const note = (between: string): string => `Fetch the complete documentation index at: ${between}https://docs.example.com/llms.txt</a> Text.`;
    for (const between of ['', '<a href="x">', '<!-- a > b --> <b><a>', '<!----><!---->']) expect(withoutAgentNote(note(between)).trim()).toBe('Text.');
    const t = performance.now();
    for (const unit of ['<!---->', '--><!--', '<a>']) withoutAgentNote(note(unit.repeat(20_000)).replace('llms', ''));
    expect(performance.now() - t).toBeLessThan(2000);
  });
});
