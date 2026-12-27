//! Breath pearls: each syllable blows one bubble. A held vowel makes it larger, the end of the vowel
//! lets it go, and the next words carry it to the surface.
use super::super::common::*;
use super::cadence::Cadence;
use super::{Dot, GA, soft, spread};

/// Even points on a unit ball.
fn ball(j: usize, n: usize) -> V {
    let y = 1.0 - 2.0 * spread(j, n);
    let r = (1.0 - y * y).sqrt();
    let a = j as f64 * GA;
    V::new(r * a.cos(), y, r * a.sin())
}

pub(super) fn breath_pearls(i: usize, v: &Cadence) -> Dot {
    const PEARLS: usize = 10;
    const GRAINS: usize = 160;
    const TOP: f64 = -41.0;
    let rise = |n: usize, rank: f64| {
        // The pearls wind around each other on the way up.
        let a = n as f64 * 2.45 + 0.30 * rank;
        let wide = 19.0 * ramp(rank, -0.2, 1.7);
        V::new(wide * a.cos(), 40.0 - 81.0 * (rank.max(-0.4) / 7.0), 15.0 * a.sin())
    };
    if i < PEARLS * GRAINS {
        let (k, j) = (i % PEARLS, i / PEARLS);
        let w = v.word(k, PEARLS);
        let size = 3.0 + 7.6 * w.power * mix(0.35, 1.0, ramp(w.hold, 0.0, 0.30)) + 8.5 * w.hold.min(0.5);
        let grown = mix(0.25, 1.0, ramp(w.age, 0.0, 0.22));
        // Letting go sets the skin swinging, and the swing dies out.
        let e = 0.17 * w.free * (-w.age / 0.55).exp() * (13.0 * w.age).sin();
        // At the surface the pearl opens into a ring.
        let pop = ramp(w.glide, 5.9, 7.2);
        let at = rise(w.n, w.glide).add(V::new(2.2 * (1.1 * v.t + w.n as f64).sin(), 1.4 * (1.4 * v.t + 2.0 * w.n as f64).sin(), 0.0));
        let b = ball(j, GRAINS);
        let open = 1.0 + 0.9 * pop;
        let p = V::new(
            at.x + size * grown * open * b.x * (1.0 + e),
            mix(at.y, TOP, ease(pop)) + size * grown * b.y * (1.0 - e) * (1.0 - 0.88 * pop),
            at.z + size * grown * b.z,
        );
        // Thin skin: bright at the edge, one window of light, and a soft glow below.
        let edge = (1.0 - b.z.abs()).powi(3);
        let window = (0.55 * -b.x + 0.62 * -b.y + 0.56 * b.z).max(0.0).powi(14);
        let under = (0.40 * b.x + 0.75 * b.y + 0.50 * b.z).max(0.0).powi(5);
        let lit = 0.045 + 0.80 * edge + 1.9 * window + 0.34 * under;
        let shown = ramp(w.age, 0.0, 0.08) * ramp(w.glide, 7.6, 6.5);
        let d = lit * shown * (0.62 + 0.42 * w.power + 0.35 * bell(w.glide, 1.0));
        let tone = if window > 0.2 || edge > 0.5 { 2 } else { 1 };
        return Dot::new(p, d, tone).fine(0.80);
    }
    // The surface, which lifts where a pearl arrives.
    let j = i - PEARLS * GRAINS;
    let c = 2.0 * spread(j, COUNT - PEARLS * GRAINS) - 1.0;
    let x = 52.0 * c;
    let mut lift = 0.0;
    for k in 0..PEARLS {
        let w = v.word(k, PEARLS);
        lift += 5.0 * w.power * bell(x - rise(w.n, w.glide).x, 11.0) * ramp(w.glide, 5.0, 6.3) * ramp(w.glide, 7.8, 6.6);
    }
    let y = TOP - lift + 0.7 * (0.16 * x + 1.4 * v.t).sin() + 1.6 * soft(j, 1);
    Dot::new(V::new(x, y, 8.0 * soft(j, 2)), 0.27 * (1.0 - 0.75 * c * c) + 0.05 * lift, 1).fine(0.80)
}
