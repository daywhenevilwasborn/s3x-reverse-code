import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { osintContract } from './contract';
import { judgePerson } from './dossier/judge';
import { oneOwner, recognisePerson, scrub, type Profile } from './dossier/person';

let app: TestApp | null = null;
afterEach(() => {
  app?.close();
  app = null;
});
const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { 'content-type': 'application/json' } });
const boot = (answer: (url: string) => Response | null) => {
  app = createTestApp({ now: '2027-01-02T12:00:00.000Z' });
  app.http.handler = (async (url: string) => answer(url) ?? new Response('', { status: 404 })) as never;
  return app.client(osintContract);
};
const page = (source: string, url: string, links: string[] = []): Profile => ({ source, url, links, name: '', since: '', says: '', work: '' });

describe('osint: a person', () => {
  it('takes a nick, a link to a profile or a name, and never a mail address or a phone', () => {
    expect(recognisePerson('@ada_codes')).toEqual({ nick: 'ada_codes' });
    expect(recognisePerson('https://github.com/ada-codes?tab=x')).toEqual({ nick: 'ada-codes' });
    expect(recognisePerson('Ada Przykładowa, grafik')).toEqual({ name: 'Ada Przykładowa', about: 'grafik' });
    for (const bad of ['ada@example.com', '+48 000 000 000', 'ul. Zmyślona 5/7']) expect(() => recognisePerson(bad)).toThrow();
  });

  it('cuts addresses, phones and mail out of what a profile says', () => {
    const s = scrub('<p>Designer. ada@example.com, ada (at) example.com, tel. +48 000 000 000, ul. Zmyślona 12/4, 12 Made Up Street</p>');
    expect(s).toContain('Designer');
    expect(s).not.toMatch(/example|000|Zmy|Made/);
    expect(scrub('Husband, Dad, Software Engineer. Father of two. Works on maps')).toBe('Software Engineer. Works on maps');
    expect(scrub('Mother tongue: Java, сонный математик')).not.toMatch(/Mother/);
    expect(scrub('сонный математик')).toBe('сонный математик');
  });

  it('only profiles that name each other are one person; a shared nick is not enough', () => {
    const a = page('GitHub', 'https://github.com/ada', ['https://ada.example']);
    const b = page('DEV', 'https://dev.to/ada', ['https://github.com/Ada/']);
    const c = page('GitLab', 'https://gitlab.com/ada');
    expect(oneOwner([a, b, c])).toEqual(new Set([a, b]));
    expect(oneOwner([a, c]).size).toBe(0);
  });

  it('makes a dossier by a nick: linked profiles first, private things left out, and it can be looked at again', async () => {
    const osint = boot((url) => {
      if (url.includes('api.github.com/users/')) return json({ login: 'ada', type: 'User', name: 'Ada Example', company: '@madeup', blog: 'ada.example', bio: 'write to ada@example.com', location: 'Nowhere 1', email: 'ada@example.com', created_at: '2015-03-01T00:00:00Z' });
      if (url.includes('dev.to')) return json({ username: 'ada', name: 'Ada', github_username: 'ada', location: 'Nowhere 1' });
      if (url.includes('gitlab.com')) return json([{ username: 'ada', name: 'Somebody Else' }]);
      if (url.includes('hacker-news')) return json(null);
      return null;
    });
    const c = await osint.person({ query: '@Ada' });
    expect(c).toMatchObject({ kind: 'person', query: '@ada', title: 'Ada Example (@Ada)', lon: null });
    expect(c.facts.filter((f) => f.key === 'person.linked').map((f) => f.source)).toEqual(['GitHub', 'DEV']);
    expect(c.facts.find((f) => f.key === 'person.profile')).toMatchObject({ source: 'GitLab' });
    expect(c.facts.find((f) => f.key === 'person.link')).toMatchObject({ look: 'ada.example' });
    expect(JSON.stringify(c.facts)).not.toMatch(/Nowhere|@example/);
    expect(c.flags.map((f) => f.key)).toEqual(['sameNick', 'linked']);
    expect(await osint.recheck({ id: c.id })).toMatchObject({ id: c.id, kind: 'person' });
    await expect(osint.person({ query: 'ada@example.com' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('by a name it says that namesakes are possible, and nothing found is no accusation', () => {
    expect(judgePerson('Ada Example', [{ key: 'web.hit', value: 'x', source: 'y', url: '' }]).map((f) => f.key)).toEqual(['namesakes']);
    expect(judgePerson('@ada', []).map((f) => f.tone)).toEqual(['info']);
  });
});
