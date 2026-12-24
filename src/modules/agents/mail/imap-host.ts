/** IMAP of the mailbox the letters are sent from (same login as SMTP). */
export function imapOf(preset: string): { host: string; port: number; secure: boolean } | null {
  if (preset === 'proton') return { host: '127.0.0.1', port: 1143, secure: false };
  if (preset === 'outlook') return { host: 'outlook.office365.com', port: 993, secure: true };
  if (preset === 'gmail') return { host: 'imap.gmail.com', port: 993, secure: true };
  if (preset === 'wp') return { host: 'imap.wp.pl', port: 993, secure: true };
  if (preset === 'interia') return { host: 'poczta.interia.pl', port: 993, secure: true };
  if (preset === 'onet') return { host: 'imap.poczta.onet.pl', port: 993, secure: true };
  if (preset === 'gmx') return { host: 'imap.gmx.com', port: 993, secure: true };
  if (preset === 'aol') return { host: 'imap.aol.com', port: 993, secure: true };
  if (preset === 'yahoo') return { host: 'imap.mail.yahoo.com', port: 993, secure: true };
  return null;
}
