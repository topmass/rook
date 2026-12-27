//! The owner's three Speaking sculptures. In each one a syllable makes something: a word stands up, a halo rises,
//! a plate rings. Stress sets how big it is, and a pause leaves a real gap.
//! The theme manifest picks one with `speaking_form`.
mod crown;
mod halos;
mod struck_plate;

use super::cadence::Cadence;
use super::common::*;

const GOLD: f64 = 0.618_033_988_749_894_8;
const GA: f64 = 2.399_963_229_728_653;
/// Grains that a sculpture draws. The other 219 sit in the sparkle slots and ride on top of them.
const BODY: usize = 1573;

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub enum Voice {
    /// The last three seconds of speech stand on a turning ring as a crown.
    #[default]
    Crown,
    /// Each syllable lifts one halo off a still pool.
    Halos,
    /// Sand on a struck plate. Every syllable shakes it into a new figure.
    StruckPlate,
}

impl Voice {
    pub const ALL: [(&'static str, Voice); 3] =
        [("crown", Voice::Crown), ("halos", Voice::Halos), ("struck-plate", Voice::StruckPlate)];

    pub fn named(name: &str) -> Option<Self> {
        Self::ALL.iter().find(|(n, _)| *n == name).map(|&(_, v)| v)
    }
}

/// Prepare the struck plate on its own thread, so the render thread does not wait for it.
pub fn warm() {
    // If no thread starts, the first struck plate prepares itself.
    let _ = std::thread::Builder::new().spawn(|| drop(struck_plate::StruckPlate::new()));
}

trait Sculpture {
    /// Advance what the sculpture remembers, once per tick.
    fn step(&mut self, _: &Cadence) {}
    /// Push exactly `BODY` grains, always in the same order.
    fn draw(&self, v: &Cadence, b: &mut Builder);
    /// Yaw, pitch and roll of the view, and the depth where light falls to nothing.
    fn view(&self, v: &Cadence) -> (f64, f64, f64, f64);
}

pub struct Speaker {
    pub voice: Voice,
    cadence: Cadence,
    form: Box<dyn Sculpture>,
    build: Builder,
}

impl Speaker {
    pub fn new(voice: Voice) -> Self {
        let form: Box<dyn Sculpture> = match voice {
            Voice::Crown => Box::new(crown::Crown),
            Voice::Halos => Box::new(halos::Halos::new()),
            Voice::StruckPlate => Box::new(struck_plate::StruckPlate::new()),
        };
        Self { voice, cadence: Cadence::new(), form, build: Builder::new() }
    }

    pub fn step(&mut self, level: f64) -> RawPose {
        self.cadence.push(level);
        self.form.step(&self.cadence);
        self.pose()
    }

    /// Draw the form at the current moment, without moving time.
    pub fn pose(&mut self) -> RawPose {
        self.build.len = 0;
        self.form.draw(&self.cadence, &mut self.build);
        debug_assert_eq!(self.build.len, BODY);
        let (yaw, pitch, roll, depth) = self.form.view(&self.cadence);
        let mut out = [RawGrain::default(); COUNT];
        let (sparks, body) = spark_tables();
        for (g, &slot) in self.build.raw.iter().zip(body) {
            let mut p = g.p.apply_view(yaw, pitch, roll);
            // Ease the far tips back inside the stage, one grain at a time, as the viewer sees them.
            let r = p.x.hypot(p.y) * EYE / (EYE - p.z);
            if r > 46.0 {
                let k = (46.0 + 8.0 * ((r - 46.0) / 8.0).tanh()) / r;
                (p.x, p.y) = (p.x * k, p.y * k);
            }
            let gain = (g.gain * (1.0 + p.z / depth).clamp(0.34, 1.22)).clamp(0.0, 1.4);
            out[slot] = RawGrain::new(p, g.n.apply_view(yaw, pitch, roll), sat(g.rim), gain);
        }
        // A sparkle slot draws near white, and grey when it is dim. So it lights only on hot gold.
        for (k, &slot) in sparks.iter().enumerate() {
            let g = out[body[(k * 7 + 3) % BODY]];
            out[slot] = RawGrain { gain: 0.36 * smooth(0.95, 1.30, g.gain), ..g };
        }
        out
    }
}

/// Lane and even seat along the lane, for grain `i` of `n` over `lanes` lanes. Lanes start staggered.
fn lane(i: usize, n: usize, lanes: usize) -> (usize, f64) {
    let k = i % lanes;
    let per = (n - k).div_ceil(lanes) as f64;
    (k, fract(((i / lanes) as f64 + 0.5) / per + k as f64 * GOLD / per))
}

fn salt(i: usize, k: usize) -> f64 {
    hash01((i + 4099 * k + 911) as u32)
}

/// Grains that the sculpture still has to draw.
fn left(b: &Builder) -> usize {
    BODY - b.len
}

/// A small turning pearl, made of every grain that is left.
fn pearl(b: &mut Builder, at: V, radius: f64, spin: f64, gain: f64) {
    let n = left(b);
    for i in 0..n {
        let (_, d) = fib_sphere_point(i, n, 1.0);
        let d = d.rot_y(spin).rot_x(0.4);
        b.push(at.add(d.scale(radius)), d, 0.2, gain, 0.0);
    }
}
