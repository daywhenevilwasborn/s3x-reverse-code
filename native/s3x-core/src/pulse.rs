//! The pulse lab's backtest: `flatPcts` of src/modules/pulse/backtest.ts (signalOf → exitOf → netPnl), ported line by
//! line. The host packs the history once (`pulse_load`) and then judges strategy after strategy (`pulse_flat`).
//!
//! Packing (all f64, `NaN` = unknown / null), the host's side is src/main/core/pulse-core.ts:
//! - a story, `STORY` numbers: id, born, coversTo, supply, first candle, candle count, has a first check, its time,
//!   rugged, score, a hard flag is bad, top10, insiders, linked, the developer's history is bad, the pool was drained;
//! - a candle, `CANDLE` numbers: t, o, h, l, c, v, liquidity at its close, liquidity at its open, SOL's trend at its close
//!   (the host computes these three with the story's own `liqAt` and `solTrend`, so any story gives the same answer);
//! - a strategy, `STRAT` numbers: see the `S_*` indexes; an absent part is off (0 or NaN as noted).

use std::cell::RefCell;

pub const STORY: usize = 16;
pub const CANDLE: usize = 9;
pub const STRAT: usize = 44;

const STEP_MS: f64 = 5.0 * 60_000.0;

// story fields
const ID: usize = 0;
const BORN: usize = 1;
const COVERS_TO: usize = 2;
const SUPPLY: usize = 3;
const C_START: usize = 4;
const C_COUNT: usize = 5;
const HAS_FIRST: usize = 6;
const FIRST_AT: usize = 7;
const RUGGED: usize = 8;
const SCORE: usize = 9;
const HARD_BAD: usize = 10;
const TOP10: usize = 11;
const INSIDERS: usize = 12;
const LINKED: usize = 13;
const DEV_BAD: usize = 14;
/// the pool was drained (fate.ts): a position open when the trading stopped sells for nothing
const PULLED: usize = 15;

// candle fields
const T: usize = 0;
const O: usize = 1;
const H: usize = 2;
const L: usize = 3;
const C: usize = 4;
const V: usize = 5;
const LIQ_CLOSE: usize = 6;
const LIQ_OPEN: usize = 7;
const SOL_CLOSE: usize = 8;

// strategy fields
pub const S_MIN_AGE: usize = 0;
pub const S_MAX_AGE: usize = 1;
pub const S_CHECK: usize = 2;
pub const S_MIN_SCORE: usize = 3;
pub const S_NO_HARD: usize = 4;
/// 0 = off
pub const S_MIN_VOL1H: usize = 5;
pub const S_MOVE: usize = 6;
pub const S_MOVE_MIN: usize = 7;
pub const S_MOVE_FROM: usize = 8;
pub const S_MOVE_TO: usize = 9;
pub const S_MCAP: usize = 10;
pub const S_MCAP_FROM: usize = 11;
pub const S_MCAP_TO: usize = 12;
pub const S_LIQ: usize = 13;
pub const S_LIQ_FROM: usize = 14;
pub const S_LIQ_TO: usize = 15;
pub const S_GUARD: usize = 16;
pub const S_TOP10_MAX: usize = 17;
/// NaN = not asked
pub const S_INSIDERS_MAX: usize = 18;
/// NaN = not asked
pub const S_LINKED_MAX: usize = 19;
pub const S_DIP: usize = 20;
pub const S_DIP_FROM: usize = 21;
pub const S_DIP_TO: usize = 22;
pub const S_BASE: usize = 23;
pub const S_BASE_MIN: usize = 24;
pub const S_BASE_RANGE: usize = 25;
pub const S_BASE_DD: usize = 26;
/// 0 = off
pub const S_CUM_VOL: usize = 27;
pub const S_DEV_CLEAN: usize = 28;
pub const S_SESSION: usize = 29;
pub const S_FROM_H: usize = 30;
pub const S_TO_H: usize = 31;
/// 0 = any, 1 = up, -1 = down
pub const S_SOL: usize = 32;
pub const S_RANDOM: usize = 33;
pub const S_TP: usize = 34;
pub const S_SL: usize = 35;
pub const S_HOLD: usize = 36;
/// 0 = no trailing stop
pub const S_TRAIL: usize = 37;
pub const S_TRAIL_ARM: usize = 38;
/// 0 = no half
pub const S_HALF: usize = 39;
/// hash(strategy id), for the random baseline's choice
pub const S_SEED: usize = 40;
/// the holders are not smeared (backtest.ts crowd)
pub const S_CROWD: usize = 41;
/// NaN = not asked
pub const S_TOP10_MIN: usize = 42;
/// NaN = not asked
pub const S_SCORE_MAX: usize = 43;

const SOL_EDGE: f64 = 1.0;

pub struct History {
    pub stories: Vec<f64>,
    pub candles: Vec<f64>,
}

thread_local! {
    static HISTORY: RefCell<History> = const { RefCell::new(History { stories: Vec::new(), candles: Vec::new() }) };
}

#[inline]
fn on(x: f64) -> bool {
    // JavaScript truthiness of a number: not 0 and not NaN
    x != 0.0 && !x.is_nan()
}

/// mulberry32 of backtest.ts, first draw only (the random baseline draws once per coin).
fn mulberry_first(seed: u32) -> f64 {
    let mut a = seed as i32;
    a = a.wrapping_add(0x6d2b79f5_u32 as i32);
    let mut t = (a ^ ((a as u32) >> 15) as i32).wrapping_mul(1 | a);
    t = t.wrapping_add((t ^ ((t as u32) >> 7) as i32).wrapping_mul(61 | t)) ^ t;
    ((t ^ ((t as u32) >> 14) as i32) as u32) as f64 / 4294967296.0
}

/// JavaScript's `new Date(ms).getUTCHours()`
fn utc_hour(ms: f64) -> f64 {
    let h = (ms / 3_600_000.0).floor() % 24.0;
    if h < 0.0 {
        h + 24.0
    } else {
        h
    }
}

struct Coin<'a> {
    s: &'a [f64],
    cs: &'a [f64],
}

impl<'a> Coin<'a> {
    #[inline]
    fn n(&self) -> usize {
        self.cs.len() / CANDLE
    }
    #[inline]
    fn c(&self, k: usize, f: usize) -> f64 {
        self.cs[k * CANDLE + f]
    }

    fn vol1h(&self, k: usize) -> f64 {
        let from = self.c(k, T) + STEP_MS - 3_600_000.0;
        let mut v = 0.0;
        let mut j = k as isize;
        while j >= 0 && self.c(j as usize, T) >= from {
            v += self.c(j as usize, V);
            j -= 1;
        }
        v
    }

    fn price_at(&self, t: f64) -> f64 {
        let mut p = self.c(0, O);
        for k in 0..self.n() {
            if self.c(k, T) + STEP_MS > t {
                break;
            }
            p = self.c(k, C);
        }
        p
    }

    fn base_holds(&self, st: &[f64], k: usize, peak: f64) -> bool {
        let close = self.c(k, C);
        if !(peak > 0.0) || (1.0 - close / peak) * 100.0 < st[S_BASE_DD] {
            return false;
        }
        let from = self.c(k, T) + STEP_MS - st[S_BASE_MIN] * 60_000.0;
        let (mut hi, mut lo, mut n) = (0.0f64, f64::INFINITY, 0u32);
        let mut j = k as isize;
        while j >= 0 && self.c(j as usize, T) >= from {
            hi = hi.max(self.c(j as usize, H));
            lo = lo.min(self.c(j as usize, L));
            n += 1;
            j -= 1;
        }
        n >= 3 && lo > 0.0 && (hi / lo - 1.0) * 100.0 <= st[S_BASE_RANGE]
    }

    fn guard_holds(&self, st: &[f64]) -> bool {
        if !on(self.s[HAS_FIRST]) {
            return false;
        }
        let top10 = self.s[TOP10];
        if top10.is_nan() || top10 > st[S_TOP10_MAX] {
            return false;
        }
        if !st[S_INSIDERS_MAX].is_nan() {
            let ins = self.s[INSIDERS];
            if ins.is_nan() || ins > st[S_INSIDERS_MAX] {
                return false;
            }
        }
        if !st[S_LINKED_MAX].is_nan() {
            let l = self.s[LINKED];
            if l.is_nan() || l > st[S_LINKED_MAX] {
                return false;
            }
        }
        true
    }

    /// signalOf: the candle whose close decides the entry
    fn signal(&self, st: &[f64]) -> Option<usize> {
        let s = self.s;
        let first = on(s[HAS_FIRST]);
        let check = on(st[S_CHECK]);
        let dev_clean = on(st[S_DEV_CLEAN]);
        if check {
            let score = if s[SCORE].is_nan() { 0.0 } else { s[SCORE] };
            if !first || on(s[RUGGED]) || score < st[S_MIN_SCORE] {
                return None;
            }
            if on(st[S_NO_HARD]) && on(s[HARD_BAD]) {
                return None;
            }
        }
        let mcap = on(st[S_MCAP]);
        if mcap && !on(s[SUPPLY]) {
            return None;
        }
        if on(st[S_GUARD]) && !self.guard_holds(st) {
            return None;
        }
        if dev_clean && (!first || on(s[DEV_BAD])) {
            return None;
        }
        if on(st[S_CROWD]) {
            if !first {
                return None;
            }
            if !st[S_TOP10_MIN].is_nan() && (s[TOP10].is_nan() || s[TOP10] < st[S_TOP10_MIN]) {
                return None;
            }
            if !st[S_SCORE_MAX].is_nan() && (s[SCORE].is_nan() || s[SCORE] > st[S_SCORE_MAX]) {
                return None;
            }
        }
        let random = on(st[S_RANDOM]);
        let mut ok: Vec<usize> = Vec::new();
        let mut peak = 0.0f64;
        let mut cum = 0.0f64;
        let n = self.n();
        for k in 0..n.saturating_sub(1) {
            peak = peak.max(self.c(k, H));
            cum += self.c(k, V);
            let close = self.c(k, T) + STEP_MS;
            let age = (close - s[BORN]) / 60_000.0;
            if age < st[S_MIN_AGE] {
                continue;
            }
            if age > st[S_MAX_AGE] {
                break;
            }
            // every filter that reads the check waits for it, at the latest into the fill candle (backtest.ts signalOf)
            if (check || dev_clean || on(st[S_GUARD]) || on(st[S_CROWD])) && close + STEP_MS <= s[FIRST_AT] {
                continue;
            }
            if self.c(k + 1, T) - close > 30.0 * 60_000.0 {
                continue;
            }
            if on(st[S_MIN_VOL1H]) && self.vol1h(k) < st[S_MIN_VOL1H] {
                continue;
            }
            if on(st[S_MOVE]) {
                let r = self.price_at(close - st[S_MOVE_MIN] * 60_000.0);
                let chg = (self.c(k, C) / r - 1.0) * 100.0;
                if chg < st[S_MOVE_FROM] || chg > st[S_MOVE_TO] {
                    continue;
                }
            }
            if mcap {
                let m = self.c(k, C) * s[SUPPLY];
                if m < st[S_MCAP_FROM] || m > st[S_MCAP_TO] {
                    continue;
                }
            }
            if on(st[S_DIP]) {
                let dd = (1.0 - self.c(k, C) / peak) * 100.0;
                if dd < st[S_DIP_FROM] || dd > st[S_DIP_TO] {
                    continue;
                }
            }
            if on(st[S_CUM_VOL]) && cum < st[S_CUM_VOL] {
                continue;
            }
            if on(st[S_BASE]) && !self.base_holds(st, k, peak) {
                continue;
            }
            if on(st[S_SESSION]) {
                let h = utc_hour(close);
                let (f, t) = (st[S_FROM_H], st[S_TO_H]);
                let inside = if f <= t { h >= f && h < t } else { h >= f || h < t };
                if !inside {
                    continue;
                }
            }
            if st[S_SOL] != 0.0 {
                let trend = self.c(k, SOL_CLOSE);
                let fits = !trend.is_nan() && if st[S_SOL] > 0.0 { trend >= SOL_EDGE } else { trend <= -SOL_EDGE };
                if !fits {
                    continue;
                }
            }
            if on(st[S_LIQ]) {
                let l = self.c(k, LIQ_CLOSE);
                if !(l >= st[S_LIQ_FROM] && l <= st[S_LIQ_TO]) {
                    continue;
                }
            }
            if !random {
                return Some(k);
            }
            ok.push(k);
        }
        if random && !ok.is_empty() {
            let seed = (st[S_SEED] as u32) ^ (s[ID] as i64 as u32);
            let r = mulberry_first(seed);
            return Some(ok[(r * ok.len() as f64).floor() as usize]);
        }
        None
    }

    /// exitOf, the multiple only
    fn exit_mult(&self, st: &[f64], f: usize) -> f64 {
        let entry = self.c(f, O);
        let target = entry * (1.0 + st[S_TP] / 100.0);
        let half = st[S_HALF];
        let half_at = if on(half) { entry * (1.0 + half / 100.0) } else { 0.0 };
        let until = self.c(f, T) + st[S_HOLD] * 60_000.0;
        let sl = st[S_SL];
        let trail = st[S_TRAIL];
        let arm = if st[S_TRAIL_ARM].is_nan() { 0.0 } else { st[S_TRAIL_ARM] };
        let mut best = entry;
        let mut half_mult: Option<f64> = None;
        let done = |mult: f64, hm: Option<f64>| match hm {
            None => mult,
            Some(h) => 0.5 * h + 0.5 * mult,
        };
        let n = self.n();
        for j in f..n {
            let (t, o, h, l) = (self.c(j, T), self.c(j, O), self.c(j, H), self.c(j, L));
            if t >= until {
                return done(o / entry, half_mult);
            }
            let stop = if half_mult.is_some() {
                entry.max(entry * (1.0 - sl / 100.0))
            } else if sl < 100.0 {
                entry * (1.0 - sl / 100.0)
            } else {
                0.0
            };
            let trailing = if on(trail) && best >= entry * (1.0 + arm / 100.0) { best * (1.0 - trail / 100.0) } else { 0.0 };
            let floor = stop.max(trailing);
            if floor > 0.0 && l <= floor {
                let level = o.min(floor);
                if l < 0.3 * level {
                    return done(l / entry, half_mult);
                }
                return done(level / entry, half_mult);
            }
            if on(half_at) && half_mult.is_none() && h >= half_at && half_at < target {
                half_mult = Some(o.max(half_at) / entry);
            }
            if h >= target {
                return done(o.max(target) / entry, half_mult);
            }
            best = best.max(h);
        }
        let last_t = self.c(n - 1, T);
        let last_c = self.c(n - 1, C);
        if on(self.s[PULLED]) {
            return done(0.0, half_mult);
        }
        if until <= self.s[COVERS_TO] {
            if last_t + STEP_MS < until - 60.0 * 60_000.0 {
                return done((last_c / entry) * 0.5, half_mult);
            }
            return done(last_c / entry, half_mult);
        }
        done(last_c / entry, half_mult)
    }
}

/// netPnl of backtest.ts
pub fn net_pnl(size: f64, mult: f64, liq_usd: f64, sol_usd: f64, fee_pct: f64, haircut_pct: f64, priority_sol: f64) -> f64 {
    let usd = size * sol_usd;
    let imp_in = 0.3f64.min((2.0 * usd) / 1_000.0f64.max(liq_usd));
    let imp_out = 0.5f64.min((2.0 * usd * mult) / 500.0f64.max(liq_usd * 1.0f64.min(mult)));
    let k = (1.0 - fee_pct / 100.0) * (1.0 - haircut_pct / 100.0);
    let value = 0.0f64.max(size * k * (1.0 - imp_in) * mult * k * (1.0 - imp_out) - priority_sol);
    value - (size + priority_sol)
}

/// flatPcts over the stories [from, to)
pub fn flat(h: &History, st: &[f64], from: usize, to: usize, sol_usd: f64, fee: f64, haircut: f64, prio: f64) -> Vec<f64> {
    let mut out = Vec::new();
    let count = h.stories.len() / STORY;
    for i in from..to.min(count) {
        let s = &h.stories[i * STORY..(i + 1) * STORY];
        let start = s[C_START] as usize;
        let len = s[C_COUNT] as usize;
        // a signal candle and the fill after it (backtest.ts withLastTrade: a dead coin's last price is one)
        if len < 2 {
            continue;
        }
        let coin = Coin { s, cs: &h.candles[start * CANDLE..(start + len) * CANDLE] };
        let Some(k) = coin.signal(st) else { continue };
        let f = k + 1;
        let mult = coin.exit_mult(st, f);
        out.push((net_pnl(0.2, mult, coin.c(f, LIQ_OPEN), sol_usd, fee, haircut, prio) / (0.2 + prio)) * 100.0);
    }
    out
}

/// Take the packed history (the buffers become the core's). Returns the number of stories.
///
/// # Safety
/// both buffers must come from `alloc` with these lengths.
#[no_mangle]
pub unsafe extern "C" fn pulse_load(stories: *mut f64, stories_len: usize, candles: *mut f64, candles_len: usize) -> usize {
    let h = History { stories: crate::take(stories, stories_len), candles: crate::take(candles, candles_len) };
    let n = h.stories.len() / STORY;
    HISTORY.with(|x| *x.borrow_mut() = h);
    n
}

/// Judge one strategy (`STRAT` numbers in a buffer from `alloc`, freed here) on the stories [from, to): the % per trade
/// go to `out_ptr`, their count is returned.
///
/// # Safety
/// `strat` must come from `alloc(STRAT)`.
#[no_mangle]
pub unsafe extern "C" fn pulse_flat(strat: *mut f64, from: usize, to: usize, sol_usd: f64, fee: f64, haircut: f64, prio: f64) -> usize {
    let st = crate::take(strat, STRAT);
    let out = HISTORY.with(|x| flat(&x.borrow(), &st, from, to, sol_usd, fee, haircut, prio));
    crate::set_out(out)
}

/// Forget the history (frees its memory).
#[no_mangle]
pub extern "C" fn pulse_clear() {
    HISTORY.with(|x| *x.borrow_mut() = History { stories: Vec::new(), candles: Vec::new() });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mulberry_matches_javascript() {
        // mulberry32(1)() in JavaScript = 0.6270739405881613
        assert!((mulberry_first(1) - 0.6270739405881613).abs() < 1e-15);
    }

    #[test]
    fn hours_are_utc() {
        assert_eq!(utc_hour(0.0), 0.0);
        assert_eq!(utc_hour(3_600_000.0 * 25.0), 1.0);
    }
}
