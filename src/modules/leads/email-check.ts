import { promises as dns } from 'node:dns';
import net from 'node:net';
import { publicLookup } from '@main/web/public-address';
import { ACCEPT_ALL, classifyRcpt, SENDER_SIDE, type EmailState } from '@shared/email';

export interface EmailCheck {
  state: EmailState;
  detail: string;
}

export interface MxRecord {
  exchange: string;
  priority: number;
}

export interface CheckDeps {
  resolveMx: (domain: string) => Promise<MxRecord[]>;
  /** Asks one mail server whether it takes `rcpt`; resolves with the answer to RCPT TO. Never sends a message. */
  probe: (host: string, from: string, rcpt: string, helo: string) => Promise<{ code: number; message: string }>;
  /** the made-up local part for the accept-all question (tests pin it) */
  nonce?: () => string;
}

const SYNTAX = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

/**
 * Is this address worth sending to? Syntax → the domain has a mail server → that server's answer to `RCPT TO`
 * (the conversation stops before DATA, so no message leaves). Servers that do not talk to a stranger on port 25
 * (Yahoo, Hotmail and most big consumer hosts, or a network that blocks the port) give "unknown", never "bad".
 */
export async function checkEmail(address: string, from: string, helo: string, deps: CheckDeps = defaultDeps): Promise<EmailCheck> {
  if (!SYNTAX.test(address)) return { state: 'bad', detail: 'not a valid address' };
  const domain = address.split('@')[1]!;
  let records: MxRecord[];
  try {
    records = (await deps.resolveMx(domain)).sort((a, b) => a.priority - b.priority);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    // a domain that does not exist (or has no mail records) cannot take mail
    if (code === 'ENOTFOUND' || code === 'ENODATA') return { state: 'bad', detail: `no mail server for ${domain}` };
    return { state: 'unknown', detail: `dns: ${code || 'failed'}` };
  }
  if (records.length === 0) return { state: 'bad', detail: `no mail server for ${domain}` };

  let last = 'no answer';
  for (const record of records.slice(0, 2)) {
    try {
      const { code, message } = await deps.probe(record.exchange, from, address, helo);
      const verdict = classifyRcpt(code, message);
      // consumer hosts answer with a refusal about OUR address / network, not about theirs
      if (verdict.state === 'blocked' && SENDER_SIDE.test(message)) {
        return { state: 'unknown', detail: `the server refused this network: ${verdict.detail}` };
      }
      if (verdict.state === 'ok') {
        // a server that says OK to anything (catch-all, or Google Workspace routing that bounces later) makes this OK
        // worthless: ask the same server about a made-up mailbox of the same domain
        try {
          const fake = `${deps.nonce?.() ?? Math.random().toString(36).slice(2, 12)}x7q@${domain}`;
          const probe2 = await deps.probe(record.exchange, from, fake, helo);
          if (classifyRcpt(probe2.code, probe2.message).state === 'ok') {
            return { state: 'risky', detail: `${ACCEPT_ALL}: the server takes any address at ${domain}, so «OK» proves nothing` };
          }
        } catch {
          /* the second question failed: keep the first answer */
        }
      }
      return verdict;
    } catch (error) {
      last = error instanceof Error ? error.message : 'probe failed';
    }
  }
  return { state: 'unknown', detail: last };
}

/** One SMTP conversation: banner → EHLO → MAIL FROM → RCPT TO → QUIT. */
function smtpProbe(host: string, from: string, rcpt: string, helo: string): Promise<{ code: number; message: string }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port: 25, lookup: publicLookup });
    socket.setTimeout(9000);
    let buffer = '';
    let step: 'banner' | 'ehlo' | 'mail' | 'rcpt' | 'done' = 'banner';
    const fail = (message: string) => {
      socket.destroy();
      reject(new Error(message));
    };
    const send = (line: string) => socket.write(`${line}\r\n`);
    socket.on('timeout', () => fail('timeout'));
    socket.on('error', (error) => fail(error.message));
    socket.on('close', () => {
      if (step !== 'done') reject(new Error('connection closed'));
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      // a reply is complete when its last line is "NNN text" (a space after the code, not a dash)
      const lines = buffer.split(/\r?\n/).filter(Boolean);
      const lastLine = lines[lines.length - 1] ?? '';
      if (!/^\d{3} /.test(lastLine) && !/^\d{3}$/.test(lastLine)) return;
      const code = Number(lastLine.slice(0, 3));
      const message = lines.map((l) => l.slice(4)).join(' ');
      buffer = '';
      if (step === 'banner') {
        if (code !== 220) return fail(`banner ${code}`);
        step = 'ehlo';
        send(`EHLO ${helo}`);
      } else if (step === 'ehlo') {
        if (code !== 250) return fail(`ehlo ${code}`);
        step = 'mail';
        send(`MAIL FROM:<${from}>`);
      } else if (step === 'mail') {
        if (code !== 250) return resolveWith(code, message);
        step = 'rcpt';
        send(`RCPT TO:<${rcpt}>`);
      } else if (step === 'rcpt') {
        resolveWith(code, message);
      }
    });
    const resolveWith = (code: number, message: string) => {
      step = 'done';
      try {
        send('QUIT');
      } catch {
        /* the socket is going away anyway */
      }
      socket.end();
      resolve({ code, message });
    };
  });
}

const defaultDeps: CheckDeps = {
  resolveMx: (domain) => dns.resolveMx(domain).then((r) => r.map((x) => ({ exchange: x.exchange, priority: x.priority }))),
  probe: smtpProbe,
};
