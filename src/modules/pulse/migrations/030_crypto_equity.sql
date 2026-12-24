-- 24.12: the crypto demo account hour by hour. Its curve and its drawdown were counted on closed trades only: with six
-- positions open and the account 2.5 % down it still said «max drawdown 0 %». Each step now writes the account's value
-- with the open positions at their last price: the hour's latest one and the lowest one seen in it.
CREATE TABLE pulse_crypto_equity (
  hour   INTEGER PRIMARY KEY,   -- the hour's start, epoch ms (UTC)
  equity REAL    NOT NULL,
  low    REAL    NOT NULL
);
