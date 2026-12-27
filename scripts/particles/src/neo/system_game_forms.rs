//! Neo system, media, shopping and game companion forms.
//!
//! Each icon is drawn by lanes of grains that stream along its silhouette, so the flow is the
//! sculpture. A lane is an evenly seated train of grains, and each grain rides its lane a whole
//! number of times per loop, which keeps the seam clean. Every function takes the loop phase
//! `u` in `[0, 1)` and returns exactly `COUNT` unlit grains with sparks already seated.

use std::f64::consts::PI;
use std::sync::OnceLock;

use super::common::{
    crest, damp_sparks, fit_safe_bounds, mix, seat_sparks, smooth, smoother, spark_tables, RawGrain, RawPose,
    COUNT, EYE, TAU, V,
};

const RAD: f64 = PI / 180.0;
const GOLD: f64 = 0.618_033_988_749_894_9;
/// Default face normal of the work-batch stage, tilted toward the key light.
const FACE: V = V::new(-0.25, 0.42, 0.87);

// ---------------------------------------------------------------- small maths

/// Floor modulo, so negative phases wrap into `[0, m)`.
#[inline]
fn pmod(a: f64, m: f64) -> f64 {
    a.rem_euclid(m)
}

/// Unit vector, divided by a length that never drops below `1e-9`.
#[inline]
fn nz(v: V) -> V {
    let l = v.len().max(1e-9);
    V::new(v.x / l, v.y / l, v.z / l)
}

/// Point on the ground plane: `around(x, z, y)` is `(x, y, z)`.
#[inline]
fn around(x: f64, z: f64, y: f64) -> V {
    V::new(x, y, z)
}

#[inline]
fn lerp(a: V, b: V, t: f64) -> V {
    V::new(mix(a.x, b.x, t), mix(a.y, b.y, t), mix(a.z, b.z, t))
}

#[inline]
fn gauss(d: f64, w: f64) -> f64 {
    (-0.5 * (d / w) * (d / w)).exp()
}

/// Zero for a few frames at both ends of a lane, so a grain wraps unseen and leaves no streak.
#[inline]
fn fade(s: f64, a: f64, b: f64) -> f64 {
    smooth(0.01, 0.01 + a, s) * (1.0 - smooth(0.99 - b, 0.99, s))
}

/// Leave rest during `[0, lift]`, then ring back down to rest like a damped spring.
fn settle(u: f64, lift: f64, rate: f64, freq: f64) -> f64 {
    if u < lift {
        return smooth(0.0, lift, u);
    }
    let (t, w) = (u - lift, TAU * freq);
    let ring = (w * t).cos() + rate / w * (w * t).sin();
    (-rate * t).exp() * ring * (1.0 - smooth(0.8, 1.0, u))
}

/// Wrap a lane angle onto the half that faces the viewer.
#[inline]
fn front(th: f64, yaw: f64) -> f64 {
    let reach = 100.0 * RAD;
    let c = PI / 2.0 + yaw;
    c + pmod(th - c + reach, 2.0 * reach) - reach
}

/// Fade to nothing where `front` wraps, just past the silhouette.
#[inline]
fn dusk(th: f64, yaw: f64) -> f64 {
    let reach = 100.0 * RAD;
    1.0 - smooth(reach - 9.0 * RAD, reach - 1.0 * RAD, (th - PI / 2.0 - yaw).abs())
}

/// Lane index and even seat in `[0, 1)` for grain `i` of `n` split over `k` lanes.
#[inline]
fn lanes(n: usize, k: usize, i: usize) -> (usize, f64) {
    let lane = i % k;
    let size = (n - lane + k - 1) / k;
    let seat = ((i / k) as f64 + pmod(lane as f64 * 0.618034, 1.0)) / size as f64;
    (lane, pmod(seat, 1.0))
}

/// Polar radius and facet normal angle of a unit hexagon.
#[inline]
fn hexagon(th: f64, turn: f64) -> (f64, f64) {
    let c = pmod(th - turn, TAU / 6.0) - TAU / 12.0;
    // Flat across the facet, eased at its edges so grains do not pop as they cross.
    ((TAU / 12.0).cos() / c.cos(), th - c * (1.0 - (c / (TAU / 12.0)).powf(6.0)))
}

/// Golden-spiral sphere sample `(pos, nrm)` for grain `i` of `n`.
#[inline]
fn bead(n: usize, i: usize, r: f64, spin: f64) -> (V, V) {
    let fi = i as f64 + 0.5;
    let ph = (1.0 - 2.0 * fi / n as f64).acos();
    let th = PI * (1.0 + 5.0_f64.sqrt()) * fi + spin;
    let nrm = around(ph.sin() * th.cos(), ph.sin() * th.sin(), ph.cos());
    (nrm.scale(r), nrm)
}

/// Ground wave sample `(pos, nrm, phase)`: rings expand from `r0` to `r1` while grains curl around.
#[inline]
fn ripple(n: usize, i: usize, u: f64, rings: usize, r0: f64, r1: f64, y: f64, swirl: f64) -> (V, V, f64) {
    let k = i % rings;
    let ph = pmod(k as f64 / rings as f64 + u, 1.0);
    let a = ((i / rings) as f64 + 0.5) / (n / rings) as f64 * TAU + swirl * ph + k as f64;
    let r = r0 + (r1 - r0) * ph;
    let pos = around(r * a.cos(), r * a.sin(), y + 1.6 * (PI * ph).sin());
    (pos, around(0.5 * a.cos(), 0.5 * a.sin(), 0.85), ph)
}

// ---------------------------------------------------------------- static shuffled values

/// Bit-exact port of the seeded PCG64 shuffle the study used, so every static glint seat matches.
struct Pcg64 {
    state: u128,
    inc: u128,
    spare: Option<u32>,
}

impl Pcg64 {
    const MULT: u128 = 0x2360_ED05_1FC6_5DA4_4385_DF64_9FCC_F645;

    /// Seed from one 32-bit entropy word through the standard seed-sequence hash.
    fn seeded(entropy: u32) -> Self {
        const INIT_A: u32 = 0x43b0_d7e5;
        const MULT_A: u32 = 0x931e_8875;
        const INIT_B: u32 = 0x8b51_f9dd;
        const MULT_B: u32 = 0x58f3_8ded;
        const MIX_L: u32 = 0xca01_f9dd;
        const MIX_R: u32 = 0x4973_f715;
        let mut hc = INIT_A;
        let mut hashmix = |v: u32| {
            let mut v = v ^ hc;
            hc = hc.wrapping_mul(MULT_A);
            v = v.wrapping_mul(hc);
            v ^ (v >> 16)
        };
        let mix32 = |x: u32, y: u32| {
            let r = MIX_L.wrapping_mul(x).wrapping_sub(MIX_R.wrapping_mul(y));
            r ^ (r >> 16)
        };
        let mut pool = [0u32; 4];
        for (i, slot) in pool.iter_mut().enumerate() {
            *slot = hashmix(if i == 0 { entropy } else { 0 });
        }
        for src in 0..4 {
            for dst in 0..4 {
                if src != dst {
                    let h = hashmix(pool[src]);
                    pool[dst] = mix32(pool[dst], h);
                }
            }
        }
        let mut hb = INIT_B;
        let mut words = [0u32; 8];
        for (i, w) in words.iter_mut().enumerate() {
            let mut d = pool[i % 4] ^ hb;
            hb = hb.wrapping_mul(MULT_B);
            d = d.wrapping_mul(hb);
            *w = d ^ (d >> 16);
        }
        let w64 = |k: usize| u64::from(words[2 * k]) | (u64::from(words[2 * k + 1]) << 32);
        let seed = (u128::from(w64(0)) << 64) | u128::from(w64(1));
        let seq = (u128::from(w64(2)) << 64) | u128::from(w64(3));
        let mut rng = Self { state: 0, inc: (seq << 1) | 1, spare: None };
        rng.step();
        rng.state = rng.state.wrapping_add(seed);
        rng.step();
        rng
    }

    #[inline]
    fn step(&mut self) {
        self.state = self.state.wrapping_mul(Self::MULT).wrapping_add(self.inc);
    }

    #[inline]
    fn next64(&mut self) -> u64 {
        self.step();
        let s = self.state;
        ((s >> 64) as u64 ^ s as u64).rotate_right((s >> 122) as u32)
    }

    #[inline]
    fn next32(&mut self) -> u32 {
        if let Some(v) = self.spare.take() {
            return v;
        }
        let v = self.next64();
        self.spare = Some((v >> 32) as u32);
        v as u32
    }

    /// Uniform integer in `[0, max]` by masked rejection.
    fn interval(&mut self, max: u64) -> u64 {
        if max == 0 {
            return 0;
        }
        let mut mask = max;
        for sh in [1, 2, 4, 8, 16, 32] {
            mask |= mask >> sh;
        }
        loop {
            let v = if max <= 0xffff_ffff { u64::from(self.next32()) & mask } else { self.next64() & mask };
            if v <= max {
                return v;
            }
        }
    }
}

/// Static, evenly spread, shuffled values in `(0, 1)`: a seeded permutation of `n` seats.
fn hash01(n: usize, salt: u32) -> Vec<f64> {
    let mut rng = Pcg64::seeded(1000 + salt);
    let mut perm: Vec<usize> = (0..n).collect();
    for i in (1..n).rev() {
        let j = rng.interval(i as u64) as usize;
        perm.swap(i, j);
    }
    perm.iter().map(|&p| (p as f64 + 0.5) / n as f64).collect()
}

/// Static spark priority: a share of the stream glints first, the rest of `where` fills in evenly.
#[inline]
fn glitter(h: f64, share: f64, here: bool) -> f64 {
    if here {
        f64::from(u8::from(h < share)) + 0.5 * h
    } else {
        -1.0
    }
}

/// Work-batch static jitter: a sine hash in `[0, 1)`.
fn hash_sine(n: usize, k: f64) -> Vec<f64> {
    (0..n)
        .map(|i| {
            let x = ((i as f64 + 1.0) * (12.9898 + 7.13 * k)).sin() * 43758.5453;
            x - x.floor()
        })
        .collect()
}

/// Work-batch lanes: lane index and an even phase inside the lane.
#[inline]
fn lanes_work(n: usize, k: usize, i: usize) -> (usize, f64) {
    let lane = i % k;
    let per = (n - lane + k - 1) / k;
    (lane, pmod(((i / k) as f64 + 0.5) / per as f64 + lane as f64 * GOLD, 1.0))
}

/// Ease with an early rush and a long settle. Speed is zero at both ends.
#[inline]
fn glide(a: f64, b: f64, x: f64) -> f64 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    1.0 - (1.0 - t).powf(4.0) * (1.0 + 4.0 * t)
}

/// 0 while open, 1 while locked.
#[inline]
fn clasp(u: f64, a: f64, b: f64, c: f64, d: f64) -> f64 {
    glide(a, b, u) * (1.0 - smoother(c, d, u))
}

/// 0 before `a`, 1 from `b` to `c`, 0 after `d`, on the quintic work-batch ease.
#[inline]
fn hump_work(x: f64, a: f64, b: f64, c: f64, d: f64) -> f64 {
    smoother(a, b, x) * (1.0 - smoother(c, d, x))
}

// ---------------------------------------------------------------- curves

/// Dense Catmull-Rom curve through the control points.
fn spline(ctrl: &[(f64, f64)], m: usize) -> Vec<V> {
    let p: Vec<V> = ctrl.iter().map(|&(x, y)| V::new(x, y, 0.0)).collect();
    let last = p.len() - 1;
    let mut q = Vec::with_capacity(p.len() + 2);
    q.push(p[0].scale(2.0).sub(p[1]));
    q.extend_from_slice(&p);
    q.push(p[last].scale(2.0).sub(p[last - 1]));
    let stop = last as f64 - 1e-9;
    let step = stop / (m - 1) as f64;
    (0..m)
        .map(|k| {
            let x = if k == m - 1 { stop } else { k as f64 * step };
            let (i, t) = (x as usize, x % 1.0);
            let (a, b, c, d) = (q[i], q[i + 1], q[i + 2], q[i + 3]);
            let (t2, t3) = (t * t, t.powf(3.0));
            let f = |a: f64, b: f64, c: f64, d: f64| {
                0.5 * (2.0 * b
                    + (c - a) * t
                    + (2.0 * a - 5.0 * b + 4.0 * c - d) * t2
                    + (3.0 * b - a - 3.0 * c + d) * t3)
            };
            V::new(f(a.x, b.x, c.x, d.x), f(a.y, b.y, c.y, d.y), f(a.z, b.z, c.z, d.z))
        })
        .collect()
}

/// Dense polyline addressed by arc length `s` in `[0, 1]`.
struct Path {
    p: Vec<V>,
    s: Vec<f64>,
}

impl Path {
    fn new(p: Vec<V>) -> Self {
        let mut s = Vec::with_capacity(p.len());
        let mut acc = 0.0;
        s.push(0.0);
        for w in p.windows(2) {
            acc += w[1].sub(w[0]).len();
            s.push(acc);
        }
        for v in s.iter_mut() {
            *v /= acc;
        }
        Self { p, s }
    }

    fn flat(pts: &[(f64, f64)]) -> Self {
        Self::new(pts.iter().map(|&(x, y)| V::new(x, y, 0.0)).collect())
    }

    /// Linear interpolation by arc length, held at both ends.
    fn at(&self, x: f64) -> V {
        let last = self.s.len() - 1;
        if x.is_nan() || x <= self.s[0] {
            return self.p[0];
        }
        if x >= self.s[last] {
            return self.p[last];
        }
        let j = self.s.partition_point(|&v| v <= x) - 1;
        if self.s[j] == x {
            return self.p[j];
        }
        let (x0, x1) = (self.s[j], self.s[j + 1]);
        let (a, b) = (self.p[j], self.p[j + 1]);
        let f = |a: f64, b: f64| (b - a) / (x1 - x0) * (x - x0) + a;
        V::new(f(a.x, b.x), f(a.y, b.y), f(a.z, b.z))
    }

    fn tan(&self, s: f64, e: f64) -> V {
        nz(self.at((s + e).min(1.0)).sub(self.at((s - e).max(0.0))))
    }
}

/// Point and outward normal on a surface of revolution. `prof` is a path of `(radius, y)`.
#[inline]
fn lathe(prof: &Path, s: f64, th: f64, sign: f64) -> (V, V) {
    let q = prof.at(s);
    let t = prof.tan(s, 2e-3).scale(sign);
    let (c, k) = (th.cos(), th.sin());
    (around(q.x * c, q.x * k, q.y), nz(around(t.y * c, t.y * k, -t.x)))
}

// ---------------------------------------------------------------- scene

#[derive(Clone, Copy)]
struct Item {
    p: V,
    n: V,
    rim: f64,
    gain: f64,
    spark: f64,
    cull: f64,
    veil: f64,
}

/// Collects streams, then hides grains behind veils (convex polygons) and behind their own form.
struct Scene {
    items: Vec<Item>,
    veils: Vec<Vec<V>>,
}

impl Scene {
    fn new() -> Self {
        Self { items: Vec::with_capacity(COUNT), veils: Vec::new() }
    }

    fn left(&self) -> usize {
        COUNT - self.items.len()
    }

    #[inline]
    fn add(&mut self, p: V, n: V, rim: f64, gain: f64, spark: f64) {
        self.add_full(p, n, rim, gain, spark, 0.0, 1.0);
    }

    #[inline]
    fn add_cull(&mut self, p: V, n: V, rim: f64, gain: f64, spark: f64, cull: f64) {
        self.add_full(p, n, rim, gain, spark, cull, 1.0);
    }

    #[inline]
    fn add_full(&mut self, p: V, n: V, rim: f64, gain: f64, spark: f64, cull: f64, veil: f64) {
        self.items.push(Item { p, n, rim, gain, spark, cull, veil });
    }

    #[allow(clippy::too_many_arguments)]
    fn finish(self, yaw: f64, pitch: f64, roll: f64, shift: V, ghost: f64, fog: f64, size: f64) -> RawPose {
        debug_assert_eq!(self.items.len(), COUNT);
        let place = |p: V| p.apply_view(yaw, pitch, roll).scale(size).add(shift);
        // Each veil: projected edges `(x, y, dx, dy, length)`, area sign, plane normal and plane offset.
        type Edge = (f64, f64, f64, f64, f64);
        let veils: Vec<(Vec<Edge>, f64, V, f64)> = self
            .veils
            .iter()
            .filter_map(|poly| {
                let qq: Vec<V> = poly.iter().map(|&p| place(p)).collect();
                let q: Vec<(f64, f64)> = qq
                    .iter()
                    .map(|p| {
                        let k = EYE / (EYE - p.z);
                        (p.x * k, p.y * k)
                    })
                    .collect();
                let m = q.len();
                let mut sum = 0.0;
                for i in 0..m {
                    let j = (i + 1) % m;
                    sum += q[i].0 * q[j].1 - q[j].0 * q[i].1;
                }
                let area = 0.5 * sum;
                if area.abs() < 1.0 {
                    return None;
                }
                let edges = (0..m)
                    .filter_map(|e| {
                        let (qx, qy) = q[e];
                        let (dx, dy) = (q[(e + 1) % m].0 - qx, q[(e + 1) % m].1 - qy);
                        let l = dx.hypot(dy);
                        (l > 1e-6).then_some((qx, qy, dx, dy, l))
                    })
                    .collect();
                let n = qq[1].sub(qq[0]).cross(qq[2].sub(qq[0]));
                let c0 = qq[0].sub(V::new(0.0, 0.0, EYE)).dot(n);
                Some((edges, 1.0_f64.copysign(area), n, c0))
            })
            .collect();

        let mut raw = [RawGrain::default(); COUNT];
        let mut prio = [0.0; COUNT];
        for (i, it) in self.items.iter().take(COUNT).enumerate() {
            let p = place(it.p);
            let n = nz(it.n.apply_view(yaw, pitch, roll));
            let toward = nz(V::new(0.0, 0.0, EYE).sub(p));
            let mut gain = it.gain * (1.0 - it.cull * (1.0 - ghost) * (1.0 - smooth(-0.12, 0.22, n.dot(toward))));
            let k = EYE / (EYE - p.z);
            let (sx, sy) = (p.x * k, p.y * k);
            let mut shown = 1.0;
            for (edges, sign, vn, c0) in &veils {
                let mut inside = 1e9_f64;
                for &(qx, qy, dx, dy, l) in edges {
                    inside = inside.min(sign * (dx * (sy - qy) - dy * (sx - qx)) / l);
                    // Clear of this veil: its factor is exactly 1, so the rest cannot change `shown`.
                    if inside <= -0.3 {
                        break;
                    }
                }
                if inside <= -0.3 {
                    continue;
                }
                let mut den = sx * vn.x + sy * vn.y + -EYE * vn.z;
                if den.abs() < 1e-6 {
                    den = 1e-6;
                }
                let depth = EYE - EYE * c0 / den;
                shown *= 1.0 - smooth(-0.3, 0.7, inside) * smooth(1.2, 3.2, depth - p.z);
            }
            gain *= 1.0 - it.veil * (1.0 - ghost) * (1.0 - shown);
            gain *= 1.0 + fog * (p.z / 40.0).clamp(-1.4, 1.0);
            raw[i] = RawGrain::new(p, n, it.rim.clamp(0.0, 1.0), gain.clamp(0.0, 1.45));
            prio[i] = it.spark;
        }
        let mut out = [RawGrain::default(); COUNT];
        seat_sparks(&raw, &prio, &mut out);
        // Spark halos are wide and ivory. Hold them low so streams stay gold and only crests bloom.
        let (sparks, _) = spark_tables();
        for &slot in sparks {
            let g = out[slot].gain;
            out[slot].gain = g * (0.14 + 0.38 * smooth(0.55, 1.15, g));
        }
        fit_safe_bounds(&mut out, 55.5);
        out
    }
}

/// Work-batch stage: one camera, one depth falloff, then flat spark damping.
struct Stage {
    items: Vec<(V, V, f64, f64, f64)>,
}

impl Stage {
    fn new() -> Self {
        Self { items: Vec::with_capacity(COUNT) }
    }

    fn left(&self) -> usize {
        COUNT - self.items.len()
    }

    #[inline]
    fn add(&mut self, p: V, n: V, gain: f64, rim: f64, prio: f64) {
        self.items.push((p, n, gain, rim, prio));
    }

    fn rows(self, yaw: f64, pitch: f64, depth: f64, size: f64) -> RawPose {
        debug_assert_eq!(self.items.len(), COUNT);
        let jitter = hash_sine(COUNT, 9.0);
        let mut raw = [RawGrain::default(); COUNT];
        let mut prio = [0.0; COUNT];
        for (i, &(p, n, gain, rim, pr)) in self.items.iter().take(COUNT).enumerate() {
            let p = p.scale(size).apply_view(yaw, pitch, 0.0);
            let n = nz(nz(n).apply_view(yaw, pitch, 0.0));
            let gain = gain * (1.0 + p.z / depth).clamp(0.42, 1.22);
            raw[i] = RawGrain::new(p, n, rim.clamp(0.0, 1.0), gain.clamp(0.0, 1.4));
            prio[i] = pr + 1e-4 * jitter[i];
        }
        let mut out = [RawGrain::default(); COUNT];
        seat_sparks(&raw, &prio, &mut out);
        // The shader's halo would bead a fine lane.
        damp_sparks(&mut out, 0.26);
        fit_safe_bounds(&mut out, 55.5);
        out
    }
}

/// One thin ring that leaves on the click, fades as it grows, and comes home in the dark.
#[allow(clippy::too_many_arguments)]
fn shock(st: &mut Stage, n: usize, centre: V, u: f64, at: f64, r0: f64, r1: f64, yaw: f64, pitch: f64, gain: f64) {
    let span = 0.27;
    let grow = glide(at, at + span, u) * (1.0 - smoother(0.80, 0.97, u));
    let vis = smoother(at - 0.03, at + 0.01, u) * (1.0 - smoother(at + 0.08, at + span, u));
    let r = r0 + (r1 - r0) * grow;
    for i in 0..n {
        let (_, b) = lanes_work(n, 1, i);
        let a = TAU * (b + u);
        let d = V::new(a.cos(), a.sin(), 0.0).rot_x(-pitch).rot_y(-yaw);
        st.add(centre.add(d.scale(r)), d.add(FACE.scale(0.4)), gain * vis, 0.6, 0.0);
    }
}

// ---------------------------------------------------------------- 1 settings

const SET_MERIDIAN: f64 = 52.0 * RAD;
/// Radius, z, half width, lanes, grains, swing in degrees, direction.
const SET_ARCS: [(f64, f64, f64, usize, usize, f64, f64); 3] = [
    (39.5, -5.0, 3.2, 5, 620, 100.0, 1.0),
    (27.0, 1.0, 2.7, 4, 390, 85.0, -1.0),
    (15.0, 7.0, 2.2, 3, 200, 70.0, 1.0),
];

/// Three circular currents counter-glide, ring, and settle their heads onto one meridian.
pub fn settings(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let mut miss = 0.0;
    for (j, &(r0, z, hw, k, n, swing, way)) in SET_ARCS.iter().enumerate() {
        let jf = j as f64;
        let e = settle(pmod(u - 0.03 * jf, 1.0), 0.30, 9.5, 2.8);
        miss += e.abs() / 3.0;
        let head = SET_MERIDIAN + way * swing * RAD * e;
        let h = hash01(n, j as u32);
        for i in 0..n {
            let (lane, seat) = lanes(n, k, i);
            let s = pmod(seat + u, 1.0);
            let w = 2.0 * lane as f64 / (k - 1) as f64 - 1.0;
            let a = head - way * (1.0 - s) * 292.0 * RAD;
            // The ribbon rolls as it travels.
            let twist = 0.55 * (TAU * (1.5 * s - u) + jf).sin();
            let r = r0 + hw * w * twist.cos();
            let pos = V::new(r * a.cos(), r * a.sin(), z + hw * w * twist.sin());
            let out = 0.45 * w - twist.sin();
            let nrm = V::new(out * a.cos(), out * a.sin(), twist.cos());
            let edge = w.abs() > 0.9;
            let g = fade(s, 0.14, 0.03) * (0.50 + 0.40 * s.powf(1.6) + 0.28 * crest(s, 2.0 * u + 0.3 * jf, 0.06));
            sc.add(pos, nrm, 0.35 + 0.4 * w.abs(), g * if edge { 1.0 } else { 0.72 }, glitter(h[i], 0.10, !edge));
        }
        // The set point: a small vortex that the current pours into.
        let at = V::new(r0 * head.cos(), r0 * head.sin(), z + 2.0);
        for i in 0..66 {
            let (p, nn) = bead(66, i, 3.9 - 0.3 * jf, way * TAU * u);
            sc.add_cull(p.add(at), nn, 0.6, 1.0, -1.0, 0.9);
        }
    }

    // Vernier meridian: light runs outward along it and brightens as the heads lock.
    let m = 100;
    let h = hash01(m, 40);
    let (c, k) = (SET_MERIDIAN.cos(), SET_MERIDIAN.sin());
    let lock = 0.30 + 0.85 * (1.0 - (miss * 1.6).min(1.0));
    for i in 0..m {
        let (lane, seat) = lanes(m, 2, i);
        let s = pmod(seat + u, 1.0);
        let r = 6.0 + 40.0 * s;
        let off = (lane as f64 - 0.5) * 1.1;
        let pos = V::new(r * c - off * k, r * k + off * c, 10.0 - 16.0 * s);
        sc.add(pos, V::new(0.0, 0.3, 1.0), 0.6, fade(s, 0.1, 0.12) * lock, glitter(h[i], 0.1, true));
    }

    // Vernier scale: 44 graduations of light that swing with the outer current and settle with it.
    let n = sc.left();
    let swing = 0.9 * settle(u, 0.30, 9.5, 2.8);
    for i in 0..n {
        let (tick, seat) = lanes(n, 44, i);
        let s = pmod(seat + u, 1.0);
        let major = tick % 4 == 0;
        let a = SET_MERIDIAN + TAU * tick as f64 / 44.0 + swing;
        let r = 46.0 + if major { 5.2 } else { 2.8 } * s;
        let g = if major { 1.05 } else { 0.62 } * fade(s, 0.12, 0.12);
        sc.add(V::new(r * a.cos(), r * a.sin(), -6.0), V::new(0.0, 0.0, 1.0), 0.6, g, -1.0);
    }
    sc.finish(-24.0 * RAD, 22.0 * RAD, 0.0, V::default(), 0.07, 0.3, 0.94)
}

// ---------------------------------------------------------------- 2 build

/// A forge vortex climbs three axes and weaves a monolith one course at a time.
pub fn build(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let (hh, b0, t0) = (21.5, -24.0, 24.0);
    // The level rises, holds complete, then pours back into the forge.
    let level = 0.40 + 0.60 * (smooth(0.02, 0.50, u) * (1.0 - smooth(0.76, 1.0, u)));
    let top = mix(b0, t0, level);
    let done = gauss(u - 0.56, 0.05);

    // Courses: threads cross the two visible faces, alternate courses in opposite directions.
    let (kk, n) = (11, 770);
    let h = hash01(n, 1);
    let sp = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, kk, i);
        let f = lane as f64 / (kk - 1) as f64;
        let s = pmod(seat + u, 1.0);
        let q = if lane % 2 == 0 { s } else { 1.0 - s } * 2.0;
        let left = q < 1.0;
        let y = mix(b0, t0, f);
        let lat = V::new(
            if left { mix(-hh, hh, q) } else { hh },
            y,
            if left { hh } else { mix(hh, -hh, q - 1.0) },
        );
        let ln = if left { V::new(0.0, 0.1, 1.0) } else { V::new(1.0, 0.1, 0.0) };
        let held = smooth(-0.34, 0.03, level - f * 0.98 + 0.02);
        // Grains of courses that are not laid yet wait in the turning forge.
        let a = TAU * (seat + u) + lane as f64;
        let r = 25.0 + 13.0 * h[i].sqrt();
        let pool = around(
            r * a.cos(),
            r * a.sin(),
            b0 - 5.0 + 5.0 * (h[i] - 0.5) + 1.8 * (2.0 * a - TAU * u).sin(),
        );
        let mut pos = lerp(pool, lat, held);
        pos.y += 6.0 * (PI * held).sin();
        let fr = gauss(level - f, 0.07) * (1.0 - smooth(0.94, 1.0, level));
        let wave = gauss(f - (u - 0.50) / 0.12, 0.16);
        let g = fade(s, 0.03, 0.03) * (mix(0.42, 0.62, held) + 0.40 * fr * held + 0.55 * done * wave);
        let nrm = lerp(V::new(0.0, 1.0, 0.2), ln, held);
        sc.add(pos, nrm, 0.25 + 0.3 * fr, g, glitter(sp[i], 0.08, true));
    }

    // Three flow axes: braided risers on the visible corners.
    let n = 306;
    let corners = [(-hh, hh), (hh, hh), (hh, -hh)];
    for i in 0..n {
        let (lane, seat) = lanes(n, 9, i);
        let s = pmod(seat + u, 1.0);
        let c = corners[lane % 3];
        let ph = TAU * (lane / 3) as f64 / 3.0 + 5.0 * s;
        let pos = around(c.0 + 0.75 * ph.cos(), c.1 + 0.75 * ph.sin(), mix(b0, top, s));
        let g = fade(s, 0.03, 0.02) * (0.80 + 0.30 * crest(s, 2.0 * u, 0.1));
        sc.add(pos, around(c.0, c.1, 6.0), 0.85, g, -1.0);
    }

    // Working face: square currents that keep winding on top of whatever is finished.
    let n = 390;
    let rings = [1.0, 0.985, 0.72, 0.46, 0.20];
    let keeps = [1.0, 1.0, 0.95, 0.7, 0.34];
    let hk = hash01(n, 9);
    let sp = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, 5, i);
        let ring = rings[lane];
        let e = pmod(seat + if lane % 2 == 0 { u } else { -u }, 1.0) * 4.0;
        let side = (e as usize) % 4;
        let t = 2.0 * (e % 1.0) - 1.0;
        let (x, z) = match side {
            0 => (t, 1.0),
            1 => (1.0, -t),
            2 => (-t, -1.0),
            _ => (-1.0, t),
        };
        let keep = f64::from(u8::from(hk[i] < keeps[lane]));
        let g = if lane < 2 { 0.88 } else { 0.66 * keep } + 0.3 * done * keep;
        sc.add(
            around(x * hh * ring, z * hh * ring, top + 0.2),
            around(0.25 * x, 0.25 * z, 1.0),
            0.7,
            g,
            glitter(sp[i], 0.05, lane > 1),
        );
    }

    // The forge itself: a turning pool with three arms that feed the axes.
    let n = sc.left();
    let h3 = hash01(n, 3);
    let sp = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, 3, i);
        let s = pmod(seat + u, 1.0);
        let a = TAU * lane as f64 / 3.0 + 4.2 * s + 0.35 * (h3[i] - 0.5);
        let r = mix(43.0, 24.0, s);
        sc.add(
            around(r * a.cos(), r * a.sin(), b0 - 7.0 + 4.0 * s),
            V::new(0.1, 1.0, 0.3),
            0.3,
            0.85 * fade(s, 0.25, 0.10),
            glitter(sp[i], 0.04, true),
        );
    }
    sc.veils.push(vec![V::new(-hh, b0, hh), V::new(hh, b0, hh), V::new(hh, top, hh), V::new(-hh, top, hh)]);
    sc.veils.push(vec![V::new(hh, b0, hh), V::new(hh, b0, -hh), V::new(hh, top, -hh), V::new(hh, top, hh)]);
    sc.veils.push(vec![V::new(-hh, top, hh), V::new(hh, top, hh), V::new(hh, top, -hh), V::new(-hh, top, -hh)]);
    sc.finish(-45.0 * RAD, 29.0 * RAD, 0.0, V::new(0.0, 3.0, 0.0), 0.05, 0.3, 1.0)
}

// ---------------------------------------------------------------- 3 windows

const PANE_W: f64 = 20.5;
const PANE_H: f64 = 17.0;
const RING_X: f64 = 26.0;
const RING_Z: f64 = 27.0;

/// Rounded pane outline as one closed path, starting mid top edge.
fn pane_frame() -> &'static Path {
    static FRAME: OnceLock<Path> = OnceLock::new();
    FRAME.get_or_init(|| {
        let (w, h, r) = (PANE_W, PANE_H, 3.2);
        let mut pts = vec![V::new(0.0, h, 0.0)];
        for (cx, cy, a0) in [(w - r, h - r, 90.0), (w - r, -h + r, 0.0), (-w + r, -h + r, -90.0), (-w + r, h - r, -180.0)] {
            for k in 0..10 {
                let t = (a0 - if k == 9 { 90.0 } else { k as f64 * 10.0 }) * RAD;
                pts.push(V::new(cx + r * t.cos(), cy + r * t.sin(), 0.0));
            }
        }
        pts.push(V::new(0.0, h, 0.0));
        Path::new(pts)
    })
}

/// Three dust curtains ride a wide carousel. Each clears the others before it turns back.
pub fn windows(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let (w, h) = (PANE_W, PANE_H);
    let frame = pane_frame();
    let x = pmod(u, 1.0) * 3.0 % 1.0;
    let seat = gauss(x - 0.55, 0.09);
    // All three panes share one eased clock, so they stay a third apart.
    let clock = pmod(u, 1.0) * 3.0;
    let step = clock.floor() + glide(0.06, 0.78, clock % 1.0);
    for j in 0..3 {
        let jf = j as f64;
        // 0 is centre stage, then left, back, right.
        let a = TAU * (step + jf) / 3.0;
        let at = V::new(-RING_X * a.sin(), -10.0 * a.cos(), RING_Z * a.cos());
        let n = [598, 597, 597][j];
        let near = 0.5 + 0.5 * a.cos();
        let focus = smoother(0.45, 1.0, near);
        let level = 0.40 + 0.18 * near + 0.28 * focus;

        let place = |p: V, nn: V| {
            let ph = TAU * (p.x / 46.0 + p.y / 60.0 - u) + jf;
            let mut p = p;
            p.z += 1.2 * ph.sin() * (1.0 - 0.7 * focus);
            let slope = -0.30 * ph.cos();
            (p.add(at), nz(nn.add(V::new(slope, 0.5 * slope, 0.0))))
        };

        let (nf, nb) = (250, 74);
        for i in 0..nf {
            let (_, s) = lanes(nf, 1, i);
            let s = pmod(s + u, 1.0);
            let p = frame.at(s);
            let (p, nn) = place(p, V::new(p.x / w * 0.4, p.y / h * 0.6, 0.8));
            sc.add(p, nn, 0.8, level + focus * (0.26 * crest(s, 2.0 * u, 0.05) + 0.24 * seat), -1.0);
        }

        // Title current.
        for i in 0..nb {
            let (lane, s) = lanes(nb, 2, i);
            let s = pmod(s + u, 1.0);
            let (p, nn) = place(V::new(-w + 2.0 * w * s, h - 5.8 - 0.7 * lane as f64, 0.0), V::new(0.0, 0.5, 1.0));
            sc.add(p, nn, 0.7, level * 0.95 * fade(s, 0.03, 0.03), -1.0);
        }

        // Rows of different lengths, like content.
        let m = n - nf - nb;
        let hg = hash01(m, j as u32);
        for i in 0..m {
            let (lane, s) = lanes(m, 6, i);
            let s = pmod(s + u, 1.0);
            let reach = [0.92, 0.60, 0.80, 0.44, 0.88, 0.66][(lane + 2 * j) % 6];
            let (p, nn) = place(
                V::new(-w + 4.0 + (2.0 * w - 8.0) * s, h - 10.2 - 3.9 * lane as f64, 0.0),
                V::new(0.0, 0.15, 1.0),
            );
            let g = level * 0.62 * fade(s, 0.06, 0.02) * (1.0 - smooth(reach - 0.12, reach, s));
            sc.add(p, nn, 0.2, g, glitter(hg[i], 0.2, true));
        }
        sc.veils.push(
            [V::new(-w, -h, 0.0), V::new(w, -h, 0.0), V::new(w, h, 0.0), V::new(-w, h, 0.0)]
                .iter()
                .map(|c| c.add(at))
                .collect(),
        );
    }
    sc.finish(15.0 * RAD, 12.0 * RAD, 0.0, V::new(-1.5, 1.0, 0.0), 0.06, 0.30, 1.0)
}

// ---------------------------------------------------------------- 4 screenshot

/// Seven filaments run along the rim, dive inward and wrap the aperture, then hold one breath shut.
pub fn screenshot(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let shut = smooth(0.10, 0.36, u) * (1.0 - smooth(0.62, 0.92, u));
    let flash = gauss(u - 0.38, 0.035);
    let a0 = mix(21.0, 8.5, shut);
    for (j, m) in [98usize, 62, 38].into_iter().enumerate() {
        let n = 7 * m;
        let h = hash01(n, j as u32);
        let w = j as f64 / 2.0;
        let base = [0.95, 0.60, 0.42][j];
        for i in 0..n {
            let (blade, seat) = lanes(n, 7, i);
            let s = pmod(seat + u, 1.0);
            let dive = smooth(0.24, 0.80, s);
            let r = mix(46.0 - 2.4 * w, a0 + 7.0 * w * (1.0 - 0.55 * shut), dive);
            let a = TAU * blade as f64 / 7.0
                + 0.35 * shut
                + 0.86 * smooth(0.0, 0.3, s)
                + (1.25 + 0.55 * shut - 0.20 * w) * dive
                + 3.3 * (s - 0.68).clamp(0.0, 1.0);
            let z = 6.0 * (PI * dive * 0.5).cos() - 9.0 * dive * (1.0 - 0.6 * w);
            let tilt = 0.75 * (PI * dive).sin();
            let nrm = V::new(0.3 * a.cos() - tilt * a.sin(), 0.3 * a.sin() + tilt * a.cos(), 0.8);
            let g = fade(s, 0.05, 0.10) * (base + 0.30 * (1.0 - w) * crest(s, u, 0.10) + 0.2 * flash * dive);
            sc.add(V::new(r * a.cos(), r * a.sin(), z), nrm, 0.7 - 0.5 * w, g, glitter(h[i], 0.10, j > 0));
        }
    }

    // Captured light: a sunflower field that counter-rotates, focuses, then holds.
    let n = sc.left();
    let h = hash01(n, 40);
    for i in 0..n {
        let fi = i as f64 + 0.5;
        let rr = (fi / n as f64).sqrt();
        let a = fi * 2.399963 - TAU * u;
        let r = rr * a0 * 0.80;
        let shimmer = 0.5 + 0.5 * (TAU * (2.0 * rr - 2.0 * u)).sin();
        let pos = V::new(r * a.cos(), r * a.sin(), -7.0 + 7.0 * (1.0 - rr * rr) * (0.5 + shut));
        let g = (0.36 + 0.34 * shimmer) * mix(1.0, 0.62, shut) + 0.45 * flash * (1.0 - rr);
        sc.add(pos, V::new(0.6 * rr * a.cos(), 0.6 * rr * a.sin(), 0.8), 0.2, g, glitter(h[i], 0.35, true));
    }
    sc.finish(-26.0 * RAD, 17.0 * RAD, 0.0, V::default(), 0.07, 0.3, 0.98)
}

// ---------------------------------------------------------------- 5 media

const MED_TIP: V = V::new(10.0, -4.0, 28.0);

/// A play prism of circulating dust pours a fan of light back onto a rippling curtain.
pub fn media(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let (wd, hh, dz) = (25.0, 14.5, 4.0);
    // Across the curtain, and out of the curtain toward the prism.
    let med_a = V::new(0.38_f64.cos(), 0.0, 0.38_f64.sin());
    let med_n = V::new(-(0.38_f64.sin()), 0.0, 0.38_f64.cos());

    // Prism: threads wind around the triangle, stacked through its depth.
    let corner = [MED_TIP, MED_TIP.add(V::new(-wd, -hh, 0.0)), MED_TIP.add(V::new(-wd, hh, 0.0))];
    let mean = V::new(
        (corner[0].x + corner[1].x + corner[2].x) / 3.0,
        (corner[0].y + corner[1].y + corner[2].y) / 3.0,
        (corner[0].z + corner[1].z + corner[2].z) / 3.0,
    );
    let tri = Path::new(vec![corner[0], corner[1], corner[2], corner[0]]);
    let n = 420;
    for i in 0..n {
        let (lane, seat) = lanes(n, 4, i);
        let s = pmod(seat + u, 1.0);
        let mut p = tri.at(s);
        let d = [1.0, 0.86, 0.0, -1.0][lane];
        let mut nn = nz(p.sub(mean)).scale(0.6);
        p.z += d * dz;
        nn.z += 0.8 * d;
        let hot = f64::from(u8::from(d > 0.5));
        let g = [0.92, 0.62, 0.36, 0.45][lane] + 0.25 * crest(s, 2.0 * u, 0.05) * hot;
        sc.add_full(p, nn, if d > 0.5 { 0.85 } else { 0.3 }, g, -1.0, 0.0, 0.0);
    }
    // Face current: every thread runs from the back edge toward the lens tip.
    let n = 270;
    let h = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, 9, i);
        let s = pmod(seat + 2.0 * u, 1.0);
        let v = (2.0 * lane as f64 / 8.0 - 1.0) * 0.84;
        let x = mix(-wd + 1.5, -v.abs() * wd - 1.5, s);
        let g = 0.66 * fade(s, 0.1, 0.10) + 0.40 * crest(s, u, 0.09) * fade(s, 0.08, 0.08);
        sc.add_full(MED_TIP.add(V::new(x, v * hh, dz)), V::new(0.1, 0.25, 1.0), 0.3, g, glitter(h[i], 0.10, true), 0.0, 0.0);
    }
    sc.veils.push(corner.iter().map(|c| c.add(V::new(0.0, 0.0, dz))).collect());

    // Curtain: a standing sheet of falling threads with a wave running through it.
    // `a` runs across the sheet and `b` up it, both in [-1, 1].
    let sheet = |a: f64, b: f64| {
        let ph = TAU * (0.75 * a - u) + 0.9 * b;
        let out = med_n.scale(3.2 * ph.sin());
        let p = V::new(4.0, 2.0, -20.0).add(med_a.scale(43.0 * a)).add(V::new(0.0, 30.0 * b, 0.0)).add(out);
        (p, med_n.sub(med_a.scale(0.9 * ph.cos())))
    };
    let n = 520;
    let h = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, 14, i);
        let s = pmod(seat + u, 1.0);
        let (a, b) = (2.0 * lane as f64 / 13.0 - 1.0, 1.0 - 2.0 * s);
        let (p, nn) = sheet(a, b);
        let edge = a.abs() > 0.95;
        let arrive = gauss(a.hypot(b) - 2.8 * u + 0.7, 0.16);
        let g = fade(s, 0.03, 0.03) * (if edge { 0.85 } else { 0.26 } + 0.40 * arrive);
        sc.add(p, nn, 0.35 + 0.4 * f64::from(u8::from(edge)), g, glitter(h[i], 0.05, !edge));
    }
    let n = 190;
    for i in 0..n {
        let (lane, seat) = lanes(n, 2, i);
        let s = pmod(seat + u, 1.0);
        let way = if lane == 0 { 1.0 } else { -1.0 };
        let (p, _) = sheet(way * (2.0 * s - 1.0), way);
        sc.add(p, V::new(0.0, 0.5, 0.9), 0.7, 0.85 * fade(s, 0.03, 0.03), -1.0);
    }

    // The beam: rays burst from behind the prism, open and accelerate into the sheet.
    let n = sc.left();
    let h = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, 20, i);
        let s = pmod(seat + u, 1.0);
        let th = TAU * (lane as f64 + 0.5) / 20.0;
        let bx = 0.92 / th.cos().abs().max(th.sin().abs());
        let (end, _) = sheet(bx * th.cos(), bx * th.sin());
        let pos = lerp(mean, end, 0.22 + 0.78 * (0.35 * s + 0.65 * s * s));
        let pulse = 0.5 + 0.5 * (TAU * 3.0 * (s - u)).cos();
        sc.add(pos, V::new(-0.4, 0.4, 0.8), 0.5, fade(s, 0.12, 0.05) * (0.28 + 0.60 * pulse), glitter(h[i], 0.10, true));
    }
    sc.finish(-10.0 * RAD, 11.0 * RAD, 0.0, V::default(), 0.06, 0.25, 0.98)
}

// ---------------------------------------------------------------- 6 shopping

const COIN_R: f64 = 22.0;
const COIN_H: f64 = 3.7;

/// Three coins orbit, sweep into a leaning stack that clicks shut coin by coin, then fan out.
pub fn shopping(u: f64) -> RawPose {
    let mut st = Stage::new();
    let beats = [0.27, 0.33, 0.39];
    let shut: [f64; 3] = std::array::from_fn(|j| {
        let jf = j as f64;
        clasp(u, 0.02 + 0.06 * jf, 0.32 + 0.06 * jf, 0.68 + 0.02 * (2.0 - jf), 0.94 + 0.02 * (2.0 - jf))
    });
    let mean = (shut[0] + shut[1] + shut[2]) / 3.0;
    let (pitch, yaw) = (0.92 - 0.38 * mean, -0.18 + 0.04 * (TAU * u).sin());
    let seat = gauss(u - 0.39, 0.035);
    let climb = -26.0 + 52.0 * smoother(0.39, 0.60, u);
    let gleam = hump_work(u, 0.37, 0.41, 0.55, 0.62);

    // Clear height before closing in.
    let rise = smoother(0.01, 0.15, u) * (1.0 - smoother(0.84, 0.99, u));
    let mut coins: Vec<Vec<(V, V, f64, f64, f64)>> = Vec::with_capacity(3);
    let mut seats = [V::default(); 3];
    for j in 0..3 {
        let jf = j as f64;
        let c = shut[j];
        let click = gauss(u - beats[j] + 0.02, 0.025);
        let a0 = TAU * (jf / 3.0 + 0.10 + u);
        let r = 28.0 * (1.0 - c);
        let at = V::new(
            r * a0.cos() + 4.5 * (jf - 1.0) * c,
            13.0 * (jf - 1.0) * (0.45 + 0.55 * rise),
            r * a0.sin(),
        );
        let mut parts: Vec<(V, V, f64, f64, f64)> = Vec::with_capacity(536);

        #[allow(clippy::too_many_arguments)]
        fn lap(parts: &mut Vec<(V, V, f64, f64, f64)>, u: f64, n: usize, rad: f64, hy: f64, lvl: f64, rim: f64, k: usize, gap: f64, nr: f64, ny: f64, way: f64) {
            for i in 0..n {
                let (lane, b) = lanes_work(n, k, i);
                let lf = lane as f64;
                let a = way * TAU * (b + u);
                let d = V::new(a.cos(), 0.0, a.sin());
                let p = d.scale(rad - gap * lf).add(V::new(0.0, hy, 0.0));
                parts.push((p, d.scale(nr).add(V::new(0.0, ny, 0.0)), lvl * (1.0 - 0.35 * lf), rim, 0.0));
            }
        }
        // Raised lip, then foot.
        lap(&mut parts, u, 176, COIN_R, COIN_H, 1.0, 0.8, 2, 1.3, 0.5, 0.8, 1.0);
        lap(&mut parts, u, 92, COIN_R, -COIN_H, 0.62, 0.6, 1, 0.0, 1.0, -0.2, 1.0);
        // Milled edge.
        for i in 0..110 {
            let (lane, b) = lanes_work(110, 2, i);
            let a = TAU * (b + u);
            let d = V::new(a.cos(), 0.0, a.sin());
            let p = d.scale(COIN_R).add(V::new(0.0, 1.3 - 2.6 * lane as f64, 0.0));
            parts.push((p, d, 0.46 + 0.22 * (24.0 * a).sin(), 0.3, 0.3));
        }
        lap(&mut parts, u, 74, 0.70 * COIN_R, COIN_H - 0.6, 0.58, 0.5, 1, 0.0, -0.4, 0.8, -1.0);
        // Struck hexagon.
        for i in 0..84 {
            let (_, b) = lanes_work(84, 1, i);
            let a = TAU * (b + u);
            let (q, _) = hexagon(a, 0.0);
            let p = V::new(a.cos(), 0.0, a.sin()).scale(0.42 * COIN_R * q).add(V::new(0.0, COIN_H + 0.6, 0.0));
            parts.push((p, V::new(0.0, 1.0, 0.2), 0.70, 0.6, 0.0));
        }
        for part in parts.iter_mut() {
            let p = part.0.add(at);
            let sheen = 0.42 * gleam * gauss(p.y + 0.35 * p.x - climb, 5.0);
            part.0 = p;
            part.2 = part.2 * (0.80 + 0.08 * c) + 0.26 * click + sheen + 0.10 * seat;
        }
        coins.push(parts);
        seats[j] = at;
    }

    // A coin hides whatever sits behind it, its own far edge included.
    let eye = V::new(0.0, 0.0, 1.0).rot_x(-pitch).rot_y(-yaw);
    for parts in &coins {
        for &(p, nn, lvl, rim, prio) in parts {
            let mut shown = 1.0_f64;
            for at in &seats {
                for hy in [-COIN_H, 0.0, COIN_H] {
                    let s = (at.y + hy - p.y) / eye.y;
                    let hit = p.add(eye.scale(s)).sub(*at);
                    let inside = 1.0 - smoother(COIN_R - 1.8, COIN_R - 0.3, hit.x.hypot(hit.z));
                    shown = shown.min(1.0 - 0.95 * inside * smoother(0.9, 2.2, s));
                }
            }
            st.add(p, nn, lvl * shown, rim, prio);
        }
    }

    let left = st.left();
    shock(&mut st, left, V::default(), u, 0.39, 27.0, 41.0, yaw, pitch, 0.66);
    st.rows(yaw, pitch, 95.0, 1.0 + 0.20 * mean)
}

// ---------------------------------------------------------------- 7 find_npc

fn npc_prof() -> &'static Path {
    static PROF: OnceLock<Path> = OnceLock::new();
    PROF.get_or_init(|| {
        Path::new(spline(
            &[
                (27.0, -34.0),
                (24.5, -22.0),
                (21.0, -10.0),
                (18.5, 0.0),
                (13.5, 7.0),
                (12.6, 13.0),
                (14.6, 21.0),
                (13.4, 30.0),
                (8.5, 38.0),
                (2.6, 45.0),
                (0.3, 48.0),
            ],
            240,
        ))
    })
}

/// A hooded watcher made only of dust that keeps climbing its own cloak.
pub fn find_npc(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let prof = npc_prof();
    let yaw = -20.0 * RAD;
    let (n, kk) = (1230, 19);
    let h = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, kk, i);
        let s = pmod(seat + u, 1.0);
        let th = front(200.0 * RAD * lane as f64 / kk as f64 + 0.35 * s + 0.06 * (TAU * (s - u)).sin(), yaw);
        // Folds live in the skirt.
        let low = 1.0 - smooth(0.30, 0.62, s);
        let up = smooth(0.62, 1.0, s);
        let fold = 7.0 * th + 1.2 * (TAU * (s - u)).sin();
        let (mut p, nn) = lathe(prof, s, th, 1.0);
        let flare = 1.0 + 0.10 * low * fold.sin();
        p.x *= flare;
        p.z *= flare;
        let nn = nz(nn.sub(around(-th.sin(), th.cos(), 0.0).scale(0.65 * low * fold.cos())));
        // The hood peak leans back and trails like smoke.
        p.x += 1.6 * (TAU * u).sin() * (up * up);
        p.z += -7.0 * (up * up) + 3.0 * gauss(s - 0.72, 0.10);
        // The face stays empty. Streams part around it.
        let d = (p.x / 8.6).hypot((p.y - 20.5) / 11.0);
        let parted = if p.z > 0.0 { smooth(0.98, 1.08, d) } else { 1.0 };
        let ridge = 0.5 + 0.5 * fold.sin();
        let g = mix(0.66, 0.34 + 0.58 * ridge, low) * mix(1.0, 0.45, smooth(0.88, 1.0, s)) + 0.22 * crest(s, u, 0.07);
        sc.add_cull(
            p,
            nn,
            0.30 + 0.3 * ridge * low,
            g * parted * dusk(th, yaw) * fade(s, 0.05, 0.04),
            glitter(h[i], 0.08, true),
            1.0,
        );
    }

    // Hood lip: twin currents rise from the chin and meet at the brow.
    let n = 170;
    for i in 0..n {
        let (lane, seat) = lanes(n, 4, i);
        let s = pmod(seat + u, 1.0);
        let sign = if lane % 2 == 0 { 1.0 } else { -1.0 };
        let a = -PI / 2.0 + sign * PI * s;
        let k = 1.0 + 0.09 * (lane / 2) as f64;
        let (x, y) = (8.5 * k * a.cos(), 11.0 * k * a.sin());
        let z = (16.5_f64.powf(2.0) - x * x - (0.72 * (y + 2.5)) * (0.72 * (y + 2.5))).max(4.0).sqrt() + 0.6;
        let g = fade(s, 0.03, 0.03) * if lane < 2 { 0.80 } else { 0.45 };
        sc.add(V::new(x, 20.5 + y, z), V::new(0.5 * a.cos(), 0.5 * a.sin(), 0.8), 0.85, g, -1.0);
    }

    // Eyes: two small turning embers.
    let blink = 1.0 - 0.9 * gauss(u - 0.62, 0.018);
    for sg in [-1.0, 1.0] {
        for i in 0..16 {
            let (q, _) = bead(16, i, 1.2, TAU * u * sg);
            let p = V::new(q.x * 1.15, q.y * 0.75, q.z * 0.6).add(V::new(3.9 * sg, 21.5, 13.0));
            sc.add_full(p, V::new(0.0, 0.0, 1.0), 0.7, 0.85 * blink, -1.0, 0.0, 0.0);
        }
    }

    // Locator: a radar arc with a comet tail, plus the faint counter-orbit it reads.
    let n = 226;
    for i in 0..n {
        let (lane, seat) = lanes(n, 3, i);
        let a = TAU * u - 2.5 * seat;
        let r = 38.5 + 2.2 * (lane as f64 - 1.0);
        sc.add(
            around(r * a.cos(), r * a.sin(), -36.0),
            around(a.cos(), a.sin(), 1.2),
            0.6,
            1.05 * (1.0 - seat).powf(1.3),
            -1.0,
        );
    }
    let n = sc.left();
    for i in 0..n {
        let a = TAU * (i as f64 / n as f64 - u);
        sc.add(around(38.5 * a.cos(), 38.5 * a.sin(), -36.0), V::new(0.0, 1.0, 0.3), 0.3, 0.30, -1.0);
    }
    sc.veils.push(vec![
        V::new(-21.0, -34.0, 0.0),
        V::new(21.0, -34.0, 0.0),
        V::new(15.0, 6.0, 0.0),
        V::new(-15.0, 6.0, 0.0),
    ]);
    sc.finish(yaw, 14.0 * RAD, 0.0, V::new(0.0, -4.0, 0.0), 0.0, 0.3, 0.98)
}

// ---------------------------------------------------------------- 8 find_quest

fn quest_paths() -> &'static (Path, Path) {
    static PATHS: OnceLock<(Path, Path)> = OnceLock::new();
    PATHS.get_or_init(|| {
        (
            Path::flat(&[(4.4, -9.0), (5.6, -8.6), (13.2, 38.0), (9.0, 44.5), (0.3, 46.5)]),
            Path::flat(&[(0.2, 9.5), (8.2, 0.0), (0.2, -9.5)]),
        )
    })
}

/// Braided fire climbs a faceted exclamation over a spinning diamond.
pub fn find_quest(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let (prof, core) = quest_paths();
    let spin = 0.5 * (TAU * u).sin();
    let yaw = 18.0 * RAD;

    // Two braids of helical currents, one each way. Facets flash as the threads cross them.
    let n = 760;
    let h = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, 12, i);
        let s = pmod(seat + u, 1.0);
        let way = if lane % 2 == 0 { 1.0 } else { -1.0 };
        let th = front(
            200.0 * RAD * (lane / 2) as f64 / 6.0 + way * (2.2 * s + 0.2 * (TAU * (s - u)).sin()),
            yaw,
        );
        let (k, na) = hexagon(th, spin);
        let (q, t) = (prof.at(s), prof.tan(s, 4e-3));
        let p = around(q.x * k * th.cos(), q.x * k * th.sin(), q.y);
        let crown = mix(1.0, 0.5, smooth(0.86, 1.0, s));
        let g = dusk(th, yaw)
            * fade(s, 0.03, 0.05)
            * (if way > 0.0 { 0.74 } else { 0.44 } + 0.30 * crest(s, u, 0.09))
            * crown;
        sc.add_cull(p, around(t.y * na.cos(), t.y * na.sin(), -t.x), 0.25, g, glitter(h[i], 0.12, true), 1.0);
    }
    // Six facet edges stream straight up and hold the outline.
    let n = 390;
    for i in 0..n {
        let (lane, seat) = lanes(n, 6, i);
        let s = pmod(seat + u, 1.0);
        let q = prof.at(s);
        let a = spin + TAU * lane as f64 / 6.0;
        let crown = mix(1.0, 0.42, smooth(0.84, 0.95, s));
        let g = fade(s, 0.02, 0.06) * (0.80 + 0.2 * crest(s, u, 0.08)) * crown;
        sc.add_cull(around(q.x * a.cos(), q.x * a.sin(), q.y), around(a.cos(), a.sin(), 0.25), 0.9, g, -1.0, 1.0);
    }
    // Shoulder girdle.
    let n = 96;
    for i in 0..n {
        let a = TAU * ((i as f64 + 0.5) / n as f64 + u);
        let (k, na) = hexagon(a, spin);
        sc.add_cull(
            around(13.2 * k * a.cos(), 13.2 * k * a.sin(), 38.0),
            around(na.cos(), na.sin(), 0.9),
            0.8,
            0.70,
            -1.0,
            1.0,
        );
    }

    // Diamond core: currents pour down its edges while it spins.
    let n = 216;
    for i in 0..n {
        let (lane, seat) = lanes(n, 12, i);
        let s = pmod(seat + u, 1.0);
        let a = TAU * lane as f64 / 12.0;
        let q = core.at(s);
        let r = q.x * 1.18 * (TAU / 8.0).cos() / (pmod(a, TAU / 4.0) - TAU / 8.0).cos();
        let th = a - TAU * u;
        let main = lane % 3 == 0;
        sc.add_cull(
            around(r * th.cos(), r * th.sin(), q.y - 21.5),
            around(th.cos(), th.sin(), (q.y / 3.0).clamp(-1.0, 1.0) * 0.7),
            if main { 0.9 } else { 0.3 },
            if main { 1.0 } else { 0.62 } * fade(s, 0.03, 0.03),
            -1.0,
            1.0,
        );
    }

    // Beacon rings spread along the ground and lift a little dust.
    for i in 0..252 {
        let (p, nn, ph) = ripple(252, i, u, 3, 7.0, 35.0, -40.0, 1.2);
        sc.add(p, nn, 0.6, 0.90 * fade(ph, 0.15, 0.35), -1.0);
    }
    let n = sc.left();
    let (h2, h3, h4) = (hash01(n, 2), hash01(n, 3), hash01(n, 4));
    for i in 0..n {
        let t = pmod(h2[i] + u, 1.0);
        let a = TAU * h3[i] + 2.2 * t;
        let r = 19.0 + 11.0 * (1.0 - t) * h4[i];
        let sn = (PI * t).sin();
        sc.add(around(r * a.cos(), r * a.sin(), mix(-38.0, 26.0, t)), V::new(0.0, 0.4, 0.8), 0.3, 0.80 * (sn * sn), -1.0);
    }
    sc.finish(yaw, 17.0 * RAD, 0.0, V::new(0.0, -1.5, 0.0), 0.0, 0.3, 1.0)
}

// ---------------------------------------------------------------- 9 find_item

fn item_cut() -> &'static Path {
    static CUT: OnceLock<Path> = OnceLock::new();
    CUT.get_or_init(|| Path::flat(&[(4.6, 5.0), (8.6, 0.8), (0.2, -9.0)]))
}

/// A vault of petals parts and a fountain of loot pours up around the find.
pub fn find_item(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let op = 0.5 - 0.5 * (TAU * (u - 0.08)).cos();
    let lip = 5.0 * op;
    let prof = Path::new(spline(
        &[
            (11.0, -44.0),
            (4.2, -39.0),
            (4.6, -34.0),
            (15.0, -28.0),
            (25.0, -17.0),
            (28.0 + 0.4 * lip, -4.0),
            (30.0 + lip, 7.0),
            (35.0 + 1.3 * lip, 14.0 - 0.4 * lip),
        ],
        240,
    ));
    // Petals: threads climb from the foot, spread to the petal's edges and meet again at its tip.
    let (kk, jj, n) = (9usize, 5usize, 1035);
    let h = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, kk * jj, i);
        let petal = lane / jj;
        let w = (lane % jj) as f64 / (jj - 1) as f64 * 2.0 - 1.0;
        let s = pmod(seat + u, 1.0);
        let open = (PI * ((s - 0.16) / 0.84).clamp(0.0, 1.0).powf(0.85)).sin().powf(0.75);
        let half = PI / kk as f64 * (0.93 * open).max(0.5 * (1.0 - s / 0.18));
        let th = TAU * (petal as f64 + 0.5) / kk as f64 + w * half + 0.3 * (TAU * u).sin();
        let (p, nn) = lathe(&prof, s, th, 1.0);
        let rim = w.abs() > 0.9;
        let nn = nn.add(around(-th.sin(), th.cos(), 0.0).scale(0.55 * w));
        let g = if rim {
            0.88
        } else if w == 0.0 {
            0.62
        } else {
            0.42
        } + 0.35 * crest(s, u, 0.08);
        sc.add_cull(
            p,
            nz(nn),
            if rim { 0.85 } else { 0.25 },
            g * fade(s, 0.03, 0.04),
            glitter(h[i], 0.05, !rim),
            0.86,
        );
    }

    // Fountain: ballistic arcs leave the heart fast, hang at the crown and fall back to the rim.
    let n = 560;
    let h = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, 16, i);
        let t = pmod(seat + u, 1.0);
        let peak = [42.0, 50.0][lane % 2] - 1.5 * op;
        let y0 = if t < 0.5 { -14.0 } else { 0.0 };
        let y = y0 + (peak - y0) * (1.0 - (2.0 * t - 1.0) * (2.0 * t - 1.0));
        let r = 1.5 + [31.0, 17.0][lane % 2] * t;
        let th = TAU * lane as f64 / 16.0 + 1.5 * t + 0.2 * (TAU * (t - u)).sin();
        let g = fade(t, 0.10, 0.14) * (0.60 + 0.35 * crest(t, 2.0 * u, 0.09)) * (1.0 - 0.35 * gauss(t - 0.5, 0.12));
        sc.add(
            around(r * th.cos(), r * th.sin(), y),
            around(0.6 * th.cos(), 0.6 * th.sin() + 0.5, 0.4),
            0.35,
            g,
            glitter(h[i], 0.15, true),
        );
    }

    // The find: a cut gem, drawn by light that runs down its facets and around its girdle.
    let cut = item_cut();
    let n = sc.left();
    let turn = TAU * u;
    let bob = 20.0 + 1.5 * (TAU * u).sin();
    for i in 0..n {
        let (lane, seat) = lanes(n, 7, i);
        let s = pmod(seat + u, 1.0);
        let belt = lane == 6;
        let a = turn + if belt { TAU * s } else { TAU * lane as f64 / 6.0 };
        let q = cut.at(s);
        let r = if belt { 8.6 * hexagon(a, turn).0 } else { q.x };
        let y = if belt { 0.8 } else { q.y } + bob;
        sc.add_cull(
            around(r * a.cos(), r * a.sin(), y),
            around(a.cos(), a.sin(), 0.2),
            0.9,
            1.05 * if belt { 1.0 } else { fade(s, 0.04, 0.04) },
            -1.0,
            0.8,
        );
    }
    sc.finish(12.0 * RAD, 20.0 * RAD, 0.0, V::new(0.0, -1.0, 0.0), 0.16, 0.3, 0.93)
}

// ---------------------------------------------------------------- 10 find_upgrades

/// A river of molten gold runs hilt to tip and forges the blade it draws.
pub fn find_upgrades(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let (y0, y1, hw) = (-17.0, 50.0, 7.6);
    let half = |y: f64| {
        let t = (y - y0) / (y1 - y0);
        hw * (1.0 - 0.12 * t) * ((1.0 - t) / 0.26).clamp(0.0, 1.0).powf(0.62)
    };
    let lean = |p: V| p.rot_y(-0.32).rot_z(-43.0 * RAD);
    let at = V::new(-6.5, 5.5, 0.0);

    // Bevels: threads crowd toward the edges and pull together at the tip.
    let (n, kk) = (900, 15);
    let h = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, kk, i);
        let s = pmod(seat + 2.0 * u, 1.0);
        let w = ((2.0 * lane as f64 / (kk - 1) as f64 - 1.0) * PI / 2.0).sin();
        let y = mix(y0, y1, s);
        let hy = half(y);
        let pos = V::new(w * hy, y, 3.4 * (1.0 - w.abs()) * hy / hw);
        let (edge, spine) = (w.abs() > 0.99, w.abs() < 0.02);
        let sign = if w > 0.0 {
            1.0
        } else if w < 0.0 {
            -1.0
        } else {
            0.0
        };
        let nn = V::new(if spine { 0.0 } else { sign } * 0.62, 0.0, 0.78);
        let g = if edge {
            0.98
        } else if spine {
            0.95
        } else {
            0.46
        } + 0.42 * crest(s, u, 0.075);
        let rim = if edge {
            0.9
        } else if spine {
            0.7
        } else {
            0.2
        };
        let gain = g * fade(s, 0.02, 0.01) * mix(0.42, 1.0, (hy / hw).clamp(0.0, 1.0).powf(0.7));
        sc.add(lean(pos).add(at), lean(nn), rim, gain, glitter(h[i], 0.10, !edge));
    }

    // Guard: two currents leave the ricasso and curl over the ends.
    let n = 216;
    for i in 0..n {
        let (lane, seat) = lanes(n, 6, i);
        let s = pmod(seat + 2.0 * u, 1.0);
        let ph = TAU * (lane / 2) as f64 / 3.0 + 5.0 * s;
        let r = 1.9 * (1.0 - 0.6 * s);
        let x = if lane % 2 == 0 { 1.0 } else { -1.0 } * 18.5 * s;
        let pos = V::new(x, y0 - 2.2 + 4.8 * s.powf(2.2) + r * ph.cos(), r * ph.sin() + 1.0);
        sc.add(lean(pos).add(at), lean(V::new(0.0, ph.cos(), ph.sin() + 0.5)), 0.7, 0.85 * fade(s, 0.03, 0.03), -1.0);
    }

    // Grip: metal spirals up the tang from the pommel to feed the blade.
    let n = 200;
    for i in 0..n {
        let (lane, seat) = lanes(n, 4, i);
        let s = pmod(seat + 2.0 * u, 1.0);
        let a = TAU * lane as f64 / 4.0 + 9.0 * s;
        let pos = around(2.5 * a.cos(), 2.5 * a.sin(), mix(-37.0, -20.0, s));
        sc.add_cull(lean(pos).add(at), lean(around(a.cos(), a.sin(), 0.0)), 0.5, 0.86 * fade(s, 0.03, 0.03), -1.0, 1.0);
    }
    for i in 0..70 {
        let (p, nn) = bead(70, i, 4.2, TAU * u);
        sc.add_cull(lean(p.add(V::new(0.0, -39.5, 0.0))).add(at), lean(nn), 0.5, 0.92, -1.0, 1.0);
    }

    // Upgrade chevrons: a rising train. Each one is fed from its wings toward its point.
    let n = 336;
    for i in 0..n {
        let ph = pmod((i % 3) as f64 / 3.0 + u, 1.0);
        let m = i / 3;
        let side = if m % 2 == 0 { 1.0 } else { -1.0 };
        let s = pmod((m / 4) as f64 / 28.0 + 2.0 * u, 1.0);
        let x = 26.5 + side * 11.5 * (1.0 - s) * (0.78 + 0.22 * ph);
        let y = mix(-41.0, -4.0, ph) + 6.5 * s - 1.5 * (m % 4 / 2) as f64;
        sc.add(
            V::new(x, y, 6.0),
            V::new(0.3 * side, 0.6, 0.75),
            0.7,
            fade(ph, 0.16, 0.20) * fade(s, 0.06, 0.01) * (0.60 + 0.40 * ph),
            -1.0,
        );
    }
    // Sparks thrown off the tempering edge.
    let n = sc.left();
    let (h1, h2, h3, h4) = (hash01(n, 1), hash01(n, 2), hash01(n, 3), hash01(n, 4));
    for i in 0..n {
        let t = pmod(h1[i] + u, 1.0);
        let side = if h2[i] < 0.5 { 1.0 } else { -1.0 };
        let y = mix(-8.0, 40.0, h3[i]);
        let pos = V::new(side * (half(y) + 9.0 * t), y + 9.0 * t, 6.0 * (h4[i] - 0.5));
        let sn = (PI * t).sin();
        sc.add(lean(pos).add(at), lean(V::new(0.0, 0.4, 0.8)), 0.3, 0.9 * (sn * sn), -1.0);
    }
    sc.finish(0.0, 10.0 * RAD, 0.0, V::default(), 0.05, 0.3, 0.98)
}

// ---------------------------------------------------------------- 11 find_object

/// Base x, z, lean x deg, lean z deg, radius, shoulder, tip, grains.
const SPIRES: [(f64, f64, f64, f64, f64, f64, f64, usize); 5] = [
    (0.0, -2.0, 0.0, 2.0, 10.2, 54.0, 74.0, 520),
    (-13.0, 3.0, 4.0, 21.0, 7.0, 33.0, 47.0, 290),
    (13.5, 1.0, 2.0, -23.0, 7.4, 37.0, 52.0, 310),
    (-4.5, 14.0, 17.0, 8.0, 5.2, 18.0, 28.0, 170),
    (9.0, 13.0, 15.0, -11.0, 4.6, 14.0, 23.0, 140),
];

/// Light climbs inside a cluster of spires and bends each time it meets a facet.
pub fn find_object(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let base = -37.0;
    let yaw = 14.0 * RAD;
    for (j, &(bx, bz, lx, lz, r0, sh, tip, n)) in SPIRES.iter().enumerate() {
        let jf = j as f64;
        let prof = Path::flat(&[(r0 * 0.80, 0.0), (r0, sh), (0.15, tip)]);
        let turn = 0.35 + jf;
        let lean = |p: V| p.rot_z(lz * RAD).rot_x(lx * RAD);
        let at = V::new(bx, base, bz);
        // The four facet edges nearest the viewer, nearest first.
        let mut near = [0usize, 1, 2, 3, 4, 5];
        let off = |f: usize| {
            (pmod(turn + TAU * f as f64 / 6.0 - PI / 2.0 - 14.0 * RAD + PI, TAU) - PI).abs()
        };
        near.sort_by(|&a, &b| off(a).partial_cmp(&off(b)).unwrap_or(std::cmp::Ordering::Equal));
        let h = hash01(n, j as u32);
        for i in 0..n {
            let (lane, seat) = lanes(n, 16, i);
            // Eight lanes hold the visible edges, eight refract across the facets.
            let ridge = lane < 8;
            let s = pmod(seat + u, 1.0);
            let th = if ridge {
                turn + TAU * near[lane % 4] as f64 / 6.0
            } else {
                front(
                    200.0 * RAD * (lane as f64 - 8.0) / 8.0 + 1.6 * s + 0.12 * (TAU * (2.0 * s - u)).sin(),
                    yaw,
                )
            };
            let (k, na) = if ridge { (1.0, th) } else { hexagon(th, turn) };
            let (q, t) = (prof.at(s), prof.tan(s, 4e-3));
            let p = around(q.x * k * th.cos(), q.x * k * th.sin(), q.y);
            let nn = around(t.y * na.cos(), t.y * na.sin(), -t.x);
            let thin = mix(0.55, 1.0, (q.x / (0.6 * r0)).clamp(0.0, 1.0));
            let g = if ridge { 0.80 } else { 0.54 } * thin + 0.28 * crest(s, u + 0.17 * jf, 0.09);
            sc.add_cull(
                lean(p).add(at),
                lean(nn),
                if ridge { 0.9 } else { 0.2 },
                g * fade(s, 0.20, 0.02),
                glitter(h[i], 0.16, !ridge),
                1.0,
            );
        }
        for f in 0..6 {
            let a = turn + TAU * f as f64 / 6.0;
            let b = turn + TAU * (f + 1) as f64 / 6.0;
            let quad = [
                V::new(r0 * a.cos() * 0.8, 0.0, r0 * a.sin() * 0.8),
                V::new(r0 * b.cos() * 0.8, 0.0, r0 * b.sin() * 0.8),
                V::new(r0 * b.cos() * 1.0, sh, r0 * b.sin() * 1.0),
                V::new(r0 * a.cos() * 1.0, sh, r0 * a.sin() * 1.0),
            ];
            sc.veils.push(quad.iter().map(|&p| lean(p).add(at)).collect());
            sc.veils.push([quad[3], quad[2], V::new(0.0, tip, 0.0)].iter().map(|&p| lean(p).add(at)).collect());
        }
    }

    // Mineral halo: a tilted orbit of shed dust, and slow pools at the root.
    let n = 180;
    let h = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, 3, i);
        let a = TAU * (seat + u);
        let lf = lane as f64 - 1.0;
        let r = 22.0 + 1.3 * lf + 0.8 * (3.0 * a).sin();
        let p = around(r * a.cos(), r * a.sin(), 0.7 * lf).rot_z(0.26).rot_x(0.12).add(V::new(0.0, 13.0, -2.0));
        sc.add(p, around(a.cos(), a.sin(), 0.7), 0.5, 0.38 + 0.50 * crest(seat, 0.0, 0.14), glitter(h[i], 0.03, true));
    }
    let n = sc.left();
    for i in 0..n {
        let (lane, seat) = lanes(n, 3, i);
        let a = lane as f64 - TAU * (seat + u);
        let r = [29.0, 34.0, 38.5][lane];
        sc.add(
            around(r * a.cos(), 0.82 * r * a.sin() + 4.0, base - 1.0),
            around(a.cos(), a.sin(), 1.0),
            0.5,
            0.26 + 0.45 * crest(seat, 0.33 * lane as f64, 0.15),
            -1.0,
        );
    }
    sc.finish(yaw, 17.0 * RAD, 0.0, V::new(0.0, -1.0, 0.0), 0.0, 0.3, 0.98)
}

// ---------------------------------------------------------------- 12 waypoint

fn pin_prof() -> &'static Path {
    static PROF: OnceLock<Path> = OnceLock::new();
    PROF.get_or_init(|| {
        Path::new(spline(
            &[
                (0.3, 47.0),
                (9.5, 45.0),
                (17.0, 38.0),
                (19.6, 28.0),
                (17.2, 17.0),
                (11.5, 5.0),
                (6.0, -8.0),
                (2.4, -19.0),
                (0.3, -28.0),
            ],
            240,
        ))
    })
}

/// Twin filaments pour down the pin, strike the ground and leave as horizon waves.
pub fn waypoint(u: f64) -> RawPose {
    let mut sc = Scene::new();
    let prof = pin_prof();
    let ey = 27.5;
    let yaw = -20.0 * RAD;
    let (n, kk) = (1130, 18);
    let h = hash01(n, 40);
    for i in 0..n {
        let (lane, seat) = lanes(n, kk, i);
        let way = if lane % 3 < 2 { 1.0 } else { -1.0 };
        let s = pmod(seat + u, 1.0);
        let th = front(200.0 * RAD * lane as f64 / kk as f64 + way * 1.7 * s.powf(1.2), yaw);
        let (p, nn) = lathe(prof, s, th, -1.0);
        let hole = if p.z > 0.0 { smooth(9.2, 10.2, p.x.hypot(p.y - ey)) } else { 1.0 };
        let r = p.x.hypot(p.z);
        let g = (if way > 0.0 { 0.76 } else { 0.46 } + 0.28 * crest(s, u, 0.075)) * mix(0.34, 1.0, (r / 13.0).clamp(0.0, 1.0));
        sc.add_cull(p, nn, 0.35, g * hole * dusk(th, yaw) * fade(s, 0.05, 0.03), glitter(h[i], 0.10, true), 1.0);
    }

    // The eye of the pin: a ring current around a clean void.
    let n = 130;
    for i in 0..n {
        let (lane, seat) = lanes(n, 2, i);
        let s = pmod(seat + u, 1.0);
        let q = [9.2, 10.4][lane];
        let (x, y) = (q * (TAU * s).cos(), q * (TAU * s).sin());
        let z = (19.4_f64.powf(2.0) - q * q - 0.10 * (y * y)).sqrt() + 0.4 + 0.03 * y;
        sc.add(
            V::new(x, ey + y, z),
            V::new(-0.04 * x, 0.2 - 0.04 * y, 0.9),
            0.9,
            if lane == 0 { 0.82 } else { 0.45 } + 0.2 * crest(s, 2.0 * u, 0.08),
            -1.0,
        );
    }

    // Horizon waves.
    for i in 0..420 {
        let (p, nn, ph) = ripple(420, i, u, 4, 2.0, 45.0, -32.0, 0.9);
        sc.add(p, nn, 0.6, fade(ph, 0.06, 0.40), -1.0);
    }
    // Strike: grains arrive at the point and burst outward in low arcs.
    let n = sc.left();
    let (h1, h2) = (hash01(n, 1), hash01(n, 2));
    for i in 0..n {
        let t = pmod(h1[i] + u, 1.0);
        let a = TAU * h2[i] + 0.6 * t;
        let r = 1.0 + 22.0 * t;
        sc.add(
            around(r * a.cos(), r * a.sin(), -31.0 + 30.0 * t * (1.0 - t)),
            V::new(0.0, 0.5, 0.8),
            0.4,
            0.85 * smooth(0.01, 0.10, t) * (1.0 - smooth(0.4, 0.98, t)),
            -1.0,
        );
    }
    sc.finish(yaw, 22.0 * RAD, 0.0, V::new(0.0, -6.0, 0.0), 0.0, 0.3, 0.93)
}
