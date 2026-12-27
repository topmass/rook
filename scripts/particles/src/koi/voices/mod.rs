//! Speaking icons for the Koi Pond. Rook's speech makes the picture: syllables release, push and shape
//! the grains, held vowels swell them, and a pause lets them settle.
//! The theme manifest names one motif or a list of them in `states.speaking.motif`.
mod cadence;
mod ink;
mod pearls;

use super::common::*;
use super::flow::Stance;
use super::idle::freeze;
use cadence::{Cadence, murmur};

/// Golden angle.
const GA: f64 = 2.399_963_229_728_653;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Motif {
    #[default]
    FloatingInk,
    BreathPearls,
}

impl Motif {
    pub const ALL: [(&'static str, Motif); 2] =
        [("floating_ink", Motif::FloatingInk), ("breath_pearls", Motif::BreathPearls)];

    pub fn named(name: &str) -> Option<Self> {
        Self::ALL.iter().find(|(n, _)| *n == name).map(|&(_, m)| m)
    }

    pub(super) fn stance(self) -> Stance {
        match self {
            Self::FloatingInk => Stance::Ring(ink::INK_TILT),
            Self::BreathPearls => Stance::Upright,
        }
    }
}

/// One grain of a motif. `p` is in icon pixels with y down and z toward the viewer.
#[derive(Clone, Copy, Default)]
struct Dot {
    p: V,
    d: f64,
    tone: u8,
    /// Grain size. Fine strokes use small grains so they stay crisp.
    size: f32,
}

impl Dot {
    fn new(p: V, d: f64, tone: u8) -> Self {
        Self { p, d, tone, size: 1.0 }
    }

    fn fine(self, size: f32) -> Self {
        Self { size, ..self }
    }
}

fn hash(i: usize, k: usize) -> f64 {
    noise_hash((i + 4099 * k + 911) as u32)
}

/// Bell-shaped noise around zero, about -1 to 1.
fn soft(i: usize, k: usize) -> f64 {
    (hash(i, k) + hash(i, k + 1) + hash(i, k + 2)) * 2.0 / 1.5 - 2.0
}

/// Grain `j` of `n`, spread evenly over 0..1.
fn spread(j: usize, n: usize) -> f64 {
    (j as f64 + 0.5) / n as f64
}

/// A point on tilted water: `x` across, `z` toward the viewer, `h` up.
fn water(x: f64, z: f64, h: f64, tilt: f64) -> V {
    V::new(x, z * tilt - h, z)
}

pub struct Voices {
    motif: Motif,
    cadence: Cadence,
    /// Ticks since the last loudness reading.
    unheard: usize,
    /// Reduced motion shows one still picture.
    still: bool,
    /// Screen place and light of each grain one tick ago.
    last: Vec<(f64, f64, f64)>,
}

impl Voices {
    pub fn new() -> Self {
        Self {
            motif: Motif::default(),
            cadence: Cadence::new(),
            unheard: 0,
            still: false,
            last: Vec::new(),
        }
    }

    pub fn motif(&self) -> Motif {
        self.motif
    }

    pub fn choose(&mut self, motif: Motif) {
        if self.motif != motif {
            self.motif = motif;
            self.last.clear();
        }
    }

    pub fn step(&mut self, raw: Option<f64>, reduced_motion: bool, state: &mut [KoiState; COUNT]) {
        if reduced_motion {
            if !self.still {
                *self = Self { motif: self.motif, still: true, ..Self::new() };
            }
            self.draw(state);
            freeze(state);
            return;
        }
        self.still = false;
        self.unheard = if raw.is_some() { 0 } else { self.unheard + 1 };
        // A paused speaker sends zeroes. Only missing readings fall back to an even murmur.
        let level = if self.unheard < 18 {
            raw.map(sat)
        } else {
            (self.unheard % 3 == 0).then(|| 0.5 * murmur(self.cadence.t))
        };
        self.cadence.step(level);
        self.draw(state);
    }

    fn draw(&mut self, state: &mut [KoiState; COUNT]) {
        let v = &self.cadence;
        let body = match self.motif {
            Motif::FloatingInk => ink::floating_ink,
            Motif::BreathPearls => pearls::breath_pearls,
        };
        let fresh = self.last.is_empty();
        self.last.resize(COUNT, (0.0, 0.0, 0.0));
        for (i, (row, last)) in state.iter_mut().zip(&mut self.last).enumerate() {
            let Dot { p, d, tone, size } = body(i, v);
            let near = 320.0 / (320.0 - p.z);
            let (x, y) = (p.x * near, p.y * near);
            let (dx, dy) = (x - last.0, y - last.1);
            // A grain that starts over does so in the dark, and it must not leave a streak.
            let anew = fresh || dx.hypot(dy) > 14.0;
            let shutter = if anew { 0.0 } else { 26.0 };
            let (vx, vy) = (dx * shutter, dy * shutter);
            let limit = (130.0 / vx.hypot(vy).max(1.0)).min(1.0);
            // Light follows in about 50 ms, so no grain flickers.
            let d = if anew { d } else { last.2 + (d - last.2) * 0.34 };
            *last = (x, y, d);
            // Large grains carry more light, so they take a lower gain.
            let slot = i as u32;
            let even = (if sparkle(slot) { 0.42 } else { 1.21 }) / (1.0 + 0.80 * salt(slot));
            *row = KoiState::simple(
                x,
                y,
                vx * limit,
                vy * limit,
                (d * even).clamp(0.0, 1.5),
                (p.z / 60.0).clamp(-0.8, 0.8),
                tone,
            );
            row.rad_scale = size;
        }
    }
}
