/**
 * Minimal RFC 4180 CSV reader/writer (quotes, escaped quotes, embedded newlines, CRLF, BOM).
 * Excel in PL/RU locales writes `;` as delimiter, so the reader auto-detects `,` `;` and tab.
 */
export type CsvDelimiter = ',' | ';' | '\t';
export type CsvCell = string | number | null | undefined;

const CANDIDATES: CsvDelimiter[] = [',', ';', '\t'];

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Picks the candidate that occurs most often (outside quotes) in the first line. */
export function detectDelimiter(text: string): CsvDelimiter {
  const counts = new Map<CsvDelimiter, number>(CANDIDATES.map((c) => [c, 0]));
  let inQuotes = false;
  for (const ch of stripBom(text)) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === '\n' || ch === '\r')) break;
    else if (!inQuotes && counts.has(ch as CsvDelimiter)) {
      counts.set(ch as CsvDelimiter, (counts.get(ch as CsvDelimiter) ?? 0) + 1);
    }
  }
  let best: CsvDelimiter = ',';
  let bestCount = 0;
  for (const [delimiter, count] of counts) {
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

export function parseCsv(input: string, delimiter: CsvDelimiter = detectDelimiter(input)): string[][] {
  const text = stripBom(input);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  while (i < text.length) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
      } else {
        field += ch;
      }
      i += 1;
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      endField();
    } else if (ch === '\r' || ch === '\n') {
      endRow();
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
    } else {
      field += ch;
    }
    i += 1;
  }
  if (field.length > 0 || row.length > 0) endRow();
  // drop fully empty lines
  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

/** Neutralises spreadsheet formula injection (`=`, `+`, `-`, `@` at the start of a cell). */
export function guardCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** Reverses `guardCell` on import. */
export function unguardCell(value: string): string {
  return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}

export function toCsv(rows: readonly (readonly CsvCell[])[], delimiter: CsvDelimiter = ','): string {
  const escape = (cell: CsvCell): string => {
    const raw = cell === null || cell === undefined ? '' : String(cell);
    const value = guardCell(raw);
    const needsQuotes =
      value.includes(delimiter) || value.includes('"') || value.includes('\n') || value.includes('\r') || /^\s|\s$/.test(value);
    return needsQuotes ? `"${value.replace(/"/g, '""')}"` : value;
  };
  return rows.map((row) => row.map(escape).join(delimiter)).join('\r\n') + '\r\n';
}

/** Maps rows to objects using the first row as (trimmed, lower-cased) header. */
export function csvRecords(rows: string[][]): { header: string[]; records: Record<string, string>[] } {
  const [head, ...body] = rows;
  if (!head) return { header: [], records: [] };
  const header = head.map((h) => h.trim().toLowerCase());
  const records = body.map((r) => {
    const record: Record<string, string> = {};
    header.forEach((key, idx) => {
      if (key) record[key] = unguardCell((r[idx] ?? '').trim());
    });
    return record;
  });
  return { header, records };
}
