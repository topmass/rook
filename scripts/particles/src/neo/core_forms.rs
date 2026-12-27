//! Neo's presence, voice, and thinking forms. Each lane keeps its grain IDs for the full loop.

use super::common::{
    Builder, COUNT, DT, EYE, LOOP_SECS, RawGrain, RawPose, TAU, V, VoiceHistory, bump, crest,
    fib_sphere_point, fract, mix, sat, smoother as ease, spark_tables,
};
use std::f64::consts::PI;
use std::sync::OnceLock;

const GOLD: f64 = 0.6180339887498949;
const GA: f64 = 2.399963229728653;
const FACE: V = V::new(-0.25, 0.42, 0.87);
const Z: V = V::new(0.0, 0.0, 1.0);

fn xy(a: f64) -> V {
    let (s, c) = a.sin_cos();
    V::new(c, s, 0.0)
}

fn xz(a: f64) -> V {
    let (s, c) = a.sin_cos();
    V::new(c, 0.0, s)
}

fn gold(i: usize, k: f64) -> f64 {
    fract(i as f64 * GOLD * k + 0.37 * k)
}

// The original lanes stagger by a fraction of one seat. The later studies stagger by whole turns.
fn lanes(n: usize, count: usize) -> impl Iterator<Item = (usize, f64)> {
    let per = n.div_ceil(count) as f64;
    (0..n).map(move |i| {
        let lane = i % count;
        (lane, ((i / count) as f64 + fract(lane as f64 * GOLD)) / per)
    })
}

fn turns(n: usize, count: usize) -> impl Iterator<Item = (usize, f64)> {
    (0..n).map(move |i| {
        let lane = i % count;
        let per = (n - lane).div_ceil(count);
        (
            lane,
            fract(((i / count) as f64 + 0.5) / per as f64 + lane as f64 * GOLD),
        )
    })
}

fn arrive(a: f64, b: f64, x: f64, power: f64) -> f64 {
    ease(0.0, 1.0, sat((x - a) / (b - a)).powf(power))
}

fn fade(s: f64, rise: f64, fall: f64) -> f64 {
    ease(0.013, 0.013 + rise, s) * (1.0 - ease(0.987 - fall, 0.987, s))
}

fn hash(i: usize, k: f64) -> f64 {
    fract(((i as f64 + 1.0) * (12.9898 + 7.13 * k)).sin() * 43758.5453)
}

// The flow fields reuse thousands of nearby angles. Rotate the nearest cached direction
// by the residual angle (at most pi/256), keeping the series error below f64 precision.
struct Directions([(f64, f64); 256]);

impl Directions {
    fn shared() -> &'static Self {
        static TABLE: OnceLock<Directions> = OnceLock::new();
        TABLE.get_or_init(|| {
            Self(std::array::from_fn(|i| {
                (i as f64 * (TAU / 256.0)).sin_cos()
            }))
        })
    }

    #[inline]
    fn pair(&self, a: f64) -> (f64, f64) {
        let i = (a * (256.0 / TAU) + 4096.5) as i32 - 4096;
        let (s, c) = self.0[(i & 255) as usize];
        let d = a - i as f64 * (TAU / 256.0);
        let q = d * d;
        let sd = d * (1.0 + q * (-1.0 / 6.0 + q * (1.0 / 120.0 - q / 5040.0)));
        let cd = 1.0 + q * (-0.5 + q * (1.0 / 24.0 - q / 720.0));
        (s * cd + c * sd, c * cd - s * sd)
    }
}

// Pair the two harmonics on each axis by their phase difference.
struct Eddy {
    t: f64,
    shift: (f64, f64),
    trig: &'static Directions,
}

impl Eddy {
    fn new(u: f64) -> Self {
        let t = TAU * u;
        Self {
            t,
            shift: (2.0 * t + 3.0).sin_cos(),
            trig: Directions::shared(),
        }
    }

    #[inline]
    fn at(&self, p: V, k: f64, seed: f64) -> V {
        let (sx, cx) = self.trig.pair(p.x * k + seed - self.t + 1.0);
        let (sy, cy) = self.trig.pair(p.y * k + seed - self.t);
        let (sz, cz) = self.trig.pair(p.z * k + seed + self.t);
        let (s, c) = self.shift;
        V::new(
            sz + cy,
            sx + (cz * 2.0_f64.cos() - sz * 2.0_f64.sin()),
            (sy * c + cy * s) + (cx * 3.0_f64.cos() - sx * 3.0_f64.sin()),
        )
        .scale(0.6)
    }
}

type Seats = OnceLock<[(usize, f64); COUNT]>;

enum Light {
    Cast {
        near: f64,
        far: f64,
        glint: f64,
        wink: f64,
    },
    Stage {
        depth: f64,
        floor: f64,
        spark: f64,
    },
}

impl Light {
    #[inline(always)]
    fn finish(
        self,
        b: &Builder,
        seats: &'static Seats,
        yaw: f64,
        pitch: f64,
        roll: f64,
    ) -> RawPose {
        debug_assert_eq!(b.len, COUNT);
        // Cache the stable sort and the gain multiplier for each GPU slot.
        let order = seats.get_or_init(|| {
            let priority: [f64; COUNT] = std::array::from_fn(|i| {
                b.prio[i]
                    + match self {
                        Self::Cast { .. } => 1e-6 * fract(0.4142135624 * i as f64),
                        Self::Stage { .. } => 1e-4 * hash(i, 9.0),
                    }
            });
            let mut indices: [usize; COUNT] = std::array::from_fn(|i| i);
            indices.sort_unstable_by(|&a, &b| priority[b].total_cmp(&priority[a]).then(a.cmp(&b)));
            let (sparks, body) = spark_tables();
            let mut slots = [(0, 1.0); COUNT];
            for (rank, &slot) in sparks.iter().chain(body).enumerate() {
                slots[slot].0 = indices[rank];
                if rank < sparks.len() {
                    slots[slot].1 = match self {
                        Self::Cast { wink, glint, .. } => {
                            if rank % 14 == 0 {
                                wink
                            } else {
                                glint
                            }
                        }
                        Self::Stage { spark, .. } => spark,
                    };
                }
            }
            slots
        });
        let x = V::new(1.0, 0.0, 0.0).apply_view(yaw, pitch, roll);
        let y = V::new(0.0, 1.0, 0.0).apply_view(yaw, pitch, roll);
        let z = Z.apply_view(yaw, pitch, roll);
        let view = |p: V| x.scale(p.x).add(y.scale(p.y)).add(z.scale(p.z));
        let mut peak = 0.0_f64;
        let mut pose = [RawGrain::default(); COUNT];
        for (dst, &(i, damp)) in pose.iter_mut().zip(order) {
            let mut g = b.raw[i];
            g.p = view(g.p);
            g.n = view(g.n);
            g.rim = sat(g.rim);
            g.gain = match self {
                Self::Cast { near, far, .. } => {
                    // The original fit includes dark grains on their return trip.
                    let k = EYE / (EYE - g.p.z).max(40.0);
                    peak = peak.max(g.p.x.abs().max(g.p.y.abs()) * k);
                    let depth = mix(far, 1.0, ease(-near, near, g.p.z));
                    let face = mix(0.62, 1.0, ease(-0.7, 0.5, g.n.z));
                    (g.gain * damp * depth * face).clamp(0.0, 1.45)
                }
                Self::Stage { depth, floor, .. } => {
                    (g.gain * (1.0 + g.p.z / depth).clamp(floor, 1.22)).clamp(0.0, 1.4) * damp
                }
            };
            *dst = g;
        }
        if peak > 53.0 {
            for g in &mut pose {
                g.p = g.p.scale(53.0 / peak);
            }
        }
        pose
    }
}

// Sample a study curve at uniform distances, with optional density weights.
struct Track<const D: usize> {
    arc: Vec<f64>,
    bins: Vec<usize>,
    points: Vec<[f64; D]>,
}

impl<const D: usize> Track<D> {
    fn new(points: Vec<[f64; D]>, place: impl Fn(&[f64; D]) -> (V, f64)) -> Self {
        let mut arc = Vec::with_capacity(points.len());
        let mut last = place(&points[0]);
        let mut length = 0.0;
        for q in &points {
            let (p, weight) = place(q);
            length += p.sub(last.0).len() * (weight + last.1) * 0.5;
            arc.push(length);
            last = (p, weight);
        }
        for s in &mut arc {
            *s /= length;
        }
        Self::from_arc(arc, points)
    }

    fn from_arc(arc: Vec<f64>, points: Vec<[f64; D]>) -> Self {
        // Start each interpolation at the first segment in its distance bin.
        let bins = (0..=2048)
            .map(|i| arc.partition_point(|&x| x < i as f64 / 2048.0).max(1))
            .collect();
        Self { arc, points, bins }
    }

    #[inline]
    fn at(&self, s: f64) -> [f64; D] {
        let mut i = self.bins[(s * 2048.0) as usize];
        while self.arc[i] < s {
            i += 1;
        }
        let f = (s - self.arc[i - 1]) / (self.arc[i] - self.arc[i - 1]);
        std::array::from_fn(|j| mix(self.points[i - 1][j], self.points[i][j], f))
    }
}

fn orb<const N: usize>(
    b: &mut Builder,
    seeds: &OnceLock<[V; N]>,
    u: f64,
    radius: f64,
    gain: f64,
    center: V,
) {
    let heart = spark_tables().0.len();
    let points = seeds.get_or_init(|| {
        std::array::from_fn(|i| {
            if i < heart {
                fib_sphere_point(i, heart, 1.0).1
            } else {
                fib_sphere_point(i - heart, N - heart, 1.0).1
            }
        })
    });
    for (i, &v) in points.iter().enumerate() {
        let d = v.rot_y(TAU * u);
        let scale = if i < heart { 0.55 } else { 1.0 };
        b.push(
            d.scale(scale * radius).add(center),
            d,
            0.15,
            gain,
            f64::from(i < heart),
        );
    }
}

fn pearl(b: &mut Builder, radius: f64, angle: f64, gain: f64, back: f64) {
    static PEARL: OnceLock<[(V, f64); 200]> = OnceLock::new();
    let seeds = PEARL.get_or_init(|| {
        let mut order: [usize; 200] = std::array::from_fn(|i| i);
        order.sort_by(|&a, &b| hash(a, 6.0).total_cmp(&hash(b, 6.0)));
        std::array::from_fn(|i| {
            (
                fib_sphere_point(order[i], 200, 1.0).1,
                0.5 + 0.5 * hash(i, 4.0),
            )
        })
    });
    for &(seed, scale) in seeds {
        let d = seed.rot_y(angle).rot_x(0.5).rot_y(-back);
        b.push(d.scale(radius * scale), d, 0.35, gain, 0.0);
    }
}

/// A Möbius crescent with a pearl at its center.
pub fn rest_a(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut b = Builder::new();
    let sections = std::array::from_fn::<_, 14, _>(|i| {
        let lane = i as f64;
        (
            fract((lane % 7.0) * GOLD),
            0.012 * (TAU * (u + lane / 7.0)).sin(),
            (TAU * (lane + 0.5) / 14.0 + PI * u).sin_cos(),
        )
    });
    for i in 0..103 * 14 {
        let (offset, sway, (sp, cp)) = sections[i % 14];
        let s = ((i / 14) as f64 + offset) / 103.0;
        let th = TAU * (s + u + sway);
        let (sa, ca) = (th / 2.0 + PI / 4.0 + 0.25).sin_cos();
        let er = xy(th);
        let e1 = er.scale(ca).add(Z.scale(sa));
        let e2 = er.scale(-sa).add(Z.scale(ca));
        let p = er
            .scale(34.0)
            .add(e1.scale(10.5 * cp))
            .add(e2.scale(1.3 * sp));
        let n = e1.scale(cp / 10.5).add(e2.scale(sp / 1.3));
        let edge = cp.powi(8);
        let glow = crest(th / TAU - u, 0.3, 0.12);
        b.push(
            p,
            n,
            0.06 + 0.42 * edge + 0.2 * glow,
            (0.50 + 0.30 * ca.abs()) * (1.0 + 0.25 * edge) + 0.42 * glow,
            0.0,
        );
    }
    static ORB: OnceLock<[V; COUNT - 103 * 14]> = OnceLock::new();
    orb(
        &mut b,
        &ORB,
        u,
        5.4,
        1.02 + 0.12 * (TAU * u).sin(),
        V::default(),
    );
    Light::Cast {
        near: 26.0,
        far: 0.5,
        glint: 0.0,
        wink: 0.8,
    }
    .finish(&b, &SEATS, -0.34, -0.42, 0.0)
}

/// A single gleam crosses the low horizon.
pub fn rest_b(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut b = Builder::new();
    let glow = (PI * u).sin().max(0.0).powf(0.7);
    for i in 0..COUNT {
        let lane = (i % 8) as f64;
        let row = (i / 8) as f64;
        let seat = fract((row + 0.5) / (COUNT / 8) as f64 + lane * GOLD / 8.0);
        let ph = fract(row * GOLD + lane * 0.29 + u);
        let th = TAU * (seat + 0.28 * (ph - 0.5));
        let er = xz(-th);
        let front = 0.5 + 0.5 * er.z;
        let v = (lane - 3.5) / 3.5;
        let wide = 0.4 + 2.9 * front * front.sqrt();
        let mut p = er.scale(45.0 - 2.2 * front * (1.0 - v * v));
        p.y = v * wide + 0.7 * (th + TAU * u).sin();
        let gleam =
            bump(er.x - 1.25 * (-0.5 + 2.0 * u) + 0.62, 0.17) * ease(0.55, 0.8, front) * glow;
        b.push(
            p,
            V::new(er.x, 0.4 * v + 0.3, er.z),
            0.15 + 0.25 * gleam,
            fade(ph, 0.40, 0.40) * (0.16 + 0.26 * front + 0.12 * v.powi(6) * front + 0.42 * gleam),
            0.0,
        );
    }
    Light::Stage {
        depth: 150.0,
        floor: 0.4,
        spark: 0.03,
    }
    .finish(&b, &SEATS, 0.0, 0.46, -0.16)
}

/// Seven filaments carry sound inward from a fixed rim.
pub fn listening(u: f64, voice: &VoiceHistory) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    const TRAVEL: f64 = 0.25 / LOOP_SECS;
    let trig = Directions::shared();
    let mut b = Builder::new();
    for (j, m) in [84, 60, 46].into_iter().enumerate() {
        let w = j as f64 / 2.0;
        for (blade, seat) in turns(7 * m, 7) {
            let s = fract(seat + u);
            let dive = ease(0.26, 0.94, s);
            let delay = TRAVEL * dive;
            let amp = voice.sample_delayed(delay * LOOP_SECS);
            let drag = voice.sample_delayed((delay + 0.03) * LOOP_SECS);
            let hush = ease(0.10, 0.55, dive);
            let sway = amp * hush * (1.0 - 0.75 * ease(0.55, 1.0, dive));
            let (relief, roll) = trig.pair(TAU * (2.0 * s - 7.0 * u) - 0.5 * w);
            let r = mix(
                46.5 - 2.6 * w,
                20.0 + 5.5 * w - 4.5 * drag * (1.0 - 0.4 * w),
                dive,
            ) + 1.8 * sway * relief;
            let a = TAU * blade as f64 / 7.0
                + ease(-0.15, 0.40, s)
                + (1.35 - 0.16 * w) * dive
                + 0.24 * drag * hush
                + 0.02 * sway * roll;
            let (sa, ca) = trig.pair(a);
            let z = 7.0 - 15.0 * dive * (1.0 - 0.4 * w) + 5.5 * sway * roll;
            let tilt = 0.75 * (PI * dive).sin();
            let n = V::new(0.3 * ca - tilt * sa, 0.3 * sa + tilt * ca, 0.8);
            let glow = amp * sat(0.55 * relief + 0.45).powi(2);
            let gain = fade(s, 0.05, 0.12)
                * ([0.74, 0.46, 0.34][j] * (1.0 - 0.30 * hush * (1.0 - amp))
                    + 0.75 * glow * hush
                    + 0.10 * amp);
            b.push(
                V::new(r * ca, r * sa, z),
                n,
                0.45 - 0.25 * w + 0.3 * glow * hush,
                gain,
                0.0,
            );
        }
    }
    let count = b.left();
    let amp = voice.sample_delayed(TRAVEL * LOOP_SECS);
    let slow = voice.sample_delayed((TRAVEL + 0.035) * LOOP_SECS);
    for i in 0..count {
        let fi = i as f64 + 0.5;
        let rr = (fi / count as f64).sqrt();
        let a = fi * GA + TAU * u;
        let er = xy(a);
        let star = (7.0 * (a - TAU * u) + 2.0 * slow * rr).cos();
        let r = 12.5 * rr * (1.0 + 0.15 * amp * star * rr);
        let wave = 0.5 + 0.5 * (TAU * (1.6 * rr - 5.0 * u)).cos();
        let z = -7.0 + 9.0 * amp * wave * (1.0 - rr * rr);
        b.push(
            er.scale(r).add(Z.scale(z)),
            er.scale(0.6 * rr).add(Z.scale(0.8)),
            0.2 + 0.3 * amp * wave,
            0.24 + 0.12 * (1.0 - rr) + amp * (0.34 + 0.62 * wave * (0.6 + 0.4 * star)),
            (i % 2) as f64,
        );
    }
    Light::Stage {
        depth: 85.0,
        floor: 0.45,
        spark: 0.0,
    }
    .finish(&b, &SEATS, -0.30, 0.34, 0.0)
}

/// A wave crosses the scan plane and settles into five lines of words.
pub fn transcribing(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    const WORDS: [&[f64]; 5] = [
        &[0., 3., 8., 10., 16., 20., 23., 28.],
        &[0., 5., 8., 14., 16., 20., 25.],
        &[0., 2., 8., 12., 15., 20., 23., 27.],
        &[0., 6., 9., 13., 18., 20., 25.],
        &[0., 4., 6., 11., 17., 20., 24.],
    ];
    let mut b = Builder::new();
    let eddy = Eddy::new(u);
    let trig = eddy.trig;
    static OFFSETS: OnceLock<Vec<f64>> = OnceLock::new();
    let offsets = OFFSETS.get_or_init(|| {
        lanes(1410, 15)
            .map(|(strand, s)| {
                let lane = strand / 3;
                let edges = WORDS[lane];
                let total = edges[edges.len() - 1];
                let end = edges.partition_point(|&edge| edge / total <= s);
                let start = edges[end - 1] / total;
                let word = edges[end] / total - start;
                let inner = (s - start) / word - 0.5;
                inner * word * 95.0 * 0.26
            })
            .collect()
    });
    for ((strand, s), &offset) in lanes(1410, 15).zip(offsets) {
        let lane = strand / 3;
        let part = (strand % 3) as f64 - 1.0;
        let k = lane as f64 - 2.0;
        let t = fract(s + u);
        let width = [50.0, 40.0, 47.0, 34.0, 43.0][lane] + 51.0;
        let mut x = -51.0 + width * (t / 0.94).min(1.0) - width * ease(0.94, 1.0, t);
        let set = ease(0.0, 12.0, x);
        x -= offset * set;
        let env = ease(-62.0, -34.0, x) * (1.0 - ease(-24.0, 0.0, x));
        let sheet = (strand as f64 - 7.0) / 7.0;
        let (sp, cp) = trig.pair(TAU * (x / 33.0 - 2.0 * u) + 0.75 * sheet);
        let rank = ease(-26.0, 0.0, x);
        let y = (-k * 12.0 - part * 1.5) * rank - (1.0 - rank) * sheet * 11.0 + 18.0 * env * sp;
        let z = k * 3.0 * rank + 12.0 * env * cp;
        let mut p = V::new(x, y, z);
        if set < 1.0 {
            p = p.add(eddy.at(p, 0.13, 0.0).scale(1.3 * (1.0 - set)));
        }
        let hot = bump(x - 5.0, 5.0);
        let glow = env * (0.5 + 0.5 * sp).powi(3);
        let lit = ease(0.0, 0.05, t) * (1.0 - ease(0.86, 0.94, t));
        b.push(
            p,
            V::new(0.0, -0.4 * part, 1.0 - 0.3 * part.abs()),
            0.10 + 0.3 * hot,
            lit * (0.46 + 0.20 * set + 0.50 * hot + 0.45 * glow),
            0.0,
        );
    }
    let count = b.left();
    let sparks = spark_tables().0.len();
    for (i, (lane, s)) in lanes(count, 2).enumerate() {
        let (sa, ca) = (TAU * (s + u)).sin_cos();
        let scan = crest(s + u, 0.12, 0.10) + crest(s + u, 0.62, 0.10);
        let side = lane as f64 - 0.5;
        b.push(
            V::new(0.8 * side, 43.0 * sa, 4.0 * ca),
            V::new(side, 0.4 * sa, 1.0),
            0.3,
            (1.0 - 0.80 * sa.powi(6)) * (0.95 + 0.35 * scan),
            f64::from(i * 89 % count < sparks),
        );
    }
    Light::Cast {
        near: 26.0,
        far: 0.5,
        glint: 0.14,
        wink: 0.5,
    }
    .finish(&b, &SEATS, -0.34, 0.16, 0.0)
}

fn triangular_coil() -> &'static Track<3> {
    static COIL: OnceLock<Track<3>> = OnceLock::new();
    COIL.get_or_init(|| {
        let walls = [-PI / 2.0, PI / 6.0, 5.0 * PI / 6.0];
        let points = (0..1600)
            .map(|i| {
                let a = i as f64 * (TAU * 2.0 / 1599.0);
                let f = a / (TAU * 2.0);
                let power = 22.0 - 14.0 * f;
                let sum = walls
                    .iter()
                    .map(|w| (a - w).cos().max(1e-6).powf(power))
                    .sum::<f64>();
                let r = 0.5 * sum.powf(-1.0 / power) * (0.95 - 0.52 * f);
                [r * a.cos(), r * a.sin(), f]
            })
            .collect();
        Track::new(points, |q| (V::new(q[0], q[1], 0.0), 1.0))
    })
}

/// Eight facets meet around a pearl and release a ring on contact.
pub fn thinking_1(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut b = Builder::new();
    let poise = u + (4.0 / 3.0 * (TAU * u).sin() + (2.0 * TAU * u).sin() / 6.0) / TAU;
    let turn = TAU / 4.0 * poise;
    let part = 1.0 - arrive(0.06, 0.37, u, 0.62) * (1.0 - ease(0.64, 0.97, u));
    let seat = crest(u, 0.375, 0.032);
    let coil = triangular_coil();
    for up in [1.0, -1.0] {
        let apex = V::new(0.0, up * 43.0, 0.0);
        let mid = apex.add(V::new(38.0, 0.0, 38.0)).scale(1.0 / 3.0);
        let out = V::new(1.0 / 38.0, up / 43.0, 1.0 / 38.0).unit();
        let (st, ct) = (0.62 * part * up).sin_cos();
        for j in 0..4 {
            for (_, s) in turns(178, 1) {
                let base = s + j as f64 * GOLD + 0.3 * up;
                let ph = fract(base + u);
                let hop = (fract(base) + u).floor();
                let [x, y, f] = coil.at(ph);
                let flat = V::new(-19.0, 0.0, 19.0)
                    .scale(x / 0.8660254 * up)
                    .add(apex.sub(mid).scale(y));
                let flat = flat
                    .scale(ct)
                    .add(out.cross(flat).scale(st))
                    .scale(1.0 - 0.13 * part);
                let p = mid
                    .add(flat)
                    .add(out.scale(8.0 * part - 1.2 * seat - 8.0 * ease(0.35, 1.0, f)));
                let az = -TAU * (j as f64 + hop) / 4.0;
                let wave = crest(ph, 2.0 * u, 0.07);
                let edge = 1.0 - ease(0.28, 0.62, f);
                b.push(
                    p.rot_y(az),
                    out.add(flat.scale(0.012)).rot_y(az),
                    0.25 + 0.3 * edge,
                    fade(ph, 0.03, 0.10)
                        * (0.42 + 0.38 * edge + 0.26 * wave + 0.42 * seat * (0.4 + 0.6 * edge)),
                    0.1,
                );
            }
        }
    }
    pearl(
        &mut b,
        7.0 + 1.8 * part,
        TAU * 2.0 * u,
        0.78 + 0.18 * part + 0.42 * seat,
        turn,
    );
    let grow = arrive(0.375, 0.68, u, 0.8) * (1.0 - ease(0.80, 0.97, u));
    let vis = 1.0 - ease(0.50, 0.70, u) * (1.0 - ease(0.95, 1.0, u));
    for (k, s) in turns(b.left(), 2) {
        let d = xz(TAU * (s + u)).rot_y(-turn);
        b.push(
            d.scale(15.0 + 35.0 * grow + 1.7 * k as f64),
            d.add(FACE.rot_y(-turn).scale(0.5)),
            0.5,
            0.74 * vis,
            0.0,
        );
    }
    Light::Stage {
        depth: 62.0,
        floor: 0.30,
        spark: 0.26,
    }
    .finish(&b, &SEATS, 0.36 - PI / 4.0 + turn, 0.36, 0.0)
}

fn boxy(x: f64, power: f64) -> f64 {
    x.abs().powf(power).copysign(x)
}

fn band(t: f64) -> V {
    let (s, c) = (TAU * t).sin_cos();
    V::new(44.0 * boxy(c, 0.8), 23.0 * boxy(s, 0.8), 0.0)
}

/// Three Borromean bands share a cross section and differ by an axis permutation.
pub fn thinking_2(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    static BAND: OnceLock<Track<1>> = OnceLock::new();
    let track = BAND.get_or_init(|| {
        Track::new(
            (0..=720).map(|i| [i as f64 * (1.0 / 720.0)]).collect(),
            |q| (band(q[0]), 1.0),
        )
    });
    let sections = [45.0_f64, 90.0, 135.0, 225.0, 270.0, 315.0].map(|deg| {
        let a = deg.to_radians();
        let (s, c) = a.sin_cos();
        (
            1.5 * boxy(c, 0.6),
            4.0 * boxy(s, 0.6),
            boxy(c, 1.4) / 1.5,
            boxy(s, 1.4) / 4.0,
            0.08 + 0.35 * (2.0 * a).sin().abs().powi(3),
        )
    });
    let mut b = Builder::new();
    for (i, (lane, seat)) in lanes(480, 6).enumerate() {
        let s = fract(seat + u);
        let [t] = track.at(s);
        let tangent = band(t + 0.002).sub(band(t - 0.002)).unit();
        let e1 = Z.cross(tangent).unit();
        let e2 = tangent.cross(e1);
        let (x, y, nx, ny, rim) = sections[lane];
        let mut p = band(t).add(e1.scale(x)).add(e2.scale(y));
        let mut n = e1.scale(nx).add(e2.scale(ny));
        for k in 0..3 {
            let phase = s - 2.0 * u - k as f64 / 3.0;
            let glow = crest(phase, 0.0, 0.075) + 0.6 * crest(phase, 0.5, 0.06);
            b.raw[k * 480 + i] = RawGrain::new(p, n, rim + 0.25 * glow, 0.58 + 0.60 * glow);
            p = V::new(p.y, p.z, p.x);
            n = V::new(n.y, n.z, n.x);
        }
    }
    b.len = 3 * 480;
    static ORB: OnceLock<[V; COUNT - 3 * 480]> = OnceLock::new();
    orb(
        &mut b,
        &ORB,
        u,
        5.2,
        1.02 + 0.15 * (TAU * 3.0 * u).cos(),
        V::default(),
    );
    Light::Cast {
        near: 34.0,
        far: 0.38,
        glint: 0.0,
        wink: 0.8,
    }
    .finish(
        &b,
        &SEATS,
        0.62 + 0.16 * (TAU * u).sin(),
        0.46 + 0.12 * (TAU * u).cos(),
        0.10 * (TAU * u + 1.0).sin(),
    )
}

/// The inner and outer rings turn in opposite directions and meet at eight nodes.
pub fn thinking_4(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut b = Builder::new();
    let loose = 1.0 - arrive(0.05, 0.42, u, 0.62) * (1.0 - ease(0.60, 0.96, u));
    let seat = crest(u, 0.425, 0.036);
    let glow = ease(0.38, 0.43, u) * (1.0 - ease(0.47, 0.66, u));
    let turn = TAU * u + 0.95 * (TAU * u).sin();
    for (radius, amp, deep, strands, count) in [
        (35.0, 13.5, 6.0, 4, 1376),
        (12.5, 4.4, 3.0, 2, COUNT - 1376),
    ] {
        for (lane, s) in turns(count, 2 * strands) {
            let way = if (lane % 2 == 0) == (strands == 4) {
                1.0
            } else {
                -1.0
            };
            let j = (lane / 2) as f64;
            let th = TAU * (s + way * u);
            let psi = 4.0 * th - way * turn
                + if way < 0.0 { PI } else { 0.0 }
                + 0.62 * loose * (j - (strands - 1) as f64 / 2.0) * way;
            let lead = (j + 1.0) / strands as f64;
            let (si, co) = psi.sin_cos();
            let r = radius + amp * lead * (1.0 - 0.22 * loose) * co;
            let er = xy(th);
            let z = -way * deep * (1.0 - 0.35 * loose) * si;
            let node = bump(co, 0.20);
            let wave = crest(
                way * th / TAU - 2.0 * u + 0.5 * f64::from(way > 0.0),
                0.0,
                0.07,
            );
            b.push(
                er.scale(r).add(Z.scale(z)),
                er.scale(co * 0.7).add(FACE),
                0.25 + 0.35 * lead,
                0.40 + 0.26 * lead + 0.24 * wave + node * (0.75 * seat + 0.35 * glow) + 0.12 * seat,
                0.1 * f64::from(lead < 1.0),
            );
        }
    }
    Light::Stage {
        depth: 52.0,
        floor: 0.36,
        spark: 0.05,
    }
    .finish(&b, &SEATS, 0.30, -0.46, 0.10)
}

fn swell(x: f64) -> f64 {
    let v = (x / 43.0).clamp(-1.0, 1.0).powi(2);
    1.25 * (0.62 + 0.38 * v / (v + 0.10)) * (1.0 - v)
}

fn braid() -> &'static Track<1> {
    static BRAID: OnceLock<Track<1>> = OnceLock::new();
    BRAID.get_or_init(|| {
        let points = (0..=1440).map(|i| [i as f64 * (TAU / 1440.0)]).collect();
        Track::new(points, |&[th]| {
            let x = 43.0 * th.cos();
            let half = 1.4 * (0.8 + 8.0 * swell(x));
            let (s, c) = (4.4 * th.cos() + th).sin_cos();
            (V::new(x, half * s, half * c), 1.0)
        })
    })
}

/// Speech drives the braid outward. Only the light changes on the two horizons.
pub fn speaking(u: f64, voice: &VoiceHistory) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut b = Builder::new();
    let eddy = Eddy::new(u);
    let trig = eddy.trig;
    let track = braid();
    // Integrate the last second of live speech in place of the preview's recorded cadence.
    let breath = (1..60)
        .map(|i| voice.sample_delayed(i as f64 * DT))
        .sum::<f64>()
        + 0.5 * (voice.current() + voice.sample_delayed(1.0));
    let carried = u + 0.65 * breath * DT / LOOP_SECS;
    for (lane, s) in lanes(1180, 10) {
        let k = (lane / 5) as f64;
        let strand = ((lane % 5) as f64 - 2.0) / 2.0;
        let [th] = track.at(fract(s + carried));
        let x = 43.0 * trig.pair(th).1;
        let d = (x * x + 20.0).sqrt() / 43.3;
        let amp = voice.sample_delayed(0.20 * d * LOOP_SECS);
        let wave = trig.pair(TAU * (d * 1.3 - 8.0 * u)).1;
        let pack = 0.93 + 0.07 * wave;
        let half = 0.8 + (8.0 + 17.0 * amp * pack) * swell(x);
        let roll = 4.4 * trig.pair(th).1 + th + PI / 2.0 * k + TAU * u + strand * (0.30 + 0.10 * d);
        let (sr, cr) = trig.pair(roll);
        let p = V::new(x, sr * half, cr * 0.8 * half);
        let p = p.add(
            eddy.at(p, 0.11, k)
                .scale(0.3 + 1.3 * amp * (1.0 - d.powi(3))),
        );
        let glow = amp * (0.5 + 0.5 * wave).powi(2);
        let silk = 1.0 - 0.28 * strand * strand;
        b.push(
            p,
            V::new(0.0, sr, cr + 0.4),
            0.10 + 0.25 * glow,
            silk * (0.50 + 0.22 * amp + 0.62 * glow),
            0.0,
        );
    }
    static HORIZON: OnceLock<Vec<(f64, f64)>> = OnceLock::new();
    let horizon = HORIZON.get_or_init(|| {
        (0..252)
            .map(|i| {
                let up = 2.0 * (i % 2) as f64 - 1.0;
                (up * 0.62 + 0.05 * (gold(i, 2.7) - 0.5)).sin_cos()
            })
            .collect()
    });
    for ((lane, s), &(sn, cn)) in lanes(252, 2).zip(horizon) {
        let up = 2.0 * lane as f64 - 1.0;
        let (sl, cl) = trig.pair(TAU * (s + up * u));
        let n = V::new(cl, sl * cn, sl * sn);
        let tip = 1.0 - cl.abs();
        let echo = voice.sample_delayed((0.20 + 0.08 * tip) * LOOP_SECS);
        b.push(
            V::new(n.x * 48.0, n.y * 46.0, n.z * 46.0),
            n.add(Z.scale(0.3)),
            0.0,
            0.28 + 0.36 * echo * (1.0 - 0.6 * tip),
            0.0,
        );
    }
    static ORB: OnceLock<[V; COUNT - 1180 - 252]> = OnceLock::new();
    orb(
        &mut b,
        &ORB,
        u,
        5.2,
        0.95 + 0.38 * voice.current(),
        V::default(),
    );
    Light::Cast {
        near: 30.0,
        far: 0.36,
        glint: 0.0,
        wink: 0.45,
    }
    .finish(&b, &SEATS, 0.36, 0.24, 0.16)
}

/// The ring gathers into a pearl, then releases a shock front and two braided pulses.
pub fn send(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    const GO: f64 = 0.485;
    let mut b = Builder::new();
    let squeeze = ease(0.34, 0.47, u);
    for (lane, s) in turns(1290, 24) {
        let layer = (lane / 8) as f64;
        let arm = (lane % 8) as f64;
        let pull = arrive(0.02, 0.345, u - 0.105 * (1.0 - s), 0.75);
        let t = sat((u - GO - 0.035 * (1.0 - s)) / 0.26);
        let burst = 1.0 - (1.0 - t).powf(3.2);
        let held = pull * (1.0 - burst);
        let a = TAU
            * (arm / 8.0 + 0.185 * s + u + 1.35 * pull * pull + 0.65 * ease(0.0, 1.0, t.sqrt()))
            + 0.10 * layer;
        let kick = (PI * t).sin().powi(2);
        let ring = 46.5 - 4.2 * layer - 3.2 * (1.0 - s);
        let knot = (4.5 + 8.0 * (1.0 - s) + 1.3 * layer) * (1.0 - 0.26 * squeeze);
        let r = mix(ring, knot, held) + 2.0 * kick;
        let z = 3.4 * (1.0 - layer) * (1.0 - held) - 13.0 * (PI * held).sin() * (0.5 + 0.5 * s);
        let er = xy(a);
        let lead = 1.0 - 0.28 * layer;
        let fast = (PI * pull).sin().powi(2);
        let gain = (0.36 + 0.34 * lead * (0.35 + 0.65 * s) + 0.20 * fast * s + 0.55 * kick)
            * (1.0 - (0.42 - 0.20 * squeeze) * held);
        b.push(
            er.scale(r).add(Z.scale(z)),
            er.scale(0.5).add(FACE),
            0.45 - 0.12 * layer,
            gain,
            0.1 * f64::from(layer > 0.0),
        );
    }
    let tense = arrive(0.12, 0.42, u, 0.62) * (1.0 - ease(GO, GO + 0.10, u));
    pearl(
        &mut b,
        3.4 + 3.0 * tense,
        TAU * 3.0 * u,
        0.80 + 0.50 * tense,
        0.0,
    );
    let x = sat((u - GO) / 0.17);
    let r = 6.0 + 46.0 * (1.0 - (1.0 - x).powi(2)) * (1.0 - ease(0.8, 0.95, u));
    let gain = 1.15 * ease(0.0, 0.08, x) * (1.0 - ease(0.60, 1.0, x));
    for (_, s) in turns(110, 1) {
        let er = xy(TAU * (s + u));
        b.push(er.scale(r), er.scale(0.3).add(FACE), 0.7, gain, 0.0);
    }
    let aim = V::new(0.74, 0.62, 0.26).unit();
    let side = Z.cross(aim).unit();
    let top = aim.cross(side);
    let home = 1.0 - ease(0.84, 0.96, u);
    for (k, q) in turns(b.left(), 2) {
        let x = sat((u - GO - 0.01 - 0.035 * k as f64 - 0.07 * q) / 0.19);
        let run = 1.0 - (1.0 - x).powf(1.5);
        let (sw, cw) = (TAU * (0.5 * k as f64 + 0.3 * run) + 0.3).sin_cos();
        let wide = 3.4 * ease(0.0, 0.5, run);
        let p = aim
            .scale(50.0 * run)
            .add(side.scale(cw * wide))
            .add(top.scale(sw * wide))
            .scale(home);
        let spin = xy(TAU * (q + 2.0 * u)).scale(if x <= 0.0 { 3.0 } else { 0.5 });
        b.push(
            p.rot_x(0.52).add(spin),
            FACE,
            0.6,
            1.30 * ease(0.0, 0.08, x) * (1.0 - ease(0.50, 0.90, x)) * (1.0 - 0.6 * q),
            0.0,
        );
    }
    Light::Stage {
        depth: 80.0,
        floor: 0.45,
        spark: 0.26,
    }
    .finish(&b, &SEATS, 0.0, -0.52, 0.0)
}

// Six samples per interval give a fifth-degree Newton interpolant for smooth,
// fixed profiles. Keep the seam of each periodic crest at an interval boundary.
struct Profile(Vec<[f64; 6]>);

impl Profile {
    fn new(f: impl Fn(f64) -> f64) -> Self {
        let bins = (0..256)
            .map(|i| {
                let mut c: [f64; 6] = std::array::from_fn(|j| f((5 * i + j) as f64 / 1280.0));
                for k in 1..6 {
                    for j in (k..6).rev() {
                        c[j] = (c[j] - c[j - 1]) / k as f64;
                    }
                }
                c
            })
            .collect();
        Self(bins)
    }

    #[inline]
    fn at(&self, s: f64) -> f64 {
        let i = ((s * 256.0) as usize).min(255);
        let x = s * 1280.0 - (5 * i) as f64;
        let [a, b, c, d, e, f] = self.0[i];
        a + x * (b + (x - 1.0) * (c + (x - 2.0) * (d + (x - 3.0) * (e + (x - 4.0) * f))))
    }
}

// A finite difference of piecewise linear curves is also piecewise linear.
// Include both shifted sets of knots so each lookup returns the exact tangent too.
fn outline(points: Vec<[f64; 2]>, eps: f64, closed: bool) -> Track<4> {
    let curve = Track::new(points, |&[x, y]| (V::new(x, y, 0.0), 1.0));
    let bound = |s: f64| if closed { fract(s) } else { sat(s) };
    let mut arc = curve.arc.clone();
    for &s in &curve.arc {
        arc.extend([bound(s - eps), bound(s + eps)]);
    }
    arc.sort_unstable_by(f64::total_cmp);
    arc.dedup();
    let samples = arc
        .iter()
        .map(|&s| {
            let mid = if closed { s } else { s.clamp(eps, 1.0 - eps) };
            let [x, y] = curve.at(s);
            let [x0, y0] = curve.at(bound(mid - eps));
            let [x1, y1] = curve.at(bound(mid + eps));
            [x, y, x1 - x0, y1 - y0]
        })
        .collect();
    Track::from_arc(arc, samples)
}

fn hook() -> &'static Track<4> {
    static HOOK: OnceLock<Track<4>> = OnceLock::new();
    HOOK.get_or_init(|| {
        let arc = |i: usize| {
            let a = (-58.0 + i as f64 * (234.0 / 199.0)).to_radians();
            V::new(19.0 * a.cos(), 22.0 + 19.0 * a.sin(), 0.0)
        };
        let p0 = V::new(0.0, -13.0, 0.0);
        let p1 = V::new(0.0, -4.0, 0.0);
        let p3 = arc(0);
        let p2 = p3.sub(V::new(8.0, 5.0, 0.0));
        let stem = (0..60).map(|i| {
            let v = i as f64 / 60.0;
            p0.scale((1.0 - v).powi(3))
                .add(p1.scale(3.0 * v * (1.0 - v).powi(2)))
                .add(p2.scale(3.0 * v * v * (1.0 - v)))
                .add(p3.scale(v.powi(3)))
        });
        let points = stem.chain((0..200).map(arc)).map(|p| [p.x, p.y]).collect();
        outline(points, 0.004, false)
    })
}

/// A silk ribbon traces a question mark above a drifting pearl.
pub fn waiting(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut b = Builder::new();
    let trig = Directions::shared();
    let track = hook();
    static WIDTH: OnceLock<Profile> = OnceLock::new();
    static GLOW: OnceLock<Profile> = OnceLock::new();
    let width = WIDTH
        .get_or_init(|| Profile::new(|v| 1.3 + 4.6 * (PI * (0.10 + 0.86 * v)).sin().powf(0.9)));
    let gleams =
        GLOW.get_or_init(|| Profile::new(|s| bump(s * 0.5, 0.09) + bump(s * 0.5 - 0.5, 0.09)));
    for (lane, s) in lanes(1290, 15) {
        let k = (lane as f64 - 7.0) / 7.0;
        let t = fract(s + u);
        let v = (t / 0.95).min(1.0) - ease(0.95, 1.0, t);
        let v =
            sat(v + 0.012 * trig.pair(TAU * (2.0 * v - 2.0 * u) + 2.0 * k).0 * trig.pair(PI * v).0);
        let mid = v.clamp(0.004, 0.996);
        let [x, y, dx, dy] = track.at(v);
        let (sz, cz) = trig.pair(PI * 1.2 * v);
        let slope = if mid == v {
            cz
        } else {
            trig.pair(PI * 1.2 * mid).1
        };
        let d = V::new(dx, dy, 12.0 * (PI * 1.2 * 0.004).sin() * slope);
        let tan = d.unit();
        let e1 = d.cross(Z).unit();
        let e2 = e1.cross(tan);
        let (st, ct) = trig.pair(0.55 * trig.pair(TAU * (v - u)).0 + 0.35);
        let wide = width.at(v);
        let sheet = e1.scale(ct).add(e2.scale(st));
        let face = e2.scale(ct).sub(e1.scale(st));
        let fold = 1.6 * trig.pair(TAU * (1.5 * k + 2.0 * v - 2.0 * u)).0 * trig.pair(PI * v).0;
        let p = V::new(x, y, 6.0 * sz)
            .add(sheet.scale(k * wide))
            .add(face.scale(fold));
        let glow = gleams.at(fract(2.0 * (v - 2.0 * u)));
        let lit = ease(0.0, 0.06, t) * (1.0 - ease(0.87, 0.95, t));
        let edge = k.powi(6);
        b.push(
            p,
            face.scale((face.z + 1e-9).signum())
                .add(sheet.scale(0.3 * k)),
            0.08 + 0.35 * edge + 0.2 * glow,
            lit * (0.60 + 0.12 * edge + 0.42 * glow),
            0.0,
        );
    }
    let (su, cu) = (TAU * u).sin_cos();
    static ORB: OnceLock<[V; 352]> = OnceLock::new();
    orb(
        &mut b,
        &ORB,
        u,
        5.6,
        1.05,
        V::new(1.6 * cu, -31.0 + 1.3 * su, 1.6 * su),
    );
    for (lane, s) in lanes(b.left(), 2) {
        let a = TAU * (s + u);
        let (sa, ca) = trig.pair(a);
        let er = V::new(ca, 0.0, sa);
        let mut p = er.scale(12.5 + 1.3 * lane as f64);
        p.y = -31.0 + 6.5 * (ca * 0.5_f64.cos() + sa * 0.5_f64.sin());
        b.push(
            p,
            er.add(V::new(0.0, 0.5, 0.0)),
            0.15,
            0.62 + 0.4 * crest(s, 0.0, 0.14),
            0.0,
        );
    }
    Light::Cast {
        near: 20.0,
        far: 0.5,
        glint: 0.0,
        wink: 0.4,
    }
    .finish(&b, &SEATS, 0.30 + 0.06 * su, 0.30, 0.0)
}

fn rounded_triangle() -> &'static Track<4> {
    static TRIANGLE: OnceLock<Track<4>> = OnceLock::new();
    TRIANGLE.get_or_init(|| {
        let corners = [
            V::new(0.0, 37.0, 0.0),
            V::new(-37.0, -25.0, 0.0),
            V::new(37.0, -25.0, 0.0),
        ];
        let mut points = Vec::with_capacity(301);
        for i in 0..3 {
            let (a, b, d) = (corners[i], corners[(i + 1) % 3], corners[(i + 2) % 3]);
            let n0 = b.sub(a).cross(Z).unit();
            let n1 = d.sub(b).cross(Z).unit();
            for j in 0..60 {
                let p = a.add(n0.scale(7.0)).add(b.sub(a).scale(j as f64 / 60.0));
                points.push([p.x, p.y]);
            }
            let start = n0.y.atan2(n0.x);
            let span = (n1.y.atan2(n1.x) - start).rem_euclid(TAU);
            for j in 0..40 {
                let p = b.add(xy(start + span * j as f64 / 40.0).scale(7.0));
                points.push([p.x, p.y]);
            }
        }
        points.push(points[0]);
        outline(points, 0.003, true)
    })
}

/// A stream of embers breaks free on one edge of the delta.
pub fn error(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    static COAL: OnceLock<[V; COUNT - 1330 - 330]> = OnceLock::new();
    let coal = COAL
        .get_or_init(|| std::array::from_fn(|i| fib_sphere_point(i, COUNT - 1330 - 330, 1.0).1));
    let mut b = Builder::new();
    let eddy = Eddy::new(2.0 * u);
    let trig = eddy.trig;
    let triangle = rounded_triangle();
    static PULSES: OnceLock<Profile> = OnceLock::new();
    let pulses = PULSES.get_or_init(|| {
        Profile::new(|s| (0..3).map(|j| crest(s / 3.0, j as f64 / 3.0, 0.045)).sum())
    });
    static EMBERS: OnceLock<Vec<(f64, f64, V)>> = OnceLock::new();
    let embers = EMBERS.get_or_init(|| {
        let fling = V::new(0.86, 0.10, 0.5).unit();
        (0..1330)
            .map(|i| {
                let g = gold(i, 1.0);
                (
                    g,
                    3.0 + 8.0 * gold(i, 2.7),
                    fling.scale(18.0 * g.powf(1.6) - 2.0),
                )
            })
            .collect()
    });
    for ((lane, s), &(g1, spread, fling)) in lanes(1330, 10).zip(embers) {
        let t = fract(s + 2.0 * u);
        let (sa, ca) = trig.pair(TAU * (lane as f64 + 0.5) / 10.0 + TAU * 2.0 * t);
        let slack = trig.pair(PI * sat((t - 0.30) / 0.40)).0.powi(2);
        let (width, height) = (2.0 + 1.1 * slack, 2.3 + 1.2 * slack);
        let [x, y, dx, dy] = triangle.at(t);
        let e1 = V::new(-dy, dx, 0.0).unit();
        let e2 = Z;
        let p = V::new(x, y, 0.0)
            .add(e1.scale(width * ca))
            .add(e2.scale(height * sa));
        let n = e1.scale(ca / width).add(e2.scale(sa / height));
        let tear = ease(0.730, 0.775, t) * (1.0 - ease(0.80, 0.935, t));
        let mut pos = p;
        if tear > 0.0 {
            let loose = eddy.at(p, 0.16, g1 * 5.0).scale(spread).add(fling);
            pos = pos.add(loose.scale(tear));
        }
        pos = pos.add(eddy.at(p, 0.09, 0.0).scale(0.5));
        let heat = (-(t - 0.755).abs() / 0.035).exp();
        let pulse = pulses.at(fract(3.0 * (t - 4.0 * u)));
        b.push_shaded(
            pos,
            n,
            0.15 + 0.3 * pulse,
            0.70 + 0.34 * heat + 0.38 * pulse - 0.10 * tear,
            sat(0.80 - 0.55 * heat - 0.45 * pulse - 0.40 * tear),
            0.3 * g1,
        );
    }
    let beat = 0.5 + 0.5 * (TAU * (2.0 * u - 0.10)).cos();
    for (lane, s) in lanes(330, 11) {
        let (sa, y) = trig.pair(TAU * (s + 2.0 * u));
        let w = (5.6 + 1.9 * y) * sa.abs();
        let (sn, cn) = trig.pair(TAU * lane as f64 / 11.0 + 0.8 * y);
        let er = V::new(cn, 0.0, sn);
        let mut p = er.scale(0.72 * w);
        p.y = 8.5 + 14.0 * y;
        b.push_shaded(
            p,
            V::new(er.x, 0.4 * y, er.z),
            0.3,
            0.88 + 0.22 * beat + 0.15 * y,
            sat(0.22 - 0.18 * y + 0.12 * (1.0 - beat)),
            0.0,
        );
    }
    for &point in coal {
        let d = point.rot_y(TAU * u);
        b.push_shaded(
            d.scale(4.0).add(V::new(0.0, -15.0, 0.0)),
            d,
            0.2,
            0.92 + 0.30 * beat,
            0.14 + 0.15 * (1.0 - beat),
            0.0,
        );
    }
    Light::Cast {
        near: 30.0,
        far: 0.6,
        glint: 0.55,
        wink: 0.8,
    }
    .finish(&b, &SEATS, 0.32, 0.12, 0.0)
}

// Radius, height, spread, swirl, rise, and density along the hourglass circuit.
fn fountain() -> &'static Track<6> {
    static FOUNTAIN: OnceLock<Track<6>> = OnceLock::new();
    FOUNTAIN.get_or_init(|| {
        let mut legs = [[0.0; 6]; 400];
        for i in 0..100 {
            let v = i as f64 / 100.0;
            let y = 36.0 - 72.0 * v;
            let glass = 1.7 + 23.0 * (1.0 - (1.0 - sat(y.abs() / 36.0)).powf(2.3)).powf(1.35);
            let rise = (PI * v).sin();
            legs[i] = [24.7, 36.0, v, 0.0, 0.0, 0.9];
            legs[i + 100] = [glass, y, 1.0, v, 0.0, 0.8];
            legs[i + 200] = [24.7, -36.0, 1.0 - v, 1.0, 0.0, 0.9];
            legs[i + 300] = [24.7 + 3.5 * rise, -y, 0.0, 1.0, rise.powf(0.3), 0.30];
        }
        // Remove the full turn before smoothing across the seam with a nine-sample Hann window.
        for (i, q) in legs.iter_mut().enumerate() {
            q[3] -= i as f64 / 400.0;
        }
        let mut points = Vec::with_capacity(401);
        for i in 0..400 {
            let mut q = [0.0; 6];
            for j in 0..9 {
                let weight = (1.0 + (PI * (j as f64 - 4.0) / 5.0).cos()) / 10.0;
                let src = legs[(i + j + 396) % 400];
                for k in 0..6 {
                    q[k] += weight * src[k];
                }
            }
            q[3] += i as f64 / 400.0;
            points.push(q);
        }
        let mut end = points[0];
        end[3] += 1.0;
        points.push(end);
        Track::new(points, |q| {
            let mut p = xz(q[2] * 0.8 + TAU * q[3]).scale(q[0]);
            p.y = q[1];
            (p, q[5])
        })
    })
}

/// Grains spiral through the waist and return along the two outer threads.
pub fn timer(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut b = Builder::new();
    static SPIRAL: OnceLock<[(f64, f64); 1568]> = OnceLock::new();
    let spiral = SPIRAL.get_or_init(|| std::array::from_fn(|i| (GA * i as f64).sin_cos()));
    let track = fountain();
    for (i, (lane, s)) in lanes(1568, 14).enumerate() {
        let [mut r, y, spread, swirl, rise, _] = track.at(fract(s + u));
        let j = lane / 2;
        let a =
            PI * (lane % 2) as f64 + spread * (j as f64 / 6.0 - 0.5) * PI * 6.0 / 7.0 + TAU * swirl;
        let pour = sat(spread) * (1.0 - rise);
        let height = (36.0 - y) / 72.0;
        let inside = ease(0.8, 1.0, pour) * (PI * sat(height)).sin().sqrt();
        if j == 3 {
            r *= 1.0 - 0.6 * inside;
        }
        let er = xz(a);
        let (sg, cg) = spiral[i];
        let p = V::new(er.x * r, y, er.z * r).add(V::new(cg, sg, sg).scale(0.25));
        let slope = y.signum() * 0.5 * inside;
        let waist = (-(y / 9.0).powi(2)).exp() * pour;
        let drop = crest(height, 2.0 * u, 0.09) * inside;
        b.push(
            p,
            V::new(er.x, -slope, er.z + 0.25),
            0.10 + 0.25 * drop,
            0.34 + 0.32 * sat(spread) + 0.20 * waist + 0.42 * drop,
            0.0,
        );
    }
    for (i, &(sg, cg)) in spiral[..b.left()].iter().enumerate() {
        let t = fract(gold(i, 1.0) + 2.0 * u);
        let v = (t / 0.92).min(1.0);
        let mut p = V::new(cg * 0.5, 0.0, sg * 0.5);
        p.y = 15.0 - 46.0 * v * v.sqrt() + 46.0 * ease(0.92, 1.0, t);
        b.push(p, V::new(0.0, 0.3, 1.0), 0.1, (PI * v).sin().powf(0.8), 1.0);
    }
    Light::Cast {
        near: 28.0,
        far: 0.42,
        glint: 0.22,
        wink: 0.4,
    }
    .finish(&b, &SEATS, 0.22, 0.30, 0.0)
}
