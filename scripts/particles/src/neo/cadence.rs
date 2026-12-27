//! What Neo hears in Rook's speech: loudness, syllables, stress and pauses.
use super::common::*;

const HISTORY: usize = 256;
/// Rise in loudness that starts a syllable. After `RUN` seconds a much smaller rise is enough.
const ONSET: f64 = 0.10;
const SMALL_ONSET: f64 = 0.012;
const RUN: f64 = 0.24;
/// Shortest gap between two syllables, and the longest voiced run that still counts as one.
const GAP: f64 = 0.10;
const LONGEST: f64 = 0.34;

/// One syllable of the running speech.
#[derive(Clone, Copy, Debug)]
pub struct Syllable {
    /// Counts up from 1. Sculptures use it to give each syllable its own place.
    pub n: usize,
    pub born: f64,
    /// Loudness against the last seconds of speech: 0 is a light syllable, 1 is a stressed one.
    pub stress: f64,
    peak: f64,
}

impl Syllable {
    /// Before the first syllable: long over.
    pub const NONE: Self = Self { n: 0, born: -9.0, stress: 0.0, peak: 0.0 };
}

pub struct Cadence {
    /// Seconds since the form appeared.
    pub t: f64,
    /// Loudness now, 0 in a pause to about 1 on a strong vowel.
    pub loud: f64,
    /// 1 while Rook talks. It falls within half a second of silence.
    pub talk: f64,
    /// Phase that always moves forward, and faster while Rook talks. Currents ride on it.
    pub flow: f64,
    pub last: Syllable,
    average: f64,
    trough: f64,
    armed: bool,
    history: [f64; HISTORY],
    head: usize,
}

impl Cadence {
    pub fn new() -> Self {
        Self {
            t: 0.0,
            loud: 0.0,
            talk: 0.0,
            flow: 0.0,
            last: Syllable::NONE,
            average: 0.5,
            trough: 0.0,
            armed: true,
            history: [0.0; HISTORY],
            head: 0,
        }
    }

    /// Take the live speech level, 0 to 1, once per tick.
    pub fn push(&mut self, level: f64) {
        self.t += DT;
        // The engine lifts quiet speech for the older forms. Undo part of it, so stress stands out.
        let heard = smooth(0.10, 0.86, level.clamp(0.0, 1.0));
        let was = self.loud;
        self.loud += (heard - was) * if heard > was { 0.52 } else { 0.34 };
        let (talking, rate) = if heard > 0.06 { (1.0, 0.20) } else { (0.0, 0.055) };
        self.talk += (talking - self.talk) * rate;
        self.flow += DT * (0.55 + 1.25 * self.talk);
        self.head = (self.head + 1) % HISTORY;
        self.history[self.head] = self.loud;
        if heard > 0.10 {
            self.average += (self.loud - self.average) * 0.012;
        }
        if self.loud < was {
            self.trough = if self.armed { self.trough.min(self.loud) } else { self.loud };
            self.armed = true;
        }
        let since = self.t - self.last.born;
        let rise = mix(ONSET, SMALL_ONSET, smooth(GAP, RUN, since));
        let struck = self.armed && self.loud - self.trough > rise && since > GAP;
        if struck || (since > LONGEST && self.loud > 0.55) {
            self.last = Syllable { n: self.last.n + 1, born: self.t, stress: 0.0, peak: 0.0 };
            self.armed = false;
        }
        // The stress of a syllable is known once its vowel peaks.
        if self.t - self.last.born < 0.16 && self.loud > self.last.peak {
            self.last.peak = self.loud;
            self.last.stress = smooth(-0.45, 0.45, self.loud - self.average);
        }
    }

    /// Loudness `lag` seconds ago, up to four seconds.
    pub fn at(&self, lag: f64) -> f64 {
        let ticks = (lag * 60.0).clamp(0.0, (HISTORY - 2) as f64);
        let i = self.head + HISTORY - ticks as usize;
        mix(self.history[i % HISTORY], self.history[(i - 1) % HISTORY], fract(ticks))
    }
}
