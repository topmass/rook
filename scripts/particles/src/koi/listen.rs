//! Slender hovering 3D water drop for Listening / Transcribing (with bottom-to-tip
//! traveling voice shimmer waves and gravity-fall 9-flute crown splash exit), plus
//! L3 banked pond current for active tool work.
use super::common::*;
use super::idle::{depth_cell, freeze, front_depth};
use std::sync::OnceLock;

pub const DROP_BODY: usize = 1520;
const DROP_SURFACE: usize = 1320;
const DROP_GA: f64 = 2.399_963_229_728_653;
const DROP_WATER: f64 = 38.0;
/// Radius of the drop's shadow on the water, and the slope of the water on screen.
const SHADOW: f64 = 27.0;
const SHADOW_TILT: f64 = 0.27;
const DROP_HEIGHT: f64 = 66.0;
const DROP_FALL_END: f64 = 0.38;
const DROP_SPLASH_SPAN: f64 = 0.40;
/// The crown stands at its height here. The whirl takes the spray from this point.
const DROP_CREST: f64 = 0.585;
const DROP_EXIT_TICKS: u32 = 35;

const L3_BODY_COUNT: usize = 1120;

fn rand1(i: usize) -> f64 {
    noise_hash(i as u32 + 11041)
}

fn drop_rand01(i: usize, k: usize) -> f64 {
    noise_hash((i + 2897 * k + 50239) as u32)
}

fn bell(u: f64) -> f64 {
    (-u * u).exp()
}

fn drop_profile(u: f64) -> f64 {
    let u = u.clamp(0.0, 1.0);
    49.0 * u
        * (0.33 + 0.67 * u + 0.10 * bell((u - 0.67) / 0.25))
        * (1.0 - u).sqrt()
}

fn eye_angle(p: V) -> f64 {
    (p.y + 3.6).atan2(p.x + 40.0)
}

#[derive(Clone, Copy)]
struct DropSeed {
    u: f64,
    a: f64,
    k: f64,
}

fn drop_seeds() -> &'static [DropSeed; DROP_BODY] {
    static SEEDS: OnceLock<[DropSeed; DROP_BODY]> = OnceLock::new();
    SEEDS.get_or_init(|| {
        // Integrate skin area along the meridian; a little extra light gathers near the tip.
        const N: usize = 8192;
        let mut area = vec![0.0_f64; N + 1];
        for j in 1..=N {
            let r = drop_profile(j as f64 / N as f64);
            let r_prev = drop_profile((j - 1) as f64 / N as f64);
            area[j] = area[j - 1]
                + (r + 1.55) * (DROP_HEIGHT / N as f64).hypot(r - r_prev);
        }
        let total = area[N];
        let mut out = [DropSeed {
            u: 0.0,
            a: 0.0,
            k: 1.0,
        }; DROP_BODY];
        for (i, slot) in out.iter_mut().enumerate() {
            let mut u = {
                let target = (i as f64 + 0.5) * total / DROP_SURFACE as f64;
                let pos = area[..N].partition_point(|&val| val < target);
                ((pos as f64 - 0.5) / N as f64).clamp(0.0, 1.0)
            };
            let a = i as f64 * DROP_GA + 0.45 * (drop_rand01(i, 1) - 0.5);
            let mut k = 1.0 + 0.015 * (drop_rand01(i, 2) - 0.5);
            if i >= DROP_SURFACE {
                u = 0.15 + 0.84 * drop_rand01(i, 3).sqrt();
                k = 0.94 * drop_rand01(i, 4).sqrt();
            }
            *slot = DropSeed { u, a, k };
        }
        out
    })
}

// Carry the original sculpture indices through both the sampling and the donor swaps.
fn sample<const N: usize>(k: usize) -> [usize; N] {
    use Part::*;
    let fish = &base_sculpture().fish;
    let mut slots = [0; N];
    let mut n = 0;
    for (part, count) in [
        (Body, 526 - 30 * k),
        (Arch, 96 - 4 * k),
        (Eye, 38),
        (Lip, 18),
        (Barbel, 30),
        (Tail, 262 - 14 * k),
        (Dorsal, 84 - 4 * k),
        (Fan, 148 - 6 * k),
        (Pelvic, 38 - 2 * k),
    ] {
        let src: Vec<_> = (0..COUNT).filter(|&i| fish[i].part == part).collect();
        if part == Eye {
            for side in [1.0, -1.0] {
                let mut rim = Vec::new();
                for &i in &src {
                    if fish[i].v == side {
                        if fish[i].u == 1.0 {
                            slots[n] = i;
                            n += 1;
                        } else {
                            rim.push(i);
                        }
                    }
                }
                rim.sort_by(|&a, &b| eye_angle(fish[a].p).total_cmp(&eye_angle(fish[b].p)));
                for j in 0..18 {
                    slots[n] = rim[j * rim.len() / 18];
                    n += 1;
                }
            }
        } else {
            for j in 0..count {
                slots[n] = src[(2 * j + 1) * src.len() / (2 * count)];
                n += 1;
            }
        }
    }
    debug_assert_eq!(n, N);
    let mut donor = 1;
    for j in 0..N {
        let g = fish[slots[j]];
        if matches!(g.part, Eye | Barbel)
            || (matches!(g.part, Tail | Fan) && g.u > 0.92)
            || (k == 2
                && matches!(g.part, Fan | Pelvic)
                && sparkle(j as u32)
                && salt(j as u32) > 0.78)
        {
            while sparkle(donor) || salt(donor) > 0.39 {
                donor += 1;
            }
            slots.swap(j, donor as usize);
            donor += 1;
        }
    }
    slots
}

fn current_model() -> &'static [usize; L3_BODY_COUNT] {
    static MODEL: OnceLock<[usize; L3_BODY_COUNT]> = OnceLock::new();
    MODEL.get_or_init(|| sample(2))
}

/// The water that the working koi swims in. At rest it is the circuit. While the koi arrives, the water
/// behind `join` still runs straight and the camera is still low and close.
#[derive(Clone, Copy)]
struct Course {
    /// Bearing where the straight water meets the circuit.
    join: f64,
    /// 0 keeps the water behind `join` straight, 1 closes the circuit.
    bend: f64,
    /// Radius of the water, as a share of the circuit.
    wide: f64,
    tilt: f64,
    roll: f64,
    zoom: f64,
    shift: V,
}

const CIRCUIT: Course =
    Course { join: 0.0, bend: 1.0, wide: 1.0, tilt: -0.57, roll: -0.145, zoom: 1.0, shift: V::new(0.0, 0.0, 0.0) };

impl Course {
    fn view(&self, mut p: V) -> V {
        rotate(&mut p.y, &mut p.z, self.tilt);
        rotate(&mut p.x, &mut p.y, self.roll);
        p
    }

    /// Point of the unit circuit at bearing `a`, and the way it runs there.
    fn at(&self, a: f64) -> (V, V) {
        let back = self.join - a;
        let (sin, cos) = a.sin_cos();
        if self.bend >= 1.0 || back <= 0.0 {
            return (V::new(cos, 0.0, sin), V::new(-sin, 0.0, cos));
        }
        let (sin, cos) = self.join.sin_cos();
        let (ahead, inward) = (V::new(-sin, 0.0, cos), V::new(-cos, 0.0, -sin));
        let bend = self.bend.max(1e-4);
        let (s, c) = (bend * back).sin_cos();
        let p = inward.scale(-1.0).sub(ahead.scale(s / bend)).add(inward.scale((1.0 - c) / bend));
        (p, ahead.scale(c).sub(inward.scale(s)))
    }
}

fn wave_radius(t: f64) -> f64 {
    6.0 + 54.0 * t * (2.0 - t)
}

/// Apply the 9-flute 3D crown splash and vanish into the center (`drop.cpp:214-266`).
fn apply_splash(state: &mut [KoiState; COUNT], t: f64, rate: f64) {
    let t = sat(t);
    let seeds = drop_seeds();
    let wave = wave_radius(t);
    let foam = ramp(t, 0.38, 0.96);
    for (i, p) in state.iter_mut().enumerate() {
        let j = drop_rand01(i, 12);
        let q = drop_rand01(i, 13);
        let m = drop_rand01(i, 14);
        let mut a = (p.z * 55.0).atan2(p.x);
        let u = if i < DROP_BODY { seeds[i].u } else { 0.92 };
        let delay = 0.24 * (1.0 - u).powf(0.83);
        let h = sat((t - delay) / (1.0 - delay));
        let (x, y, z, d, w) = if i >= DROP_BODY || (i % 8 == 1 && i < DROP_SURFACE) {
            // Shallow advancing front with backwash and a textured reflected edge.
            a = DROP_GA * i as f64 + 0.17 * j;
            let r = wave * (0.97 - 0.39 * m.powi(4))
                + 0.9 * (6.0 * a).sin()
                + 0.83 * (3.0 * a).sin()
                + 1.7 * (j - 0.5);
            let x = r * a.cos();
            let z = r * a.sin();
            let y = DROP_WATER + 0.243 * z + 2.8 * (q - 0.5) - 1.1 * (9.0 * m).sin();
            let d = (0.12 + 0.46 * j)
                * (0.68 + 0.43 * a.sin())
                * (0.6 + 0.4 * (4.0 * a + t * 7.0).cos());
            let w = ramp(t, 0.0, if i >= DROP_BODY { 0.20 } else { 0.30 });
            (x, y, z, d, w)
        } else {
            // Short capillary ridges divide the rim into 9 fluted jets; each crest sheds a spray.
            let lobes = 9.0 * a + 0.58 * (3.0 * a).sin() + 0.36 * (5.0 * a).sin();
            let tine = (0.5 + 0.5 * lobes.cos()).powf(3.3);
            let bead = i % 6 == 0;
            let lip = if bead {
                1.03 + 0.35 * m
            } else if i % 3 == 0 {
                0.955 + 0.055 * j
            } else {
                0.08 + 0.9 * j.powf(0.82)
            };
            let head = 16.0 + 28.0 * tine + 4.8 * (3.0 * a + 0.7).sin() - 5.2 * a.sin();
            let height = head * lip;
            let life = 0.83 + 0.14 * q;
            let flight = h / life;
            let arc = (4.0 * flight * (1.0 - flight)).max(0.0);
            let spread = h * (2.0 - h);
            let mut r = 5.0
                + (15.0 + 15.0 * lip + 5.0 * tine + 4.0 * q) * spread
                + (5.0 * tine + 7.0) * lip * arc * 0.42;
            r += 1.5 * (4.0 * a + 3.0 * h).sin()
                + 1.5 * (m - 0.5)
                + foam * 8.0 * (q - 0.5);
            if bead {
                r += 5.0 * spread * j;
            }
            a += 0.09 * h + 0.025 * (q - 0.5) + 0.17 * foam * (m - 0.5);
            let x = r * a.cos();
            let z = r * a.sin();
            let y = DROP_WATER + z * 0.29 - height * arc + (q - 0.5) * (2.0 + foam * 17.0);
            let mut d = (0.155 + 0.23 * q + 0.51 * lip.min(1.0).powi(4) + 0.32 * tine)
                * (0.86 + 0.23 * a.sin());
            if bead {
                d *= 0.73 + 0.75 * m;
            }
            let w = ramp(t, delay * 0.43, 0.165 + delay * 0.88);
            (x, y, z, d, w)
        };
        let plunge = 1.0 - (-rate * t - 8.0 * t * t).exp();
        p.y = mix(mix(p.y, DROP_WATER, plunge), y, w);
        p.x = mix(p.x * (1.0 - 0.41 * plunge), x, w);
        p.z = mix(p.z, z / 69.0, w);
        p.vy = mix(p.vy, 0.0, w);
        p.d = mix(
            p.d * (1.0 - 0.16 * plunge),
            d * if sparkle(i as u32) { 0.43 } else { 1.0 },
            w,
        );
        p.rad_scale = mix(f64::from(p.rad_scale), 1.0, w) as f32;
        if w > 0.5 {
            p.tone = if j > 0.48 || i % 6 == 0 { 2 } else { 1 };
        }
    }
}

// Keep the two preceding samples so the shutter can use a centered difference.
struct Frames {
    previous: Box<[(f64, f64, f64)]>,
    middle: Box<[KoiState]>,
}

impl Frames {
    fn new(frame: &[KoiState]) -> Self {
        Self {
            previous: frame.iter().map(|p| (p.x, p.y, p.d)).collect(),
            middle: Box::from(frame),
        }
    }

    fn present(&mut self, next: &mut [KoiState], smooth_light: bool) {
        for ((prev, mid), out) in self
            .previous
            .iter_mut()
            .zip(self.middle.iter_mut())
            .zip(next)
        {
            let vx = 30.0 * (out.x - prev.0);
            let vy = 30.0 * (out.y - prev.1);
            let shutter = 0.42_f64.min(39.0 / vx.hypot(vy).max(1.0));
            let light = prev.2 + 2.0 * mid.d + out.d;
            *prev = (mid.x, mid.y, mid.d);
            std::mem::swap(out, mid);
            out.vx = vx * shutter;
            out.vy = vy * shutter;
            if smooth_light {
                out.d = 0.25 * light;
            }
        }
    }
}

pub struct ListenState {
    t_sec: f64,
    exit_clock: f64,
    exit_tick: u32,
    levels: [f64; 64],
    pulses: [f64; 64],
    slow_level: f64,
    tick: usize,
}

impl ListenState {
    pub fn new() -> Self {
        Self {
            t_sec: 0.0,
            exit_clock: 0.0,
            exit_tick: 0,
            levels: [0.0; 64],
            pulses: [0.0; 64],
            slow_level: 0.0,
            tick: 0,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// Prepare a fresh poised hovering drop when entering Listening or Transcribing.
    pub fn enter_listening(&mut self) {
        self.exit_tick = 0;
        self.exit_clock = self.t_sec;
        self.levels = [0.0; 64];
        self.pulses = [0.0; 64];
        self.slow_level = 0.0;
    }

    /// Begin the gravity-fall + 9-flute 3D crown splash vanish from the live drop pose.
    pub fn start_dive(&mut self) {
        self.exit_tick = 0;
        self.exit_clock = self.t_sec;
    }

    /// Drop the water bead into the pool. Returns true when its crown stands at full height.
    pub fn step_dive(&mut self, state: &mut [KoiState; COUNT]) -> bool {
        self.exit_tick = (self.exit_tick + 1).min(DROP_EXIT_TICKS);
        let e = DROP_CREST * f64::from(self.exit_tick) / f64::from(DROP_EXIT_TICKS);
        let rate = self.render_drop(self.exit_clock, e.min(DROP_FALL_END), state);
        if e > DROP_FALL_END {
            apply_splash(state, (e - DROP_FALL_END) / DROP_SPLASH_SPAN, rate);
        }
        self.exit_tick >= DROP_EXIT_TICKS
    }

    pub fn step(
        &mut self,
        transcribing: bool,
        mic_level: f64,
        reduced_motion: bool,
        state: &mut [KoiState; COUNT],
    ) {
        if reduced_motion {
            self.still(state);
            return;
        }
        self.exit_tick = 0;
        self.push_audio(if transcribing { 0.0 } else { mic_level });
        self.t_sec += DT;
        if self.t_sec > 3600.0 {
            self.t_sec -= 3600.0;
        }
        let _ = self.render_drop(self.t_sec, 0.0, state);
    }

    fn still(&mut self, state: &mut [KoiState; COUNT]) {
        self.reset();
        let _ = self.render_drop(0.0, 0.0, state);
        freeze(state);
    }

    fn push_audio(&mut self, mic_level: f64) {
        let prev = self.levels[self.tick % 64];
        let raw = if mic_level.is_finite() {
            mic_level.max(0.0)
        } else {
            0.0
        };
        let shaped = if raw > 0.004 {
            sat((raw * 3.8).powf(0.75))
        } else {
            0.0
        };
        let tau = if shaped > prev { 0.022 } else { 0.090 };
        let next_lvl = mix(prev, shaped, 1.0 - (-DT / tau).exp());
        self.slow_level = mix(self.slow_level, next_lvl, 1.0 - (-DT / 0.16).exp());
        let onset = (next_lvl - self.slow_level).max(0.0);
        let next_pulse = sat(next_lvl * 0.58 + onset * 2.6);
        self.tick = (self.tick + 1) % 4096;
        let slot = self.tick % 64;
        self.levels[slot] = next_lvl;
        self.pulses[slot] = next_pulse;
    }

    fn sample_ring(buf: &[f64; 64], tick: usize, lag_secs: f64) -> f64 {
        let lag = (lag_secs * 60.0).clamp(0.0, 62.0);
        let i = (tick + 64 - lag as usize) % 64;
        mix(buf[i], buf[(i + 63) % 64], fract(lag))
    }

    fn voice_at(&self, lag_secs: f64) -> f64 {
        Self::sample_ring(&self.levels, self.tick, lag_secs)
    }

    fn pulse_at(&self, lag_secs: f64) -> f64 {
        Self::sample_ring(&self.pulses, self.tick, lag_secs)
    }

    /// Render the slender hovering 3D water drop and its pool reflection (`drop.cpp:119-212`).
    /// Returns the impact velocity scaling rate for the 9-flute crown splash.
    fn render_drop(&self, clock: f64, exit_time: f64, state: &mut [KoiState; COUNT]) -> f64 {
        let seeds = drop_seeds();
        let f = clock * TAU / 6.0;
        let rise = ramp(exit_time, 0.0, 0.12);
        let fall = sat((exit_time - 0.12) / 0.26);
        let lev = 1.2 * (f + 0.38).sin();
        let stretch = 0.083 * rise + 0.067 * fall * fall;
        let mut avg = 0.0_f64;
        let mut lower = -100.0_f64;

        for (i, seed) in seeds.iter().enumerate() {
            let u = seed.u;
            let k = seed.k;
            let mut a =
                seed.a + 0.17 * (f + u * 3.0).sin() + 0.065 * (2.0 * f - 4.0 * u).sin();
            let h = 1.0 - u;
            let lag = 0.30 * h + 0.045 * (a - 2.4 * h).sin();
            let wave_up = self.voice_at(lag);
            let wrap_band = 0.5 + 0.5 * (14.0 * h - 12.0 * f + 2.0 * a).sin();
            let ribbon = bell((3.5 * h - 2.6 * f + a).sin() / 0.42);
            let crest = wave_up * self.pulse_at(lag);
            let glide = wave_up * (0.4 + 0.6 * wrap_band);
            a += 0.24 * glide;

            let slope = (drop_profile((u + 0.0001).min(1.0))
                - drop_profile((u - 0.0001).max(0.0)))
                / (0.0002 * DROP_HEIGHT);
            let normal = 1.0 / 1.0_f64.hypot(slope);
            // A local pressure crest and its trailing trough move along the local surface normal
            // without any whole-drop scale pumping.
            let mobile = ramp(u, 0.0, 0.17) * (0.12 + 0.88 * sq(a.sin()));
            let trail = self.voice_at(lag + 0.075) * self.pulse_at(lag + 0.075);
            let dr = 1.72 * mobile * (crest - 0.58 * trail);
            let slip = 0.95 * mobile * glide;
            let r = drop_profile(u) * k + (dr - slip * slope) * normal;
            let y_raw = -57.0 + DROP_HEIGHT * u + lev - (dr * slope + slip) * normal;
            let z = r * a.sin();
            let mut x = r * a.cos();
            let persp = 320.0 / (320.0 - z);
            x *= persp;
            let y = (y_raw - 1.0) * persp + 1.0;

            let nz = a.sin() / 1.0_f64.hypot(slope);
            let edge = (1.0 - nz.abs()).max(0.0).powf(3.3);
            let front = ease((a.sin() + 0.05) * 4.0);
            let glint = front
                * bell((a.cos() + 0.53 + 0.17 * ((u - 0.51) * 11.0 + 0.18 * f.sin()).cos()) / 0.124)
                * bell((u - 0.476) / 0.10);
            let caustic =
                bell((u - 0.857 + 0.062 * a.cos() + 0.032 * (3.0 * a + 2.0 * f).sin()) / 0.095);
            let lens = bell((u - 0.92 + 0.035 * (3.0 * a + f).sin()) / 0.043)
                * (0.5 + 0.5 * (2.0 * a + f).cos());
            let flick = 0.8 + 0.2 * (2.0 * f + 8.0 * u + 3.0 * a).sin() + 0.12 * (4.0 * f + 9.0 * a).sin();
            let depth = 0.35 + 0.65 * front;
            let mut d = (0.007 + 0.024 * front) * depth * (0.55 + 0.45 * bell((u - 0.74) / 0.27))
                + 0.41 * edge
                + 1.35 * glint
                + (0.09 * caustic + 0.23 * lens) * flick;
            d *= 0.60 + 0.79 * drop_rand01(i, 7);
            let mut tone: u8 = if edge > 0.35 || glint > 0.14 || lens > 0.61 {
                2
            } else if caustic > 0.48 || edge > 0.105 {
                1
            } else {
                0
            };
            if i >= DROP_SURFACE {
                d = (0.024 + 0.22 * caustic + 0.09 * lens) * depth * flick;
                tone = if caustic > 0.65 { 1 } else { 0 };
            }
            if sparkle(i as u32) {
                d *= 0.26 + 0.52 * glint + 0.16 * edge;
            }
            let mut shimmer =
                (0.010 + crest) * sq(wave_up) * depth * (0.25 + 0.75 * drop_rand01(i, 11));
            shimmer *= 0.06 + 1.5 * sq(wrap_band) + 2.1 * ribbon + 0.6 * bell(u / 0.09);
            if i >= DROP_SURFACE {
                shimmer *= 0.35;
            }
            d += shimmer * if sparkle(i as u32) { 0.34 } else { 1.0 };
            if shimmer > 0.09 {
                tone = 2;
            }
            state[i] = KoiState::simple(x, y, 0.0, 0.0, d, z / 55.0, tone);
            avg += y / DROP_BODY as f64;
            lower = lower.max(y);
        }

        let travel = DROP_WATER - lower + 2.3 - 0.15 * (lower - avg);
        let inv_sq = 1.0 / (1.0 + stretch).sqrt();
        for p in &mut state[..DROP_BODY] {
            p.x *= inv_sq;
            p.y += -2.3 * rise + travel * fall * fall + (p.y - avg) * stretch;
            p.vy = fall * 0.48 * 2.0 * (travel + 0.067 * (p.y - avg)) / 0.26;
            p.d *= 1.0 - 0.16 * fall;
        }

        // The shadow is one round pool of light on the water, with no edge and no second shape under it. Soft
        // ripples run outward from the middle. Silence keeps them faint, and each word sends brighter ones.
        for i in DROP_BODY..COUNT {
            let j = drop_rand01(i, 2);
            let m = drop_rand01(i, 6);
            let s = (i - DROP_BODY) as f64 / (COUNT - DROP_BODY) as f64;
            let a = i as f64 * DROP_GA + 0.5 * (j - 0.5) + 0.16 * (f + 5.0 * s).sin();
            let out = (s + 0.05 * (m - 0.5)).max(0.0).powf(0.62);
            let word = self.voice_at(0.26 * out);
            let wave = 9.5 * out - 2.0 * f;
            let bank = 0.07 * (2.0 * a + f).sin() + 0.05 * (3.0 * a - 2.0 * f + 1.3).sin();
            let r = SHADOW * out * (1.0 + bank) + (0.7 + 0.9 * word) * wave.cos();
            let (x, z) = (r * a.cos(), r * a.sin());
            let y = DROP_WATER + SHADOW_TILT * z - (0.35 + 0.8 * word) * wave.sin();
            let crest = sq(0.5 + 0.5 * wave.sin());
            let soft = (1.0 - sq(out)).max(0.0).powf(1.3);
            let d = soft
                * (0.030 + 0.060 * crest + 0.030 * bell(out / 0.45) + (0.03 + 0.24 * crest) * sq(word))
                * (0.82 + 0.36 * m)
                * (1.0 + 0.8 * fall);
            state[i] = KoiState::simple(
                x,
                y,
                0.0,
                0.0,
                d * if sparkle(i as u32) { 0.10 } else { 1.0 },
                z / 88.0,
                if out < 0.45 && m > 0.5 { 2 } else { 1 },
            );
            // Wide, faint grains melt into one another, so no single dot stands out.
            state[i].rad_scale = 1.9;
        }

        // Match the centroid speed at contact. Splash time spans 0.4 seconds.
        let impact_y = avg - 2.3 + travel;
        0.4 * (2.0 * travel / 0.26) / (DROP_WATER - impact_y).max(1.0)
    }
}

// ---- L3 Banked Pond Current (active search/find/open/write/timer/tool work) ----

struct CurrentScene {
    f: f64,
    w: f64,
    bank: f64,
    orbit: f64,
    course: Course,
}

impl CurrentScene {
    fn angle(&self, x: f64) -> f64 {
        self.orbit - 0.0205 * x / self.course.wide + 0.055 * (0.055 * x + self.f).sin()
    }

    fn axis(&self, mut p: V, x: f64) -> V {
        rotate(&mut p.y, &mut p.z, self.bank);
        let (_, way) = self.course.at(self.angle(x));
        let b = (32.0 * way.z).atan2(-38.0 * way.x);
        rotate(&mut p.x, &mut p.z, -b);
        self.course.view(p)
    }

    fn swim(&self, mut p: V) -> V {
        let x = p.x;
        let r = sq(sat((x + 24.0) / 84.0));
        let beat = self.w - 0.077 * x;
        p.z += r * 8.4 * beat.sin() + 0.65 * (self.w + 0.6).sin() * sat((-x - 14.0) / 38.0);
        p.y += r * 4.2 * (beat + 0.73).sin() + 0.24 * beat.sin();
        let path = |x| {
            let a = self.angle(x);
            let (at, _) = self.course.at(a);
            self.course.view(V::new(
                38.0 * self.course.wide * at.x,
                3.6 * (2.0 * a + 0.54).sin() + 2.0 * self.f.sin(),
                32.0 * self.course.wide * at.z,
            ))
        };
        p.x = 0.0;
        let mut pos = path(x).add(self.axis(p.scale(0.8), x));
        if x > 18.0 {
            let bend = ramp(self.orbit, 0.1, 1.09) * ramp(self.orbit, 2.35, 1.54) * self.course.bend;
            let mut trail = V::new(x - 18.0, p.y, p.z);
            rotate(&mut trail.x, &mut trail.y, 0.44 + 0.045 * beat.sin());
            rotate(&mut trail.x, &mut trail.z, -0.97);
            pos = between(pos, path(18.0).add(trail.scale(0.8)), bend);
        }
        let pos = pos.scale(self.course.zoom).add(self.course.shift);
        let lens = 520.0 / (520.0 - pos.z);
        V::new(pos.x * lens, pos.y * lens, pos.z)
    }

    fn koi(&self, sources: &[usize], light: impl Fn(f64) -> f64, state: &mut [KoiState]) {
        use Part::*;
        let fish = &base_sculpture().fish;
        let facing = self.axis(V::new(0.0, 0.0, 1.0), -40.0).z;
        let eyes = [-1.0, 1.0].map(|side| self.swim(V::new(-40.0, -4.3, side * 7.3)));
        let mut depth = [-100.0_f64; 4096];
        for (j, &source) in sources.iter().enumerate() {
            let Grain {
                mut p,
                part,
                power,
                u,
                v,
                ..
            } = fish[source];
            let (gain, tone) = coat()[source];
            let x = p.x;
            let beat = self.w - 0.077 * x;
            match part {
                Tail => {
                    p.y += (p.y - 1.0)
                        * u
                        * (0.105 * (beat - 0.7).sin() + 0.06 * (2.0 * self.f - u).sin());
                    p.z += u * u * 4.4 * (beat - 1.2 * u).sin();
                    let a = self.angle(x);
                    rotate(
                        &mut p.y,
                        &mut p.z,
                        u * (0.55 * a.sin() + 0.26 * a.cos() + 0.11 * beat.sin()),
                    );
                }
                Fan | Pelvic => {
                    let side = if p.z > 0.0 { 1.0 } else { -1.0 };
                    let e = self.w - 0.85 * u + side * 0.45;
                    p.y += u * 2.4 * e.sin();
                    p.x += u * 2.8 * e.cos();
                    p.z += side * u * 3.6 * e.cos();
                    let face = self.axis(V::new(0.0, 0.0, 1.0), x).z.abs();
                    let tuck = 0.14 + 0.81 * ease((0.91 - face) / 0.60);
                    let (wall, root) = if part == Fan {
                        (8.5, -28.0)
                    } else {
                        (4.5, 0.0)
                    };
                    p.z = side * (wall + (side * p.z - wall).max(0.0) * (1.0 - 0.8 * tuck));
                    p.y = (p.y - 5.0) * (1.0 - 0.45 * tuck);
                    p.x += 7.0 * u * tuck - root;
                    rotate(&mut p.x, &mut p.y, -0.47 * tuck);
                    p.x += root;
                    p.y += 5.0;
                }
                Dorsal => {
                    p.y += (p.y + 11.0) * 0.11 * beat.sin();
                    p.z += 2.0 * u * (beat - 0.6).sin();
                }
                Barbel => {
                    let a = self.w - 2.0 * u + v;
                    p.y += u * (1.25 * a.sin() + 0.55 * (self.f - u).cos());
                    p.x += u * 0.85 * a.cos();
                }
                _ => {}
            }
            let mut pos = self.swim(p);
            if matches!(part, Fan | Pelvic) {
                let t = sat((p.x + 52.0) / 76.0);
                let belly = self
                    .swim(V::new(p.x, koi_spine(t) + 0.88 * koi_radius(t), 0.0))
                    .y;
                if pos.y > belly - 7.0 {
                    pos.y = belly - 7.0 + 9.7 * ((pos.y - belly + 7.0) / 12.0).tanh();
                }
            }
            let front = self.axis(V::new(0.0, p.y, p.z), x).z;
            let mut d = power * (0.37 + 0.83 * ease((front + 7.0) / 14.0));
            if part == Fan {
                d *= 0.85 - 0.42 * u;
            } else if part == Tail {
                d = power * (0.61 + 0.46 * u);
            }
            if matches!(part, Dorsal | Arch) || (part == Body && v < -0.25) {
                d *= 1.0 + light(x) * 0.82;
            }
            d *= if sparkle(j as u32) {
                0.55
            } else {
                1.1 - 0.27 * salt(j as u32)
            };
            if part == Eye {
                let c = eyes[usize::from(v > 0.0)];
                pos = if u == 1.0 {
                    c.add(V::new(-0.68, -0.84, 2.0))
                } else {
                    let a = eye_angle(p);
                    c.add(V::new(4.72 * a.cos(), 4.57 * a.sin(), 0.0))
                };
                d = (if u == 1.0 { 5.4 } else { 0.235 }) * ease((v * facing + 0.24) / 0.48);
            }
            d *= gain * 1.12;
            let cell = depth_cell(pos.x, pos.y);
            depth[cell] = depth[cell].max(pos.z);
            state[j] = KoiState::simple(pos.x, pos.y, 0.0, 0.0, d, pos.z, tone);
        }

        for j in 0..COUNT {
            let p = &mut state[j];
            if j >= sources.len() || fish[sources[j]].part != Eye {
                let front = front_depth(&depth, depth_cell(p.x, p.y));
                p.d *= 1.0 - 0.85 * ease((front - p.z - 3.0) / 11.0);
                for (side, eye) in [-1.0, 1.0].into_iter().zip(eyes) {
                    let dist = (eye.x - p.x).hypot(eye.y - p.y);
                    p.d *= 1.0 - ease((side * facing + 0.24) / 0.48) * ease((5.8 - dist) / 1.45);
                }
            }
            p.z = (p.z / 146.0 - 0.17).min(0.08);
            let b = TAU * salt(j as u32);
            p.x += 0.14 * (b + self.f).cos();
            p.y += 0.14 * (b + self.f).sin();
            let h = (j as u32).wrapping_mul(2_654_435_761);
            p.d *= if h % 100 < 14 {
                let frequency = if h & 256 != 0 { 2.0 } else { 1.0 };
                0.9 + 0.52 * (frequency * self.f + b * 0.25).sin()
            } else {
                0.95
            };
        }
    }
}

fn current_pulse(f: f64) -> f64 {
    0.28 + 0.16 * (2.0 * f).sin() + 0.10 * (3.0 * f + 0.7).cos()
}

fn current_orbit(tick: usize) -> f64 {
    let f = TAU * tick as f64 / 360.0;
    f - 2.14 + 0.105 * (2.0 * f - 0.6).sin() + 0.06 * f.sin()
}

fn current_frame(tick: usize, state: &mut [KoiState]) {
    current_scene(tick, 0.0, CIRCUIT, |_| None, state);
}

/// Draw the working koi `late` radians behind its place on the circuit. The trail keeps its place in the water.
/// `rider` gives the spot on the koi and the light of a trail grain that the koi carries until it swims past
/// the place of that grain.
fn current_scene(tick: usize, late: f64, course: Course, rider: impl Fn(usize) -> Option<(V, f64)>, state: &mut [KoiState]) {
    let f = TAU * tick as f64 / 360.0;
    let home = current_orbit(tick);
    let orbit = home - late;
    let scene = CurrentScene {
        f,
        // The tail beats faster while the koi catches up.
        w: 4.0 * f + 0.28 * (2.0 * f).sin() - TAIL_BEATS * late,
        bank: 0.06 + 0.105 * (2.0 * f - 0.7).sin(),
        orbit,
        course,
    };
    let pulse = current_pulse(f);
    for (j, out) in state[L3_BODY_COUNT..].iter_mut().enumerate() {
        let i = j + L3_BODY_COUNT;
        let b = TAU * fract(j as f64 * 0.754_877_666_25 + 0.47);
        let u = fract(j as f64 * 0.618_033_988_75 + 0.19);
        let h = rand1(j + 72) - 0.5;
        let depth = 2.0 * rand1(j + 500);
        let age = u + 0.02 * (8.0 * u + 2.0 * f + b).sin();
        let a =
            home - 1.24 - (2.85 + 0.21 * depth) * age + 0.31 * (f + depth).sin() + 0.22 * depth;
        let wave = current_pulse(f - TAU * 0.54 * age / 6.0);
        let bloom = 0.56 * pulse + 0.44 * wave;
        let radial = 2.8 * (3.0 * a - f + 0.9 * depth).sin()
            + 2.1 * (2.0 * a + f).cos()
            + (if j % 7 == 0 { 7.0 } else { 2.8 }) * h;
        let r = 28.0
            + 9.1 * depth
            + radial
            + (5.0 + 1.4 * depth) * bloom
            + 4.3 * (4.0 * age + depth).sin();
        let y = 3.7 * (2.0 * a + 0.54).sin()
            + 1.6 * (4.0 * a + f + depth * 0.8).sin()
            + 1.25 * (rand1(j + 394) - 0.5);
        let water = |a: f64, r: f64, y: f64| {
            let (at, _) = course.at(a);
            let r = r * course.wide;
            course.view(V::new(r * at.x, y, 0.85 * r * at.z)).scale(course.zoom).add(course.shift)
        };
        let ride = rider(j).map(|(spot, light)| {
            let seat = scene.angle(spot.x);
            let free = (home - a - (orbit - seat)).clamp(SHED, SHED_FIRST);
            let gone = ramp(late, free, free - SHED);
            (scene.swim(spot).sub(water(seat, 38.0, 0.0)), seat, light, gone)
        });
        let p = match ride {
            Some((body, seat, _, gone)) => water(mix(seat, a, gone), mix(38.0, r, gone), y * gone).add(body.scale(1.0 - gone)),
            None => water(a, r, y),
        };
        let lace = sq((2.0 * a + 2.0 * f + depth * 1.1).sin());
        let mut d = 0.86
            * (0.038 + 0.42 * bloom + 0.25 * wave)
            * (0.08 + 1.06 * lace)
            * (0.05 + 0.95 * (0.5 * TAU * sat(age)).sin());
        d *= (if sparkle(i as u32) { 0.32 } else { 1.42 }) / (1.0 + 1.45 * salt(i as u32))
            * (0.5 + rand1(j + 901));
        if let Some((_, _, light, gone)) = ride {
            d = mix(light, d, gone);
        }
        let tone = if i % 4 == 1 { 1 } else { 2 };
        *out = KoiState::simple(p.x, p.y, 0.0, 0.0, d, p.z, tone);
    }
    scene.koi(
        current_model(),
        |x| pulse * (0.6 + 0.4 * (0.17 * x - 5.0 * f).cos()),
        state,
    );
}

fn cap_fins(state: &mut [KoiState]) {
    let fish = &base_sculpture().fish;
    let diameter = |i: usize, p: &KoiState| {
        let stretch = ((p.vx.hypot(p.vy) - 18.0) / 145.0).max(0.0);
        (2.7 + 1.55 * salt(i as u32))
            * (if sparkle(i as u32) { 1.08 } else { 1.0 })
            * (1.0 + stretch)
    };
    let mut body = [0.0; 466];
    let mut n = 0;
    for (i, &source) in current_model().iter().enumerate() {
        if fish[source].part == Part::Body {
            body[n] = diameter(i, &state[i]) * (1.0 + 0.28 * state[i].z);
            n += 1;
        }
    }
    debug_assert_eq!(n, body.len());
    body.sort_unstable_by(f64::total_cmp);
    let cap = 0.5 * (body[n / 2 - 1] + body[n / 2]);
    for (i, &source) in current_model().iter().enumerate() {
        if matches!(fish[source].part, Part::Fan | Part::Pelvic) {
            let p = &mut state[i];
            p.z = p.z.min((cap / diameter(i, p) - 1.0) / 0.28);
        }
    }
}

/// Place of a grain along the koi, 0 at the snout and 1 at the tail tip. The trail comes last.
pub fn current_aft(i: usize) -> f64 {
    current_model().get(i).map_or(1.0, |&source| {
        sat((base_sculpture().fish[source].p.x + 52.0) / 114.0)
    })
}

/// Ticks of the glide from Rest into the circuit.
const GLIDE_TICKS: usize = 90;
/// Tick of the circuit where the glide arrives, one lap after the koi leaves its resting place.
const ARRIVAL: usize = 460;
/// Bearing where the circuit runs straight to the left, as the resting koi does.
const JOIN: f64 = 0.25 * TAU;
/// Radius of the lap where it begins, as a share of the circuit.
const WIDE: f64 = 1.45;
/// Tail beat per radian that the koi swims beyond its normal pace.
const TAIL_BEATS: f64 = 3.0;
/// Radians that the koi swims while a grain leaves it, and radians left when the first grain may leave.
const SHED: f64 = 1.1;
const SHED_FIRST: f64 = 3.2;

/// Rest to work. The same koi swims one lap that spirals in to the circuit, and the trail grows behind its tail.
struct Glide {
    tick: usize,
    /// Radians that the koi still has to swim beyond its normal pace.
    late: f64,
    /// Spot on the koi of each grain that becomes the trail.
    seats: Vec<V>,
    from: Vec<KoiState>,
    /// Distance of each grain from its place and light on the model when the glide began.
    off: Vec<(f64, f64, f64)>,
    last: Vec<(f64, f64)>,
}

impl Glide {
    fn draw(&self, p: f64, state: &mut [KoiState; COUNT]) {
        let turn = ramp(p, 0.0, 0.80);
        let course = Course {
            join: JOIN,
            // Only the end of the trail is still on the straight water by then.
            bend: ramp(p, 0.55, 0.95),
            wide: mix(WIDE, 1.0, ramp(p, 0.08, 0.85)),
            // The view looks down into the turn, so the koi never folds up at the end of the loop.
            tilt: mix(0.09, CIRCUIT.tilt, ramp(p, 0.0, 0.50)) - 0.36 * ramp(p, 0.0, 0.42) * ramp(p, 0.92, 0.46),
            roll: mix(0.045, CIRCUIT.roll, turn),
            zoom: mix(1.25, 1.0, turn),
            shift: V::new(-51.0, 4.0, 0.0)
                .scale(1.0 - ramp(p, 0.0, 0.32))
                .add(V::new(3.0, -9.0, 0.0).scale(ramp(p, 0.0, 0.34) * ramp(p, 0.90, 0.40))),
        };
        let rider = |j: usize| Some((self.seats[j], self.from[L3_BODY_COUNT + j].d));
        // The koi starts from rest, so it first holds back the pace of the circuit.
        let start = ARRIVAL - GLIDE_TICKS;
        let pace = GLIDE_TICKS as f64 * (current_orbit(start + 1) - current_orbit(start));
        let late = self.late * (1.0 - ease(p)) + pace * p * (1.0 - p).powi(4);
        current_scene(start + self.tick, late, course, rider, state);
    }
}

pub struct CurrentState {
    tick: usize,
    frames: Option<Frames>,
    glide: Option<Glide>,
}

impl CurrentState {
    pub fn new() -> Self {
        Self {
            tick: 0,
            frames: None,
            glide: None,
        }
    }

    pub fn reset(&mut self) {
        *self = Self::new();
    }

    /// Start the glide from the resting koi on screen. `perm` gives the pose grain that each slot draws, and
    /// comes back with the grains of the working koi.
    pub fn start_glide(&mut self, hero: &[KoiState; COUNT], before: &[(f64, f64)], perm: &mut [usize; COUNT]) {
        self.tick = (ARRIVAL - GLIDE_TICKS) % 360;
        self.frames = None;
        let fish = &base_sculpture().fish;
        // Every grain of the working koi takes the same grain of the resting koi. A sparkle grain has to stay
        // one, so its neighbour on the same part steps in where the two koi differ.
        let mut slot = [0; COUNT];
        for (k, &i) in perm.iter().enumerate() {
            slot[i] = k;
        }
        let mut spare = [true; COUNT];
        let mut take = [None; COUNT];
        for (j, &i) in current_model().iter().enumerate() {
            if sparkle(i as u32) == sparkle(j as u32) {
                take[j] = Some(i);
                spare[i] = false;
            }
        }
        for (j, &i) in current_model().iter().enumerate() {
            if take[j].is_none() {
                let g = fish[i];
                let near = |k: &usize| fish[*k].p.sub(g.p).len3() + if fish[*k].part == g.part { 0.0 } else { 40.0 };
                let best = (0..COUNT)
                    .filter(|&k| spare[k] && sparkle(k as u32) == sparkle(j as u32))
                    .min_by(|a, b| near(a).total_cmp(&near(b)))
                    .unwrap();
                take[j] = Some(best);
                spare[best] = false;
            }
        }
        // The rest slips aft and becomes the trail.
        for class in [false, true] {
            let mut rest = (0..COUNT).filter(|&k| spare[k] && sparkle(k as u32) == class);
            for j in L3_BODY_COUNT..COUNT {
                if sparkle(j as u32) == class {
                    take[j] = rest.next();
                }
            }
        }
        let take = take.map(|i| i.unwrap());
        for (j, &i) in take.iter().enumerate() {
            perm[slot[i]] = j;
        }
        let mut glide = Glide {
            tick: 0,
            late: current_orbit(ARRIVAL - GLIDE_TICKS) - (JOIN - 1.09 / WIDE),
            seats: take[L3_BODY_COUNT..]
                .iter()
                .map(|&i| {
                    let p = fish[i].p;
                    let flank = fish.iter().filter(|g| g.part == Part::Body).map(|g| g.p);
                    let near = flank.min_by(|a, b| a.sub(p).len3().total_cmp(&b.sub(p).len3())).unwrap();
                    between(near, p, 0.15)
                })
                .collect(),
            from: take.iter().map(|&i| hero[slot[i]]).collect(),
            off: Vec::new(),
            last: take.iter().map(|&i| (hero[slot[i]].x, hero[slot[i]].y)).collect(),
        };
        let mut model = [KoiState::default(); COUNT];
        glide.draw(0.0, &mut model);
        glide.off = take
            .iter()
            .zip(&model)
            .map(|(&i, m)| {
                let (r, b) = (hero[slot[i]], before[slot[i]]);
                (2.0 * r.x - b.0 - m.x, 2.0 * r.y - b.1 - m.y, r.d - m.d)
            })
            .collect();
        self.glide = Some(glide);
    }

    /// Swim one tick of the glide into `state`, which holds the working koi of this tick. Returns true at the end.
    pub fn step_glide(&mut self, state: &mut [KoiState; COUNT]) -> bool {
        let Some(glide) = &mut self.glide else {
            return true;
        };
        glide.tick += 1;
        let p = glide.tick as f64 / GLIDE_TICKS as f64;
        let mut model = [KoiState::default(); COUNT];
        glide.draw(p, &mut model);
        let (own, arrive) = (1.0 - ramp(p, 0.0, 0.40), ramp(p, 0.90, 1.0));
        for (j, live) in state.iter_mut().enumerate() {
            let (m, from, off, last) = (model[j], glide.from[j], glide.off[j], &mut glide.last[j]);
            let x = mix(m.x + off.0 * own, live.x, arrive);
            let y = mix(m.y + off.1 * own, live.y, arrive);
            let (vx, vy) = ((x - last.0) * 0.42 / DT, (y - last.1) * 0.42 / DT);
            let limit = (130.0 / vx.hypot(vy).max(1.0)).min(1.0);
            *last = (x, y);
            let light = (m.d + off.2 * own).max(0.0);
            let late = noise_hash(j as u32 + 70001);
            *live = KoiState::simple(
                x,
                y,
                vx * limit,
                vy * limit,
                mix(light, live.d, arrive),
                mix(from.z, live.z, ramp(p, 0.0, 0.8)),
                if p > 0.15 + 0.5 * late { live.tone } else { from.tone },
            );
            live.salt_override = mix(f64::from(from.salt_override), salt(j as u32), ramp(p, 0.0, 0.7)) as f32;
        }
        let done = glide.tick >= GLIDE_TICKS;
        if done {
            self.glide = None;
        }
        done
    }

    pub fn step(&mut self, reduced_motion: bool, state: &mut [KoiState; COUNT]) {
        if reduced_motion {
            self.reset();
            current_frame(0, state);
            freeze(state);
        } else {
            let frames = self.frames.get_or_insert_with(|| {
                current_frame((self.tick + 359) % 360, state);
                let mut frames = Frames::new(state);
                current_frame(self.tick, &mut frames.middle);
                frames
            });
            self.tick = (self.tick + 1) % 360;
            current_frame(self.tick, state);
            frames.present(state, true);
        }
        cap_fins(state);
    }
}
