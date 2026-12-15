import { describe, expect, it } from 'vitest';
import { portfolioLeft, withoutLinks } from './letter-text';

/*
 * (a test in the owner's Gmail): the same letter from studio@ went to Spam with the madetobetouched.pages.dev link
 * and to the Inbox without it. Letters queued before that still carry the link in one of the six old introductions:
 * they go out without it, the rest of the sentence kept.
 */
const OLD_INTROS: [string, string][] = [
  ["I'm Lulu, a web designer for small businesses; you can see my work at https://madetobetouched.pages.dev/?src=l2080.", "I'm Lulu, a web designer for small businesses."],
  ["I'm Lulu; I fix and build websites for local shops and studios (my work: madetobetouched.pages.dev).", "I'm Lulu; I fix and build websites for local shops and studios."],
  ['Lulu here, I build and repair sites for small businesses. Some of my work: https://madetobetouched.pages.dev/?src=l7.', 'Lulu here, I build and repair sites for small businesses.'],
  ["I'm Lulu, a freelance web designer working remotely from Poland; my sites are at madetobetouched.pages.dev.", "I'm Lulu, a freelance web designer working remotely from Poland."],
  ["I'm Lulu, and fixing small-business websites is what I do (examples: https://madetobetouched.pages.dev/?src=l12).", "I'm Lulu, and fixing small-business websites is what I do."],
  ["I'm Lulu, a web designer working with small local businesses; my portfolio is https://madetobetouched.pages.dev/?src=l2079.", "I'm Lulu, a web designer working with small local businesses."],
];

const FOOTER = `Lulu, madetobetouched
ul. Przykładowa 1, 00-001 Wrocław, Poland

If you'd rather not hear from me, reply "no" and I won't write again.`;

describe('US letters without the portfolio link (01.12)', () => {
  it('takes the link out of every old introduction and keeps the sentence', () => {
    for (const [before, after] of OLD_INTROS) {
      const letter = `Hi,\n\nThe homepage of x.com shows "Your Custom Text Here".\n\n${before}\n\nI can fix it for $39.\n\nWant it?\n\n${FOOTER}`;
      const out = withoutLinks(letter);
      expect(out).toContain(after);
      expect(out).not.toMatch(/pages\.dev/);
      expect(portfolioLeft(out)).toBe(false);
      // nothing else moved: the footer and the question are where they were
      expect(out.endsWith(FOOTER)).toBe(true);
      expect(out).toContain('Want it?');
    }
  });

  it('drops a link line of its own without leaving an empty paragraph', () => {
    const letter = `Hi,\n\nFact.\n\nYou can see my work at madetobetouched.pages.dev.\n\nWant it?\n\n${FOOTER}`;
    expect(withoutLinks(letter)).toBe(`Hi,\n\nFact.\n\nWant it?\n\n${FOOTER}`);
  });

  it('leaves a letter without the link as it is, and tells when a link it cannot take out is left', () => {
    const clean = `Hi,\n\nFact.\n\nI'm Lulu.\n\nWant it?\n\n${FOOTER}`;
    expect(withoutLinks(clean)).toBe(clean);
    expect(portfolioLeft(`Hi, see kreska-tatuaz.pages.dev for an example.\n\n${FOOTER}`)).toBe(true);
    expect(portfolioLeft(clean)).toBe(false);
  });
});

describe('the 16.11 lesson «portfolio in every letter» is void for the US writers (01.12)', () => {
  it('marks the old lesson for the US writers only', async () => {
    const { supersededLesson } = await import('../service');
    const old = 'Глаз 16.11 (Lelouch): (1) ссылка на портфолио madetobetouched.pages.dev в КАЖДОМ письме';
    expect(supersededLesson('letters-us2', old)).toMatch(/ОТМЕНЕНО 01\.12/);
    expect(supersededLesson('letters', old)).toMatch(/ОТМЕНЕНО 01\.12/);
    // the Polish writer keeps its portfolio line; other lessons are untouched
    expect(supersededLesson('letters-pl', old)).toBe(old);
    expect(supersededLesson('letters-us2', 'пиши «the broken link» при одной ссылке')).toBe('пиши «the broken link» при одной ссылке');
  });
});
