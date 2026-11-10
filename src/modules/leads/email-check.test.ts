import { describe, expect, it } from 'vitest';
import { checkEmail, type CheckDeps } from './email-check';

const deps = (over: Partial<CheckDeps>): CheckDeps => ({
  resolveMx: async () => [{ exchange: 'mx.example.com', priority: 10 }],
  // a real mailbox server: OK for the address asked about, «no such user» for the made-up accept-all probe
  probe: async (_h, _f, rcpt) => (rcpt.includes('x7q@') ? { code: 550, message: '5.1.1 no such user' } : { code: 250, message: 'OK' }),
  ...over,
});

describe('checkEmail', () => {
  it('rejects a malformed address without touching the network', async () => {
    const result = await checkEmail('not-an-address', 'a@b.c', 'b.c', deps({ resolveMx: async () => { throw new Error('should not be called'); } }));
    expect(result.state).toBe('bad');
  });

  it('says bad for a domain with no mail server and unknown when DNS just fails', async () => {
    const gone = Object.assign(new Error('nx'), { code: 'ENOTFOUND' });
    expect((await checkEmail('a@nowhere.invalid', 'a@b.c', 'b.c', deps({ resolveMx: async () => { throw gone; } }))).state).toBe('bad');
    const flaky = Object.assign(new Error('timeout'), { code: 'ETIMEOUT' });
    expect((await checkEmail('a@x.example', 'a@b.c', 'b.c', deps({ resolveMx: async () => { throw flaky; } }))).state).toBe('unknown');
  });

  it('reads the answer to RCPT TO', async () => {
    expect((await checkEmail('a@x.example', 'a@b.c', 'b.c', deps({}))).state).toBe('ok');
    expect((await checkEmail('a@x.example', 'a@b.c', 'b.c', deps({ probe: async () => ({ code: 550, message: '5.1.1 user unknown' }) }))).state).toBe('bad');
    expect((await checkEmail('a@x.example', 'a@b.c', 'b.c', deps({ probe: async () => ({ code: 451, message: 'greylisted' }) }))).state).toBe('risky');
  });

  it('calls a domain that takes any made-up address risky (accept-all), not ok', async () => {
    const asked: string[] = [];
    const result = await checkEmail('info@barberx.example', 'a@b.c', 'b.c', deps({ nonce: () => 'zz', probe: async (_h, _f, rcpt) => (asked.push(rcpt), { code: 250, message: '2.1.5 OK' }) }));
    expect(result.state).toBe('risky');
    expect(result.detail.startsWith('accept-all')).toBe(true);
    expect(asked).toEqual(['info@barberx.example', 'zzx7q@barberx.example']);
  });

  it('keeps ok when the made-up address is refused (a real mailbox check)', async () => {
    const result = await checkEmail('info@x.example', 'a@b.c', 'b.c', deps({ probe: async (_h, _f, rcpt) => (rcpt.startsWith('info@') ? { code: 250, message: 'OK' } : { code: 550, message: '5.1.1 does not exist' }) }));
    expect(result.state).toBe('ok');
  });

  it('does not call an address bad when the server only refuses OUR network', async () => {
    const result = await checkEmail('a@x.example', 'a@b.c', 'b.c', deps({ probe: async () => ({ code: 554, message: 'found on one or more DNSBLs' }) }));
    expect(result.state).toBe('unknown');
  });

  it('is unknown when the port is closed, and tries the second server first', async () => {
    const calls: string[] = [];
    const result = await checkEmail(
      'a@x.example',
      'a@b.c',
      'b.c',
      deps({
        resolveMx: async () => [
          { exchange: 'second.example', priority: 20 },
          { exchange: 'first.example', priority: 5 },
        ],
        probe: async (host) => {
          calls.push(host);
          throw new Error('connect ETIMEDOUT');
        },
      }),
    );
    expect(result.state).toBe('unknown');
    expect(calls).toEqual(['first.example', 'second.example']);
  });
});
