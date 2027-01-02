// The crypto lab's numbers (crypto.ts): the pairs it learns on, the history, costs, the split and the ladder.

// 40 liquid pairs: the first 24 with two years of history; 23.12 sixteen more, five of them memecoins that have
// perpetual futures (PEPE, SHIB, BONK, WIF, TRUMP — a memecoin can be shorted only there). More pairs → more learning
// trades a day, so a strategy's forward record grows faster. Pairs listed later than two years ago start at listing.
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
  'PEPEUSDT',
  'SHIBUSDT',
  'BONKUSDT',
  'WIFUSDT',
  'TRUMPUSDT',
  'ZECUSDT',
  'ENAUSDT',
  'WLDUSDT',
  'TAOUSDT',
  'ALGOUSDT',
  'XLMUSDT',
  'FETUSDT',
  'HBARUSDT',
  'STRKUSDT',
  'ICPUSDT',
  'TIAUSDT',
] as const;

/** The perpetual's symbol where it differs from the spot pair (a contract of 1000 coins): the same moves, ×1000 price. */
const FUTURES: Record<string, string> = { PEPEUSDT: '1000PEPEUSDT', SHIBUSDT: '1000SHIBUSDT', BONKUSDT: '1000BONKUSDT' };
export const futOf = (pair: string): string => FUTURES[pair] ?? pair;

/** The pairs the search may judge on: all but a few (a pair still filling its history, or one the exchange let go). */
export const READY_PAIRS = PAIRS.length - 4;

export const CRYPTO = {
  hour: 3_600_000,
  historyDays: 730,
  /** % a trade pays in and out */
  costPct: 0.3,
  /** share of the history the search learns on (by time) */
  trainShare: 0.7,
  /** requests to the exchange per run, so the first fill is gentle */
  pagesPerRun: 60,
  budgetMs: 1200,
  shadow: {
    minIs: 40,
    minOos: 20,
    minIsZ: 1.5,
    minOosZ: 1.0,
    max: 60,
    /** of them on one side: 02.01 57 of 60 learners were shorts, and no long could begin to learn */
    sideMax: 36,
    /** near copies (the same family, side and averages): 28 of the 60 were one idea with other exits */
    kinMax: 6,
    minFolds: 3,
    minBreadth: 0.45,
  },
  /** no cap on how many: every one that passes the forward test is admitted */
  admit: { minFwd: 30 },
  giveUpFwd: 200,
  keepTried: 1500,
};
