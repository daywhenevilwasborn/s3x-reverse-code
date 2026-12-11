import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..');
const TEXT = /\.(?:ts|tsx|mjs|cjs|js|css|sql|json|html|md)$/;

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (TEXT.test(name)) yield path;
  }
}

describe('source hygiene (11.12)', () => {
  it('has no control characters in the code: a backslash-b written through a script becomes a backspace and silently breaks a regex', () => {
    // five regexes had one until 11.12: engine refusals (HTTP 401/402/403) were never seen as such, nor a mailbox's «535»,
    // a model's «As an AI…» refusal, a free-text «wyslano FB 12.10» in a sheet, or the word «logo» in a job
    const bad: string[] = [];
    for (const path of files(ROOT)) {
      const lines = readFileSync(path, 'utf8').split('\n');
      lines.forEach((line, i) => {
        if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(line)) bad.push(`${relative(ROOT, path)}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('has no word boundary next to a letter JavaScript does not count as one: Cyrillic or Polish there never matches', () => {
    // a JS word boundary knows only A-Z, a-z, 0-9 and _: next to «год», «нет», «ę» or «ż» it is never true, so the word is
    // never found (11.12: «в год» in prices, a model's «нет» to a lesson, «mogę», «zł», «Żabka» among the chains, «код»)
    const NEAR = /\\b(?:\((?:\?:)?)?[^\x00-\x7F]|[^\x00-\x7F][\])?*+]*\\b/;
    const bad: string[] = [];
    for (const path of files(ROOT)) {
      if (!/\.(?:ts|tsx|mjs|cjs|js)$/.test(path)) continue;
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (NEAR.test(line)) bad.push(`${relative(ROOT, path)}:${i + 1}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
