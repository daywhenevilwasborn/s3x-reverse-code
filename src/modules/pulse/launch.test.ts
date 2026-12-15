import { afterEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '@main/testing/harness';
import { checklist } from './checklist';
import { LAUNCH, launchShares, launchTurn, type EarlyTx } from './launch';
import type { RawTx } from './wallets';

let app: TestApp;
afterEach(() => app?.close());

const MINT = 'MintMadeUp1111111111111111111111111111111';

/** a made-up buy: `who` pays 1 SOL for `tokens` of the coin */
const buy = (slot: number, who: string, tokens: number): EarlyTx => ({
  slot,
  tx: {
    blockTime: 1_765_000_000,
    transaction: { signatures: [`sig-${who}-${slot}`], message: { accountKeys: [who, 'Pool'] } },
    meta: {
      err: null,
      fee: 5000,
      preBalances: [10e9, 0],
      postBalances: [9e9, 0],
      preTokenBalances: [],
      postTokenBalances: [{ owner: who, mint: MINT, uiTokenAmount: { uiAmountString: String(tokens) } }],
    },
  } satisfies RawTx,
});

describe('launch: who bought with the launch and right after it', () => {
  it('counts bundlers in the launch block and snipers in the next blocks, the developer aside', () => {
    const early = [
      buy(100, 'Dev', 30_000_000),
      buy(100, 'B', 50_000_000),
      buy(100, 'C', 100_000_000),
      buy(101, 'B', 10_000_000), // the bundle buying again is still the bundle
      buy(102, 'D', 80_000_000),
      buy(100 + LAUNCH.sniperSlots + 1, 'E', 300_000_000), // too late to be a sniper
    ];
    expect(launchShares(early, MINT, 'Dev')).toEqual({ slot: 100, bundlersPct: 16, bundlers: 2, snipersPct: 8, snipers: 1 });
  });

  it('nothing to read is unknown, not zero', () => {
    expect(launchShares([], MINT, null)).toBeNull();
  });

  it('feeds the two checklist rules with the author\'s limits', () => {
    const rules = (bundlersPct: number, snipersPct: number) =>
      checklist({ safety: null, dexPaid: false, buysH1: null, sellsH1: null, launch: { slot: 1, bundlersPct, bundlers: 3, snipersPct, snipers: 2 } }).filter((r) =>
        ['snipers', 'bundlers'].includes(r.id),
      );
    expect(rules(16, 8)).toEqual([
      { id: 'snipers', value: 8, state: 'ok' },
      { id: 'bundlers', value: 16, state: 'ok' },
    ]);
    expect(rules(45, 18).map((r) => r.state)).toEqual(['warn', 'bad']);
    expect(checklist({ safety: null, dexPaid: false, buysH1: null, sellsH1: null }).find((r) => r.id === 'snipers')?.state).toBe('unknown');
  });

  it('keeps to the day\'s cap of coins', () => {
    app = createTestApp();
    for (let i = 0; i < LAUNCH.perDay; i++) expect(launchTurn(app.ctx)).toBe(true);
    expect(launchTurn(app.ctx)).toBe(false);
    app.clock.advanceDays(1);
    expect(launchTurn(app.ctx)).toBe(true);
  });
});
