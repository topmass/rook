//! Neo's flowing code and agent activity forms.

use super::common::{
    Builder, COUNT, RawGrain, RawPose, TAU, V, bump, damp_sparks, fib_sphere_point,
    fit_safe_bounds, fract, sat, smoother as smooth, spark_tables, wrap,
};
use std::f64::consts::PI;
use std::sync::OnceLock;

const fn v(x: f64, y: f64, z: f64) -> V {
    V::new(x, y, z)
}

const FACE: V = v(-0.25, 0.42, 0.87);
const ZERO: V = v(0.0, 0.0, 0.0);
const Z: V = v(0.0, 0.0, 1.0);

fn hump(x: f64, a: f64, b: f64, c: f64, d: f64) -> f64 {
    smooth(a, b, x) * (1.0 - smooth(c, d, x))
}

fn glide(a: f64, b: f64, x: f64) -> f64 {
    let t = sat((x - a) / (b - a));
    1.0 - (1.0 - t).powi(4) * (1.0 + 4.0 * t)
}

fn clasp(u: f64, a: f64, b: f64, c: f64, d: f64) -> f64 {
    glide(a, b, u) * (1.0 - smooth(c, d, u))
}

// The grain returns along its lane in the dark.
fn run(phase: f64, fade_in: f64, fade_out: f64, share: f64) -> (f64, f64) {
    let ph = fract(phase);
    let a = sat(ph / share);
    let vis = hump(a, 0.0, fade_in, 1.0 - fade_out, 1.0);
    (a * (1.0 - smooth(share, 1.0, ph)), vis)
}

fn hash(i: usize, k: usize) -> f64 {
    fract(((i as f64 + 1.0) * (12.9898 + 7.13 * k as f64)).sin() * 43758.5453)
}

fn split(n: usize, k: usize, lane: usize) -> usize {
    n / k + usize::from(lane < n % k)
}

fn lanes(n: usize, k: usize) -> impl Iterator<Item = (usize, f64)> {
    (0..n).map(move |i| {
        let lane = i % k;
        let b = (i / k) as f64 + 0.5;
        (
            lane,
            fract(b / split(n, k, lane) as f64 + lane as f64 * 0.6180339887498949),
        )
    })
}

fn circle(a: f64) -> V {
    let (s, c) = a.sin_cos();
    v(c, s, 0.0)
}

fn sway(u: f64, amp: f64) -> f64 {
    amp * (TAU * u).sin()
}

// Priorities and the study's tie breaker are time independent. Sort just once per form.
type Seats = OnceLock<[usize; COUNT]>;

fn finish(
    st: &Builder,
    seats: &Seats,
    yaw: f64,
    pitch: f64,
    roll: f64,
    shift: V,
    depth: f64,
    size: f64,
) -> RawPose {
    assert_eq!(st.len, COUNT);
    let slots = seats.get_or_init(|| {
        let (sparks, body) = spark_tables();
        let priority = std::array::from_fn::<_, COUNT, _>(|i| st.prio[i] + 1e-4 * hash(i, 9));
        let mut order = std::array::from_fn::<_, COUNT, _>(|i| i);
        order.sort_unstable_by(|&a, &b| priority[b].total_cmp(&priority[a]).then(a.cmp(&b)));
        let mut slots = [0; COUNT];
        for (&slot, i) in sparks.iter().chain(body).zip(order) {
            slots[i] = slot;
        }
        slots
    });
    let mut out = [RawGrain::default(); COUNT];
    for (g, &slot) in st.raw.iter().zip(slots) {
        let p = g.p.scale(size).apply_view(yaw, pitch, roll).add(shift);
        let gain = g.gain * (1.0 + p.z / depth).clamp(0.42, 1.22);
        out[slot] = RawGrain::new(
            p,
            g.n.apply_view(yaw, pitch, roll),
            g.rim.clamp(0.0, 1.0),
            gain.clamp(0.0, 1.4),
        );
    }
    damp_sparks(&mut out, 0.26);
    fit_safe_bounds(&mut out, 55.5);
    out
}

const M: usize = 720;

#[derive(Clone, Copy)]
struct Frame {
    p: V,
    a: V,
    b: V,
}

impl Frame {
    fn braid(self, turns: f64, radius: f64) -> (V, V) {
        let (s, c) = (TAU * turns).sin_cos();
        let normal = self.a.scale(c).add(self.b.scale(s));
        (self.p.add(normal.scale(radius)), normal)
    }
}

struct Curve {
    frames: Vec<Frame>,
    closed: bool,
}

fn spline(points: &[V], closed: bool) -> Vec<V> {
    let n = points.len();
    let mut q = Vec::with_capacity(n + 3);
    q.push(if closed {
        points[n - 1]
    } else {
        points[0].scale(2.0).sub(points[1])
    });
    q.extend_from_slice(points);
    if closed {
        q.extend_from_slice(&points[..2]);
    } else {
        q.push(points[n - 1].scale(2.0).sub(points[n - 2]));
    }
    let mut path = Vec::with_capacity((q.len() - 3) * 40 + 1);
    for w in q.windows(4) {
        let [a, b, c, d] = [w[0], w[1], w[2], w[3]];
        let linear = c.sub(a);
        let quad = a.scale(2.0).sub(b.scale(5.0)).add(c.scale(4.0)).sub(d);
        let cubic = b.scale(3.0).sub(a).sub(c.scale(3.0)).add(d);
        for i in 0..40 {
            let t = i as f64 / 40.0;
            path.push(
                b.scale(2.0)
                    .add(linear.scale(t))
                    .add(quad.scale(t * t))
                    .add(cubic.scale(t * t * t))
                    .scale(0.5),
            );
        }
    }
    path.push(q[q.len() - 2]);
    path
}

fn lerp(a: V, b: V, t: f64) -> V {
    a.scale(1.0 - t).add(b.scale(t))
}

fn index(t: f64) -> (usize, f64) {
    let x = sat(t) * M as f64;
    let i = (x as usize).min(M - 1);
    (i, x - i as f64)
}

impl Curve {
    fn new(points: &[V], closed: bool, soft: bool) -> Self {
        let mut path = if soft {
            spline(points, closed)
        } else {
            points.to_vec()
        };
        if closed && !soft {
            path.push(points[0]);
        }
        let mut lengths = vec![0.0];
        for w in path.windows(2) {
            lengths.push(lengths.last().unwrap() + w[1].sub(w[0]).len());
        }
        let step = lengths.last().unwrap() / M as f64;
        let mut j = 0;
        let p: Vec<_> = (0..=M)
            .map(|i| {
                let x = step * i as f64;
                while j + 2 < path.len() && lengths[j + 1] < x {
                    j += 1;
                }
                lerp(
                    path[j],
                    path[j + 1],
                    (x - lengths[j]) / (lengths[j + 1] - lengths[j]),
                )
            })
            .collect();

        // Parallel transport keeps the cross section continuous through bends.
        let mut frames = Vec::with_capacity(M + 1);
        let mut a = ZERO;
        for i in 0..=M {
            let tangent = if closed && (i == 0 || i == M) {
                p[1].sub(p[M - 1])
            } else {
                p[(i + 1).min(M)].sub(p[i.saturating_sub(1)])
            }
            .unit();
            a = if i == 0 {
                let axis = if tangent.z.abs() < 0.9 {
                    Z
                } else {
                    v(0.0, 1.0, 0.0)
                };
                axis.cross(tangent)
            } else {
                a.sub(tangent.scale(a.dot(tangent)))
            }
            .unit();
            frames.push(Frame {
                p: p[i],
                a,
                b: tangent.cross(a),
            });
        }
        if closed {
            let off = a.dot(frames[0].b).atan2(a.dot(frames[0].a));
            for (i, f) in frames.iter_mut().enumerate() {
                let (s, c) = (-off * i as f64 / M as f64).sin_cos();
                (f.a, f.b) = (
                    f.a.scale(c).add(f.b.scale(s)),
                    f.b.scale(c).sub(f.a.scale(s)),
                );
            }
        }
        Self { frames, closed }
    }

    fn at(&self, t: f64) -> Frame {
        let (i, f) = index(if self.closed { fract(t) } else { t });
        self.between(i, f)
    }

    fn between(&self, i: usize, f: f64) -> Frame {
        let (a, b) = (self.frames[i], self.frames[i + 1]);
        Frame {
            p: lerp(a.p, b.p, f),
            a: lerp(a.a, b.a, f),
            b: lerp(a.b, b.b, f),
        }
    }
}

fn pearl(st: &mut Builder, n: usize, centre: V, radius: f64, spin: f64, gain: f64, tilt: f64) {
    for i in 0..n {
        let d = fib_sphere_point(i, n, 1.0).1.rot_y(spin).rot_x(tilt);
        let r = radius * (0.45 + 0.55 * hash(i, 4));
        st.push(centre.add(d.scale(r)), d, 0.4, gain, 0.0);
    }
}

fn clock(speed: impl Fn(usize) -> f64) -> [f64; M + 1] {
    let mut q = [0.0; M + 1];
    for i in 1..=M {
        q[i] = q[i - 1] + (speed(i) + speed(i - 1)) * 0.5;
    }
    let total = q[M];
    q.map(|x| x / total)
}

struct River {
    curve: Curve,
    q: [f64; M + 1],
    air: [f64; M + 1],
    intervals: [u16; 4 * M],
    grains: Vec<RiverGrain>,
}

struct RiverGrain {
    phase: f64,
    strand: f64,
    spread: f64,
    twist: f64,
    pulse: f64,
}

fn river(j: usize) -> River {
    let row = j as f64 / 8.0;
    let wide = 0.92 + 0.13 * row;
    let y = 7.0 - 40.0 * row;
    let s = row - 0.5;
    let mut pts = Vec::with_capacity(22);
    for x in [
        -44.0_f64, -38.0, -30.0, -21.0, -12.0, -5.0, 0.0, 5.0, 12.0, 21.0, 30.0, 38.0, 44.0,
    ] {
        let h = 15.0 * (PI * 0.80 * (x.abs() / 46.0 + 1e-6).sqrt()).sin();
        pts.push(v(x * wide, y + h, 26.0 * s + 0.8 * h));
    }
    pts.extend([
        v(50.0 - 2.0 * s.abs(), 9.0 - 13.0 * row, 12.0 * s),
        v(52.0 - 4.0 * row, 26.0 - 7.0 * row, 8.0 * s),
        v(45.0 - 3.0 * row, 42.0 - 8.0 * row, 8.0 * s),
        v(30.0, 47.0 - 10.0 * row, 10.0 * s),
        v(16.0 + 3.0 * row, 41.0 - 8.0 * row, 14.0 * s),
        v(0.0, 37.0 - 6.0 * row, 18.0 * s - 8.0),
        v(-26.0, 32.0 - 10.0 * row, 16.0 * s - 8.0),
        v(-44.0 + 4.0 * row, 20.0 - 9.0 * row, 10.0 * s),
        v(-49.5 + 2.0 * s.abs(), 5.0 - 13.0 * row, 12.0 * s),
    ]);
    let curve = Curve::new(&pts, true, true);
    let speed = |i: usize| {
        let p = curve.frames[i].p;
        if p.y > y + 17.0 && p.x < 22.0 {
            0.30
        } else {
            1.0
        }
    };
    let mut window = (0..61).map(|j| speed((j + M - 30) % M)).sum::<f64>();
    let slow: [f64; M + 1] = std::array::from_fn(|i| {
        let average = window / 61.0;
        window += speed((i + 31) % M) - speed((i + M - 30) % M);
        average
    });
    let q = clock(|i| slow[i]);
    let air = slow.map(|x| 1.0 - sat((x - 0.30) / 0.70));
    // The minimum speed is 0.30, so a quarter-step bin crosses at most one interval boundary.
    let mut interval = 0;
    let intervals = std::array::from_fn(|i| {
        let start = i as f64 / (4 * M) as f64;
        while q[interval + 1] <= start {
            interval += 1;
        }
        interval as u16
    });
    let grains = lanes(split(COUNT, 9, j), 2)
        .enumerate()
        .map(|(i, (k, b))| RiverGrain {
            phase: b,
            strand: k as f64,
            spread: hash(i, 2),
            twist: 1.5 * hash(i, 3),
            pulse: 0.18 * (TAU * (3.0 * (b + j as f64 * 0.21))).sin(),
        })
        .collect();
    River {
        curve,
        q,
        air,
        intervals,
        grains,
    }
}

pub fn read(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    static RIVERS: OnceLock<Vec<River>> = OnceLock::new();
    let mut st = Builder::new();
    let front = -52.0 + 104.0 * smooth(0.05, 0.62, u);
    let swell = hump(u, 0.06, 0.18, 0.44, 0.60);
    for (j, r) in RIVERS
        .get_or_init(|| (0..9).map(river).collect())
        .iter()
        .enumerate()
    {
        let row = j as f64;
        for grain in &r.grains {
            let phase = fract(grain.phase + u + row * 0.07);
            let bin = (phase * (4 * M) as f64) as usize;
            let start = r.intervals[bin] as usize;
            let m = start + usize::from(r.q[start + 1] <= phase);
            let f = (phase - r.q[m]) / (r.q[m + 1] - r.q[m]);
            let t = (m as f64 + f) / M as f64;
            let far = r.air[m] * (1.0 - f) + r.air[m + 1] * f;
            let frame = r.curve.between(m, f);
            let loose = 0.75 + (3.0 * far + 1.6 * smooth(20.0, 40.0, frame.p.y)) * grain.spread;
            let (mut p, normal) = frame.braid(
                (grain.strand + far * grain.twist) / 2.0 + 4.0 * t + u,
                loose,
            );
            let crest = swell * bump(p.x - front + 5.0 * (row / 8.0 - 0.5), 9.0) * (1.0 - far);
            p.y += 8.0 * crest;
            p.z += 9.0 * crest;
            let valley = 1.0 - 0.45 * bump(p.x, 4.0) * (1.0 - far);
            let curl = smooth(18.0, 30.0, p.y) * smooth(6.0, 34.0, p.x);
            let body = valley
                * (0.80 + grain.pulse * (1.0 - far))
                * (1.0 - 0.86 * far)
                * (1.0 - 0.45 * curl);
            st.push(
                p,
                normal.add(FACE.scale(0.8)),
                0.35,
                body + 0.42 * crest,
                0.2,
            );
        }
    }
    finish(
        &st,
        &SEATS,
        sway(u, 0.10),
        0.14,
        0.0,
        v(0.0, -3.0, 0.0),
        95.0,
        1.0,
    )
}

fn hand(phase: f64) -> V {
    let (s, c) = (TAU * 4.0 * phase).sin_cos();
    v(
        7.6 * s + 1.6 * c,
        12.5 * c - 2.5 * (TAU * phase + 0.6).cos(),
        0.0,
    )
}

pub fn write(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    static HOME: OnceLock<Curve> = OnceLock::new();
    let home = HOME.get_or_init(|| {
        Curve::new(
            &[
                v(-47.0, -20.0, -16.0),
                v(-52.0, -4.0, -20.0),
                v(-44.0, 16.0, -24.0),
                v(-22.0, 30.0, -22.0),
                v(8.0, 34.0, -12.0),
                v(32.0, 42.0, 0.0),
                v(44.0, 50.0, 4.0),
            ],
            false,
            true,
        )
    });
    let mut st = Builder::new();
    let origin = v(17.0, -20.0, 12.0);
    for (k, b) in lanes(1050, 4) {
        let (age, vis) = run(b + u, 0.004, 0.16, 0.94);
        let h = hand(u - fract(b + u)).scale(1.0 - 0.45 * smooth(0.6, 1.0, age));
        let width = (k as f64 - 1.5) * 1.15;
        let p = origin.add(v(
            -66.0 * age + h.x + 0.62 * width,
            h.y + 3.0 * age + 0.78 * width,
            -30.0 * age + 3.0 * (TAU * (2.0 * age - u)).sin(),
        ));
        let normal = FACE.add(v(width * 0.25, width * 0.2, 0.0));
        st.push(
            p,
            normal,
            0.4,
            vis * (0.66 + 0.55 * (-age / 0.10).exp()),
            0.3,
        );
    }

    let h = hand(u);
    let nib = origin.add(h);
    let top = v(45.0, 45.0, 2.0).add(h.scale(0.30));
    let axis = nib.sub(top).unit();
    let s1 = axis.cross(Z).unit();
    let s2 = axis.cross(s1);
    for (k, b) in lanes(480, 5) {
        let (t, vis) = run(b + 2.0 * u, 0.06, 0.01, 0.94);
        let rad = 3.5 * (1.0 - smooth(0.70, 1.0, t)) * (0.40 + 0.60 * smooth(0.0, 0.45, t));
        let frame = Frame {
            p: top.add(nib.sub(top).scale(t)),
            a: s1,
            b: s2,
        };
        let (p, normal) = frame.braid(k as f64 / 5.0 + 1.5 * t, rad);
        st.push(
            p,
            normal.add(FACE.scale(0.3)),
            0.55,
            vis * (0.80 - 0.18 * smooth(0.75, 1.0, t)),
            0.0,
        );
    }
    for (k, b) in lanes(st.left(), 4) {
        let (t, vis) = run(b + u, 0.12, 0.06, 0.93);
        let (p, normal) = home
            .at(t)
            .braid(k as f64 / 4.0 + t + u, 1.0 + 4.2 * (PI * t).sin().powi(2));
        st.push(p, normal.add(FACE.scale(0.5)), 0.3, vis * 0.46, 0.0);
    }
    finish(
        &st,
        &SEATS,
        sway(u, 0.07),
        0.0,
        0.0,
        v(1.0, -2.0, 0.0),
        95.0,
        1.0,
    )
}

pub fn edit(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    static BEAM: OnceLock<Curve> = OnceLock::new();
    let outline = BEAM.get_or_init(|| {
        Curve::new(
            &[
                v(-35.2, 4.6, 0.0),
                v(35.2, 4.6, 0.0),
                v(36.0, 3.8, 0.0),
                v(36.0, -3.8, 0.0),
                v(35.2, -4.6, 0.0),
                v(-35.2, -4.6, 0.0),
                v(-36.0, -3.8, 0.0),
                v(-36.0, 3.8, 0.0),
            ],
            true,
            false,
        )
    });
    let mut st = Builder::new();
    let off = 1.0 - clasp(u, 0.16, 0.42, 0.72, 0.96);
    let seat = bump(u - 0.345, 0.035);
    let sweep = -45.0 + 90.0 * (smooth(0.05, 0.48, u) - smooth(0.64, 0.97, u));
    let lit = 0.50 + 0.50 * hump(u, 0.03, 0.12, 0.40, 0.52);
    let wave = 62.0 * glide(0.35, 0.74, u);
    let ring = hump(u, 0.33, 0.37, 0.52, 0.70);
    for j in 0..3 {
        let middle = j == 1;
        let way = if middle { -1.0 } else { 1.0 };
        let mut beam = |mut p: V, mut normal: V, mut level: f64, rim, priority| {
            if middle {
                p = p.rot_y(-0.26 * off).add(v(13.0, 0.0, 12.0).scale(off));
                normal = normal.rot_y(-0.26 * off);
            }
            if level > 0.05 {
                let hot = 0.46 * lit * bump(p.x - sweep, 4.5);
                let res =
                    0.50 * ring * bump(p.x.abs() - wave + if middle { 0.0 } else { 7.0 }, 5.0);
                level += hot + res + if middle { 0.30 * seat } else { 0.0 };
            }
            p.y += 23.0 * (1.0 - j as f64);
            st.push(p, normal, rim, level, priority);
        };
        for (z, n, level) in [(7.0_f64, 184, 0.96), (-7.0, 104, 0.44)] {
            for (_, b) in lanes(n, 1) {
                let p = outline.at(way * (b + u)).p.add(Z.scale(z));
                beam(
                    p,
                    v(p.x / 36.0 * 0.5, p.y / 4.6 * 0.6, 0.8 * z.signum()),
                    level,
                    0.7,
                    0.0,
                );
            }
        }
        for (k, b) in lanes(48, 4) {
            let (t, vis) = run(b + u, 0.04, 0.04, 0.95);
            let sx = if k % 2 == 0 { -1.0 } else { 1.0 };
            let sy = if k < 2 { 1.0 } else { -1.0 };
            beam(
                v(sx * 36.0, sy * 4.6, 7.0 - 14.0 * t),
                v(sx, sy * 0.6, 0.4),
                vis * if k < 2 { 0.72 } else { 0.40 },
                0.6,
                0.0,
            );
        }
        for (n, top) in [(92, true), (if j == 0 { 84 } else { 82 }, false)] {
            for (k, b) in lanes(n, 2) {
                let (t, vis) = run(b + u, 0.05, 0.05, 0.95);
                let x = way * (-34.0 + 68.0 * t);
                let row = (k as f64 + 1.0) / 3.0 * 2.0 - 1.0;
                if top {
                    beam(
                        v(x, 4.6, row * 7.0),
                        v(0.0, 1.0, 0.15),
                        vis * 0.34,
                        0.25,
                        0.5,
                    );
                } else {
                    beam(
                        v(x, row * 4.6, 7.0),
                        v(0.0, 0.1, 1.0),
                        vis * 0.60,
                        0.25,
                        0.5,
                    );
                }
            }
        }
    }
    for (k, b) in lanes(st.left(), 3) {
        let (t, vis) = run(b + 2.0 * u, 0.12, 0.12, 0.95);
        let s = 2.0 * t - 1.0;
        let p = v(
            sweep - 7.0 * s * s + 0.9 * (k as f64 - 1.0),
            38.0 * s,
            15.0 + 7.0 * (1.0 - s * s),
        );
        st.push(
            p,
            FACE,
            0.7,
            lit * vis * if k == 1 { 1.0 } else { 0.60 },
            0.2,
        );
    }
    finish(
        &st,
        &SEATS,
        0.44 + sway(u, 0.04),
        0.36,
        0.0,
        ZERO,
        110.0,
        1.0,
    )
}

// A single path follows all twelve edges. The remaining grains flow down the facets.
fn gem(
    st: &mut Builder,
    n: usize,
    centre: V,
    size: f64,
    u: f64,
    gain: f64,
    turn: f64,
    tall: f64,
    prio: f64,
) {
    static EDGES: OnceLock<Curve> = OnceLock::new();
    let edges = EDGES.get_or_init(|| {
        let x = v(1.0, 0.0, 0.0);
        let y = v(0.0, 1.0, 0.0);
        let (nx, ny, nz) = (x.scale(-1.0), y.scale(-1.0), Z.scale(-1.0));
        Curve::new(&[x, y, Z, ny, nz, y, nx, ny, x, Z, nx, nz], true, false)
    });
    let m = (0.58 * n as f64) as usize;
    let place = |p: V| centre.add(v(p.x, p.y * tall, p.z).rot_y(turn).scale(size));
    for (_, b) in lanes(m, 1) {
        let p = edges.at(b + u).p;
        st.push(place(p), p.rot_y(turn), 0.8, gain, 0.0);
    }
    for (i, (_, b)) in lanes(n - m, 1).enumerate() {
        let (q, vis) = run(b * 7.0 + u, 0.08, 0.10, 0.95);
        let (s, c) = (TAU * hash(i, 5)).sin_cos();
        let r = q / (s.abs() + c.abs());
        let pole = if i % 2 == 0 { 1.0 } else { -1.0 };
        let p = v(c * r, pole * (1.0 - q), s * r);
        let normal = v(c.signum(), pole / tall, s.signum()).rot_y(turn);
        st.push(place(p), normal, 0.2, 0.72 * vis * gain, prio);
    }
}

fn shock(
    st: &mut Builder,
    n: usize,
    centre: V,
    u: f64,
    at: f64,
    r0: f64,
    r1: f64,
    yaw: f64,
    pitch: f64,
    gain: f64,
) {
    let grow = clasp(u, at, at + 0.27, 0.80, 0.97);
    let vis = hump(u, at - 0.03, at + 0.01, at + 0.08, at + 0.27);
    let radius = r0 + (r1 - r0) * grow;
    for (_, b) in lanes(n, 1) {
        let d = circle(TAU * (b + u)).rot_x(-pitch).rot_y(-yaw);
        st.push(
            centre.add(d.scale(radius)),
            d.add(FACE.scale(0.4)),
            0.6,
            gain * vis,
            0.0,
        );
    }
}

pub fn search_files(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut st = Builder::new();
    let (yaw, pitch) = (-0.30 + sway(u, 0.04), 0.30);
    let shut = clasp(u, 0.12, 0.42, 0.70, 0.94);
    let seat = bump(u - 0.355, 0.035);
    let go = clasp(u, 0.04, 0.36, 0.72, 0.98);
    let target = v(3.0, -1.0, 0.0);
    let eye =
        target
            .add(v(-13.0, 11.0, 0.0).scale(1.0 - go))
            .add(v(0.0, 6.0 * (PI * go).sin(), 12.0));
    let radius = 32.0 - 1.5 * shut;
    let opening = 24.0 - 11.0 * shut;
    for (j, m, gain) in [(0.0, 64, 0.92), (1.0, 38, 0.30)] {
        for (blade, b) in lanes(7 * m, 7) {
            let s = fract(b + u);
            let dive = smooth(0.12, 0.72, s);
            let r = radius - 1.6 * j + (opening + 2.6 * j - radius + 1.6 * j) * dive;
            let a = -(TAU * blade as f64 / 7.0
                + 0.45 * shut
                + 0.50 * s
                + (0.85 + 0.35 * shut) * dive
                + 2.6 * sat(s - 0.60));
            let lip = 5.0 * (PI * dive * 0.5).cos() - 5.0 * dive;
            let d = circle(a);
            let mut lvl = hump(s, 0.01, 0.06, 0.90, 0.99) * gain;
            if lvl > 0.1 {
                lvl += 0.22 * seat * dive;
            }
            st.push(
                eye.add(d.scale(r)).add(Z.scale(lip)),
                d.scale(0.5).add(Z.scale(0.8)),
                0.6,
                lvl,
                0.0,
            );
        }
    }
    for (k, b) in lanes(210, 2) {
        let d = circle(-TAU * (b + u));
        let r = radius + 1.2 + 2.0 * k as f64;
        st.push(
            eye.add(d.scale(r)).add(Z.scale(5.0)),
            d.scale(0.6).add(FACE),
            0.7,
            if k == 0 { 0.30 } else { 0.90 },
            0.0,
        );
    }
    for (k, b) in lanes(126, 3) {
        let (t, vis) = run(b + u, 0.45, 0.05, 0.95);
        let out = radius + 27.0 - 22.5 * t;
        let side = (k as f64 - 1.0) * (1.7 + 1.3 * (1.0 - t));
        let offset = v(0.69, 0.72, 0.0).scale(side);
        let p = eye
            .add(v(0.72, -0.69, 0.0).scale(out))
            .add(offset)
            .add(Z.scale(4.0));
        st.push(p, offset.scale(0.4).add(FACE), 0.5, vis * 0.90, 0.0);
    }
    gem(
        &mut st,
        190,
        target,
        5.0 + 4.2 * shut,
        u,
        0.38 + 0.80 * shut + 0.34 * seat,
        TAU * u,
        1.2,
        0.5,
    );
    shock(&mut st, 180, target, u, 0.365, 11.0, 44.0, yaw, pitch, 0.80);
    for (k, b) in lanes(st.left(), 12) {
        let (shelf, row) = (k / 3, k % 3);
        let x = 3.0 * b;
        let phase =
            (x.floor() + (0.42 + 0.14 * (k % 4) as f64) * fract(x)) / 3.0 + 0.137 * k as f64;
        let (t, vis) = run(phase + u, 0.08, 0.08, 0.94);
        let way = if shelf % 2 == 0 { 1.0 } else { -1.0 };
        let p = v(
            way * (-48.0 + 96.0 * t),
            33.0 - 22.0 * shelf as f64,
            -26.0 + 15.0 * row as f64,
        );
        let near = (p.x - eye.x).hypot(p.y - eye.y);
        let seen = 1.0 - smooth(opening - 3.0, opening + 5.0, near);
        st.push(p, v(0.0, 1.0, 0.4), 0.2, vis * (0.36 + 0.24 * seen), 0.3);
    }
    finish(&st, &SEATS, yaw, pitch, 0.0, v(-1.0, 1.0, 0.0), 80.0, 1.0)
}

pub fn command(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    static JAWS: OnceLock<[Curve; 2]> = OnceLock::new();
    let jaws = JAWS.get_or_init(|| {
        [-1.0, 1.0].map(|s| {
            Curve::new(
                &[
                    v(-6.5 * s, 43.0, 0.0),
                    v(33.0 * s, 4.0, 0.0),
                    v(33.0 * s, -4.0, 0.0),
                    v(-6.5 * s, -43.0, 0.0),
                ],
                false,
                false,
            )
        })
    });
    let mut st = Builder::new();
    let (yaw, pitch) = (0.70 + sway(u, 0.05), 0.27);
    let shut = clasp(u, 0.06, 0.36, 0.68, 0.95);
    let part = 1.0 - shut;
    let seat = bump(u - 0.30, 0.035);
    let beat = (0.5 + 0.5 * (TAU * 4.0 * (u - 0.125)).cos()).powi(3);
    let corners = [
        (4.0, 3.2, 1.0),
        (-4.0, 3.2, 0.92),
        (4.0, -3.2, 0.50),
        (-4.0, -3.2, 0.36),
        (1.5, 3.8, 0.52),
        (-1.5, 3.8, 0.52),
    ];
    for (side, jaw) in [-1.0, 1.0].into_iter().zip(jaws) {
        let angle = -0.42 * side * part;
        let shift = v(side * 5.5 * part, 0.0, side * (4.3 + 15.0 * part));
        for (k, b) in lanes(516, 6) {
            let (t, vis) = run(b + if side > 0.0 { u } else { u + 0.5 }, 0.03, 0.03, 0.95);
            let frame = jaw.at(t);
            let out = frame.a.scale(frame.a.dot(frame.p).signum());
            let (w, d, glow) = corners[k];
            let p = frame
                .p
                .add(out.scale(w))
                .add(Z.scale(d))
                .rot_y(angle)
                .add(shift);
            let normal = out
                .scale(w.signum() * 0.7)
                .add(Z.scale(d.signum() * 0.75))
                .rot_y(angle);
            let wave = bump(wrap((t - 0.5).abs() - 0.5 * fract(4.0 * u)), 0.07);
            st.push(
                p,
                normal,
                0.55,
                vis * (0.86 * glow + 0.26 * wave * shut + 0.34 * seat),
                0.1,
            );
        }
    }
    gem(
        &mut st,
        210,
        ZERO,
        8.0 + 2.2 * part + 1.6 * beat * shut,
        u,
        0.78 + 0.25 * beat + 0.30 * seat,
        TAU * u,
        1.25,
        0.6,
    );
    let w = u - 0.80 / (4.0 * TAU) * (4.0 * TAU * u).sin() + 0.375;
    for (i, (k, b)) in lanes(340, 4).enumerate() {
        let ph = fract(k as f64 / 4.0 + w);
        let fin = i / 4 % 4;
        let q = fract(b * 5.0);
        let r = 4.6
            * if q < 0.3 {
                q / 0.3
            } else {
                ((1.0 - q) / 0.7).powf(1.5)
            };
        let d = circle(TAU * fin as f64 / 4.0 + 0.6 * TAU / 4.0);
        let p = d.scale(r).add(Z.scale(-56.0 + 114.0 * ph - 30.0 * q + 9.0));
        let vis = hump(ph, 0.02, 0.16, 0.80, 0.97);
        let gain = vis * (0.62 + 0.42 * shut) * (1.0 - 0.72 * smooth(0.2, 1.0, q));
        st.push(
            p,
            d.add(Z.scale(0.8)),
            0.6,
            gain,
            if q > 0.35 { 0.6 } else { 0.0 },
        );
    }
    let n = st.left();
    shock(&mut st, n, ZERO, u, 0.31, 14.0, 44.0, yaw, pitch, 0.72);
    finish(&st, &SEATS, yaw, pitch, 0.0, ZERO, 140.0, 1.0)
}

pub fn web(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut st = Builder::new();
    let turn = sway(u, 0.35);
    let (pitch, roll) = (0.42, -0.28);
    let shade = |d: V| 0.16 + 0.84 * smooth(-0.30, 0.60, d.rot_x(pitch).z);
    let latitudes = [
        (-0.92, 130, 1.0),
        (-0.46, 210, -1.0),
        (0.0, 240, 1.0),
        (0.46, 210, -1.0),
        (0.92, 130, 1.0),
    ];
    for (j, (lat, n, way)) in latitudes.into_iter().enumerate() {
        for (k, b) in lanes(n, 2) {
            let a = TAU * (b + way * u);
            let y = lat
                + (k as f64 - 0.5) * 0.085
                + 0.045 * (4.0 * a - TAU * way * 2.0 * u + 2.5 * k as f64).sin();
            let (sy, cy) = y.sin_cos();
            let (s, c) = a.sin_cos();
            let d = v(cy * c, sy, cy * s);
            let surge = 0.40 * bump(wrap(b - way * u + j as f64 * 0.3), 0.09);
            st.push(d.scale(36.0), d, 0.35, shade(d) * (0.66 + surge), 0.3);
        }
    }
    for j in 0..3 {
        let way = if j % 2 == 1 { 1.0 } else { -1.0 };
        for (_, b) in lanes(136, 1) {
            let (s, c) = (TAU * (b + way * u)).sin_cos();
            let d = v(s, c, 0.0).rot_y(PI * (j as f64 + 0.4) / 3.0 + turn);
            st.push(d.scale(36.0), d, 0.35, shade(d) * 0.58, 0.0);
        }
    }
    let total = st.left();
    let back = |d: V| d.rot_x(-pitch).rot_z(-roll);
    for (j, (a0, a1)) in [(200.0, 100.0), (75.0, -15.0), (-40.0, -135.0)]
        .into_iter()
        .enumerate()
    {
        let n = split(total, 3, j);
        for i in 0..n {
            let lag = ((i as f64 + 0.5) / n as f64).powf(1.15);
            let ph = fract(u - j as f64 / 3.0 - 0.36 * lag);
            let go = sat(ph / 0.42);
            let vis = hump(go, 0.0, 0.05, 0.93, 1.0);
            let t = go * (1.0 - smooth(0.45, 1.0, ph));
            let q = (a0 + (a1 - a0) * t).to_radians();
            let rise = (PI * t).sin();
            let wide = 2.4 * lag * rise;
            let (s, c) = (TAU * hash(i, 3)).sin_cos();
            let d = circle(q).scale(0.90).add(Z.scale(0.44));
            let p = d
                .scale(36.5 + (17.0 - 4.0 * lag) * rise + wide * c)
                .add(Z.scale(wide * s));
            st.push(back(p), back(d), 0.5, vis * (1.05 - 0.62 * lag), 0.2);
        }
    }
    finish(&st, &SEATS, 0.0, pitch, roll, ZERO, 130.0, 0.98)
}

fn coil() -> Curve {
    let path: Vec<_> = (0..1600)
        .map(|i| {
            let a = TAU * 4.0 / 1599.0 * i as f64;
            let f = a / (TAU * 4.0);
            let p = 16.0 - 9.0 * f;
            let d = circle(a);
            let r = (d.x.abs().powf(p) + d.y.abs().powf(p)).powf(-1.0 / p) * (0.96 - 0.50 * f);
            d.scale(r)
        })
        .collect();
    Curve::new(&path, false, false)
}

pub fn skill(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    static COIL: OnceLock<Curve> = OnceLock::new();
    let curve = COIL.get_or_init(coil);
    let mut st = Builder::new();
    let part = 1.0 - hump(u, 0.10, 0.36, 0.70, 0.96);
    let seat = bump(u - 0.375, 0.035);
    for axis in 0..3 {
        let orient = |p: V| match axis {
            0 => v(p.z, p.x, p.y),
            1 => v(p.y, p.z, p.x),
            _ => p,
        };
        for (_, b) in lanes(440, 1) {
            let (t, vis) = run(b + u, 0.03, 0.10, 0.94);
            let p = curve.at(t).p;
            let deep = 1.0 - p.x.abs().max(p.y.abs());
            let rise = 23.5 + 13.0 * part - 1.4 * seat + 3.0 * smooth(0.0, 0.16, deep)
                - 9.0 * smooth(0.18, 0.62, deep);
            let pos = orient(p.scale(23.5).rot_z(0.85 * part).add(Z.scale(rise)));
            let normal = orient(p.scale(if deep < 0.14 { 0.7 } else { -0.6 }).add(Z));
            let wave = bump(wrap(t - 2.0 * u), 0.06);
            let gain = vis * (0.80 - 0.30 * smooth(0.2, 0.6, deep) + 0.32 * wave + 0.35 * seat);
            st.push(pos, normal, 0.45, gain, 0.1);
        }
    }
    pearl(
        &mut st,
        230,
        ZERO,
        9.0 + 2.5 * part,
        TAU * 2.0 * u,
        0.80 + 0.30 * part + 0.35 * seat,
        0.5,
    );
    let grow = hump(u, 0.37, 0.66, 0.78, 0.97);
    let vis = 1.0 - 0.97 * hump(u, 0.52, 0.72, 0.96, 1.0);
    for (k, b) in lanes(st.left(), 2) {
        let r = 14.0 + 36.0 * grow + 1.6 * k as f64;
        let d = circle(TAU * (b + u)).rot_x(-0.615).rot_y(0.785);
        st.push(d.scale(r), d.add(FACE.scale(0.4)), 0.6, 0.72 * vis, 0.0);
    }
    finish(
        &st,
        &SEATS,
        -0.785 + sway(u, 0.05),
        0.615,
        0.0,
        ZERO,
        150.0,
        1.0,
    )
}

struct Filament {
    curve: Curve,
    spots: [(V, f64); 2],
}

fn recall(j: usize) -> Filament {
    let a0 = TAU * j as f64 / 6.0;
    let mut pts = Vec::with_capacity(13);
    for (y, r, turn) in [
        (-31.0, 33.0, 0.0),
        (-23.0, 38.0, 0.10),
        (-14.0, 34.0, 0.22),
        (0.0, 43.0, 0.36),
        (14.0, 35.0, 0.50),
        (23.0, 38.0, 0.62),
        (31.0, 33.0, 0.72),
        (37.0, 18.0, 0.86),
        (30.0, 5.0, 1.0),
        (10.0, 2.5, 1.0),
        (-10.0, 2.5, 1.0),
        (-30.0, 5.0, 1.0),
    ] {
        let (s, c) = (a0 + 2.2 * turn).sin_cos();
        pts.push(v(r * c, y, 0.80 * r * s));
    }
    pts.push(v(
        18.0 * (a0 - 0.35).cos(),
        -37.0,
        0.80 * 18.0 * (a0 - 0.35).sin(),
    ));
    let curve = Curve::new(&pts, true, true);
    let spots = [-15.5, 15.5].map(|y| {
        let distance = |p: V| (p.y - y).abs() + if p.x.hypot(p.z) < 20.0 { 1000.0 } else { 0.0 };
        let (i, frame) = curve.frames[..M / 2]
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| distance(a.p).total_cmp(&distance(b.p)))
            .unwrap();
        (frame.p, i as f64 / M as f64)
    });
    Filament { curve, spots }
}

pub fn memory(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    static FILAMENTS: OnceLock<[Filament; 6]> = OnceLock::new();
    let filaments = FILAMENTS.get_or_init(|| std::array::from_fn(recall));
    let mut st = Builder::new();
    for (j, (y, r, n)) in [(-31.0, 33.0, 270), (0.0, 43.0, 330), (31.0, 33.0, 270)]
        .into_iter()
        .enumerate()
    {
        let way = if j == 1 { -1.0 } else { 1.0 };
        for (k, b) in lanes(n, 3) {
            let a = TAU * (b + way * u);
            let rr = r * (1.0 - 0.13 * k as f64);
            let p = v(
                rr * a.cos(),
                y + 1.8 * (2.0 * a + TAU * u + 2.0 * j as f64).sin() - 1.2 * k as f64,
                0.80 * rr * a.sin(),
            );
            let glide = 0.16 * (a - TAU * way * 2.0 * u).sin();
            st.push(
                p,
                v(-0.25, 0.85, 0.5),
                0.4,
                (0.86 - 0.20 * k as f64) * (0.84 + glide),
                0.3,
            );
        }
    }
    for (j, f) in filaments.iter().enumerate() {
        for (k, b) in lanes(122, 2) {
            let t = fract(b + u);
            let (p, normal) = f.curve.at(t).braid(k as f64 / 2.0 + 6.0 * t + u, 1.2);
            let core = 1.0 - smooth(6.0, 16.0, p.x.hypot(p.z / 0.8));
            let spark = bump(wrap(t - u - j as f64 / 6.0), 0.05);
            st.push(
                p,
                normal.add(FACE.scale(0.4)),
                0.5,
                0.74 - 0.38 * core + 0.55 * spark * (1.0 - core),
                0.0,
            );
        }
    }
    let left = st.left();
    for (j, f) in filaments.iter().enumerate() {
        for (i, (p, t)) in f.spots.into_iter().enumerate() {
            let hit = bump(wrap(t - u - j as f64 / 6.0), 0.07);
            pearl(
                &mut st,
                split(left, 12, 2 * j + i),
                p,
                2.7,
                TAU * u,
                0.95 + 0.40 * hit,
                j as f64,
            );
        }
    }
    finish(&st, &SEATS, sway(u, 0.16), 0.36, 0.0, ZERO, 62.0, 1.0)
}

// The two Pass 2 braids share a trunk at both ends of the fork.
pub fn git(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    static PATHS: OnceLock<[Curve; 2]> = OnceLock::new();
    let paths = PATHS.get_or_init(|| {
        [
            Curve::new(
                &[
                    v(-19.0, -53.0, 0.0),
                    v(-19.0, -34.0, 0.0),
                    v(-20.0, -16.0, -6.0),
                    v(-20.0, 0.0, -10.0),
                    v(-20.0, 16.0, -6.0),
                    v(-19.0, 34.0, 0.0),
                    v(-19.0, 53.0, 0.0),
                ],
                false,
                true,
            ),
            Curve::new(
                &[
                    v(-19.0, -53.0, 0.0),
                    v(-19.0, -40.0, 0.0),
                    v(-15.0, -30.0, 3.0),
                    v(0.0, -24.0, 12.0),
                    v(16.0, -19.0, 20.0),
                    v(22.0, -10.0, 23.0),
                    v(23.0, 0.0, 24.0),
                    v(22.0, 10.0, 23.0),
                    v(16.0, 19.0, 20.0),
                    v(0.0, 24.0, 12.0),
                    v(-15.0, 30.0, 3.0),
                    v(-19.0, 40.0, 0.0),
                    v(-19.0, 53.0, 0.0),
                ],
                false,
                true,
            ),
        ]
    });
    let mut st = Builder::new();
    for (curve, n, shift) in [(&paths[0], 500, 0.0), (&paths[1], 700, 0.5)] {
        for (k, b) in lanes(n, 4) {
            let (t, vis) = run(b + u, 0.08, 0.08, 0.94);
            let apart = hump(t, 0.16, 0.30, 0.70, 0.84);
            let (p, normal) = curve
                .at(t)
                .braid((k as f64 + shift) / 4.0 + 2.0 * t + u, 3.6 - 0.9 * apart);
            let surge = bump(wrap(t - u), 0.06) + bump(wrap(t - u - 0.5), 0.06);
            st.push(
                p,
                normal.add(FACE.scale(0.3)),
                0.45,
                vis * (0.52 + 0.28 * apart + 0.34 * surge),
                0.2,
            );
        }
    }
    let commits = [
        v(-19.0, -36.0, 2.0),
        v(-20.0, 0.0, -8.0),
        v(23.0, 0.0, 25.0),
        v(-19.0, 36.0, 2.0),
    ];
    for (j, p) in commits.into_iter().enumerate() {
        let way = if j % 2 == 0 { -1.0 } else { 1.0 };
        for (k, b) in lanes(92, 2) {
            let d = circle(TAU * (b + way * u));
            let r = 7.6 + 1.5 * k as f64;
            st.push(
                p.add(d.scale(r)).add(Z.scale(4.0)),
                d.add(FACE.scale(0.7)),
                0.5,
                0.95,
                0.0,
            );
        }
    }
    let n = st.left() / 2;
    for (j, curve) in paths.iter().enumerate() {
        for i in 0..n {
            let lag = hash(i, 6);
            let (t, vis) = run(u + 0.5 * j as f64 - 0.10 * lag.powf(1.5), 0.08, 0.08, 0.92);
            let r = 4.0 * hash(i, 3).sqrt() * (1.0 - 0.75 * lag);
            let (p, d) = curve.at(t).braid(hash(i, 2) + 2.0 * u, r);
            st.push(
                p.add(Z.scale(3.0)),
                d.add(FACE),
                0.4,
                vis * (1.12 - 0.62 * lag),
                0.0,
            );
        }
    }
    finish(
        &st,
        &SEATS,
        sway(u, 0.14),
        0.0,
        0.0,
        v(-1.0, 0.0, 0.0),
        95.0,
        0.95,
    )
}

pub fn threads(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut st = Builder::new();
    let (yaw, pitch) = (sway(u, 0.05), 0.80);
    let seat = bump(u - 0.375, 0.035);
    gem(
        &mut st,
        270,
        ZERO,
        15.0 + seat,
        u,
        0.84 + 0.34 * seat,
        TAU * u,
        1.25,
        0.4,
    );
    for (r, tx, tz, phase, call) in [
        (32.0, 0.10, 0.30, 0.05, 0.08),
        (38.5, 0.00, 0.22, 0.385, 0.19),
        (45.0, -0.08, 0.14, 0.72, 0.30),
    ] {
        let orbit = |a: f64| v(a.cos(), 0.0, a.sin()).scale(r).rot_x(tx).rot_z(tz);
        let a0 = TAU * (phase + u);
        let at = orbit(a0);
        let link = hump(u, call, call + 0.05, 0.66, 0.78);
        let ping = bump(u - call - 0.065, 0.028);
        gem(
            &mut st,
            150,
            at,
            8.8 + ping,
            u,
            0.74 + 0.14 * link + 0.40 * ping + 0.22 * seat,
            -TAU * u,
            1.25,
            0.4,
        );
        for (_, b) in lanes(200, 1) {
            let a = TAU * (b + u);
            let p = orbit(a);
            let behind = (a0 - a).rem_euclid(TAU) / TAU;
            let gap = 1.0 - bump(wrap(behind), 0.035);
            st.push(
                p,
                p.scale(0.5 / 40.0).add(FACE),
                0.5,
                gap * (0.30 + 0.55 * (-behind / 0.13).exp()),
                0.0,
            );
        }
        let e = at.unit();
        let (start, end) = (e.scale(11.0), at.sub(e.scale(7.0)));
        let lift = v(0.0, 0.10 * r, 0.0);
        let head = glide(call, call + 0.07, u) * 1.15;
        for (k, b) in lanes(72, 2) {
            let t = fract(b + 3.0 * u);
            let arc = lerp(start, end, t).add(lift.scale(4.0 * t * (1.0 - t)));
            let p = arc.add(v(0.0, 1.5, 0.0).scale(k as f64 - 0.5));
            let lit = (1.0 - smooth(head - 0.12, head, t))
                * link
                * (0.50 + 0.42 * bump(wrap(2.0 * t - 6.0 * u), 0.12));
            st.push(p, FACE, 0.6, lit * hump(t, 0.0, 0.05, 0.95, 1.0), 0.0);
        }
    }
    let n = st.left();
    shock(&mut st, n, ZERO, u, 0.37, 19.0, 47.0, yaw, pitch, 0.60);
    finish(&st, &SEATS, yaw, pitch, 0.0, ZERO, 100.0, 1.0)
}

pub fn messages(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    let mut st = Builder::new();
    let flap = sway(u, 3.0);
    let nose = v(52.0, 0.0, 0.0);
    let keel = v(-16.0, -24.0, 4.0);
    for s in [1.0, -1.0] {
        let tip = v(-40.0, 5.0 + flap, 44.0 * s);
        let fold = v(-2.0, 0.0, 2.0 * s);
        let n = fold.sub(nose).cross(tip.sub(nose));
        let normal = n.scale(n.y.signum()).unit();
        let side = if s < 0.0 { 1.05 } else { 0.66 };
        let wing: [_; 8] = std::array::from_fn(|k| {
            let w = k as f64 / 7.0;
            (lerp(fold, tip, w).sub(nose), 2.2 * (PI * w).sin())
        });
        for (k, b) in lanes(500, 8) {
            let (t, vis) = run(b + u, 0.05, 0.10, 0.94);
            let (direction, height) = wing[k];
            let p =
                nose.add(direction.scale(t))
                    .add(v(0.0, height * (TAU * (t - u)).sin() * t, 0.0));
            let rim = if k == 0 || k == 7 { 1.0 } else { 0.0 };
            let gust = bump(wrap(t - 2.0 * u), 0.10);
            let gain = side * vis * (0.30 + 0.42 * t + 0.40 * rim + 0.36 * gust * t);
            st.push(p, normal, 0.35 + 0.3 * rim, gain, 0.2);
        }
    }
    for (k, b) in lanes(290, 5) {
        let (t, vis) = run(b + u, 0.05, 0.08, 0.94);
        let end = lerp(v(-2.0, 0.0, 2.0), keel, k as f64 / 4.0);
        let gain = vis * (0.26 + 0.26 * t + if k == 4 { 0.34 } else { 0.0 });
        st.push(
            nose.add(end.sub(nose).scale(t)),
            v(0.0, -0.2, 1.0),
            0.4,
            gain,
            0.0,
        );
    }
    for i in 0..st.left() {
        let beat = (i % 4) as f64;
        let (t, vis) = run(u - beat / 4.0 - 0.34 * hash(i, 1), 0.12, 0.55, 0.80);
        let (s, c) = (TAU * (hash(i, 2) + u)).sin_cos();
        let r = (2.0 + 6.5 * t) * hash(i, 3).sqrt();
        let p = v(
            -10.0 - 32.0 * t,
            1.0 + 24.0 * t.powf(1.4) + r * s,
            20.0 * (beat / 1.5 - 1.0) + r * c,
        );
        st.push(p, FACE, 0.4, vis * 0.95, 0.0);
    }
    finish(
        &st,
        &SEATS,
        0.30,
        0.92 + sway(u, 0.07),
        0.42,
        v(2.0, -3.0, 0.0),
        130.0,
        0.96,
    )
}

pub fn interrupt(u: f64) -> RawPose {
    static SEATS: Seats = OnceLock::new();
    static CLOCK: OnceLock<[f64; M + 1]> = OnceLock::new();
    let mut st = Builder::new();
    let shut = hump(u, 0.24, 0.33, 0.70, 0.90);
    let clash = hump(u, 0.30, 0.34, 0.42, 0.72);
    let q = CLOCK
        .get_or_init(|| clock(|i| 1.0 - 0.95 * hump(i as f64 / M as f64, 0.27, 0.34, 0.68, 0.88)));
    let (i, f) = index(u);
    let now = 2.0 * (q[i] * (1.0 - f) + q[i + 1] * f);
    for (k, b) in lanes(1080, 6) {
        let (t, vis) = run(b + now, 0.12, 0.12, 0.94);
        let x = -49.0 + 98.0 * t;
        let left = 1.0 - smooth(-4.0, 4.0, x);
        let pile = shut * left * bump(x + 16.0, 8.0);
        let fall = shut * (1.0 - left);
        let r =
            9.0 + 2.0 * (TAU * (x / 60.0)).sin() + 8.0 * pile + 6.0 * fall * smooth(0.0, 40.0, x);
        let (s, c) = (TAU * (k as f64 / 6.0 + 1.6 * t + u)).sin_cos();
        let p = v(x - 3.0 * pile, r * s, r * c);
        let gap = 1.0 - shut * bump(x, 7.0);
        let gain = vis * gap * (0.70 + 0.55 * pile * (0.4 + clash)) * (1.0 - 0.80 * fall);
        st.push(p, v(0.0, s, c).add(FACE.scale(0.3)), 0.4, gain, 0.3);
    }
    for sign in [1.0, -1.0] {
        let half = 13.0 + 25.0 * shut;
        let mid = sign * 35.0 * (1.0 - shut);
        for (k, b) in lanes(356, 5) {
            let (s, c) = (TAU * (b + sign * u)).sin_cos();
            let lane = k as f64 / 4.0 - 0.5;
            let tri = 2.0 * c.clamp(-1.0, 1.0).asin() / PI;
            let taper = 1.0 - 0.75 * tri.abs().powi(6);
            let p = v(
                -sign * 8.0 + lane * (3.2 + 1.8 * shut) * taper,
                mid + half * tri,
                3.0 + (4.0 + 3.0 * shut) * s * taper,
            );
            let hot = clash * bump(p.y, 15.0);
            st.push(
                p,
                v(lane * 2.0, 0.0, 0.8),
                0.5,
                0.66 + 0.14 * shut + 0.35 * hot,
                0.0,
            );
        }
    }
    finish(
        &st,
        &SEATS,
        0.30 + sway(u, 0.05),
        0.06,
        0.0,
        ZERO,
        95.0,
        1.0,
    )
}
