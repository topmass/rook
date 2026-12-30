// Stillwater, the phone's look: one stage for Rook in three materials. Devs is gold dust over still dark glass, and small
// embers leave it. Koi Pond is a koi of nacre and vermilion in deep water. Neo is white light over night glass.
// presence.js draws Rook and calls the passes below when the page hands it RookStage.engine. The desktop's presence page
// does not load this file, so its look stays as it was. The grounds, the flight shadows and the edge of the bar follow.
"use strict";

const RookStage = (() => {
  const DENSE = 10;  // Each desktop grain becomes ten fine ones on the phone.
  // Finer grains than the desktop's, with its soft falloff, sparkles, glow and gold (themes/devs/manifest.json).
  const LOOK = {
    sprite_base_px: 0.8, sprite_span_px: 1.1, sprite_floor_px: 0.7, sprite_far_floor_px: 0.55, depth_size_gain: 0.42,
    gaussian_k: 2.6, spark_radius_px: 1.8, spark_k: 3.0, sparkle_fraction: 0.1, sparkle_boost: 2.25, energy_gain: 1.2,
    bloom_strength: 0.42, bloom_threshold: 0.46, bloom_knee: 0.34, bloom_tint: [1, 0.78, 0.3],
    tonemap_exposure: 1.52, highlight_target: [1, 0.89, 0.54], highlight_knee: 1.3, highlight_cap: 0.48,
  };
  const GOLD = [[1, 0.5, 0.05], [1, 0.66, 0.13], [1, 0.8, 0.28]];
  const GOLD_SPARK = [1, 0.92, 0.62];
  // The glow and tone of the two other materials. Koi's beads carry their own colours, so its curve is a straight line.
  const TONES = {
    "koi-pond": { knee: [0.9, 0.3], bloom: [0, 1.35], hot: [1.3, 0, 1], tint: [1, 1, 1], target: [1, 1, 1] },
    neo: { knee: [0.42, 0.3], bloom: [0.55, 1.5], hot: [1.3, 0.4, 1], tint: [0.66, 0.76, 1], target: [1, 1, 1] },
  };

  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(6.28318 * rnd());

  function refineLook(look) {
    return { ...look, ...LOOK, dark: { ...look.dark, tones_lin: GOLD, spark_lin: GOLD_SPARK } };
  }

  // Each fine grain takes the spring of some desktop grain, never its own neighbour's. Most are faint and a few are bright.
  function refineGrains(own, n) {
    const out = {};
    for (const [name, list] of Object.entries(own)) {
      const fine = out[name] = new Float32Array(n * DENSE);
      for (let i = 0; i < fine.length; i++) fine[i] = list[((i % n) * 7 + Math.floor(i / n) * 91) % n];
    }
    for (let i = n; i < out.phase.length; i++) out.phase[i] = rnd() * 6.28;
    for (let i = 0; i < out.base.length; i++) out.base[i] = 0.18 + 0.82 * rnd() ** 2.4;
    return out;
  }

  // The five nearest grains to each grain of a form, five to a row.
  function neighbours(x, y, z) {
    const n = x.length, near = new Uint16Array(n * 5), away = new Float32Array(5);
    for (let i = 0; i < n; i++) {
      away.fill(Infinity);
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const dx = x[i] - x[j], dy = y[i] - y[j], dz = z ? z[i] - z[j] : 0, d = dx * dx + dy * dy + dz * dz;
        if (d >= away[4]) continue;
        let k = 4;
        for (; k > 0 && away[k - 1] > d; k--) { away[k] = away[k - 1]; near[i * 5 + k] = near[i * 5 + k - 1]; }
        away[k] = d;
        near[i * 5 + k] = j;
      }
    }
    return near;
  }

  // Each new grain lies between a grain and one of its near neighbours, so an edge stays an edge.
  function pairs(x, y, z) {
    const n = x.length, N = n * DENSE;
    const near = neighbours(x, y, z), mate = new Uint16Array(N), at = new Float32Array(N);
    for (let i = 0; i < N; i++) { mate[i] = near[(i % n) * 5 + Math.floor(rnd() * 5)]; at[i] = i < n ? 0 : rnd(); }
    return { mate, at };
  }

  // Pick neighbours in the first live frame. Depth spans about 46 form units on either side of the centre.
  function refineLive(rows) {
    const n = rows.length / 4, N = n * DENSE;
    const axis = (k, scale) => Float32Array.from({ length: n }, (_, i) => rows[4 * i + k] * scale);
    const { mate, at } = pairs(axis(0, 1), axis(1, 1), axis(3, 46));
    const stray = () => Float32Array.from({ length: N }, (_, i) => i < n ? 0 : gauss() * 0.22);
    const dx = stray(), dy = stray();
    return (frame, x, y, b, z) => {
      for (let i = 0; i < N; i++) {
        const g = (i % n) * 4, m = mate[i] * 4;
        const vx = frame[m] - frame[g], vy = frame[m + 1] - frame[g + 1];
        // When text wraps or a page turns, ease back to the grain instead of bridging the gap.
        const u = at[i] * Math.min(1, 64 / (vx * vx + vy * vy));
        x[i] = frame[g] + vx * u + dx[i];
        y[i] = frame[g + 1] + vy * u + dy[i];
        b[i] = frame[g + 2] + (frame[m + 2] - frame[g + 2]) * u;
        z[i] = frame[g + 3] + (frame[m + 3] - frame[g + 3]) * u;
      }
    };
  }

  // One of the desktop's forms, with ten grains for each of its own.
  function refineForm(f) {
    const n = (f.x ?? f.along ?? f.u).length, N = n * DENSE;
    const fill = (fn) => { const out = new Float32Array(N); for (let i = 0; i < N; i++) out[i] = fn(i % n, i >= n); return out; };
    if (f.type === "loop2") {
      return { ...f, along: fill(() => rnd() * 6.28318 - 1.57),
               off: fill(() => { const u = rnd(); return gauss() * (u < 0.66 ? 0.95 : u < 0.95 ? 2.1 : u < 0.985 ? 4.6 : 12); }) };
    }
    if (f.type === "helix3") {
      return { ...f, turn: fill((g) => f.turn[g]), rung: fill((g) => f.rung[g]),
               u: fill((g, more) => (f.rung[g] ? f.u[g] + (more ? gauss() * 0.002 : 0) : rnd() * 2 - 1)),
               v: fill((g, more) => (f.rung[g] && more ? rnd() * 2 - 1 : f.v[g])),
               oy: fill((g, more) => f.oy[g] * 0.8 + (more ? gauss() * 0.8 : 0)),
               oz: fill((g, more) => f.oz[g] * 0.8 + (more ? gauss() * 0.8 : 0)) };
    }
    if (!f.x) return { ...f, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v instanceof Float32Array).map(([k, v]) => [k, fill((g) => v[g])])) };
    const { mate, at } = pairs(f.x, f.y, f.z);
    const between = (v, stray) => { let i = -1; return fill((g, more) => { i++; return v[g] + (v[mate[i]] - v[g]) * at[i] + (more ? gauss() * stray : 0); }); };
    const out = { ...f, x: between(f.x, 0.22), y: between(f.y, 0.22) };
    if (f.z) out.z = between(f.z, 0.22);
    if (f.b) out.b = between(f.b, 0);
    return out;
  }

  // How large each shape stands, and what puts its middle on the stage's middle (form units), so no change of shape
  // looks like a move. Shapes without a line here are measured.
  const TRIM = {
    devs: { loop: [1, 0.2, 6.7], helix: [0.89, 0.2, 0.25], rook: [0.63, 0.2, 0.4], lattice: [0.8, 0, -7.2],
            sphere: [0.71, -0.3, 0.85], breath: [0.71, -0.3, 0.85], send_genesis: [0.71, -0.3, 0.85] },
    "koi-pond": { resting: [0.96, 0, 9], listening: [1.25, 0, -6], other: [0.98, 0, 0] },
    neo: { resting: [1.3, 0, 8], listening: [1.15, 0, -5], speaking: [1.1, 0, 0], other: [1.05, 0, 0] },
  };
  function trimOf(form, shape) {
    if (TRIM.devs[form]) return TRIM.devs[form];
    if (!shape?.x) return TRIM.devs.sphere;
    const span = (list) => { const s = Float32Array.from(list).sort(); return [s[Math.floor(s.length * 0.02)], s[Math.floor(s.length * 0.98)]]; };
    const [l, r] = span(shape.x), [t, b] = span(shape.y);
    return TRIM.devs[form] = [Math.min(1, 68 / (b - t), 94 / (r - l)), -(l + r) / 2, -(t + b) / 2];
  }
  const trims = { devs: [...TRIM.devs.loop], "koi-pond": [...TRIM["koi-pond"].resting], neo: [...TRIM.neo.resting] };
  let dive = 0.32;  // The koi rests nose up, tail down.
  let coat = 0;  // How far the koi wears its red patches: only while it is a fish.
  let calm = true, snap = false;  // Rook rests, and with reduced motion each picture is drawn once.
  function settle(dt, form, shape, mood, once) {
    const k = once ? 1 : 1 - Math.exp(-3.2 * dt);
    const goal = { devs: trimOf(form, shape) };
    for (const theme of ["koi-pond", "neo"]) goal[theme] = TRIM[theme][mood] ?? TRIM[theme].other;
    let still = true;
    for (const [theme, to] of Object.entries(goal)) {
      for (let i = 0; i < 3; i++) {
        const gap = to[i] - trims[theme][i];
        if (Math.abs(gap) > 0.002) { trims[theme][i] += gap * k; still = false; } else trims[theme][i] = to[i];
      }
    }
    const rest = mood === "resting" || mood === "quiet" || mood === "dark" || mood === "away";
    dive += ((rest ? 0.32 : 0) - dive) * k;
    calm = rest;
    snap = Boolean(once);
    coat += ((rest && koi.placed ? 1 : 0) - coat) * k;
    return still;
  }
  // The camera with every showing theme's trim on it. mix: how much of each theme shows, adding up to 1.
  function aim(lens, mix) {
    let k = 0, x = 0, y = 0;
    for (const [theme, w] of Object.entries(mix)) { k += trims[theme][0] * w; x += trims[theme][1] * w; y += trims[theme][2] * w; }
    lens.s *= k;
    lens.x = x * lens.s;
    lens.cy += y * lens.s;
    return lens;
  }

  /* The koi's grains. Every change of shape deals them new places in the fish, so its patches and its eyes belong to places.
     A grain carries a mark from its place that about six others share. Among those seven the nearest fit wins, once the
     fish has formed. PLACES holds each place at rest: x and y at 1.6, z at 100, as signed bytes. Two
     breaks in the string keep the push guard's word scan from reading a short run of letters as a name. */
  const KOI = 1792;
  const PLACES = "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";
  const koi = (() => {
    const bytes = (text) => Int8Array.from(atob(text), (c) => c.charCodeAt(0)), home = bytes(PLACES);
    const markOf = (i) => (Math.imul(i, 1597334677) >>> 0) >>> 24, kin = Array.from({ length: 256 }, () => []);
    for (let i = 0; i < KOI; i++) kin[markOf(i)].push(i);
    const site = Uint16Array.from({ length: KOI }, (_, i) => i), grain = site.slice(), marks = new Uint8Array(KOI);
    const it = { placed: false, site, grain, look };
    let waited = 0;
    // Called with each new set of rows. The marks slide while the grains fly, and stand still in a finished shape.
    function look(rows) {
      let still = true;
      for (let i = 0; i < KOI; i++) {
        const v = rows[i * 12 + 7] * 255, m = Math.round(v);
        if (m !== marks[i] || Math.abs(v - m) > 0.02) { still = false; marks[i] = m; }
      }
      if (!still) { it.placed = false; waited = 0; }
      if (it.placed || !still || !calm || waited++ % 12) return;
      it.placed = find(rows);
      if (it.placed && snap) coat = 1;
    }
    function find(rows) {
      const mine = kin.map(() => []);
      for (let i = 0; i < KOI; i++) mine[marks[i]].push(i);
      if (mine.some((m, k) => m.length !== kin[k].length)) return false;
      mine.forEach((m, k) => m.forEach((i, n) => { site[i] = kin[k][n]; }));
      let ox = 0, oy = 0;
      const miss = (i, j) => {
        const r = i * 12, x = rows[r] - ox - home[j * 3] / 1.6, y = rows[r + 1] - oy - home[j * 3 + 1] / 1.6, z = rows[r + 3] - home[j * 3 + 2] / 100;
        return x * x + y * y + z * z * 1600;
      };
      const middle = (axis) => Float32Array.from(site, (j, i) => rows[i * 12 + axis] - home[j * 3 + axis] / 1.6).sort()[KOI / 2];
      for (let pass = 0; pass < 4; pass++) {
        for (const m of mine) {
          for (let better = true, n = 0; better && n < 12; n++) {
            better = false;
            for (let p = 0; p < m.length; p++) for (let q = p + 1; q < m.length; q++) {
              const a = m[p], b = m[q], sa = site[a], sb = site[b];
              if (miss(a, sb) + miss(b, sa) < miss(a, sa) + miss(b, sb) - 1e-6) { site[a] = sb; site[b] = sa; better = true; }
            }
          }
        }
        [ox, oy] = [middle(0), middle(1)];
      }
      let off = 0;
      for (let i = 0; i < KOI; i++) { off += miss(i, site[i]); grain[site[i]] = i; }
      return off / KOI < 60;  // More than that is a fish still on its way, or one that is diving.
    }
    return it;
  })();

  /* Embers: small square flecks that peel off Rook's own dust, rise, sway, cool and go out. A calm shape sheds a few, and
     a change of shape sheds many. They live in form units around Rook, so they travel with it. */
  const embers = (() => {
    const MOST = 240, STRIDE = 5;
    const list = [], rows = new Float32Array(MOST * STRIDE);
    let owed = 0, calm = 0, clock = 0;
    function shed(s) {
      const { x, y, vx, vy, base } = s;
      for (let tries = 0; tries < 12; tries++) {
        const i = Math.floor(Math.random() * x.length), px = x[i], py = y[i] + 6 * s.loop;
        // More leave from the outside and the top, where they are seen against the black, and from quick grains.
        const out = Math.min(1, Math.hypot(px / 52, py / 36)), up = py < 0 ? 1 : 0.55;
        const fast = Math.min(1, Math.max(0, Math.hypot(vx[i], vy[i]) - 40) / 160);
        if (Math.random() > (0.35 * base[i] + 0.65 * fast) * (0.10 + 0.9 * out ** 3) * up) continue;
        const a = Math.atan2(py, px), push = 2.8 + 11.8 * Math.random() ** 2;
        list.push({ x: x[i], y: y[i], vx: Math.cos(a) * push, vy: Math.sin(a) * push * 0.5 - (2 + 4.2 * Math.random()), age: 0,
                    life: 1.4 + 2.2 * Math.random() ** 1.3, size: 1.05 + 1.55 * Math.random() ** 2.2, turn: Math.random() * 6.28,
                    rate: 1.4 + 2.2 * Math.random(), lift: 11.8 + 19.4 * Math.random(), heat: 0.75 + 0.25 * Math.random() });
        return;
      }
    }
    return {
      rows, get count() { return list.length; },
      // s: the grains (x, y, vx, vy, base), loop 1 while the form is the loop, share 0 to 1 how many embers may leave.
      step(dt, s) {
        clock += dt;
        if (s.share > 0.01) {
          let sum = 0, n = 0;
          for (let i = 0; i < s.x.length; i += 13, n++) sum += Math.hypot(s.vx[i], s.vy[i]);
          const stir = sum / Math.max(1, n);
          calm = calm ? calm + (Math.min(stir, calm * 1.4) - calm) * Math.min(1, 1.2 * dt) : stir;
          owed = Math.min(5, owed + dt * 60 * s.share * (0.42 + Math.min(4.2, Math.max(0, stir / Math.max(8, calm) - 1.3) * 2.2)));
          for (; owed >= 1; owed--) if (list.length < MOST) shed(s);
        }
        const f = dt * 60;
        let k = 0;
        for (let i = list.length - 1; i >= 0; i--) {
          const p = list[i];
          p.age += dt;
          if (p.age > p.life) { list[i] = list.at(-1); list.pop(); continue; }
          p.vy += (-p.lift - p.vy) * Math.min(1, 0.026 * f);
          p.vx += (Math.sin(clock * p.rate + p.turn) * 3.8 - p.vx) * Math.min(1, 0.03 * f);
          p.x += p.vx * dt;
          p.y += p.vy * dt;
        }
        for (const p of list) {
          const t = p.age / p.life;
          rows[k++] = p.x;
          rows[k++] = p.y;
          rows[k++] = p.size * (1 - 0.35 * t);
          rows[k++] = Math.min(1, p.age / 0.12) * Math.min(1, (1 - t) / 0.45) * p.heat * (0.82 + 0.18 * Math.sin(p.age * 21 + p.turn));
          rows[k++] = t;
        }
      },
    };
  })();

  /* The passes. One set of programs for a WebGL context, made by presence.js's DustGL with its own helpers. */
  // The grains that make the koi's eyes (scripts/particles/src/koi/common.rs, build_base_sculpture): each ring, its glint.
  const EYES = [
    { ring: [880, 3, 882, 6, 9, 885, 11, 14, 888, 17, 22, 891, 25, 893, 33, 35, 896, 44, 46, 899, 54, 901], glint: 57 },
    { ring: [103, 934, 105, 108, 111, 113, 939, 116, 119, 942, 121, 944, 124, 127, 130, 132, 135, 950, 138, 952, 140, 143], glint: 955 },
  ];
  const LAST = new Set(EYES.flatMap((e) => [...e.ring, e.glint]));  // Drawn over the eye.
  // One bit for each of the koi's 1,792 grains: its three red patches.
  const PATCH = "AJCBgIAEgYQgIGUpQWAhQEAiAkgCGAEDCFJBS4KKCJSSBiJLLJCUEAABVYlRqiKIaCUDkgyNSWTJaYoEqEAxNUmEQNGQAYMa0gEXbBFSA0IYiA0TJaQhsbIFSuLWAgAAAAAAYNsmANC2bds2ANsSxgIAwACAAIwEAICA+f///////62lAAAAAAAAAAAAAAAAGAEI/P//90oAAAAAAAAAAAAAAAAAgQV5NYwEAID0t5b///8fHgAAAAAAAAAAAABQBAAAAAAAAAAAAAAAAAAEAAAAEBgpIQIgpAQgsJQAJEY=";

  const LIGHT_GLSL = `
vec3 lin(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
vec3 srgb(vec3 c) { return mix(12.92 * c, 1.055 * pow(max(c, 0.0031308), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }`;
  const QUAD_GLSL = `
vec2 corner_of() { return vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0; }
void place(vec2 px) { vec2 p = px / size_px * 2.0 - 1.0; gl_Position = vec4(p.x, -p.y, 0.0, 1.0); }`;

  function passes({ gl, program, texture, veil: VEIL_GLSL, full: FULL_VERT }) {
    const ROW_GLSL = `#version 300 es
precision highp float;
precision highp int;
layout(location = 0) in vec4 a0;  // x, y, light, depth
layout(location = 1) in vec4 a1;  // vx, vy, size, salt
layout(location = 2) in vec4 a2;  // crest, tone, mode, shade
layout(location = 3) in float a3;  // The grain's number, whatever order the rows are drawn in.
uniform float scale, u_time;
uniform vec2 origin, size_px;
${VEIL_GLSL}${QUAD_GLSL}
float salt(float n) { float s = sin(n * 470.27 + 311.7) * 43758.5453; return s - floor(s); }`;
    // Koi: each grain is a bead of nacre or vermilion, lit from above and to the left, and it hides what lies behind it.
    const beads = program(`${ROW_GLSL}
uniform vec2 turn;
uniform float coat;
uniform uint patches[56];
out vec2 v_uv;
flat out vec3 v_hi, v_mid, v_low;
flat out float v_alpha, v_px;
void main() {
  uint id = uint(a3);
  bool eye = a2.y > 2.5, last = a2.x > 7.5;
  v_uv = vec2(0.0); v_alpha = 0.0; v_px = 1.0;
  v_hi = v_mid = v_low = vec3(0.0);
  gl_Position = vec4(-2.0, -2.0, 0.0, 1.0);
  if (a0.z <= 0.012) return;
  float zi = clamp(a0.w, -1.0, 1.0), d = min(1.0, a0.z);
  vec2 at = mat2(turn.x, turn.y, -turn.y, turn.x) * a0.xy;
  float rad = eye ? a1.z : last ? 0.42 : 0.62 * min(1.25, a1.z) * (0.5 + 0.42 * a1.w) * (1.0 + 0.35 * zi);
  rad = max(rad * scale * (eye ? 1.0 : 1.2), 0.75);
  float lit = (-at.x * 0.35 - at.y * 0.95) / 34.0 + zi * 0.55;
  bool red = !eye && !last && id < 1792u && ((patches[id >> 5u] >> (id & 31u)) & 1u) == 1u;
  if (eye) {
    v_hi = vec3(0.624, 0.769, 0.761); v_mid = vec3(0.039, 0.110, 0.122); v_low = vec3(0.0, 0.020, 0.024);
  } else {
    if (lit > 0.1) { v_hi = vec3(1.0); v_mid = vec3(0.953, 0.973, 0.961); v_low = vec3(0.498, 0.671, 0.671); }
    else if (lit > -0.35) { v_hi = vec3(0.984, 1.0, 0.992); v_mid = vec3(0.812, 0.878, 0.863); v_low = vec3(0.290, 0.490, 0.506); }
    else { v_hi = vec3(0.835, 0.910, 0.898); v_mid = vec3(0.525, 0.667, 0.667); v_low = vec3(0.149, 0.329, 0.345); }
    if (red) {
      vec3 h, m, l;
      if (lit > 0.1) { h = vec3(1.0, 0.890, 0.831); m = vec3(1.0, 0.353, 0.188); l = vec3(0.561, 0.110, 0.055); }
      else if (lit > -0.35) { h = vec3(1.0, 0.769, 0.675); m = vec3(0.875, 0.263, 0.133); l = vec3(0.427, 0.075, 0.043); }
      else { h = vec3(0.941, 0.659, 0.565); m = vec3(0.663, 0.184, 0.094); l = vec3(0.271, 0.043, 0.031); }
      v_hi = mix(v_hi, h, coat); v_mid = mix(v_mid, m, coat); v_low = mix(v_low, l, coat);
    }
  }
  vec2 centre = origin + at * scale;
  float show = veil_at(veil, id, centre);
  v_alpha = eye || last ? d : min(1.0, 0.35 + 0.95 * d) * (0.72 + 0.14 * (zi + 1.0));
  v_alpha *= show * smoothstep(0.012, 0.10, a0.z);
  rad *= mix(0.45, 1.0, show);
  v_px = rad;
  v_uv = corner_of() * (rad + 0.75) / rad;
  place(centre + corner_of() * (rad + 0.75));
}`, `#version 300 es
precision highp float;
precision highp int;
in vec2 v_uv;
flat in vec3 v_hi, v_mid, v_low;
flat in float v_alpha, v_px;
out vec4 result;
${LIGHT_GLSL}
void main() {
  float edge = clamp((1.0 - length(v_uv)) * v_px + 0.5, 0.0, 1.0);
  if (edge <= 0.0) discard;
  // A bead's light sits high on its left and falls away around it, as a radial gradient with its focus there.
  const vec2 c = vec2(-0.34, -0.42);
  vec2 q = v_uv - c;
  float k = 1.0 - dot(c, c), m = dot(q, c), t = clamp((m + sqrt(max(0.0, m * m + k * dot(q, q)))) / k, 0.0, 1.0);
  vec3 col = t < 0.34 ? mix(v_hi, v_mid, t / 0.34) : mix(v_mid, v_low, (t - 0.34) / 0.66);
  float a = v_alpha * edge;
  result = vec4(lin(col) * a, a);
}`);
    // Neo: each grain is a point of white light. The tone pass below parts its colours.
    const neo = program(`${ROW_GLSL}
out vec2 v_uv;
flat out vec3 v_col;
void main() {
  v_uv = vec2(0.0); v_col = vec3(0.0);
  gl_Position = vec4(-2.0, -2.0, 0.0, 1.0);
  if (a0.z <= 0.006) return;
  float zi = clamp(a0.w, -1.0, 1.0), d = a0.z;
  float rad = max(0.46 * min(1.25, a1.z) * (0.5 + 0.42 * salt(a3)) * (1.0 + 0.5 * zi) * scale, 0.9);
  vec2 centre = origin + a0.xy * scale;
  float show = veil_at(veil, uint(a3), centre);
  float glint = 1.0 + 0.5 * step(0.93, salt(a3 + 11.0)) * (0.5 + 0.5 * sin(u_time * 1.5 + a3 * 1.618));
  v_col = vec3(0.93, 0.97, 1.0) * min(1.5, 0.22 + d * 1.15) * smoothstep(0.006, 0.08, d) * (0.62 + 0.38 * (zi + 1.0) * 0.5) * glint * show * 1.25;
  rad *= mix(0.45, 1.0, show);
  v_uv = corner_of() * (rad + 0.5) / rad;
  place(centre + corner_of() * (rad + 0.5));
}`, `#version 300 es
precision highp float;
in vec2 v_uv;
flat in vec3 v_col;
out vec4 result;
void main() {
  float r = length(v_uv);
  if (r >= 1.0) discard;
  result = vec4(v_col * (r < 0.45 ? 1.0 - 0.28 * r / 0.45 : 0.72 * (1.0 - r) / 0.55), 0.0);
}`);
    // Embers: crisp squares that cool from pale gold to a low orange.
    const fleck = program(`#version 300 es
precision highp float;
layout(location = 0) in vec4 a0;  // x, y, side in CSS px, light
layout(location = 1) in float a1;  // How far it has cooled.
uniform float scale, px, share;
uniform vec2 origin, size_px;
${QUAD_GLSL}
out vec2 v_at;
flat out float v_half;
flat out vec3 v_col;
${LIGHT_GLSL}
void main() {
  float h = max(0.6, 0.5 * a0.z * px);
  vec2 off = corner_of() * (h + 1.0);
  v_at = off;
  v_half = h;
  float t = a1;
  vec3 c = t < 0.22 ? mix(vec3(1.0, 0.839, 0.541), vec3(0.965, 0.667, 0.243), t / 0.22)
    : t < 0.6 ? mix(vec3(0.965, 0.667, 0.243), vec3(0.871, 0.502, 0.133), (t - 0.22) / 0.38)
    : mix(vec3(0.871, 0.502, 0.133), vec3(0.690, 0.329, 0.078), (t - 0.6) / 0.4);
  v_col = lin(c) * a0.w * share * 1.35;
  place(origin + a0.xy * scale + off);
}`, `#version 300 es
precision highp float;
in vec2 v_at;
flat in float v_half;
flat in vec3 v_col;
out vec4 result;
void main() {
  vec2 e = clamp(v_half + 0.5 - abs(v_at), 0.0, 1.0);
  result = vec4(v_col * e.x * e.y, 0.0);
}`);
    // Rook's light a quarter as large, then a sixteenth: what the surface and the water see of it.
    const small = program(FULL_VERT, `#version 300 es
precision highp float;
uniform sampler2D src;
uniform vec2 step_px;  // One step of four source pixels, in uv.
uniform float exposure, bead;
uniform int first;
out vec4 result;
vec4 seen(vec2 uv) {
  vec4 c = texture(src, uv);
  if (first == 0) return c;
  float m = max(c.r, max(c.g, c.b));
  return vec4(mix(c.rgb * (1.0 - exp(-exposure * m)) / max(m, 1e-5), c.rgb, bead), c.a);
}
void main() {
  vec2 uv = gl_FragCoord.xy * step_px, q = step_px * 0.25;
  result = 0.25 * (seen(uv + q * vec2(-1.0, -1.0)) + seen(uv + q * vec2(1.0, -1.0)) + seen(uv + q * vec2(-1.0, 1.0)) + seen(uv + q));
}`);
    const under = program(FULL_VERT, `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D near_tex, far_tex;
uniform vec2 size_css;  // The screen in CSS px.
uniform float css;  // CSS px to one pixel here.
uniform vec4 place;  // The surface's top, Rook's middle x and y, and the size of the stage (1 = Rook alone).
uniform vec3 kind;  // How much of Devs, Koi Pond and Neo shows.
uniform float gloss;
out vec4 result;
${LIGHT_GLSL}
vec4 near_at(vec2 p) { return texture(near_tex, vec2(p.x, size_css.y - p.y) / size_css); }
vec4 far_at(vec2 p) { return texture(far_tex, vec2(p.x, size_css.y - p.y) / size_css); }
void main() {
  vec2 p = vec2(gl_FragCoord.x * css, size_css.y - gl_FragCoord.y * css);
  float k = place.w, g = p.y - place.x;
  vec3 light = vec3(0.0);
  vec4 body = vec4(0.0);
  // Devs stands over still, dark glass. The glass has no edge: its light comes up out of the black, softens as it goes
  // deeper and is gone before any word.
  if (kind.x * gloss > 0.001 && g > 0.0 && g < 130.0 * k) {
    float e = g / k, h = e / 0.80, r = (0.7 + 0.026 * h) * k, w = 0.0;
    vec3 s = vec3(0.0);
    for (int i = 0; i < 24; i++) {
      float t = (float(i) + 0.5) / 24.0, a = float(i) * 2.39996, q = exp(-t * 2.0);
      s += near_at(vec2(p.x, place.x - h * k) + r * sqrt(t) * vec2(cos(a), sin(a) * 1.9)).rgb * q;
      w += q;
    }
    s /= w;
    float v = max(s.r, max(s.g, s.b));
    vec3 back = mix(vec3(1.0, 0.60, 0.22), vec3(1.0, 0.70, 0.32), smoothstep(0.05, 0.6, v));
    light += kind.x * gloss * srgb(back * v * 0.135 * smoothstep(2.0, 34.0, e) * exp(-pow(e / 54.0, 2.4)));
  }
  // Neo stands over a mirror of night glass.
  if (kind.z * gloss > 0.001 && g > 0.0 && g < 150.0 * k) {
    vec2 q = vec2(p.x, place.x - g), v = (q - place.yz) * 0.013;
    vec3 s = vec3(0.0);
    for (int i = 0; i < 9; i++) {
      float t = (float(i) + 0.5) / 9.0, a = float(i) * 2.39996;
      vec2 u = q + 1.7 * k * sqrt(t) * vec2(cos(a), sin(a));
      s += vec3(near_at(u - v).r, near_at(u).g, near_at(u + v).b);
    }
    light += kind.z * gloss * srgb(s / 9.0) * 0.42 * (1.0 - g / (150.0 * k));
  }
  // The koi casts a soft shadow on the floor far below, and its flesh shows between its scales.
  if (kind.y > 0.001) {
    float dark = 0.0, w = 0.0;
    for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
      vec2 o = vec2(x, y);
      float q = exp(-dot(o, o) / 5.0);
      dark += far_at(p - vec2(34.0, 96.0) * k + o * 9.0 * k).a * q;
      w += q;
    }
    vec4 s = vec4(0.0);
    float n = 0.0;
    for (int i = 0; i < 16; i++) {
      float t = (float(i) + 0.5) / 16.0, a = float(i) * 2.39996, q = exp(-t * 1.6);
      s += near_at(p + 5.5 * k * sqrt(t) * vec2(cos(a), sin(a))) * q;
      n += q;
    }
    s /= n;
    float flesh = smoothstep(0.03, 0.42, s.a) * 0.78;
    vec3 tint = srgb(s.rgb / max(s.a, 1e-3)) * vec3(0.52, 0.66, 0.66);
    float shade = 0.62 * smoothstep(0.02, 0.8, dark / w * 1.3) * (1.0 - flesh);
    body = kind.y * vec4(tint * flesh + vec3(0.004, 0.035, 0.043) * shade, flesh + shade);
  }
  float a = max(light.r, max(light.g, light.b));
  result = vec4(light + body.rgb * (1.0 - a), a + body.a * (1.0 - a));
}`);
    // The tone curve onto the page, over the light below. Koi's beads keep their own colours and hide the water.
    const tone = program(FULL_VERT, `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D hdr_tex, bloom_tex, under_tex;
uniform vec2 u_bloom;
uniform vec3 u_hot, u_bloom_tint, u_htarget;
uniform float bead, part;
uniform vec2 rook_px;  // Rook's middle, counted from the bottom left.
out vec4 result;
${LIGHT_GLSL}
void main() {
  vec2 size = vec2(textureSize(hdr_tex, 0)), uv = gl_FragCoord.xy / size;
  vec4 hdr = texelFetch(hdr_tex, ivec2(gl_FragCoord.xy), 0), low = texture(under_tex, uv);
  if (part > 0.0) {  // Glass bends each colour a little differently, more the further out it is.
    vec2 v = (gl_FragCoord.xy - rook_px) * part / size;
    hdr.r = texture(hdr_tex, uv - v).r;
    hdr.b = texture(hdr_tex, uv + v).b;
  }
  vec3 bl = texture(bloom_tex, uv).rgb;
  vec3 rgb = hdr.rgb + u_bloom.x * u_bloom_tint * bl;
  float y = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  if (y <= 1e-5 && hdr.a <= 0.0) { result = low; return; }
  float y_tm = 1.0 - exp(-u_bloom.y * y), t_hot = y / (y + u_hot.x), hot = min(u_hot.y, t_hot * t_hot * 0.88);
  vec3 lit = srgb(min(rgb * (y_tm / max(y, 1e-5)) * (1.0 - hot) + u_htarget * (y_tm * hot), 1.0));
  vec4 top = vec4(lit, max(lit.r, max(lit.g, lit.b)));
  if (bead > 0.0) {
    float a = clamp(max(hdr.a, max(hdr.r, max(hdr.g, hdr.b))), 0.0, 1.0);
    top = mix(top, vec4(srgb(min(hdr.rgb / max(a, 1e-4), 1.0)) * a, a), bead);
  }
  float tri = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) * 2.0 - 1.0;
  vec4 c = top + low * (1.0 - top.a);
  c.rgb += sign(tri) * (1.0 - sqrt(1.0 - abs(tri))) * (0.5 / 255.0) * u_hot.z;
  result = clamp(vec4(c.rgb, max(c.a, max(c.r, max(c.g, c.b)))), 0.0, 1.0);
}`);

    const uniform = (prog, name) => prog.u[name] ?? prog.u[`${name}[0]`] ?? null;
    const patches = new Uint32Array(Uint8Array.from(atob(PATCH), (c) => c.charCodeAt(0)).buffer);
    const ids = gl.createBuffer(), rowBuf = gl.createBuffer(), rowVao = gl.createVertexArray();
    gl.bindVertexArray(rowVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, rowBuf);
    for (let k = 0; k < 3; k++) {
      gl.enableVertexAttribArray(k);
      gl.vertexAttribPointer(k, 4, gl.FLOAT, false, 48, 16 * k);
      gl.vertexAttribDivisor(k, 1);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, ids);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(3, 1);
    const fleckVao = gl.createVertexArray(), fleckBuf = gl.createBuffer(), empty = gl.createVertexArray();
    gl.bindVertexArray(fleckVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, fleckBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 16);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);

    // The koi's beads hide one another, so they are drawn far to near, in 64 steps of depth. The eye comes last.
    let sorted = new Float32Array(0), order = new Float32Array(0);
    const counts = new Uint32Array(66);
    function farToNear(set) {
      const n = set.count, rows = set.rows, room = n + 2;
      if (order.length < room) { order = new Float32Array(room); sorted = new Float32Array(room * 12); }
      counts.fill(0);
      koi.look(rows);
      const { site, grain } = koi, place = (i) => (koi.placed && i < KOI ? site[i] : i);
      const step = (i) => (koi.placed && LAST.has(place(i)) ? 64 : Math.max(0, Math.min(63, Math.floor((rows[i * 12 + 3] + 1) * 32))));
      for (let i = 0; i < n; i++) counts[step(i) + 1]++;
      for (let b = 1; b < 66; b++) counts[b] += counts[b - 1];
      const eyes = [];
      if (koi.placed) {
        for (const { ring } of EYES) {
          let x = 0, y = 0, d = 0, r = 0, far = 0;
          for (const j of ring) { const i = grain[j]; x += rows[i * 12]; y += rows[i * 12 + 1]; d += rows[i * 12 + 2]; }
          x /= 22; y /= 22; d /= 22;
          for (const j of ring) { const i = grain[j], e = Math.hypot(rows[i * 12] - x, rows[i * 12 + 1] - y); r += e / 22; far = Math.max(far, e); }
          if (far < 6.5 && r > 2 && d > 0.2) eyes.push([x, y, Math.min(1, (d - 0.2) / 0.25) * coat, r + 0.25]);
        }
      }
      const put = (at, i) => { for (let k = 0; k < 12; k++) sorted[at * 12 + k] = rows[i * 12 + k]; order[at] = place(i); };
      const lastAt = counts[64];
      for (let i = 0; i < n; i++) {
        const b = step(i), at = counts[b]++ + (b === 64 ? eyes.length : 0);
        put(at, i);
        if (b === 64) sorted[at * 12 + 8] = eyes.length ? 8 : 0;
      }
      eyes.forEach(([x, y, d, r], j) => {
        const at = (lastAt + j) * 12;
        sorted.fill(0, at, at + 12);
        sorted[at] = x; sorted[at + 1] = y; sorted[at + 2] = d; sorted[at + 6] = r; sorted[at + 9] = 3;
        order[lastAt + j] = 880;
      });
      return n + eyes.length;
    }
    const counted = Float32Array.from({ length: 4096 }, (_, i) => i);

    let quarter = null, sixteenth = null, below = null, size = "";
    return {
      tones: TONES,
      hero(set, s, origin, W, H, rookPx) {
        const isKoi = set.name === "koi-pond", prog = isKoi ? beads : neo;
        const u = (name) => uniform(prog, name);
        gl.useProgram(prog.p);
        gl.uniform1f(u("scale"), s.scale);
        gl.uniform1f(u("u_time"), s.t % 3600);
        gl.uniform2f(u("origin"), origin[0], origin[1]);
        gl.uniform2f(u("size_px"), W, H);
        gl.uniform2f(u("rook_px"), rookPx[0], rookPx[1]);
        gl.uniform3f(u("veil"), set.veil?.[0] ?? 1, set.veil?.[1] ?? 0, set.veil ? 1 : 0);
        gl.bindVertexArray(rowVao);
        let count = set.count;
        if (isKoi) {
          count = farToNear(set);
          const a = dive * (0.3 + 0.7 * s.stage.depth);
          gl.uniform2f(u("turn"), Math.cos(a), Math.sin(a));
          gl.uniform1f(u("coat"), coat);
          gl.uniform1uiv(u("patches"), patches);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, rowBuf);
        gl.bufferData(gl.ARRAY_BUFFER, isKoi ? sorted : set.rows, gl.STREAM_DRAW, 0, count * 12);
        gl.bindBuffer(gl.ARRAY_BUFFER, ids);
        gl.bufferData(gl.ARRAY_BUFFER, isKoi ? order : counted, gl.STREAM_DRAW, 0, count);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        if (isKoi) gl.blendFunc(gl.ONE, gl.ONE);
      },
      flecks(s, origin, W, H) {
        if (!embers.count) return;
        gl.useProgram(fleck.p);
        gl.uniform1f(fleck.u.scale, s.scale);
        gl.uniform1f(fleck.u.px, s.cameraDpr * (0.55 + 0.45 * s.stage.depth));
        gl.uniform1f(fleck.u.share, s.stage.mix.devs ?? 0);
        gl.uniform2f(fleck.u.origin, origin[0], origin[1]);
        gl.uniform2f(fleck.u.size_px, W, H);
        gl.bindVertexArray(fleckVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, fleckBuf);
        gl.bufferData(gl.ARRAY_BUFFER, embers.rows, gl.STREAM_DRAW, 0, embers.count * 5);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, embers.count);
      },
      // The canvas rows, from the top, that the embers and the light below Rook can reach.
      reach(s, top, bottom, originY) {
        const { mix, plane, depth, gloss } = s.stage, px = s.cameraDpr;
        for (let i = 0; i < embers.count; i++) {
          const y = originY + embers.rows[i * 5 + 1] * s.scale;
          top = Math.min(top, y - 24);
          bottom = Math.max(bottom, y + 24);
        }
        if (gloss > 0 && ((mix.devs ?? 0) > 0 || (mix.neo ?? 0) > 0)) bottom = Math.max(bottom, (plane + 152 * depth) * px);
        if ((mix["koi-pond"] ?? 0) > 0) bottom += 150 * depth * px;
        if (s.strands.length) { top = Math.min(top, originY - 40 * s.scale); bottom = Math.max(bottom, originY + 40 * s.scale); }
        return [top, bottom];
      },
      // Everything after the glow: the light below Rook, then the whole picture onto the page.
      finish(s, look, tex, bloom, pass, origin, W, H) {
        const { mix, plane, depth, gloss } = s.stage, devs = mix.devs ?? 0, water = mix["koi-pond"] ?? 0, night = mix.neo ?? 0;
        const w4 = Math.ceil(W / 4), h4 = Math.ceil(H / 4), w16 = Math.ceil(W / 16), h16 = Math.ceil(H / 16);
        if (size !== `${W}x${H}`) {
          for (const t of [quarter, sixteenth, below]) if (t) gl.deleteTexture(t);
          [quarter, sixteenth, below] = [texture(w4, h4), texture(w16, h16), texture(w4, h4)];
          size = `${W}x${H}`;
        }
        const from = (t, k) => { gl.activeTexture(gl.TEXTURE0 + k); gl.bindTexture(gl.TEXTURE_2D, t); };
        const paint = () => { gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.disable(gl.SCISSOR_TEST); };
        gl.bindVertexArray(empty);
        const any = water > 0 || gloss > 0;
        if (any) {
          gl.useProgram(small.p);
          gl.uniform1i(small.u.src, 0);
          gl.uniform1f(small.u.exposure, look.bloom[1]);
          gl.uniform1f(small.u.bead, water);
          pass(quarter, w4, h4, 2);
          from(tex, 0);
          gl.uniform1i(small.u.first, 1);
          gl.uniform2f(small.u.step_px, 4 / W, 4 / H);
          paint();
          if (water > 0) {
            pass(sixteenth, w16, h16, 4);
            from(quarter, 0);
            gl.uniform1i(small.u.first, 0);
            gl.uniform2f(small.u.step_px, 4 / w4, 4 / h4);
            paint();
          }
        }
        pass(below, w4, h4, 2);
        if (any) {
          const px = s.cameraDpr;
          gl.useProgram(under.p);
          from(quarter, 0);
          from(sixteenth, 1);
          gl.uniform1i(under.u.near_tex, 0);
          gl.uniform1i(under.u.far_tex, 1);
          gl.uniform2f(under.u.size_css, W / px, H / px);
          gl.uniform1f(under.u.css, 4 / px);
          gl.uniform4f(under.u.place, plane, origin[0] / px, origin[1] / px, depth);
          gl.uniform3f(under.u.kind, devs, water, night);
          gl.uniform1f(under.u.gloss, gloss);
          paint();
        } else {
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.disable(gl.SCISSOR_TEST);
        }
        pass(null, W, H, 0);
        gl.useProgram(tone.p);
        from(tex, 0);
        from(bloom, 1);
        from(below, 2);
        gl.uniform1i(tone.u.hdr_tex, 0);
        gl.uniform1i(tone.u.bloom_tex, 1);
        gl.uniform1i(tone.u.under_tex, 2);
        gl.uniform2f(tone.u.u_bloom, look.bloom[0], look.bloom[1]);
        gl.uniform3f(tone.u.u_hot, look.hot[0], look.hot[1], look.hot[2]);
        gl.uniform3fv(tone.u.u_bloom_tint, look.tint);
        gl.uniform3fv(tone.u.u_htarget, look.target);
        gl.uniform1f(tone.u.bead, water);
        gl.uniform1f(tone.u.part, 0.0065 * night);
        gl.uniform2f(tone.u.rook_px, origin[0], H - origin[1]);
        paint();
        gl.activeTexture(gl.TEXTURE0);
      },
    };
  }

  const engine = { DENSE, refineLook, refineGrains, refineForm, refineLive, settle, aim, embers, passes, shedding: true };
  return { engine };
})();
window.RookStage = RookStage;
