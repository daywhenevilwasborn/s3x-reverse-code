import { describe, expect, it } from 'vitest';
import { missing } from '../../../scripts/i18n-scan.mjs';
import en from './en-dict.json';
import pl from './pl-dict.json';

const DICTIONARIES: [string, Record<string, string>][] = [
  ['pl', pl],
  ['en', en],
];
const holes = (text: string) => (text.match(/\{\d+\}/g) ?? []).sort().join(' ');

describe('interface translations', () => {
  it('every Russian text of the interface has a Polish and an English version (`npm run i18n` prints the missing ones)', () => {
    expect(missing([pl, en]).map((t) => `${t.file}:${t.line} ${t.text}`)).toEqual([]);
  });

  it.each(DICTIONARIES)('%s: a translation keeps the values of its text and no line is empty', (_, dict) => {
    const broken = Object.entries(dict).filter(([ru, out]) => !out.trim() || holes(ru) !== holes(out));
    expect(broken).toEqual([]);
  });

  it.each(DICTIONARIES)('%s: nothing is left Russian in a translation', (_, dict) => {
    // the name of the language itself, a placeholder and the words the program reads in a task's text stay as they are
    const meant = /^Русский$|Interface language|ID_АККАУНТА|«Зачем:»/;
    expect(Object.entries(dict).filter(([ru, out]) => /[а-яё]/i.test(out) && !meant.test(ru))).toEqual([]);
  });
});
