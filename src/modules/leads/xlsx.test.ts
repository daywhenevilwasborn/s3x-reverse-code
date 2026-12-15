import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { guessMapping, leadsFromRecords } from './csv';
import { sourceFromFileBytes, sourceFromXlsx } from './xlsx';

/** A minimal workbook the way Excel writes it: shared strings, an inline string, a number, a date serial, a gap in the cells. */
const book = (): Uint8Array =>
  zipSync({
    'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="Leady" sheetId="1" r:id="rId2"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet2.xml"/><Relationship Id="rId2" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/sharedStrings.xml': strToU8('<sst><si><t>Nazwa</t></si><si><t>Miasto</t></si><si><t>Ostatni kontakt</t></si><si><t>Kawiarnia &amp; Ciastka</t></si><si><r><t>Wro</t></r><r><t>cław</t></r></si><si><t>Kontakt</t></si></sst>'),
    'xl/worksheets/sheet1.xml': strToU8(
      '<worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="E1" t="s"><v>5</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2"><v>46023</v></c><c r="E2" t="inlineStr"><is><t>hello@kawiarnia.pl</t></is></c></row>' +
        '<row r="3"><c r="A3" t="inlineStr"><is><t>Bez daty</t></is></c><c r="B3"/><c r="E3"><v>600300400</v></c></row>' +
        '<row r="4"></row>' +
        '</sheetData></worksheet>',
    ),
    'xl/worksheets/sheet2.xml': strToU8('<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Zły arkusz</t></is></c></row></sheetData></worksheet>'),
  });

describe('xlsx import', () => {
  it('reads the first sheet by its relation, with shared and rich strings, gaps and date serials', () => {
    const src = sourceFromXlsx(book());
    expect(src.columns).toEqual(['Nazwa', 'Miasto', 'Ostatni kontakt', 'Kontakt']);
    expect(src.records).toEqual([
      { Nazwa: 'Kawiarnia & Ciastka', Miasto: 'Wrocław', 'Ostatni kontakt': '2026-01-01', Kontakt: 'hello@kawiarnia.pl' },
      { Nazwa: 'Bez daty', Miasto: '', 'Ostatni kontakt': '', Kontakt: '600300400' },
    ]);
  });

  it('feeds the same mapping as a CSV and is recognised by its content, not only its name', () => {
    const src = sourceFromFileBytes(book(), 'dane.bin');
    const parsed = leadsFromRecords(src.records, src.columns, guessMapping(src.columns));
    expect(parsed.rows.map((r) => [r.lead.name, r.lead.city, r.lead.channel, r.lead.lastContactOn])).toEqual([
      ['Kawiarnia & Ciastka', 'Wrocław', 'email', '2026-01-01'],
      ['Bez daty', '', expect.any(String), null],
    ]);
  });

  it('refuses a file that is not a workbook', () => {
    expect(() => sourceFromXlsx(strToU8('name;city\nA;B'))).toThrow(/XLSX/);
  });
});
