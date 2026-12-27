//! The gold has weight. Every grain holds its seat in the sculpture on a soft spring, and it keeps its
//! position and speed through a state change.
//! A change never fades. The old form picks up speed around its own axis of flow, unspools from one end,
//! and the same lit grains wind onto the next form. A change can interrupt another change at any tick.
use super::common::*;

/// Seconds from the first released grain to the last.
const UNSPOOL: f64 = 0.34;
/// Seconds that one grain needs to land in its new seat.
const LAND: f64 = 0.68;
/// Turn that the new form still has to make when the change starts, in radians, and the time it takes.
const TURN: f64 = 1.9;
const TURN_SECS: f64 = 1.02;
/// How fast the old form gains speed, radians per second squared.
const WIND: f64 = 26.0;
/// Seat spring, radians per second. Each grain varies it a little, so heavy grains trail light ones.
const HOLD: f64 = 27.0;
/// A seat that moves further than this in one tick went back to the start of its path.
const WRAP: f64 = 12.0;
/// Fastest speed that a grain takes along into a change, px per second.
const LAUNCH: f64 = 150.0;
/// Radius where a flying grain starts to turn back.
const EDGE: f64 = 54.0;
/// The approved forms stay within 58 px of the centre on both axes. A turning form draws in to keep its corners there.
const STAGE: f64 = 58.0;
/// Axis for a form with no clear spin of its own: a turntable that leans toward the viewer.
const TABLE: V = V::new(0.10, -0.90, 0.42);
/// Cells across the 128 px field that shares speed between neighbours.
const CELLS: usize = 14;

/// Divergence-free eddies. Neighbours get nearly the same push, so strands bend and never fray.
fn eddy(p: V, k: f64, t: f64) -> V {
    let (x, y, z) = (p.x * k, p.y * k, p.z * k);
    V::new(
        (z + t).sin() + (y - 0.8 * t).cos(),
        (x + 0.7 * t + 1.0).sin() + (z - t + 2.0).cos(),
        (y + 0.9 * t).sin() + (x - 0.6 * t + 3.0).cos(),
    )
    .scale(0.6)
}

/// A rotation about one axis, kept as three columns.
#[derive(Clone, Copy)]
struct Turn([V; 3]);

impl Turn {
    fn new(axis: V, angle: f64) -> Self {
        Self([V::new(1.0, 0.0, 0.0), V::new(0.0, 1.0, 0.0), V::new(0.0, 0.0, 1.0)].map(|e| e.turn(axis, angle)))
    }
    #[inline]
    fn of(&self, p: V) -> V {
        self.0[0].scale(p.x).add(self.0[1].scale(p.y)).add(self.0[2].scale(p.z))
    }
}

#[derive(Clone, Copy, Default)]
struct Mote {
    p: V,
    v: V,
    /// Light, size and shade on screen.
    d: f64,
    size: f64,
    shade: f64,
    /// Where the grain was drawn.
    shown: V,
    /// Where the seat stood on the last tick, and the part of a wrap that a flying grain still has to cover.
    seat: V,
    slip: V,
    old_seat: V,
    /// Second at which the grain leaves the old form, and how firmly it held that form.
    leave: f64,
    grip: f64,
    /// Light at the moment of leaving.
    lit: f64,
    /// Undimmed share of the light that the grain carries, and that share when the change started.
    pool: f64,
    pool_from: f64,
    /// 0 for a grain that left in the dark, 1 for a grain that shows in flight.
    seen: f64,
}

struct Change {
    age: f64,
    /// Axis, start angle and start speed of the old form's turn, then the axis of the new form.
    from: V,
    twist: f64,
    speed: f64,
    to: V,
    /// A card or a diagram is on one side. It never turns, and grains may leave the round stage.
    wide: bool,
    /// Mean light of the new form, for plain grains and for sparkle grains.
    light: [f64; 2],
}

/// Mean light of the plain grains and of the sparkle grains.
fn mean_light(light: impl Fn(usize) -> f64) -> [f64; 2] {
    let (sparks, body) = spark_tables();
    [body, sparks].map(|slots| slots.iter().map(|&i| light(i)).sum::<f64>() / slots.len() as f64)
}

pub struct Flow {
    motes: Vec<Mote>,
    /// The seat that each GPU slot holds. Sparkle slots only trade places with sparkle slots.
    seat: Vec<usize>,
    old_seat: Vec<usize>,
    change: Option<Change>,
    clock: f64,
    /// Sums of speed and place, and the number of grains, for each cell of the field.
    wind: Vec<(V, V, f64)>,
}

#[inline]
fn seat_of(g: &Grain, anchor: f64) -> V {
    V::new(g.x, g.y + anchor, g.z * ACTIVITY_PX)
}

/// Share of the turn that the new form still has to make, and its speed.
fn unwinding(t: f64) -> (f64, f64) {
    let left = 1.0 - sat(t / TURN_SECS);
    (-TURN * left.powi(3), 3.0 * TURN / TURN_SECS * left * left)
}

fn pick_axis(spin: V, reach: f64) -> V {
    spin.scale(1.0 / reach.max(1e-6)).add(TABLE.scale(0.22)).unit()
}

fn salt(i: usize, k: u32) -> f64 {
    hash01((i as u32).wrapping_add(k))
}

impl Flow {
    pub fn new() -> Self {
        Self {
            motes: vec![Mote::default(); COUNT],
            seat: (0..COUNT).collect(),
            old_seat: (0..COUNT).collect(),
            change: None,
            clock: 0.0,
            wind: vec![(V::default(), V::default(), 0.0); CELLS * CELLS],
        }
    }

    pub fn changing(&self) -> bool {
        self.change.is_some()
    }

    #[cfg(test)]
    pub fn seats(&self) -> &[usize] {
        &self.seat
    }

    /// Put every grain on its seat at once.
    pub fn snap(&mut self, goal: &Pose, anchor: f64) {
        self.change = None;
        for (m, &s) in self.motes.iter_mut().zip(&self.seat) {
            let g = &goal[s];
            let p = seat_of(g, anchor);
            *m = Mote { p, shown: p, seat: p, d: g.d, size: g.rad_scale, shade: g.shade, ..Mote::default() };
        }
    }

    /// Move every grain with the window, without giving it speed.
    pub fn shift(&mut self, dy: f64) {
        for m in &mut self.motes {
            for p in [&mut m.p, &mut m.shown, &mut m.seat, &mut m.old_seat] {
                p.y += dy;
            }
        }
    }

    /// Start a change. `goal` and `ahead` are the new form now and one tick later, so its own flow sets its axis.
    pub fn begin(&mut self, goal: &Pose, ahead: Option<&Pose>, old_anchor: f64, anchor: f64, wide: bool) {
        let home = V::new(0.0, old_anchor, 0.0);
        let (mut spin, mut reach) = (V::default(), 0.0);
        for m in &self.motes {
            let (p, v) = (m.p.sub(home), m.v);
            spin = spin.add(p.cross(v).scale(m.d));
            reach += m.d * p.len() * v.len();
        }
        // An interrupted change keeps turning the way it already turns.
        let (from, twist, speed) = match &self.change {
            Some(c) => {
                let (angle, speed) = unwinding(c.age);
                (c.to, angle, speed)
            }
            None => (pick_axis(spin, reach), 0.0, 0.0),
        };
        let (mut spin, mut reach) = (V::default(), 0.0);
        if let Some(ahead) = ahead {
            for (a, b) in goal.iter().zip(ahead) {
                let p = seat_of(a, 0.0);
                let v = seat_of(b, 0.0).sub(p);
                if v.len() < WRAP {
                    spin = spin.add(p.cross(v).scale(a.d));
                    reach += a.d * p.len() * v.len();
                }
            }
        }
        let to = pick_axis(spin, reach);
        let to = if to.dot(from) < 0.0 { to.scale(-1.0) } else { to };

        // Pair grains by their place around the axis, then by distance. Neighbours stay neighbours.
        let around = |axis: V| {
            let e = axis.cross(V::new(0.36, 0.48, 0.80)).unit();
            (e, axis.cross(e))
        };
        let (e1, e2) = around(from);
        let (f1, f2) = around(to);
        let start = Turn::new(to, unwinding(0.0).0);
        let mut middle = (0.0, 0.0);
        for m in &self.motes {
            let p = m.p.sub(home);
            middle.0 += m.d * p.dot(e1);
            middle.1 += m.d * p.dot(e2);
        }
        // The form opens where it is thinnest.
        let cut = middle.1.atan2(middle.0) + std::f64::consts::PI;
        let old: Vec<(f64, f64)> = self
            .motes
            .iter()
            .map(|m| {
                let p = m.p.sub(home);
                (fract((p.dot(e2).atan2(p.dot(e1)) - cut) / TAU), p.len() + p.dot(from))
            })
            .collect();
        let new: Vec<(f64, f64)> = goal
            .iter()
            .map(|g| {
                let p = start.of(seat_of(g, 0.0));
                (fract((p.dot(f2).atan2(p.dot(f1)) - cut) / TAU), p.len() + p.dot(to))
            })
            .collect();
        let (sparks, body) = spark_tables();
        let order = |slots: &[usize], key: &[(f64, f64)], group: usize| {
            let mut order = slots.to_vec();
            order.sort_unstable_by(|&a, &b| key[a].0.total_cmp(&key[b].0).then(a.cmp(&b)));
            for chunk in order.chunks_mut(group) {
                chunk.sort_unstable_by(|&a, &b| key[a].1.total_cmp(&key[b].1).then(a.cmp(&b)));
            }
            order
        };
        self.old_seat.copy_from_slice(&self.seat);
        for (slots, group) in [(body, 34), (sparks, 5)] {
            for (i, s) in order(slots, &old, group).into_iter().zip(order(slots, &new, group)) {
                self.seat[i] = s;
            }
        }
        let (before, light) = (mean_light(|i| self.motes[i].d), mean_light(|i| goal[i].d));
        let landing = self.change.as_ref().map(|c| c.age);
        for (i, m) in self.motes.iter_mut().enumerate() {
            let landed = landing.map_or(1.0, |age| sat((age - m.leave) / LAND));
            // Flying grains are dim on purpose. In an interrupted change each one keeps its undimmed share,
            // or a burst of changes would dim the gold again and again until it is black.
            let before = before[usize::from(is_spark_slot(i))];
            m.pool = if landing.is_none() { before } else { m.pool.max(before) };
            m.pool_from = m.pool;
            m.seen = mix(m.seen, smooth(0.0, 0.12, m.d), smooth(0.52, 0.96, landed));
            m.grip = landed.powi(3);
            m.leave = UNSPOOL * m.grip * (0.94 * old[i].0 + 0.06 * salt(i, 7919));
            m.lit = m.d;
            // A dark grain on its way back to the start of a lane is fast. It must not shoot off.
            let launch = LAUNCH * (0.2 + 0.8 * smooth(0.05, 0.35, m.d));
            m.v = m.v.scale((launch / m.v.len().max(1e-9)).min(1.0));
            m.old_seat = m.seat;
            m.seat = seat_of(&goal[self.seat[i]], 0.0);
            m.seat = if wide { m.seat } else { start.of(m.seat) };
            m.seat.y += anchor;
            m.slip = V::default();
        }
        self.change = Some(Change { age: 0.0, from, twist, speed, to, wide, light });
    }

    /// Neighbours share speed, so loose grains travel as streams.
    fn share_speed(&mut self, home: f64) {
        self.wind.fill((V::default(), V::default(), 0.0));
        for m in &self.motes {
            let slot = Self::cell(m.p, home);
            let (speed, place, n) = &mut self.wind[slot];
            *speed = speed.add(m.v);
            *place = place.add(m.p);
            *n += 1.0;
        }
    }

    fn cell(p: V, home: f64) -> usize {
        let at = |x: f64| (((x + 64.0) / 128.0 * CELLS as f64) as isize).clamp(0, CELLS as isize - 1) as usize;
        at(p.y - home) * CELLS + at(p.x)
    }

    /// Advance one tick. `old` is the form that the grains leave, still alive, with its anchor.
    /// `loose` is the cohesion slack. None locks every settled grain to its seat, as text and diagrams need.
    pub fn step(&mut self, goal: &Pose, anchor: f64, old: Option<(&Pose, f64)>, loose: Option<f64>, out: &mut Pose) {
        self.clock += DT;
        let t = self.clock;
        let mut turns = None;
        if let (Some(c), Some((pose, old_anchor))) = (&mut self.change, old) {
            c.age += DT;
            let gone = c.age.min(0.5);
            let wound = c.twist + c.speed * gone + 0.5 * WIND * gone * gone;
            let (wound, left) = if c.wide { (0.0, 0.0) } else { (wound, unwinding(c.age).0) };
            let wind = Turn::new(c.from, wound);
            let reach = pose.iter().filter(|g| !c.wide && g.d > 0.05).fold(STAGE, |far, g| {
                let p = wind.of(seat_of(g, 0.0));
                far.max(p.x.abs()).max(p.y.abs())
            });
            turns = Some((c.age, Turn(wind.0.map(|e| e.scale(STAGE / reach))), Turn::new(c.to, left), pose, old_anchor, c.wide, c.light));
            self.share_speed(anchor);
        }
        let home = V::new(0.0, anchor, 0.0);
        // The whole form takes slow breaths. The slack opens and closes with them.
        let breath = loose.unwrap_or(0.0) * (0.80 + 0.35 * (0.9 * t).sin() * (0.37 * t + 1.0).sin());
        for (i, (m, dst)) in self.motes.iter_mut().zip(out.iter_mut()).enumerate() {
            let g = &goal[self.seat[i]];
            let h = salt(i, 0);
            let mut seat = seat_of(g, anchor);
            // Coherent drift, plus a few light grains that lift off the surface and come back.
            let rel = seat.sub(home);
            let slack = eddy(rel, 0.062, 0.55 * t).scale(1.15).add(eddy(rel, 0.21, 1.1 * t).scale(0.42));
            let stray = salt(i, 4001);
            // Grains on the outer rim stay home, so the silhouette stays crisp.
            let lift = if stray > 0.90 && rel.x.hypot(rel.y) < 44.0 {
                let wave = (0.8 * t + 40.0 * h).sin().max(0.0);
                6.5 * (stray - 0.90) / 0.10 * wave * wave
            } else {
                0.0
            };
            let slack = slack.add(rel.unit().scale(lift)).scale(breath);
            let mut row = *g;
            let mut land = 1.0;
            let mut air = 0.0;
            let mut jumped = false;
            let (mut squeeze, mut middle) = (0.0, anchor);
            if let Some((age, wind, unwind, pose, old_anchor, wide, light)) = &turns {
                let flown = age - m.leave;
                land = sat(flown / LAND);
                seat = home.add(unwind.of(rel));
                let old = &pose[self.old_seat[i]];
                let old_home = V::new(0.0, *old_anchor, 0.0);
                let held = old_home.add(wind.of(seat_of(old, *old_anchor).sub(old_home)));
                if flown < 0.0 {
                    m.lit = old.d;
                    m.seen = smooth(0.0, 0.12, m.lit);
                }
                // Let go over a few ticks, then the pull of the new seat grows.
                let hold = m.grip * (1.0 - smooth(-0.02, 0.09, flown));
                let pull = smooth(0.0, 0.92, land);
                air = hold.mul_add(-1.0, 1.0) * (1.0 - smooth(0.45, 1.0, land));
                let jump = m.seat.sub(seat);
                if jump.len() > WRAP {
                    m.slip = m.slip.add(jump);
                }
                m.slip = m.slip.scale(0.88);
                let aim = seat.add(m.slip.scale(1.0 - smooth(0.7, 1.0, land)));
                let aim_v = if jump.len() > WRAP { m.v } else { seat.sub(m.seat).scale(1.0 / DT) };
                let old_v = held.sub(m.old_seat).scale(1.0 / DT);
                let old_v = if old_v.len() * DT > WRAP { m.v } else { old_v };
                let near = HOLD * (0.92 + 0.16 * h);
                let w = near * (0.10 + 0.90 * pull);
                let (k_new, k_old) = (w * w * (1.0 - hold), near * near * hold);
                let (c_new, c_old) = (1.45 * w * (1.0 - hold), 1.6 * near * hold);
                let (speed, place, n) = self.wind[Self::cell(m.p, anchor)];
                let (stream, flock) = if n > 1.0 {
                    (speed.scale(1.0 / n), place.scale(1.0 / n).sub(m.p))
                } else {
                    (m.v, V::default())
                };
                let c_flock = 9.0 * air;
                let gust = eddy(m.p.sub(home), 0.055, 1.7 * t).scale(280.0 * air);
                let r = m.p.sub(home);
                let over = if *wide { 0.0 } else { (r.x.hypot(r.y) - EDGE).clamp(0.0, 12.0) };
                let fence = r.unit().scale(-160.0 * over);
                let force = aim.add(slack).sub(m.p).scale(k_new)
                    .add(held.sub(m.p).scale(k_old))
                    .add(aim_v.scale(c_new))
                    .add(old_v.scale(c_old))
                    .add(stream.scale(c_flock))
                    .add(flock.scale(115.0 * air))
                    .add(gust)
                    .add(fence);
                m.v = m.v.add(force.scale(DT)).scale(1.0 / (1.0 + (c_new + c_old + c_flock) * DT));
                m.p = m.p.add(m.v.scale(DT));
                m.old_seat = held;
                if !*wide {
                    squeeze = smooth(0.0, 0.12, *age) * (1.0 - smooth(0.6, 1.0, land));
                    middle = mix(*old_anchor, anchor, pull);
                }
                // A flying grain stays lit. It flares once as it takes its seat.
                let depth = 0.86 + 0.24 * (m.p.z / 36.0).clamp(-1.0, 1.0);
                // The two forms share one pool of light, so a change never flashes and never goes dark.
                let class = usize::from(is_spark_slot(i));
                m.pool = mix(m.pool_from, light[class], smooth(0.1, 0.8, land));
                // Sparkle grains draw near white, so they fly at half light.
                let dust = mix(m.lit, m.pool * (0.55 + 1.35 * h * h), 0.75) * depth * (1.0 - 0.5 * class as f64);
                // A grain that left in the dark stays dark until it nears the new form.
                m.seen = m.seen.max(smooth(0.25, 0.55, land));
                let free = mix(m.lit, dust * m.seen,smooth(0.0, 0.14, flown));
                let glint = bump(land - 0.80, 0.09);
                row.d = mix(free, g.d, smooth(0.52, 0.96, land)) * (1.0 + 0.30 * glint);
                row.rad_scale = mix(m.size, g.rad_scale, 0.10 + 0.90 * smooth(0.6, 1.0, land));
                row.shade = mix(m.shade, g.shade, 0.06 + 0.94 * smooth(0.5, 1.0, land));
            } else {
                let stepped = seat.sub(m.seat);
                if loose.is_none() {
                    m.p = seat;
                    m.v = V::default();
                    jumped = stepped.len() > WRAP;
                } else if stepped.len() > WRAP {
                    // The seat restarted its lane. Go with it.
                    m.p = m.p.add(stepped);
                    m.v = V::default();
                    jumped = true;
                } else {
                    let w = HOLD * (0.82 + 0.36 * h);
                    let (k, c) = (w * w, 1.5 * w);
                    let force = seat.add(slack).sub(m.p).scale(k).add(stepped.scale(c / DT));
                    m.v = m.v.add(force.scale(DT)).scale(1.0 / (1.0 + c * DT));
                    m.p = m.p.add(m.v.scale(DT));
                    // A dark grain rides back to the start of its lane on a rail, so it leaves no smear.
                    let rail = 1.0 - smooth(0.02, 0.16, g.d);
                    m.p = m.p.add(seat.sub(m.p).scale(rail));
                    m.v = m.v.add(stepped.scale(1.0 / DT).sub(m.v).scale(rail));
                }
            }
            m.seat = seat;
            (m.d, m.size, m.shade) = (row.d, row.rad_scale, row.shade);
            if air > 0.05 {
                row.tone = tone(row.d);
            }
            let still = jumped || row.d <= 0.0;
            // A stray grain at the edge bends back along a round limit.
            let (x, y) = (m.p.x, m.p.y - middle);
            let r = x.hypot(y);
            let over = (r - 46.0).max(0.0);
            let k = 1.0 - squeeze * (over - 18.0 * (over / 18.0).tanh()) / r.max(1.0);
            let shown = V::new(x * k, middle + y * k, 0.0);
            let (dx, dy) = ((shown.x - m.shown.x) / DT, (shown.y - m.shown.y) / DT);
            m.shown = shown;
            (row.x, row.y) = (shown.x, shown.y);
            row.z = (m.p.z / ACTIVITY_PX).clamp(-1.0, 1.0);
            (row.vx, row.vy) = if still { (0.0, 0.0) } else { (dx, dy) };
            *dst = row;
            if land >= 1.0 {
                m.slip = V::default();
            }
        }
        if self.change.as_ref().is_some_and(|c| c.age >= UNSPOOL + LAND && c.age >= TURN_SECS) {
            self.change = None;
        }
    }
}
