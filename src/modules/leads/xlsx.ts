import { charOf } from '@shared/text';
import { strFromU8, unzipSync } from 'fflate';
import { decodeTextFile } from './encoding';
import { sourceFromText, type ImportSource } from './csv';

/**
 * Reads the first sheet of an .xlsx workbook (a zip of XML files) into the same shape the CSV and JSON imports use.
 * Only values are read: formulas keep their last computed result, styles and other sheets are ignored.
 */

const MAX_ROWS = 20_000;
const MAX_PART_BYTES = 40 * 1024 * 1024;
const WANTED = /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/;

const decodeXml = (s: string): string =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => charOf(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => charOf(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** The text of all `<t>` runs inside a fragment (rich text is split into several runs; phonetic hints are left out). */
function runs(xml: string): string {
  const body = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  return [...body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1]!)).join('');
}

/** "AB12" → column index 27 (A = 0). */
function columnOf(ref: string): number {
  let n = 0;
  for (const ch of /^[A-Z]+/i.exec(ref)?.[0].toUpperCase() ?? '') n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Excel stores dates as day numbers since 1899-12-30. */
function isoFromSerial(serial: number): string {
  return new Date(Date.UTC(1899, 11, 30) + Math.round(serial) * 86_400_000).toISOString().slice(0, 10);
}

const DATE_HEADER = /(date|data|дата|contact|kontakt|follow)/i;

export function sourceFromXlsx(bytes: Uint8Array): ImportSource {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => WANTED.test(f.name) && f.originalSize <= MAX_PART_BYTES });
  } catch {
    throw new Error('XLSX: файл не читается (это не книга Excel .xlsx?)');
  }
  const text = (name: string): string => (files[name] ? strFromU8(files[name]) : '');

  // the first sheet of the workbook: its relation id → file
  const firstRid = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(text('xl/workbook.xml'))?.[1];
  let sheetPath = '';
  if (firstRid) {
    for (const m of text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)) {
      if (new RegExp(`\\bId="${firstRid}"`).test(m[0])) {
        const target = /\bTarget="([^"]+)"/.exec(m[0])?.[1] ?? '';
        sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
      }
    }
  }
  if (!files[sheetPath]) sheetPath = Object.keys(files).filter((n) => n.startsWith('xl/worksheets/')).sort()[0] ?? '';
  if (!sheetPath) throw new Error('XLSX: в книге нет листов');

  const shared = [...text('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1]!));

  const rows: string[][] = [];
  for (const rowMatch of text(sheetPath).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (rows.length >= MAX_ROWS) break;
    const cells: string[] = [];
    for (const c of rowMatch[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]!;
      const inner = c[2] ?? '';
      const ref = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1];
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? 'n';
      const raw = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '';
      let value = '';
      if (type === 's') value = shared[Number(raw)] ?? '';
      else if (type === 'inlineStr') value = runs(inner);
      else if (type === 'b') value = raw === '1' ? 'true' : 'false';
      else value = decodeXml(raw);
      cells[ref ? columnOf(ref) : cells.length] = value.trim();
    }
    rows.push(Array.from(cells, (v) => v ?? ''));
  }

  const headIndex = rows.findIndex((r) => r.some(Boolean));
  if (headIndex < 0) throw new Error('XLSX: лист пустой');
  const header = rows[headIndex]!.map((h) => h.trim());
  const seen = new Set<string>();
  const names = header.map((h) => {
    if (!h) return '';
    let name = h;
    for (let k = 2; seen.has(name); k += 1) name = `${h} ${k}`;
    seen.add(name);
    return name;
  });

  const records = rows.slice(headIndex + 1).flatMap((r) => {
    const record: Record<string, string> = {};
    for (const [i, name] of names.entries()) {
      if (!name) continue;
      let v = r[i] ?? '';
      // a day number in a column that talks about dates
      if (DATE_HEADER.test(name) && /^\d{5}(\.\d+)?$/.test(v) && Number(v) > 30_000 && Number(v) < 80_000) v = isoFromSerial(Number(v));
      record[name] = v;
    }
    return Object.values(record).some(Boolean) ? [record] : [];
  });
  return { columns: names.filter(Boolean), records };
}

const isZip = (b: Uint8Array): boolean => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;

/** A file chosen for import: .xlsx workbooks are read as such, everything else as CSV/JSON text. */
export function sourceFromFileBytes(bytes: Uint8Array, fileName: string): ImportSource {
  return /\.xlsx$/i.test(fileName) || isZip(bytes) ? sourceFromXlsx(bytes) : sourceFromText(decodeTextFile(bytes), fileName);
}
