//! Where the satellites are: SGP4 (Spacetrack Report No. 3 as revised by Vallado, 2006), the model their published orbits
//! are made for. The high ones (a lap of 225 minutes and more) are moved without the pull of the Moon and the Sun: over
//! the day or two between two readings of the list that is some tens of kilometres, which a map of the world cannot show.

use crate::{set_out, take};
use std::cell::RefCell;
use std::f64::consts::{PI, TAU};

// WGS-72, the constants the orbits are fitted with
const EARTH: f64 = 6378.135;
const MU: f64 = 398_600.8;
const J2: f64 = 0.001_082_616;
const J3: f64 = -0.000_002_538_81;
const J4: f64 = -0.000_001_655_97;
const J3OJ2: f64 = J3 / J2;
const DAY_MS: f64 = 86_400_000.0;
const THIRD2: f64 = 2.0 / 3.0;

fn xke() -> f64 {
    60.0 / (EARTH * EARTH * EARTH / MU).sqrt()
}

#[derive(Clone, Copy, Default)]
struct Orbit {
    epoch: f64,
    bstar: f64,
    ecco: f64,
    inclo: f64,
    nodeo: f64,
    argpo: f64,
    mo: f64,
    no: f64,
    simple: bool,
    con41: f64,
    cc1: f64,
    cc4: f64,
    cc5: f64,
    d2: f64,
    d3: f64,
    d4: f64,
    delmo: f64,
    eta: f64,
    argpdot: f64,
    omgcof: f64,
    sinmao: f64,
    t2cof: f64,
    t3cof: f64,
    t4cof: f64,
    t5cof: f64,
    x1mth2: f64,
    x7thm1: f64,
    mdot: f64,
    nodedot: f64,
    xlcof: f64,
    aycof: f64,
    xmcof: f64,
    nodecf: f64,
}

impl Orbit {
    /// epoch (ms), laps a day, eccentricity, inclination, node, perigee, mean anomaly (degrees), drag
    fn new(e: &[f64]) -> Option<Orbit> {
        let xke = xke();
        let (ecco, inclo, nodeo, argpo, mo, bstar) = (e[2], e[3].to_radians(), e[4].to_radians(), e[5].to_radians(), e[6].to_radians(), e[7]);
        let kozai = e[1] * TAU / 1440.0;
        if !(e.iter().all(|v| v.is_finite()) && kozai > 0.0 && (0.0..1.0).contains(&ecco)) {
            return None;
        }
        let eccsq = ecco * ecco;
        let omeosq = 1.0 - eccsq;
        let rteosq = omeosq.sqrt();
        let (sinio, cosio) = inclo.sin_cos();
        let cosio2 = cosio * cosio;
        let ak = (xke / kozai).powf(THIRD2);
        let d1 = 0.75 * J2 * (3.0 * cosio2 - 1.0) / (rteosq * omeosq);
        let mut del = d1 / (ak * ak);
        let adel = ak * (1.0 - del * del - del * (1.0 / 3.0 + 134.0 * del * del / 81.0));
        del = d1 / (adel * adel);
        let no = kozai / (1.0 + del);
        let ao = (xke / no).powf(THIRD2);
        let posq = (ao * omeosq) * (ao * omeosq);
        let con42 = 1.0 - 5.0 * cosio2;
        let con41 = -con42 - cosio2 - cosio2;
        let rp = ao * (1.0 - ecco);
        let deep = TAU / no >= 225.0;

        let mut sfour = 78.0 / EARTH + 1.0;
        let mut qzms24 = ((120.0 - 78.0) / EARTH).powi(4);
        let perigee = (rp - 1.0) * EARTH;
        if perigee < 156.0 {
            sfour = if perigee < 98.0 { 20.0 } else { perigee - 78.0 };
            qzms24 = ((120.0 - sfour) / EARTH).powi(4);
            sfour = sfour / EARTH + 1.0;
        }
        let pinvsq = 1.0 / posq;
        let tsi = 1.0 / (ao - sfour);
        let eta = ao * ecco * tsi;
        let etasq = eta * eta;
        let eeta = ecco * eta;
        let psisq = (1.0 - etasq).abs();
        let coef = qzms24 * tsi.powi(4);
        let coef1 = coef / psisq.powf(3.5);
        let cc2 = coef1 * no * (ao * (1.0 + 1.5 * etasq + eeta * (4.0 + etasq)) + 0.375 * J2 * tsi / psisq * con41 * (8.0 + 3.0 * etasq * (8.0 + etasq)));
        let cc1 = bstar * cc2;
        let cc3 = if ecco > 1e-4 { -2.0 * coef * tsi * J3OJ2 * no * sinio / ecco } else { 0.0 };
        let x1mth2 = 1.0 - cosio2;
        let cc4 = 2.0
            * no
            * coef1
            * ao
            * omeosq
            * (eta * (2.0 + 0.5 * etasq) + ecco * (0.5 + 2.0 * etasq)
                - J2 * tsi / (ao * psisq) * (-3.0 * con41 * (1.0 - 2.0 * eeta + etasq * (1.5 - 0.5 * eeta)) + 0.75 * x1mth2 * (2.0 * etasq - eeta * (1.0 + etasq)) * (2.0 * argpo).cos()));
        let cc5 = 2.0 * coef1 * ao * omeosq * (1.0 + 2.75 * (etasq + eeta) + eeta * etasq);
        let cosio4 = cosio2 * cosio2;
        let temp1 = 1.5 * J2 * pinvsq * no;
        let temp2 = 0.5 * temp1 * J2 * pinvsq;
        let temp3 = -0.468_75 * J4 * pinvsq * pinvsq * no;
        let mdot = no + 0.5 * temp1 * rteosq * con41 + 0.0625 * temp2 * rteosq * (13.0 - 78.0 * cosio2 + 137.0 * cosio4);
        let argpdot = -0.5 * temp1 * con42 + 0.0625 * temp2 * (7.0 - 114.0 * cosio2 + 395.0 * cosio4) + temp3 * (3.0 - 36.0 * cosio2 + 49.0 * cosio4);
        let xhdot1 = -temp1 * cosio;
        let nodedot = xhdot1 + (0.5 * temp2 * (4.0 - 19.0 * cosio2) + 2.0 * temp3 * (3.0 - 7.0 * cosio2)) * cosio;
        let mut o = Orbit {
            epoch: e[0],
            bstar,
            ecco,
            inclo,
            nodeo,
            argpo,
            mo,
            no,
            simple: deep || rp < 220.0 / EARTH + 1.0,
            con41,
            cc1,
            cc4,
            cc5,
            delmo: (1.0 + eta * mo.cos()).powi(3),
            eta,
            argpdot,
            omgcof: bstar * cc3 * argpo.cos(),
            sinmao: mo.sin(),
            t2cof: 1.5 * cc1,
            x1mth2,
            x7thm1: 7.0 * cosio2 - 1.0,
            mdot,
            nodedot,
            xlcof: -0.25 * J3OJ2 * sinio * (3.0 + 5.0 * cosio) / (1.0 + cosio).max(1.5e-12),
            aycof: -0.5 * J3OJ2 * sinio,
            xmcof: if ecco > 1e-4 { -THIRD2 * coef * bstar / eeta } else { 0.0 },
            nodecf: 3.5 * omeosq * xhdot1 * cc1,
            ..Default::default()
        };
        if !o.simple {
            let cc1sq = cc1 * cc1;
            o.d2 = 4.0 * ao * tsi * cc1sq;
            let temp = o.d2 * tsi * cc1 / 3.0;
            o.d3 = (17.0 * ao + sfour) * temp;
            o.d4 = 0.5 * temp * ao * tsi * (221.0 * ao + 31.0 * sfour) * cc1;
            o.t3cof = o.d2 + 2.0 * cc1sq;
            o.t4cof = 0.25 * (3.0 * o.d3 + cc1 * (12.0 * o.d2 + 10.0 * cc1sq));
            o.t5cof = 0.2 * (3.0 * o.d4 + 12.0 * cc1 * o.d3 + 6.0 * o.d2 * o.d2 + 15.0 * cc1sq * (2.0 * o.d2 + cc1sq));
        }
        Some(o)
    }

    /// The place (km, the frame of the true equator) and the speed (km/s) `t` minutes after the epoch; None once it is down.
    fn at(&self, t: f64) -> Option<([f64; 3], f64)> {
        let xke = xke();
        let xmdf = self.mo + self.mdot * t;
        let argpdf = self.argpo + self.argpdot * t;
        let t2 = t * t;
        let nodem = self.nodeo + self.nodedot * t + self.nodecf * t2;
        let (mut mm, mut argpm) = (xmdf, argpdf);
        let mut tempa = 1.0 - self.cc1 * t;
        let mut tempe = self.bstar * self.cc4 * t;
        let mut templ = self.t2cof * t2;
        if !self.simple {
            let delm = self.xmcof * ((1.0 + self.eta * xmdf.cos()).powi(3) - self.delmo);
            let temp = self.omgcof * t + delm;
            mm = xmdf + temp;
            argpm = argpdf - temp;
            let (t3, t4) = (t2 * t, t2 * t2);
            tempa -= self.d2 * t2 + self.d3 * t3 + self.d4 * t4;
            tempe += self.bstar * self.cc5 * (mm.sin() - self.sinmao);
            templ += self.t3cof * t3 + t4 * (self.t4cof + t * self.t5cof);
        }
        let am = (xke / self.no).powf(THIRD2) * tempa * tempa;
        let em = self.ecco - tempe;
        if !(-0.001..1.0).contains(&em) || am < 0.95 {
            return None;
        }
        let em = em.max(1e-6);
        mm += self.no * templ;
        let (sinip, cosip) = self.inclo.sin_cos();
        let axnl = em * argpm.cos();
        let aynl = em * argpm.sin() + self.aycof / (am * (1.0 - em * em));
        let xl = mm + argpm + nodem + self.xlcof * axnl / (am * (1.0 - em * em));
        let u = (xl - nodem) % TAU;
        let mut eo1 = u;
        let (mut sineo1, mut coseo1) = eo1.sin_cos();
        for _ in 0..10 {
            let step = (u - aynl * coseo1 + axnl * sineo1 - eo1) / (1.0 - coseo1 * axnl - sineo1 * aynl);
            eo1 += step.clamp(-0.95, 0.95);
            (sineo1, coseo1) = eo1.sin_cos();
            if step.abs() < 1e-12 {
                break;
            }
        }
        let ecose = axnl * coseo1 + aynl * sineo1;
        let esine = axnl * sineo1 - aynl * coseo1;
        let el2 = axnl * axnl + aynl * aynl;
        let pl = am * (1.0 - el2);
        if pl < 0.0 {
            return None;
        }
        let rl = am * (1.0 - ecose);
        let betal = (1.0 - el2).sqrt();
        let part = esine / (1.0 + betal);
        let sinu = am / rl * (sineo1 - aynl - axnl * part);
        let cosu = am / rl * (coseo1 - axnl + aynl * part);
        let sin2u = 2.0 * cosu * sinu;
        let cos2u = 1.0 - 2.0 * sinu * sinu;
        let temp1 = 0.5 * J2 / pl;
        let temp2 = temp1 / pl;
        let mrt = rl * (1.0 - 1.5 * temp2 * betal * self.con41) + 0.5 * temp1 * self.x1mth2 * cos2u;
        let su = sinu.atan2(cosu) - 0.25 * temp2 * self.x7thm1 * sin2u;
        let xnode = nodem + 1.5 * temp2 * cosip * sin2u;
        let xinc = self.inclo + 1.5 * temp2 * cosip * sinip * cos2u;
        if mrt < 1.0 {
            return None;
        }
        let (sinsu, cossu) = su.sin_cos();
        let (snod, cnod) = xnode.sin_cos();
        let (sini, cosi) = xinc.sin_cos();
        let r = mrt * EARTH;
        let place = [r * (-snod * cosi * sinsu + cnod * cossu), r * (cnod * cosi * sinsu + snod * cossu), r * sini * sinsu];
        Some((place, (MU * (2.0 / r - 1.0 / (am * EARTH))).max(0.0).sqrt()))
    }

    /// longitude, latitude, height (km), speed (km/s) at a moment
    fn over(&self, ms: f64) -> Option<[f64; 4]> {
        let ([x, y, z], speed) = self.at((ms - self.epoch) / 60_000.0)?;
        let lon = (y.atan2(x) - sidereal(ms) + PI).rem_euclid(TAU) - PI;
        let flat = (x * x + y * y).sqrt();
        let e2 = 0.006_694_318;
        let (mut lat, mut c) = (z.atan2(flat), 1.0);
        for _ in 0..4 {
            let s = lat.sin();
            c = 1.0 / (1.0 - e2 * s * s).sqrt();
            lat = (z + EARTH * c * e2 * s).atan2(flat);
        }
        let height = if lat.cos().abs() > 0.01 { flat / lat.cos() - EARTH * c } else { z.abs() - EARTH * 0.996_647 };
        Some([lon.to_degrees(), lat.to_degrees(), height, speed])
    }
}

/// Greenwich mean sidereal time, radians (IAU 1982).
fn sidereal(ms: f64) -> f64 {
    let t = (ms / DAY_MS + 2_440_587.5 - 2_451_545.0) / 36_525.0;
    let s = 67_310.548_41 + (876_600.0 * 3600.0 + 8_640_184.812_866) * t + 0.093_104 * t * t - 6.2e-6 * t * t * t;
    (s / 86_400.0 * TAU).rem_euclid(TAU)
}

thread_local! {
    static SKY: RefCell<Vec<Option<Orbit>>> = const { RefCell::new(Vec::new()) };
}

/// The orbits: `n` of them, eight numbers each. Gives how many could be read.
///
/// # Safety
/// `p` must come from `alloc(n * 8)`.
#[no_mangle]
pub unsafe extern "C" fn sky_load(p: *mut f64, n: usize) -> usize {
    let data = take(p, n * 8);
    let sky: Vec<Option<Orbit>> = data.chunks(8).map(Orbit::new).collect();
    let fine = sky.iter().flatten().count();
    SKY.with(|s| *s.borrow_mut() = sky);
    fine
}

/// Every satellite at a moment: four numbers each (NaN = it is down or its orbit was not readable).
#[no_mangle]
pub extern "C" fn sky_at(ms: f64) -> usize {
    SKY.with(|s| {
        let sky = s.borrow();
        let mut out = Vec::with_capacity(sky.len() * 4);
        for o in sky.iter() {
            out.extend(o.as_ref().and_then(|o| o.over(ms)).unwrap_or([f64::NAN; 4]));
        }
        set_out(out);
        sky.len()
    })
}

/// The path of one satellite over the ground: `n` places from a moment on, `step` ms apart, two numbers each.
#[no_mangle]
pub extern "C" fn sky_path(i: usize, from: f64, step: f64, n: usize) -> usize {
    SKY.with(|s| {
        let sky = s.borrow();
        let Some(Some(o)) = sky.get(i) else { return 0 };
        let out: Vec<f64> = (0..n.min(2000)).filter_map(|k| o.over(from + step * k as f64)).flat_map(|p| [p[0], p[1]]).collect();
        set_out(out) / 2
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The published test case of Spacetrack Report No. 3 (satellite 88888) with the results of the 2006 revision, km.
    #[test]
    fn agrees_with_the_published_test_case() {
        let o = Orbit::new(&[0.0, 16.058_245_18, 0.008_673_1, 72.8435, 115.9689, 52.6988, 110.5714, 0.66816e-4]).unwrap();
        for (t, want) in [(0.0, [2328.969_752_62, -5995.220_513_38, 1719.972_971_92]), (360.0, [2456.107_065_33, -6071.938_555_03, 1222.897_685_54]), (1440.0, [2742.553_988_32, -6079.670_091_23, -326.390_126_49])] {
            let (got, speed) = o.at(t).unwrap();
            for k in 0..3 {
                assert!((got[k] - want[k]).abs() < 1e-4, "at {t}: {got:?}, not {want:?}");
            }
            assert!((7.0..8.2).contains(&speed));
        }
    }

    /// Where wheretheiss.at saw the station eleven hours after its orbit was published.
    #[test]
    fn finds_the_space_station_where_others_see_it() {
        let o = Orbit::new(&[1_798_690_986_121.536, 15.500_745_16, 0.000_640_33, 51.6328, 45.0254, 186.8242, 173.2661, 0.142_316_28e-3]).unwrap();
        let [lon, lat, height, speed] = o.over(1_798_731_369_000.0).unwrap();
        assert!((lon - 158.507).abs() < 0.1 && (lat - 51.788).abs() < 0.05, "{lon} {lat}");
        assert!((height - 423.2).abs() < 5.0 && (speed - 7.663).abs() < 0.02, "{height} {speed}");
    }

    #[test]
    fn a_satellite_over_the_equator_stays_over_one_place() {
        let start = 1_798_675_200_000.0;
        let o = Orbit::new(&[start, 1.002_737_91, 0.0001, 0.02, 80.0, 30.0, 10.0, 0.0]).unwrap();
        let (a, b) = (o.over(start).unwrap(), o.over(start + 6.0 * 3_600_000.0).unwrap());
        assert!((a[0] - b[0]).abs() < 0.2 && a[1].abs() < 0.2, "{a:?} {b:?}");
        assert!((a[2] - 35_786.0).abs() < 60.0, "{a:?}");
    }

    #[test]
    fn nonsense_is_no_orbit() {
        assert!(Orbit::new(&[0.0, 0.0, 0.1, 1.0, 1.0, 1.0, 1.0, 0.0]).is_none());
        assert!(Orbit::new(&[0.0, 15.0, 1.4, 1.0, 1.0, 1.0, 1.0, 0.0]).is_none());
    }
}
