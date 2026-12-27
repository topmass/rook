//! Halos: each syllable lifts one ring of gold off a still pool.
use super::*;
use crate::neo::cadence::Syllable;
use std::f64::consts::PI;

/// A still pool of gold. Each syllable lifts one band of it, and the band rises as a rolling halo.
pub struct Halos {
    halos: [Syllable; Self::HALOS],
}

impl Halos {
    const HALOS: usize = 9;

    pub fn new() -> Self {
        Self { halos: [Syllable::NONE; Self::HALOS] }
    }
}

impl Sculpture for Halos {
    /// Each syllable takes the band of the oldest one. Its stress is known once the vowel peaks.
    fn step(&mut self, v: &Cadence) {
        self.halos[v.last.n % Self::HALOS] = v.last;
    }

    fn draw(&self, v: &Cadence, b: &mut Builder) {
        const PER: usize = 160;
        for (j, r) in self.halos.iter().enumerate() {
            let age = v.t - r.born;
            // The band leaves the pool fast, slows on the way up, and thins out at the top.
            let free = smooth(0.0, 0.10, age);
            let gone = smooth(1.55, 2.15, age);
            let rise = 1.0 - (-age / 0.95).exp();
            let major = 7.0 + 27.0 * r.stress;
            let major = mix(major * 0.72, major, 1.0 - (-age / 0.14).exp()) + 2.0 * age;
            let minor = (0.9 + 1.5 * r.stress) * (1.0 - 0.35 * rise);
            let (tip, way) = (0.24 * (-age / 0.8).exp(), r.n as f64 * GA);
            let hot = bump(age - 0.05, 0.13);
            let back = smooth(2.15, 2.9, age);
            for i in 0..PER {
                let (k, s) = lane(i, PER, 2);
                let a = TAU * s + 0.5 * v.flow;
                let er = V::new(a.sin(), 0.0, a.cos());
                let roll = PI * k as f64 + 5.0 * age + 2.0 * a;
                let mut p = er.scale(major + minor * roll.cos());
                p.y = -27.0 + 64.0 * rise + minor * roll.sin() + major * tip * (a - way).cos();
                let halo = er.scale(roll.cos()).add(V::new(0.0, roll.sin(), 0.0));
                // At rest the band lies in the pool, and slow waves cross it.
                let wide = 8.0 + 3.4 * (j as f64 + k as f64 / 2.0);
                let wave = (0.22 * wide - 3.2 * v.flow).sin();
                let mut pool = er.scale(wide);
                pool.y = -30.0 + (0.5 + 1.4 * v.loud) * wave;
                let lit = free * (1.0 - gone);
                let calm = (1.0 - free).max(back);
                let gain = lit * (0.58 + 0.28 * r.stress + 0.75 * hot) + calm * (0.34 + 0.16 * wave);
                let at = if age < 2.15 { pool.scale(1.0 - free).add(p.scale(free)) } else { pool };
                let n = halo.scale(free * (1.0 - back)).add(V::new(0.15 * wave, 1.0, 0.3).scale(1.0 - free * (1.0 - back)));
                b.push(at, n, 0.24 + 0.34 * hot, gain, 0.0);
            }
        }
        let kick = bump(v.t - v.last.born - 0.04, 0.07) * (0.4 + 0.6 * v.last.stress);
        pearl(b, V::new(0.0, -24.0 + 7.0 * kick, 0.0), 5.2, 3.0 * v.flow, 0.80 + 0.5 * v.loud);
    }

    fn view(&self, v: &Cadence) -> (f64, f64, f64, f64) {
        (0.0, 0.42, -0.07 + 0.02 * (0.7 * v.t).sin(), 70.0)
    }
}
