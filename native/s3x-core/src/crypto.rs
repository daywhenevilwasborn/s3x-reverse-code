//! The crypto lab's simulator: a line-by-line port of src/modules/pulse/crypto-sim.ts (`simulate`, its indicators and
//! its entry and exit rules). The same arithmetic in the same order, so both give the very same trades: the parity test
//! (crypto-core.test.ts) plays generated markets and strategies of every family through both.
//!
//! The series are loaded once (`crypto_load`) and kept with their indicators until the next load; a strategy is a
//! handful of numbers (`G_*`), its trades come back as `TRADE` numbers each.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};

/// one genome: the G_* indexes
pub const G: usize = 14;
const G_LONG: usize = 0;
const G_FAM: usize = 1;
const G_A: usize = 2;
const G_B: usize = 3;
const G_BTC: usize = 4;
const G_VOL: usize = 5;
const G_SESSION: usize = 6;
const G_TP: usize = 7;
const G_SL: usize = 8;
const G_TRAIL: usize = 9;
const G_HOLD: usize = 10;
const G_ATR: usize = 11;
const G_FUND: usize = 12;

/// one trade out: series index, entry time, entry price, exit time, exit price, % net, reason (NaN where open)
pub const TRADE: usize = 7;
pub const R_STOP: f64 = 0.0;
pub const R_TRAIL: f64 = 1.0;
pub const R_TARGET: f64 = 2.0;
pub const R_TIME: f64 = 3.0;
pub const R_OPEN: f64 = 4.0;

const FAM_TREND: i32 = 0;
const FAM_BREAKOUT: i32 = 1;
const FAM_MEANREV: i32 = 2;
const FAM_MOMENTUM: i32 = 3;
const FAM_SQUEEZE: i32 = 4;
/// the market's twin (crypto-sim.ts marketTwin): an entry at any hour, the yardstick a strategy must beat
const FAM_ANY: i32 = 6;

/// regime.ts SESSIONS: from and to hour (UTC)
const SESSIONS: [(i64, i64); 4] = [(0, 8), (7, 15), (13, 21), (20, 2)];

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Ind {
    Ema(u32),
    Hi(u32),
    Lo(u32),
    Rsi,
    Sma20,
    Sd20,
    Bw20,
    BwMin(u32),
    V20,
    Atr14,
}

pub struct Series {
    pub t: Vec<f64>,
    pub o: Vec<f64>,
    pub h: Vec<f64>,
    pub l: Vec<f64>,
    pub c: Vec<f64>,
    pub v: Vec<f64>,
    pub fund: Option<Vec<f64>>,
    cache: RefCell<HashMap<Ind, std::rc::Rc<Vec<f64>>>>,
}

impl Series {
    pub fn new(t: Vec<f64>, o: Vec<f64>, h: Vec<f64>, l: Vec<f64>, c: Vec<f64>, v: Vec<f64>, fund: Option<Vec<f64>>) -> Self {
        Series { t, o, h, l, c, v, fund, cache: RefCell::new(HashMap::new()) }
    }

    fn ind(&self, k: Ind) -> std::rc::Rc<Vec<f64>> {
        if let Some(x) = self.cache.borrow().get(&k) {
            return x.clone();
        }
        let made = std::rc::Rc::new(match k {
            Ind::Ema(n) => ema(&self.c, n as f64),
            Ind::Hi(n) => rolling(&self.h, n as usize, true),
            Ind::Lo(n) => rolling(&self.l, n as usize, false),
            Ind::Rsi => rsi(&self.c, 14),
            Ind::Sma20 => avg(&self.c, 20),
            Ind::Sd20 => stdev(&self.c, 20),
            Ind::Bw20 => {
                let mid = self.ind(Ind::Sma20);
                let sd = self.ind(Ind::Sd20);
                mid.iter().enumerate().map(|(k, &m)| if m > 0.0 { (4.0 * sd[k]) / m } else { 0.0 }).collect()
            }
            Ind::BwMin(n) => rolling(&self.ind(Ind::Bw20), n as usize, false),
            Ind::V20 => avg(&self.v, 20),
            Ind::Atr14 => atr(&self.h, &self.l, &self.c, 14),
        });
        self.cache.borrow_mut().insert(k, made.clone());
        made
    }
}

pub fn ema(x: &[f64], n: f64) -> Vec<f64> {
    let mut out = vec![0.0; x.len()];
    let k = 2.0 / (n + 1.0);
    let mut e = x.first().copied().unwrap_or(0.0);
    for i in 0..x.len() {
        e = if i > 0 { x[i] * k + e * (1.0 - k) } else { x[0] };
        out[i] = e;
    }
    out
}

pub fn rsi(c: &[f64], n: usize) -> Vec<f64> {
    let mut out = vec![50.0; c.len()];
    let nf = n as f64;
    let (mut up, mut dn) = (0.0f64, 0.0f64);
    for i in 1..c.len() {
        let d = c[i] - c[i - 1];
        let u = js_max(d, 0.0);
        let w = js_max(-d, 0.0);
        if i <= n {
            up += u / nf;
            dn += w / nf;
        } else {
            up = (up * (nf - 1.0) + u) / nf;
            dn = (dn * (nf - 1.0) + w) / nf;
        }
        out[i] = if dn == 0.0 { 100.0 } else { 100.0 - 100.0 / (1.0 + up / dn) };
    }
    out
}

/// the highest high (or lowest low) of the n hours before i, not counting i
fn rolling(x: &[f64], n: usize, max: bool) -> Vec<f64> {
    let mut out = vec![f64::NAN; x.len()];
    let mut q: VecDeque<usize> = VecDeque::new();
    for i in 0..x.len() {
        if i >= n {
            // an empty window (n = 0) reads nothing: undefined in JavaScript, NaN in the typed array
            out[i] = q.front().map(|&k| x[k]).unwrap_or(f64::NAN);
        }
        while let Some(&last) = q.back() {
            let drop = if max { x[last] <= x[i] } else { x[last] >= x[i] };
            if !drop {
                break;
            }
            q.pop_back();
        }
        q.push_back(i);
        if q[0] + n <= i {
            q.pop_front();
        }
    }
    out
}

fn avg(x: &[f64], n: usize) -> Vec<f64> {
    let mut out = vec![0.0; x.len()];
    let mut s = 0.0;
    for i in 0..x.len() {
        s += x[i];
        if i >= n {
            s -= x[i - n];
        }
        out[i] = s / ((i + 1).min(n) as f64);
    }
    out
}

fn stdev(x: &[f64], n: usize) -> Vec<f64> {
    let mut out = vec![0.0; x.len()];
    let (mut s, mut s2) = (0.0f64, 0.0f64);
    for i in 0..x.len() {
        s += x[i];
        s2 += x[i] * x[i];
        if i >= n {
            s -= x[i - n];
            s2 -= x[i - n] * x[i - n];
        }
        let k = (i + 1).min(n) as f64;
        let m = s / k;
        out[i] = js_max(0.0, s2 / k - m * m).sqrt();
    }
    out
}

fn atr(h: &[f64], l: &[f64], c: &[f64], n: usize) -> Vec<f64> {
    let mut out = vec![0.0; c.len()];
    let mut a = 0.0f64;
    for i in 0..c.len() {
        let tr = if i > 0 { js_max(js_max(h[i] - l[i], (h[i] - c[i - 1]).abs()), (l[i] - c[i - 1]).abs()) } else { h[i] - l[i] };
        a = if i < n { (a * i as f64 + tr) / (i as f64 + 1.0) } else { (a * (n as f64 - 1.0) + tr) / n as f64 };
        out[i] = a;
    }
    out
}

/// Math.max of two: NaN wins, as in JavaScript
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b {
        a
    } else {
        b
    }
}

fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b {
        a
    } else {
        b
    }
}

/// Math.round: half up, toward +∞; a negative number that rounds to zero gives −0, as in JavaScript
fn js_round(x: f64) -> f64 {
    let f = x.floor();
    let r = if x - f >= 0.5 { f + 1.0 } else { f };
    if r == 0.0 && x.is_sign_negative() {
        -0.0
    } else {
        r
    }
}

fn utc_hour(ms: f64) -> i64 {
    ((ms / 3_600_000.0).floor() as i64).rem_euclid(24)
}

fn in_session(ms: f64, s: (i64, i64)) -> bool {
    let h = utc_hour(ms);
    if s.0 <= s.1 {
        h >= s.0 && h < s.1
    } else {
        h >= s.0 || h < s.1
    }
}

pub struct Market {
    pub series: Vec<Series>,
    /// the index of BTCUSDT among the series, if there
    pub btc: Option<usize>,
    btc_at: HashMap<i64, usize>,
}

impl Market {
    pub fn new(series: Vec<Series>, btc: Option<usize>) -> Self {
        let mut btc_at = HashMap::new();
        if let Some(b) = btc {
            for (i, &t) in series[b].t.iter().enumerate() {
                btc_at.insert(t as i64, i);
            }
        }
        Market { series, btc, btc_at }
    }

    /// BTC above (1) or below (−1) its 200-hour average at this hour; 0 unknown
    fn btc_up(&self, t: f64) -> f64 {
        let b = match self.btc {
            Some(b) => &self.series[b],
            None => return 0.0,
        };
        match self.btc_at.get(&(t as i64)) {
            Some(&i) if i >= 200 => {
                let e = b.ind(Ind::Ema(200));
                if b.c[i] > e[i] {
                    1.0
                } else {
                    -1.0
                }
            }
            _ => 0.0,
        }
    }
}

/// The indicators one genome reads on one series, found once before the walk over its hours (a lookup per hour
/// cost as much as the rule itself). Which of `x` mean what depends on the family, as in `entry_at`.
struct Rules {
    x: [std::rc::Rc<Vec<f64>>; 4],
    va: Option<std::rc::Rc<Vec<f64>>>,
}

fn rules_of(g: &[f64], s: &Series) -> Rules {
    let long = g[G_LONG] == 1.0;
    let (a, b) = (g[G_A] as u32, g[G_B] as u32);
    let none = || std::rc::Rc::new(Vec::new());
    let x = match g[G_FAM] as i32 {
        FAM_TREND => [s.ind(Ind::Ema(a)), s.ind(Ind::Ema(b)), none(), none()],
        FAM_BREAKOUT => [if long { s.ind(Ind::Hi(a)) } else { s.ind(Ind::Lo(a)) }, none(), none(), none()],
        FAM_MEANREV => [s.ind(Ind::Rsi), if b != 0 { s.ind(Ind::Ema(b)) } else { none() }, none(), none()],
        FAM_MOMENTUM => [none(), none(), none(), none()],
        FAM_SQUEEZE => [s.ind(Ind::Sma20), s.ind(Ind::Sd20), s.ind(Ind::Bw20), s.ind(Ind::BwMin(a))],
        FAM_ANY => [none(), none(), none(), none()],
        _ => [s.ind(Ind::Ema(b)), s.ind(Ind::Rsi), none(), none()],
    };
    Rules { x, va: if g[G_VOL] != 0.0 { Some(s.ind(Ind::V20)) } else { None } }
}

fn entry_at(m: &Market, g: &[f64], s: &Series, k: &Rules, i: usize) -> bool {
    let long = g[G_LONG] == 1.0;
    let c = &s.c;
    let (a, b) = (g[G_A], g[G_B]);
    match g[G_FAM] as i32 {
        FAM_TREND => {
            let (f, sl) = (&k.x[0], &k.x[1]);
            let now = f[i] - sl[i];
            let before = f[i - 1] - sl[i - 1];
            if !(if long { now > 0.0 && before <= 0.0 } else { now < 0.0 && before >= 0.0 }) {
                return false;
            }
        }
        FAM_BREAKOUT => {
            let r = &k.x[0];
            if !r[i].is_finite() || !r[i - 1].is_finite() {
                return false;
            }
            if !(if long { c[i] > r[i] && c[i - 1] <= r[i - 1] } else { c[i] < r[i] && c[i - 1] >= r[i - 1] }) {
                return false;
            }
        }
        FAM_MEANREV => {
            let r = &k.x[0];
            let lvl = if long { a } else { 100.0 - a };
            if !(if long { r[i] < lvl && r[i - 1] >= lvl } else { r[i] > lvl && r[i - 1] <= lvl }) {
                return false;
            }
            if b != 0.0 {
                let e = &k.x[1];
                if if long { c[i] < e[i] } else { c[i] > e[i] } {
                    return false;
                }
            }
        }
        FAM_MOMENTUM => {
            let n = a as usize;
            if i < n + 1 {
                return false;
            }
            let mo = (c[i] / c[i - n] - 1.0) * 100.0;
            let m0 = (c[i - 1] / c[i - 1 - n] - 1.0) * 100.0;
            if !(if long { mo > b && m0 <= b } else { mo < -b && m0 >= -b }) {
                return false;
            }
        }
        FAM_ANY => {}
        FAM_SQUEEZE => {
            let (mid, sd, w, min_w) = (&k.x[0], &k.x[1], &k.x[2], &k.x[3]);
            if !min_w[i - 1].is_finite() || w[i - 1] > min_w[i - 1] * 1.15 {
                return false;
            }
            let up = |j: usize| mid[j] + 2.0 * sd[j];
            let dn = |j: usize| mid[j] - 2.0 * sd[j];
            if !(if long { c[i] > up(i) && c[i - 1] <= up(i - 1) } else { c[i] < dn(i) && c[i - 1] >= dn(i - 1) }) {
                return false;
            }
        }
        _ => {
            // a pullback in a trend
            let (e, r) = (&k.x[0], &k.x[1]);
            let lvl = if long { a } else { 100.0 - a };
            if if long { c[i] < e[i] } else { c[i] > e[i] } {
                return false;
            }
            if !(if long { r[i - 1] < lvl && r[i] >= lvl } else { r[i - 1] > lvl && r[i] <= lvl }) {
                return false;
            }
        }
    }
    if let Some(va) = &k.va {
        if !(s.v[i] > g[G_VOL] * va[i - 1]) {
            return false;
        }
    }
    if g[G_BTC] != 0.0 && m.btc.is_some() {
        let up = m.btc_up(s.t[i]);
        if up == 0.0 || up != g[G_BTC] {
            return false;
        }
    }
    if g[G_SESSION] >= 0.0 && !in_session(s.t[i] + 3_600_000.0, SESSIONS[g[G_SESSION] as usize]) {
        return false;
    }
    if g[G_FUND] != 0.0 {
        let f = match &s.fund {
            Some(f) if i < f.len() => f[i],
            _ => return false,
        };
        if !f.is_finite() {
            return false;
        }
        let ok = if g[G_FUND] == 1.0 {
            f > 0.03
        } else if g[G_FUND] == -1.0 {
            f < 0.0
        } else {
            f >= 0.0 && f <= 0.03
        };
        if !ok {
            return false;
        }
    }
    true
}

/// where the trade that opened at the start of hour j ends: (k, price, reason)
fn exit_from(g: &[f64], s: &Series, j: usize) -> Option<(usize, f64, f64)> {
    let long = g[G_LONG] == 1.0;
    let entry = s.o[j];
    let atr_d = if g[G_ATR] != 0.0 { g[G_ATR] * s.ind(Ind::Atr14)[j - 1] } else { 0.0 };
    // `atrD ? …` in JavaScript: 0 and NaN are false
    let use_atr = atr_d != 0.0 && !atr_d.is_nan();
    let (sl, tp, trail_pct) = (g[G_SL], g[G_TP], g[G_TRAIL]);
    let stop0 = if use_atr {
        if long {
            entry - atr_d
        } else {
            entry + atr_d
        }
    } else if long {
        entry * (1.0 - sl / 100.0)
    } else {
        entry * (1.0 + sl / 100.0)
    };
    let target = if tp != 0.0 {
        Some(if use_atr {
            if long {
                entry + 2.0 * atr_d
            } else {
                entry - 2.0 * atr_d
            }
        } else if long {
            entry * (1.0 + tp / 100.0)
        } else {
            entry * (1.0 - tp / 100.0)
        })
    } else {
        None
    };
    let hold = g[G_HOLD];
    let mut peak = entry;
    for k in j..s.t.len() {
        let trail = if trail_pct != 0.0 {
            Some(if long { peak * (1.0 - trail_pct / 100.0) } else { peak * (1.0 + trail_pct / 100.0) })
        } else {
            None
        };
        let stop = match trail {
            None => stop0,
            Some(t) => {
                if long {
                    js_max(stop0, t)
                } else {
                    js_min(stop0, t)
                }
            }
        };
        if if long { s.l[k] <= stop } else { s.h[k] >= stop } {
            let price = if long { js_min(stop, s.o[k]) } else { js_max(stop, s.o[k]) };
            let reason = if trail == Some(stop) { R_TRAIL } else { R_STOP };
            return Some((k, price, reason));
        }
        if let Some(tg) = target {
            if if long { s.h[k] >= tg } else { s.l[k] <= tg } {
                return Some((k, if long { js_max(tg, s.o[k]) } else { js_min(tg, s.o[k]) }, R_TARGET));
            }
        }
        peak = if long { js_max(peak, s.h[k]) } else { js_min(peak, s.l[k]) };
        if (k - j + 1) as f64 >= hold {
            return Some((k, s.c[k], R_TIME));
        }
    }
    None
}

fn lower_bound(t: &[f64], x: f64) -> usize {
    let (mut lo, mut hi) = (0usize, t.len());
    while lo < hi {
        let m = (lo + hi) >> 1;
        if t[m] < x {
            lo = m + 1;
        } else {
            hi = m;
        }
    }
    lo
}

/// Every trade of the genome on the market from `from` on (one at a time per series): TRADE numbers each.
pub fn simulate(m: &Market, g: &[f64], from: f64, hour: f64, cost_pct: f64) -> Vec<f64> {
    let mut out = Vec::new();
    let long = g[G_LONG] == 1.0;
    for (si, s) in m.series.iter().enumerate() {
        let n = s.t.len();
        let mut i = lower_bound(&s.t, from).max(201);
        if i + 1 >= n {
            continue;
        }
        let rules = rules_of(g, s);
        while i + 1 < n {
            if !entry_at(m, g, s, &rules, i) {
                i += 1;
                continue;
            }
            let j = i + 1;
            let entry = s.o[j];
            match exit_from(g, s, j) {
                None => {
                    out.extend_from_slice(&[si as f64, s.t[j], entry, f64::NAN, f64::NAN, f64::NAN, R_OPEN]);
                    break;
                }
                Some((k, price, reason)) => {
                    let raw = if long { (price / entry - 1.0) * 100.0 } else { (1.0 - price / entry) * 100.0 };
                    let ret = js_round((raw - cost_pct) * 100.0) / 100.0;
                    out.extend_from_slice(&[si as f64, s.t[j], entry, s.t[k] + hour, price, ret, reason]);
                    i = k + 1;
                }
            }
        }
    }
    out
}

thread_local! {
    static MARKET: RefCell<Option<Market>> = const { RefCell::new(None) };
}

/// Read the packed series: for each, its length n, whether it has funding (1/0), then t, o, h, l, c, v (and funding),
/// n numbers each.
pub fn unpack(data: &[f64]) -> Vec<Series> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while at + 2 <= data.len() {
        let n = data[at] as usize;
        let has_fund = data[at + 1] == 1.0;
        at += 2;
        let part = |at: &mut usize| {
            let v = data[*at..*at + n].to_vec();
            *at += n;
            v
        };
        let (t, o, h, l, c, v) = (part(&mut at), part(&mut at), part(&mut at), part(&mut at), part(&mut at), part(&mut at));
        let fund = if has_fund { Some(part(&mut at)) } else { None };
        out.push(Series::new(t, o, h, l, c, v, fund));
    }
    out
}

/// Take the packed series (the buffer becomes the core's and is freed here); `btc` is BTCUSDT's index or −1.
/// Returns the number of series.
///
/// # Safety
/// `data` must come from `alloc(len)`.
#[no_mangle]
pub unsafe extern "C" fn crypto_load(data: *mut f64, len: usize, btc: f64) -> usize {
    let raw = crate::take(data, len);
    let series = unpack(&raw);
    let n = series.len();
    let btc = if btc >= 0.0 && (btc as usize) < n { Some(btc as usize) } else { None };
    MARKET.with(|m| *m.borrow_mut() = Some(Market::new(series, btc)));
    n
}

/// Play one genome (`G` numbers in a buffer from `alloc`, freed here) from `from`: the trades go to `out_ptr`
/// (`TRADE` numbers each), the count of numbers is returned. No market loaded → 0.
///
/// # Safety
/// `genome` must come from `alloc(G)`.
#[no_mangle]
pub unsafe extern "C" fn crypto_sim(genome: *mut f64, from: f64, hour: f64, cost_pct: f64) -> usize {
    let g = crate::take(genome, G);
    let out = MARKET.with(|m| m.borrow().as_ref().map(|m| simulate(m, &g, from, hour, cost_pct)).unwrap_or_default());
    crate::set_out(out)
}

/// Forget the series (frees their memory).
#[no_mangle]
pub extern "C" fn crypto_clear() {
    MARKET.with(|m| *m.borrow_mut() = None);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_like_javascript() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(-2.6), -3.0);
        assert!(js_round(-0.4).is_sign_negative());
        assert_eq!(js_round(0.49999999999999994), 0.0);
    }

    #[test]
    fn rolling_looks_only_back() {
        let x = [1.0, 3.0, 2.0, 5.0, 4.0];
        let hi = rolling(&x, 2, true);
        assert!(hi[0].is_nan() && hi[1].is_nan());
        assert_eq!(&hi[2..], &[3.0, 3.0, 5.0]);
    }

    #[test]
    fn sessions_wrap_midnight() {
        assert!(in_session(21.0 * 3_600_000.0, SESSIONS[3]));
        assert!(in_session(1.0 * 3_600_000.0, SESSIONS[3]));
        assert!(!in_session(2.0 * 3_600_000.0, SESSIONS[3]));
    }
}
