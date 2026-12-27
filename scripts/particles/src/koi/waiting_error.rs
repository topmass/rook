//! The waiting koi curls into a question mark over a pearl. The error vortex sinks below the water.
use super::carp::{Fleck, carp};
use super::common::*;
use std::sync::OnceLock;

const TICKS: usize = 360;
const KOI: usize = 1340;
const PEARL: usize = KOI + 210;
/// The pearl is the dot of the question mark.
const DOT: V = V::new(1.0, 35.5, 0.0);
const DOT_R: f64 = 7.6;

/// The spine of the question mark, one point per pixel from the snout, and the koi that lies on it.
fn question() -> &'static (Vec<V>, Vec<Fleck>) {
    static QUESTION: OnceLock<(Vec<V>, Vec<Fleck>)> = OnceLock::new();
    QUESTION.get_or_init(|| {
        const KNOTS: [(f64, f64); 12] = [
            (1.0, 28.0), (1.0, 17.0), (2.0, 7.0), (8.0, -3.0), (17.0, -12.0), (21.0, -24.0),
            (17.0, -36.0), (6.0, -43.0), (-7.0, -42.0), (-17.0, -34.0), (-21.5, -22.0), (-21.0, -8.0),
        ];
        let knot = |i: usize| V::new(KNOTS[i].0, KNOTS[i].1, 0.0);
        let mut path = Vec::new();
        for i in 1..KNOTS.len() - 2 {
            let (a, b, c, d) = (knot(i - 1), knot(i), knot(i + 1), knot(i + 2));
            for k in 0..40 {
                path.push(bez(b, b.add(c.sub(a).scale(1.0 / 6.0)), c.sub(d.sub(b).scale(1.0 / 6.0)), c, k as f64 / 40.0));
            }
        }
        let mut spine = vec![path[0]];
        let mut walked = 0.0;
        for pair in path.windows(2) {
            let step = pair[1].sub(pair[0]).len2();
            while walked + step >= spine.len() as f64 {
                spine.push(between(pair[0], pair[1], (spine.len() as f64 - walked) / step));
            }
            walked += step;
        }
        (spine, carp(KOI))
    })
}

/// Place of a waiting grain along the koi: 0 at the snout and 1 at the tail. The pearl lands last.
pub fn waiting_aft(i: usize) -> f64 {
    question().1.get(i).map_or(1.0, |f| 0.9 * sat(f.s))
}

fn waiting_grain(i: usize, t: f64) -> KoiState {
    let (spine, koi) = question();
    // Once per loop the koi draws back, then nods to the pearl. The pearl answers with light and a ring.
    let since = t - 0.42 * TAU;
    let nod = bell(since, 0.44) - 0.36 * bell(since + 1.02, 0.42);
    let answer = bell(since - 0.55, 0.62);
    if let Some(f) = koi.get(i) {
        let wave = 3.0 * t;
        let long = spine.len() as f64 - 1.0;
        let (along, off) = f.swim(long, 4.2 + 0.7 * t.sin(), wave, 0.42 * (2.0 * t + 0.4 * f.c.signum()).sin() - 0.30 * nod);
        let at = along - 3.6 * nod;
        let k = at.clamp(0.0, long - 1.001) as usize;
        let ahead = spine[k].sub(spine[k + 1]);
        let base = spine[k].add(ahead.scale(k as f64 - at));
        // A softened normal keeps the outside of the bend smooth.
        let (a, b) = (spine[k.saturating_sub(5)], spine[(k + 6).min(spine.len() - 1)]);
        let dir = a.sub(b).unit2();
        let p = base.add(V::new(dir.y, -dir.x, 0.0).scale(0.96 * off));
        let glide = bell(f.s - fract(0.5 + t / TAU) * 1.5 + 0.25, 0.11);
        let d = f.d * (0.72 + 0.34 * glide * (1.0 - f.fin));
        let z = f.h * long * 0.8;
        return KoiState::simple(p.x, p.y - 0.25 * z, 0.0, 0.0, d * even(i), z / 48.0, f.tone);
    }
    if i < PEARL {
        let j = i - KOI;
        let y = 1.0 - 2.0 * (j as f64 + 0.5) / (PEARL - KOI) as f64;
        let r = (1.0 - y * y).sqrt();
        let (sin, cos) = (j as f64 * 2.399_963_229_728_653).sin_cos();
        let (x, z) = (r * cos, r * sin);
        let shine = (-0.45 * x - 0.60 * y + 0.66 * z).max(0.0);
        let d = 0.05 + 0.34 * (1.0 - z.abs()).powi(2) + 0.95 * shine.powi(4) + (0.14 + 0.55 * shine) * answer;
        return KoiState::simple(DOT.x + DOT_R * x, DOT.y + DOT_R * y, 0.0, 0.0, d * even(i), 0.16 * z, 2);
    }
    let j = i - PEARL;
    let a = TAU * ((j / 2) as f64 + 0.5) * 2.0 / (COUNT - PEARL) as f64;
    let age = sat((since - 0.30 - 0.85 * (j % 2) as f64) / 2.5);
    let r = DOT_R + 4.0 + 34.0 * (1.0 - sq(1.0 - age));
    let d = 0.44 * ramp(age, 0.0, 0.16) * ramp(age, 1.0, 0.35) * (0.70 + 0.30 * a.sin());
    KoiState::simple(DOT.x + r * a.cos(), DOT.y + 2.0 + 0.27 * r * a.sin(), 0.0, 0.0, d, 0.2 * a.sin(), 1)
}

/// Large grains carry more light, so they take a lower gain.
fn even(i: usize) -> f64 {
    (if sparkle(i as u32) { 0.42 } else { 1.21 }) / (1.0 + 0.80 * salt(i as u32))
}

fn waiting_frame(n: usize, frame: &mut [KoiState]) {
    let t = TAU * n as f64 / TICKS as f64;
    for (i, p) in frame.iter_mut().enumerate() {
        *p = waiting_grain(i, t);
    }
}

fn vortex(i: usize, t: f64, shade: &mut f64) -> KoiState {
    let deep = ease((0.5 - 0.5 * t.cos()) * 1.23);
    let pull = 0.5 - 0.5 * (t + 0.38).cos();
    let spin = t - 0.68 * t.sin();
    let h = noise_hash(i as u32 + 575);
    let b = noise_hash(i as u32 + 960);
    let c = noise_hash(i as u32 + 398);
    let w = b + c - 1.0;
    let (r, a, mut y, mut d) = if i < 292 {
        let band = (i % 2) as f64;
        let a = TAU * h + spin;
        let r = 51.4 - 4.8 * band
            + 2.5 * (2.0 * b - 1.0)
            + 1.2 * (a * 3.0 - t).sin()
            + 1.95 * t.sin() * (t + 0.4).sin();
        let y = 0.72 * w + 0.9 * (2.0 * a + t).sin();
        let d = (0.25 + 0.47 * h)
            * (0.13 + 0.87 * sq((2.0 * a - t + 0.52 * band).cos()))
            * (1.0 - 0.3 * deep);
        *shade = 0.0;
        (r, a, y, d)
    } else if i < 1260 {
        let j = i - 292;
        let arm = (j % 4) as f64;
        let u = ((j / 4) as f64 + 0.5) / 242.0;
        let q = u + 0.085 * pull * (TAU * 0.5 * u).sin() + 0.016 * (2.0 * t + 4.0 * u).sin();
        let sweep = 49.5 - 35.0 * q + 1.25 * (8.0 * q + t + arm).sin();
        let r = mix(
            43.2 - 9.25 * arm + 0.92 * (TAU * u * 2.0 + t + arm).sin(),
            sweep,
            deep,
        ) + 4.1 * w;
        let winding = (50.0 / sweep).ln();
        let a = arm * TAU / 4.0
            + spin
            + mix(TAU * u, 3.32 * winding, deep)
            + 0.177 * w
            + 0.035 * (5.0 * t + arm).sin();
        let y = (0.95 + 1.5 * deep) * w
            + (0.95 + deep) * (2.0 * a - 3.0 * q + t).sin()
            + (1.7 + 9.8 * deep) * q.powf(3.0);
        let crest = bell(w, 0.38);
        let d = (0.33 + 0.67 * h)
            * (0.32 + 0.75 * crest)
            * (0.66 + 0.34 * (10.0 * u + arm * 2.0 - t).sin());
        *shade = 0.32 + 0.45 * q;
        (r, a, y, d)
    } else {
        let drop = i >= 1688;
        let drag = if drop { 0.07 + 0.045 * h } else { 0.0 };
        let depth = ease(1.23 * (0.5 - 0.5 * (t - drag).cos()));
        if i >= 1772 {
            let u = fract(h + t / TAU);
            let y = 7.0 + depth * (71.0 + 28.0 * (u - ease((u - 0.82) / 0.18)));
            let d = depth * (0.55 + 1.1 * b) * ramp(u, 0.0, 0.14) * ramp(u, 0.82, 0.51);
            *shade = 0.05;
            (3.0 + 10.0 * b, TAU * c + t, y, d)
        } else {
            let j = i - 1260;
            let age = fract(
                (j as f64 + h) / if drop { 104.0 } else { 428.0 }
                    + spin / TAU
                    + 0.04 * (t - 0.78).sin(),
            );
            let u = sat(age / 0.82) - ease((age - 0.82) / 0.18);
            let twist = (0.43 + 1.47 * depth) * (1.0 + 5.0 * u).ln() + (1.3 + 4.6 * depth) * u;
            let mut r = (16.4 - 12.8 * u.powf(0.71)) * (0.95 + 0.18 * (6.0 * u - t).sin())
                + 1.8 * (2.0 * b - 1.0);
            let a = (j % 9) as f64 * TAU / 9.0
                + TAU * noise_hash(i as u32 + 177)
                + spin
                + 3.2
                + 0.60 * twist;
            let y = (1.2 + 8.2 * depth) + (6.0 + 60.0 * depth) * u + 1.8 * w;
            let fade = ramp(age, 0.0, 0.095) * ramp(age, 0.82, 0.68);
            let mut d = fade * (0.32 + 0.74 * h) * (0.18 + 1.1 * depth) * (0.97 - 0.24 * u);
            if drop {
                r += 1.8 + 4.2 * b;
                d *= 0.55 + 1.25 * c.powf(4.0);
            }
            *shade = if drop { 0.05 } else { 0.48 + 0.4 * u };
            (r, a, y, d)
        }
    };
    let mut x = r * a.cos();
    let mut z = r * a.sin();
    let column = y.min(67.0);
    x += deep * sq(column / 67.0) * (5.8 * (0.077 * column - t).sin() - 2.1);
    rotate(&mut y, &mut z, -35.0 * TAU / 360.0);
    let p = 365.0 / (365.0 - z);
    let near = sat(0.5 + z / 72.0);
    d *= (0.46 + 0.73 * near) * (0.82 + 0.18 * (a * 2.0 + t).sin());
    KoiState::simple(
        x * p,
        (-3.0 - 14.8 * deep) + y * p,
        0.0,
        0.0,
        d,
        z / 48.0,
        (i % 3) as u8,
    )
}

fn error_frame(n: usize, frame: &mut [KoiState]) {
    let t = TAU * n as f64 / TICKS as f64;
    for (i, p) in frame.iter_mut().enumerate() {
        let mut shade = 0.0;
        *p = vortex(i, t, &mut shade);
        p.shade = shade as f32;
        if i >= 1688 {
            p.mode = MODE_EMBER_DROP;
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Scene {
    Waiting,
    Error,
}

pub struct WaitingErrorState {
    scene: Option<Scene>,
    tick: usize,
    frames: [Vec<KoiState>; 3],
}

impl WaitingErrorState {
    pub fn new() -> Self {
        Self {
            scene: None,
            tick: 0,
            frames: std::array::from_fn(|_| vec![KoiState::default(); COUNT]),
        }
    }

    #[allow(dead_code)]
    pub fn reset(&mut self) {
        self.scene = None;
    }

    pub fn step_waiting(&mut self, reduced_motion: bool, out: &mut [KoiState; COUNT]) {
        self.step(Scene::Waiting, reduced_motion, out);
    }

    pub fn step_error(&mut self, reduced_motion: bool, out: &mut [KoiState; COUNT]) -> f32 {
        self.step(Scene::Error, reduced_motion, out);
        let t = TAU * self.tick as f64 / TICKS as f64;
        (0.55 + 0.45 * ease((0.5 - 0.5 * t.cos()) * 1.23)) as f32
    }

    fn step(&mut self, scene: Scene, reduced_motion: bool, out: &mut [KoiState; COUNT]) {
        let generate = |n, frame: &mut [KoiState]| match scene {
            Scene::Waiting => waiting_frame(n, frame),
            Scene::Error => error_frame(n, frame),
        };
        if self.scene != Some(scene) {
            self.scene = Some(scene);
            self.tick = 0;
            let [prev, now, next] = &mut self.frames;
            generate(TICKS - 1, prev);
            generate(0, now);
            generate(1, next);
        } else if !reduced_motion {
            self.tick = (self.tick + 1) % TICKS;
            self.frames.rotate_left(1);
            generate((self.tick + 1) % TICKS, &mut self.frames[2]);
        }
        let [prev, now, next] = &self.frames;
        out.copy_from_slice(now);
        if reduced_motion {
            return;
        }
        for (i, p) in out.iter_mut().enumerate() {
            p.vx = 30.0 * (next[i].x - prev[i].x);
            p.vy = 30.0 * (next[i].y - prev[i].y);
            if scene == Scene::Error {
                if i >= 1260 {
                    let limit = 1.0 / (p.vx.hypot(p.vy) / 36.0).max(1.0);
                    p.vx *= limit;
                    p.vy *= limit;
                }
                p.d /= 1.0 + 0.42 * sat((p.vx.hypot(p.vy) - 18.0) / 145.0);
            }
        }
    }
}
