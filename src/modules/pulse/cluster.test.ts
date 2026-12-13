import { describe, expect, it } from 'vitest';
import { clusterStats, funderIn, type Holder } from './cluster';

const now = Date.UTC(2026, 11, 13, 12);
const h = (owner: string, share: number, funder: string | null, ageH: number | null = 2): Holder => ({ owner, share, funder, first: ageH === null ? null : now - ageH * 3_600_000 });

describe('who funded the biggest holders (2026-12-13)', () => {
  it('finds one hand behind smeared holders: a common funder, or a holder that funded others', () => {
    const s = clusterStats(
      [h('a', 4, 'F'), h('b', 3.5, 'F'), h('c', 3, 'F'), h('d', 2, 'a'), h('e', 5, 'G'), h('x', 6, null, null)],
      now,
    );
    // a, b, c share F; d was funded by a: one group of 12.5 %. e alone, x old and untraced
    expect(s).toEqual({ wallets: 6, funded: 5, linkedShare: 12.5, freshShare: 17.5, maxCluster: 12.5, topShare: 23.5 });
  });

  it('an exchange behind many coins ties strangers, so it joins nothing', () => {
    const holders = [h('a', 4, 'BINANCE'), h('b', 4, 'BINANCE'), h('c', 4, 'F'), h('d', 4, 'F')];
    expect(clusterStats(holders, now).linkedShare).toBe(16);
    expect(clusterStats(holders, now, new Set(['BINANCE']))).toMatchObject({ linkedShare: 8, maxCluster: 8 });
  });

  it('reads the funder of a wallet’s first transaction: a transfer or account creation to it, else the fee payer', () => {
    const tx = (ixs: unknown[], inner: unknown[] = [], payer = 'P') => ({ blockTime: 1, transaction: { message: { accountKeys: [{ pubkey: payer, signer: true }], instructions: ixs } }, meta: { innerInstructions: [{ instructions: inner }] } }) as never;
    expect(funderIn(tx([{ program: 'system', parsed: { type: 'transfer', info: { source: 'S', destination: 'W' } } }]), 'W')).toBe('S');
    expect(funderIn(tx([], [{ program: 'system', parsed: { type: 'createAccount', info: { source: 'S2', newAccount: 'W' } } }]), 'W')).toBe('S2');
    expect(funderIn(tx([{ program: 'spl-token', parsed: { type: 'transfer', info: { source: 'x', destination: 'y' } } }]), 'W')).toBe('P');
    expect(funderIn(tx([], [], 'W'), 'W')).toBeNull(); // the wallet paid its own first fee: nobody to name
    expect(funderIn(null, 'W')).toBeNull();
  });
});
