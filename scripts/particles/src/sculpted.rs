//! Ten sculpted Devs forms: three clockwork instruments and seven Core Rook sculptures.
//!
//! Each form's frame stays anchored, one working part moves, and light runs along the rest. desktop/icons_sculpted.py
//! draws the same grains from the same seeds with the same motion, so change the two together.
//! Motion runs on the form's own age, so a form always opens on the same pose.

use crate::sculpted_meshes as mesh;
use mesh::Mesh;
use std::sync::OnceLock;

pub const NAMES: &[&str] = &[
    "timer_cw",
    "search_cw",
    "escapement",
    "tesseract",
    "memory_v2",
    "bash_v2",
    "build_v2",
    "windows_v2",
    "remote_v2",
    "message_v2",
];

const GRAINS: usize = 640;
const TAU: f64 = std::f64::consts::TAU;
/// The eye's distance in px.
const EYE: f64 = 340.0;
/// One unit of depth in px.
const REACH: f64 = 52.0;
type V = [f64; 3];

/// Write 640 [x, y, brightness, depth] targets in centered logical pixels, with y down. False for an unknown form.
pub fn targets(name: &str, now: f32, age: f32, out: &mut [[f32; 4]]) -> bool {
    let (Some(index), Some(out)) = (NAMES.iter().position(|&n| n == name), out.get_mut(..GRAINS))
    else {
        return false;
    };
    if !now.is_finite() || !age.is_finite() {
        return false;
    }
    let mesh = MESHES[index];
    let t = f64::from(age.max(0.0));
    let grains = &grains()[index];
    let mut draw = |frame: &dyn Fn(&Grain) -> Drawn| {
        for g in grains {
            let d = frame(g);
            let [x, y, depth, light] = lit(mesh, d.p, d.n, g.rim);
            out[g.slot] = [x, y, glow(light * d.gain) * d.seen, depth].map(|v| v as f32);
        }
    };
    match index {
        0 => draw(&timer(t)),
        1 => draw(&search(t)),
        2 => draw(&escapement(t)),
        3 => draw(&tesseract(t)),
        4 => draw(&memory(t)),
        5 => draw(&bash(t)),
        6 => draw(&build(t)),
        7 => draw(&windows(t)),
        8 => draw(&remote(t)),
        _ => draw(&message(t)),
    }
    true
}

/// In the order of [`NAMES`].
static MESHES: [&Mesh; 10] = [
    &mesh::TIMER_CW,
    &mesh::SEARCH_CW,
    &mesh::ESCAPEMENT,
    &mesh::TESSERACT,
    &mesh::MEMORY_V2,
    &mesh::BASH_V2,
    &mesh::BUILD_V2,
    &mesh::WINDOWS_V2,
    &mesh::REMOTE_V2,
    &mesh::MESSAGE_V2,
];

struct Grain {
    p: V,
    n: V,
    part: u8,
    body: usize,
    /// Place among the grains of its body.
    k: u32,
    aux: f64,
    rim: f64,
    slot: usize,
    /// The grain's own fixed chances.
    h1: f64,
    h2: f64,
}

fn grains() -> &'static [Vec<Grain>] {
    static GRAINS: OnceLock<Vec<Vec<Grain>>> = OnceLock::new();
    GRAINS.get_or_init(|| {
        MESHES
            .iter()
            .map(|mesh| {
                let mut last = (0, 0, 0);
                mesh.seeds
                    .iter()
                    .map(|s| {
                        let [part, body, crease, aux] = s.tag;
                        // Bodies sit in one run each, so a new pair starts a new count.
                        let k = if (last.0, last.1) == (part, body) {
                            last.2
                        } else {
                            0
                        };
                        last = (part, body, k + 1);
                        let n = s.nrm.map(f64::from);
                        let size = dot(n, n).sqrt();
                        Grain {
                            p: s.pos.map(|v| f64::from(v) / 10_000.0),
                            n: n.map(|v| v / size),
                            part,
                            body: usize::from(body),
                            k,
                            aux: f64::from(aux) / 255.0,
                            rim: f64::from(crease) / 255.0,
                            slot: usize::from(s.slot),
                            h1: noise(k + 11),
                            h2: noise(k + 17),
                        }
                    })
                    .collect()
            })
            .collect()
    })
}

fn sat(x: f64) -> f64 {
    x.clamp(0.0, 1.0)
}

fn mix(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

fn smooth(x: f64, a: f64, b: f64) -> f64 {
    let x = sat((x - a) / (b - a));
    x * x * (3.0 - 2.0 * x)
}

fn ramp(x: f64, a: f64, b: f64) -> f64 {
    let x = sat((x - a) / (b - a));
    x * x * x * (10.0 + x * (6.0 * x - 15.0))
}

fn fract(x: f64) -> f64 {
    x - x.floor()
}

fn bell(x: f64, width: f64) -> f64 {
    (-(x / width) * (x / width)).exp()
}

/// The shortest signed distance between two places on a lap of length 1.
fn lap(a: f64, b: f64) -> f64 {
    let d = fract(a - b);
    if d > 0.5 { d - 1.0 } else { d }
}

/// A round highlight on a lap.
fn crest(at: f64, head: f64, width: f64) -> f64 {
    bell(lap(at, head), width)
}

/// A highlight on a lap with a crisp front and a long tail.
fn comet(at: f64, head: f64, tail: f64) -> f64 {
    wake(lap(head, at), 0.02, tail)
}

/// Light on a line that fades behind its front. `gap` is how far the front is past the place.
fn wake(gap: f64, front: f64, tail: f64) -> f64 {
    if gap >= 0.0 {
        (-gap / tail).exp()
    } else {
        bell(gap, front)
    }
}

fn noise(mut i: u32) -> f64 {
    i = (i ^ (i >> 16)).wrapping_mul(0x7feb_352d);
    i = (i ^ (i >> 15)).wrapping_mul(0x846c_a68b);
    f64::from(i ^ (i >> 16)) / 4_294_967_296.0
}

fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn add(a: V, b: V) -> V {
    std::array::from_fn(|i| a[i] + b[i])
}

fn sub(a: V, b: V) -> V {
    std::array::from_fn(|i| a[i] - b[i])
}

fn shift(p: V, way: V, by: f64) -> V {
    std::array::from_fn(|i| p[i] + way[i] * by)
}

fn dist(a: V, b: V) -> f64 {
    let d = sub(a, b);
    dot(d, d).sqrt()
}

/// A right-handed turn about a unit axis through a pivot.
struct Turn {
    rows: [V; 3],
    pivot: V,
}

impl Turn {
    fn new([x, y, z]: V, angle: f64, pivot: V) -> Self {
        let (s, c) = angle.sin_cos();
        let k = 1.0 - c;
        Self {
            rows: [
                [c + x * x * k, x * y * k - z * s, x * z * k + y * s],
                [y * x * k + z * s, c + y * y * k, y * z * k - x * s],
                [z * x * k - y * s, z * y * k + x * s, c + z * z * k],
            ],
            pivot,
        }
    }
    fn normal(&self, n: V) -> V {
        self.rows.map(|row| dot(row, n))
    }
    fn place(&self, p: V) -> V {
        add(self.normal(sub(p, self.pivot)), self.pivot)
    }
    fn draw(&self, g: &Grain, gain: f64) -> Drawn {
        Drawn {
            p: self.place(g.p),
            n: self.normal(g.n),
            gain,
            seen: 1.0,
        }
    }
}

/// How a grain is drawn now.
struct Drawn {
    p: V,
    n: V,
    /// Brightness, with the moving light already in it.
    gain: f64,
    /// Fades a grain that travels, from 0 to 1.
    seen: f64,
}

/// A grain that holds still, so only its light changes.
fn fixed(g: &Grain, gain: f64) -> Drawn {
    Drawn {
        p: g.p,
        n: g.n,
        gain,
        seen: 1.0,
    }
}

impl Drawn {
    fn shift(self, way: V, by: f64) -> Self {
        Self {
            p: shift(self.p, way, by),
            ..self
        }
    }
}

/// A grain's place on screen in px, its depth from -1 to 1, and its light before any gain.
fn lit(mesh: &Mesh, p: V, n: V, rim: f64) -> [f64; 4] {
    // The key light comes from the upper left and in front.
    const KEY: V = [-0.46, 0.58, 0.672];
    let [right, up, toward] = mesh.view;
    let depth = dot(toward, p) * mesh.scale;
    let k = EYE / (EYE - depth) * mesh.scale;
    let x = (dot(right, p) - mesh.center[0]) * k;
    let y = -(dot(up, p) + mesh.center[1]) * k;
    let n = [dot(right, n), dot(up, n), dot(toward, n)];
    let key = dot(n, KEY).max(0.0);
    let face = (0.16 + 0.38 * key + rim * rim * (0.34 + 0.42 * key))
        * (0.35 + 0.65 * smooth(n[2], -0.45, 0.25));
    // A rim light from the lower right.
    let back = (1.0 - n[2].abs()).max(0.0).powi(2) * (0.78 * n[0] - 0.62 * n[1]).max(0.0);
    let front = smooth(depth, mesh.depth[0], mesh.depth[1]);
    let light = face * mix(0.45, 1.0, front) + 0.16 * back * mix(0.35, 1.0, front);
    [x, y, (depth / REACH).clamp(-1.0, 1.0), light]
}

/// Light in the Devs range: shadows keep a warm 0.30, and highlights ease toward 1.38 and never clip.
fn glow(power: f64) -> f64 {
    0.30 + 1.08 * (1.0 - (-1.45 * power).exp())
}

/// Sand falls through the neck without a break. The plates, pillars and glass never move.
fn timer(t: f64) -> impl Fn(&Grain) -> Drawn {
    const WAIST: f64 = 0.0;
    const TOP: f64 = 0.4017;
    const PEAK: f64 = -0.3846;
    const FLOOR: f64 = -0.7991;
    const STREAM: f64 = 0.0278;
    /// Grains that fall. The rest of the sand stands in the piles.
    const FALLING: f64 = 74.0;
    /// Seconds for one grain's fall, with its unseen way back.
    const SAND_LAP: f64 = 2.9;
    let arrive = (1.0 - t).max(0.0);
    let sweep = 1.2 * fract(0.19 * t) - 0.1;
    let late = 1.2 * fract(0.19 * t + 0.4) - 0.1;
    move |g| match (g.part, g.body) {
        (0, _) => fixed(g, 0.66 + 0.60 * crest(g.aux, 0.10 * t, 0.08)),
        (1, _) => fixed(g, 0.64 + 0.45 * bell(g.aux - late, 0.09)),
        (2, _) => {
            let side = smooth(-g.p[0], -0.1, 0.35);
            fixed(g, 0.46 + 0.75 * bell(g.aux - sweep, 0.08) * side)
        }
        (_, 1) => {
            let shiver = 0.006 * (3.0 * t + 9.0 * g.h1).sin();
            fixed(g, 0.90)
                .shift([1.0, 0.0, 0.0], shiver)
                .shift([0.0, -0.5, 0.0], shiver.abs())
        }
        _ => {
            // The grains share the fall evenly, so the stream has no gap. Each waits unseen at the top first.
            let phase = (f64::from(g.k) + 0.5) / FALLING + t / SAND_LAP;
            let life = ((fract(phase) - 0.10) / 0.90).max(0.0);
            let spread = g.h2.sqrt();
            let (r, y, gain);
            if life < 0.34 {
                let q = (life / 0.34).powf(1.9);
                r = mix(0.34 * spread, STREAM * spread, smooth(q, 0.0, 0.85));
                y = mix(TOP - 0.03 - 0.075 * (1.0 - spread), WAIST, q);
                gain = mix(0.95, 1.60, smooth(life, 0.24, 0.34));
            } else if life < 0.66 {
                let q = (life - 0.34) / 0.32;
                r = STREAM * spread;
                y = mix(WAIST, PEAK, q * (0.55 + 0.45 * q));
                gain = 1.60;
            } else {
                let q = smooth(life, 0.66, 1.0);
                r = mix(STREAM * spread, 0.40 * spread, q);
                y = mix(PEAK, FLOOR + 0.05, q * spread) + 0.04 * (0.5 * TAU * q).sin();
                gain = mix(1.60, 0.85, q);
            }
            let seen = smooth(life, 0.0, 0.15) * (1.0 - smooth(life, 0.86, 1.0));
            let (s, c) = (TAU * g.h1).sin_cos();
            Drawn {
                p: [r * c, y, r * s],
                n: [-0.3, 0.45, 0.84],
                gain,
                seen: seen + (1.0 - seen) * arrive,
            }
        }
    }
}

/// Focus waves open across the crystal, a glint rounds the reticle, and light slides round the still barrel.
fn search(t: f64) -> impl Fn(&Grain) -> Drawn {
    const CENTER: V = [-0.2978, 0.3663, 0.0238];
    const AXIS: V = [-0.6242, -0.3119, 0.7163];
    const RETICLE: f64 = 0.2672 / 0.4382;
    let waves = [(0.0, 1.0), (0.5, 0.75)].map(|(lead, level)| {
        let u = fract(0.48 * t + lead);
        (
            1.25 * u,
            level * smooth(u, 0.0, 0.16) * (1.0 - smooth(u, 0.80, 1.0)),
        )
    });
    let grip = 1.3 * fract(0.26 * t) - 0.15;
    move |g| {
        let r = sub(g.p, CENTER);
        match g.part {
            1 => {
                let around = r[0].atan2(r[1]);
                // The caustic is not quite round, as light through a hand-held lens never is.
                let q = g.aux * (1.0 + 0.07 * (2.0 * around + 0.9 * t).sin());
                let wave: f64 = waves
                    .iter()
                    .map(|(at, level)| level * bell(q - at, 0.10))
                    .sum();
                let glint = 0.35 + 0.75 * crest(around / TAU, 0.17 * t, 0.10);
                let reticle = bell(g.aux - RETICLE, 0.06) * glint;
                fixed(g, 0.50 + 1.35 * wave + reticle + 0.30 * bell(q, 0.16))
                    .shift(AXIS, 0.035 * wave)
            }
            0 => {
                let at = g.aux + 0.06 * dot(r, AXIS);
                let slow = crest(at, 0.5 - 0.10 * t, 0.085);
                fixed(g, 0.60 + 0.95 * crest(at, 0.13 * t, 0.06) + 0.55 * slow)
            }
            _ => fixed(g, 0.64 + 0.80 * bell(g.aux - grip, 0.10) + 0.10 * g.h1),
        }
    }
}

/// The share of a beat in which the wheel and the fork move.
const IMPULSE: f64 = 0.42;

/// Whole beats, moving only during the impulse of each one, with a small recoil after it.
fn beat(phase: f64) -> f64 {
    let f = fract(phase);
    let after = (f - IMPULSE).max(0.0);
    phase.floor() + ramp(f, 0.0, IMPULSE) - 0.05 * (20.0 * after).sin() * (-9.0 * after).exp()
}

/// The wheel steps half a tooth on each beat, and the fork rocks over with it.
fn escapement(t: f64) -> impl Fn(&Grain) -> Drawn {
    const FRONT: V = [0.0, 0.0, 1.0];
    const WHEEL: V = [0.0, -0.422391, -0.012295];
    const PALLET: V = [0.0, 0.389084, -0.012295];
    // The wheel's own reach from its arbor.
    const INNER: f64 = 0.121;
    const OUTER: f64 = 0.573772;
    let ticks = 1.25 * t;
    // Ten teeth, and one beat lets half a tooth past.
    let wheel = |phase: f64| Turn::new(FRONT, -TAU / 20.0 * beat(phase), WHEEL);
    let fork = |phase: f64| {
        let side = if phase.floor().rem_euclid(2.0) < 1.0 {
            1.0
        } else {
            -1.0
        };
        let angle = 0.115 * side * (1.0 - 2.0 * (beat(phase) - phase.floor()));
        Turn::new(FRONT, angle, PALLET)
    };
    let glint = bell(fract(ticks) - 0.5 * IMPULSE, 0.18);
    let (hub, arbor) = (wheel(ticks), fork(ticks));
    move |g| match (g.part, g.body) {
        (0, _) => {
            let run =
                0.70 * crest(g.aux, 0.09 * t, 0.06) + 0.42 * crest(g.aux, 0.4 - 0.07 * t, 0.08);
            fixed(g, 0.62 + run)
        }
        (1, _) => {
            // The rim takes up each step a little after the hub.
            let lane = ((g.p[0] - WHEEL[0]).hypot(g.p[1] - WHEEL[1]) - INNER) / (OUTER - INNER);
            let drawn = wheel(ticks - 0.03 * lane).draw(g, 0.0);
            let near = bell(dist(drawn.p, PALLET) - 0.42, 0.20) * smooth(drawn.p[1], -0.2, 0.05);
            Drawn {
                gain: 0.76 + 0.90 * near * glint,
                ..drawn
            }
        }
        (2, _) => fork(ticks - 0.02 * g.aux).draw(g, 0.88 + 0.55 * glint * (1.0 - g.aux)),
        // The upper jewel sits on the fork's arbor.
        (_, 1) => arbor.draw(g, 1.0 + 0.70 * glint),
        _ => hub.draw(g, 1.05 + 0.80 * glint),
    }
}

/// The inner cube turns inside the outer one, and light runs out along the struts that join them.
fn tesseract(t: f64) -> impl Fn(&Grain) -> Drawn {
    const CENTER: V = [0.0, 0.0, -0.102564];
    /// The inner cube's corner at the inner end of each strut.
    const CORNERS: [V; 8] = [
        [0.472454, 0.389744, 0.181315],
        [0.283879, 0.389744, -0.575018],
        [0.472454, -0.389744, 0.181315],
        [0.283879, -0.389744, -0.575018],
        [-0.283879, 0.389744, 0.36989],
        [-0.472454, 0.389744, -0.386443],
        [-0.283879, -0.389744, 0.36989],
        [-0.472454, -0.389744, -0.386443],
    ];
    // It swings one smooth way for six seconds and back, so the struts never wind up.
    let cube = Turn::new([0.0, 1.0, 0.0], -0.87 * (TAU * t / 12.0).cos(), CENTER);
    let moved = CORNERS.map(|c| sub(cube.place(c), c));
    let pulse = fract(0.38 * t);
    let arrive = 0.35 * bell(pulse - 0.86, 0.09);
    let leave = 0.50 * bell(pulse - 0.04, 0.08);
    move |g| match g.part {
        0 => fixed(g, 0.70 + 0.65 * crest(g.aux, 0.21 * t, 0.08) + arrive),
        1 => cube.draw(g, 0.95 + 0.75 * crest(g.aux, 0.36 * t, 0.10) + leave),
        // The inner end follows its corner and the outer end stays put, so a strut is always straight.
        _ => fixed(g, 0.78 + 1.45 * bell(g.aux - (1.3 * pulse - 0.15), 0.12))
            .shift(moved[g.body], 1.0 - g.aux),
    }
}

/// Five memories turn and float over the open ledger, and light spreads across the page beneath them.
fn memory(t: f64) -> impl Fn(&Grain) -> Drawn {
    const LEDGER: V = [-0.0770, -0.0938, 0.1624];
    const RISE: V = [0.0, 0.8746, 0.4848];
    const CRYSTALS: [V; 5] = [
        [-0.5496, 0.4009, 0.1510],
        [-0.3222, 0.5363, 0.3473],
        [-0.0657, 0.6651, 0.5554],
        [0.1956, 0.4659, 0.5843],
        [0.4278, 0.2383, 0.5820],
    ];
    let crystals: [(Turn, f64, f64); 5] = std::array::from_fn(|c| {
        let phase = 1.25 * c as f64;
        let way = if c % 2 == 0 { 1.0 } else { -1.0 };
        (
            Turn::new(RISE, way * 0.85 * t + phase, CRYSTALS[c]),
            0.034 * (1.3 * t - phase).sin(),
            1.05 + 0.55 * (1.5 * t - phase).sin().max(0.0),
        )
    });
    let beat = fract(t / 2.4);
    let ring =
        0.95 * smooth(beat, 0.0, 0.12) * (1.0 - 0.5 * beat) * (1.0 - smooth(beat, 0.82, 1.0));
    move |g| match g.part {
        0 => {
            let run =
                0.80 * crest(g.aux, 0.13 * t, 0.06) + 0.50 * crest(g.aux, 0.5 + 0.13 * t, 0.06);
            fixed(g, 0.64 + run)
        }
        1 => fixed(g, 0.70 + ring * bell(dist(g.p, LEDGER) - 0.95 * beat, 0.10)),
        _ => {
            let (turn, lift, gain) = &crystals[g.body];
            turn.draw(g, *gain).shift(RISE, *lift)
        }
    }
}

/// The cursor pulses to a steady beat, and the prompt scans toward its point.
fn bash(t: f64) -> impl Fn(&Grain) -> Drawn {
    let f = fract(t / 1.06);
    let cursor = 0.36 + 1.30 * smooth(f, 0.0, 0.10) * (1.0 - smooth(f, 0.52, 0.66));
    move |g| match g.part {
        0 => {
            let run = comet(g.aux, 0.17 * t, 0.07) + comet(g.aux, 0.17 * t + 0.5, 0.07);
            fixed(g, 0.62 + 0.80 * run)
        }
        1 => {
            let to_point = 1.0 - (2.0 * g.aux - 1.0).abs();
            fixed(g, 0.92 + 0.95 * wake(1.5 * f - to_point - 0.1, 0.08, 0.20))
        }
        _ => fixed(g, cursor),
    }
}

/// The keystone turns half way, comes down and seats, and the forge lights from the slot outward.
fn build(t: f64) -> impl Fn(&Grain) -> Drawn {
    const RISE: V = [0.0, 0.8480, 0.5299];
    const KEYSTONE: V = [0.0671, 0.5455, 0.5019];
    const SLOT: V = [0.0671, -0.1259, 0.0824];
    const DROP: f64 = 0.5096;
    const LAP: f64 = 4.0;
    let f = fract(t / LAP);
    // It ends each half turn above the slot, because it fits only at whole half turns.
    let turn = 0.5 * TAU * ((t / LAP).floor() + ramp(f, 0.0, 0.30));
    let down = ramp(f, 0.26, 0.50) - ramp(f, 0.72, 0.96);
    let flash = smooth(f, 0.45, 0.50) * (-6.0 * (f - 0.49).max(0.0)).exp();
    let keystone = Turn::new(RISE, turn, KEYSTONE);
    move |g| {
        if g.part == 2 {
            return keystone
                .draw(g, 1.12 + 0.70 * flash)
                .shift(RISE, -DROP * down);
        }
        let spread = flash * bell(dist(g.p, SLOT) - 2.4 * (f - 0.49), 0.32);
        fixed(
            g,
            0.68 + 0.45 * crest(g.aux, 0.30 * t, 0.10) + 1.25 * spread + 0.20 * flash,
        )
    }
}

/// Focus moves from pane to pane. The focused pane steps forward a little and light runs round its rim.
fn windows(t: f64) -> impl Fn(&Grain) -> Drawn {
    const NORMAL: V = [-0.4384, -0.4220, 0.7936];
    // Front, middle, rear, then front again.
    let focus: [f64; 3] = std::array::from_fn(|pane| {
        let away = 3.0 * lap(t / 4.2, (2.0 - pane as f64) / 3.0);
        1.0 - smooth(away.abs(), 0.34, 0.66)
    });
    move |g| {
        let own = focus[usize::from(g.part)];
        let rim = comet(g.aux, 0.55 * t, 0.11) + comet(g.aux, 0.55 * t + 0.5, 0.11);
        fixed(g, 0.58 + own * (0.40 + 1.10 * rim)).shift(NORMAL, 0.036 * own)
    }
}

/// Packets cross the arch both ways, each dish flares as one lands, and its jewel spins.
fn remote(t: f64) -> impl Fn(&Grain) -> Drawn {
    const AXES: [V; 2] = [[0.2435, 0.1417, 0.9595], [-0.6958, 0.3372, 0.6342]];
    const EMITTERS: [V; 2] = [[-0.4448, 0.5180, -0.0896], [0.3543, 0.0818, 0.6364]];
    let out = 1.3 * fract(t / 1.5) - 0.15;
    let back = 1.3 * fract(t / 1.5 + 0.5) - 0.15;
    // Out lands on the right dish, and back lands on the left one.
    let land = [back, out].map(|packet| 0.85 * bell(packet - 1.02, 0.13));
    let jewels = [
        Turn::new(AXES[0], 1.5 * t, EMITTERS[0]),
        Turn::new(AXES[1], -1.5 * t, EMITTERS[1]),
    ];
    move |g| match g.part {
        0 => fixed(
            g,
            0.66 + land[g.body] * g.aux + 0.30 * crest(g.aux, 0.4 * t, 0.10),
        ),
        1 => {
            let packets = wake(out - g.aux, 0.035, 0.09) + wake(back - (1.0 - g.aux), 0.035, 0.09);
            fixed(g, 0.60 + 1.50 * packets)
        }
        _ => jewels[g.body].draw(g, 1.20 + 0.90 * land[g.body]),
    }
}

/// The flap lifts and settles, the seal rides on it, and light runs round the envelope.
fn message(t: f64) -> impl Fn(&Grain) -> Drawn {
    const HINGE: V = [-0.0084, 0.4813, 0.2037];
    const AXIS: V = [0.8988, -0.2192, 0.3796];
    let lift = 0.5 - 0.5 * (1.7 * t).cos();
    // A negative turn opens the flap.
    let flap = Turn::new(AXIS, -0.1746 * lift, HINGE);
    let down = 1.5 * fract(t / 3.7) - 0.25;
    move |g| match g.part {
        0 => fixed(g, 0.68 + 0.90 * comet(g.aux, 0.20 * t, 0.10)),
        1 => flap.draw(g, 0.82 + 0.75 * bell(g.aux - down, 0.14)),
        _ => flap.draw(g, 1.15 + 0.50 * lift + 0.60 * crest(g.aux, 0.30 * t, 0.09)),
    }
}
