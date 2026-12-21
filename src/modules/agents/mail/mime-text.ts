/**
 * The words of a raw message: its parts opened, quoted-printable and base64 decoded in the charset they name. A message
 * cut short (the reader takes the first 64 kB) gives what is there.
 */
export interface MailText {
  plain: string;
  html: string;
}

const MAX_DEPTH = 6;

/** Headers of one part, folded lines joined, and what follows them. */
function split(part: string): { head: string; body: string } {
  const at = /\r?\n\r?\n/.exec(part);
  if (!at) return { head: '', body: part };
  return { head: part.slice(0, at.index).replace(/\r?\n[ \t]+/g, ' '), body: part.slice(at.index + at[0].length) };
}

const header = (head: string, name: string): string => new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(head)?.[1]?.trim() ?? '';
const param = (value: string, name: string): string => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|([^\\s;]+))`, 'i').exec(value)?.slice(1).find(Boolean) ?? '';

function quotedPrintable(body: string): Buffer {
  const bytes: number[] = [];
  const text = body.replace(/[ \t]*=[ \t]*\r?\n/g, '');
  for (const piece of text.split(/(=[0-9A-F]{2})/i)) {
    if (/^=[0-9A-F]{2}$/i.test(piece)) bytes.push(parseInt(piece.slice(1), 16));
    else for (const b of Buffer.from(piece, 'utf8')) bytes.push(b);
  }
  return Buffer.from(bytes);
}

function decode(body: string, encoding: string, charset: string): string {
  const bytes = /^quoted-printable/i.test(encoding) ? quotedPrintable(body) : /^base64/i.test(encoding) ? Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64') : null;
  if (!bytes) return body;
  try {
    return new TextDecoder(charset || 'utf-8').decode(bytes);
  } catch {
    return bytes.toString('utf8'); // a charset nobody knows
  }
}

function read(part: string, out: MailText, depth: number): void {
  const { head, body } = split(part);
  const type = header(head, 'content-type');
  const boundary = param(type, 'boundary');
  if (/^multipart\//i.test(type) && boundary && depth < MAX_DEPTH) {
    // what stands before the first boundary is a note for old mail programs; «--boundary--» ends the parts
    for (const p of `\n${body}`.split(`\n--${boundary}`).slice(1)) {
      if (p.startsWith('--')) break;
      read(p.replace(/^[ \t]*\r?\n/, '').replace(/\r$/, ''), out, depth + 1);
    }
    return;
  }
  if (/^message\/rfc822/i.test(type) && depth < MAX_DEPTH) return read(body, out, depth + 1);
  if (/^attachment/i.test(header(head, 'content-disposition'))) return;
  const text = () => decode(body, header(head, 'content-transfer-encoding'), param(type, 'charset'));
  if (/^text\/html/i.test(type)) out.html += text();
  else if (!type || /^text\/plain/i.test(type)) out.plain += text();
}

export function mailText(raw: string): MailText {
  const out: MailText = { plain: '', html: '' };
  read(raw, out, 0);
  return out;
}
