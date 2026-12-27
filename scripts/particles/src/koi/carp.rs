//! A koi seen from above, for icons that place koi along a curve.
use super::common::*;

/// One grain of the koi, in body lengths. `s` runs from the snout (0) to the tail tips (1).
#[derive(Clone, Copy)]
pub struct Fleck {
    pub s: f64,
    /// Distance from the spine, and height above the water.
    pub c: f64,
    pub h: f64,
    pub d: f64,
    pub tone: u8,
    /// 0 on the body, up to 1 at the tip of a side fin.
    pub fin: f64,
}

fn hash(i: usize, k: usize) -> f64 {
    noise_hash((i + 4099 * k + 3307) as u32)
}

/// Half width of the body at `s`.
fn girth(s: f64) -> f64 {
    // A blunt nose that rounds into the shoulder.
    let nose = (1.0 - (1.0 - sat(s / 0.24)).powf(1.9)).max(0.0).powf(0.62);
    0.106 * nose * (1.0 - 0.83 * ease((s - 0.26) / 0.46))
}

/// A koi made of `n` grains.
pub fn carp(n: usize) -> Vec<Fleck> {
    let share = |k: f64| (k * n as f64) as usize;
    let mut out = Vec::with_capacity(n);
    let fleck = |s, c, h, d, tone, fin| Fleck { s, c, h, d, tone, fin };
    // Tail: two lobes with soft rays.
    for j in 0..share(0.19) {
        let u = ((j as f64 + 0.5) / share(0.19) as f64).powf(0.70);
        let v = 2.0 * fract(0.31 + j as f64 * 0.618_034) - 1.0;
        let v = v.signum() * v.abs().powf(0.62);
        let long = 0.62 + 0.38 * v.abs().powf(1.6);
        let ray = 0.60 + 0.40 * (16.0 * v).cos();
        let c = v * (0.018 + 0.135 * u.powf(1.25));
        out.push(fleck(0.70 + 0.30 * u * long, c, 0.02, (0.42 + 0.40 * u) * ray, if u > 0.55 { 2 } else { 1 }, 0.0));
    }
    // Side fins, wide at the shoulder and small at the hip.
    for (k, root, side_c, reach, from, to) in
        [(0.16, 0.190, 0.078, 0.255, 0.22, 1.12), (0.05, 0.450, 0.050, 0.130, 0.25, 0.95)]
    {
        for j in 0..share(k) {
            let u = (((j / 2) as f64 + 0.5) * 2.0 / share(k) as f64).min(1.0).powf(0.62);
            let v = fract(0.17 + (j / 2) as f64 * 0.618_034);
            let side = if j % 2 == 0 { 1.0 } else { -1.0 };
            let a = mix(from, to, v);
            // The front ray is the longest, so the fin sweeps back like a sail.
            let r = reach * u * (0.62 + 0.38 * v);
            let ray = 0.55 + 0.45 * (22.0 * v).cos();
            let tone = if u > 0.6 { 2 } else { 1 };
            out.push(fleck(root + r * a.cos(), side * (side_c + r * a.sin()), -0.02, (0.34 + 0.50 * u) * ray, tone, u));
        }
    }
    // Both edges of the body.
    for j in 0..share(0.15) {
        let s = 0.70 * (((j / 2) as f64 + 0.5) * 2.0 / share(0.15) as f64).min(1.0).powf(1.12);
        let side = if j % 2 == 0 { 1.0 } else { -1.0 };
        out.push(fleck(s, side * girth(s), 0.0, 0.62, 2, 0.0));
    }
    // Back fin along the spine.
    for j in 0..share(0.045) {
        let s = 0.27 + 0.27 * (j as f64 + 0.5) / share(0.045) as f64;
        out.push(fleck(s, 0.006 * (hash(j, 5) - 0.5), 0.13, 0.95, 2, 0.0));
    }
    for side in [1.0, -1.0] {
        // Each eye is a tight bead of light.
        for j in 0..(n / 200).max(1) {
            let a = TAU * j as f64 / (n / 200).max(1) as f64;
            out.push(fleck(0.092 + 0.008 * a.cos(), side * (0.057 + 0.007 * a.sin()), 0.06, 1.5, 2, 0.0));
        }
        for j in 0..share(0.012) {
            let u = (j as f64 + 0.5) / share(0.012) as f64;
            out.push(fleck(0.006 - 0.050 * u + 0.018 * u * u, side * (0.018 + 0.050 * u * u + 0.012 * u), 0.0, 0.55 * (1.0 - 0.5 * u), 2, 0.0));
        }
    }
    // Back: pearl with amber patches, darker toward the flanks.
    let mut j = 0;
    while out.len() < n {
        let s = 0.70 * fract(0.313 + j as f64 * 0.754_877_666_25 + 0.07 * hash(j, 6));
        let c = (2.0 * fract(0.658 + j as f64 * 0.569_840_291) - 1.0) * 0.93;
        let w = girth(s);
        j += 1;
        // Clear a socket around each eye.
        if hash(j, 1) * 0.106 > w || (s - 0.092).hypot(c.abs() * w - 0.057) < 0.024 {
            continue;
        }
        let edge = 0.05 * (hash(j, 2) - 0.5);
        let patch = bell(s - 0.10 + edge, 0.050)
            .max(bell((s - 0.30 + edge).hypot(0.10 * (c - 0.5)), 0.075))
            .max(bell((s - 0.50 + edge).hypot(0.10 * (c + 0.4)), 0.065));
        let lit = (1.0 - 0.52 * c * c) * (0.66 + 0.68 * hash(j, 3));
        let (d, tone) = if patch > 0.50 { (0.78 * lit, 0) } else { (0.52 * lit, 2) };
        out.push(fleck(s, c * w, 0.75 * w * (1.0 - c * c).sqrt(), d, tone, 0.0));
    }
    out
}

impl Fleck {
    /// Bend the grain with a stroke that runs from head to tail. Returns the distance along the spine
    /// and the distance from it, in pixels.
    pub fn swim(&self, length: f64, stroke: f64, phase: f64, row: f64) -> (f64, f64) {
        // The side fins open and close against the water.
        let sweep = self.fin * row * 0.055;
        let bend = stroke * (0.10 + self.s * self.s) * (phase - 4.6 * self.s).sin();
        ((self.s + sweep) * length, (self.c - self.c.signum() * 0.7 * sweep) * length + bend)
    }
}
