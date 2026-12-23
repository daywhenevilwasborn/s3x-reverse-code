-- 23.12: copies whose entry was ten times or more off the wallet's own price three seconds earlier were swaps read
-- wrong (another token's leg, a route), not fills anyone could get: 11 of them «made» +30 000 % each and turned the
-- copies' mean from −12 % into +123 %, and two wallets went «copy» on it. They leave the count: closed without a
-- result (the card counts only closed copies with one; the table allows only 'open' and 'closed'). wallets.ts now
-- passes such a swap over for the next one.
UPDATE pulse_wallet_copies
SET status = 'closed', closed_at = COALESCE(closed_at, opened_at), ret_pct = NULL,
    reason = 'цена входа в 10+ раз не сходится с ценой кошелька — не считается'
WHERE status IN ('open', 'closed') AND (gap_pct <= -90 OR gap_pct >= 900);
