//! Street tiles made light: of a vector tile only the layers and the properties the map's style reads are kept. A tile of
//! the whole world is nine tenths names of cities in eighty languages; the map needs three of them.

use crate::{set_out, take};
use std::collections::HashMap;

fn varint(b: &[u8], i: &mut usize) -> Option<u64> {
    let (mut v, mut s) = (0u64, 0u32);
    loop {
        let c = *b.get(*i)?;
        *i += 1;
        v |= ((c & 127) as u64).checked_shl(s)?;
        if c < 128 {
            return Some(v);
        }
        s += 7;
        if s > 63 {
            return None;
        }
    }
}

fn write(out: &mut Vec<u8>, mut v: u64) {
    while v > 127 {
        out.push((v as u8 & 127) | 128);
        v >>= 7;
    }
    out.push(v as u8);
}

fn write_bytes(out: &mut Vec<u8>, field: u64, bytes: &[u8]) {
    write(out, field << 3 | 2);
    write(out, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

/// One field of a message: its number, and its bytes or its value.
enum Field<'a> {
    Bytes(u64, &'a [u8]),
    Value(u64, u64),
}

/// Goes through a message; false when it is broken.
fn each<'a>(b: &'a [u8], mut f: impl FnMut(Field<'a>)) -> bool {
    let mut i = 0;
    while i < b.len() {
        let Some(k) = varint(b, &mut i) else { return false };
        let long = match k & 7 {
            0 => {
                let Some(v) = varint(b, &mut i) else { return false };
                f(Field::Value(k >> 3, v));
                continue;
            }
            1 => 8,
            2 => {
                let Some(n) = varint(b, &mut i) else { return false };
                n as usize
            }
            5 => 4,
            _ => return false,
        };
        let Some(part) = i.checked_add(long).and_then(|end| b.get(i..end)) else { return false };
        i += long;
        f(Field::Bytes(k >> 3, part));
    }
    true
}

type Wanted<'a> = HashMap<&'a str, Vec<&'a str>>;

/// «place:class,name;water:brunnel;waterway:» → the layers and the properties of each.
fn wanted(spec: &str) -> Wanted<'_> {
    spec.split(';').filter_map(|l| l.split_once(':').map(|(name, keys)| (name, keys.split(',').filter(|k| !k.is_empty()).collect()))).collect()
}

fn layer(b: &[u8], want: &Wanted) -> Option<Vec<u8>> {
    let (mut name, mut keys, mut values, mut features) = ("", Vec::new(), Vec::new(), Vec::new());
    let (mut version, mut extent) = (1, 4096);
    let sound = each(b, |f| match f {
        Field::Bytes(1, v) => name = std::str::from_utf8(v).unwrap_or(""),
        Field::Bytes(2, v) => features.push(v),
        Field::Bytes(3, v) => keys.push(std::str::from_utf8(v).unwrap_or("")),
        Field::Bytes(4, v) => values.push(v),
        Field::Value(5, v) => extent = v,
        Field::Value(15, v) => version = v,
        _ => {}
    });
    if !sound {
        return None;
    }
    let Some(kept) = want.get(name) else { return Some(Vec::new()) };
    let key_of: Vec<Option<u64>> = keys.iter().map(|k| kept.iter().position(|w| w == k).map(|i| i as u64)).collect();
    let mut value_of: HashMap<u64, u64> = HashMap::new();
    let mut used: Vec<&[u8]> = Vec::new();
    let mut out = Vec::with_capacity(b.len() / 4);
    write_bytes(&mut out, 1, name.as_bytes());
    for feature in features {
        let (mut tags, mut geometry, mut kind): (&[u8], &[u8], u64) = (&[], &[], 0);
        if !each(feature, |f| match f {
            Field::Bytes(2, v) => tags = v,
            Field::Bytes(4, v) => geometry = v,
            Field::Value(3, v) => kind = v,
            _ => {}
        }) {
            return None;
        }
        let mut own = Vec::with_capacity(tags.len());
        let mut i = 0;
        while i < tags.len() {
            let key = varint(tags, &mut i)?;
            let value = varint(tags, &mut i)?;
            let Some(k) = *key_of.get(key as usize)? else { continue };
            let bytes = *values.get(value as usize)?;
            let v = *value_of.entry(value).or_insert_with(|| {
                used.push(bytes);
                used.len() as u64 - 1
            });
            write(&mut own, k);
            write(&mut own, v);
        }
        let mut one = Vec::with_capacity(own.len() + geometry.len() + 12);
        if !own.is_empty() {
            write_bytes(&mut one, 2, &own);
        }
        write(&mut one, 3 << 3);
        write(&mut one, kind);
        write_bytes(&mut one, 4, geometry);
        write_bytes(&mut out, 2, &one);
    }
    for k in kept {
        write_bytes(&mut out, 3, k.as_bytes());
    }
    for v in used {
        write_bytes(&mut out, 4, v);
    }
    write(&mut out, 5 << 3);
    write(&mut out, extent);
    write(&mut out, 15 << 3);
    write(&mut out, version);
    Some(out)
}

/// The light tile, or None when the bytes are no vector tile.
pub fn slim(tile: &[u8], spec: &str) -> Option<Vec<u8>> {
    let want = wanted(spec);
    let mut out = Vec::with_capacity(tile.len() / 4);
    let mut fine = true;
    let sound = each(tile, |f| {
        if let Field::Bytes(3, v) = f {
            match layer(v, &want) {
                Some(l) if !l.is_empty() => write_bytes(&mut out, 3, &l),
                Some(_) => {}
                None => fine = false,
            }
        }
    });
    (sound && fine).then_some(out)
}

/// A tile (`tile_len` bytes) with the wanted layers after it (`spec_len` bytes) in one buffer of `n` numbers. Gives the
/// bytes of the light tile, which stand where results stand; -1 = it could not be read.
///
/// # Safety
/// `p` and `n` must come from one `alloc(n)` call.
#[no_mangle]
pub unsafe extern "C" fn tile_slim(p: *mut f64, n: usize, tile_len: usize, spec_len: usize) -> i32 {
    let held = take(p, n);
    if tile_len + spec_len > held.len() * 8 {
        return -1;
    }
    let bytes = std::slice::from_raw_parts(held.as_ptr() as *const u8, tile_len + spec_len);
    let Some(light) = std::str::from_utf8(&bytes[tile_len..]).ok().and_then(|spec| slim(&bytes[..tile_len], spec)) else { return -1 };
    let mut room = vec![0.0f64; light.len().div_ceil(8)];
    std::ptr::copy_nonoverlapping(light.as_ptr(), room.as_mut_ptr() as *mut u8, light.len());
    set_out(room);
    light.len() as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(s: &str) -> Vec<u8> {
        let mut v = Vec::new();
        write_bytes(&mut v, 1, s.as_bytes());
        v
    }

    /// A layer with two places that have a class and names in three languages.
    fn sample() -> Vec<u8> {
        let mut l = Vec::new();
        write_bytes(&mut l, 1, b"place");
        for tags in [[0u8, 0, 1, 1, 2, 2], [0, 0, 1, 3, 2, 4]] {
            let mut f = Vec::new();
            write(&mut f, 1 << 3);
            write(&mut f, 77);
            write_bytes(&mut f, 2, &tags);
            write(&mut f, 3 << 3);
            write(&mut f, 1);
            write_bytes(&mut f, 4, &[9, 50, 34]);
            write_bytes(&mut l, 2, &f);
        }
        for k in ["class", "name:zz", "name"] {
            write_bytes(&mut l, 3, k.as_bytes());
        }
        for v in ["city", "Zzz", "Dębowo", "Yyy", "Lipowo"] {
            write_bytes(&mut l, 4, &text(v));
        }
        write(&mut l, 15 << 3);
        write(&mut l, 2);
        let mut other = Vec::new();
        write_bytes(&mut other, 1, b"poi");
        let mut tile = Vec::new();
        write_bytes(&mut tile, 3, &l);
        write_bytes(&mut tile, 3, &other);
        tile
    }

    #[test]
    fn keeps_what_the_style_reads_and_nothing_else() {
        let light = slim(&sample(), "place:name,class;water:").unwrap();
        let mut layers = 0;
        each(&light, |f| {
            let Field::Bytes(3, l) = f else { panic!("not a layer") };
            layers += 1;
            let (mut keys, mut values, mut tags) = (Vec::new(), Vec::new(), Vec::new());
            each(l, |f| match f {
                Field::Bytes(3, v) => keys.push(v.to_vec()),
                Field::Bytes(4, v) => values.push(v.to_vec()),
                Field::Bytes(2, v) => {
                    each(v, |f| if let Field::Bytes(2, t) = f { tags.push(t.to_vec()) });
                }
                _ => {}
            });
            assert_eq!(keys, vec![b"name".to_vec(), b"class".to_vec()]);
            assert_eq!(values, vec![text("city"), text("Dębowo"), text("Lipowo")]);
            assert_eq!(tags, vec![vec![1, 0, 0, 1], vec![1, 0, 0, 2]]);
        });
        assert_eq!(layers, 1);
    }

    #[test]
    fn a_broken_tile_is_refused_and_never_read_past_its_end() {
        let tile = sample();
        assert!(slim(b"<html>not a tile", "place:name").is_none());
        for cut in 1..tile.len() {
            let _ = slim(&tile[..cut], "place:name,class");
        }
        assert_eq!(slim(&[], "place:name"), Some(Vec::new()));
    }
}
