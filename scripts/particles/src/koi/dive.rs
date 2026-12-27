//! Rest to Listening. The koi throws one somersault, sheds loose grains into a swirl, gathers itself again
//! and dives head first. Each grain that crosses the water becomes part of a ring on the pool, and the
//! drop rises out of that ring.
use super::common::*;

/// Radius of the somersault, and the straight swim before it.
const LOOP: f64 = 28.0;
const RUN_UP: f64 = 5.0;
/// Length of the path from the snout at rest to the bottom of the loop, where the koi points down.
const TURNED: f64 = RUN_UP + 0.75 * TAU * LOOP;
/// Middle of the loop on screen, once the view has followed the koi. The dive ends above the drop's pool.
const MIDDLE: V = V::new(-LOOP, -17.0, 0.0);
/// Path length where the koi meets the water.
const ENTRY: f64 = TURNED + POOL - MIDDLE.y;
/// Height of the pool. The listening drop hangs above the same water.
pub const POOL: f64 = 37.0;
const SPEED: f64 = 520.0;
/// Seconds the koi takes to reach full speed.
const GATHER: f64 = 0.36;
const TICKS: u32 = 54;
const SNOUT: V = V::new(-52.0, 0.0, 0.0);

fn hash(i: usize, k: usize) -> f64 {
    noise_hash((i + 4099 * k + 1301) as u32)
}

/// Speed of the koi `t` seconds after the start, `s` px along the path. It draws back a little first, and it
/// hangs near the top of the loop before it falls.
fn speed(t: f64, s: f64) -> f64 {
    let u = sat(t / GATHER);
    SPEED * (u * u * (3.0 - 2.0 * u) * (1.0 - 0.46 * bell(s - 0.80 * TURNED, 44.0)) - 0.09 * bell(t - 0.045, 0.04))
}

/// Point `s` px along the path and `c` px to its belly side.
fn course(s: f64, c: f64) -> V {
    let turning = ramp(s, RUN_UP - 14.0, RUN_UP + 14.0) * ramp(s, TURNED + 14.0, TURNED - 14.0);
    // The back faces the middle of the loop, so it folds in softly and never crosses over.
    let inner = 0.8 * LOOP;
    let c = if c < 0.0 { mix(c, -inner * (1.0 - (c / inner).exp()), turning) } else { c };
    let a = ((s - RUN_UP) / LOOP).clamp(0.0, 0.75 * TAU);
    let (sin, cos) = a.sin_cos();
    let straight = if s < RUN_UP { -(s - RUN_UP) } else { 0.0 };
    let r = LOOP + c;
    V::new(straight - r * sin, r * cos + (s - TURNED).max(0.0), 0.0)
}

#[derive(Clone, Copy, Default)]
struct Diver {
    /// Distance from the resting koi when the change began, and the speed at that moment.
    off: V,
    v: V,
    last: V,
}

pub struct KoiDive {
    tick: u32,
    swum: f64,
    divers: Vec<Diver>,
}

impl KoiDive {
    pub fn new() -> Self {
        Self { tick: 0, swum: 0.0, divers: vec![Diver::default(); COUNT] }
    }

    /// `koi` is the calm resting koi, and `perm` gives the grain of it that each slot draws.
    pub fn start(&mut self, hero: &[KoiState; COUNT], before: &[(f64, f64)], koi: &[KoiState; COUNT], perm: &[usize; COUNT]) {
        self.tick = 0;
        self.swum = 0.0;
        for (i, slot) in self.divers.iter_mut().enumerate() {
            let (r, k) = (hero[i], koi[perm[i]]);
            *slot = Diver {
                off: V::new(r.x - k.x, r.y - k.y, 0.0),
                v: V::new((r.x - before[i].0) / DT, (r.y - before[i].1) / DT, 0.0),
                last: V::new(r.x, r.y, 0.0),
            };
        }
    }

    /// Move the koi one tick along its dive. Returns true when the whole koi is under water.
    pub fn step(&mut self, koi: &[KoiState; COUNT], perm: &[usize; COUNT], out: &mut [KoiState; COUNT]) -> bool {
        self.tick += 1;
        let t = f64::from(self.tick) * DT;
        self.swum += speed(t, self.swum) * DT;
        let s = self.swum;
        // The view follows the koi until the loop stands above the pool.
        let follow = ramp(s, -16.0, 50.0);
        let home = V::new(SNOUT.x - RUN_UP, SNOUT.y - LOOP, 0.0);
        let middle = between(home, MIDDLE, follow);
        // Grains come loose while the koi swirls and close up again before the dive.
        let loose = ramp(s, 12.0, 70.0) * ramp(s, 168.0, 66.0);
        let own = 1.0 - ramp(t, 0.0, 0.34);
        for (i, dst) in out.iter_mut().enumerate() {
            let j = perm[i];
            let (g, k) = (&mut self.divers[i], koi[j]);
            let carry = 0.10 * (1.0 - (1.0 - sat(t / 0.30)).powi(3));
            let off = g.off.add(g.v.scale(carry)).scale(own);
            let q = V::new(k.x + off.x - SNOUT.x, k.y + off.y - SNOUT.y, 0.0);
            let (n, m) = (hash(j, 1), hash(j, 2) - 0.5);
            let free = loose * ramp(n, 0.60, 1.0);
            let at = s - q.x - 56.0 * free * (0.35 + hash(j, 3));
            let p = course(at, q.y + free * 30.0 * m + loose * 2.0 * m);
            let mut p = p.add(middle);
            let mut row = k;
            row.salt_override = salt(j as u32) as f32;
            row.d *= 1.0 - 0.25 * free;
            let age = (at - ENTRY) / SPEED;
            if age > 0.0 {
                // Under water the grain slows down, runs outward and turns with the pool.
                let a = TAU * hash(j, 4) + 3.6 * age;
                let r = (9.0 + 33.0 * hash(j, 5).powf(0.7)) * (1.0 - (-6.5 * age).exp());
                let hop = if n > 0.66 { (210.0 * age - 560.0 * age * age).max(0.0) * hash(j, 6) } else { 0.0 };
                let ring = V::new(r * a.cos(), POOL + 0.30 * r * a.sin() - hop, r * a.sin());
                let deep = 1.0 + 8.0 * hash(j, 8);
                let under = V::new(p.x * (1.0 - 0.5 * ramp(age, 0.0, 0.10)), POOL + deep * (1.0 - (-age * SPEED / deep).exp()), 0.0);
                let wet = ramp(age, 0.0, 0.13);
                p = between(under, ring, wet);
                row.d = mix(row.d, (0.16 + 0.62 * hash(j, 7).powi(2)) * (0.86 + 0.24 * a.sin()), wet);
                row.z = mix(k.z, r * a.sin() / 48.0, wet);
            }
            // Short streaks keep the koi crisp. The loose grains draw long ones.
            let v = p.sub(g.last).scale(mix(0.15, 0.40, loose) / DT);
            let v = v.scale((130.0 / v.len2().max(1.0)).min(1.0));
            g.last = p;
            (row.x, row.y, row.vx, row.vy) = (p.x, p.y, v.x, v.y);
            *dst = row;
        }
        self.tick >= TICKS
    }
}
