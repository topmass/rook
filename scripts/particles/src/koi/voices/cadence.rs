//! Rook's speech as events. Loudness arrives 20 times a second. This file turns it into smooth
//! signals, and into syllables that the Speaking icons make things from.
use super::super::common::*;

/// Syllables that stay addressable. An icon may show at most `RECALL - 2` of them.
const RECALL: usize = 16;
/// Ink written per cell of the ink table.
const CELL: f64 = 0.005;
const CELLS: usize = 1024;
/// Shortest time between two syllables, and the longest time one syllable can hold.
const REFRACTORY: f64 = 0.15;
const LONGEST: f64 = 0.62;

/// One spoken syllable. It starts at the attack, swells while the vowel holds and then lives on.
#[derive(Clone, Copy, Default)]
pub(super) struct Syllable {
    /// Running number. It gives each syllable its own bearing, side and size.
    pub n: usize,
    /// Seconds since the attack.
    pub age: f64,
    /// Emphasis, 0 to 1. It swells from zero after the attack.
    pub power: f64,
    /// Seconds the vowel held, still growing while it sounds.
    pub hold: f64,
    /// 0 while the vowel sounds, 1 once it has let go.
    pub free: f64,
    /// How many syllables came after this one, as a slow spring. Each new word carries the older ones along.
    pub glide: f64,
    pub glide_v: f64,
    peak: f64,
    power_v: f64,
    free_v: f64,
    open: bool,
}

pub(super) struct Cadence {
    /// Seconds. It moves at a steady pace.
    pub t: f64,
    /// Loudness now, 0 to 1 against the loudest recent word.
    pub env: f64,
    /// Heavy loudness, for parts with mass.
    pub drag: f64,
    /// 0 while words flow, 1 in a pause.
    pub calm: f64,
    /// Distance the voice has carried the water. It creeps in a pause.
    pub way: f64,
    env_v: f64,
    drag_v: f64,
    calm_v: f64,
    /// 1 between words, 0 once a pause has begun.
    gap: f64,
    gap_v: f64,
    tick: usize,
    target: f64,
    ramp: f64,
    step: f64,
    top: f64,
    valley: f64,
    since: f64,
    quiet: f64,
    latest: usize,
    words: [Syllable; RECALL],
    /// Total ink, and the total water (ink and clear) at each cell of ink.
    pub ink: f64,
    pub water: f64,
    pages: Vec<f64>,
}

/// Critically damped spring.
fn follow(p: &mut f64, v: &mut f64, to: f64, w: f64) {
    let e = (-w * DT).exp();
    let off = *p - to;
    let k = *v + w * off;
    *p = to + (off + k * DT) * e;
    *v = (*v - w * k * DT) * e;
}

impl Cadence {
    /// A cadence that has just finished a short phrase, so every icon opens on a full body at rest.
    pub fn new() -> Self {
        let mut c = Self {
            t: 0.0,
            env: 0.0,
            drag: 0.0,
            calm: 0.0,
            way: 0.0,
            env_v: 0.0,
            drag_v: 0.0,
            calm_v: 0.0,
            gap: 0.0,
            gap_v: 0.0,
            tick: 0,
            target: 0.0,
            ramp: 0.0,
            step: 0.0,
            top: 0.12,
            valley: 0.0,
            since: 1.0,
            quiet: 0.0,
            latest: RECALL,
            words: std::array::from_fn(|n| Syllable { n, glide: (RECALL - n) as f64, ..Default::default() }),
            ink: 0.0,
            water: 0.0,
            pages: vec![0.0; CELLS],
        };
        for tick in 0..440 {
            c.step((tick % 3 == 0).then(|| if tick < 300 { murmur(tick as f64 * DT) } else { 0.0 }));
        }
        // The real voice sets its own scale.
        c.top = 0.12;
        c
    }

    /// Advance one tick. `level` is a new loudness reading, when one arrived.
    pub fn step(&mut self, level: Option<f64>) {
        self.tick += 1;
        self.t += DT;
        self.since += DT;
        self.top = (self.top * 0.9997).max(0.12);
        if let Some(level) = level {
            self.top = self.top.max(level);
            // A quiet voice and a loud voice move the pond the same way.
            let heard = (level / self.top).powf(0.75);
            self.target = heard;
            self.step = (heard - self.ramp) / 3.0;
            self.hear(heard);
        }
        // Readings arrive every third tick. A straight line between them leaves no steps.
        let gap = self.target - self.ramp;
        self.ramp = if self.step * gap > 0.0 && gap.abs() > self.step.abs() { self.ramp + self.step } else { self.target };
        follow(&mut self.env, &mut self.env_v, self.ramp, 24.0);
        self.env = self.env.max(0.0);
        follow(&mut self.drag, &mut self.drag_v, self.env, 6.0);
        self.quiet = if self.ramp > 0.10 { 0.0 } else { self.quiet + DT };
        let hush = if self.quiet > 0.22 { 1.0 } else { 0.0 };
        follow(&mut self.calm, &mut self.calm_v, hush, if hush > 0.5 { 3.6 } else { 9.0 });
        follow(&mut self.gap, &mut self.gap_v, 1.0 - hush, 14.0);
        let carry = DT * (0.10 + 1.35 * self.drag);
        self.way += carry;

        for w in &mut self.words {
            w.age += DT;
            if w.open {
                w.hold += DT;
            }
            follow(&mut w.power, &mut w.power_v, w.peak, 17.0);
            follow(&mut w.free, &mut w.free_v, if w.open { 0.0 } else { 1.0 }, 11.0);
            follow(&mut w.glide, &mut w.glide_v, (self.latest - w.n) as f64, 7.5);
        }
        // Words add ink. The gaps between words add clear water, so the page keeps the rhythm of the speech.
        let first = (self.ink / CELL) as usize;
        let ink = self.env * DT;
        let water = ink + 0.62 * (1.0 - self.env).max(0.0) * self.gap * DT;
        let last = ((self.ink + ink) / CELL) as usize;
        for cell in first + 1..=last {
            let part = (cell as f64 * CELL - self.ink) / ink.max(1e-9);
            self.pages[cell % CELLS] = self.water + water * part;
        }
        self.ink += ink;
        self.water += water;
    }

    /// Find attacks and releases in the readings.
    fn hear(&mut self, x: f64) {
        self.valley = self.valley.min(x);
        let now = &mut self.words[self.latest % RECALL];
        if now.open {
            now.peak = now.peak.max(x);
            if x < 0.52 * now.peak || x < 0.10 {
                now.open = false;
                self.valley = x;
            } else if x > now.peak - 0.12 {
                self.valley = x;
            }
        }
        let held = now.open && now.age > LONGEST;
        if self.since >= REFRACTORY && x > 0.16 && (x > self.valley + 0.17 || held) {
            now.open = false;
            self.latest += 1;
            self.since = 0.0;
            self.valley = x;
            // A new syllable starts one place before the first, so it enters instead of appearing.
            self.words[self.latest % RECALL] =
                Syllable { n: self.latest, peak: x, open: true, glide: -1.0, ..Default::default() };
        }
    }

    /// The newest syllable that uses place `k` of `places`. A place is dark before it is used again.
    pub fn word(&self, k: usize, places: usize) -> &Syllable {
        let back = (self.latest + places - k % places) % places;
        &self.words[(self.latest - back) % RECALL]
    }

    /// Water added since the ink total was `ink`.
    pub fn spread_since(&self, ink: f64) -> f64 {
        let c = (ink / CELL).max(0.0);
        let k = c as usize;
        let newest = (self.ink / CELL) as usize;
        let at = |k: usize| if k > newest { self.water } else { self.pages[k % CELLS] };
        (self.water - mix(at(k), at(k + 1), fract(c))).max(0.0)
    }
}

/// An even speaking rhythm, for the opening body and for a voice that sends no readings.
pub(super) fn murmur(t: f64) -> f64 {
    let syllable = 0.5 - 0.5 * (TAU * 4.1 * t + 0.9 * (2.1 * t).sin()).cos();
    let phrase = ramp(fract(t / 3.1), 0.0, 0.05) * ramp(fract(t / 3.1), 0.88, 0.80);
    phrase * syllable * (0.62 + 0.30 * (4.4 * t + 0.6).sin())
}
