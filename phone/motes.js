/* Rook's gold grains in the phone's small icons. Each .art element holds one little canvas, and its icon is a string of
 * grains that chase their places on springs, as the grains of Rook's own forms do. A tap stirs them: every grain gets a
 * push and a curl, the icon makes its own move (a moon goes round, a flap lifts), a few sparks fly, and it all settles.
 * At rest nothing runs and nothing moves: the last frame stays on the canvas.
 *
 * The light is added up in one number per pixel and one ramp turns it into colour, from ember through amber to pale
 * gold, so grains that overlap glow hotter and no icon can leave the palette. It costs well under a millisecond a frame
 * and never touches layout, paint or an image decoder.
 *
 * play(art, delay, gather), light(art, on), form(art, name) and level(art, 0 to 1). mount(root) draws the resting icons.
 */
(() => {
  "use strict";

  const { PI, sin, cos, exp, sqrt, abs, min, max, hypot, random, round, ceil } = Math;
  const TAU = PI * 2;
  const UNIT = 1.2;  // CSS pixels in one unit of the shapes below, which reach about 11 units from the middle.
  const PITCH = 1.12;  // Units between the grains of a line.
  const ROOM = 60;  // The canvas's side: the icon's box and space around it for the sparks.
  const PLAY = 0.9;  // Seconds until every move below has ended. The springs settle a little later.
  const clamp = (v, lo = 0, hi = 1) => min(hi, max(lo, v));
  const smooth = (v) => { const t = clamp(v); return t * t * (3 - 2 * t); };
  const out = (v) => 1 - (1 - clamp(v)) ** 3;  // Leaves fast and lands slowly.
  const sweep = (v) => smooth(clamp(v) ** 0.8);  // Once round: slow enough to start that every grain keeps up.
  const there = (t, rise, hold, fall) => out(t / rise) * (1 - smooth((t - rise - hold) / fall));  // Out, and back.
  const reduced = () => window.RookMotion.reduced();

  // ---- The shapes: points { x, y, w (brightness), part, u (how far along its line) } -------------------------------

  function trace(at, length, part, w = 1, closed = false) {
    const n = max(2, round(length / PITCH));
    return Array.from({ length: closed ? n : n + 1 }, (_, i) => {
      const u = i / n, [x, y] = at(u);
      return { x, y, w, part, u };
    });
  }
  const arc = (cx, cy, rx, ry, from, to, part, w) => trace((u) => {
    const a = from + (to - from) * u;
    return [cx + rx * cos(a), cy + ry * sin(a)];
  }, abs(to - from) * (rx + ry) / 2, part, w, abs(abs(to - from) - TAU) < 0.01);
  const ring = (cx, cy, r, part, w) => arc(cx, cy, r, r, -PI / 2, TAU - PI / 2, part, w);

  // A line through points, each corner rounded by r.
  function line(points, part, w, r = 0, closed = false) {
    const path = [];
    const n = points.length;
    points.forEach((p, i) => {
      if (!r || (!closed && (i === 0 || i === n - 1))) return path.push(p);
      const [a, b] = [points[(i + n - 1) % n], points[(i + 1) % n]];
      const near = (q) => { const d = hypot(q[0] - p[0], q[1] - p[1]); return [p[0] + (q[0] - p[0]) * r / d, p[1] + (q[1] - p[1]) * r / d]; };
      const [s, e] = [near(a), near(b)];
      for (let k = 0; k <= 6; k++) {
        const t = k / 6, m = 1 - t;
        path.push([m * m * s[0] + 2 * m * t * p[0] + t * t * e[0], m * m * s[1] + 2 * m * t * p[1] + t * t * e[1]]);
      }
    });
    if (closed) path.push(path[0]);
    const far = [0];
    for (let i = 1; i < path.length; i++) far.push(far[i - 1] + hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
    const length = far[far.length - 1];
    return trace((u) => {
      const d = u * length;
      let i = 1;
      while (i < far.length - 1 && far[i] < d) i++;
      const t = (d - far[i - 1]) / (far[i] - far[i - 1] || 1);
      return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t];
    }, length, part, w, closed);
  }
  const box = (x, y, w, h, r, part, light) => line([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], part, light, r, true);

  // A solid: the same outline drawn smaller and smaller inside itself, lit by where each grain sits.
  const solid = (sizes, outline, light) => sizes.flatMap(outline).map((g) => ({ ...g, w: light(g.x, g.y) }));

  const spin = (o, cx, cy, a, k = 1) => {
    const x = (o.x - cx) * k, y = (o.y - cy) * k;
    o.x = cx + x * cos(a) - y * sin(a);
    o.y = cy + x * sin(a) + y * cos(a);
  };

  // The flights icon's ring: an ellipse leaning up to the right. d is under 0 behind the planet.
  const LEAN = -0.42;
  const orbit = (a, r = 1) => {
    const x = 11 * r * cos(a), y = 3.7 * r * sin(a);
    return [x * cos(LEAN) - y * sin(LEAN), x * sin(LEAN) + y * cos(LEAN), sin(a)];
  };
  const hidden = (x, y, d) => (d < 0 && hypot(x, y) < 6.4 ? 0 : 1);
  // The PR icon's branch, from the upper right node down into the line on the left.
  const branch = (u) => {
    const m = 1 - u, p = [[6, -4.2], [6, 3.4], [2.4, 3.6], [-6, 3.6]];
    return [0, 1].map((k) => m ** 3 * p[0][k] + 3 * m * m * u * p[1][k] + 3 * m * u * u * p[2][k] + u ** 3 * p[3][k]);
  };

  const MIC = [
    ...solid([3.3, 2.2, 1.1, 0.2], (r) => box(-r, -6.6 - r, 2 * r, 5 + 2 * r, r, 0), (x, y) => 0.98 - 0.09 * (x + 3) - 0.02 * (y + 9)),
    ...arc(0, -1.4, 6.4, 6.4, PI * 0.96, PI * 0.04, 1, 0.8),
    ...line([[0, 5.6], [0, 9]], 2, 0.8), ...line([[-3.4, 9.4], [3.4, 9.4]], 2, 0.8),
  ];

  // Each icon: its grains, and where a grain goes t seconds into a play. o starts as the grain at rest and is changed in
  // place. o.w may pass 1: that grain flares.
  const ICONS = {
    photo: {
      points: [
        ...line([[-3.6, -7.2], [-10, -7.2], [-10, 7.4], [10, 7.4], [10, -7.2], [3.6, -7.2], [2.4, -9.4], [-2.4, -9.4]], 0, 0.8, 2, true),
        ...ring(0, 0.2, 4.6, 1, 1), ...ring(0, 0.2, 1.5, 2, 0.75), { x: 7, y: -4.2, w: 1, part: 3, u: 0 },
      ],
      move(o, t) {  // The iris closes and opens, and the flash goes.
        const k = there(t, 0.16, 0.03, 0.4);
        if (o.part === 1) spin(o, 0, 0.2, 2.2 * out(t / 0.6) * k, 1 - 0.58 * k);
        else if (o.part === 2) o.w *= 1 + k;
        else if (o.part === 3) o.w += 5 * there(t - 0.12, 0.05, 0.03, 0.3);
      },
    },
    type: {
      points: [
        ...box(-9, -9, 18, 18, 4.6, 0, 0.72),
        ...line([[-4.6, -4.2], [4.6, -4.2]], 1, 1.1), ...line([[0, -3.1], [0, 5.2]], 1, 1.1),
      ],
      move(o, t) {  // The key goes down and comes back up.
        const k = there(t, 0.1, 0.02, 0.26);
        o.y += (o.part ? 2.6 : 1.5 * (1 - o.y / 12)) * k;
        if (o.part) { o.x *= 1 - 0.14 * k; o.w *= 1 + 0.7 * k; }
      },
    },
    themes: {
      points: [0, 1, 2].flatMap((i) => {
        const a = -PI / 2 + i * TAU / 3;
        return arc(4.5 * cos(a), 0.9 + 4.5 * sin(a), 5.5, 5.5, a, a + TAU, i, 0.86);
      }),
      trade: 3,
      move(o, t) {  // Three pools of colour change places.
        spin(o, 0, 0.9, sweep(t / 0.7) * TAU / 3, 1 + 0.12 * there(t, 0.2, 0, 0.4));
      },
    },
    command: {
      points: [
        ...ring(0, 0, 9.6, 0, 0.78), ...arc(0, 0, 5.2, 5.2, PI * 0.05, PI * 1.45, 1, 0.55),
        ...line([[0, 0], [5.4, -5.4]], 2, 1.1), { x: 0, y: 0, w: 1.2, part: 3, u: 0 },
      ],
      move(o, t) {  // The hand sweeps once round and lights the dial as it passes.
        const at = -PI / 4 + TAU * sweep(t / 0.85);
        if (o.part === 2) return spin(o, 0, 0, at + PI / 4);
        const a = Math.atan2(o.y, o.x);
        const behind = (((at - a) % TAU) + TAU) % TAU;
        if (o.part < 2) o.w += 1.3 * exp(-behind * 2.6) * (1 - smooth((t - 0.5) / 0.35));
      },
    },
    flights: {
      points: [
        ...solid([5.3, 4.2, 3.1, 2, 0.9], (r) => ring(0, 0, r, 0), (x, y) => clamp(0.6 - 0.085 * (x + y), 0.1, 1.15)),
        ...Array.from({ length: 46 }, (_, i) => {
          const a = i / 46 * TAU, [x, y, d] = orbit(a);
          return { x, y, w: (0.72 + 0.2 * d) * hidden(x, y, d), part: 1, u: i / 46 };
        }),
        ...ring(...orbit(0.5).slice(0, 2), 1.1, 2, 1.1), { x: orbit(0.5)[0], y: orbit(0.5)[1], w: 1.3, part: 2, u: 0 },
      ],
      move(o, t) {  // The moon goes once round, behind the planet and back in front.
        const turn = TAU * sweep(t / 0.85);
        if (o.part === 0) return;
        if (o.part === 1) {
          const [x, y, d] = orbit(o.u * TAU);
          const near = cos(o.u * TAU - 0.5 - turn);
          o.w = (0.72 + 0.2 * d + 1.1 * max(0, near) ** 12 * (1 - smooth((t - 0.5) / 0.35))) * hidden(x, y, d);
          return;
        }
        const [hx, hy] = orbit(0.5), [x, y, d] = orbit(0.5 + turn);
        o.x += x - hx;
        o.y += y - hy;
        o.w *= hidden(x, y, d) * (1 + 0.25 * d);
      },
    },
    mailbox: {
      points: [
        ...box(-10, -7, 20, 14.4, 2.4, 0, 0.8), ...line([[-9, -5.8], [0, 1.6], [9, -5.8]], 1, 1.05, 1.2),
      ],
      move(o, t) {  // The flap lifts over and falls shut.
        if (o.part !== 1) return;
        const k = there(t, 0.24, 0.1, 0.36), y = -5.8;
        o.y = y + (o.y - y) * (1 - 1.72 * k);
        o.w *= 1 + 0.6 * k;
      },
    },
    prs: {
      points: [
        ...ring(-6, -7, 2.5, 0, 0.9), ...ring(6, -7, 2.5, 1, 0.9), ...ring(-6, 7.4, 2.5, 2, 1),
        ...line([[-6, -3.6], [-6, 4]], 3, 0.72), ...trace(branch, 17, 4, 0.72),
      ],
      move(o, t) {  // Light runs down the branch and lands in the line.
        const head = 1.25 * out(t / 0.6);
        if (o.part === 4) o.w += 1.7 * exp(-(((o.u - head) / 0.13) ** 2));
        const land = there(t - 0.26, 0.12, 0, 0.36), leave = there(t, 0.08, 0, 0.3);
        if (o.part === 2) { spin(o, -6, 7.4, 0, 1 + 0.42 * land); o.w += 0.9 * land; }
        if (o.part === 1) spin(o, 6, -7, 0, 1 - 0.3 * leave);
      },
    },
    work: {
      points: [
        ...box(-10, -5, 20, 13.2, 2.8, 0, 0.8), ...line([[-3.8, -6], [-3.8, -8.8], [3.8, -8.8], [3.8, -6]], 1, 0.95, 1.6),
        ...line([[-8.9, 1.2], [-1.8, 1.2]], 2, 0.62), ...line([[1.8, 1.2], [8.9, 1.2]], 2, 0.62),
        ...ring(0, 1.4, 1.25, 3, 1.15),
      ],
      move(o, t) {  // Picked up by its handle: the case follows a moment later, and the clasp glints.
        const k = there(t, 0.14, 0.02, 0.3), late = there(t - 0.05, 0.16, 0, 0.32);
        if (o.part === 1) o.y -= 3 * k;
        else o.y -= 1.7 * late * (1 - o.y / 14);
        if (o.part === 3) o.w += 1.8 * there(t - 0.1, 0.06, 0, 0.36);
      },
    },
    talk: {
      points: MIC,
      move(o, t) {  // A sound spreads from the microphone through its cradle.
        const r = hypot(o.x, o.y + 4), front = 22 * out(t / 0.6);
        const k = exp(-(((r - front) / 2.6) ** 2)) * (1 - smooth((t - 0.3) / 0.4));
        o.x += o.x / (r + 1) * 2.4 * k;
        o.w += 1.1 * k;
      },
    },
  };

  // Talk's other faces: a stop square while Rook speaks, and a wave that follows the voice while Rook listens.
  const FORMS = {
    stop: solid([5.4, 4.2, 3, 1.8, 0.6], (r) => box(-r, -r, 2 * r, 2 * r, r * 0.45, 0), (x, y) => 0.8 - 0.03 * (x + y)),
    wave: Array.from({ length: 150 }, (_, i) => ({ x: 0, y: 0, w: 1, part: i % 3, u: Math.floor(i / 3) / 50 })),
  };
  const WAVE = { x: -11, half: 34 };  // Units: left of the send arrow.
  function wave(o, s) {
    const u = (o.u + s.flow * [0.11, 0.075, 0.05][o.part]) % 1;
    const ends = sin(PI * u) ** 0.8;
    const loud = [1, 0.62, 0.34][o.part], v = s.level;
    const at = TAU * u;
    const swing = sin(at * 1.6 - s.flow * 5.2 + o.part * 1.7) * 0.62 + sin(at * 3.1 - s.flow * 8.3 + o.part * 2.3) * 0.38;
    o.x = WAVE.x + (u - 0.5) * WAVE.half * 1.5;
    o.y = swing * ends * (1.1 + 12 * v) * loud * (o.part === 1 ? -1 : 1);
    o.w = ends * (0.5 + 0.5 * loud) * (0.75 + 0.7 * v);
    return u;
  }

  // ---- The light: a ramp from ember to pale gold, by how much light a pixel holds ----------------------------------

  const RAMP = (() => {
    const stops = [[0, 146, 74, 18], [0.2, 186, 112, 34], [0.42, 226, 160, 66], [0.64, 248, 199, 108], [0.84, 255, 230, 166], [1, 255, 247, 224]];
    const table = new Uint32Array(1024), bytes = new Uint8Array(table.buffer);
    for (let i = 1; i < 1024; i++) {
      const v = i / 1023;
      const k = stops.findIndex((s) => s[0] >= v), a = stops[k - 1], b = stops[k], t = (v - a[0]) / (b[0] - a[0]);
      for (let c = 0; c < 3; c++) bytes[i * 4 + c] = a[c + 1] + (b[c + 1] - a[c + 1]) * t;
      bytes[i * 4 + 3] = 255 * (1 - (1 - v) ** 2.1);
    }
    return table;
  })();
  const HOLD = 4;  // Light past this is as hot as the ramp gets.
  const CURVE = Uint16Array.from({ length: 2048 }, (_, i) => round(1023 * (1 - exp(-1.05 * i / 2047 * HOLD))));

  // ---- One icon's grains -------------------------------------------------------------------------------------------

  const icons = new WeakMap();
  const active = new Set();

  function mote(art) {
    if (icons.has(art)) return icons.get(art);
    const icon = ICONS[art.dataset.art];
    const wide = art.dataset.art === "talk";
    const zoom = (art.offsetWidth || 44) / 44;
    const [W, H] = wide ? [152, ROOM] : [ROOM * zoom, ROOM * zoom];
    const dpr = min(3, window.devicePixelRatio || 1);
    const canvas = document.createElement("canvas");
    canvas.width = round(W * dpr);
    canvas.height = round(H * dpr);
    canvas.style.inlineSize = `${W}px`;
    canvas.style.blockSize = `${H}px`;
    art.replaceChildren(canvas);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const image = ctx.createImageData(canvas.width, canvas.height);
    const n = wide ? max(icon.points.length, FORMS.wave.length, FORMS.stop.length) : icon.points.length;
    const s = {
      art, ctx, image, icon, n, wide, px: UNIT * zoom * dpr, dpr: dpr * sqrt(zoom), light: new Float32Array(canvas.width * canvas.height),
      out: new Uint32Array(image.data.buffer), points: icon.points, form: "", sparks: [], traded: true,
      at: Infinity, clock: 0, from: 0, glow: wide ? 1 : 0, lit: wide ? 1 : 0, heat: 0, level: 0, flow: 0, wrapped: new Float32Array(n),
      x: new Float32Array(n), y: new Float32Array(n), vx: new Float32Array(n), vy: new Float32Array(n), a: new Float32Array(n),
      wait: new Float32Array(n), hold: new Float32Array(n), omega: new Float32Array(n), size: new Float32Array(n), bright: new Float32Array(n), curl: new Float32Array(n),
    };
    // The grains' own differences, from the same spread as the grains of Rook's forms.
    for (let i = 0; i < n; i++) {
      const r = (k) => { const v = sin((i + 1) * k) * 43758.5453; return v - Math.floor(v); };
      s.wait[i] = 0.055 * r(12.9898) ** 1.6;
      s.omega[i] = 21 + 9 * r(78.233);
      s.size[i] = 0.92 + 0.2 * r(37.719);
      s.bright[i] = r(93.989) < 0.12 ? 1.75 : 0.74 + 0.42 * r(26.651);
      s.curl[i] = 2 * r(61.13) - 1;
    }
    icons.set(art, s);
    rest(s);
    draw(s);
    return s;
  }

  // Where grain i belongs now. One spare object is reused for every grain.
  const spot = { x: 0, y: 0, w: 0, part: 0, u: 0 };
  function place(s, i, t) {
    const p = s.points[i];
    if (!p) {  // This form needs fewer grains: the rest wait unlit inside it.
      const q = s.points[i % s.points.length];
      spot.x = q.x; spot.y = q.y; spot.w = 0;
      return spot;
    }
    spot.x = p.x; spot.y = p.y; spot.w = p.w; spot.part = p.part; spot.u = p.u;
    if (s.form === "wave") {
      const u = wave(spot, s);
      if (u < s.wrapped[i]) { s.x[i] = spot.x; s.y[i] = spot.y; s.vx[i] = s.vy[i] = 0; }  // Off one end, on at the other.
      s.wrapped[i] = u;
    } else if (!s.form && (s.icon.trade ? !s.traded : t - s.wait[i] < PLAY)) s.icon.move(spot, max(0, t - s.wait[i]));
    return spot;
  }

  function rest(s) {
    for (let i = 0; i < s.n; i++) {
      const o = place(s, i, Infinity);
      s.x[i] = o.x; s.y[i] = o.y; s.a[i] = o.w; s.vx[i] = s.vy[i] = s.hold[i] = 0;
    }
    s.sparks.length = 0;
    s.heat = 0;
    s.glow = s.lit;
  }

  // The Themes rings end in each other's places. The grains then take the names of the places they landed in, so the
  // icon is at rest and no grain flies home. Once traded, no grain may move again: a gather never turns the rings.
  function trade(s) {
    s.traded = true;
    const by = s.n / s.icon.trade;
    for (const list of [s.x, s.y, s.vx, s.vy, s.a, s.hold, s.size, s.bright, s.curl, s.omega, s.wait]) {
      const old = list.slice();
      for (let i = 0; i < s.n; i++) list[(i + by) % s.n] = old[i];
    }
  }

  function step(s, dt) {
    s.clock += dt;
    s.flow += dt * (reduced() ? 0 : 0.55 + 0.75 * s.level);
    s.glow += (s.lit - s.glow) * (1 - exp(-dt * (s.lit > s.glow ? 14 : 6)));
    s.heat *= exp(-dt * 3.6);
    const t = s.clock - s.from;
    if (!s.traded && t > PLAY) trade(s);
    let stir = 0;
    const steps = ceil(dt * 240), h = dt / steps, fade = 1 - exp(-dt * 16);
    for (let i = 0; i < s.n; i++) {
      if (s.hold[i] > 0) { s.hold[i] -= dt; stir = 9; continue; }
      const o = place(s, i, t);
      const k = s.omega[i] ** 2, c = 1.12 * s.omega[i];  // Under critical, so each grain runs a little past its place.
      let x = s.x[i], y = s.y[i], vx = s.vx[i], vy = s.vy[i];
      for (let q = 0; q < steps; q++) {
        // Off its place, a grain is also turned a little to the side: the curl of Rook's grains in flight.
        const dx = o.x - x, dy = o.y - y, side = 5 * s.curl[i];
        vx += (k * dx - c * vx - side * vy) * h;
        vy += (k * dy - c * vy + side * vx) * h;
        x += vx * h;
        y += vy * h;
      }
      stir = max(stir, abs(vx) + abs(vy), 20 * (abs(o.x - x) + abs(o.y - y)));
      s.x[i] = x; s.y[i] = y; s.vx[i] = vx; s.vy[i] = vy;
      s.a[i] += (o.w - s.a[i]) * (o.w > s.a[i] ? min(1, fade * 1.9) : fade);
    }
    for (const p of s.sparks) {
      p.age += dt;
      const drag = exp(-dt * 3.4), a = p.turn * dt;
      [p.vx, p.vy] = [(p.vx * cos(a) - p.vy * sin(a)) * drag, (p.vx * sin(a) + p.vy * cos(a)) * drag - 5 * dt];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    s.sparks = s.sparks.filter((p) => p.age < p.life);
    return s.form === "wave" || t < PLAY || s.sparks.length > 0 || stir > 0.5 || s.heat > 0.01 || abs(s.lit - s.glow) > 0.004;
  }

  // ---- Drawing: each grain adds a small soft dot, and the bright ones a wide faint glow ----------------------------

  const wx = new Float32Array(96), wy = new Float32Array(96);
  function dot(s, x, y, sigma, w) {
    const W = s.image.width, H = s.image.height, light = s.light;
    const reach = sigma * 2.6, k = -0.5 / (sigma * sigma);
    const x0 = max(0, ceil(x - reach)), x1 = min(W - 1, Math.floor(x + reach));
    const y0 = max(0, ceil(y - reach)), y1 = min(H - 1, Math.floor(y + reach));
    if (x0 > x1 || y0 > y1) return;
    for (let i = x0; i <= x1; i++) wx[i - x0] = exp(k * (i - x) * (i - x));
    for (let j = y0; j <= y1; j++) wy[j - y0] = w * exp(k * (j - y) * (j - y));
    for (let j = y0; j <= y1; j++) {
      const row = j * W + x0, f = wy[j - y0];
      for (let i = 0; i <= x1 - x0; i++) light[row + i] += f * wx[i];
    }
  }

  function draw(s) {
    const { light, px, dpr } = s;
    const mx = s.image.width / 2 - 0.5, my = s.image.height / 2 - 0.5;
    const gain = 0.62 + 0.5 * s.glow + 0.75 * s.heat;
    const core = 0.5 * dpr;
    light.fill(0);
    for (let i = 0; i < s.n; i++) {
      const w = s.a[i] * s.bright[i] * gain;
      if (w < 0.01 || s.hold[i] > 0) continue;
      const x = mx + s.x[i] * px, y = my + s.y[i] * px;
      dot(s, x, y, core * s.size[i], w * 1.5);
      if (w > 1) dot(s, x, y, 2.1 * dpr, min(0.5, 0.2 * (w - 1)));  // Only light past this blooms.
    }
    for (const p of s.sparks) {
      const left = 1 - p.age / p.life, w = left * (0.7 + 0.3 * sin(p.age * p.twinkle));
      dot(s, mx + p.x * px, my + p.y * px, core * (0.7 + 0.3 * left), 2.2 * w);
      dot(s, mx + p.x * px, my + p.y * px, 1.9 * dpr, 0.3 * w);
    }
    const shade = 2047 / HOLD;
    for (let i = 0; i < light.length; i++) s.out[i] = light[i] === 0 ? 0 : RAMP[CURVE[min(2047, (light[i] * shade) | 0)]];
    s.ctx.putImageData(s.image, 0, 0);
  }

  // ---- One clock for every icon that moves. It stops with the last of them. ----------------------------------------

  let last = 0;
  function tick(now) {
    const dt = clamp((now - last) / 1000, 0.001, 0.05);
    last = now;
    for (const s of active) {
      if (!s.art.isConnected) { active.delete(s); continue; }
      if (s.at > now) continue;
      if (!step(s, dt)) { rest(s); active.delete(s); }
      draw(s);
    }
    if (active.size) requestAnimationFrame(tick);
  }
  function run(s) {
    if (reduced() && s.form !== "wave") { rest(s); draw(s); return; }
    if (s.at === Infinity) s.at = 0;
    if (!active.size) { last = performance.now(); requestAnimationFrame(tick); }
    active.add(s);
  }

  // A push outward from the middle with a turn to one side, and sparks thrown off the brightest side.
  function stir(s, force, sparks) {
    for (let i = 0; i < s.n; i++) {
      const r = hypot(s.x[i], s.y[i]) + 2, f = force * (0.35 + random() * 0.65), c = s.curl[i] * 0.9;
      s.vx[i] += (s.x[i] - s.y[i] * c) / r * f;
      s.vy[i] += (s.y[i] + s.x[i] * c) / r * f;
    }
    for (let k = 0; k < sparks; k++) {
      const i = Math.floor(random() * s.n), a = Math.atan2(s.y[i], s.x[i]) + (random() - 0.5) * 0.9, f = 26 + 34 * random();
      if (s.a[i] < 0.2) continue;
      s.sparks.push({ x: s.x[i], y: s.y[i], vx: cos(a) * f, vy: sin(a) * f - 8, age: 0, life: 0.45 + 0.45 * random(),
                      turn: (random() - 0.5) * 7, twinkle: 18 + 16 * random() });
    }
  }

  // The icon answers a touch. gather brings the grains in from loose dust, for icons that arrive with a view.
  function play(art, delay = 0, gather = false) {
    if (!art || reduced()) return;
    const s = mote(art);
    if (s.form || (!gather && s.clock - s.from < PLAY * 0.6 && active.has(s))) return;
    if (!s.traded) trade(s);
    s.traded = !s.icon.trade || gather;
    s.at = performance.now() + delay;
    s.from = gather ? s.clock - PLAY : s.clock;  // An icon that arrives only gathers. Its own move is for a touch.
    s.heat = gather ? 0.35 : 0.8;
    if (gather) {
      s.sparks.length = 0;
      for (let i = 0; i < s.n; i++) {
        const a = random() * TAU, r = 8 + 9 * sqrt(random());
        s.x[i] = r * cos(a);
        s.y[i] = 5 + r * sin(a) * 0.8;
        s.vx[i] = -sin(a) * 46;
        s.vy[i] = cos(a) * 46;
        s.a[i] = 0;
        s.hold[i] = 0.11 * random();
      }
      draw(s);
    } else stir(s, 58, 9);
    run(s);
  }

  function light(art, on) {
    if (!art) return;
    const s = mote(art);
    if (s.lit === Number(on)) return;
    s.lit = Number(on);
    run(s);
  }

  // The same grains leave one shape and gather in the next. "" is the icon itself.
  function form(art, name) {
    if (!art) return;
    const s = mote(art);
    if (s.form === name) return;
    s.form = name;
    s.points = name ? FORMS[name] : s.icon.points;
    s.wrapped.fill(0);
    s.from = s.clock - PLAY;
    s.heat = 0.5;
    if (!reduced()) stir(s, 90, 7);
    run(s);
  }

  const level = (art, value) => { const s = icons.get(art); if (s) s.level = clamp(value); };
  const mount = (root = document) => { for (const art of root.querySelectorAll(".art")) mote(art); };

  window.RookMotes = { play, light, form, level, mount, moving: () => active.size };
})();
