// The threads in flight round Rook on the Mac presence page, after the Linux overlay's FlightsState
// (desktop/overlay.py) and its Familiars model (desktop/familiars.py). Each thread is a dust planet on an orbit
// about the resting loop, each running subagent a small moon. A hover on the resting loop unfurls the CRESCENT below
// it. During a send the presence drops and the full ORRERY opens round it: a new thread's planet is born on the
// orbit's line in a big bang, and a send to a planet already in flight is thrown into it as a comet. The grains go to
// RookPresence's own WebGL dust (see RookPresence.setLayer), so they glow and bloom as the loop does. Names are HTML
// lines the host page draws from labels.
//
// A finished planet thins in place. The "always" view keeps the crescent open.
"use strict";

const RookFlights = (() => {
  const TAU = 2 * Math.PI;
  const { sin, cos, abs, min, max, exp, hypot, atan2, sqrt, PI } = Math;
  const clamp01 = (p) => (p <= 0 ? 0 : p >= 1 ? 1 : p);
  const smooth = (p) => { const x = clamp01(p); return x * x * (3 - 2 * x); };
  const smoother = (p) => { const x = clamp01(p); return x * x * x * (x * (6 * x - 15) + 10); };
  const easeOut = (p) => 1 - (1 - clamp01(p)) ** 3;

  // desktop/familiars.py, by the same names.
  const ORRERY_SPIN = 0.09, SPIN_EASE = 0.7, INFOLD = 2.0;
  const ORBIT = 0.052, GLIDE = 1.8, CONDENSE = 1.6, THIN = 1.0, NAME_OUT = 0.25, NAME_GAP = 8;
  const SYSTEM = 2.67, SYSTEM_TALL = 1.92, BARE = 1.95, BARE_TALL = 1.45;
  const EDGE_U = 0.035, HOVER_LIFT = 0.16, HOVER_DIM = 0.45, NAME_LIGHT = 0.75, NAME_MID = 0.85;
  const TRACE = 150, TRACE_LIGHT = 0.30, TRACE_BACK = 0.55, SCREEN_GAMMA = 2.2;
  const RIPPLE_TIME = 2.2, RIPPLE_SIGMA = 0.45, RIPPLE_LIFT = 0.6, TRACE_RIPPLE = 2.2;
  const WAVE_FROM = 0.06, WAVE_TRAVEL = 0.75, WAVE_GRAINS = 480, WAVE_LAG = 0.1, WAVE_LIGHT = 1.4, WAVE_GLOW = 0.9;
  const SHOCK_LIFT = 5.0, SHOCK_BODY = 0.45, SHOCK_LINK = 14.0;
  const BANG_SEED = 0.45, BANG_OUT = 0.45, BANG_SPREAD = 0.4, BANG_IN = 0.85;
  const BANG = BANG_SEED + 0.4 * BANG_OUT + BANG_SPREAD + BANG_IN;
  const BANG_REACH = [0.5, 2.4], BANG_LIGHT = 0.95, NEWBORN_NAME = 1.2;
  const IGNITE_LIFT = 3.0, IGNITE_SIGMA = 26.0, RECEIVE_LIFT = 1.2, RECEIVE_TIME = 0.7;
  const THROW_TIME = 0.75, THROW_HELD = THROW_TIME + 5 * RECEIVE_TIME, THROW_HEAD = 2.4, THROW_ORB = 24;
  const THROW_TRAIL = 48, THROW_TAIL = 0.2, THROW_PORT = 58, THROW_SWING = 70;
  const BEAM_TIME = 0.55, BEAM_GAP = 0.4, BEAM_HEAD = 1.6, BEAM_GRAINS = 22, BEAM_LAG = 0.011, BEAM_KNOT = 5;
  const BEAM_BOW = 0.12, BEAM_STREAK = 50;
  const QUIET = 0.8, ASK_BREATH = 2.0, ASK_LOW = 0.55, ASK_HIGH = 1.35;
  const MOON_ORBIT = 2.35, MOON_LAP = 18, MOON_PHASES = [0, 0.2, 0.4, 0.6], MOON_ASPECT = 0.68;
  const MOON_CONDENSE = 0.8, MOON_THIN = 0.8;
  const LIT_PEAK = 1.5, NIGHT_FLOOR = 0.6, RING_FLOOR = 0.65;
  const KEY = (() => { const k = hypot(-0.42, -0.62, 0.66); return [-0.42 / k, -0.62 / k, 0.66 / k]; })();
  // desktop/overlay.py, by the same names.
  const DISPATCH_FORM = 0.30, DISPATCH_STAGGER = 0.09, DISPATCH_TRAVEL = 0.56, DISPATCH_LAND = 0.22;
  const DISPATCH_HOLD = 2.2, DISPATCH_MIN_SHOW = 1.75, DISPATCH_MAX_WAIT = 8.0, DISPATCH_OUT = 0.7;
  const REST_IN = 2.0, REST_OUT = 0.6, VIEW_HOVER_GRACE = 0.8;
  const CRESCENT = { name: "crescent", rx: 272, ry: 62, cy: 20, size: 15, warp: 0, arc: 1.5 };
  const ORRERY = { name: "orrery", rx: 250, ry: 66, cy: 24, size: 15, warp: -0.22, arc: 0 };
  // The Mac's own numbers. The presence drops this far for a send's orrery, so its far side clears the window's top.
  // Planet grains draw at PLANET_GAIN of the desktop's light, as the Mac's dust renders a row's light a little hotter.
  // A row's streak vector is STREAK times the desktop's, in the Mac shader's px a second.
  const DROP = 96, PLANET_GAIN = 0.55, STREAK = 4;
  const POOL = 4096;  // Grains this layer draws at most (RookPresence's DustGL keeps room for as many).
  const LOOP_Y = -6;  // RookPresence's REST_Y: the resting loop's centre in form units.

  const arcU = (th) => ((((th + PI) % TAU) + TAU) % TAU) / TAU;
  const whole = (st, th) => (st.arc ? smooth(arcU(th) / EDGE_U) * smooth((1 - arcU(th)) / EDGE_U) : 1);
  const countScale = (n) => { const k = clamp01((n - 3) / 9); return [1 - 0.3 * k, 1 + 0.16 * k]; };

  // Stage.at: the orbit's place for angle th, as [x, y, z] about the loop, z 1 in front and -1 behind.
  function at(st, th, spread, out) {
    if (st.arc) th = Math.asin((2 * arcU(th) - 1) * sin(st.arc));
    th += st.warp * sin(2 * th);
    out[0] = st.rx * spread * sin(th);
    out[1] = st.cy + st.ry * (0.6 + 0.4 * spread * spread) * cos(th);
    out[2] = cos(th);
    return out;
  }

  function hashId(text) {
    let h = 2166136261;
    for (const byte of new TextEncoder().encode(text)) h = Math.imul(h ^ byte, 16777619);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    return (h ^ (h >>> 13)) >>> 0;
  }

  function seeded(h) {
    return () => {
      h = Math.imul(h ^ (h >>> 15), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      h ^= h >>> 16;
      return (h >>> 0) / 4294967296;
    };
  }

  // Sample the markings once in sphere coordinates so they turn with the dust.
  function surface(hue, x, y, z, phase) {
    const eddy = sin(4 * x + phase + 1.5 * sin(3 * z - phase)) + 0.45 * sin(7 * z + 4 * y);
    if (hue === 1) {
      const land = sin(3 * z + phase + eddy) + cos(4 * y - phase + x) + 0.42 * sin(8 * x + 5 * y + phase);
      return land > 0 ? 1 : 0;
    }
    const band = hue === 2 ? sin(8 * y + 2.6 * eddy + phase) : sin(13 * y + eddy + 0.6 * sin(9 * x + phase));
    return band > 0.82 ? 2 : band > -0.25 ? 1 : 0;
  }

  function look(id, hue) {
    const seed = hashId(id), phase = seed / 4294967296 * TAU, rnd = seeded(seed);
    const pick = rnd() * 100;
    const ring = pick < 35 && hue !== 2 ? 0 : pick < 70 ? 1 : pick < 85 ? 2 : 3;
    const tilt = (rnd() < 0.5 ? -1 : 1) * (0.24 + 0.44 * rnd());
    const kind = [], pa = [], pb = [], pc = [], tone = [], order = [];
    function add(k, a, b, c, t, o) {
      kind.push(k); pa.push(a); pb.push(b); pc.push(c); tone.push(t); order.push(o);
    }
    for (let k = 0; k < 20; k++) {
      const a = TAU * k / 20;
      add(0, cos(a), sin(a), 0, k % 3 ? 0 : 1, 0.2 * k / 20);
    }
    function grain(y, lon, accent) {
      const r = sqrt(1 - y * y), x = r * sin(lon), z = r * cos(lon);
      add(1, x, y, z, accent ? 2 : surface(hue, x, y, z, phase), 0.22 + 0.5 * rnd());
    }
    for (let k = 0; k < 80; k++) grain(1 - (2 * k + 1) / 80, k * 2.39996, false);
    // Three broken wisps, curling crests or short loops above the solar limb.
    for (let i = 0; i < 3; i++) {
      const a = phase + i * TAU / 3, lat = (i - 1) * 0.45 + 0.14 * sin(a);
      for (let k = 0; k < 8; k++) {
        const u = k / 7, arc = PI * u;
        if (hue === 3) {
          const r = 1 + (0.14 + 0.06 * cos(a)) * sin(arc), th = a + 0.16 * cos(arc);
          add(2, r * cos(th), r * sin(th), 0, k > 1 && k < 6 ? 2 : 1, 0.55 + u * 0.15);
        } else if (hue === 2) {
          grain(lat + 0.23 * sin(1.6 * arc), a + (0.52 - 0.3 * u) * cos(1.6 * arc), true);
        } else grain(lat + 0.1 * sin(5 * u + a), a + 1.1 * u, true);
      }
    }
    const rings = ring === 1 ? [[1.7, 36]] : ring === 2 ? [[1.5, 28], [1.94, 32]] : ring === 3 ? [[1.72, 30]] : [];
    for (const [r, n] of rings) for (let k = 0; k < n; k++) {
      const width = ring === 1 ? 0.19 : 0.06;
      add(ring === 3 ? 4 : 3, r + width * (rnd() - 0.5), TAU * k / n, 0, k % 7 ? (r > 1.8 ? 0 : 1) : 2, 0.75 + 0.25 * k / n);
    }
    return {
      n: kind.length, kind, pa, pb, pc, tone, order, phase, tilt, open: 0.22 + 0.26 * rnd(),
      size: 0.92 + 0.16 * rnd(), rhythm: 0.35 + 0.3 * rnd(),
    };
  }

  function moonGrains(hue, phase) {
    const angle = 0.62 * sin(phase), grains = [];
    for (let j = 0; j < 12; j++) {
      const r = j < 8 ? 1 : 0.45, a = phase + (j < 8 ? TAU * j / 8 : TAU * j / 4 + 0.6);
      const x = r * cos(a), y = r * sin(a), z = sqrt(1 - r * r);
      const face = KEY[0] * (x * cos(angle) + y * sin(angle)) + KEY[1] * (y * cos(angle) - x * sin(angle));
      const tone = hue === 1 && j === 9 ? 2 : surface(hue, x, y, z, phase);
      grains.push({ x, y, tone, v: PLANET_GAIN * (0.85 * lit(face - 0.18 * z, 0.35)) ** SCREEN_GAMMA });
    }
    return grains;
  }

  function moon(parent, id, born) {
    const phase = parent.look.phase + hashId(id) / 4294967296 * TAU;
    // Keep siblings on their orbits while a moon thins away.
    const taken = new Set(parent.moons.map((m) => m.place));
    let place = 0;
    while (taken.has(place)) place++;
    return { id, phase, grains: moonGrains(parent.hue, phase), born, gone: null, place };
  }

  const lit = (face, floor) => LIT_PEAK * (floor + (1 - floor) * smooth((face + 0.2) / 1.1));

  // familiars.family_of and HUES: an agent family's tint, by its model first (Antigravity can run a Claude model),
  // then its agent. 3 is Claude orange, 2 Neon blue, 1 Codex green (the Devs look's hues[k - 1]), and 0
  // Rook's own gold, for Herdr, Pi or anything unknown.
  const HUE_WORDS = [[3, ["claude", "opus", "sonnet", "haiku", "fable"]], [2, ["gemini", "antigravity", "neon"]],
                     [1, ["codex", "gpt", "sol", "o1", "o3", "o4"]]];
  function hueOf(model, agent) {
    for (const name of [model, agent]) {
      const words = new Set(String(name || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/));
      for (const [hue, list] of HUE_WORDS) if (list.some((w) => words.has(w))) return hue;
      if (words.has("herdr") || words.has("pi")) return 0;
    }
    return 0;
  }
  function create() {
    const rows = new Float32Array(POOL * 6);
    const hues = new Float32Array(POOL);  // Each grain's tint (see hueOf), drawn by RookPresence's DustGL.
    const frame = { rows, hues, count: 0, offsetY: 0 };
    const p3 = [0, 0, 0];
    const bodies = new Map();  // id: body, in arrival order.
    const labels = [];  // This frame's names and the pointed planet's detail line (see names).
    const fl = {
      view: "hover", stage: CRESCENT, known: new Map(), last: null,
      planetColors: true,  // The planet_colors setting: planets, moons, pulses and names in their agent's colour.
      hoverOn: false, hoverUntil: -Infinity, hovered: null, hoverK: 0, hoverA: 0,
      outP: 0, giveP: 0, out: 0, give: 0, fanK: 0, drop: 0, dropVel: 0,
      closing: false, spin: 0, spinV: 0,  // The view closes; the orrery's pace and its rate (see stepBodies).
      phase: 0, traceA: 0, spread: 1, quiet: 0,
      ripples: [], shocks: [], throws: [], beams: [], fan: null, drawable: false, visible: false,
      heldIds: [],  // The sends held as launches (see send): ids are per call, so the last 64 cover a turn.
      turnFire: null,  // When this thinking turn's one genesis wave fires (see send), or null.
    };

    const visible = () => fl.give * fl.out > 0.001;

    // A send's fan (DispatchState): its rows and when it ends. Its rows draw nothing on the Mac; they time the
    // send's throws and births and hold the orrery open.
    function fanActive(now) {
      const f = fl.fan;
      if (!f) return false;
      const n = f.rows.length;
      const land = f.t0 + f.lead + DISPATCH_STAGGER * (n - 1) + DISPATCH_TRAVEL + DISPATCH_LAND;
      let end = f.rows.every((r) => r.outcome !== "pending") ? max(land, f.settledAt) + DISPATCH_HOLD
        : f.t0 + DISPATCH_MAX_WAIT;
      if (f.leftAt !== null) end = min(end, max(f.leftAt, land + DISPATCH_MIN_SHOW));
      if (now < end + DISPATCH_OUT) return true;
      // A planet's big bang still plays on the shown orrery: the fan keeps it open until the planet has formed.
      const banging = (b) => b.bangAt !== null && b.finishAt === null && now < b.bangAt + BANG;
      if (visible() && [...bodies.values()].some(banging)) return true;
      fl.fan = null;
      return false;
    }
    const fanAtLoop = (now) => fl.drawable && fanActive(now);

    function normOutcome(val) {
      if (typeof val !== "string") return "pending";
      const s = val.trim().toLowerCase();
      if (s === "failed" || s === "not-landed" || s === "not_landed" || s === "error") return "not-landed";
      if (s === "landed" || s === "unknown" || s === "pending") return s;
      return "pending";
    }

    // lead: seconds until the first strand would leave, as the send form needs to assemble (at least DISPATCH_FORM).
    function send(items, now, lead = DISPATCH_FORM) {
      if (!Array.isArray(items)) return;
      const named = items.some((e) => e && typeof e === "object" && (e.name || e.thread));
      if (!named && fl.fan && fanActive(now)) {
        for (const e of items) {
          const row = e && fl.fan.rows.find((r) => r.id === e.id);
          if (!row) continue;
          if (typeof e.flight === "string" && e.flight) row.flight = e.flight;
          if (typeof e.outcome === "string") {
            const outcome = normOutcome(e.outcome);
            if (outcome !== row.outcome) {
              row.outcome = outcome;
              fl.fan.settledAt = now;
              // A held send that failed, or a launch that settled unknown, has no planet: it is no longer held for one.
              if (row.held && (outcome === "not-landed" || (outcome === "unknown" && !row.flight))) {
                row.familiar = row.held = false;
              }
            }
          }
        }
        return;
      }
      if (!named) return;
      const list = items.filter((e) => e && typeof e === "object" && typeof e.id === "string").slice(0, 32);
      lead = max(DISPATCH_FORM, Number.isFinite(lead) ? lead : 0);
      fl.fan = {
        t0: now, lead, settledAt: now, leftAt: null, born: false,
        rows: list.map((e, k) => ({
          id: e.id, name: String(e.name || "A thread"), outcome: normOutcome(e.outcome),
          flight: typeof e.flight === "string" && e.flight ? e.flight : null, begin: lead + k * DISPATCH_STAGGER,
          familiar: false, held: false, thrown: false,
        })),
      };
      // Whether a row starts a thread: no planet in flight behind it (a launch, or a send that wakes a thread).
      const starts = (r) => !r.flight || !bodies.has(r.flight) || bodies.get(r.flight).finishAt !== null;
      // One wave a turn: a send after this turn's wave fired brings its planets in at their seats, with no new wave.
      fl.fan.born = !(fl.turnFire !== null && now >= fl.turnFire) && fl.fan.rows.some(starts);
      if (fl.fan.born) fl.turnFire = fl.fan.t0 + fl.fan.lead;
      if (fl.drawable) {  // A row that starts a thread shows as its planet's birth alone.
        // Rook sends the turn's whole list again as each call streams in: a send held before stays held once its
        // planet is in, so it is never thrown into its own new planet as a send.
        for (const r of fl.fan.rows) {
          if ((starts(r) || fl.heldIds.includes(r.id)) && r.outcome !== "not-landed" && r.outcome !== "unknown") {
            r.familiar = r.held = true;
            if (!fl.heldIds.includes(r.id)) fl.heldIds = [...fl.heldIds, r.id].slice(-64);
          }
        }
      }
    }

    // The genesis wave: due as the send fires while it starts a thread with the view about it.
    function wave(now) {
      const f = fl.fan;
      const fire = f && f.born && fanAtLoop(now) ? f.t0 + f.lead + WAVE_LAG : null;
      if (fl.shocks.some((s) => s > now && s !== fire)) fl.shocks = fl.shocks.filter((s) => s <= now || s === fire);
      if (fire !== null && !fl.shocks.includes(fire)) fl.shocks = [...fl.shocks.filter((s) => fire < s + SHOCK_LINK), fire];
    }

    // A send to a planet in flight: as its strand would leave, the loop throws a comet into that planet.
    function throwSends(now) {
      const f = fanAtLoop(now) && visible() ? fl.fan : null;
      for (const r of f ? f.rows : []) {
        if (r.familiar || !r.flight || now > f.t0 + r.begin) continue;
        const b = bodies.get(r.flight);
        if (!b || !b.last || b.finishAt !== null || (b.bangAt !== null && now < b.bangAt + BANG)) continue;
        r.familiar = r.thrown = true;
        const t = f.t0 + r.begin;
        if (!fl.throws.some((th) => th[0] === b.id && th[1] === t)) fl.throws.push([b.id, t]);
      }
      const due = f ? f.rows.filter((r) => r.thrown).map((r) => `${r.flight} ${f.t0 + r.begin}`) : [];
      fl.throws = fl.throws.filter((th) => th[1] <= now || due.includes(`${th[0]} ${th[1]}`));
    }

    function orbitAngle(x, y) {
      return atan2(y / fl.stage.ry, x / fl.stage.rx);
    }

    // A new body takes the middle of the widest gap between the seats in use, or the front of the orbit. When that
    // leaves two seats too close, every seat glides to an even share, keeping its order.
    function add(f, now) {
      const live = [...bodies.values()].filter((b) => b.finishAt === null);
      let seat = 0;
      if (live.length) {
        const seats = live.map((b) => ((b.seat % TAU) + TAU) % TAU).sort((a, b) => a - b);
        let best = -1;
        seats.forEach((s, k) => {
          const gap = (k + 1 < seats.length ? seats[k + 1] : seats[0] + TAU) - s;
          if (gap > best) [best, seat] = [gap, s + gap / 2];
        });
        if (best / 2 < 0.45) {
          const wrap = (a) => ((a % TAU) + TAU) % TAU;
          live.sort((a, b) => wrap(a.seat - seat) - wrap(b.seat - seat)).forEach((b, k) => {
            const goal = seat + TAU * (k + 1) / (live.length + 1);
            b.seatFrom = b.theta;
            b.seat = b.theta + wrap(goal - b.theta + PI) - PI;  // The short way round.
            b.seatAt = now;
          });
        }
      }
      const family = hueOf(f.model, f.agent);
      const b = {
        id: f.id, name: f.name, model: f.model || f.agent || "", doing: f.doing !== f.name ? f.doing : null,
        hue: family,
        look: look(f.id, family), seat, seatFrom: seat, seatAt: -Infinity, theta: seat, born: now, origin: false,
        bangAt: null, finishAt: null, askingAt: null, answeredAt: null, phase: 0, moonT: 0, rate: 1, ask: 0, liftK: 0,
        // On the line as drawn now, at the others' size.
        shrink: live.length ? live[0].shrink : 1, spread: fl.spread, nameA: 0, behind: 0, last: null, low: 0, moons: [],
      };
      for (const c of f.children) {
        b.moons.push(moon(b, c.id, now - MOON_CONDENSE));
      }
      if (f.state === "asking") b.askingAt = now;
      bodies.set(f.id, b);
      return b;
    }

    // Its new planet is born at its seat in a big bang: a point of light swells, bursts on the orbit's line and falls
    // back onto its rails. With a genesis wave it bursts as the wave meets the orbit. Its name waits until it formed.
    function bang(b, when) {
      b.seatFrom = b.theta = b.seat;
      b.seatAt = -Infinity;
      if (fl.shocks.length) when = max(when, max(...fl.shocks) + WAVE_TRAVEL - BANG_SEED);
      b.origin = true;
      b.bangAt = when;
      b.born = when + BANG - CONDENSE;
      b.nameA = 0;
      at(fl.stage, b.seat, b.spread, p3);
      fl.ripples.push([orbitAngle(p3[0], p3[1]), when + BANG_SEED]);
    }

    function born(f, now) {
      if (!visible() && !fanAtLoop(now)) return add(f, now);  // Unseen, it simply takes its seat.
      wave(now);  // Its send's wave is due before its bang is timed to it.
      const when = now + (1 - fl.outP) * DISPATCH_TRAVEL;  // Not before the view has opened and its line is whole.
      const row = fanAtLoop(now) ? fl.fan.rows.find((r) => r.flight === f.id) : null;
      const b = add(f, now);
      b.origin = true;  // Born on screen: it condenses at its own seat.
      if (row) {
        row.familiar = true;
        bang(b, when);
      } else if (fl.shocks.some((s) => now - s < SHOCK_LINK)) {  // A send just burst for it.
        bang(b, when);
      }
      return b;
    }

    function finish(b, now) {
      if (fl.hovered === b.id) fl.hovered = null;
      if (!visible()) {
        bodies.delete(b.id);
        return;
      }
      const live = b.moons.filter((m) => m.gone === null);
      live.forEach((m, k) => { m.gone = now + 0.1 * k; });
      b.finishAt = now + (live.length ? 0.5 : 0);
      if (b.last) fl.ripples.push([orbitAngle(b.last[0], b.last[1]), b.finishAt + 0.3]);
    }

    function cleanFlights(items) {
      const out = [], seen = new Set();
      const text = (v, n = 200) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
      for (const f of Array.isArray(items) ? items : []) {
        if (!f || typeof f !== "object" || !["working", "asking", "landed"].includes(f.state)) continue;
        const id = text(f.id);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const kids = [], kidIds = new Set();
        for (const c of Array.isArray(f.children) ? f.children : []) {
          const cid = c && typeof c === "object" ? text(c.id) : "";
          if (cid && !kidIds.has(cid)) {
            kidIds.add(cid);
            kids.push({ id: cid, agent: text(c.agent, 60), model: text(c.model, 60) });
          }
        }
        out.push({ id, name: text(f.name) || "A thread", agent: text(f.agent, 60), model: text(f.model, 60),
                   state: f.state, doing: text(f.doing), children: kids });
      }
      return out;
    }

    // A new list from Rook: its differences from the last one become events.
    function apply(items, now) {
      const flights = cleanFlights(items);
      if (!visible() && fanAtLoop(now) && fl.stage !== ORRERY) rebuild(ORRERY, now);  // A birth bangs on the stage it opens on.
      const shown = visible();
      for (const f of flights) {
        const b = bodies.get(f.id);
        if (f.state === "landed") {
          if (b && b.finishAt === null) finish(b, now);
          continue;
        }
        if (b && b.finishAt !== null) continue;  // Still thinning: born again once it has gone.
        if (!b) {
          born(f, now);
          continue;
        }
        b.name = f.name;
        b.model = f.model || f.agent || "";
        const family = hueOf(f.model, f.agent);
        if (b.model && family !== b.hue) {
          b.hue = family;
          b.look = look(f.id, family);
          for (const m of b.moons) m.grains = moonGrains(family, m.phase);
        }
        b.doing = f.doing !== f.name ? f.doing : null;
        if (f.state === "asking" && (b.askingAt === null || b.answeredAt !== null)) [b.askingAt, b.answeredAt] = [now, null];
        else if (f.state === "working" && b.askingAt !== null && b.answeredAt === null) b.answeredAt = shown ? now : -Infinity;
        const kids = new Set(f.children.map((c) => c.id));
        const live = new Set(b.moons.filter((m) => m.gone === null).map((m) => m.id));
        for (const cid of kids) {
          if (!live.has(cid)) {
            b.moons.push(moon(b, cid, shown ? now : now - MOON_CONDENSE));
          }
        }
        for (const m of b.moons) if (m.gone === null && !kids.has(m.id)) m.gone = shown ? now : -Infinity;
      }
      const ids = new Set(flights.map((f) => f.id));
      for (const b of [...bodies.values()]) if (!ids.has(b.id) && b.finishAt === null) finish(b, now);
      fl.known = new Map(flights.map((f) => [f.id, f]));
    }

    // The stage changed while hidden: the same flights, seated afresh, with no births.
    function rebuild(stage, now = fl.last ?? 0) {
      fl.stage = stage;
      fl.spin = fl.spinV = 0;  // A new orrery starts at rest.
      let gone = false;
      for (const b of [...bodies.values()]) {
        if (b.finishAt !== null) {
          bodies.delete(b.id);
          gone = true;
        } else {
          Object.assign(b, { origin: false, bangAt: null, nameA: 1, seatAt: -Infinity, theta: b.seat });
        }
      }
      if (gone) {  // A flight that woke while thinning takes its seat on the new stage.
        for (const f of fl.known.values()) if (f.state !== "landed" && !bodies.has(f.id)) add(f, now);
      }
      fl.throws = [];
      fl.beams = [];
      fl.ripples = [];
    }

    function pulse(id, way, now) {
      const b = bodies.get(String(id || ""));
      if (way !== "in" || !b || b.finishAt !== null || !b.last) return;
      const last = fl.beams.filter((bm) => bm[0] === b.id).reduce((m, bm) => max(m, bm[1]), -Infinity);
      const x = b.last[0], y = b.last[1];
      let best = 0, bd = Infinity;
      for (let k = 0; k < 64; k++) {  // The loop's point nearest the planet.
        const a = TAU * k / 64, d = (60 * sin(a) - x) ** 2 + (52 * sin(a) * cos(a) - y) ** 2;
        if (d < bd) [bd, best] = [d, a];
      }
      fl.beams.push([b.id, max(now, last + BEAM_GAP), best, BEAM_TIME]);
    }

    function pointer(onLoop, hit, now) {
      const on = onLoop || Boolean(hit);
      if (fl.hoverOn && !on) fl.hoverUntil = now + VIEW_HOVER_GRACE;
      fl.hoverOn = on;
      fl.hovered = hit && bodies.has(hit) ? hit : null;
    }

    // ---- rows ----
    let n = 0;
    // Comets keep hue + weight. Negative values select a dust pigment or a globe (16 + family + radius / 64).
    let hue = 0;
    const tint = (h) => { hue = h; };
    function put(x, y, v, z, vx, vy, w = 0, tone = -1) {
      if (n >= POOL) return;
      hues[n] = hue && tone >= 0 ? -(1 + 3 * (hue - 1) + tone) : hue && w > 0.004 ? hue + min(w, 0.999) : 0;
      const k = n * 6;
      rows[k] = x;
      rows[k + 1] = y + LOOP_Y;
      rows[k + 2] = v > 0 ? v : 0;
      rows[k + 3] = z;
      rows[k + 4] = vx * STREAK;
      rows[k + 5] = vy * STREAK;
      n += 1;
    }

    // One slot per body draws the same hemisphere as the desktop. It fades under the gathering dust.
    function globe(j, x, y, size, power, tilt, spin, seed) {
      if (!hue || j >= n) return;
      hues[j] = -(16 + hue + size / 64);
      const k = j * 6;
      rows[k] = x;
      rows[k + 1] = y + LOOP_Y;
      rows[k + 2] = power;
      rows[k + 3] = tilt;
      rows[k + 4] = spin;
      rows[k + 5] = seed;
    }

    function rippleLift(x, y, now, gain) {
      let lift = 0;
      if (!fl.ripples.length) return 0;
      const th = orbitAngle(x, y);
      for (const [a0, when] of fl.ripples) {
        const age = (now - when) / RIPPLE_TIME;
        if (age < 0 || age >= 1) continue;
        const d = abs(((th - a0 + PI) % TAU + TAU) % TAU - PI);
        const front = PI * smooth(age);
        lift += gain * RIPPLE_LIFT * smooth(age / 0.12) * (1 - age) ** 1.2 * exp(-0.5 * ((d - front) / RIPPLE_SIGMA) ** 2);
      }
      return lift;
    }

    function shockLift(now) {
      let lift = 0;
      for (const s of fl.shocks) {
        const h = now - s - WAVE_TRAVEL;
        if (h > -0.08 && h < 5 * WAVE_GLOW) lift += smooth((h + 0.08) / 0.08) * exp(-max(0, h) / WAVE_GLOW);
      }
      return lift;
    }

    // _condense, _thin and _bang on the rows from `from` to n, about (cx, cy) at r px a radius, in place.
    function condense(from, orders, cx, cy, r, t, length) {
      if (t >= length) return;
      for (let j = 0; from + j < n; j++) {
        const k = (from + j) * 6;
        if (hues[from + j] < -16) {
          rows[k + 2] *= smooth((t / length - 0.48) / 0.52);
          continue;
        }
        const q = (t - 0.4 * length * orders(j)) / (0.6 * length);
        if (q >= 1) continue;
        if (q <= 0) { rows[k + 2] = 0; continue; }
        const e = easeOut(q), ang = 2.39996 * j, f = (j * 0.618034) % 1;
        const tx = rows[k] - cx, ty = rows[k + 1] - LOOP_Y - cy, rt = hypot(tx, ty);
        const a0 = rt > 1e-6 ? atan2(ty, tx) : ang;
        const rs = min(3 * r, max(rt + 0.25 * r, r * (1.35 + 1.65 * f)));
        const sa = a0 - 0.5 + 0.25 * (f - 0.5);
        const a = sa + (a0 - sa) * e, rr = rs + (rt - rs) * e;
        rows[k] = cx + rr * cos(a);
        rows[k + 1] = cy + rr * sin(a) + LOOP_Y;
        rows[k + 2] *= (0.12 + 0.88 * e) * smooth(q / 0.25);
        rows[k + 3] *= e;
      }
    }

    function thin(from, orders, cx, cy, r, t, length) {
      if (t <= 0) return;
      for (let j = 0; from + j < n; j++) {
        const k = (from + j) * 6;
        if (hues[from + j] < -16) {
          rows[k + 2] *= 1 - smooth(t / (0.5 * length));
          continue;
        }
        const q = (t - 0.4 * length * (1 - orders(j))) / (0.6 * length);
        if (q <= 0) continue;
        const e = smooth(q), f = (j * 0.618034) % 1;
        const tx = rows[k] - cx, ty = rows[k + 1] - LOOP_Y - cy, rt = hypot(tx, ty);
        const a = atan2(ty, tx) + 0.3 * e, rr = min(max(rt, 3 * r), rt + r * (0.2 + 0.5 * f) * e);
        rows[k] = cx + rr * cos(a);
        rows[k + 1] = cy + rr * sin(a) + LOOP_Y;
        rows[k + 2] *= 1 - e;
        rows[k + 3] *= 1 - e;
      }
    }

    function bangRows(from, orders, cx, cy, r, t) {
      if (t >= BANG) return;
      const seed = smooth(t / BANG_SEED);
      let e = t - BANG_SEED;
      e = e <= 0 ? 0 : 1 - (1 - min(1, e / BANG_OUT)) ** 3;
      for (let j = 0; from + j < n; j++) {
        const k = (from + j) * 6;
        if (hues[from + j] < -16) {
          rows[k + 2] *= smooth((t / BANG - 0.55) / 0.45);
          continue;
        }
        const ang = 2.39996 * j, f = (j * 0.618034) % 1;
        const tx = rows[k] - cx, ty = rows[k + 1] - LOOP_Y - cy, rt = hypot(tx, ty);
        const a = (rt > 1e-6 ? atan2(ty, tx) : ang) + 0.4 * (f - 0.5);
        const r0 = r * 0.16 * (0.35 + 0.65 * f) * (0.25 + 0.75 * seed);
        const rr = r0 + (r * (BANG_REACH[0] + (BANG_REACH[1] - BANG_REACH[0]) * f) - r0) * e;
        let x = cx + rr * cos(a), y = cy + rr * sin(a);
        let v = BANG_LIGHT * (0.1 + 0.22 * seed * seed + e * exp(-(t - BANG_SEED) / 0.35)) * (0.75 + 0.25 * f);
        const g = smoother((t - BANG_SEED - 0.4 * BANG_OUT - BANG_SPREAD * (0.75 * orders(j) + 0.25 * f)) / BANG_IN);
        const end = rows[k + 2];
        if (g > 0) {
          const turn = 0.5 * (1 - g), px = cx + tx * cos(turn) - ty * sin(turn), py = cy + tx * sin(turn) + ty * cos(turn);
          x += (px - x) * g;
          y += (py - y) * g;
          v = end <= 0 ? v * (1 - g) : v + (end - v) * g;
        }
        rows[k] = x;
        rows[k + 1] = y + LOOP_Y;
        rows[k + 2] = v * (t < 0.1 ? smooth(t / 0.1) : 1);
        rows[k + 3] *= g;
      }
    }

    // One planet's grains at its place: its lit limb, its spinning face and bands, its rings, and its moons.
    function planet(b, now, x, y, z, size, light) {
      const lk = b.look, ph = b.phase + lk.phase, ct = cos(lk.tilt), st = sin(lk.tilt);
      const cp = cos(ph), sp = sin(ph), co = cos(lk.open), so = sin(lk.open);
      const depth = 0.45 * z;
      tint(fl.planetColors ? b.hue : 0);
      const first = n;
      for (let j = 0; j < lk.n; j++) {
        let gx, gy, gz = 0, v;
        const kind = lk.kind[j], a = lk.pa[j], w = lk.pb[j];
        if (kind === 0 || kind === 2) {
          gx = a;
          gy = w;
          v = lit(gx * KEY[0] + gy * KEY[1], NIGHT_FLOOR) * (kind === 2 ? 0.92 : 0.72);
        } else if (kind === 1) {
          const px = a * cp + lk.pc[j] * sp;
          gz = lk.pc[j] * cp - a * sp;
          gx = px * ct - w * st;
          gy = px * st + w * ct;
          v = lit(gx * KEY[0] + gy * KEY[1] + gz * KEY[2], 0.39) * smooth(gz / 0.42);
        } else if (kind === 3) {  // A ring, open toward the viewer and rolled; the planet hides its far side.
          const ang = w + 0.3 * ph, rx = a * cos(ang), rz = a * sin(ang), ry = rz * so;
          gz = rz * co;
          gx = rx * ct - ry * st;
          gy = rx * st + ry * ct;
          v = gz < 0 && gx * gx + gy * gy < 1.05 ? 0 : lit((gx * KEY[0] + gy * KEY[1]) / a, RING_FLOOR);
        } else {  // A halo in the screen's plane, faint.
          const ang = w + 0.2 * ph;
          gx = a * cos(ang);
          gy = a * sin(ang);
          v = 0.5 * lit(gx / a * KEY[0] + gy / a * KEY[1], RING_FLOOR);
        }
        if (kind === 1 && hue) v *= lk.tone[j] === 2 ? 0.52 : 0.32;
        put(x + gx * size, y + gy * size, PLANET_GAIN * v ** SCREEN_GAMMA * light, depth + 0.3 * gz,
            0, 0, 0, lk.tone[j]);
      }
      globe(first, x, y, size, light, lk.tilt, ph, lk.phase);
      // Its moons, each on the one orbit, open to MOON_ASPECT, hidden only while behind the disc.
      for (const m of b.moons) {
        const from = n, k = m.place, radius = k < 4 ? 0.29 + 0.03 * sin(m.phase) : 0.18;
        const grow = smooth((now - m.born) / MOON_CONDENSE) * (m.gone === null ? 1 : 1 - smooth((now - m.gone) / MOON_THIN));
        const start = k < 4 ? MOON_PHASES[k] : 0.7 + 0.05 * (k - 4);
        const ang = lk.phase + TAU * (start + b.moonT / MOON_LAP);
        const px = MOON_ORBIT * cos(ang), py = MOON_ORBIT * MOON_ASPECT * sin(ang);
        const mx = px * ct - py * st, my = px * st + py * ct, mz = sqrt(1 - MOON_ASPECT ** 2) * sin(ang);
        const hidden = mz < 0 && mx * mx + my * my < (1 + radius) ** 2;
        for (const g of m.grains) {
          put(x + (mx + radius * g.x) * size, y + (my + radius * g.y) * size,
              hidden ? 0 : g.v * light * grow, depth + 0.3 * mz, 0, 0, 0, g.tone);
        }
        globe(from, x + mx * size, y + my * size, radius * size, hidden ? 0 : light * grow, lk.tilt, ph, m.phase);
        if (grow < 1) condense(from, (j) => j / 11, x + mx * size, y + my * size, radius * size, grow * MOON_CONDENSE,
                               MOON_CONDENSE);
      }
    }

    // The orrery's size as it spirals in after its send (familiars.infold_scale), 1 otherwise.
    const infoldScale = () => (fl.stage === ORRERY && fl.closing ? fl.out : 1);

    function trace(now) {
      const st = fl.stage, unfurl = st === CRESCENT;
      const grow = unfurl || (st === ORRERY && fl.closing) ? 1 : 0.25 + 0.75 * easeOut(fl.out);
      const drawn = 0.56 * easeOut(fl.out);
      const hit = fl.shocks.length ? shockLift(now) : 0;
      for (let i = 0; i < TRACE; i++) {
        const th = TAU * i / TRACE + fl.phase;
        at(st, th, fl.spread, p3);
        const x = p3[0] * grow, y = p3[1] * grow, z = p3[2];
        let v = TRACE_LIGHT * (TRACE_BACK + (1 - TRACE_BACK) * (0.5 + 0.5 * z)) * fl.traceA * whole(st, th);
        if (unfurl && fl.out < 1) {  // Unfurling: the line draws out both ways from under the loop.
          const u = abs(arcU(th) - 0.5);
          v *= smooth((drawn - u) / 0.05) * (1 + 2.5 * exp(-0.5 * ((drawn - u) / 0.025) ** 2));
        }
        for (const b of bodies.values()) {  // It parts round each planet, and round its name below it.
          if (!b.last || b.finishAt !== null) continue;
          const [bx, by, , bs] = b.last;
          let r = bs * (b.moons.some((m) => m.gone === null) ? SYSTEM : BARE) * 1.25;
          if (b.bangAt !== null) r *= 1 - 0.8 * smooth(0.6 - (now - b.bangAt));  // It runs through a seat being lit.
          v *= smooth((hypot(x - bx, y - by) - r) / (0.6 * r));
          const ny = by + b.low + NAME_GAP + 7, half = min(90, 3.4 * b.name.length);
          if (abs(y - ny) < 12 && abs(x - bx) < half + 10) v *= smooth((abs(x - bx) - half - 4) / 6);
          if (b.bangAt !== null && now - b.bangAt > -0.1 && now - b.bangAt < BANG_SEED + 1) {
            const k = now - b.bangAt, sb = smooth(k / BANG_SEED) * (1 - smooth((k - BANG_SEED) / 1));
            v *= 1 + IGNITE_LIFT * sb * exp(-0.5 * (hypot(x - bx, y - by) / IGNITE_SIGMA) ** 2);
          }
        }
        v *= (1 + rippleLift(x, y, now, TRACE_RIPPLE)) * (1 + SHOCK_LIFT * hit);
        put(x, y, v > 0 ? v ** SCREEN_GAMMA : 0, 0.45 * z, 0, 0);
      }
    }

    // The genesis waves in flight, and the orrery's opening ripple: a line of light in the orbit's own shape.
    function waves(now) {
      const st = fl.stage;
      const live = fl.shocks.filter((s) => now - s >= 0 && now - s < WAVE_TRAVEL + 0.12);
      const opening = st === ORRERY && fl.out > 0 && fl.out < 1 && !fl.closing;  // It spirals in with no ripple.
      if (!live.length && !opening) return;
      const ring = (s, light, band) => {
        for (let i = 0; i < WAVE_GRAINS; i++) {
          const th = TAU * i / WAVE_GRAINS;
          at(st, th, fl.spread, p3);
          const ox = p3[0], oy = p3[1], z = p3[2];
          at(st, th + 0.02, fl.spread, p3);
          const dx = p3[0] - ox, dy = p3[1] - oy, q = (5 + 10 * s) / (hypot(dx, dy) || 1), b = band ? i % 2 : 0;
          const k = s * (1 - 0.02 * b);
          put(k * ox, k * oy, light * (0.55 + 0.225 * (1 + z)) * (1 - 0.4 * (i % 2)), 0.45 * z, dx * q, dy * q);
        }
      };
      if (opening) {
        const k = fl.out, s = 0.25 + 0.75 * easeOut(min(1, k / 0.55));
        ring(s, WAVE_LIGHT * 0.8 * smooth(k / 0.05) * (1 - smooth((k - 0.45) / 0.15)), false);
      }
      for (const s0 of live) {
        const age = now - s0, u = min(1, age / WAVE_TRAVEL), s = WAVE_FROM + (1 - WAVE_FROM) * (1 - (1 - u) ** 1.6);
        ring(s, WAVE_LIGHT * (1 - 0.4 * u) * smooth(age / 0.06) * (1 - smooth((age - WAVE_TRAVEL + 0.04) / 0.16)), true);
      }
    }

    // A send thrown into a planet in flight: an orb and its tail from the loop's lobe, slowing into the planet.
    function throwRows(x0, y0, mx, my, x1, y1, t) {
      const atU = (u, o) => {
        const p = clamp01(u / THROW_TIME), h = 1 - (1 - p) ** 2, m = 1 - h;
        o[0] = m * m * x0 + 2 * m * h * mx + h * h * x1;
        o[1] = m * m * y0 + 2 * m * h * my + h * h * y1;
        o[2] = 2 * m * (mx - x0) + 2 * h * (x1 - mx);
        o[3] = 2 * m * (my - y0) + 2 * h * (y1 - my);
        o[4] = p;
        return o;
      };
      const o = [0, 0, 0, 0, 0];
      const gone = 1 - smooth((t / THROW_TIME - 0.82) / 0.18), swell = smooth(t / 0.1);
      atU(t, o);
      for (let j = 0; j < THROW_ORB; j++) {
        const k = j / THROW_ORB, r = 5.5 * swell * ((j * 0.618034) % 1) ** 1.6 * (1 - 0.5 * o[4]);
        const a = TAU * ((j * 0.381966) % 1) + 9 * t, q = 14 / (hypot(o[2], o[3]) || 1);
        const v = t >= 0 && t < THROW_TIME ? THROW_HEAD * swell * gone * (1 - 0.45 * k) : 0;
        put(o[0] + r * cos(a), o[1] + 0.8 * r * sin(a), v, 0.3, o[2] * q, o[3] * q);
      }
      for (let j = 0; j < THROW_TRAIL; j++) {
        const u = t - THROW_TAIL * (j + 1) / THROW_TRAIL;
        if (u <= 0 || u >= THROW_TIME) continue;
        atU(u, o);
        const f = 1 - (j + 1) / THROW_TRAIL, sway = (((j * 0.754878 + 0.31) % 1) - 0.5) * 2.2 * (1 - f);
        const d = hypot(o[2], o[3]) || 1, q = 9 / d;
        const v = 0.8 * THROW_HEAD * f ** 1.4 * smooth(u / 0.08) * gone * (1 - smooth((o[4] - 0.85) / 0.15));
        put(o[0] - o[3] / d * sway, o[1] + o[2] / d * sway, v, 0.3, o[2] * q, o[3] * q);
      }
    }

    // A thread's news on its way to Rook: a comet from the planet's limb into the loop.
    function comet(x0, y0, mx, my, x1, y1, t, flight) {
      const d = hypot(x1 - x0, y1 - y0) || 1, ux = (x1 - x0) / d, uy = (y1 - y0) / d;
      for (let j = 0; j < BEAM_GRAINS; j++) {
        const lag = BEAM_LAG * (j < BEAM_KNOT ? 0.25 * j : 0.25 * BEAM_KNOT + 0.65 * (j - BEAM_KNOT));
        const p = (t - lag) / flight;
        if (p <= 0 || p >= 1) continue;
        const h = p * p * (2.2 - 1.2 * p), m = 1 - h, tail = max(0, j - BEAM_KNOT);
        let gx = m * m * x0 + 2 * m * h * mx + h * h * x1, gy = m * m * y0 + 2 * m * h * my + h * h * y1;
        const sway = (((j * 0.754878 + 0.31) % 1) - 0.5) * (tail ? 0.35 * tail : 1.4);
        gx -= uy * sway;
        gy += ux * sway;
        let v = tail ? 0.7 * BEAM_HEAD * (1 - tail / (BEAM_GRAINS - BEAM_KNOT)) ** 1.6 : BEAM_HEAD * (1 - 0.08 * j);
        v *= smooth((t - lag) / 0.12) * (1 - smooth((p - 0.75) / 0.25));
        const tx = 2 * m * (mx - x0) + 2 * h * (x1 - mx), ty = 2 * m * (my - y0) + 2 * h * (y1 - my);
        const q = BEAM_STREAK * (1 - tail / BEAM_GRAINS) / (hypot(tx, ty) || 1);
        // Its head wears its planet's colour; its tail and its landing give it back to gold (familiars._comet).
        put(gx, gy, v, 0.3, tx * q, ty * q, 0.9 * (1 - smooth(tail / (BEAM_GRAINS - BEAM_KNOT))) * (1 - smooth((p - 0.45) / 0.5)));
      }
    }

    // fold: the view opening (k rises to 1) and closing: each planet condenses at its seat. On the crescent each forms
    // once the unfurling line has reached it, over nearly half the open; on the orrery after the wave, left to right.
    // A planet in its big bang forms by the bang: the opening only lights it.
    function fold(b, from, x, y, size, now) {
      const k = fl.out;
      if (k >= 1) return;
      if (fl.stage === ORRERY && fl.closing) {
        // Turn the seat in the orbit's own proportions. Its moons and rings narrow into the same stream.
        const p = 1 - k, release = smooth(p / 0.6), light = smooth(k / 0.59);
        const aspect = ORRERY.rx * b.spread / (ORRERY.ry * (0.6 + 0.4 * b.spread ** 2));
        const dy = y - ORRERY.cy, width = k * (1 - 0.78 * release);
        for (let j = from; j < n; j++) {
          const i = j * 6, tail = (((j - from) * 0.618033989) % 1) ** 2;
          const t = p - 1.65 * p * p * k * tail, angle = 5.8 * max(0, t - 0.14) ** 2;
          const c = cos(angle), s = sin(angle);
          rows[i] = (1 - t) * (x * c + dy * aspect * s) + width * (rows[i] - x);
          rows[i + 1] = LOOP_Y + k * ORRERY.cy + (1 - t) * (dy * c - x / aspect * s) + width * (rows[i + 1] - LOOP_Y - y);
          rows[i + 2] *= light * (1 - 0.55 * release * tail);
          if (hues[j] < -16) {
            hues[j] = Math.trunc(hues[j]) + (hues[j] % 1) * width;
            rows[i + 2] *= 1 - smooth(p / 0.32);
          }
        }
        return;
      }
      if (b.bangAt !== null && now - b.bangAt < BANG) {
        for (let j = from; j < n; j++) rows[j * 6 + 2] *= k;
        return;
      }
      const kb = fl.stage === CRESCENT ? smooth((k - 1.1 * abs(arcU(b.theta) - 0.5)) / 0.45)
        : smooth((k - 0.4 - 0.4 * (0.5 + 0.5 * x / fl.stage.rx)) / 0.2);
      const t = kb * CONDENSE;
      if (t <= 0) for (let j = from; j < n; j++) rows[j * 6 + 2] = 0;
      else condense(from, (j) => (j < b.look.n ? b.look.order[j] : 1), x, y, size, t, CONDENSE);
    }

    // The flock's step and rows while the view shows.
    function stepBodies(now, dt) {
      const lifts = fl.hovered !== null && bodies.has(fl.hovered);
      fl.hoverK += ((lifts ? 1 : 0) - fl.hoverK) * (1 - exp(-dt / 0.3));
      fl.hoverA += max(-dt / 0.25, min(dt / 0.25, (lifts ? 1 : 0) - fl.hoverA));
      const pace = 1 - fl.hoverK;  // The orbit eases to a stop under the pointer, and on again after.
      let orbit = ORBIT * pace;
      if (fl.stage === ORRERY) {  // Still while a wave runs out; on as it meets the line; faster as it draws in.
        const want = fl.shocks.some((s) => now < s + WAVE_TRAVEL) ? 0 : 1, w = 1 / SPIN_EASE;
        for (let s = 0; s < 2; s++) {
          fl.spinV += (w * w * (want - fl.spin) - 2 * w * fl.spinV) * dt / 2;
          fl.spin += fl.spinV * dt / 2;
        }
        orbit = ORRERY_SPIN * fl.spin * pace * (1 + 5 * smooth((1 - infoldScale()) / 0.5));
      }
      fl.phase += orbit * dt;
      const live = [...bodies.values()].filter((b) => b.finishAt === null);
      fl.traceA = clamp01(fl.traceA + (live.length ? dt : -dt) / 0.8);
      const asking = live.some((b) => b.askingAt !== null && b.answeredAt === null);
      fl.quiet += max(-dt / 0.6, min(dt / 0.6, (asking ? 1 : 0) - fl.quiet));
      const [shrink, spread] = countScale(live.length);
      const e = 1 - exp(-dt / 0.5);
      fl.spread += (spread - fl.spread) * e;
      for (const b of bodies.values()) {
        b.shrink += (shrink - b.shrink) * e;
        b.spread += (spread - b.spread) * e;
        const ask = b.askingAt === null ? 0 : b.answeredAt === null ? smooth((now - b.askingAt) / 0.6)
          : 1 - smooth((now - b.answeredAt) / 0.6);
        const fin = b.finishAt === null ? 0 : smooth((now - b.finishAt) / 1.2);
        b.rate = (1 - ask) * (1 - fin) * (b.bangAt === null ? 1 : smooth((now - b.bangAt - BANG + 0.5) / 0.9));
        b.ask = ask;
        b.phase += dt * b.look.rhythm * b.rate;
        b.moonT += dt * b.rate;  // Its moons hold while it asks, as its spin does.
        b.liftK += ((fl.hovered === b.id ? 1 : 0) - b.liftK) * (1 - exp(-dt / 0.22));
        b.seat += orbit * dt;
        b.seatFrom += orbit * dt;
        const gliding = now < b.seatAt + GLIDE;
        b.theta = b.seatFrom + (b.seat - b.seatFrom) * smoother((now - b.seatAt) / GLIDE);
        at(fl.stage, b.theta, b.spread, p3);
        const size = fl.stage.size * b.shrink * (1 + 0.16 * p3[2]) * b.look.size * (1 + HOVER_LIFT * b.liftK);
        b.low = (b.moons.some((m) => m.gone === null) ? SYSTEM_TALL : BARE_TALL) * size;
        b.last = [p3[0], p3[1], p3[2], size];
        // Its name waits while it condenses, and while it glides to a new seat.
        const hold = b.origin && now < b.born + CONDENSE;
        b.nameA += max(-dt / NAME_OUT, min(dt / NAME_OUT, (hold || gliding ? 0 : 1) - b.nameA));
        const behind = fl.stage === ORRERY && p3[2] < 0 && abs(p3[0]) < 90 && abs(p3[1]) < 50;
        b.behind += max(-dt / 0.5, min(dt / 0.5, (behind ? 1 : 0) - b.behind));
      }
      let gone = false;
      for (const b of [...bodies.values()]) {
        if (b.finishAt !== null && now > b.finishAt + THIN + 0.1) {
          bodies.delete(b.id);
          gone = true;
        }
        b.moons = b.moons.filter((m) => m.gone === null || now < m.gone + MOON_THIN + 0.1);
      }
      if (gone) {  // A flight that woke while thinning is born again once the old planet has gone.
        for (const f of fl.known.values()) if (f.state !== "landed" && !bodies.has(f.id)) born(f, now);
      }
      fl.throws = fl.throws.filter((th) => now < th[1] + THROW_HELD);
      fl.beams = fl.beams.filter((bm) => now < bm[1] + 1.5 * bm[3] + 0.1);
      fl.ripples = fl.ripples.filter((r) => now < r[1] + RIPPLE_TIME);
      fl.shocks = fl.shocks.filter((s) => now < s + SHOCK_LINK);
    }

    function draw(now) {
      n = 0;
      trace(now);
      const shock = fl.shocks.length ? shockLift(now) : 0;
      for (const b of bodies.values()) {
        if (!b.last) continue;
        const [x, y, z, size] = b.last;
        let light = whole(fl.stage, b.theta) * (fl.hovered && fl.hovered !== b.id ? 1 - HOVER_DIM * fl.hoverK : 1);
        light *= b.ask > 0 ? 1 + b.ask * (ASK_LOW + (ASK_HIGH - ASK_LOW) * (0.5 + 0.5 * sin(TAU * (now - b.askingAt) / ASK_BREATH)) - 1)
          : 1 - (1 - QUIET) * fl.quiet;
        light *= (1 + rippleLift(x, y, now, 1) + SHOCK_BODY * shock) * (1 - 0.6 * b.behind);
        for (const [id, t0] of fl.throws) {  // A send's light lands on it, and fades.
          const t = now - t0 - THROW_TIME;
          if (id === b.id && t > -0.1) light *= 1 + RECEIVE_LIFT * smooth((t + 0.1) / 0.1) * exp(-max(0, t) / RECEIVE_TIME);
        }
        const from = n;
        planet(b, now, x, y, z, size, light);
        const orders = (j) => (j < b.look.n ? b.look.order[j] : 1);
        if (b.bangAt !== null) {
          const t = now - b.bangAt;
          if (t < 0) for (let j = from; j < n; j++) rows[j * 6 + 2] = 0;
          else bangRows(from, orders, x, y, size, t);
        } else if (b.origin) {
          condense(from, orders, x, y, size, now - b.born, CONDENSE);
        }
        if (b.finishAt !== null) thin(from, orders, x, y, size, now - b.finishAt, THIN);
        fold(b, from, x, y, size, now);
        tint(0);
      }
      for (const [id, t0] of fl.throws) {  // Thrown from the loop's lobe on the planet's side, swinging round into it.
        const b = bodies.get(id), t = now - t0;
        if (!b || !b.last || t < 0 || t > THROW_TIME + THROW_TAIL + 0.1) continue;
        const [x, y, , size] = b.last, side = x >= 0 ? 1 : -1, sx = side * THROW_PORT, sy = 0;
        const dx = x - sx, dy = y - sy, d = hypot(dx, dy) || 1;
        const mx = sx + side * max(THROW_SWING, 0.5 * d) + 0.25 * dx, my = sy + 0.25 * dy;
        const md = hypot(x - mx, y - my) || 1;
        throwRows(sx, sy, mx, my, x - (x - mx) / md * size, y - (y - my) / md * size, t);
      }
      for (const [id, t0, a, flight] of fl.beams) {
        const b = bodies.get(id), t = now - t0;
        if (!b || !b.last || t < 0 || t > flight + BEAM_GRAINS * BEAM_LAG + 0.1) continue;
        const [x, y, , size] = b.last, lx = 60 * sin(a), ly = 52 * sin(a) * cos(a);
        const d = hypot(lx - x, ly - y) || 1, ux = (lx - x) / d, uy = (ly - y) / d;
        const bow = BEAM_BOW * (d - size) * (x * uy - y * ux > 0 ? 1 : -1);
        const x0 = x + ux * size, y0 = y + uy * size;
        tint(fl.planetColors ? b.hue : 0);  // A thread's news comes in its planet's colour.
        comet(x0, y0, (x0 + lx) / 2 - uy * bow, (y0 + ly) / 2 + ux * bow, lx, ly, t, flight);
        tint(0);
      }
      waves(now);
      if (fl.stage === ORRERY && fl.closing) {  // The line yields to the streams.
        const s = infoldScale(), light = smooth((s - 0.35) / 0.65);
        for (let j = 0; j < TRACE; j++) {
          rows[j * 6] *= s;
          rows[j * 6 + 1] = LOOP_Y + (rows[j * 6 + 1] - LOOP_Y) * s;
          rows[j * 6 + 2] *= light;
        }
      }
      if (fl.give < 1) for (let j = 0; j < n; j++) rows[j * 6 + 2] *= fl.give;
    }

    // This frame's names under their planets, and the pointed planet's detail line, faded in as the view opens. A
    // send's fan hushes the names, but a newborn shows its own for NEWBORN_NAME s once it has formed.
    function names(now) {
      labels.length = 0;
      const seen = fl.give * smooth((fl.out - 0.7) / 0.3);
      if (seen <= 0.004) return;
      const s = infoldScale();  // A newborn's name draws in with the orrery as it fades.
      for (const b of bodies.values()) {
        if (!b.last) continue;
        const [x0, y, z] = b.last, x = x0 * s;
        let a = (NAME_MID - 0.15 + 0.3 * (0.5 + 0.5 * z)) * b.nameA;
        a *= NAME_LIGHT + (1 - NAME_LIGHT) * (fl.hovered === b.id ? fl.hoverA : 0);
        a *= whole(fl.stage, b.theta) * (fl.hovered !== b.id ? 1 - HOVER_DIM * fl.hoverK : 1);
        const fresh = b.bangAt === null ? 0 : 1 - smooth((now - b.bangAt - BANG - NEWBORN_NAME) / 0.5);
        a *= max(1 - fl.fanK, fresh);
        if (fl.stage === ORRERY && fl.hovered !== b.id) a *= max(smooth((z + 0.25) / 0.4), fresh * (1 - b.behind));
        if (b.finishAt !== null) a *= 1 - smooth((now - b.finishAt) / 0.6);
        const top = (y + b.low + NAME_GAP) * s;
        if (a * seen > 0.004) {  // hue tints the name (see presence.css) while planet_colors is on.
          labels.push({ id: b.id, kind: "name", text: b.name, x, y: top + LOOP_Y, a: a * seen,
                        hue: fl.planetColors ? b.hue : 0 });
        }
        if (fl.hovered === b.id && fl.hoverA > 0.004) {
          const detail = [b.model, b.doing].filter(Boolean).join(" · ");
          if (detail) labels.push({ id: b.id, kind: "detail", text: detail, x, y: top + 16 + LOOP_Y,
                                    a: fl.hoverA * seen * (1 - fl.fanK) });
        }
      }
    }

    // The frame: the view's open and give-way, the presence's drop round a send, then the flock and its rows.
    // ctx: { resting, thinking, drawable } from the host page.
    function step(now, ctx) {
      const dt = fl.last === null ? 0 : max(0, min(0.1, now - fl.last));
      fl.last = now;
      fl.drawable = Boolean(ctx.drawable) && fl.view !== "off";
      if (fl.fan && !ctx.thinking && fl.fan.leftAt === null) fl.fan.leftAt = now;
      if (!ctx.thinking) fl.turnFire = null;  // A new turn gets its own wave.
      const hovered = fl.hoverOn || now < fl.hoverUntil;
      const fan = fanAtLoop(now);
      // After its send the orrery spirals into the presence (see draw): the presence stays down, and the orrery
      // shows, until it has gone (Scene._infold).
      const infold = !fan && fl.stage === ORRERY && fl.visible;
      const want = fan ? ORRERY : CRESCENT;
      let out = (hovered || fan || fl.view === "always") && want === fl.stage;
      let give = fl.drawable && ((ctx.resting && !fanActive(now)) || fan || infold);
      if (!bodies.size) out = give = false;  // Nothing in flight: nothing opens.
      if (!give || fan) {  // A send's orbit takes no pointer.
        fl.hoverOn = false;
        fl.hoverUntil = -Infinity;
        fl.hovered = null;
      }
      fl.outP = out ? min(1, fl.outP + dt / DISPATCH_TRAVEL)
        : max(0, fl.outP - dt / (fl.stage === ORRERY ? INFOLD : DISPATCH_OUT));
      fl.giveP = give ? min(1, fl.giveP + dt / REST_IN) : max(0, fl.giveP - dt / REST_OUT);
      fl.out = smooth(fl.outP);
      fl.give = smooth(fl.giveP);
      // Closing, until it has closed or opened again: an orrery that opens again as it spirals in comes back out.
      fl.closing = fl.out > 0 && (!out || (fl.closing && fl.out < 1));
      fl.fanK += ((fan || (fl.stage === ORRERY && fl.closing) ? 1 : 0) - fl.fanK) * (1 - exp(-dt / 0.25));
      // The presence drops for a send's orrery on the grains' own mean spring (FlightsState._ride), and rises after.
      const w = 8.75 * 1.08;
      for (let s = 0; s < 4; s++) {
        const h = dt / 4;
        fl.dropVel += (w * w * ((fan || infold ? DROP : 0) - fl.drop) - 1.18 * w * fl.dropVel) * h;
        fl.drop += fl.dropVel * h;
      }
      if (abs(fl.drop) < 0.01 && abs(fl.dropVel) < 0.01 && !fan && !infold) fl.drop = fl.dropVel = 0;
      wave(now);
      throwSends(now);
      if (want !== fl.stage && !visible()) rebuild(want, now);
      fl.visible = visible();
      frame.offsetY = fl.drop;
      if (!fl.visible) {
        let gone = false;
        for (const b of [...bodies.values()]) {
          if (b.finishAt !== null) { bodies.delete(b.id); gone = true; }  // Arrives at once.
        }
        if (gone) {  // A flight that woke while thinning stays seated when the view opens again.
          for (const f of fl.known.values()) if (f.state !== "landed" && !bodies.has(f.id)) add(f, now);
        }
        labels.length = 0;
        frame.count = 0;
        return frame;
      }
      stepBodies(now, dt);
      draw(now);
      names(now);
      frame.count = n;
      return frame;
    }

    // Each planet's box the pointer may rest on, about the loop's centre, while its names show: [id, x, y, w, h].
    function boxes() {
      if (!fl.visible || fl.out < 0.5 || fl.fanK > 0.5) return [];
      const out = [];
      for (const b of bodies.values()) {
        if (!b.last || b.finishAt !== null) continue;
        const [x, y, , size] = b.last, r = BARE * size;
        out.push([b.id, x - r, y - r + LOOP_Y, 2 * r, 2 * r]);
      }
      return out;
    }

    // The room the page needs below its top and across, past the resting window: the orrery under a dropped presence.
    function room() {
      const orrery = fl.fan !== null && fl.drawable || (fl.stage === ORRERY && fl.visible) || fl.drop > 1;
      return {
        minWidth: fl.view === "off" ? 0 : 2 * (CRESCENT.rx + 30 + 68),
        below: orrery ? DROP + ORRERY.cy + ORRERY.ry + ORRERY.size * SYSTEM_TALL + NAME_GAP + 34 : 0,
      };
    }

    return {
      apply, send, pulse, pointer, step, boxes, room, labels,
      setView(v) {
        if (["hover", "always", "off"].includes(v)) fl.view = v;
        if (v === "off") { bodies.clear(); fl.fan = null; }
      },
      // The planet_colors setting, true or false: every frame's rows and names read it.
      setColors(on) {
        if (typeof on === "boolean") fl.planetColors = on;
      },
      // Whether a hover on the resting loop may open the crescent: flights in flight, and room to draw them.
      hoverable: () => fl.view !== "off" && fl.drawable && [...bodies.values()].some((b) => b.finishAt === null),
      info: () => ({
        stage: fl.stage.name, bodies: bodies.size, out: fl.out, give: fl.give, drop: fl.drop, fan: fl.fan !== null,
        shocks: fl.shocks.length, throws: fl.throws.length, grains: n, view: fl.view,
        light: rows.subarray(0, n * 6).reduce((sum, v, k) => (k % 6 === 2 ? sum + v : sum), 0),
        held: fl.fan ? fl.fan.rows.filter((r) => r.held).length : 0,
        planets: [...bodies.values()].map((b) => ({ id: b.id, bangAt: b.bangAt, last: b.last, nameA: b.nameA })),
      }),
    };
  }

  return { create, hueOf, BANG, NEWBORN_NAME, THROW_TIME, DROP };
})();
