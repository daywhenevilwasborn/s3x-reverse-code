//! The world lists of «Разведка»: hundreds of thousands of places (cameras, masts, power stations), and what of them a
//! view shows. A list is a text of lines with fields between `|`; here only the place, the weight and the start of each
//! line are kept, sorted along a Z-curve, so a square of the map is one run of the list and a view is found by halving.
//! Its twin in TypeScript is src/modules/osint/world/twin.ts: the same numbers either way (checked by the parity test).

use crate::{set_out, take};
use std::cell::RefCell;

const SLOTS: usize = 32;
/// The world is a square of 2^32 steps a side (Web Mercator): a step is a centimetre.
const SIDE: f64 = 4_294_967_296.0;
const LAT_MAX: f64 = 85.051_128_779_806_6;

#[derive(Clone, Copy)]
struct Place {
    key: u64,
    x: u32,
    y: u32,
    weight: f32,
    /// where its line starts in the text
    at: u32,
}

impl Place {
    /// Which of equal places stands for them: neither the first nor the last, always the same one.
    fn lot(&self) -> u32 {
        self.at.wrapping_mul(2_654_435_761)
    }
}

#[derive(Default)]
struct List {
    cols: [usize; 3],
    /// the weight is a power with its unit
    watts: bool,
    places: Vec<Place>,
}

thread_local! {
    static LISTS: RefCell<Vec<List>> = RefCell::new((0..SLOTS).map(|_| List::default()).collect());
}

pub fn project(lon: f64, lat: f64) -> (u32, u32) {
    let s = lat.clamp(-LAT_MAX, LAT_MAX).to_radians().sin();
    let x = (lon + 180.0) / 360.0;
    let y = 0.5 - ((1.0 + s) / (1.0 - s)).ln() / (4.0 * std::f64::consts::PI);
    let fit = |v: f64| (v * SIDE).floor().clamp(0.0, SIDE - 1.0) as u32;
    (fit(x), fit(y))
}

pub fn unproject(x: f64, y: f64) -> (f64, f64) {
    let lon = x / SIDE * 360.0 - 180.0;
    let lat = (std::f64::consts::PI * (1.0 - 2.0 * y / SIDE)).sinh().atan().to_degrees();
    (lon, lat)
}

/// Every second bit of the answer is a bit of `v`.
fn spread(v: u32) -> u64 {
    let mut n = v as u64;
    n = (n | (n << 16)) & 0x0000_FFFF_0000_FFFF;
    n = (n | (n << 8)) & 0x00FF_00FF_00FF_00FF;
    n = (n | (n << 4)) & 0x0F0F_0F0F_0F0F_0F0F;
    n = (n | (n << 2)) & 0x3333_3333_3333_3333;
    (n | (n << 1)) & 0x5555_5555_5555_5555
}

/// The number in front of the field: «31.5», «2,5», «400 m». Anything else is 0.
/// `watts` = the field tells a power, which is worth something only with its unit («25 MW», «1.2 GWp», «400 kW»), and
/// comes out in megawatts: of a bare number nobody knows what it counts, and kWh are not a power.
fn amount(field: &[u8], watts: bool) -> f32 {
    let end = field.iter().position(|c| !(c.is_ascii_digit() || matches!(c, b'.' | b','))).unwrap_or(field.len());
    let digits = String::from_utf8_lossy(&field[..end]).replacen(',', ".", 1);
    let Ok(n) = digits.parse::<f64>() else { return 0.0 };
    if !watts {
        return n as f32;
    }
    let unit = field[end..].trim_ascii_start().to_ascii_uppercase();
    let (times, rest) = match unit.as_slice() {
        [b'G', b'W', rest @ ..] => (1e3, rest),
        [b'M', b'W', rest @ ..] => (1.0, rest),
        [b'K', b'W', rest @ ..] => (1e-3, rest),
        [b'W', rest @ ..] => (1e-6, rest),
        _ => return 0.0,
    };
    if rest.first() == Some(&b'H') { 0.0 } else { (n * times) as f32 }
}

fn number(field: &[u8]) -> Option<f64> {
    std::str::from_utf8(field).ok()?.trim().parse::<f64>().ok().filter(|n| n.is_finite())
}

impl List {
    /// The lines of one piece of the text, which starts `base` bytes into it and ends where a line ends.
    fn feed(&mut self, text: &[u8], base: usize) {
        let [lat_col, lon_col, weight_col] = self.cols;
        let last = self.cols.iter().filter(|c| **c != usize::MAX).max().copied().unwrap_or(0);
        let mut from = 0;
        while from < text.len() {
            let end = text[from..].iter().position(|c| *c == b'\n').map_or(text.len(), |i| from + i);
            let (mut lat, mut lon, mut weight) = (None, None, 0.0);
            for (i, field) in text[from..end].split(|c| *c == b'|').enumerate() {
                if i == lat_col {
                    lat = number(field);
                } else if i == lon_col {
                    lon = number(field);
                } else if i == weight_col {
                    weight = amount(field, self.watts);
                }
                if i >= last {
                    break;
                }
            }
            if let (Some(lat), Some(lon)) = (lat, lon) {
                if lat.abs() <= 90.0 && lon.abs() <= 180.0 {
                    let (x, y) = project(lon, lat);
                    self.places.push(Place { key: spread(x) | (spread(y) << 1), x, y, weight, at: (base + from) as u32 });
                }
            }
            from = end + 1;
        }
    }
}

struct View<'a> {
    places: &'a [Place],
    /// west, north, east, south in steps
    x0: u64,
    y0: u64,
    x1: u64,
    y1: u64,
    level: u32,
    total: usize,
    out: Vec<f64>,
}

/// numbers of one mark in the answer: longitude, latitude, how many places, the line of the weightiest, its weight
const STRIDE: usize = 5;

impl View<'_> {
    /// The mark stands where one of its places does: in the middle of them all the marks of a crowded land would line up
    /// into the lattice of the squares.
    fn put(&mut self, n: usize, best: &Place) {
        let (lon, lat) = unproject(best.x as f64, best.y as f64);
        self.out.extend_from_slice(&[lon, lat, n as f64, best.at as f64, best.weight as f64]);
    }

    /// The square `x`,`y` of this depth holds the places `lo..hi`; `each` = every place is a mark of its own.
    fn walk(&mut self, depth: u32, x: u64, y: u64, lo: usize, hi: usize, each: bool) {
        if lo >= hi {
            return;
        }
        let size = 1u64 << (32 - depth);
        let (left, top) = (x * size, y * size);
        if left > self.x1 || left + size <= self.x0 || top > self.y1 || top + size <= self.y0 {
            return;
        }
        let whole = left >= self.x0 && left + size - 1 <= self.x1 && top >= self.y0 && top + size - 1 <= self.y1;
        if depth >= self.level {
            let mut n = 0usize;
            let mut best: Option<Place> = None;
            for i in lo..hi {
                let p = self.places[i];
                if !whole && ((p.x as u64) < self.x0 || p.x as u64 > self.x1 || (p.y as u64) < self.y0 || p.y as u64 > self.y1) {
                    continue;
                }
                self.total += 1;
                if each {
                    self.put(1, &p);
                    continue;
                }
                n += 1;
                if best.map_or(true, |b| p.weight > b.weight || (p.weight == b.weight && p.lot() > b.lot())) {
                    best = Some(p);
                }
            }
            if let Some(b) = best {
                self.put(n, &b);
            }
            return;
        }
        // the four quarters lie one after another on the curve
        let shift = 64 - 2 * (depth + 1);
        let mut from = lo;
        for q in 0..4u64 {
            let to = if q == 3 { hi } else { from + self.places[from..hi].partition_point(|p| (p.key >> shift) & 3 <= q) };
            self.walk(depth + 1, x * 2 + (q & 1), y * 2 + (q >> 1), from, to, each);
            from = to;
        }
    }
}

fn view(places: &[Place], bounds: [f64; 4], level: u32, each: bool) -> (usize, Vec<f64>) {
    let (x0, y0) = project(bounds[0], bounds[3]);
    let (x1, y1) = project(bounds[2], bounds[1]);
    let mut v = View { places, x0: x0 as u64, y0: y0 as u64, x1: x1 as u64, y1: y1 as u64, level: level.min(31), total: 0, out: Vec::new() };
    v.walk(0, 0, 0, 0, places.len(), each);
    (v.total, v.out)
}

/// A new, empty list in this slot; the columns of latitude, longitude and weight (-1 = it has none).
#[no_mangle]
pub extern "C" fn geo_begin(slot: usize, lat: i32, lon: i32, weight: i32, watts: u32) -> usize {
    let col = |c: i32| usize::try_from(c).unwrap_or(usize::MAX);
    LISTS.with(|l| match l.borrow_mut().get_mut(slot) {
        Some(list) => {
            *list = List { cols: [col(lat), col(lon), col(weight)], watts: watts != 0, places: Vec::new() };
            1
        }
        None => 0,
    })
}

/// A piece of the text: whole lines, `len` bytes at the start of a buffer of `n` numbers.
///
/// # Safety
/// `p` and `n` must come from one `alloc(n)` call.
#[no_mangle]
pub unsafe extern "C" fn geo_feed(slot: usize, p: *mut f64, n: usize, len: usize, base: usize) -> usize {
    let held = take(p, n);
    let text = std::slice::from_raw_parts(held.as_ptr() as *const u8, len.min(held.len() * 8));
    LISTS.with(|l| {
        let mut lists = l.borrow_mut();
        let Some(list) = lists.get_mut(slot) else { return 0 };
        list.feed(text, base);
        list.places.len()
    })
}

/// All pieces are in: the list is put in order.
#[no_mangle]
pub extern "C" fn geo_end(slot: usize) -> usize {
    LISTS.with(|l| {
        let mut lists = l.borrow_mut();
        let Some(list) = lists.get_mut(slot) else { return 0 };
        list.places.sort_unstable_by_key(|p| (p.key, p.at));
        list.places.shrink_to_fit();
        list.places.len()
    })
}

#[no_mangle]
pub extern "C" fn geo_drop(slot: usize) {
    LISTS.with(|l| {
        if let Some(list) = l.borrow_mut().get_mut(slot) {
            *list = List::default();
        }
    });
}

/// What the view shows: the number of marks; the results are how many places stand in the view, then five numbers a
/// mark. `each` = 1: every place on its own, else one mark for a square of this level (the world is 2^level squares wide).
#[no_mangle]
pub extern "C" fn geo_view(slot: usize, west: f64, south: f64, east: f64, north: f64, level: u32, each: u32) -> usize {
    LISTS.with(|l| {
        let lists = l.borrow();
        let Some(list) = lists.get(slot) else { return 0 };
        let (total, marks) = view(&list.places, [west, south, east, north], level, each == 1);
        let mut out = Vec::with_capacity(marks.len() + 1);
        out.push(total as f64);
        out.extend(marks);
        (set_out(out) - 1) / STRIDE
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(text: &str, watts: bool) -> List {
        let mut l = List { cols: [2, 3, 4], watts, places: Vec::new() };
        l.feed(text.as_bytes(), 0);
        l.places.sort_unstable_by_key(|p| (p.key, p.at));
        l
    }
    const WORLD: [f64; 4] = [-180.0, -85.0, 180.0, 85.0];

    #[test]
    fn a_place_comes_back_where_it_was() {
        for (lon, lat) in [(17.0385, 51.1079), (-179.9, -60.0), (0.0, 0.0), (139.7, 35.7)] {
            let (x, y) = project(lon, lat);
            let (a, b) = unproject(x as f64, y as f64);
            assert!((a - lon).abs() < 1e-6 && (b - lat).abs() < 1e-6, "{lon} {lat} → {a} {b}");
        }
    }

    #[test]
    fn broken_lines_are_left_out_and_powers_are_told_in_megawatts() {
        let l = list("node|1|51.1|17.0|25 MW\nnode|2||17|\nx\nnode|3|95|17|1\nnode|4|50|20|1.5 GW\nnode|5|50|21|400 kW\nnode|6|50|22|yes\nway|7|50|23|3750000\nway|8|50|24|3500000 kWh\nway|9|50|25|2,5 MWp\n", true);
        let mut got: Vec<(u32, f32)> = l.places.iter().map(|p| (p.at, p.weight)).collect();
        got.sort_by_key(|p| p.0);
        assert_eq!(got.iter().map(|p| p.1).collect::<Vec<_>>(), vec![25.0, 1500.0, 0.4, 0.0, 0.0, 0.0, 2.5]);
        assert_eq!(got[0].0, 0);
    }

    #[test]
    fn a_view_counts_what_stands_in_it_and_no_more() {
        let mut text = String::new();
        let mut seed = 7u64;
        let mut places = Vec::new();
        for i in 0..5000 {
            let mut r = || {
                seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
                (seed >> 33) as f64 / 2f64.powi(31)
            };
            let (lon, lat) = (r() * 360.0 - 180.0, r() * 160.0 - 80.0);
            places.push((lon, lat));
            text.push_str(&format!("node|{i}|{lat:.7}|{lon:.7}|{i}\n"));
        }
        let l = list(&text, false);
        for b in [WORLD, [10.0, 40.0, 30.0, 60.0], [-60.0, -30.0, -59.0, -20.0]] {
            let there = places.iter().filter(|(lon, lat)| *lon >= b[0] && *lon <= b[2] && *lat >= b[1] && *lat <= b[3]).count();
            for (level, each) in [(3, false), (7, false), (12, false), (31, true)] {
                let (total, out) = view(&l.places, b, level, each);
                assert_eq!(total, there);
                assert_eq!(out.chunks(STRIDE).map(|c| c[2] as usize).sum::<usize>(), there);
            }
        }
        // of a square the weightiest place speaks
        let (_, out) = view(&l.places, WORLD, 0, false);
        assert_eq!((out[2], out[4]), (5000.0, 4999.0));
    }
}
