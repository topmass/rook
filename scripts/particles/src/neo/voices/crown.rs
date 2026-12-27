//! Crown: the default Speaking sculpture.
use super::*;

/// Rook's words stand on a turning ring. The pen writes at the front, and the ring carries each word away.
pub struct Crown;

impl Crown {
    /// Seconds of speech on the ring.
    const SPAN: f64 = 3.0;
    /// Where the pen stands: front, a little left.
    const PEN: f64 = -0.62;

    /// Height of the wall where the words are `q` of a turn old.
    fn wall(v: &Cadence, q: f64) -> f64 {
        v.at(q * Self::SPAN).powf(1.15) * (1.0 - 0.25 * q) * (1.0 - smooth(0.80, 0.985, q))
    }
}

impl Sculpture for Crown {
    fn draw(&self, v: &Cadence, b: &mut Builder) {
        const WALL: usize = 1265;
        const LANES: usize = 11;
        let turn = v.t / Self::SPAN;
        let ring = |q: f64| {
            let a = Self::PEN + TAU * q;
            V::new(a.sin(), 0.0, a.cos())
        };
        for i in 0..WALL {
            let (k, s) = lane(i, WALL, LANES);
            let q = fract(s + turn);
            let h = Self::wall(v, q);
            let slope = (Self::wall(v, (q + 0.008).min(1.0)) - Self::wall(v, (q - 0.008).max(0.0))) * 5.0;
            let f = (k as f64 + 0.4) / LANES as f64;
            let er = ring(q);
            let tan = V::new(er.z, 0.0, -er.x);
            let r = 37.0 + 8.5 * f * f * h + 1.6 * (1.0 - h) * (f - 0.5);
            let mut p = er.scale(r);
            p.y = -17.0 + f * (3.4 + 40.0 * h);
            let hot = bump(q * Self::SPAN, 0.16) * v.loud;
            let crest = f.powi(4) * smooth(0.05, 0.4, h);
            let n = er.add(tan.scale(-slope * f)).add(V::new(0.0, 0.35 - 0.3 * h, 0.0));
            let thin = 1.0 - 0.34 * h * (1.0 - f);
            let gain = thin * (0.52 + 0.46 * crest + 0.5 * hot);
            b.push(p, n, 0.10 + 0.5 * crest + 0.3 * hot, gain, 0.0);
        }
        for i in 0..220 {
            let (k, s) = lane(i, 220, 2);
            let er = ring(fract(s + turn));
            let mut p = er.scale(38.6 + 1.6 * k as f64);
            p.y = -19.2 - 1.3 * k as f64;
            b.push(p, er.add(V::new(0.0, 0.2, 0.0)), 0.30, 0.74, 0.0);
        }
        // The bead rides the voice and writes the crown under it.
        let mut at = ring(0.0).scale(38.0 + 8.5 * v.loud);
        at.y = -11.0 + 41.0 * Self::wall(v, 0.0);
        pearl(b, at, 3.7, 5.0 * v.flow, 0.95 + 0.4 * v.loud);
    }

    fn view(&self, v: &Cadence) -> (f64, f64, f64, f64) {
        (0.0, 0.40 + 0.03 * (0.8 * v.t).sin(), -0.06, 62.0)
    }
}
