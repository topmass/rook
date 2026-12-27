//! One current carries every state change. The old icon winds into a whirl, the whirl spins off its
//! grains, and the same lit grains form the next icon.
//! Each phase starts from the position and velocity on screen, so a change can interrupt another change.
use super::common::*;

/// Ticks from the first wind-up to the spin-off.
const WIND_TICKS: u32 = 27;
/// Screen tilt of the whirl. The pond surface shows the same slope.
const WHIRL_TILT: f64 = 0.56;
/// Angular speed of the whirl at the spin-off, radians per second.
const WHIRL_SPEED: f64 = 15.5;
/// Radius where a koi's path starts to curl into the whirl.
const CURL: f64 = 26.0;
/// Longest streak velocity that the grain shader draws well.
const STREAK: f64 = 130.0;
/// Length of the resting koi from snout to tail tip.
const KOI_LENGTH: f64 = 116.0;

/// How an icon stands in the pond. This picks the way it winds up and the way it forms.
#[derive(Clone, Copy, Debug)]
pub enum Stance {
    /// A koi in profile swims along the path. `pitch` turns the path to its spine.
    Swim { snout: V, pitch: f64 },
    /// A flat circuit on the water, such as the two koi. The value is its screen tilt.
    Ring(f64),
    /// A standing body, such as a lantern or a drop. It twists about its vertical axis.
    Upright,
}

/// How loose grains gather into the next icon.
#[derive(Clone, Copy, Debug)]
pub struct Launch {
    /// Ticks until the last grain lands.
    pub ticks: u32,
    /// Height and screen tilt of the water that the grains leave.
    pub pool: f64,
    pub tilt: f64,
    /// Grains travel around the water to their places. Otherwise they fly straight there.
    pub around: bool,
    /// Size of the next icon when it starts to gather.
    pub size: f64,
    /// Spin of the gathering icon, as a share of the whirl's.
    pub spin: f64,
    /// How far loose grains fly outward, as a share of the whirl's.
    pub fling: f64,
    /// Radians that loose grains still swim along their circuit.
    pub swim: f64,
    /// Pull on spray above the pool, in pixels per second squared. Zero means there is no spray.
    pub gravity: f64,
}

impl Launch {
    /// The whirl spins off.
    pub const WHIRL: Self = Self {
        ticks: 44,
        pool: 0.0,
        tilt: WHIRL_TILT,
        around: false,
        size: 0.34,
        spin: 1.0,
        fling: 1.0,
        swim: 0.0,
        gravity: 0.0,
    };
}

/// Grains in the plane of the water: polar position, height above it, and their rates.
#[derive(Clone, Copy, Default)]
struct Orbit {
    r: f64,
    a: f64,
    h: f64,
    dr: f64,
    da: f64,
    dh: f64,
}

impl Orbit {
    /// Split a screen position and velocity into water-plane terms.
    fn of(p: V, v: V, stance: Stance) -> Self {
        let (x, z, h, dx, dz, dh) = match stance {
            Stance::Ring(k) => (p.x, p.y / k, 0.0, v.x, v.y / k, 0.0),
            _ => (p.x, p.z, p.y - WHIRL_TILT * p.z, v.x, 0.0, v.y),
        };
        let r = x.hypot(z);
        let safe = r.max(2.0);
        Self {
            r,
            a: z.atan2(x),
            h,
            dr: (x * dx + z * dz) / safe,
            da: ((x * dz - z * dx) / (safe * safe)).clamp(-24.0, 24.0),
            dh,
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Seed {
    from: KoiState,
    v: V,
    orbit: Orbit,
    /// 0 leads the change, 1 follows last.
    order: f64,
    noise: f64,
    swim: bool,
    /// Bearing from the loose grain to its place in the next icon, counted in full turns.
    ahead: f64,
}

pub struct Flow {
    seeds: Vec<Seed>,
    stance: Stance,
    tick: u32,
    length: u32,
    reach: f64,
    launch: Launch,
    perm: Box<[usize; COUNT]>,
    last: Vec<(f64, f64)>,
    /// Where each grain of the icon stood one tick ago, and the part of a wrap it still has to catch up.
    aim: Vec<(V, V)>,
}

fn hash(i: usize, k: usize) -> f64 {
    noise_hash((i + 4099 * k + 7717) as u32)
}

/// Integral of a rate that starts at one and eases to zero over `span`.
fn coast(t: f64, span: f64) -> f64 {
    let x = sat(t / span);
    span * (1.0 - (1.0 - x).powi(3)) / 3.0
}

/// A point as its place on the water, seen from above, and its height over that place.
fn plan(p: V, pool: f64) -> (f64, f64, f64) {
    (p.x.hypot(p.z), p.z.atan2(p.x), p.y - pool - WHIRL_TILT * p.z)
}

/// Ease out with one small overshoot, then settle.
fn settle(u: f64) -> f64 {
    let u = sat(u);
    let e = 1.0 - (1.0 - u).powi(4) * (1.0 + 4.0 * u);
    e + 0.62 * u * u * (1.0 - u).powi(3)
}

/// Pull toward two spiral arms that turn with the water.
fn arms(a: f64, r: f64) -> f64 {
    (2.0 * (a - 0.085 * r)).sin()
}

/// Height of the point `b` px along a path that is straight, then curls into the whirl.
/// `sign` is 1 for the curl behind the koi and -1 for the curl ahead of it.
fn curl(b: f64, straight: f64, sign: f64) -> V {
    if b <= straight {
        return V::new(sign * b, 0.0, 0.0);
    }
    let s = b - straight;
    // The radius tightens along the path, as water does near a drain.
    let r = 13.0 + (CURL - 13.0) * (-s / 95.0).exp();
    let a = s / 21.0;
    let (sin, cos) = a.sin_cos();
    V::new(
        sign * (straight + r * sin),
        WHIRL_TILT * (r * cos - CURL),
        r * cos - CURL,
    )
}

impl Flow {
    pub fn new() -> Self {
        Self {
            seeds: vec![Seed::default(); COUNT],
            stance: Stance::Upright,
            tick: 0,
            length: WIND_TICKS,
            reach: 1.0,
            launch: Launch::WHIRL,
            perm: (0..COUNT).collect::<Vec<_>>().into_boxed_slice().try_into().unwrap(),
            last: vec![(0.0, 0.0); COUNT],
            aim: vec![(V::default(), V::default()); COUNT],
        }
    }

    pub fn perm(&self) -> &[usize; COUNT] {
        &self.perm
    }

    /// Share of the current phase that has passed.
    pub fn progress(&self) -> f64 {
        f64::from(self.tick) / f64::from(self.length)
    }

    fn capture(&mut self, hero: &[KoiState; COUNT], before: &[(f64, f64)], stance: Stance, pool: f64) {
        self.stance = stance;
        self.tick = 0;
        self.reach = 1.0;
        for (i, seed) in self.seeds.iter_mut().enumerate() {
            let from = hero[i];
            let v = V::new((from.x - before[i].0) / DT, (from.y - before[i].1) / DT, 0.0);
            let speed = v.len2();
            // An icon can send a dark grain back to its start in one tick. That is not a speed to carry on with.
            let v = v.scale(if speed > 1240.0 { 0.0 } else { (620.0 / speed.max(1.0)).min(1.0) });
            let p = V::new(from.x, from.y - pool, from.z * 48.0);
            *seed = Seed {
                from,
                v,
                orbit: Orbit::of(p, v, stance),
                order: 0.0,
                noise: hash(i, 1),
                swim: false,
                ahead: 0.0,
            };
            self.last[i] = (from.x, from.y);
            if from.d > 0.02 {
                self.reach = self.reach.max(seed.orbit.r);
            }
        }
    }

    /// Start the wind-up from the icon on screen. `swims` marks the grains of a koi in profile.
    /// `quick` shortens it when the grains already spin.
    pub fn wind(
        &mut self,
        hero: &[KoiState; COUNT],
        before: &[(f64, f64)],
        stance: Stance,
        swims: impl Fn(usize) -> bool,
        quick: bool,
    ) {
        self.capture(hero, before, stance, 0.0);
        self.length = if quick { WIND_TICKS * 2 / 3 } else { WIND_TICKS };
        for (i, seed) in self.seeds.iter_mut().enumerate() {
            seed.swim = swims(i);
            seed.order = sat(seed.orbit.r / self.reach);
        }
    }

    /// Advance the wind-up. Returns true on the tick of the spin-off.
    pub fn step_wind(&mut self, out: &mut [KoiState; COUNT]) -> bool {
        self.tick += 1;
        let t = f64::from(self.tick) * DT;
        let span = f64::from(self.length) * DT;
        let x = sat(t / span);
        // The turn starts from rest and gains speed until the spin-off.
        let turn = WHIRL_SPEED * span * x * x * x * (1.0 - 0.5 * x) * 0.8;
        let carry = coast(t, span);
        let breath = 2.6 * ramp(x, 0.0, 0.22) * ramp(x, 0.62, 0.22);
        let (snout, pitch) = match self.stance {
            Stance::Swim { snout, pitch } => (snout, pitch),
            _ => (V::default(), 0.0),
        };
        let tilt = match self.stance {
            Stance::Ring(k) => k,
            _ => WHIRL_TILT,
        };
        for (i, dst) in out.iter_mut().enumerate() {
            let s = &self.seeds[i];
            let o = s.orbit;
            let lead = sat(x * 1.28 - 0.28 * (1.0 - s.order));
            let draw = lead * lead * (3.0 - 2.0 * lead);
            let eye = 8.0 + 21.0 * s.order.powf(0.9) + 7.0 * (s.noise - 0.5);
            let mut r = mix(o.r + breath + o.dr * carry, eye, draw);
            r = r.max(0.0);
            let a = o.a + o.da * carry + turn * (1.0 + 0.55 * (1.0 - sat(r / 34.0)));
            let a = a - 0.30 * draw * arms(o.a, eye);
            let k = mix(tilt, WHIRL_TILT, draw);
            let fall = ramp(x, 0.10 + 0.22 * (1.0 - s.order), 0.94);
            let height = (o.h + o.dh * carry) * (1.0 - fall);
            let mut p = V::new(r * a.cos(), k * r * a.sin() + height, r * a.sin());
            if s.swim {
                // The koi darts forward and swims into its own whirl. Its back stays up all the way.
                let q = turn_xy(V::new(s.from.x - snout.x, s.from.y - snout.y, 0.0), -pitch);
                let body = mix(1.0, 0.96, x);
                let dart = x * x * (278.0 - 142.0 * x) - 2.4 * ramp(x, 0.0, 0.16) * ramp(x, 0.36, 0.16);
                let ahead = dart - q.x * body;
                let gap = mix(9.0, 2.0, x);
                let path = curl(ahead.max(0.0), gap, -1.0);
                let along = if ahead < 0.0 { -ahead } else { path.x };
                let slim = mix(1.0, 0.20, ramp(ahead, -14.0, 60.0));
                // Fins and flanks fan out across the ring, so the koi becomes the whirl.
                let fan = 1.0 + 0.62 * (s.noise - 0.5) * ramp(ahead, 0.0, 60.0);
                let swim = turn_xy(
                    V::new((along + gap) * fan - gap, (path.y + CURL * WHIRL_TILT) * fan - CURL * WHIRL_TILT, 0.0),
                    pitch,
                );
                // The view follows the koi until the whirl sits at the centre of the icon.
                let follow = ramp(x, 0.06, 1.0);
                let home = snout.scale(1.0 - follow).add(
                    turn_xy(V::new(gap, CURL * WHIRL_TILT, 0.0), pitch).scale(follow),
                );
                let off = turn_xy(V::new(0.0, q.y * slim, 0.0), pitch);
                p = swim.add(home).add(off).add(s.v.scale(carry * 0.6));
                p.z = mix(s.from.z * 48.0, path.z + CURL * 0.5, ramp(ahead, 0.0, 30.0));
            }
            // Packed grains share the light, so the whirl keeps its arms and never burns to a blob.
            let pack = if s.swim { ramp(x, 0.35, 1.0) } else { draw };
            let front = 0.80 + 0.34 * (p.z / 20.0).clamp(-1.0, 1.0);
            let dust = (0.07 + 0.56 * s.noise.powi(4)) * front;
            let mut row = s.from;
            row.d = mix(s.from.d, mix(s.from.d * 0.42, dust, 0.72), pack);
            row.z = mix(s.from.z, (p.z / 60.0).clamp(-0.6, 0.6), ramp(x, 0.0, 0.7));
            row.stone_or_crest *= (1.0 - x * 2.0).max(0.0) as f32;
            row.rad_scale = mix(f64::from(s.from.rad_scale.max(0.01)), 0.92, pack) as f32;
            Self::place(&mut self.last[i], &mut row, p.x, p.y, 0.42);
            *dst = row;
        }
        self.tick >= self.length
    }

    fn place(last: &mut (f64, f64), row: &mut KoiState, x: f64, y: f64, shutter: f64) {
        let (vx, vy) = ((x - last.0) / DT * shutter, (y - last.1) / DT * shutter);
        let limit = (STREAK / vx.hypot(vy).max(1.0)).min(1.0);
        *last = (x, y);
        row.x = x;
        row.y = y;
        row.vx = vx * limit;
        row.vy = vy * limit;
    }

    /// Release the spinning grains toward the next icon. `order` gives each target grain its landing turn.
    pub fn spin_off(
        &mut self,
        hero: &[KoiState; COUNT],
        before: &[(f64, f64)],
        target: &[KoiState; COUNT],
        stance: Stance,
        swims: impl Fn(usize) -> bool,
        order: impl Fn(usize) -> f64,
        launch: Launch,
    ) {
        let water = if launch.gravity > 0.0 { Stance::Upright } else { Stance::Ring(launch.tilt) };
        self.capture(hero, before, water, launch.pool);
        self.stance = stance;
        self.launch = launch;
        self.length = launch.ticks;
        // Pair grains by bearing, then by distance, against the icon as it looks while still wound up.
        // Around a pool that means its water, seen from above.
        let polar = |x: f64, y: f64, z: f64| {
            let side = if launch.around { z } else { y };
            (side.atan2(x), x.hypot(side))
        };
        let from: Vec<_> = hero
            .iter()
            .map(|r| polar(r.x, r.y, if launch.gravity > 0.0 { r.z * 48.0 } else { r.y / launch.tilt }))
            .collect();
        let wound: Vec<_> = (0..COUNT)
            .map(|j| {
                let p = self.unwind(&target[j], swims(j), sat(order(j)), hash(j, 1), 0.0);
                polar(p.x, p.y, p.z)
            })
            .collect();
        // The shader lights sparkles by slot, so a sparkle grain must land on a sparkle grain of the icon.
        let pick = |at: &[(f64, f64)]| {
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
        };
        let src = pick(&from);
        let dst = pick(&wound);
        for (&i, &j) in src.iter().zip(&dst) {
            self.perm[i] = j;
            self.seeds[i].order = sat(order(j));
            self.seeds[i].swim = swims(j);
            self.seeds[i].noise = hash(j, 1);
            self.aim[i] = (V::new(target[j].x, target[j].y, 0.0), V::default());
        }
    }

    /// Place one grain of the live icon as if `x` of the formation has passed.
    /// At x = 1 this is the live icon itself.
    fn unwind(&self, to: &KoiState, swim: bool, order: f64, noise: f64, x: f64) -> V {
        let late = 0.30 * order + 0.07 * noise;
        let u = sat((x - late) / (1.0 - 0.37));
        // The whole formation turns with the water, so loose and landing grains never cross.
        let left = (1.0 - sat(x)).powi(4);
        // Rotation still to come. Late grains trail behind, which draws the spiral arms.
        let turn = -WHIRL_SPEED * self.launch.spin * f64::from(self.length) * DT * 0.25 * left * (1.0 + 0.40 * order);
        let grow = mix(self.launch.size, 1.0, settle(u));
        // The icon rises out of the pool that its grains leave.
        let sunk = self.launch.pool * (1.0 - ease(u));
        match self.stance {
            Stance::Swim { snout, pitch } if swim => {
                let q = turn_xy(V::new(to.x - snout.x, to.y - snout.y, 0.0), -pitch);
                // The snout leaves the whirl first. The tail straightens last.
                let body = mix(0.56, 1.0, settle(u));
                let behind = 62.0 * (1.0 - sat(x)).powi(3) + q.x * body;
                let straight = mix(-snout.x, KOI_LENGTH + 12.0, ramp(x, 0.12, 0.88));
                let path = curl(behind.max(0.0), straight, 1.0);
                let along = if behind < 0.0 { behind } else { path.x };
                let slim = mix(0.42, 1.0, ease(u));
                let high = CURL * WHIRL_TILT * (1.0 - ramp(x, 0.0, 0.6));
                turn_xy(V::new(along, path.y + high + q.y * slim, 0.0), pitch)
                    .add(V::new(snout.x, snout.y * ramp(x, 0.0, 0.6) + sunk, mix(path.z + CURL * 0.5, to.z * 48.0, ease(u))))
            }
            Stance::Ring(k) => {
                let mut p = V::new(to.x * grow, to.y / k * grow, 0.0);
                rotate(&mut p.x, &mut p.y, turn);
                let tilt = mix(WHIRL_TILT, k, ease(u));
                // On the way around, z stays the place on the water, so the path around it has no break.
                let z = if self.launch.around { p.y } else { mix(p.y, to.z * 48.0, ease(u)) };
                V::new(p.x, p.y * tilt + sunk, z)
            }
            _ => {
                let mut p = V::new(to.x * grow, to.z * 48.0 * grow, 0.0);
                // A flat stroke still needs some depth to spin through.
                p.y += 16.0 * (noise - 0.5) * left;
                rotate(&mut p.x, &mut p.y, turn);
                let rise = settle(sat(u * 1.08));
                V::new(p.x, to.y * rise + self.launch.pool * (1.0 - rise) + WHIRL_TILT * p.y * (1.0 - ease(u)), p.y)
            }
        }
    }

    /// Advance the formation toward the live icon. Returns true when the icon owns every grain.
    pub fn step_form(&mut self, target: &[KoiState; COUNT], out: &mut [KoiState; COUNT]) -> bool {
        self.tick += 1;
        let x = self.progress();
        let t = f64::from(self.tick) * DT;
        let span = f64::from(self.length) * DT;
        let carry = coast(t, span * 0.9);
        // The spin-off throws the loose grains out along the arms.
        let fling = 1.0 - (1.0 - sat(x * 1.5)).powi(2);
        for (i, dst) in out.iter_mut().enumerate() {
            let s = self.seeds[i];
            let land = ramp(x, 0.30 + 0.24 * s.order, 0.70 + 0.26 * s.order);
            let mut to = target[self.perm[i]];
            // Some icons send a grain back to the start of its path. A grain that has not landed yet follows smoothly.
            let (seen, slip) = &mut self.aim[i];
            let now = V::new(to.x, to.y, 0.0);
            let jump = seen.sub(now);
            // Past this point the icon alone lights the grain, and an icon moves its grains back in the dark.
            let owned = ramp(land, 0.0, 0.72);
            *slip = slip.scale(0.86);
            if jump.len2() > 14.0 {
                *slip = if owned < 1.0 { slip.add(jump) } else { V::default() };
            }
            *seen = now;
            let free = ramp(land, 1.0, 0.72);
            to.x += slip.x * free;
            to.y += slip.y * free;
            // It stays dark until it has nearly caught up, so the eye never sees the way back.
            to.d *= ramp(slip.len2() * free, 3.0, 0.5);
            let o = s.orbit;
            // The loose grain keeps its own speed and flies off along the arm.
            let r = o.r + o.dr.clamp(-90.0, 90.0) * carry + (4.0 + 44.0 * s.noise.powi(3)) * self.launch.fling * fling;
            let a = o.a + o.da * carry + self.launch.swim * x * x;
            let mut loose = V::new(r * a.cos(), self.launch.pool + self.launch.tilt * r * a.sin(), r * a.sin());
            if self.launch.gravity > 0.0 {
                // Spray flies on, falls back and stays on the water.
                loose.y += (o.h + o.dh * t + 0.5 * self.launch.gravity * t * t).min(o.h.max(0.0));
            }
            let live = self.unwind(&to, s.swim, s.order, s.noise, x);
            let late = 0.13 * s.order + 0.11 * s.noise.powi(2);
            let catch = ramp(x, late, 0.62 + late);
            let p = if self.launch.around && !s.swim {
                // A straight line would pull the grains together in the middle.
                let ((r0, a0, h0), (r1, a1, h1)) = (plan(loose, self.launch.pool), plan(live, self.launch.pool));
                // A target near the middle can change its bearing at once. The grain turns there in its own time.
                let turn = (a1 - a0 - s.ahead + 0.5 * TAU).rem_euclid(TAU) - 0.5 * TAU;
                let ahead = s.ahead + turn.clamp(-0.26, 0.26);
                self.seeds[i].ahead = ahead;
                let (r, a) = (mix(r0, r1, catch), a0 + ahead * catch);
                let z = r * a.sin();
                let p = V::new(r * a.cos(), mix(h0, h1, catch) + self.launch.pool + WHIRL_TILT * z, z);
                between(p, live, ramp(catch, 0.55, 1.0))
            } else {
                loose.scale(1.0 - catch).add(live.scale(catch))
            };
            let glint = bell(x - (0.68 + 0.24 * s.order), 0.085);
            let mut row = if catch < 0.5 { s.from } else { to };
            // Loose grains stay lit between the two icons. A glint runs through each grain as it lands.
            let dust = (0.09 + 0.74 * s.noise.powi(3)) * (0.86 + 0.30 * (loose.z / 24.0).clamp(-1.0, 1.0));
            let air = mix(s.from.d, dust, ramp(x, 0.0, 0.30));
            row.d = mix(air, to.d, owned) * (1.0 + 0.34 * glint);
            row.z = mix(mix(s.from.z, (p.z / 60.0).clamp(-0.6, 0.6), ramp(x, 0.0, 0.2)), to.z, land);
            row.rad_scale = mix(
                f64::from(s.from.rad_scale.max(0.01)),
                f64::from(to.rad_scale.max(0.01)),
                land,
            ) as f32;
            row.shade = mix(f64::from(s.from.shade), f64::from(to.shade), land) as f32;
            row.stone_or_crest = to.stone_or_crest * land as f32;
            let pick = |g: &KoiState, slot: usize| {
                if g.salt_override >= 0.0 {
                    f64::from(g.salt_override)
                } else {
                    salt(slot as u32)
                }
            };
            row.salt_override = mix(pick(&s.from, i), pick(&to, self.perm[i]), land) as f32;
            Self::place(&mut self.last[i], &mut row, p.x, p.y, 0.40);
            if to.stone_or_crest < 0.0 && land > 0.5 {
                (row.vx, row.vy) = (to.vx, to.vy);
            }
            *dst = row;
        }
        self.tick >= self.length
    }
}
