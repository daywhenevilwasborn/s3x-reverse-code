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
    // five regexes had one: engine refusals (HTTP 401/402/403) were never seen as such, nor a mailbox's «535»,
    // a model's «As an AI…» refusal, a free-text «wyslano FB 12.10» in a sheet, or the word «logo» in a job
    const bad: string[] = [];
    for (const path of files(ROOT)) {
      const lines = readFileSync(path, 'utf8').split('\n');
      lines.forEach((line, i) => {
        // oxlint-disable-next-line eslint/no-control-regex -- the test looks for stray control characters
        if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(line)) bad.push(`${relative(ROOT, path)}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });

  it('has no word boundary next to a letter JavaScript does not count as one: Cyrillic or Polish there never matches', () => {
    // a JS word boundary knows only A-Z, a-z, 0-9 and _: next to «год», «нет», «ę» or «ż» it is never true, so the word is
    // never found («в год» in prices, a model's «нет» to a lesson, «mogę», «zł», «Żabka» among the chains, «код»)
    // oxlint-disable-next-line eslint/no-control-regex -- the pattern is about non-ASCII next to \b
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

  it('switches the type checker off nowhere: no ts-nocheck, ts-ignore or ts-expect-error directive in src', () => {
    const bad: string[] = [];
    const DIRECTIVE = new RegExp(['@ts-', 'nocheck|@ts-', 'ignore|@ts-', 'expect-error'].join(''));
    for (const path of files(ROOT)) {
      if (!/\.(?:ts|tsx)$/.test(path)) continue;
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (DIRECTIVE.test(line)) bad.push(`${relative(ROOT, path)}:${i + 1}`);
        });
    }
    expect(bad).toEqual([]);
  });

  it('pauses on the main side come from ctx.clock.wait: no hand-made setTimeout sleep, except a wait on a real process', () => {
    // a pause between requests made by hand cannot be skipped by a test's ManualClock (15.12: seven were found)
    const REAL = new Map([
      ['main/core/clock.ts', 'the system clock itself'],
      ['main/page-render.ts', 'runs inside the page being rendered'],
      ['main/page-sight.ts', 'runs inside the page being looked at'],
      ['modules/agents/bridge.ts', 'a terminal session starting up'],
      ['modules/agents/run/site-study.ts', 'a real browser loading a page'],
      ['modules/site/main.ts', 'the dev server coming up'],
    ]);
    const SLEEP = new RegExp(['new Promise\\(\\(\\w+\\) => set', 'Timeout\\('].join(''));
    const bad: string[] = [];
    for (const path of files(ROOT)) {
      const rel = relative(ROOT, path).replaceAll('\\', '/');
      if (!/^(?:main|modules)\/.*\.ts$/.test(rel) || rel.endsWith('.test.ts') || REAL.has(rel)) continue;
      readFileSync(path, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (SLEEP.test(line)) bad.push(`${rel}:${i + 1}`);
        });
    }
    expect(bad).toEqual([]);
  });
});
