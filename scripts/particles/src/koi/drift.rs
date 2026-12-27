//! One icon melts into the pond and the next one rises out of the same water. The old icon stays alive while
//! its grains leave it a few at a time. Each grain sinks to the surface, rides the current around the pond and
//! climbs to its place in the next icon. Neither icon ever shrinks, tips or spins as one piece.
use super::common::*;
use super::flow::Stance;

const TICKS: u32 = 72;
/// Slope of the pond surface on screen.
const TILT: f64 = 0.56;
/// Share of the change until the last grain lets go, and until the first one lands.
const LEAVE: f64 = 0.32;
const LAND: f64 = 0.62;
/// Share of a grain's way after which its next icon alone lights it. An icon moves its grains back in the dark.
const OWNED: f64 = 0.82;
/// Radians that the current carries a grain around the pond.
const CARRY: f64 = 1.7;
/// Longest streak velocity that the grain shader draws well.
const STREAK: f64 = 130.0;
/// Size of the eddies, and how far they push a grain.
const EDDY: f64 = 0.060;
const PUSH: f64 = 2.6;

fn hash(i: usize, k: usize) -> f64 {
    noise_hash((i + 4099 * k + 23011) as u32)
}

/// A place on the pond: distance from the middle, bearing seen from above, and height over the water.
#[derive(Clone, Copy, Default)]
struct Spot {
    r: f64,
    a: f64,
    h: f64,
}

impl Spot {
    fn of(g: &KoiState, stance: Stance) -> Self {
        // A flat circuit already lies on the water. Every other icon stands on it.
        let z = if let Stance::Ring(k) = stance { g.y / k } else { g.z * 48.0 };
        Self { r: g.x.hypot(z), a: z.atan2(g.x), h: g.y - TILT * z }
    }

    fn at(self) -> V {
        let z = self.r * self.a.sin();
        V::new(self.r * self.a.cos(), self.h + TILT * z, z)
    }
}

/// Shortest turn from bearing `a` to bearing `b`.
fn turn(a: f64, b: f64) -> f64 {
    (b - a + 0.5 * TAU).rem_euclid(TAU) - 0.5 * TAU
}

/// Flow of the pond at a point. It has no source and no drain, so grains part and meet but never bunch up.
/// `own` sets each grain a little apart from its neighbours.
fn eddy(p: V, t: f64, own: f64) -> V {
    let (x, y) = (EDDY * p.x + 1.6 * own, EDDY * 1.5 * p.y - 1.1 * own);
    let (a, b, c) = (x + 1.3 * y + 1.1 * t, 1.7 * x - 0.8 * y - 0.9 * t + 2.0, 0.6 * x + 2.1 * y + 0.7 * t + 4.0);
    V::new(
        1.3 * a.cos() - 0.56 * b.cos() + 0.9 * c.cos(),
        -(a.cos() + 1.2 * b.cos() + 0.26 * c.cos()) * 0.7,
        0.0,
    )
}

#[derive(Clone, Copy, Default)]
struct Rider {
    /// Grain on screen when it let go, or on the last tick before that.
    from: KoiState,
    /// Place, and its rate, at that moment.
    spot: Spot,
    rate: Spot,
    /// Share of the change when the grain lets go, and when it lands.
    leaves: f64,
    lands: f64,
    free: bool,
    /// Turn from where it let go to its place in the next icon, counted in full.
    ahead: f64,
    /// Where its place in the next icon was one tick ago, and the part of a wrap it still has to catch up.
    seen: V,
    slip: V,
    last: V,
}

pub struct Drift {
    riders: Vec<Rider>,
    tick: u32,
    from: Stance,
    to: Stance,
    perm: Box<[usize; COUNT]>,
}

impl Drift {
    pub fn new() -> Self {
        Self {
            riders: vec![Rider::default(); COUNT],
            tick: 0,
            from: Stance::Upright,
            to: Stance::Upright,
            perm: (0..COUNT).collect::<Vec<_>>().into_boxed_slice().try_into().unwrap(),
        }
    }

    pub fn perm(&self) -> &[usize; COUNT] {
        &self.perm
    }

    /// Share of the change that has passed.
    pub fn progress(&self) -> f64 {
        f64::from(self.tick) / f64::from(TICKS)
    }

    /// Whether any grain still belongs to the old icon.
    pub fn holds(&self) -> bool {
        self.progress() < LEAVE + 0.02
    }

    /// Start from the grains on screen. `leave` gives each slot its turn to let go and `land` gives each grain
    /// of the next icon its turn to land, both from 0 to 1. Without `leave` every grain already swims.
    pub fn start(
        &mut self,
        hero: &[KoiState; COUNT],
        before: &[(f64, f64)],
        target: &[KoiState; COUNT],
        (from, to): (Stance, Stance),
        leave: Option<&dyn Fn(usize) -> f64>,
        land: impl Fn(usize) -> f64,
    ) {
        (self.tick, self.from, self.to) = (0, from, to);
        // Grains that leave first land first, and none has to cross the pond against the current.
        let src = rank(|i| Spot::of(&hero[i], from).a + CARRY, |i| leave.map_or(hash(i, 1), |f| f(i)));
        let dst = rank(|j| Spot::of(&target[j], to).a, &land);
        for (&i, &j) in src.iter().zip(&dst) {
            self.perm[i] = j;
            let r = hero[i];
            let mut g = Rider {
                from: r,
                leaves: leave.map_or(0.0, |f| LEAVE * (0.86 * sat(f(i)) + 0.14 * hash(i, 2))),
                lands: LAND + (1.0 - LAND) * (0.80 * sat(land(j)) + 0.20 * hash(i, 3)),
                last: V::new(r.x, r.y, 0.0),
                seen: V::new(target[j].x, target[j].y, 0.0),
                ..Rider::default()
            };
            if leave.is_none() {
                g.let_go(V::new(r.x - before[i].0, r.y - before[i].1, 0.0), from);
            }
            self.riders[i] = g;
        }
    }

    /// Advance one tick. `source` holds the old icon by slot, and `target` the next one by its own grains.
    /// Returns true when the next icon owns every grain.
    pub fn step(&mut self, source: &[KoiState; COUNT], target: &[KoiState; COUNT], out: &mut [KoiState; COUNT]) -> bool {
        self.tick += 1;
        let x = self.progress();
        let t = f64::from(self.tick) * DT;
        for (i, dst) in out.iter_mut().enumerate() {
            let g = &mut self.riders[i];
            if !g.free {
                let r = source[i];
                let step = V::new(r.x - g.last.x, r.y - g.last.y, 0.0);
                (g.from, g.last) = (r, V::new(r.x, r.y, 0.0));
                *dst = r;
                if x >= g.leaves {
                    g.let_go(step, self.from);
                    let to = Spot::of(&target[self.perm[i]], self.to);
                    g.ahead = CARRY + turn(g.spot.a + CARRY, to.a);
                }
                continue;
            }
            let mut to = target[self.perm[i]];
            let u = sat((x - g.leaves) / (g.lands - g.leaves));
            // Some icons send a grain back to the start of its path in the dark. A grain on the way follows smoothly.
            let now = V::new(to.x, to.y, 0.0);
            let jump = g.seen.sub(now);
            g.seen = now;
            g.slip = g.slip.scale(0.88);
            if jump.len2() > 14.0 {
                g.slip = if u < OWNED { g.slip.add(jump) } else { V::default() };
            }
            let loose = ramp(u, 1.0, 0.80);
            to.x += g.slip.x * loose;
            to.y += g.slip.y * loose;
            to.d *= ramp(g.slip.len2() * loose, 3.0, 0.5);
            let end = Spot::of(&to, self.to);
            // The grain keeps the speed it had on the old icon, and the water slows it.
            let age = (x - g.leaves).max(0.0) * f64::from(TICKS) * DT;
            let coast = 0.16 * (1.0 - (-age / 0.16).exp());
            let (r0, a0, h0) = (g.spot.r + g.rate.r * coast, g.spot.a + g.rate.a * coast, g.spot.h + g.rate.h * coast);
            if self.tick == 1 {
                g.ahead = CARRY + turn(a0 + CARRY, end.a);
            }
            // Its place in the next icon moves on. The grain turns after it in its own time.
            g.ahead += turn(a0 + g.ahead, end.a).clamp(-0.20, 0.20);
            let e = ease(u);
            let swim = 4.0 * e * (1.0 - e);
            // On the way the current runs near the rim, so the middle of the pond stays open.
            let rim = 24.0 + 30.0 * hash(i, 4).powf(0.8);
            let r = mix(mix(r0, end.r, e), rim, 0.62 * swim).max(0.0);
            // It sinks before it rides, and it climbs after it has ridden.
            let h = h0 * (1.0 - ramp(u, 0.0, 0.66)) + end.h * ramp(u, 0.40, 1.0) + 15.0 * (hash(i, 5) - 0.5) * swim;
            let mut p = Spot { r, a: a0 + g.ahead * e, h }.at();
            p = p.add(eddy(p, 1.8 * t, hash(i, 6)).scale(PUSH * swim));
            // The last stretch leads straight to its place, however fast that place turns.
            p = between(p, V::new(to.x, to.y, p.z), ramp(u, 0.62, 1.0));
            // On the water each grain has its own light. A glint runs over it as it lands.
            let dust = (0.12 + 0.70 * hash(i, 7).powi(3)) * (0.88 + 0.30 * (p.z / 40.0).clamp(-1.0, 1.0));
            let light = mix(mix(g.from.d, dust, ramp(u, 0.0, 0.34)), to.d, ramp(u, 0.50, OWNED));
            let own = ramp(u, 0.45, 0.95);
            let mut row = if u < 0.5 { g.from } else { to };
            row.d = light * (1.0 + 0.26 * bell(u - 0.93, 0.07));
            row.z = mix(mix(g.from.z, (p.z / 60.0).clamp(-0.7, 0.7), ramp(u, 0.0, 0.3)), to.z, own);
            row.rad_scale = mix(f64::from(g.from.rad_scale.max(0.01)), f64::from(to.rad_scale.max(0.01)), own) as f32;
            row.shade = mix(f64::from(g.from.shade), f64::from(to.shade), own) as f32;
            row.stone_or_crest = g.from.stone_or_crest.max(0.0) * (1.0 - ramp(u, 0.0, 0.4)) as f32 + to.stone_or_crest * own as f32;
            let salted = |k: &KoiState, slot: usize| {
                if k.salt_override >= 0.0 { f64::from(k.salt_override) } else { salt(slot as u32) }
            };
            row.salt_override = mix(salted(&g.from, i), salted(&to, self.perm[i]), own) as f32;
            let v = p.sub(g.last).scale(0.42 / DT);
            let v = v.scale((STREAK / v.len2().max(1.0)).min(1.0));
            // At the end the grain takes over the streak of its icon, so nothing changes on the last tick.
            let settle = ramp(u, 0.86, 1.0);
            (row.x, row.y) = (p.x, p.y);
            (row.vx, row.vy) = (mix(v.x, to.vx, settle), mix(v.y, to.vy, settle));
            g.last = V::new(p.x, p.y, 0.0);
            *dst = row;
        }
        self.tick >= TICKS
    }
}

impl Rider {
    /// Leave the icon with the last step it made there.
    fn let_go(&mut self, step: V, stance: Stance) {
        self.free = true;
        self.spot = Spot::of(&self.from, stance);
        // An icon can send a dark grain back to its start in one tick. That is not a speed to carry on with.
        let v = if step.len2() > 14.0 { V::default() } else { step.scale(1.0 / DT) };
        let v = v.scale((420.0 / v.len2().max(1.0)).min(1.0));
        let (r, (sin, cos)) = (self.spot.r.max(4.0), self.spot.a.sin_cos());
        let dz = if let Stance::Ring(k) = stance { v.y / k } else { 0.0 };
        self.rate = Spot { r: v.x * cos + dz * sin, a: (dz * cos - v.x * sin) / r, h: v.y - TILT * dz };
    }
}

/// Grains in sectors of equal bearing, and by turn inside each sector. Sparkle grains only meet sparkle grains,
/// because the shader lights them by slot.
fn rank(bearing: impl Fn(usize) -> f64, turn: impl Fn(usize) -> f64) -> Vec<usize> {
    let at: Vec<_> = (0..COUNT).map(|i| (bearing(i).rem_euclid(TAU), turn(i))).collect();
    let mut idx: Vec<usize> = (0..COUNT).collect();
    idx.sort_by_key(|&i| sparkle(i as u32));
    let plain = idx.partition_point(|&i| !sparkle(i as u32));
    let (dull, bright) = idx.split_at_mut(plain);
    for (class, sector) in [(dull, 56), (bright, 14)] {
        class.sort_by(|&a, &b| at[a].0.total_cmp(&at[b].0));
        for chunk in class.chunks_mut(sector) {
            chunk.sort_by(|&a, &b| at[a].1.total_cmp(&at[b].1));
        }
    }
    idx
}
