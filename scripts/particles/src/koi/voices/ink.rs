//! Floating ink: words are ink on still water. Each syllable opens a ring in the middle and pushes the
//! earlier ones outward, so the page shows the sentence. Clear water marks the gaps between words.
use super::super::common::*;
use super::cadence::Cadence;
use super::{Dot, GA, hash, spread, water};

pub(super) const INK_TILT: f64 = 0.70;

pub(super) fn floating_ink(i: usize, v: &Cadence) -> Dot {
    /// Grains in one line of ink, and the lines on the page.
    const LINE: usize = 149;
    const LINES: usize = 12;
    /// Ink in one line, and the water that fills the page.
    const DOSE: f64 = 0.080;
    const PAGE: f64 = 1.46;
    let (line, j) = (i / LINE, i % LINE);
    if line >= LINES {
        return Dot::new(V::default(), 0.0, 1);
    }
    let held = DOSE * LINES as f64;
    let base = DOSE * line as f64;
    let count = ((v.ink - base) / held).floor();
    let laid = base + held * count;
    let old = (v.ink - laid) / held;
    let m = v.spread_since(laid) / PAGE;
    // Each line starts at its own bearing, so the grains never form spokes.
    let a = TAU * spread(j, LINE) + GA * (line as f64 + LINES as f64 * count);
    // One slow current combs the page, so the rings bend together into tongues and never cross.
    let bent = ramp(m, 0.02, 0.50) * (1.0 - 0.45 * ramp(m, 0.60, 1.0));
    let comb = (4.0 * a + 1.3 * (a + 0.11 * v.t).sin() - 0.17 * v.t).sin() + 0.5 * (7.0 * a + 2.0 * (2.0 * a).sin() + 0.23 * v.t).sin();
    let r = 50.0 * m.min(1.1).powf(0.56) * (1.0 + 0.115 * bent * comb);
    let a = a + 0.10 * bent * (3.0 * a - 0.13 * v.t).sin();
    let fresh = bell(m, 0.14);
    // The new word lifts the middle of the page.
    let h = 9.0 * v.env * bell(m, 0.10);
    let d = (0.40 + 0.40 * fresh) * (0.80 + 0.4 * hash(i, 1)) * ramp(m, 1.0, 0.86) * ramp(old, 1.0, 0.93) * ramp(m, 0.002, 0.030)
        // The page settles to a softer light when the voice rests.
        * (1.0 - 0.18 * ease(v.calm));
    let tone = 0.42 * hash(i, 2) + 0.75 - 1.05 * m;
    Dot::new(water(r * a.cos(), r * a.sin(), h, INK_TILT), d, if tone > 0.55 { 2 } else if tone > 0.12 { 1 } else { 0 }).fine(0.88)
}
