// The crypto lab's numbers (crypto.ts): the pairs it learns on, the history, costs, the split and the ladder.

// 24 liquid pairs with two years of history (twice the pairs → twice the learning trades a day, so a
// strategy's forward record grows twice as fast)
export const PAIRS = [
  'BTCUSDT',
  'ETHUSDT',
  'SOLUSDT',
  'BNBUSDT',
  'XRPUSDT',
  'DOGEUSDT',
  'ADAUSDT',
  'AVAXUSDT',
  'LINKUSDT',
  'LTCUSDT',
  'DOTUSDT',
  'TRXUSDT',
  'SUIUSDT',
  'NEARUSDT',
  'APTUSDT',
  'ARBUSDT',
  'OPUSDT',
  'ATOMUSDT',
  'BCHUSDT',
  'ETCUSDT',
  'FILUSDT',
  'INJUSDT',
  'UNIUSDT',
  'AAVEUSDT',
] as const;

export const CRYPTO = {
  hour: 3_600_000,
  historyDays: 730,
  /** % a trade pays in and out */
  costPct: 0.3,
  /** share of the history the search learns on (by time) */
  trainShare: 0.7,
  /** requests to the exchange per run, so the first fill is gentle */
  pagesPerRun: 60,
  budgetMs: 800,
  shadow: {
    minIs: 40,
    minOos: 20,
    minIsZ: 1.5,
    minOosZ: 1.0,
    max: 30,
    minFolds: 3,
    minBreadth: 0.45,
  },
  /** no cap on how many: every one that passes the forward test is admitted */
  admit: { minFwd: 30 },
  giveUpFwd: 200,
  keepTried: 1500,
};
