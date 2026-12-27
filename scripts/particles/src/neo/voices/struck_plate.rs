//! Struck plate: gold sand that every syllable shakes into a new figure.
use super::*;
use std::f64::consts::PI;
use std::sync::OnceLock;

/// One way that a round plate rings: `m` lines through the centre, and rings from a Bessel function.
struct Tone {
    m: f64,
    /// Height of the plate from the centre to the edge.
    shape: [f64; 130],
}

impl Tone {
    /// `rings` is the number of turning points between the centre and the free edge.
    fn new(m: usize, rings: usize) -> Self {
        let bessel = |x: f64| {
            let sum: f64 = (0..64)
                .map(|i| {
                    let a = PI * (i as f64 + 0.5) / 64.0;
                    (m as f64 * a - x * a.sin()).cos()
                })
                .sum();
            sum / 64.0
        };
        // The edge of a free plate moves most, so it sits on a turning point.
        let (mut k, mut found, mut rising) = (0.3 + 0.5 * m as f64, 0, true);
        while found < rings {
            k += 0.01;
            let up = bessel(k + 0.01).abs() > bessel(k).abs();
            found += usize::from(rising && !up);
            rising = up;
        }
        let mut shape: [f64; 130] = std::array::from_fn(|i| bessel(k * i as f64 / 128.0));
        let top = shape.iter().fold(0.0_f64, |a, x| a.max(x.abs()));
        shape.iter_mut().for_each(|x| *x /= top);
        Self { m: m as f64, shape }
    }

    /// Height of the plate at a point of the unit disc, and its slope outward and around.
    fn at(&self, r: f64, a: f64) -> (f64, f64, f64) {
        let x = r.clamp(0.0, 1.0) * 128.0;
        let i = x as usize;
        let s = mix(self.shape[i], self.shape[i + 1], x - i as f64);
        let ds = (self.shape[i + 1] - self.shape[i]) * 128.0;
        let (sin, cos) = (self.m * a).sin_cos();
        (s * cos, ds * cos, -self.m * s * sin / r.max(0.04))
    }
}

/// Two tones ring at once, so the still lines curve. A syllable strikes a new chord,
/// and the sand runs to the lines that stay still.
pub struct StruckPlate {
    sand: Vec<(f64, f64)>,
    chords: &'static [(Tone, Tone, f64)],
    chord: usize,
    heard: usize,
    turn: f64,
    ring: f64,
    /// Grains in each cell of the plate.
    crowd: Vec<f64>,
}

impl StruckPlate {
    const SAND: usize = 1383;
    const GRID: usize = 42;
    const PLATE: f64 = 43.0;

    /// The first plate of a process takes about 60 ms, so `warm` makes it. Every later one is a copy.
    pub fn new() -> Self {
        static SAND: OnceLock<Vec<(f64, f64)>> = OnceLock::new();
        let settled = SAND.get_or_init(|| {
            let even = (0..Self::SAND)
                .map(|i| {
                    let r = ((i as f64 + 0.5) / Self::SAND as f64).sqrt();
                    let a = i as f64 * GA;
                    (r * a.cos(), r * a.sin())
                })
                .collect();
            let mut plate = Self::with(even);
            for i in 0..90 {
                plate.shake(i, 0.45, 0.0);
            }
            plate.sand
        });
        Self::with(settled.clone())
    }

    fn with(sand: Vec<(f64, f64)>) -> Self {
        static CHORDS: OnceLock<[(Tone, Tone, f64); 10]> = OnceLock::new();
        let chords = CHORDS.get_or_init(|| {
            // Light syllables ring the plain figures at the start. Stressed syllables ring the rich ones at the end.
            [
                ((3, 1), (0, 2), 0.55),
                ((4, 1), (0, 2), 0.60),
                ((5, 1), (0, 2), -0.50),
                ((3, 2), (6, 1), 0.60),
                ((4, 2), (0, 2), 0.55),
                ((6, 1), (0, 3), 0.60),
                ((5, 2), (0, 3), -0.60),
                ((4, 2), (8, 1), 0.70),
                ((6, 2), (0, 3), 0.65),
                ((5, 2), (10, 1), 0.75),
            ]
            .map(|(a, b, mix)| (Tone::new(a.0, a.1), Tone::new(b.0, b.1), mix))
        });
        Self { sand, chords, chord: 4, heard: 0, turn: 0.0, ring: 0.0, crowd: Vec::new() }
    }

    /// Height and slope of the plate while both tones ring.
    fn plate(&self, r: f64, a: f64) -> (f64, f64, f64) {
        let (one, two, share) = &self.chords[self.chord];
        let (p, q) = (one.at(r, a), two.at(r, a));
        (p.0 + share * q.0, p.1 + share * q.1, p.2 + share * q.2)
    }

    /// Sand hops where the plate moves and slides toward the lines that stay still.
    /// Crowded sand spreads along those lines, so a line stays whole.
    fn shake(&mut self, tick: usize, drive: f64, strike: f64) {
        let cell = |x: f64| (((x + 1.0) / 2.0 * (Self::GRID - 2) as f64) as usize + 1).min(Self::GRID - 2);
        self.crowd.clear();
        self.crowd.resize(Self::GRID * Self::GRID, 0.0);
        for &(x, y) in &self.sand {
            let (c, r) = (cell(x), cell(y));
            for (j, w) in [(r - 1, 0.25), (r, 0.5), (r + 1, 0.25)] {
                for (i, u) in [(c - 1, 0.25), (c, 0.5), (c + 1, 0.25)] {
                    self.crowd[j * Self::GRID + i] += w * u;
                }
            }
        }
        let mut sand = std::mem::take(&mut self.sand);
        for (i, (x, y)) in sand.iter_mut().enumerate() {
            let a = y.atan2(*x);
            let (h, dr, da) = self.plate(x.hypot(*y), a);
            let steep = dr.hypot(da).max(1.2);
            // Move down the slope of the height squared. The pull is even across the plate.
            let pull = -h.clamp(-0.5, 0.5) / steep * (4.8 + 41.0 * drive) * DT;
            let hop = 0.026 * drive * h.abs() + 0.075 * strike;
            let (sin, cos) = a.sin_cos();
            let (er, ea) = (dr / steep, da / steep);
            let k = tick * COUNT + i;
            let (gx, gy) = (er * cos - ea * sin, er * sin + ea * cos);
            let at = cell(*y) * Self::GRID + cell(*x);
            let n = &self.crowd;
            let spread = -0.030 * (0.5 + drive) / (n[at] + 1.5);
            let (cx, cy) = ((n[at + 1] - n[at - 1]) * spread, (n[at + Self::GRID] - n[at - Self::GRID]) * spread);
            // Keep the part of the push that runs along the line.
            let off = 0.9 * (cx * gx + cy * gy) / (gx * gx + gy * gy).max(1e-6);
            *x += pull * gx + cx - off * gx + hop * (salt(k, 3) - 0.5);
            *y += pull * gy + cy - off * gy + hop * (salt(k, 4) - 0.5);
            let edge = (0.985 / x.hypot(*y).max(1e-6)).min(1.0);
            (*x, *y) = (*x * edge, *y * edge);
        }
        self.sand = sand;
    }
}

impl Sculpture for StruckPlate {
    fn step(&mut self, v: &Cadence) {
        // Wait for the vowel, so the stress picks the figure.
        if v.last.n > self.heard && v.t - v.last.born > 0.05 {
            self.heard = v.last.n;
            let reach = (v.last.stress * 6.0) as usize + v.last.n % 4;
            self.chord = if reach == self.chord { (reach + 1) % self.chords.len() } else { reach };
        }
        self.ring += (v.loud - self.ring) * 0.25;
        self.turn += DT * (0.10 + 0.30 * v.talk);
        let strike = bump(v.t - v.last.born - 0.08, 0.03) * (0.4 + 0.6 * v.last.stress);
        self.shake((v.t * 60.0) as usize, 0.10 + 0.95 * v.loud, strike);
    }

    fn draw(&self, v: &Cadence, b: &mut Builder) {
        let beat = (TAU * 7.0 * v.t).sin();
        for &(x, y) in &self.sand {
            let (h, dr, _) = self.plate(x.hypot(y), y.atan2(x));
            let still = 1.0 - smooth(0.02, 0.30, h.abs());
            let p = V::new(x * Self::PLATE, 7.0 * h * self.ring * beat + 2.6 * still, y * Self::PLATE);
            let n = V::new(-0.5 * dr * x * beat * self.ring - 0.3 * x, 1.0, 0.35 - 0.3 * y);
            let gain = 0.20 + 0.48 * still + 0.42 * still * self.ring;
            b.push(p.rot_y(self.turn), n, 0.12 + 0.26 * still, gain, 0.0);
        }
        let n_rim = left(b);
        for i in 0..n_rim {
            let (k, s) = lane(i, n_rim, 2);
            let a = TAU * s + 0.5 * v.flow;
            let er = V::new(a.cos(), 0.0, a.sin());
            let run = crest(s, 0.3 * v.t, 0.10);
            let mut p = er.scale(Self::PLATE + 2.4 + 1.5 * k as f64);
            p.y = -0.8 * k as f64;
            b.push(p, er.add(V::new(0.0, 0.8, 0.0)), 0.25, 0.60 + 0.35 * run + 0.35 * self.ring, 0.0);
        }
    }

    fn view(&self, v: &Cadence) -> (f64, f64, f64, f64) {
        (0.0, 0.92 + 0.05 * (0.6 * v.t).sin(), -0.10, 90.0)
    }
}
