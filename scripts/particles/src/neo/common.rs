//! Shared 3D math, particle lighting, spark-slot seating, and geometry helpers for the Neo theme.
//! Sculpture space is +X right, +Y up, +Z toward viewer; screen space is logical px with +Y down.
#![allow(dead_code)]

use std::f64::consts::PI;
use std::sync::OnceLock;

pub const COUNT: usize = 1792;
pub const CAPABILITY: &str = "neo_v1";
pub const TAU: f64 = std::f64::consts::TAU;
pub const DT: f64 = 1.0 / 60.0;
pub const EYE: f64 = 340.0;
pub const ACTIVITY_PX: f64 = 52.0;
/// Loop duration for analytical seamless cycles (4.0 seconds = 240 ticks at 60 fps).
pub const LOOP_SECS: f64 = 4.0;

#[derive(Clone, Copy, Default, Debug)]
pub struct V {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl V {
    #[inline]
    pub const fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }
    #[inline]
    pub fn add(self, b: Self) -> Self {
        Self::new(self.x + b.x, self.y + b.y, self.z + b.z)
    }
    #[inline]
    pub fn sub(self, b: Self) -> Self {
        Self::new(self.x - b.x, self.y - b.y, self.z - b.z)
    }
    #[inline]
    pub fn scale(self, k: f64) -> Self {
        Self::new(self.x * k, self.y * k, self.z * k)
    }
    #[inline]
    pub fn dot(self, b: Self) -> f64 {
        self.x * b.x + self.y * b.y + self.z * b.z
    }
    #[inline]
    pub fn cross(self, b: Self) -> Self {
        Self::new(
            self.y * b.z - self.z * b.y,
            self.z * b.x - self.x * b.z,
            self.x * b.y - self.y * b.x,
        )
    }
    #[inline]
    pub fn len(self) -> f64 {
        self.dot(self).sqrt()
    }
    #[inline]
    pub fn unit(self) -> Self {
        let l = self.len().max(1e-9);
        self.scale(1.0 / l)
    }
    #[inline]
    pub fn rot_x(self, a: f64) -> Self {
        let (s, c) = a.sin_cos();
        Self::new(self.x, self.y * c - self.z * s, self.y * s + self.z * c)
    }
    #[inline]
    pub fn rot_y(self, a: f64) -> Self {
        let (s, c) = a.sin_cos();
        Self::new(self.x * c + self.z * s, self.y, -self.x * s + self.z * c)
    }
    #[inline]
    pub fn rot_z(self, a: f64) -> Self {
        let (s, c) = a.sin_cos();
        Self::new(self.x * c - self.y * s, self.x * s + self.y * c, self.z)
    }
    #[inline]
    pub fn apply_view(self, yaw: f64, pitch: f64, roll: f64) -> Self {
        let p = if roll != 0.0 { self.rot_z(roll) } else { self };
        let p = if yaw != 0.0 { p.rot_y(yaw) } else { p };
        if pitch != 0.0 { p.rot_x(pitch) } else { p }
    }
    #[inline]
    pub fn turn(self, axis: Self, angle: f64) -> Self {
        let (s, c) = angle.sin_cos();
        self.scale(c)
            .add(axis.cross(self).scale(s))
            .add(axis.scale(axis.dot(self) * (1.0 - c)))
    }
}

#[inline]
pub fn sat(t: f64) -> f64 {
    t.clamp(0.0, 1.0)
}

#[inline]
pub fn mix(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

#[inline]
pub fn smooth(a: f64, b: f64, x: f64) -> f64 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

#[inline]
pub fn smoother(a: f64, b: f64, x: f64) -> f64 {
    let t = ((x - a) / (b - a)).clamp(0.0, 1.0);
    t * t * t * (10.0 + t * (-15.0 + t * 6.0))
}

#[inline]
pub fn fract(x: f64) -> f64 {
    x - x.floor()
}

#[inline]
pub fn wrap(d: f64) -> f64 {
    fract(d + 0.5) - 0.5
}

#[inline]
pub fn bump(d: f64, w: f64) -> f64 {
    let r = d / w;
    (-0.5 * r * r).exp()
}

#[inline]
pub fn crest(at: f64, head: f64, w: f64) -> f64 {
    bump(wrap(at - head), w)
}

#[inline]
pub fn hump(u: f64, a: f64, b: f64, c: f64, d: f64) -> f64 {
    smooth(a, b, u) * (1.0 - smooth(c, d, u))
}

#[inline]
pub fn fade(s: f64, lo: f64, hi: f64) -> f64 {
    smooth(0.0, lo, s) * (1.0 - smooth(1.0 - hi, 1.0, s))
}

#[inline]
pub fn hash01(mut i: u32) -> f64 {
    i = (i ^ (i >> 16)).wrapping_mul(0x7feb_352d);
    i = (i ^ (i >> 15)).wrapping_mul(0x846c_a68b);
    f64::from(i ^ (i >> 16)) * 2.328_306_436_538_696_3e-10
}

#[inline]
pub fn is_spark_slot(slot: usize) -> bool {
    ((slot as u32).wrapping_mul(2_654_435_761) % 100) < 12
}

/// Precomputed 32-bit WGSL sparkle slots (219 slots) and body slots (1573 slots).
pub fn spark_tables() -> &'static (Vec<usize>, Vec<usize>) {
    static TABLES: OnceLock<(Vec<usize>, Vec<usize>)> = OnceLock::new();
    TABLES.get_or_init(|| {
        let mut sparks = Vec::with_capacity(224);
        let mut body = Vec::with_capacity(COUNT);
        for slot in 0..COUNT {
            if is_spark_slot(slot) {
                sparks.push(slot);
            } else {
                body.push(slot);
            }
        }
        (sparks, body)
    })
}

/// Unlit 3D sculpture grain before camera projection and chiaroscuro lighting.
#[derive(Clone, Copy, Default, Debug)]
pub struct RawGrain {
    pub p: V,
    pub n: V,
    pub rim: f64,
    pub gain: f64,
    pub shade: f64,
}

impl RawGrain {
    #[inline]
    pub fn new(p: V, n: V, rim: f64, gain: f64) -> Self {
        Self {
            p,
            n: n.unit(),
            rim,
            gain,
            shade: 0.0,
        }
    }
    #[inline]
    pub fn with_shade(mut self, shade: f64) -> Self {
        self.shade = shade;
        self
    }
}

/// Lit screen-space grain ready to pack into `koi_dust` GPU rows.
#[derive(Clone, Copy, Default, Debug)]
pub struct Grain {
    pub x: f64,
    pub y: f64,
    pub vx: f64,
    pub vy: f64,
    pub d: f64,
    pub z: f64,
    pub tone: u8,
    pub rad_scale: f64,
    pub shade: f64,
}

impl Grain {
    /// Pack into GPU Particle layout read by `koi_dust` in dust.wgsl.
    #[inline]
    pub fn row(&self, slot: u32, dx: f32, dy: f32) -> [f32; 12] {
        const BLUR: f64 = 0.5;
        let salt_b = (slot.wrapping_mul(1_597_334_677) >> 24) as f32 / 255.0;
        [
            self.x as f32 + dx,
            self.y as f32 + dy,
            self.d.max(0.0) as f32,
            self.z.clamp(-1.0, 1.0) as f32,
            (BLUR * self.vx) as f32,
            (BLUR * self.vy) as f32,
            self.rad_scale.max(0.05) as f32,
            salt_b,
            0.0,
            f32::from(self.tone),
            0.0,
            self.shade.clamp(0.0, 1.0) as f32,
        ]
    }
}

pub type RawPose = [RawGrain; COUNT];
pub type Pose = [Grain; COUNT];

/// Deterministic permutation seating high-priority glitter grains into the 219 GPU spark slots.
/// `priority` MUST be static (time-independent) for a given icon so slot IDs never shuffle frame-to-frame.
pub fn seat_sparks(raw: &[RawGrain; COUNT], priority: &[f64; COUNT], out: &mut [RawGrain; COUNT]) {
    let (sparks, body) = spark_tables();
    let mut order: Vec<usize> = (0..COUNT).collect();
    order.sort_by(|&a, &b| {
        priority[b]
            .partial_cmp(&priority[a])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.cmp(&b))
    });
    for (k, &slot) in sparks.iter().enumerate() {
        out[slot] = raw[order[k]];
    }
    for (k, &slot) in body.iter().enumerate() {
        out[slot] = raw[order[sparks.len() + k]];
    }
}

/// Optional damping on the 219 sparkle slots so fine outlines stay velvety gold.
pub fn damp_sparks(raw: &mut [RawGrain; COUNT], factor: f64) {
    let (sparks, _) = spark_tables();
    for &slot in sparks {
        raw[slot].gain *= factor;
    }
}

/// Soft knee damping on the 219 sparkle slots (matching Batch C's smooth sparkle curve).
pub fn damp_sparks_knee(raw: &mut [RawGrain; COUNT]) {
    let (sparks, _) = spark_tables();
    for &slot in sparks {
        let g = raw[slot].gain;
        raw[slot].gain = g * (0.24 + 0.36 * smooth(0.55, 1.15, g));
    }
}

/// Scale down uniformly ONLY if projected xy exceeds `max_proj` (keeps safe headroom inside 58 px).
pub fn fit_safe_bounds(raw: &mut [RawGrain; COUNT], max_proj: f64) {
    let mut peak = 0.0_f64;
    for g in raw.iter() {
        if g.gain <= 1e-4 {
            continue;
        }
        let k = EYE / (EYE - g.p.z).max(40.0);
        peak = peak.max((g.p.x * k).abs()).max((g.p.y * k).abs());
    }
    if peak > max_proj {
        let s = max_proj / peak;
        for g in raw.iter_mut() {
            g.p = g.p.scale(s);
        }
    }
}

/// Amber in the shade, gold in the middle, champagne on the crest.
#[inline]
pub fn tone(d: f64) -> u8 {
    u8::from(d > 0.44) + u8::from(d > 0.90)
}

/// Project and light all 1,792 raw 3D grains using Neo's upper-left key light and warm rim chiaroscuro.
pub fn light_pose(raw: &RawPose, out: &mut Pose) {
    const KEY: V = V::new(-0.46, 0.58, 0.672);
    const BACK: V = V::new(0.78, -0.62, 0.0);

    for (src, dst) in raw.iter().zip(out.iter_mut()) {
        let k = EYE / (EYE - src.p.z).max(40.0);
        let sx = src.p.x * k;
        let sy = -src.p.y * k;
        let n = src.n.unit();
        let near = smooth(-24.0, 24.0, src.p.z);
        let key = n.dot(KEY).max(0.0);
        let rim_c = src.rim.clamp(0.0, 1.0);
        let face = (0.14 + 0.50 * key + rim_c * rim_c * (0.30 + 0.44 * key))
            * (0.22 + 0.78 * smooth(-0.45, 0.25, n.z));
        let edge = (1.0 - n.z.abs()).max(0.0).powi(2) * (n.x * BACK.x + n.y * BACK.y).max(0.0);
        let light = face * (0.36 + 0.64 * near) + 0.20 * edge * (0.35 + 0.65 * near);
        let d = (0.86 * light * src.gain.max(0.0)).max(0.0);
        let tone = tone(d);
        let rad_scale = 0.76 + 0.34 * near + 0.14 * rim_c;
        *dst = Grain {
            x: sx,
            y: sy,
            vx: 0.0,
            vy: 0.0,
            d,
            z: (src.p.z / ACTIVITY_PX).clamp(-1.0, 1.0),
            tone,
            rad_scale,
            shade: src.shade.clamp(0.0, 1.0),
        };
    }
}

/// Fibonacci sphere sample `(pos, nrm)` for index `i` of `n`.
#[inline]
pub fn fib_sphere_point(i: usize, n: usize, radius: f64) -> (V, V) {
    let fi = i as f64 + 0.5;
    let phi = (1.0 - 2.0 * fi / n as f64).clamp(-1.0, 1.0).acos();
    let theta = PI * (1.0 + 5.0_f64.sqrt()) * fi;
    let sp = phi.sin();
    let nrm = V::new(sp * theta.cos(), phi.cos(), sp * theta.sin());
    (nrm.scale(radius), nrm)
}

/// Rolling ring buffer of live voice amplitude at 60 Hz for phase-delayed wave propagation.
pub struct VoiceHistory {
    buf: [f64; 64],
    head: usize,
    smooth: f64,
}

impl VoiceHistory {
    pub fn new() -> Self {
        Self {
            buf: [0.0; 64],
            head: 0,
            smooth: 0.0,
        }
    }
    pub fn reset(&mut self) {
        self.buf = [0.0; 64];
        self.head = 0;
        self.smooth = 0.0;
    }
    pub fn push(&mut self, raw_level: f64) {
        let target = raw_level.clamp(0.0, 1.0);
        let rate = if target > self.smooth { 0.34 } else { 0.14 };
        self.smooth += (target - self.smooth) * rate;
        self.head = (self.head + 1) & 63;
        self.buf[self.head] = self.smooth;
    }
    /// Sample smoothed voice amplitude delayed by `delay_secs` (clamped to `[0, 1.0]` s).
    #[inline]
    pub fn sample_delayed(&self, delay_secs: f64) -> f64 {
        let ticks = (delay_secs * 60.0).clamp(0.0, 62.0);
        let lo = ticks.floor() as usize;
        let frac = ticks - lo as f64;
        let a = self.buf[self.head.wrapping_sub(lo) & 63];
        let b = self.buf[self.head.wrapping_sub(lo + 1) & 63];
        mix(a, b, frac)
    }
    #[inline]
    pub fn current(&self) -> f64 {
        self.smooth
    }
}

/// Builder helper accumulating exactly `COUNT` (1,792) grains + static spark priorities.
pub struct Builder {
    pub raw: RawPose,
    pub prio: [f64; COUNT],
    pub len: usize,
}

impl Builder {
    pub fn new() -> Self {
        Self {
            raw: [RawGrain::default(); COUNT],
            prio: [0.0; COUNT],
            len: 0,
        }
    }
    #[inline]
    pub fn left(&self) -> usize {
        COUNT.saturating_sub(self.len)
    }
    #[inline]
    pub fn push(&mut self, p: V, n: V, rim: f64, gain: f64, prio: f64) {
        if self.len < COUNT {
            self.raw[self.len] = RawGrain::new(p, n, rim, gain);
            self.prio[self.len] = prio;
            self.len += 1;
        }
    }
    #[inline]
    pub fn push_shaded(&mut self, p: V, n: V, rim: f64, gain: f64, shade: f64, prio: f64) {
        if self.len < COUNT {
            self.raw[self.len] = RawGrain::new(p, n, rim, gain).with_shade(shade);
            self.prio[self.len] = prio;
            self.len += 1;
        }
    }
    /// Transform all added grains by `(yaw, pitch, roll)`, seat sparks, clamp bounds, and return `RawPose`.
    pub fn finish(&mut self, yaw: f64, pitch: f64, roll: f64, scale: f64, spark_damp: Option<f64>, knee_damp: bool) -> RawPose {
        for g in self.raw[..self.len].iter_mut() {
            g.p = g.p.scale(scale).apply_view(yaw, pitch, roll);
            g.n = g.n.apply_view(yaw, pitch, roll).unit();
        }
        let mut seated = [RawGrain::default(); COUNT];
        seat_sparks(&self.raw, &self.prio, &mut seated);
        if knee_damp {
            damp_sparks_knee(&mut seated);
        } else if let Some(f) = spark_damp {
            damp_sparks(&mut seated, f);
        }
        fit_safe_bounds(&mut seated, 55.5);
        seated
    }
}
