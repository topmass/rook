// Rook's presence: the desktop's gold dust on a canvas, in the desktop's own forms (phone/forms.json, made by
// phone/forms.py from desktop/overlay.py and desktop/devs_pack.py). The motion follows the overlay's Scene: each grain
// on its own spring with its own delay, a slight curl in flight, a shimmer, and a few grains slipping loose once a form
// has settled. It draws as the desktop's Devs look does, in WebGL 2 (see DustGL below), and as plain squares on a 2D
// canvas where WebGL 2 is missing. On the phone, the resting loop slows down and then holds still.
"use strict";

const RookPresence = (() => {
  const REST_FPS = 20;
  const REST_FLOW_SECONDS = 45;  // After this long at rest with nothing new, the loop holds still until something happens.
  const REST_Y = -6;  // The resting loop's height in the canvas, a little above the working forms' centre.
  // The overlay's form switch (desktop/overlay.py, Scene._move): each grain's target eases from the old form to the new
  // over SWITCH_FLY s after its delay, straying up to SWITCH_SCATTER px on its own way, and grains slip loose only
  // LOOSE_SETTLE s after the last flight has ended. The springs are 1.08 times stiffer with 1.18 w damping.
  const SWITCH_FLY = 0.35;
  const SWITCH_SCATTER = 9.0;
  const LOOSE_SETTLE = 0.45;
  const STIFF = 1.08;
  const DAMP = 1.18;
  // The checks' quiet presence: the 2D canvas at one pixel to a form unit and ten frames a second, so a headless check
  // tests the page's logic without rendering the dust in software. Only a browser driven over DevTools can turn it
  // on, by defining window.rookCheckPresence before the page's scripts run (phone/check.py does). The app never sets
  // it, the server serves the same files, and the content-security policy runs no script but the app's own.
  const QUIET = window.rookCheckPresence === "quiet";
  const QUIET_FPS = 10;
  const KIND_FORMS = { sending: "breath", launching: "send_genesis", game: "sword3_a", speaking: "sphere" };
  // The tool each other kind of activity stands for. Its form is the desktop's own for that tool (forms.json
  // activities, from overlay.py ACTIVITY_FORMS). Rook's exact activity, when the page has it, is its own key there.
  const activities = { reading: "Read", searching: "WebSearch", running: "Bash", editing: "Edit",
                       waiting: "background", showing: "media", drawing: "screenshot", timing: "timer", tool: "Skill" };
  const turns = {};  // Each rotation's appearances, as the desktop's FORM_ROTATIONS counts them.

  let data = null;
  let devs = null;
  // The phone flies the grains itself. Desktop sketches land by 2 s and the four rows finish at 2.6 s.
  const SETTLED_AGE = 3;
  let thinking = [];
  let N = 0;
  let canvas = null;
  let ctx = null;
  let dust = null;  // The WebGL renderer, or null on the 2D canvas.
  let metal = null, metalForm = "loop", compact = false, lastConfig = null, onLayout = null;
  let peek = null, spatialMotion = false;
  let observer;
  let width = 0;
  let height = 0;
  let scale = 1;
  let zoom = 1;  // The presence-only view scales the canvas up; the canvas draws this much sharper to match.
  let animateAtRest = false;
  let surfaceTop = 0;
  let anchorTop = null;  // Where the form's centre sits, in CSS px from the canvas top; null for the middle.
  let layer = null;  // Extra grains drawn with the form's own (see setLayer), and how far the presence drops.
  // The page's camera (setCamera): s, Rook's scale; cy, Rook's centre from the canvas top; rx, ry, the ring. CSS px.
  let camera = null;
  // Koi Pond and Neo (RookDust below): their rows, look and veil each frame, or null while only Devs draws.
  let hero = null;
  // The phone's own look (RookStage.engine, phone/stillwater.js): finer grains, embers and the light below Rook. Null at
  // the desk, and wherever WebGL 2 is missing.
  let stage = null;
  const forms = {};
  const fine = {};  // The stage's finer copy of each form, made when it is first drawn.
  let g = null;  // Each grain's constants.
  let x, y, vx, vy, depth, loose, tx, ty, tb, ox, oy, ob, zn, tz, oz;  // z: each grain's depth, -1 far to 1 near.
  let restIdx = [];
  let allIdx = [];

  const view = {
    form: "loop", prev: "loop", formAt: -Infinity, prevAt: -Infinity, mood: "resting", kind: null, thinkingSince: null, preview: false,
    loosen: 0, pace: 1, intensity: 0.85, share: 0.035, extra: 0, level: 0, heard: new Array(32).fill(0),
    voice: 0, dim: 0, err: 0, changedAt: 0, clock: 0, last: null, timer: null, frame: null, reduce: false,
    // Rook's voice while it speaks: the newest level and when it came, the envelope, and a wave for each syllable.
    said: 0, saidAt: -Infinity, env: 0, envWas: 0, trough: 0, armed: false, waves: [],
  };
  // The desktop's speaking globe (overlay.py): each syllable sends a ring over the globe from EAR_POLE to the far side.
  const EAR_POLE = [0.26, -0.22, 0.94];
  const SPEAK_RIPPLE = 0.3;
  const WAVE_RISE = 0.1;
  const WAVE_GAP = 0.15;
  const WAVE_SECONDS = 1.1;
  const WAVE_WIDTH = 0.7;
  const WAVE_MAX = 6;
  const stats = { frames: 0, running: false, gl: false, metal: false, metalV2: false, orbitFit: false,
                  sceneV3: false, shimmer: false, gpuLabels: false };

  function decode(b64, k) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const ints = new Int16Array(bytes.buffer);
    const out = new Float32Array(ints.length);
    for (let i = 0; i < ints.length; i++) out[i] = ints[i] / k;
    return out;
  }

  function useCanvas() {
    if (QUIET) stage = null;
    const look = stage ? stage.refineLook(data.look) : data.look;
    dust = QUIET ? null : DustGL(canvas, look, stage);
    stats.gl = Boolean(dust);
    if (!dust) stage = null;
    if (!dust) {  // A canvas that once gave a WebGL context gives no 2D one: draw on a fresh one.
      const fresh = canvas.cloneNode();
      canvas.replaceWith(fresh);
      canvas = fresh;
      ctx = canvas.getContext("2d");
    }
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());  // A phone may take the chip back for a while.
    canvas.addEventListener("webglcontextrestored", () => {
      dust = DustGL(canvas, look, stage);  // A new context: its targets and the half-float check again.
      stats.gl = Boolean(dust);
      draw();
    });
  }

  async function load(target, options = {}) {
    canvas = target;
    animateAtRest = options.animateAtRest ?? false;
    anchorTop = options.anchorTop ?? null;
    stage = options.stage ?? null;
    const res = await fetch("/forms.json", { cache: "force-cache" });
    data = await res.json();
    view.reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    observer = new ResizeObserver(() => fit());
    document.addEventListener("visibilitychange", () => (document.hidden ? halt() : wake()));
    metal = !QUIET && animateAtRest && window.webkit?.messageHandlers?.rookMetalEngine;
    if (!metal) return startCanvas();
    stats.metal = stats.metalV2 = true;
    stats.running = !document.hidden;
    compact = !peek && anchorTop === 110;
    observer.observe(canvas);
    lightMode.addEventListener("change", sendTheme);
    fit();
    if (options.manifest) setManifest(options.manifest);
    sendTheme();
    sendState();
  }

  async function loadDevs() {
    try {
      if (!window.RookDustThemes) return;
      const load = window.RookNative?.fetch ?? fetch;
      const res = await load("/dust-themes.wasm", { cache: "force-cache" });
      if (res.ok) devs = (await RookDustThemes.instantiate(res)).devsTargets;
    } catch {
      // The baked forms still work without WebAssembly.
    }
  }

  function startCanvas() {
    useCanvas();
    N = data.grains;
    const gr = data.grain;
    g = {
      omega: decode(gr.omega, 1000), delay: decode(gr.delay, 1000), curl: decode(gr.curl, 1000),
      freq: decode(gr.freq, 1000), phase: decode(gr.phase, 1000), base: decode(gr.base, 1000),
      size: decode(gr.size, 1000), tone: decode(gr.tone, 1), blue: decode(gr.blue, 1000),
    };
    for (const [name, f] of Object.entries(data.forms)) {
      if (f.type === "loop2") forms[name] = { type: f.type, along: decode(f.along, 1000), off: decode(f.off, 1000) };
      else if (f.type === "halo2") forms[name] = { type: f.type, a: decode(f.a, 1000), echo: decode(f.echo, 1), off: decode(f.off, 1000) };
      else if (f.type === "loop3") forms[name] = { type: f.type, along: decode(f.along, 1000), spread: decode(f.spread, 1000), thick: decode(f.thick, 1000) };
      else if (f.type === "halo3") forms[name] = { type: f.type, kind: decode(f.kind, 1), a: decode(f.a, 1000), pa: decode(f.pa, 1000), pb: decode(f.pb, 1000) };
      else if (f.type === "helix3") forms[name] = { type: f.type, u: decode(f.u, 10000), turn: decode(f.turn, 1), rung: decode(f.rung, 1), v: decode(f.v, 1000), oy: decode(f.oy, 1000), oz: decode(f.oz, 1000) };
      else if (f.type === "spin") forms[name] = { type: "spin", spin: f.spin, fit: f.fit, x: decode(f.x, 10), y: decode(f.y, 10), z: decode(f.z, 10) };
      else forms[name] = { type: "still", x: decode(f.x, 10), y: decode(f.y, 10), b: decode(f.b, 1000) };
    }
    if (stage) {
      g = stage.refineGrains(g, N);
      N *= stage.DENSE;
    }
    loadDevs().then(warmForms);
    [x, y, vx, vy, depth, loose, tx, ty, tb, ox, oy, ob, zn, tz, oz] = Array.from({ length: 15 }, () => new Float32Array(N));
    allIdx = Array.from({ length: N }, (_, i) => i);
    restIdx = allIdx.filter((i) => i % data.restEvery === 0);
    fit();
    targets("loop", 0, tx, ty, tb, tz);
    x.set(tx);
    y.set(ty);
    depth.set(tb);
    zn.set(tz);
    view.formAt = -10;
    observer.observe(canvas);
    wake();
  }

  function formOf(name) {
    const key = forms[name] ? name : "loop";
    return stage ? fine[key] ??= stage.refineForm(forms[key]) : forms[key];
  }

  // The other forms are refined while nothing else happens, one at a time.
  function warmForms() {
    if (!stage) return;
    const later = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 60));
    const next = Object.keys(forms).find((name) => !fine[name] && !forms[name].refine);
    if (next) later(() => {
      if (!stage) return;
      const rows = devs?.(next, 0, SETTLED_AGE);
      if (rows) forms[next].refine ??= stage.refineLive(rows);
      else formOf(next);
      warmForms();
    }, { timeout: 4000 });
  }

  function fit() {
    if (metal && spatialMotion && lastConfig && stats.running) return;
    const box = canvas.getBoundingClientRect();
    // WebGL draws at most four pixels to a form unit: enough for the soft grains, and a bound on the cost.
    const backingScale = (metal && metalScale) || window.devicePixelRatio || 1;
    // The phone's camera caps the canvas at 3 device pixels, lower after slow frames (RookDust.stats().dprCap).
    const cap = camera ? dprCap : 4;
    const dpr = QUIET ? 1 : Math.min(dust || metal ? cap : 3 * zoom, backingScale * zoom);
    // The stage transform scales the whole canvas after layout.
    const companion = document.body.classList.contains("companion");
    const staged = companion || document.body.classList.contains("docked");
    surfaceTop = companion ? canvas.offsetTop : 0;
    width = staged ? canvas.offsetWidth : box.width;
    height = staged ? canvas.offsetHeight : box.height;
    if (metal) {
      const config = { cmd: "configure", width: compact ? 256 : width, height: compact ? 200 : height,
                       scale: dpr, top: compact ? 100 : peek?.surface.origin_y ?? (anchorTop ?? height / 2) - surfaceTop,
                       compact, visible: stats.running };
      if (companion && !compact) config.y = surfaceTop;
      if (peek) Object.assign(config, { x: box.left, y: box.top });
      const key = JSON.stringify(config);
      if (key === lastConfig) return;
      lastConfig = key;
      sendCommand(config);
      return;
    }
    if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr);
    if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr);
    scale = dpr;
    if (data) draw();
  }

  // Where each grain belongs in a form at time t, as the overlay's _form_targets has it.
  function targets(name, t, ox_, oy_, ob_, oz_, since = view.formAt) {
    const rows = devs?.(name, view.reduce ? 0 : t, SETTLED_AGE + (view.reduce ? 0 : t - since));
    if (rows) {
      if (stage) {
        const refine = forms[name].refine ??= stage.refineLive(rows);
        refine(rows, ox_, oy_, ob_, oz_);
      } else {
        for (let i = 0, j = 0; i < N; i++, j += 4) {
          ox_[i] = rows[j];
          oy_[i] = rows[j + 1];
          ob_[i] = rows[j + 2];
          oz_[i] = rows[j + 3];
        }
      }
      return;
    }
    // The WebGL flight layer draws the launch wave. Both sends gather into the same rotating ball.
    const sending = name === "breath" || name === "send_genesis";
    const f = formOf(sending ? "sphere" : name);
    const { sin, cos } = Math;
    oz_.fill(0);
    if (f.type === "loop2") {
      const flow = (t * 2 * Math.PI) / data.loopPeriod;
      for (let i = 0; i < N; i++) {
        const a = f.along[i] + flow;
        const sa = sin(a);
        const ca = cos(a);
        ox_[i] = 60 * sa;
        oy_[i] = REST_Y + 52 * sa * ca + f.off[i];
        ob_[i] = 0.55 + 0.225 * (ca + 1);
      }
    } else if (f.type === "halo2") {
      const heard = view.heard;
      const held = heard.reduce((s, v) => s + v, 0) / heard.length;
      const breath = sin((t * 2 * Math.PI) / 5.5);
      const spin = t * 0.12;
      const radius = 40 + 1.5 * breath + 7 * held;
      const p1 = t * 3.0;
      const p2 = t * 4.7;
      for (let i = 0; i < N; i++) {
        const th = f.a[i] + spin;
        const echo = f.echo[i] !== 0;
        const m = Math.abs((((th - Math.PI / 2) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI);
        const lv = echo ? heard[6] : heard[0];
        const wave = 0.65 * sin(12 * m + p1) + 0.35 * sin(20 * m - p2);
        const d = 16 * (lv + 0.04) * (0.4 + 0.6 * sin(th) * sin(th)) * wave;
        const r = (echo ? 31 + 4 * held : radius) + f.off[i] + d;
        ox_[i] = r * cos(th);
        oy_[i] = r * sin(th);
        ob_[i] = (echo ? 0.65 : 1.0) + 0.02 * Math.abs(d);
      }
    } else if (f.type === "loop3" || f.type === "halo3" || f.type === "helix3") {
      devsTargets(f, t, ox_, oy_, ob_, oz_);
    } else if (f.type === "spin") {
      const a = t * f.spin;
      const ca = cos(a);
      const sa = sin(a);
      const ct = cos(data.tilt);
      const st = sin(data.tilt);
      const [fit, dx, dy] = f.fit;
      const k = sending ? fit * (0.3 + 0.04 * sin(5 * t)) : fit;
      // Each wave is a ring: its angle from the pole and its strength. It fades in over its first 0.12 s and fades
      // out as it nears the far side.
      const rings = name !== "sphere" ? [] : view.waves.map(([start, loud]) => {
        const p = Math.max(0, (t - start) / WAVE_SECONDS);
        return [Math.PI * p, 0.5 * loud * smooth(p / 0.12) * cos((Math.PI / 2) * p)];
      });
      const [ex, ey, ez] = EAR_POLE;
      for (let i = 0; i < N; i++) {
        const px = f.x[i];
        const py = f.y[i];
        const pz = f.z[i];
        let x1 = px * ca + pz * sa;
        const z1 = pz * ca - px * sa;
        let y2 = py * ct - z1 * st;
        let z2 = py * st + z1 * ct;
        if (rings.length) {  // A raised cosine across each ring, so the swell has no hard edge.
          const away = Math.acos(Math.max(-1, Math.min(1, (x1 * ex + y2 * ey + z2 * ez) / 46)));
          let wave = 0;
          for (const [at, strength] of rings) {
            const u = away - at;
            if (u > -WAVE_WIDTH && u < WAVE_WIDTH) wave += strength * (1 + cos((u * Math.PI) / WAVE_WIDTH));
          }
          if (wave) {
            const swell = 1 + SPEAK_RIPPLE * wave;
            x1 *= swell;
            y2 *= swell;
            z2 = z2 * swell + 30 * wave;
          }
        }
        ox_[i] = x1 * k + dx;
        oy_[i] = y2 * k + dy;
        ob_[i] = shade(z2, 46, oz_, i);
      }
    } else {
      ox_.set(f.x);
      oy_.set(f.y);
      ob_.set(f.b);
    }
  }

  // The desktop's depth shading (devs_pack._depth_shade): far grains at 0.30, near ones up to 1.38. Writes z.
  function shade(z2, span, oz_, i) {
    const z = Math.max(-1, Math.min(1, z2 / span));
    oz_[i] = z;
    return 0.30 + 1.08 * (0.5 + 0.5 * z) ** 1.25;
  }

  // The forms the desktop rebuilt in 3D, as devs_pack.eval_targets has them: the loop, the halo with its rays, the
  // helix. Each turns in space with perspective.
  function devsTargets(f, t, ox_, oy_, ob_, oz_) {
    const { sin, cos, abs, PI } = Math;
    const heard = view.heard;
    const held = heard.reduce((s, v) => s + v, 0) / heard.length;
    const meta = data.meta[f.type === "loop3" ? "loop" : f.type === "halo3" ? "halo" : "helix"];
    let yaw;
    let pitch;
    if (f.type === "loop3") {
      yaw = meta.yaw_amp * sin(t * 0.35);
      pitch = 0.08 + meta.pitch_amp * cos(t * 0.35);
    } else if (f.type === "halo3") {
      const prec = t * meta.prec_rate;
      yaw = meta.yaw_amp * cos(prec);
      pitch = meta.pitch_amp * sin(prec);
    } else {
      yaw = meta.yaw_base + 0.10 * sin(t * 0.28);
      pitch = meta.pitch;
    }
    const cy = cos(yaw);
    const sy = sin(yaw);
    const cp = cos(pitch);
    const sp = sin(pitch);
    const persp = meta.persp;
    const put = (i, px, py, pz, lift, span, boost) => {
      const x1 = px * cy + pz * sy;
      const z1 = pz * cy - px * sy;
      const y2 = py * cp - z1 * sp;
      const z2 = py * sp + z1 * cp;
      const p = 1 / (1 - z2 / persp);
      ox_[i] = x1 * p;
      oy_[i] = lift + y2 * p;
      ob_[i] = shade(z2, span, oz_, i) * boost;
    };
    if (f.type === "loop3") {
      const flow = (t * 2 * PI) / meta.period;
      for (let i = 0; i < N; i++) {
        const a = f.along[i] + flow;
        const sa = sin(a);
        const ca = cos(a);
        put(i, 60 * sa, 54 * sa * ca + f.spread[i], 24 * ca + f.thick[i], REST_Y, 34, 1);
      }
    } else if (f.type === "halo3") {
      const breath = sin((t * 2 * PI) / 5.5);
      const spin = t * 0.24;
      const p1 = t * 3.2;
      const p2 = t * 5.0;
      for (let i = 0; i < N; i++) {
        const a = f.a[i];
        const th = a + spin;
        const c = cos(th);
        const s = sin(th);
        const pa = f.pa[i];
        const pb = f.pb[i];
        if (f.kind[i] === 0) {  // The inner rim, which never dissolves.
          const r = 33 + 1.4 * breath + 4.5 * held + pa;
          put(i, r * c, r * s, 0, 0, 42, 1.12);
        } else if (f.kind[i] === 1) {  // Two tilted bands crossing in depth.
          const r = 41 + 1.5 * breath + 5.5 * held + pb;
          const tilt = 0.36 * pa;
          put(i, r * c, r * s * cos(tilt), r * s * sin(tilt) + 3 * heard[2] * sin(4 * th + p1), 0, 42, 1.02);
        } else {  // The rays, which reach out with the voice.
          const lv = heard[Math.round(pb) % 6];
          const wave = 0.58 + 0.42 * abs(sin(6 * a + p1) * 0.65 + cos(10 * a - p2) * 0.35);
          const r = 41.5 + 5 * held + pa * (10 + 26 * lv) * wave;
          put(i, r * c, r * s, 5 * pa * sin(3 * a + p1) * (0.4 + lv), 0, 42, (0.78 + 0.45 * lv) * (1 - 0.32 * pa));
        }
      }
    } else {
      const spin = t * meta.spin;
      const twist = 0.048 * (1 + 0.12 * held);
      for (let i = 0; i < N; i++) {
        const u = f.u[i];
        const px = 68 * u;
        const lv = helixLevel(heard, abs(u) * 8);
        const r = 22.5 * (1 - 0.28 * u ** 4) * (1 + 0.36 * lv * (0.45 + 0.55 * (1 - u * u)));
        const ph = twist * px + spin + (f.turn[i] ? PI : 0);
        const s = sin(ph);
        const c = cos(ph);
        if (f.rung[i]) put(i, px, f.v[i] * r * s, f.v[i] * r * c, 0, 28, 0.68 + 0.34 * lv);
        else put(i, px, r * s + f.oy[i], r * c + f.oz[i], 0, 28, 1.04 + 0.28 * lv);
      }
    }
  }

  function helixLevel(heard, at) {
    const k = Math.floor(at);
    return camera ? heard[k] + (heard[k + 1] - heard[k]) * (at - k) : heard[k];
  }

  // The helix's two glowing strands, as devs_pack.eval_helix_strands has them: per strand, (x, y, z, brightness,
  // level, fade) at 64 points. They fade while the grains fly to another form.
  function helixStrands(t) {
    const fade = Math.max(0, Math.min(1, 1 - view.loosen));
    if (view.form !== "helix" || fade <= 0.01) return [];
    const { sin, cos, abs, PI } = Math;
    const meta = data.meta.helix;
    const heard = view.heard;
    const held = heard.reduce((s, v) => s + v, 0) / heard.length;
    const spin = t * meta.spin;
    const yaw = meta.yaw_base + 0.10 * sin(t * 0.28);
    const cy = cos(yaw);
    const sy = sin(yaw);
    const cp = cos(meta.pitch);
    const sp = sin(meta.pitch);
    const twist = 0.048 * (1 + 0.12 * held);
    return [0, PI].map((turn) => Array.from({ length: 64 }, (_, k) => {
      const u = -1 + (2 * k) / 63;
      const px = 68 * u;
      const lv = helixLevel(heard, abs(u) * 8);
      const r = 22.5 * (1 - 0.28 * u ** 4) * (1 + 0.36 * lv * (0.45 + 0.55 * (1 - u * u)));
      const ph = twist * px + spin + turn;
      const py = r * sin(ph);
      const pz = r * cos(ph);
      const x1 = px * cy + pz * sy;
      const z1 = pz * cy - px * sy;
      const y2 = py * cp - z1 * sp;
      const z2 = py * sp + z1 * cp;
      const p = 1 / (1 - z2 / meta.persp);
      const z = Math.max(-1, Math.min(1, z2 / 28));
      return [x1 * p, y2 * p, z, 0.30 + 1.08 * (0.5 + 0.5 * z) ** 1.25, lv, fade * Math.min(1, (1 - abs(u)) / 0.10)];
    }));
  }

  function setPicks(picks) {
    const forms = { lattice: "lattice", astrolabe: "astrolabe", spinner: "spinner2_a" };
    const names = picks?.thinking;
    thinking = (Array.isArray(names) ? names : [names]).map(name => forms[name]).filter(Boolean);
    wake();
  }

  // Which form a mood takes, as the overlay's Scene.step chooses it.
  function chooseForm(t) {
    const m = view.mood;
    if (m === "resting" || m === "quiet" || m === "dark" || m === "away") return "loop";
    if (m === "listening") return "helix";  // On the phone, listening is always the helix.
    if (m === "transcribing") return "rows";
    if (m === "speaking") return "sphere";
    if (m === "waiting") return "question";
    if (m === "error") return "sink";
    if (m === "thinking" && view.kind && view.kind !== "thinking") {
      const rotation = rotationOf(view.kind);
      if (!rotation) return KIND_FORMS[view.kind] ?? "cog2_a";
      if (rotation.includes(view.form)) return view.form;
      return rotation[((turns[rotation.join(" ")] ?? -1) + 1) % rotation.length];  // enterForm counts it.
    }
    // Plain thinking alternates the rook with each of the theme's thinking forms, as the desktop does.
    const [anchor, ...shipped] = data.thinkForms;
    const others = thinking.length ? thinking : shipped;
    if (view.preview) return others[0];  // The preview ends before the first rook turn would finish.
    if (view.thinkingSince === null) view.thinkingSince = t;
    const turn = Math.floor((t - view.thinkingSince) / data.thinkTurn);
    return turn % 2 === 0 ? anchor : others[Math.floor(turn / 2) % others.length];
  }

  function glide(dt, tau) {
    return 1 - Math.exp(-dt / tau);
  }

  function smooth(v) {
    const x = Math.max(0, Math.min(1, v));
    return x * x * (3 - 2 * x);
  }

  // A stand-in for Rook's voice when no level reaches the phone, as while the desk speaks: about four syllables a
  // second, each with its own loudness, and a short breath now and then.
  function syllables(t) {
    const s = t * 4.2 + 0.8 * Math.sin(t * 1.3);
    const ph = s % 1;
    const loud = 0.45 + 0.55 * Math.sin(Math.floor(s) * 12.9898) ** 2;
    return Math.sin(t * 0.7) < -0.85 || ph > 0.62 ? 0 : 0.6 * loud * Math.sin((Math.PI * ph) / 0.62);
  }

  // The desktop's voice envelope and syllable waves (overlay.Scene.step): the envelope rises in 0.04 s and falls in
  // 0.12 s, and a syllable starts when it rises WAVE_RISE from its last dip.
  function speech(t, dt) {
    const on = view.mood === "speaking";
    const raw = !on ? 0 : t - view.saidAt < 0.3 ? view.said : syllables(t);
    const said = Math.min(1, raw) ** 0.55;
    view.env += (said - view.env) * glide(dt, said > view.env ? 0.04 : 0.12);
    if (view.env < view.envWas && !view.armed) {
      view.armed = true;
      view.trough = view.env;
    }
    view.trough = Math.min(view.trough, view.env);
    if (view.armed && view.env - view.trough > WAVE_RISE && t - (view.waves.at(-1)?.[0] ?? -Infinity) >= WAVE_GAP) {
      view.waves = [...view.waves, [t, view.env]].slice(-WAVE_MAX);
      view.armed = false;
    }
    view.envWas = view.env;
    view.waves = view.waves.filter((w) => t - w[0] < WAVE_SECONDS);
    for (const w of view.waves) if (t - w[0] < 0.2) w[1] = Math.max(w[1], view.env);
    return said;
  }

  function step(t, dt) {
    const home = view.form === "loop";
    const m = view.mood;
    const level = view.level;
    view.heard.unshift(level);
    view.heard.pop();
    view.voice += (speech(t, dt) - view.voice) * glide(dt, 0.1);
    const goal = home ? 0.85 : m === "listening" ? 0.8 + 0.4 * level : m === "speaking" ? 0.9 + 0.3 * view.voice
      : m === "error" ? 0.45 : 0.9;
    view.intensity += (goal - view.intensity) * glide(dt, 0.25);
    const share = m === "thinking" && view.kind ? 0.09 : m === "thinking" ? 0.06 : 0.035;
    view.share += (share - view.share) * glide(dt, 0.8);
    view.dim += ((m === "away" || m === "dark" ? 1 : 0) - view.dim) * glide(dt, 0.4);
    view.err += ((m === "error" ? 1 : 0) - view.err) * glide(dt, 0.8);
    const form = chooseForm(t);
    if (!data.thinkForms.includes(form)) view.thinkingSince = null;
    if (form !== view.form) {
      enterForm(form);
      view.formAt = t;
      view.pace = 1;
      view.loosen = 1;
      loose.fill(-Infinity);
    }
    view.loosen *= Math.exp(-dt / 0.35);
    if ((form === "halo" || form === "helix" || form === "sphere") && t - view.formAt > 0.9) {
      // Once formed, the listening forms' and the speaking globe's grains answer the voice within a frame or two.
      view.pace += ((form === "sphere" ? 1.5 : 2.2) - view.pace) * glide(dt, 0.2);
    }
    const resting = view.form === "loop";
    view.extra += ((resting ? 0 : 1) - view.extra) * glide(dt, resting ? 0.35 : 0.15);
    const idx = resting && view.extra < 0.01 ? restIdx : allIdx;
    // Listening and speaking switch at once, so the voice never waits; so does the loop at a turn's end.
    const fly = m === "listening" || m === "speaking" || view.form === "loop" ? 0 : SWITCH_FLY;
    // The longest delay is 0.3 s. No grain slips loose while grains still fly, where a weak spring would leave it behind.
    if (!resting && view.loosen <= 0.05 && t >= view.formAt + 0.3 + fly + LOOSE_SETTLE) carryLoose(t, dt);

    targets(view.form, t, tx, ty, tb, tz);
    const moving = t - view.formAt < 0.3 + Math.max(fly, 0.3);
    if (moving) targets(view.prev, t, ox, oy, ob, oz, view.prevAt);
    const pace = view.pace;
    // A long step splits into steps of at most 0.034 s, shorter for stiffer springs, so the springs stay stable.
    const limit = Math.min(0.034, 0.075 / (pace * STIFF));
    const steps = dt <= limit ? 1 : Math.ceil(dt / limit);
    const h = dt / steps;
    const jitter = (35 + 900 * view.loosen) * pace * pace;
    const scatter = SWITCH_SCATTER / 0.49;  // curl is at most 0.7.
    const { sin, cos } = Math;
    for (const i of idx) {
      const since = t - view.formAt - g.delay[i];
      let gx = tx[i];
      let gy = ty[i];
      if (moving && since < fly) {
        // Eased from the old form's place to the new one's, each grain straying a little on its own way and settling
        // as it arrives. With no flight (fly 0) a grain holds the old form until its delay has passed.
        const u = since <= 0 ? 0 : 1 - (1 - since / fly) ** 3;
        const s = scatter * g.curl[i] * g.curl[i] * sin(Math.PI * u);
        gx = ox[i] + (gx - ox[i]) * u + s * cos(i * 2.39996);
        gy = oy[i] + (gy - oy[i]) * u + s * sin(i * 2.39996);
        depth[i] = ob[i] + (tb[i] - ob[i]) * u;
        zn[i] = oz[i] + (tz[i] - oz[i]) * u;
      } else {
        depth[i] = tb[i];
        zn[i] = tz[i];
      }
      const w = g.omega[i] * STIFF * (view.err ? 1 - 0.6 * view.err : 1) * pace;
      const k = w * w * (loose[i] > t ? 0.03 : 1);
      const bend = since > 0 && since < 0.5 / pace ? g.curl[i] * k * 0.5 * (1 - since * 2 * pace) : 0;
      const p = t * g.freq[i] + g.phase[i];
      const jx = jitter * sin(p);
      const jy = jitter * cos(p * 2);
      for (let s = 0; s < steps; s++) {
        const dx = gx - x[i];
        const dy = gy - y[i];
        let ax = k * dx - DAMP * w * vx[i] + jx;
        let ay = k * dy - DAMP * w * vy[i] + jy;
        if (bend) {
          ax -= bend * dy;
          ay += bend * dx;
        }
        vx[i] += ax * h;
        vy[i] += ay * h;
        x[i] += vx[i] * h;
        y[i] += vy[i] * h;
      }
    }
    return idx;
  }

  function carryLoose(t, dt) {
    view.carry = (view.carry ?? 0) + N * 0.025 * dt;
    while (view.carry >= 1) {
      view.carry -= 1;
      const i = Math.floor(Math.random() * N);
      loose[i] = t + 0.8 + Math.random() * 0.8;
      vx[i] += (Math.random() * 2 - 1) * 14;
      vy[i] += (Math.random() * 2 - 1) * 14;
    }
  }

  // Cache each planet tone for the Canvas fallback.
  // Light mode is disabled across the board; Rook renders in dark mode only.
  const lightMode = { matches: false, addEventListener() {}, removeEventListener() {} };
  const planetDust = [[], []];
  function planetColor(index, light) {
    const hue = data.look.hues[Math.floor(index / 3)];
    const rgb = light && hue.light ? hue.light[index % 3] : hue.tones_lin[index % 3];
    const top = Math.max(1, ...rgb);
    const color = rgb.map((v) => Math.round(255 * (light && hue.light ? v : (v / top) ** (1 / 2.2)))).join(",");
    return `rgb(${color})`;
  }

  function metalFailed() {
    if (!metal) return;
    const bridge = metal;
    metal = null;
    stats.metal = stats.metalV2 = false;
    stats.sceneV3 = stats.shimmer = stats.orbitFit = stats.gpuLabels = false;
    uploaded.clear();
    pending.length = 0;
    try { bridge.postMessage({ cmd: "stop" }).catch(() => {}); } catch {}
    observer.disconnect();
    lightMode.removeEventListener("change", sendTheme);
    document.getElementById("presence-form")?.prepend(canvas);
    startCanvas();
  }

  // Keep the current scene while the first layout negotiates capabilities. One JS turn publishes one revision.
  const scene = { mode: "overlay", voice: { state: "rest" }, threads: [], orrery: { want_open: false,
    crescent: false, hovered_thread_id: null }, theme: "dark", colors: "gold", rest_y: 0, form_y: 0,
    orbit_y: 0, loop_scale: 1, offset_y: 0, viewport: "auto", origin: null, orbit_fit: {} };
  let revision = 0, eventId = 0, scheduled = null;
  const pending = [];

  let names = [], labelScale = 1, metalScale = 0, labelsQueued = false;
  const uploaded = new Map();
  const inks = {
    dark: [[255, 233, 180], [186, 242, 204], [163, 194, 255], [252, 194, 153]],
    light: [[23, 32, 51], [18, 82, 46], [26, 64, 158], [117, 56, 31]],
  };

  function setLabels(next = names) {
    names = next;
    if (!stats.gpuLabels) return;
    for (const thread_id of [...uploaded.keys()]) {
      if (names.some(l => l.thread_id === thread_id)) continue;
      uploaded.delete(thread_id);
      sendCommand({ cmd: "clear_label", thread_id });
    }
    // Publish a new roster before its bitmaps. Rust discards entries outside the current roster.
    if (scheduled) {
      if (!labelsQueued) {
        labelsQueued = true;
        queueMicrotask(() => { labelsQueued = false; setLabels(); });
      }
      return;
    }
    const theme = scene.theme;
    for (const { thread_id, text, font, hue } of names) {
      const command = { cmd: "set_label", thread_id, text, font, size: 15,
                        color: inks[theme][hue], theme, scale: labelScale };
      const key = JSON.stringify(command);
      if (uploaded.get(thread_id) === key) continue;
      uploaded.set(thread_id, key);
      sendCommand(command).then(ok => {
        if (!ok && uploaded.get(thread_id) === key) uploaded.delete(thread_id);
      });
    }
  }

  function publish() {
    if (!scheduled) {
      // A direct command can flush this batch before its microtask runs. Both share the same reply.
      let sent;
      const flush = () => sent ??= sendSnapshot();
      scheduled = { flush, promise: Promise.resolve().then(flush) };
    }
    return scheduled.promise;
  }

  function sendSnapshot() {
    scheduled = null;
    const snapshot = { cmd: "snapshot", revision: ++revision, ...scene, reduced_motion: view.reduce,
                       voice: { ...scene.voice }, orrery: { ...scene.orrery } };
    delete scene.voice.level;
    delete scene.voice.rms;
    if (scene.voice.diagram) scene.voice = { keep: true };
    // Rust's atlas.retain() discards labels for threads absent from snapshot.threads; mirror that here
    // so returning threads (e.g. after Panel closes) always re-upload their bitmaps instead of disappearing.
    const live = new Set(snapshot.threads.map(t => t.id));
    for (const id of [...uploaded.keys()]) if (!live.has(id)) uploaded.delete(id);
    const sent = postCommand(snapshot);
    for (const event of pending.splice(0)) postCommand(event);
    return sent;
  }

  let shimmerStart = -Infinity;
  function sendCommand(command) {
    if (!metal && command.cmd === "shimmer" && data) {
      shimmerStart = performance.now();
      if (view.reduce) {
        const pulse = () => {
          if (document.hidden) return;
          draw();
          if (performance.now() - shimmerStart < 400) view.frame = requestAnimationFrame(pulse);
          else view.frame = null;
        };
        cancelAnimationFrame(view.frame);
        view.frame = requestAnimationFrame(pulse);
      } else wake();
      return true;
    }
    if (!metal) return;
    const { cmd, ...args } = command;
    switch (cmd) {
      case "configure":
        scene.bounds = { width: args.width, height: args.height };
        if (labelScale !== args.scale) {
          labelScale = args.scale;
          setLabels();
        }
        if (stats.sceneV3) publish();
        return postCommand(command);
      case "mode": scene.mode = args.value; return stats.sceneV3 && publish();
      case "state": case "form": case "activity": scene.voice = args; break;
      case "frame": scene.voice = { frame: args }; break;
      case "diagram": scene.voice = { diagram: args }; break;
      case "clear": case "step": case "manifest":
        scheduled?.flush();
        if (cmd === "clear") scene.voice = { state: "rest" };
        return postCommand(command);
      case "mic_rms": scene.voice.rms = args.value; break;
      case "speech_level": scene.voice.level = args.value; break;
      case "theme": scene.theme = "dark"; setLabels(); break;
      case "colors": case "rest_y": case "orbit_y": case "form_y":
      case "loop_scale": case "offset_y": case "viewport": scene[cmd] = args.value; break;
      case "orbit_fit2": scene.orbit_fit = args; break;
      case "origin":
        scene.origin = args.x == null ? null : args;
        if (args.x == null && stats.sceneV3) {
          scheduled?.flush();
          return postCommand(command);
        }
        break;
      case "roster":
        scene.threads = args.planets.map(({ seat, ...planet }) => planet);
        break;
      case "orrery": Object.assign(scene.orrery, { want_open: args.open, crescent: args.crescent }); break;
      case "hover":
        scene.orrery.hovered_thread_id = stats.sceneV3 ? args.thread_id : scene.threads[args.index]?.id ?? null;
        break;
      case "shimmer":
        if (!stats.shimmer) return false;
        if (!stats.sceneV3) return postCommand(command);
        return sendCommand({ cmd: "effect", effect: "shimmer", kind: "containment_break" });
      case "effect":
        if (!stats.sceneV3) return false;
        pending.push({ ...command, event_id: ++eventId });
        return publish();
      default: return postCommand(command);
    }
    return stats.sceneV3 ? publish() : postCommand(command);
  }

  async function postCommand(command) {
    if (!metal) return;
    try {
      const result = await metal.postMessage(command);
      if (result === true || command.cmd === "hit_test" && (Number.isInteger(result) || typeof result === "string")) return result;
      console.warn("Rook Metal rejected command", command.cmd);
    } catch (error) {
      console.warn("Rook Metal command failed", command.cmd, error);
    }
    if (command.cmd === "configure") metalFailed();
    return false;
  }

  function sendTheme() {
    sendCommand({ cmd: "theme", value: "dark" });
  }

  function sendState() {
    let state = view.mood;
    if (state === "resting") state = "rest";
    else if (state === "dark" || state === "away") state = "quiet";
    else if (state === "thinking" && view.kind && view.kind !== "thinking") {
      if (view.kind === "sending" || view.kind === "launching") return sendCommand({ cmd: "form", form: KIND_FORMS[view.kind] });
      else if (view.kind === "speaking") state = "speaking";
      else if (view.kind === "game") return sendCommand({ cmd: "form", form: "sword3_a" });
      else return sendCommand({ cmd: "activity", activity: activities[view.kind] ?? view.kind });
    }
    sendCommand({ cmd: "state", state });
  }

  function sendPeekGeometry() {
    if (!stats.orbitFit) return;
    const surface = peek?.surface;
    sendCommand({ cmd: "orbit_y", value: -(peek?.fy ?? 0) });
    if (!spatialMotion) {
      sendCommand(surface ? { cmd: "origin", x: surface.origin_x, y: surface.origin_y } : { cmd: "origin" });
    }
    sendCommand({ cmd: "orbit_fit2", ...peek?.orbit });
  }

  function setSpatialMotion(active) {
    spatialMotion = active;
    if (!active && metal) {
      lastConfig = null;
      fit();
      sendPeekGeometry();
    }
  }

  function setPeek(layout) {
    const previous = peek;
    peek = layout;
    if (!data) return;
    if (peek && !window.rookSpatialFrames) compact = false;
    if (metal && spatialMotion && previous && peek && previous.fy === peek.fy) return;
    fit();
    if (!metal) return;
    // offset_y follows the working form. Cancel it for the parked loop and both orbit lanes.
    const dy = peek?.fy ?? 0;
    sendCommand({ cmd: "offset_y", value: dy });
    sendCommand({ cmd: "rest_y", value: -dy });
    sendPeekGeometry();
  }

  let manifestKey = "null";
  function setManifest(manifest) {
    if (manifest?.kind !== "points") manifest = null;
    const key = JSON.stringify(manifest);
    if (key === manifestKey) return;
    manifestKey = key;
    sendCommand({ cmd: "manifest", manifest });
  }

  function onMetalLayout(layout) {
    if (!metal) return;
    metalForm = layout.form;
    const hadLabels = stats.gpuLabels;
    stats.gpuLabels = layout.capabilities?.includes("gpu_labels_v3") ?? false;
    if (hadLabels && !stats.gpuLabels) uploaded.clear();
    stats.shimmer = layout.capabilities?.includes("shimmer") ?? false;
    if (!stats.sceneV3 && layout.capabilities?.includes("scene_snapshot_v3")) {
      stats.sceneV3 = true;
      publish();
    }
    const supported = layout.capabilities?.includes("orbit_fit2") ?? false;
    if (supported !== stats.orbitFit) {
      stats.orbitFit = supported;
      if (peek) sendPeekGeometry();
    }
    const small = anchorTop === 110 && layout.compact && !layout.active &&
      (!peek ? !layout.offset_y : window.rookSpatialFrames === true && layout.form === "loop");
    if (compact !== small) {
      compact = small;
      fit();
    }
    onLayout?.(layout);
    if (!hadLabels && stats.gpuLabels) setLabels();
  }

  // The overlay's grain model for the dark theme: additive squares, bucketed by tone and by one of seven levels.
  const buckets = Array.from({ length: 32 }, () => []);
  const DEVS_ONLY = { devs: 1 };
  const drawn = { N: 0, extra: null, extraN: 0, top: 0 };  // One frame's arguments to DustGL, kept so a frame makes none.
  // The layer's grains this frame: x, y, light, z, vx, vy each, and each one's tint in hues (see setLayer).
  let extra = { rows: null, hues: null, count: 0, offsetY: 0 };
  function draw(idx = view.form === "loop" && view.extra < 0.01 ? restIdx : allIdx) {
    // The form's centre on the canvas, in CSS px from its top, dropped by the layer's offset. A camera places it
    // and scales the engine itself, so the grains stay crisp at every size.
    const lens = balanced();
    const left = peek?.surface.origin_x ?? width / 2 + (lens?.x ?? 0);
    const top = lens ? lens.cy : peek ? peek.surface.origin_y : (anchorTop ?? height / 2) - surfaceTop + extra.offsetY;
    const s = lens ? scale * lens.s : scale;
    const frameStart = performance.now();
    const formY = peek ? (view.form === "loop" ? -REST_Y : peek.fy) : 0;
    // ContainmentBreak affects emitted colour only. The springs and the flight layer keep their own light.
    const p = (performance.now() - shimmerStart) / 400;
    const envelope = p < 1 ? smooth(p / 0.12) * (1 - smooth((p - 0.82) / 0.18)) : 0;
    const front = envelope ? -112 + 224 * p : 0;
    const h = hero?.frame(view.clock) ?? null;
    if (dust) {
      if (data) {
        Object.assign(drawn, { N, x, y, vx, vy, depth, zn, g, idx, width, height, scale: s, t: view.clock, formY,
                               left: lens ? left / lens.s : left, top: lens ? top / lens.s : top,  // DustGL multiplies by s.
                               intensity: view.intensity * (1 - 0.55 * view.dim), share: view.share, err: view.err,
                               strands: h && !h.devs ? [] : helixStrands(view.clock), extra: extra.rows, extraHues: extra.hues,
                               extraN: extra.count, light: lightMode.matches, front, envelope, reduce: view.reduce,
                               drawDevs: !h || Boolean(h.devs), devsVeil: h?.devsVeil ?? null, heroSets: h?.sets ?? null,
                               layerVeil: h?.layerVeil ?? null, cameraDpr: lens ? scale : 0,
                               tone: h?.tone ? h.tone(dust) : null,
                               stage: stage && lens ? { mix: h?.mix ?? DEVS_ONLY, plane: lens.plane, depth: lens.depth,
                                                        gloss: lens.gloss } : null });
        if (extra.portraits) {
          const { rows, hues, count } = extra.portraits;
          dust.draw({ ...drawn, extra: rows, extraHues: hues, extraN: count,
                      drawDevs: false, strands: [], heroSets: null });
          extra.afterDraw(canvas, scale);
        }
        dust.draw(drawn);
        if (!extra.portraits) extra.afterDraw?.(canvas, scale);
      }
      stats.frames += 1;
      stats.drawMs = performance.now() - frameStart;
      return;
    }
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (h && !h.devs) {  // A theme drawn through the worker, as plain gold squares where WebGL 2 is missing.
      ctx.setTransform(s, 0, 0, s, left * scale, top * scale);
      ctx.globalCompositeOperation = "lighter";
      for (const set of h.sets) {
        for (let i = 0; i < set.count; i++) {
          const k = i * 12, d = set.rows[k + 2] * (set.veil ? (set.veil[1] > 1.5 ? 1 - set.veil[0] : set.veil[0]) : 1);
          if (d <= 0.02) continue;
          ctx.fillStyle = `rgba(255,${190 + Math.round(40 * Math.min(1, d))},120,${Math.min(1, d * 0.8)})`;
          ctx.fillRect(set.rows[k] - 0.9, set.rows[k + 1] - 0.9, 1.8, 1.8);
        }
      }
      ctx.globalCompositeOperation = "source-over";
      stats.frames += 1;
      return;
    }
    ctx.setTransform(s, 0, 0, s, left * scale, top * scale + formY * s);
    ctx.globalCompositeOperation = "lighter";
    for (const b of buckets) b.length = 0;
    const sparks = [];
    const intensity = view.intensity * 7 * (1 - 0.55 * view.dim);
    for (const i of idx) {
      const level = Math.floor(g.base[i] * depth[i] * intensity * (i % data.restEvery === 0 ? 1 : view.extra));
      if (level <= 0) continue;
      const colour = g.blue[i] < view.share ? 3 : g.tone[i];
      buckets[colour * 8 + Math.min(7, level)].push(i);
      if (g.base[i] > 0.85) sparks.push(i);
    }
    const tones = [...data.tones, data.blueTone];
    const grey = view.dim * 0.6;
    function grain(i, size, r, green, b, alpha) {
      if (envelope && i < 640) {
        const d = (x[i] - front) / 15;
        const shine = envelope * (view.reduce ? 1 : Math.exp(-d * d));
        const peak = Math.max(r, green, b);
        const rgb = [r, green, b].map((v, k) => lightMode.matches
          ? v + (data.look.highlight_target[k] - v) * 0.4 * shine
          : (v + ([1, 0.89, 0.64][k] * peak - v) * 0.12 * shine) * (1 + 1.15 * shine));
        ctx.fillStyle = `rgba(${rgb.map(v => Math.round(255 * v)).join(",")},${alpha})`;
        ctx.fillRect(x[i] - size / 2, y[i] - size / 2, size, size);
      } else ctx.rect(x[i] - size / 2, y[i] - size / 2, size, size);
    }
    for (let c = 0; c < 4; c++) {
      let [r, gg, b] = tones[c].map((v, k) => v + (data.ember[k] - v) * view.err);
      const mean = (r + gg + b) / 3;
      [r, gg, b] = [r, gg, b].map((v) => v + (mean - v) * grey);
      for (let level = 1; level < 8; level++) {
        const bucket = buckets[c * 8 + level];
        if (!bucket.length) continue;
        ctx.beginPath();
        for (const i of bucket) grain(i, g.size[i], r, gg, b, level / 7);
        ctx.fillStyle = `rgba(${Math.round(r * 255)},${Math.round(gg * 255)},${Math.round(b * 255)},${level / 7})`;
        ctx.fill();
      }
    }
    const [sr, sg, sb] = data.spark;
    const sparkAlpha = data.sparkAlpha * view.intensity * (1 - view.dim);
    ctx.beginPath();
    for (const i of sparks) grain(i, 3.6, sr, sg, sb, sparkAlpha);
    ctx.fillStyle = `rgba(${Math.round(sr * 255)},${Math.round(sg * 255)},${Math.round(sb * 255)},${sparkAlpha})`;
    ctx.fill();
    // The layer's grains as soft squares in gold blended into their tint by its weight, bowed through its bridge as
    // DustGL's tint() is, their light as alpha.
    const tints = [data.tones[1], ...(data.look?.hues || []).map((h) => {
      const top = Math.max(...h.tones_lin[1]);
      return h.tones_lin[1].map((v) => (v / top) ** (1 / 2.2));
    })];
    const bows = [[0, 0, 0], ...(data.look?.hues || []).map((h) => {
      const top = Math.max(...h.tones_lin[1]);
      return (h.bridge_lin || [0, 0, 0]).map((v) => v / top);
    })];
    const light = lightMode.matches, colors = planetDust[Number(light)];
    if (formY) ctx.translate(0, -formY);
    for (let j = 0; j < extra.count; j++) {
      const k = j * 6;
      const a = Math.min(1, extra.rows[k + 2] * view.intensity * 0.8);
      if (a <= 0.01) continue;
      const s = 1.6 + 0.5 * extra.rows[k + 3];
      const h = extra.hues?.[j] ?? 0;
      if (h < -16) continue;  // The 2D fallback draws only the dust.
      if (h <= -1 && Math.floor(-h) <= 3 * (tints.length - 1)) {
        const index = Math.floor(-h) - 1;
        const px = extra.rows[k], py = extra.rows[k + 1];
        ctx.globalAlpha = a;
        if (light && index === 2) {
          ctx.fillStyle = "rgba(36,61,82,0.72)";
          ctx.fillRect(px - s / 2, py - s / 2, s + 0.7, s + 0.7);
        }
        ctx.fillStyle = colors[index] ??= planetColor(index, light);
        ctx.fillRect(px - s / 2, py - s / 2, s, s);
        ctx.globalAlpha = 1;
        continue;
      }
      const hk = h > 0 ? h % 1 : 0, [r0, g0, b0] = tints[0];
      const [r1, g1, b1] = tints[Math.floor(h)] || tints[0], [qr, qg, qb] = bows[Math.floor(h)] || bows[0];
      const bow = hk * (1 - hk);
      const lr = r0 + (r1 - r0) * hk + bow * qr, lg = g0 + (g1 - g0) * hk + bow * qg, lb = b0 + (b1 - b0) * hk + bow * qb;
      ctx.fillStyle = `rgba(${Math.round(lr * 255)},${Math.round(lg * 255)},${Math.round(lb * 255)},${a})`;
      ctx.fillRect(extra.rows[k] - s / 2, extra.rows[k + 1] - s / 2, s, s);
    }
    ctx.globalCompositeOperation = "source-over";
    stats.frames += 1;
  }

  // The phone slows down once the loop settles. Both hosts stop drawing frames while hidden.
  function settled(t) {
    return view.form === "loop" && t - view.formAt > 3 && view.extra < 0.01;
  }

  function tick(stamp) {
    view.frame = null;
    view.timer = null;
    view.ticking = true;
    try {
      tickOnce(stamp);
    } finally {
      view.ticking = false;
    }
  }

  function tickOnce(stamp) {
    const now = stamp / 1000;
    const dt = view.last === null ? 1 / 60 : Math.min(0.1, Math.max(0, now - view.last));
    view.last = now;
    view.clock += dt;
    const t = view.clock;
    const workStart = performance.now();
    const idx = hero && !hero.devs ? allIdx : step(t, dt);
    if (layer) extra = layer(t, dt);
    if (stage) stageStep(dt, t);
    draw(idx);
    if (document.hidden) return halt();
    stats.frameMs = dt * 1000;
    stats.paced = view.timed;  // This frame waited on the rest timer, so its length says nothing about the device.
    stats.workMs = performance.now() - workStart;
    hero?.paced?.(dt);
    // The Orrery's layer keeps the frames coming while it shows. Koi Pond and Neo swim at the full rate at rest,
    // and like Devs they hold still once nothing has happened for REST_FLOW_SECONDS.
    const live = extra.count > 0 || Boolean(hero?.busy?.());
    const rest = !animateAtRest && !live && settled(t);
    const slow = rest && !stage && (!hero || hero.devs);  // The phone's fine dust flows at the full rate until it holds still.
    if (!live && rest && t - view.changedAt > REST_FLOW_SECONDS) return halt();
    if (hero && !live && !animateAtRest && view.mood === "resting" && t - view.changedAt > REST_FLOW_SECONDS) return halt();
    view.timed = QUIET || slow;
    const fps = QUIET ? QUIET_FPS : slow ? REST_FPS : 0;
    if (fps) view.timer = setTimeout(() => { view.frame = requestAnimationFrame(tick); }, 1000 / fps);
    else view.frame = requestAnimationFrame(tick);
  }

  // The stage's own motion: each shape's size and middle, and the embers. The last embers go out before the loop holds still.
  function stageStep(dt, t) {
    stage.settle(dt, view.form, forms[view.form], stageMood(), view.reduce);
    const devs = hero ? hero.mix().devs ?? 0 : 1;
    const parting = view.mood === "resting" && t - view.changedAt > REST_FLOW_SECONDS - 4;
    stage.embers.step(dt, { x, y, vx, vy, base: g.base, loop: view.form === "loop" ? 1 : 0,
                            share: stage.shedding && !view.reduce && !parting ? devs * (1 - view.dim) : 0 });
  }

  function stageMood() {
    return view.mood === "thinking" && view.kind === "speaking" ? "speaking" : view.mood;
  }

  function halt() {
    if (view.frame !== null) cancelAnimationFrame(view.frame);
    clearTimeout(view.timer);
    view.frame = null;
    view.timer = null;
    view.last = null;
    stats.running = false;
    if (metal) fit();
  }

  function wake() {
    if (!data || document.hidden) return;
    if (metal) {
      stats.running = true;
      fit();
      return;
    }
    view.changedAt = view.clock;
    if (view.ticking) return;  // A layer or RookDust woke it mid-frame: this frame schedules the next one itself.
    if (view.reduce && !hero) {
      // No flight: the grains take their places at once, drawn once.
      const form = chooseForm(view.clock);
      if (form !== view.form) enterForm(form);
      stage?.settle(0, view.form, forms[view.form], stageMood(), true);
      view.extra = view.form === "loop" ? 0 : 1;
      view.intensity = 0.85;
      targets(view.form, 0, tx, ty, tb, tz);
      x.set(tx);
      y.set(ty);
      depth.set(tb);
      zn.set(tz);
      draw();
      return;
    }
    if (view.frame === null && view.timer === null) {
      stats.running = true;
      view.frame = requestAnimationFrame(tick);
    }
  }

  function rotationOf(kind) {
    return view.mood === "thinking" && kind && kind !== "thinking" ? data.activities[activities[kind] ?? kind] : null;
  }

  // The swarm takes a new form. A rotation's next appearance takes its next form.
  function enterForm(form) {
    const rotation = rotationOf(view.kind);
    if (rotation?.includes(form) && !rotation.includes(view.form)) {
      const key = rotation.join(" ");
      turns[key] = (turns[key] ?? -1) + 1;
    }
    view.prev = view.form;
    view.prevAt = view.formAt;
    view.form = form;
  }

  // mood: resting, quiet, listening, transcribing, thinking, speaking, waiting, error, dark or away. kind: the newest
  // activity's kind while thinking.
  function set(mood, kind = null, options) {
    const preview = options?.preview === true;
    if (mood === view.mood && kind === view.kind && preview === view.preview) return;
    view.preview = preview;
    view.mood = mood;
    view.kind = kind;
    if (metal) sendState();
    hero?.mood(heroCommand());
    wake();
  }

  function setLevel(value) {
    view.level = Math.max(0, Math.min(1, value));
    if (view.mood === "listening") hero?.level(view.level);
    if (metal && view.mood === "listening") {
      const send = stats.sceneV3 && !scheduled ? postCommand : sendCommand;
      send({ cmd: "mic_rms", value: view.level });
    }
  }

  // Rook's own speech level as it plays on this phone, 0 to 1, about every 50 ms.
  function setSpeech(value) {
    view.said = Math.max(0, Math.min(1, value));
    view.saidAt = view.clock;
    if (view.mood === "speaking") hero?.level(view.said);
    if (metal && view.mood === "speaking") {
      const send = stats.sceneV3 && !scheduled ? postCommand : sendCommand;
      send({ cmd: "speech_level", value: view.said });
    }
  }

  // A layer draws grains of its own with the form's, as the desktop's flights do (phone/flights.js): fn(t, dt) returns
  // { rows, hues, count, offsetY }, rows a Float32Array of count grains (x, y, light, z, vx, vy) about the resting loop's
  // centre (form units: the loop's centre is at (0, REST_Y)), hues each grain's tint (0 gold, k the look's
  // hues[k - 1], negative for a planet tone or a globe) or null, and offsetY how far down the whole presence draws.
  function setLayer(fn, layout = null) {
    layer = fn;
    onLayout = layout;
    if (!fn) extra = { rows: null, hues: null, count: 0, offsetY: 0 };
    wake();
  }

  // The page's camera, every frame if it likes: {s, cy, rx, ry} in CSS px (s a scale), or null for the classic
  // centring. No remount: the next frame draws at the new place and size.
  function setCamera(value) {
    const next = value && [value.s, value.cy].every(Number.isFinite) && value.s > 0
      ? { s: value.s, cy: value.cy, rx: value.rx, ry: value.ry, plane: value.plane ?? 0, depth: value.depth ?? 1,
          gloss: value.gloss ?? 0 } : null;
    const capChange = Boolean(next) !== Boolean(camera);
    camera = next;
    if (capChange && canvas) fit();
    if (!view.frame && !view.timer) wake();
  }

  let dprCap = 3;
  function setDprCap(value) {
    if (value === dprCap) return;
    dprCap = value;
    if (canvas && camera) fit();
  }

  // A source of theme rows each frame (RookDust): {devs, balance(), frame(t), mood(command), level(v), busy(),
  // paced(dt)}, or null for Devs alone.
  function setHeroSource(provider) {
    hero = provider;
    if (provider) provider.mood(heroCommand());
    wake();
  }

  // The contract's direct form: count rows of 12 floats and their theme's 51-row look, drawn through hero12 in place
  // of Devs until replaced. null hands the canvas back to Devs. RookDust drives the live themes with setHeroSource.
  function setHero(rows, count = 0, look = null) {
    if (!rows || !look) return setHeroSource(null);
    const sets = [{ rows, count, look, active: 1792, ember: 0, veil: null }];
    const frame = { devs: false, devsVeil: null, layerVeil: null, sets, tone: (gl) => gl.toneOf(look) };
    setHeroSource({ devs: false, mix: () => ({ neo: 1 }), balance: () => 1, frame: () => frame, mood() {}, level() {}, busy: () => false });
  }

  // The mood as the words Koi Pond and Neo take (scripts/particles-web Theme::form), as sendState tells Metal.
  function heroCommand() {
    const { mood, kind } = view;
    if (mood === "resting") return "rest";
    if (mood === "dark" || mood === "away") return "quiet";
    if (mood !== "thinking" || !kind || kind === "thinking") return mood;
    if (kind === "speaking") return "speaking";
    if (KIND_FORMS[kind]) return KIND_FORMS[kind];
    return `activity ${activities[kind] ?? kind}`;
  }

  // Each theme draws Rook at its own size under the page's camera: Devs 1.1, Koi Pond 1.28, Neo 1.16 (the design's
  // balance), blended through a change. The ring keeps its place in CSS px, so it holds fewer form units.
  function balanced() {
    if (!camera) return null;
    const b = hero?.balance?.() ?? 1.1;
    if (stage) return stage.aim({ ...camera, s: camera.s * b }, hero?.mix?.() ?? DEVS_ONLY);
    return b === 1 ? camera : { ...camera, s: camera.s * b };
  }

  function setZoom(value) {
    zoom = value;
    if (canvas) fit();
  }

  function form() {
    if (metal) return metalForm;
    return view.reduce || !data ? view.form : chooseForm(view.clock);
  }

  // The desktop's label for Rook's exact activity (overlay.py ACTIVITY_LABELS), and whether it has a form of its own
  // here: a send's form shows only with its fan, so a send tool has none.
  function linux(name) {
    return { label: data?.activityLabels[name], form: Boolean(data?.activities[name]) };
  }

  return { load, set, setPicks, setLevel, linux, setSpeech, setZoom, setLayer, setPeek, setSpatialMotion, form, stats, wake, halt,
           setCamera, camera: balanced, setHero, setHeroSource, setDprCap, dprCap: () => dprCap, gl: () => dust,
           size: () => ({ width, height, scale }), mood: () => [view.mood, view.kind], reduced: () => view.reduce,
           sendCommand, setManifest, setLabels, labelScale: () => labelScale, _onMetalLayout: onMetalLayout, _metalFailed: metalFailed,
           _onMetalScale: value => { if (metal) { metalScale = value; fit(); } },
           waves: () => view.waves.length, forms: () => Object.keys(data?.forms ?? forms), restY: REST_Y };
})();
window.RookPresence = RookPresence;

// The Devs look in WebGL 2, after the desktop's _DustGL (desktop/overlay.py): each grain a soft round sprite added into
// a half-float buffer, brighter and larger near, smaller and dimmer far; about a tenth of the grains hot sparkles that
// twinkle, each with a wider faint halo; a glint where a grain faces the light; a streak on fast grains. A small glow
// (a two-level Kawase blur of the brightest parts only) goes on top, and a warm tone curve brings it to the screen,
// bold and gold, never clipped to white. Returns null where WebGL 2 or a half-float buffer is missing.
// Koi Pond and Neo draw their rows (phone/dust-worker.js) through hero12, a port of koi_dust in
// scripts/particles/src/dust.wgsl. A theme change veils each grain in at its own moment (see VEIL_GLSL).
// stage adds the phone's own passes (phone/stillwater.js).
function DustGL(canvas, look, stage = null) {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false,
                                           stencil: false, powerPreference: "low-power" });
  // Phones with Adreno and Mali GPUs often offer only the half-float extension. Either makes RGBA16F renderable.
  const half = gl && (gl.getExtension("EXT_color_buffer_float") ? "EXT_color_buffer_float"
    : gl.getExtension("EXT_color_buffer_half_float") ? "EXT_color_buffer_half_float" : null);
  if (!gl || !half) return null;
  const f = (v) => Number(v).toFixed(4);
  const v3 = (v) => `vec3(${f(v[0])}, ${f(v[1])}, ${f(v[2])})`;
  const dk = look.dark;
  const [t0, t1, t2] = dk.tones_lin;
  const sparkCut = Math.round(look.sparkle_fraction * 100);
  // The agent families' tints (phone/flights.js hueOf): a layer grain of hue k draws the look's hues[k - 1].
  const hues = look.hues || [];
  // A cached form pack may predate the surface shader. Keep its WebGL dust.
  const world = look.world?.includes("vec4 globe(") ? look.world : "";
  const table = (name, list, empty = 1) => {
    const rows = list.length ? list : Array.from({ length: empty }, () => [0, 0, 0]);
    return `const vec3 ${name}[${rows.length}] = vec3[](${rows.map(v3).join(", ")});`;
  };
  // tint() melts gold into a hue evenly (in square-root light) and bows its middle through the hue's bridge, so a far
  // hue stays clear and luminous there instead of passing through grey (desktop/overlay.py _build_soft_shaders).
  const HUE_GLSL = `${table("HUE_TONES", hues.flatMap((h) => h.tones_lin), 3)}
${table("HUE_LIGHT", hues.flatMap((h) => h.light ? h.light.map((rgb) => rgb.map((v) => v ** 2.2)) : h.tones_lin), 3)}
${table("HUE_SPARK", hues.map((h) => h.spark_lin))}
${table("HUE_BRIDGE", hues.map((h) => h.bridge_lin || [0, 0, 0]))}
vec3 tint(vec3 g, vec3 h, float w, vec3 br) {
  vec3 m = mix(sqrt(max(g, 0.0)), sqrt(max(h, 0.0)), w);
  return m * m + w * (1.0 - w) * br;
}`;

  // A theme change (RookDust.setTheme): every grain lights or goes out at its own moment, starting at Rook and
  // reaching the edges last. veil.x is the shared progress, veil.y the side (1 arriving, 2 leaving), veil.z on.
  // A grain grows from 45% of its size as it lights. Nothing fades as a picture.
  const VEIL_GLSL = `uniform vec3 veil;
uniform vec2 rook_px;
float veil_at(vec3 w, uint id, vec2 centre) {
  if (w.z < 0.5) return 1.0;
  float chance = float((id * 2654435761u) >> 16u) / 65535.0;
  float away = clamp(length(centre - rook_px) / (0.62 * size_px.y), 0.0, 1.0);
  float turn = 0.30 * away + 0.44 * chance;
  float lit = smoothstep(turn, turn + 0.26, w.x);
  return w.y > 1.5 ? 1.0 - lit : lit;
}
float veil_lit(uint id, vec2 centre) { return veil_at(veil, id, centre); }`;

  const GRAIN_VERT = `#version 300 es
layout(location = 0) in vec4 a0;  // x, y, depth brightness, z
layout(location = 1) in vec2 a1;  // vx, vy
layout(location = 2) in vec3 a2;  // base, tone, blue rank
layout(location = 3) in float a3;  // tint: 0 Rook's gold, k + w the look's hues[k - 1] blended in by w
uniform int spark;
uniform bool light_mode;
uniform float intensity, share, scale, err, u_time;
uniform vec4 shimmer;
uniform vec2 origin, size_px;
uniform vec3 layer_veil;  // The flights' own side of a change: they stay through Devs and Neo, and go for Koi Pond.
uniform float form_n;  // Grains below this are the form's, the rest the layer's.
out vec2 v_uv;
flat out vec3 v_col;
flat out float v_shadow;
flat out vec4 v_world;
${HUE_GLSL}
${VEIL_GLSL}
void main() {
  float b = a2.x;
  int hue = clamp(int(a3), 0, ${hues.length});
  float hk = hue > 0 ? fract(a3) : 0.0;
  int planetTone = int(-a3) - 1;
  bool planet = planetTone >= 0 && planetTone < ${3 * hues.length};
  int family = int(-a3) - 16;
  bool body = family > 0 && family <= 6;
  int hi = max(hue, 1) - 1;
  float d_val = a0.z;
  uint gid = uint(gl_InstanceID);
  bool is_spark = ((gid * 2654435761u) % 100u) < ${sparkCut}u;
  v_shadow = 0.0;
  v_world = vec4(0.0);
  if (d_val <= 0.002 || (spark == 1 && (body || planet || !is_spark))) {
    gl_Position = vec4(-2.0, -2.0, 0.0, 1.0);
    v_uv = vec2(0.0);
    v_col = vec3(0.0);
    return;
  }
  float zi = clamp(a0.w, -1.0, 1.0);
  float tw = is_spark ? (0.68 + 0.56 * (0.5 + 0.5 * sin(u_time * ${f(look.twinkle_rate)} + float(gid) * 1.6180339887))) : 1.0;
  float rad;
  vec3 col;
  vec3 ember = ${v3(dk.ember_lin)};
  vec3 sp_col = mix(tint(${v3(dk.spark_lin)}, HUE_SPARK[hi], hk, HUE_BRIDGE[hi]), ember, err);
  float stretch = 0.0;
  vec2 vdir = vec2(1.0, 0.0);
  if (body) {
    v_world = vec4(float(family), a1.y, a1.x, a0.w);
    rad = fract(-a3) * 64.0 * scale;
    col = vec3(d_val * intensity);
  } else if (planet) {
    rad = (1.30 + 0.45 * b) * scale;
    vec3 pigment = light_mode ? HUE_LIGHT[planetTone] : HUE_TONES[planetTone];
    col = mix(pigment, ember, err) * d_val * intensity * 1.15;
  } else if (spark == 1) {
    rad = ${f(look.spark_radius_px)} * scale;
    col = sp_col * (0.28 * tw * d_val * intensity);
  } else {
    float d_nom = (${f(look.sprite_base_px)} + ${f(look.sprite_span_px)} * b) * (is_spark ? 1.08 : 1.0);
    float d_floor = zi < -0.15 ? ${f(look.sprite_far_floor_px)} : ${f(look.sprite_floor_px)};
    rad = 0.5 * max(d_floor, d_nom * (1.0 + ${f(look.depth_size_gain)} * zi)) * scale;
    float norm_b = clamp((b - 0.18) / 0.82, 0.0, 1.0);
    int t = 0;
    if (is_spark) {
      col = sp_col * ((0.72 + 0.28 * norm_b) * ${f(look.sparkle_boost)} * tw * d_val * intensity * ${f(look.energy_gain)});
    } else {
      t = a2.z < min(share, ${f(look.blue_max_share)}) ? 3 : int(a2.y);
      col = t == 3 ? ${v3(dk.accent_lin)} : t == 0 ? ${v3(t0)} : t == 1 ? ${v3(t1)} : ${v3(t2)};
      col = mix(col, ember, err);
      if (t < 3 && zi != 0.0) {  // The gold's warmth by depth; a tint keeps its own.
        col.g = clamp(col.g * (1.0 + 0.12 * zi), 0.34, 0.95);
        col.b = clamp(col.b * (1.0 + 0.28 * zi), 0.03, 0.60);
      }
      if (t < 3 && hk > 0.0) col = tint(col, mix(HUE_TONES[3 * hi + t], ember, err), hk, HUE_BRIDGE[hi]);
      col *= (0.38 + 0.50 * norm_b) * d_val * intensity * ${f(look.energy_gain)};
    }
    if (is_spark || t < 3) {
      float h1 = float((gid * 1597334677u) & 65535u) / 32768.0 - 1.0;
      float h2 = float((gid * 3812015801u) & 65535u) / 32768.0 - 1.0;
      vec3 nrm = normalize(vec3(a0.x / 52.0 + 0.55 * h1, a0.y / 52.0 + 0.55 * h2,
                                max(0.05, 0.65 + 0.55 * zi) + 0.25 * sin(u_time * 0.9 + float(gid) * 0.73)));
      float ndh = dot(nrm, vec3(-0.30, -0.42, 0.856));
      if (ndh > 0.55) col += mix(tint(vec3(1.0, 0.84, 0.44), HUE_SPARK[hi], hk, HUE_BRIDGE[hi]), ember, err)
        * (pow(ndh, 20.0) * 1.45 * ${f(look.glint_strength)} * d_val * intensity * ${f(look.energy_gain)});
    }
    float spd = length(a1);
    if (spd > 18.0) {
      stretch = min(1.35, ((spd - 18.0) / 145.0) * ${f(look.streak_strength)});
      vdir = a1 / spd;
    }
  }
  // Layer grains have a rank above the form's 0..1 range. Give them contrast on paper.
  if (light_mode && !body && a2.z > 1.0 && spark == 0) {
    rad *= 1.25;
    v_shadow = min(0.72, (planetTone == 2 ? 0.9 : 0.6) * d_val * intensity);
  }
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vec2 centre = origin + a0.xy * scale;
  float r_maj = rad * (1.0 + stretch);
  float r_min = rad / sqrt(1.0 + 0.50 * stretch);
  vec2 offs = vdir * (corner.x * (r_maj + 0.5)) + vec2(-vdir.y, vdir.x) * (corner.y * (r_min + 0.5));
  vec2 p = (centre + offs) / size_px * 2.0 - 1.0;
  gl_Position = vec4(p.x, -p.y, 0.0, 1.0);
  v_uv = vec2(corner.x * ((r_maj + 0.5) / r_maj), corner.y * ((r_min + 0.5) / r_min));
  if (shimmer.y > 0.0 && float(gid) < shimmer.w) {
    float d = (a0.x - shimmer.x) / 15.0;
    float shine = shimmer.y * (shimmer.z > 0.0 ? 1.0 : exp(-d*d));
    vec3 gold = vec3(1.0, 0.89, 0.64) * max(col.r, max(col.g, col.b));
    col = light_mode ? mix(col, ${v3(look.highlight_target)}, 0.40 * shine)
                     : mix(col, gold, 0.12 * shine) * (1.0 + 1.15 * shine);
  }
  float lit = float(gid) < form_n ? veil_lit(gid, centre) : veil_at(layer_veil, gid, centre);
  if (body && layer_veil.z > 0.5) {
    // A globe is one quad. Its painted grains take their own turns in the fragment shader.
    col.y = clamp(length(centre - rook_px) / (0.62 * size_px.y), 0.0, 1.0);
  } else if (lit < 1.0) {
    col *= lit;
    v_uv /= mix(0.45, 1.0, lit);
  }
  v_col = col;
}`;
  const GRAIN_FRAG = `#version 300 es
precision highp float;
precision highp int;
in vec2 v_uv;
flat in vec3 v_col;
flat in float v_shadow;
flat in vec4 v_world;
uniform int spark;
uniform bool light_mode;
uniform vec3 layer_veil;
${HUE_GLSL}
${world ? table("GOLD_LIGHT", [look.light.amber_far, look.light.amber_mid, look.light.sparkle_core]
  .map((rgb) => rgb.map((v) => v ** 2.2))) : ""}
${world.replace(/vec3 jitter = [^;]+;/, `$&
    if (layer_veil.z > 0.5) {
        float turn = 0.30 * v_col.y + 0.44 * jitter.x;
        float lit = smoothstep(turn, turn + 0.26, layer_veil.x);
        power *= layer_veil.y > 1.5 ? 1.0 - lit : lit;
    }`)}
out vec4 result;
void main() {
  float u2 = dot(v_uv, v_uv);
  if (u2 >= 1.0) discard;
  if (v_world.x > 0.0) {
    ${world ? "result = globe(v_uv, v_world, v_col.x, light_mode);" : "discard;"}
    return;
  }
  // Keep the soft edge of each layer grain in the buffer's alpha channel.
  float shadow = 0.0;
  if (v_shadow > 0.0) {
    vec2 offset = v_uv - vec2(0.16, 0.20);
    shadow = v_shadow * (1.0 - smoothstep(0.04, 0.80, dot(offset, offset)));
    u2 = min(1.0, u2 * 1.25 * 1.25);
  }
  float w = exp((spark == 1 ? -${f(look.spark_k)} : -${f(look.gaussian_k)}) * u2) * (1.0 - u2);
  result = vec4(v_col * w, shadow);
}`;
  const STRAND_VERT = `#version 300 es
layout(location = 0) in vec3 a_pos;  // x, y in pixels, across from -1 to 1
layout(location = 1) in vec3 a_col;
uniform vec2 size_px;
out float v_across;
out vec3 v_col;
void main() {
  vec2 p = a_pos.xy / size_px * 2.0 - 1.0;
  gl_Position = vec4(p.x, -p.y, 0.0, 1.0);
  v_across = a_pos.z;
  v_col = a_col;
}`;
  const STRAND_FRAG = `#version 300 es
precision highp float;
precision highp int;
in float v_across;
in vec3 v_col;
out vec4 result;
void main() {
  float u2 = v_across * v_across;
  if (u2 >= 1.0) discard;
  result = vec4(v_col * exp(-4.0 * u2) * (1.0 - u2), 0.0);
}`;
  const FULL_VERT = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }`;
  const DOWN_FRAG = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D src_tex;
uniform vec2 half_px;
uniform int soft_knee;
uniform vec2 u_knee;  // bloom threshold, knee
out vec4 result;
void main() {
  vec2 uv = gl_FragCoord.xy / vec2(textureSize(src_tex, 0)) * 2.0;
  vec3 c = texture(src_tex, uv).rgb * 4.0 + texture(src_tex, uv - half_px).rgb + texture(src_tex, uv + half_px).rgb
         + texture(src_tex, uv + vec2(half_px.x, -half_px.y)).rgb + texture(src_tex, uv + vec2(-half_px.x, half_px.y)).rgb;
  c *= 0.125;
  if (soft_knee == 1) {
    float ex = max(0.0, dot(c, vec3(0.2126, 0.7152, 0.0722)) - u_knee.x);
    c *= ex > 0.0 ? ex / (ex + u_knee.y) : 0.0;
  }
  result = vec4(c, 1.0);
}`;
  const UP_FRAG = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D src_tex, tap_tex;
uniform vec2 half_px, pixel;
out vec4 result;
void main() {
  vec2 uv = gl_FragCoord.xy * pixel;
  vec3 c = texture(src_tex, uv + vec2(-half_px.x * 2.0, 0.0)).rgb + texture(src_tex, uv + vec2(half_px.x * 2.0, 0.0)).rgb
         + texture(src_tex, uv + vec2(0.0, -half_px.y * 2.0)).rgb + texture(src_tex, uv + vec2(0.0, half_px.y * 2.0)).rgb
         + (texture(src_tex, uv - half_px).rgb + texture(src_tex, uv + half_px).rgb
          + texture(src_tex, uv + vec2(half_px.x, -half_px.y)).rgb + texture(src_tex, uv + vec2(-half_px.x, half_px.y)).rgb) * 2.0;
  result = vec4(mix(c / 12.0, texture(tap_tex, uv).rgb, 0.28), 1.0);
}`;
  const TONE_FRAG = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D hdr_tex, bloom_tex;
uniform vec2 u_bloom;  // bloom strength, tone-map exposure
uniform vec3 u_hot;  // highlight knee, highlight cap, dither strength
uniform vec3 u_bloom_tint, u_htarget;
out vec4 result;
float srgb(float c) {
  c = clamp(c, 0.0, 1.0);
  return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}
void main() {
  vec2 uv = gl_FragCoord.xy / vec2(textureSize(hdr_tex, 0));
  // The glow and the highlight lean gold, but a cool pixel (a Codex or Antigravity tint) keeps its own hue: gold's
  // blue stays under 0.3 of its red, so the gold's glow is unchanged.
  vec3 bl = texture(bloom_tex, uv).rgb;
  vec4 hdr = texelFetch(hdr_tex, ivec2(gl_FragCoord.xy), 0);
  vec3 rgb = hdr.rgb
           + u_bloom.x * mix(u_bloom_tint, vec3(0.86), smoothstep(0.45, 0.85, bl.b / max(bl.r, 1e-4))) * bl;
  float y = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  if (y <= 1e-5 && hdr.a <= 0.0) { result = vec4(0.0); return; }
  float y_tm = 1.0 - exp(-u_bloom.y * y);
  float t_hot = y / (y + u_hot.x);
  float hot = min(u_hot.y, t_hot * t_hot * 0.88);
  vec3 htarg = mix(u_htarget, vec3(0.93, 0.95, 1.0), smoothstep(0.45, 0.85, rgb.b / max(rgb.r, 1e-4)));
  vec3 lin = rgb * (y_tm / max(y, 1e-5)) * (1.0 - hot) + htarg * (y_tm * hot);
  vec3 sr = vec3(srgb(lin.r), srgb(lin.g), srgb(lin.b));
  float tri = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) * 2.0 - 1.0;
  sr = clamp(sr + vec3(sign(tri) * (1.0 - sqrt(1.0 - abs(tri))) * (0.5 / 255.0) * u_hot.z), 0.0, 1.0);
  float alpha = max(sr.r, max(sr.g, sr.b));
  float shadow = min(0.72, hdr.a) * (1.0 - alpha);
  result = vec4(sr + vec3(0.14, 0.24, 0.32) * shadow, alpha + shadow);
}`;

  // hero12: koi_dust of scripts/particles/src/dust.wgsl, line for line, for the rows of Koi Pond (all of them) and Neo
  // (its 1,792 hero rows). A row is 12 floats: a0 x, y, light, depth; a1 vx, vy, size, salt; a2 crest or stone,
  // tone or family, mode and flags, shade. look is the theme's Look uniform (scripts/particles/src/pack.rs): rows 0-3
  // gold and accent, 4 ember, 5 spark, 12-20 hues, 30-32 sparks, 36-38 bridges, 44 sprite, 45 falloff, 46 energy,
  // 49 effects.
  const HERO_VERT = `#version 300 es
layout(location = 0) in vec4 a0;
layout(location = 1) in vec4 a1;
layout(location = 2) in vec4 a2;
uniform vec4 look[51];
uniform int spark, active_count;
uniform bool reduced, carried;
uniform float scale, err, u_time;
uniform vec2 origin, size_px;
out vec2 v_uv;
flat out vec3 v_col;
flat out float v_falloff;
flat out float v_core;
vec3 tint(vec3 g, vec3 h, float w, vec3 br) {
  vec3 m = mix(sqrt(max(g, 0.0)), sqrt(max(h, 0.0)), w);
  return m * m + w * (1.0 - w) * br;
}
${VEIL_GLSL}
void main() {
  int slot = gl_InstanceID;
  int mode_raw = int(round(a2.z));
  int base_mode = mode_raw & 7;
  bool is_agent = slot >= active_count;
  uint gid = uint(is_agent ? slot - active_count : slot);
  bool is_spark = is_agent ? (mode_raw & 8) != 0
                           : ((uint(slot) * 2654435761u) % 100u) < uint(round(100.0 * look[45].z));
  float d_val = a0.z;
  v_core = 0.0;
  if (d_val <= 0.002 || (spark == 1 && !is_spark)) {
    gl_Position = vec4(-2.0, -2.0, 0.0, 1.0);
    v_uv = vec2(0.0);
    v_col = vec3(0.0);
    v_falloff = 0.0;
    return;
  }
  float now = reduced ? 0.0 : mod(u_time, 125.66370614359172);
  float zi = clamp(a0.w, -1.0, 1.0);
  float b = a1.w;
  float nb = clamp((b - 0.18) / 0.82, 0.0, 1.0);
  float tw = is_spark ? 0.68 + 0.56 * (0.5 + 0.5 * sin(now * look[46].x + float(gid) * 1.6180339887)) : 1.0;
  float e = is_agent ? 0.0 : err;
  float dark = clamp(a2.w, 0.0, 1.0);
  int hue = min(int(a2.y) >> 2, 3);
  float hk = hue > 0 ? fract(a2.y) : 0.0;
  if (is_agent && base_mode == 4 && hue > 0) hk = 1.0;
  int hi = max(hue, 1) - 1;
  vec3 ember = look[4].rgb;
  vec3 sp_col = mix(tint(look[5].rgb, look[30 + hi].rgb, hk, look[36 + hi].rgb), ember, e);
  sp_col = vec3(sp_col.r, sp_col.g * (1.0 - 0.82 * dark), sp_col.b * (1.0 - 0.70 * dark));
  if (base_mode == 2) sp_col = vec3(1.0, 0.42, 0.14);
  float rad;
  vec3 col;
  float falloff = look[45].x;
  float stretch = 0.0;
  vec2 vdir = vec2(1.0, 0.0);
  if (spark == 1) {
    rad = look[46].w * scale;
    col = sp_col * (0.28 * tw * d_val);
    falloff = look[45].y;
  } else {
    float d_nom = (look[44].x + look[44].y * b) * (is_spark ? 1.08 : 1.0);
    float d_floor = zi < -0.15 ? look[44].w : look[44].z;
    rad = 0.5 * max(d_floor, d_nom * (1.0 + look[46].z * zi)) * scale * max(a1.z, 0.01);
    int t = int(a2.y) & 3;
    if (is_spark) {
      col = sp_col * ((0.72 + 0.28 * nb) * look[45].w * tw * d_val * look[46].y);
    } else {
      col = mix(look[t].rgb, ember, e);
      col = vec3(col.r, col.g * (1.0 - 0.82 * dark), col.b * (1.0 - 0.70 * dark));
      if (t < 3) {
        bool hot = e > 0.01 || dark > 0.01;
        col.g = clamp(col.g * (1.0 + 0.12 * zi), hot ? 0.016 : 0.34, 0.95);
        col.b = clamp(col.b * (1.0 + 0.28 * zi), hot ? 0.006 : 0.03, 0.60);
      }
      if (t < 3 && hk > 0.0) col = tint(col, look[12 + 3 * hi + t].rgb, hk, look[36 + hi].rgb);
      col *= (0.38 + 0.50 * nb) * d_val * look[46].y;
    }
    float h1 = float((gid * 1597334677u) & 65535u) / 32768.0 - 1.0;
    float h2 = float((gid * 3812015801u) & 65535u) / 32768.0 - 1.0;
    vec3 nrm = normalize(vec3(a0.x / 52.0 + 0.55 * h1, a0.y / 52.0 + 0.55 * h2,
                              max(0.05, 0.65 + 0.55 * zi) + 0.25 * sin(now * 0.9 + float(gid) * 0.73)));
    float ndh = dot(nrm, vec3(-0.30, -0.42, 0.856));
    if (ndh > 0.55) {
      vec3 gc = mix(tint(vec3(1.0, 0.87, 0.55), look[30 + hi].rgb, hk, look[36 + hi].rgb), ember, e);
      gc = vec3(gc.r, gc.g * (1.0 - 0.82 * dark), gc.b * (1.0 - 0.70 * dark));
      col += gc * (pow(ndh, 20.0) * 1.45 * look[49].x * d_val * look[46].y);
    }
    if (a2.x < -0.001) {
      float cw = -a2.x;
      vdir = a1.xy / max(length(a1.xy), 0.0001);
      stretch = 2.32 * cw;
      col *= 1.0 / (1.0 + 1.12 * cw);
    } else {
      float spd = length(a1.xy);
      if (spd > 18.0 && !carried) {
        stretch = look[49].y * min(1.35, (spd - 18.0) / 145.0);
        vdir = a1.xy / spd;
      }
      if (base_mode == 3 && stretch > 0.0) {
        rad *= 1.0 - 0.16 * stretch;
        stretch *= 0.83;
      }
      if (base_mode == 4) stretch *= 0.64;
      if (a2.x > 0.001) {
        float st = a2.x;
        rad *= 1.0 - 0.24 * st;
        stretch *= 1.0 - 0.59 * st;
        col *= 1.0 + 0.42 * st;
        col.g *= 1.0 + 0.045 * st;
        col.b *= 1.0 + 0.48 * st;
      }
    }
    if (base_mode == 1) v_core = 1.0;
  }
  // The smaller fish pack their grains closer together. Keep the sparks from washing out the family tint.
  if (is_agent && base_mode == 4) {
    rad *= 0.60;
    if (hue > 0) col *= mix(vec3(1.0), min(vec3(1.0), look[13 + 3 * hi].rgb), 0.60);
  }
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vec2 centre = origin + a0.xy * scale;
  float r_maj = rad * (1.0 + stretch);
  float r_min = rad / sqrt(1.0 + 0.50 * stretch);
  vec2 offs = vdir * (corner.x * (r_maj + 0.5)) + vec2(-vdir.y, vdir.x) * (corner.y * (r_min + 0.5));
  vec2 p = (centre + offs) / size_px * 2.0 - 1.0;
  gl_Position = vec4(p.x, -p.y, 0.0, 1.0);
  v_uv = vec2(corner.x * ((r_maj + 0.5) / r_maj), corner.y * ((r_min + 0.5) / r_min));
  float lit = veil_lit(uint(slot), centre);
  if (lit < 1.0) {
    col *= lit;
    v_uv /= mix(0.45, 1.0, lit);
  }
  v_col = col;
  v_falloff = falloff;
}`;
  // grain() of dust.wgsl for koi_dust's output: a soft sprite, with a hot core for the grains koi_dust marks.
  const HERO_FRAG = `#version 300 es
precision highp float;
precision highp int;
in vec2 v_uv;
flat in vec3 v_col;
flat in float v_falloff;
flat in float v_core;
out vec4 result;
void main() {
  float u2 = dot(v_uv, v_uv);
  if (u2 >= 1.0) discard;
  float glow = exp(-v_falloff * u2);
  float core = v_core > 0.5 ? 0.56 * glow + 1.85 * glow * glow * glow * glow * glow : glow;
  result = vec4(v_col * (core * (1.0 - u2)), 0.0);
}`;
  // The capability check: a half-float target must be complete and must add, on the actual targets.
  const PROBE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D src_tex;
uniform int copy;
out vec4 result;
void main() { result = copy == 1 ? texelFetch(src_tex, ivec2(0), 0) : vec4(0.25, 0.25, 0.25, 0.0); }`;

  function program(vs, fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    for (let k = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); k--;) {
      const name = gl.getActiveUniform(p, k).name;
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }

  let progs;
  try {
    progs = { grain: program(GRAIN_VERT, GRAIN_FRAG), strand: program(STRAND_VERT, STRAND_FRAG),
              down: program(FULL_VERT, DOWN_FRAG), up: program(FULL_VERT, UP_FRAG), tone: program(FULL_VERT, TONE_FRAG),
              hero: program(HERO_VERT, HERO_FRAG), probe: program(FULL_VERT, PROBE_FRAG) };
  } catch (error) {
    console.warn("Rook dust: WebGL 2 shaders failed", error);
    return null;
  }
  const fbo = gl.createFramebuffer();
  const empty = gl.createVertexArray();
  const grains = gl.createVertexArray();
  const live = gl.createBuffer();
  const still = gl.createBuffer();
  const tint = gl.createBuffer();  // Each grain's tint (a3): 0 for the form's own, a layer's from its hues.
  const strandVao = gl.createVertexArray();
  const strandBuf = gl.createBuffer();
  gl.bindVertexArray(grains);
  gl.bindBuffer(gl.ARRAY_BUFFER, live);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16);
  gl.vertexAttribDivisor(1, 1);
  gl.bindBuffer(gl.ARRAY_BUFFER, still);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(2, 1);
  gl.bindBuffer(gl.ARRAY_BUFFER, tint);
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 0, 0);
  gl.vertexAttribDivisor(3, 1);
  gl.bindVertexArray(strandVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, strandBuf);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
  const heroVao = gl.createVertexArray();
  const heroBuf = gl.createBuffer();
  gl.bindVertexArray(heroVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, heroBuf);
  for (let k = 0; k < 3; k++) {
    gl.enableVertexAttribArray(k);
    gl.vertexAttribPointer(k, 4, gl.FLOAT, false, 48, 16 * k);
    gl.vertexAttribDivisor(k, 1);
  }
  gl.bindVertexArray(null);

  // Verify a half-float target on this GPU: complete, and additive (0.25 + 0.25 reads back as 0.5). A driver that
  // advertises the extension but fails either check falls back to the 2D canvas.
  function probe() {
    const hdr = gl.createTexture(), ldr = gl.createTexture(), fb = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, hdr);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 1, 1);
    gl.bindTexture(gl.TEXTURE_2D, ldr);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, hdr, 0);
    let ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    let value = 0;
    if (ok) {
      const { p, u } = progs.probe;
      gl.viewport(0, 0, 1, 1);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(p);
      gl.uniform1i(u.copy, 0);
      gl.bindVertexArray(empty);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disable(gl.BLEND);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ldr, 0);
      ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      if (ok) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, hdr);
        gl.uniform1i(u.src_tex, 0);
        gl.uniform1i(u.copy, 1);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        const px = new Uint8Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        value = px[0] / 255;
        ok = Math.abs(value - 0.5) < 0.03;
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(hdr);
    gl.deleteTexture(ldr);
    return { ok, value };
  }
  const probed = probe();
  if (!probed.ok) {
    console.warn("Rook dust: the half-float target failed its check", probed.value);
    return null;
  }

  let more = null;
  if (stage) {
    try {
      more = stage.passes({ gl, program, texture, veil: VEIL_GLSL, full: FULL_VERT });
    } catch (error) {
      console.warn("Rook dust: the phone's passes failed", error);
      return null;
    }
  }

  const EXTRA = 4096;  // The most grains a layer adds (see setLayer): the flights' pool, with room to spare.
  let rows = null;
  let tints = null;
  let stillFor = null;
  let size = [0, 0];
  let tex = [];  // The full buffer, then each blur level down by half, then the way back up.
  let dims = [];

  function texture(w, h) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  function target(t, w, h) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.viewport(0, 0, w, h);
  }

  // The Devs look's glow and tone curve. A theme drawn through hero12 brings its own (toneOf), blended during a change.
  const devsTone = { knee: [look.bloom_threshold, look.bloom_knee], bloom: [look.bloom_strength, look.tonemap_exposure],
                     hot: [look.highlight_knee, look.highlight_cap, look.dither_strength],
                     tint: look.bloom_tint, target: look.highlight_target };

  function draw(s) {
    const W = canvas.width;
    const H = canvas.height;
    if (!W || !H || gl.isContextLost()) return;
    const drawDevs = s.drawDevs !== false;
    const heroSets = s.heroSets || [];
    // Keep the phone's bloom pyramid fixed as the camera moves. The phone draws Devs about seven device pixels to a form
    // unit, so its glow goes two levels deeper to reach as far around a shape as the desktop's does.
    const levels = s.cameraDpr && (s.stage?.mix.devs ?? 0) >= 0.5 ? 4 : !s.cameraDpr && s.scale >= 3 ? 3 : 2;
    const spread = s.cameraDpr ? Math.min(1, s.cameraDpr / 3) : 1;
    if (size[0] !== W || size[1] !== H || dims.length !== levels + 1) {
      for (const t of tex) gl.deleteTexture(t);
      dims = [[W, H]];
      for (let k = 0; k < levels; k++) dims.push(dims[k].map((v) => Math.ceil(v / 2)));
      tex = dims.map(([w, h]) => texture(w, h));
      tex.push(texture(...dims[levels - 1]));  // The way back up, at the level above the smallest.
      size = [W, H];
    }
    if (stillFor !== s.g) {  // Each grain's constants: its brightness, tone and blue rank.
      const data = new Float32Array((s.N + EXTRA) * 3);
      for (let i = 0; i < s.N; i++) data.set([s.g.base[i], s.g.tone[i], s.g.blue[i]], i * 3);
      for (let j = 0; j < EXTRA; j++) {  // A layer's grains: varied brightness and the three gold tones, never blue.
        const k = (s.N + j) * 3;
        data[k] = 0.55 + 0.4 * ((j * 0.618034) % 1);
        data[k + 1] = j % 5 < 2 ? 2 : j % 3;  // Two in five one tone paler, as the desktop's planet grains.
        data[k + 2] = 2;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, still);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      stillFor = s.g;
      rows = new Float32Array((s.N + EXTRA) * 6);
      tints = new Float32Array(s.N + EXTRA);
    }
    rows.fill(0, 0, s.N * 6);
    const extraN = s.extra ? Math.min(EXTRA, s.extraN) : 0;
    for (let k = 0, o = s.N * 6; k < extraN * 6; k++) rows[o + k] = s.extra[k];  // No view made per frame.
    for (const i of drawDevs ? s.idx : []) {
      const k = i * 6;
      rows[k] = s.x[i];
      rows[k + 1] = s.y[i] + s.formY;
      rows[k + 2] = s.depth[i];
      rows[k + 3] = s.zn[i];
      rows[k + 4] = s.vx[i];
      rows[k + 5] = s.vy[i];
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, live);
    gl.bufferData(gl.ARRAY_BUFFER, rows, gl.STREAM_DRAW, 0, (s.N + extraN) * 6);
    for (let j = 0; j < extraN; j++) tints[s.N + j] = s.extraHues ? s.extraHues[j] : 0;
    gl.bindBuffer(gl.ARRAY_BUFFER, tint);
    gl.bufferData(gl.ARRAY_BUFFER, tints, gl.STREAM_DRAW, 0, s.N + extraN);

    // The grains, added in light.
    const origin = [s.left * s.scale, s.top * s.scale];
    target(tex[0], W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    if (s.strands.length) drawStrands(s, origin, W, H);
    const { p, u } = progs.grain;
    gl.useProgram(p);
    gl.uniform1i(u.light_mode, s.light ? 1 : 0);
    gl.uniform1f(u.intensity, s.intensity);
    gl.uniform1f(u.share, s.share);
    gl.uniform1f(u.scale, s.scale);
    gl.uniform1f(u.err, s.err);
    gl.uniform1f(u.u_time, s.t % 3600);
    gl.uniform4f(u.shimmer, s.front, s.envelope, Number(s.reduce), Math.min(640, s.N));
    gl.uniform2f(u.origin, origin[0], origin[1]);
    gl.uniform2f(u.size_px, W, H);
    const rookPx = [origin[0], origin[1] + (s.formY || 0) * s.scale];
    gl.uniform2f(u.rook_px, rookPx[0], rookPx[1]);
    gl.uniform3f(u.veil, s.devsVeil?.[0] ?? 1, s.devsVeil?.[1] ?? 0, s.devsVeil ? 1 : 0);
    gl.uniform3f(u.layer_veil, s.layerVeil?.[0] ?? 1, s.layerVeil?.[1] ?? 0, s.layerVeil ? 1 : 0);
    gl.uniform1f(u.form_n, s.N);
    gl.bindVertexArray(grains);
    for (const spark of [0, 1]) {
      gl.uniform1i(u.spark, spark);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, s.N + extraN);
    }
    // Koi Pond and Neo: each live theme's rows through hero12, with its own look and side of the veil.
    if (more && s.stage) {
      for (const set of heroSets) if (set.count) more.hero(set, s, origin, W, H, rookPx);
      more.flecks(s, origin, W, H);
    } else if (heroSets.length) {
      const hp = progs.hero;
      gl.useProgram(hp.p);
      gl.uniform1f(hp.u.scale, s.scale);
      gl.uniform1f(hp.u.u_time, s.t % 3600);
      gl.uniform1i(hp.u.reduced, s.reduce ? 1 : 0);
      gl.uniform1i(hp.u.carried, 0);
      gl.uniform2f(hp.u.origin, origin[0], origin[1]);
      gl.uniform2f(hp.u.size_px, W, H);
      gl.uniform2f(hp.u.rook_px, rookPx[0], rookPx[1]);
      gl.bindVertexArray(heroVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, heroBuf);
      for (const set of heroSets) {
        if (!set.count || !set.look) continue;
        gl.bufferData(gl.ARRAY_BUFFER, set.rows, gl.STREAM_DRAW, 0, set.count * 12);
        gl.uniform4fv(hp.u["look[0]"], set.look);
        gl.uniform1i(hp.u.active_count, set.active ?? 1792);
        gl.uniform1f(hp.u.err, set.ember || 0);
        gl.uniform3f(hp.u.veil, set.veil?.[0] ?? 1, set.veil?.[1] ?? 0, set.veil ? 1 : 0);
        for (const spark of [0, 1]) {
          gl.uniform1i(hp.u.spark, spark);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, set.count);
        }
      }
    }
    gl.disable(gl.BLEND);
    const tone = s.tone || devsTone;

    // On the phone the passes below cover only the rows of the screen that hold light. An empty pixel comes out
    // empty, so the picture is the same, and Rook in Command Center costs a fifth of a full screen.
    const lit = s.cameraDpr && (!s.strands.length || more) ? litRows(s, origin[1], extraN, heroSets) : null;
    function pass(t, w, h, k) {
      if (t) target(t, w, h);
      else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h); }
      if (!lit) return;
      gl.clear(gl.COLOR_BUFFER_BIT);
      const from = Math.max(0, Math.floor((H - lit[1]) / 2 ** k)), to = Math.min(h, Math.ceil((H - lit[0]) / 2 ** k));
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, from, w, Math.max(0, to - from));
    }

    // The glow: the brightest parts only, blurred down to a quarter and back up to a half.
    gl.bindVertexArray(empty);
    gl.activeTexture(gl.TEXTURE0);
    const down = progs.down;
    gl.useProgram(down.p);
    gl.uniform1i(down.u.src_tex, 0);
    for (let k = 1; k <= levels; k++) {  // The first step down keeps only the brightest parts.
      pass(tex[k], ...dims[k], k);
      gl.bindTexture(gl.TEXTURE_2D, tex[k - 1]);
      gl.uniform2f(down.u.half_px, spread / dims[k - 1][0], spread / dims[k - 1][1]);
      gl.uniform1i(down.u.soft_knee, k === 1 ? 1 : 0);
      gl.uniform2f(down.u.u_knee, tone.knee[0], tone.knee[1]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disable(gl.SCISSOR_TEST);
    }
    const up = progs.up;
    const [uw, uh] = dims[levels - 1];
    gl.useProgram(up.p);
    pass(tex[levels + 1], uw, uh, levels - 1);
    gl.bindTexture(gl.TEXTURE_2D, tex[levels]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex[levels - 1]);
    gl.uniform1i(up.u.src_tex, 0);
    gl.uniform1i(up.u.tap_tex, 1);
    gl.uniform2f(up.u.pixel, 1 / uw, 1 / uh);
    gl.uniform2f(up.u.half_px, spread / uw, spread / uh);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.SCISSOR_TEST);

    if (more && s.stage) return more.finish(s, tone, tex[0], tex[levels + 1], pass, origin, W, H);

    // The tone curve, onto the page.
    pass(null, W, H, 0);
    const toneProg = progs.tone;
    gl.useProgram(toneProg.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex[0]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex[levels + 1]);
    gl.uniform1i(toneProg.u.hdr_tex, 0);
    gl.uniform1i(toneProg.u.bloom_tex, 1);
    gl.uniform2f(toneProg.u.u_bloom, tone.bloom[0], tone.bloom[1]);
    gl.uniform3f(toneProg.u.u_hot, tone.hot[0], tone.hot[1], tone.hot[2]);
    gl.uniform3fv(toneProg.u.u_bloom_tint, tone.tint);
    gl.uniform3fv(toneProg.u.u_htarget, tone.target);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.SCISSOR_TEST);
    gl.activeTexture(gl.TEXTURE0);
  }

  // The first and last canvas rows that a grain can light, its glow included, counted from the top.
  function litRows(s, originY, extraN, heroSets) {
    let top = Infinity, bottom = -Infinity;
    const see = (list, count, stride) => {
      for (let k = 0; k < count * stride; k += stride) {
        if (!list[k + 2]) continue;
        const y = list[k + 1];
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    };
    see(rows, s.N + extraN, 6);
    for (const set of heroSets) if (set.rows) see(set.rows, set.count, 12);
    const room = 16 * s.scale + 48;  // The largest stretched grain, and the reach of the blur.
    if (top > bottom) return [0, 0];
    const from = originY + top * s.scale - room, to = originY + bottom * s.scale + room;
    return more && s.stage ? more.reach(s, from, to, originY) : [from, to];
  }

  // The helix's two strands, as mitred ribbons of light, under its grains.
  function drawStrands(s, origin, W, H) {
    const e1 = 1 - s.err;
    const [er, eg, eb] = dk.ember_lin;
    const { p, u } = progs.strand;
    gl.useProgram(p);
    gl.uniform2f(u.size_px, W, H);
    gl.bindVertexArray(strandVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, strandBuf);
    for (const strand of s.strands) {
      const n = strand.length;
      const verts = new Float32Array(n * 12);
      strand.forEach(([sx, sy, zn, bd, lv, fade], k) => {
        const a = strand[Math.max(0, k - 1)];
        const b = strand[Math.min(n - 1, k + 1)];
        const tx = (b[0] - a[0]) * s.scale;
        const ty = (b[1] - a[1]) * s.scale;
        const tl = Math.hypot(tx, ty) || 1;
        const nx = -ty / tl;
        const ny = tx / tl;
        const hw = (2.15 + 0.65 * zn + 0.55 * lv) * s.scale;
        const en = 0.56 * bd * (0.85 + 0.35 * lv) * s.intensity * fade * look.energy_gain;
        const col = [(e1 + er * s.err) * en, ((0.66 + 0.14 * zn) * e1 + eg * s.err) * en,
                     ((0.14 + 0.12 * Math.max(0, zn)) * e1 + eb * s.err) * en];
        const px = origin[0] + sx * s.scale;
        const py = origin[1] + (sy + s.formY) * s.scale;
        verts.set([px - nx * hw, py - ny * hw, -1, ...col, px + nx * hw, py + ny * hw, 1, ...col], k * 12);
      });
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STREAM_DRAW);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, n * 2);
    }
  }

  // The glow and tone of a theme's 51-row look (scripts/particles/src/pack.rs), for draw's s.tone.
  function toneOf(l) {
    return { knee: [l[189], l[190]], bloom: [l[188], l[191]], hot: [l[192], l[193], l[198]],
             tint: [l[168], l[169], l[170]], target: [l[172], l[173], l[174]] };
  }

  return { draw, toneOf, devsTone, half, probe: probed, tones: more?.tones ?? null };
}

// RookDust: Koi Pond and Neo on the phone. Once a drawn frame the page asks phone/dust-worker.js for rows, and
// RookPresence (setHero) draws them through hero12 under the same camera as Devs. setTheme builds the next theme out
// of sight, plays its opening until it has formed, then hands one theme to the other grain by grain over a second:
// v = 1 - (1 - age)^1.7, lit from Rook outwards. No frame is empty or doubled, and the canvas is never remounted.
const RookDust = (() => {
  const BALANCE = { devs: 1.1, "koi-pond": 1.28, neo: 1.16 };  // Rook's size in each theme (the design's balance).
  const FLIGHTS = { devs: true, "koi-pond": false, neo: true };  // Neo flies the phone's own flights. Koi swims its own.
  const ALIASES = { koi: "koi-pond", koi_pond: "koi-pond" };
  const VEIL = 1;  // Seconds a change takes.
  const PRIME = 120;  // Ticks of a theme's opening played out of sight before it shows: two seconds.
  const SLOW_MS = 14;  // A frame's work past this for a second steps the canvas down a density,
  const LATE_MS = 21;  // and so do frames that arrive this far apart: the graphics chip is behind, not the script.
  const DENSITIES = [3, 2, 1.5];
  const presence = RookPresence;

  let worker = null;
  let ready = null;
  let showing = "devs";
  let wanted = "devs";
  let change = null;  // { from, to, age, done }
  let queue = Promise.resolve();
  let inFlight = false;
  let forceNext = false;
  let spare = [];  // Row buffers to hand back to the worker.
  let command = "rest";
  let level = null;
  let attached = false;
  let roster = null;  // Koi Pond's latest agents and ring, for a theme made later.
  let openTo = 0;  // Where the pond's agents are heading: inputs.open eases there, so they never pop out.
  const slots = new Map();  // Theme name: { look, rows, count, layout, ember, tone, toneOf, waiter, warmMs }
  const inputs = { rest_y: presence.restY, form_y: 0, open: 0, closing: false, show_agents: false, family: false,
                   reduced: false };
  const listeners = new Set();
  const seen = { fps: 0, frames: 0, windowAt: 0, slowFor: 0, gap: 0, trial: null, settled: false, still: 0, cameraKey: "", p50: 0, p99: 0, memory: 0,
                 errors: 0, error: null, warm: {} };

  function attach() {
    if (attached) return;
    attached = true;
    presence.setHeroSource(provider);
  }

  function emit(phase, from, to) {
    for (const fn of listeners) {
      try { fn({ phase, from, to }); } catch (error) { console.warn("RookDust listener", error); }
    }
  }

  function ensureWorker() {
    if (ready) return ready;
    ready = new Promise((resolve, reject) => {
      worker = new Worker("/dust-worker.js");
      worker.onmessage = (event) => receive(event.data, resolve, reject);
      worker.onerror = (event) => reject(new Error(event.message || "the dust worker failed to start"));
      worker.postMessage({ type: "init", url: "/dust-themes.wasm" });
    });
    ready.catch((error) => {
      seen.error = String(error?.message || error);
      worker?.terminate();
      worker = null;
      ready = null;
    });
    return ready;
  }

  function receive(msg, started, failed) {
    if (msg.type === "ready") return started(msg.abi);
    if (msg.type === "error") {
      seen.errors += 1;
      seen.error = msg.message;
      inFlight = false;
      failed(new Error(msg.message));  // Only the first settles the start: later errors are counted.
      for (const slot of slots.values()) slot.waiter?.reject(new Error(msg.message));
      return;
    }
    const slot = slots.get(msg.slot);
    if (msg.type === "refused") return slot?.waiter?.reject(new Error(`${msg.name}: the worker refused its manifest`));
    if (msg.type === "theme" && slot) {
      slot.look = msg.look;
      slot.tone = null;
      seen.warm[msg.name] = msg.warm_ms;
      if (slot.waiter && !slot.waiter.rows) slot.waiter.resolve();
      else forceNext = true;
      return;
    }
    if (msg.type !== "rows") return;
    inFlight = false;
    seen.p50 = msg.p50;
    seen.p99 = msg.p99;
    seen.memory = msg.memory;
    for (const f of msg.frames) {
      const target = slots.get(f.slot);
      if (!target) {
        spare.push(f.rows);
        continue;
      }
      if (target.rows) spare.push(target.rows.buffer);
      target.rows = new Float32Array(f.rows, 0, f.count * 12);
      target.count = f.count;
      target.layout = f.layout;
      target.ember = f.layout?.ember ?? 0;
      if (target.waiter?.rows) target.waiter.resolve();
    }
    if (spare.length > 6) spare.length = 6;
  }

  function requestRows() {
    if (!worker || inFlight || !slots.size) return;
    inFlight = true;
    inputs.reduced = presence.reduced();
    const buffers = spare;
    spare = [];
    worker.postMessage({ type: "frame", now: performance.now(), inputs, buffers, force: forceNext }, buffers);
    forceNext = false;
  }

  async function manifestOf(name) {
    const load = window.RookNative?.fetch ?? fetch;
    const response = await load(`/themes/${encodeURIComponent(name)}/manifest.json`, { cache: "no-cache" });
    if (!response.ok) throw new Error(`${name}: manifest HTTP ${response.status}`);
    return response.json();
  }

  // Configures a theme in the worker. A new one warms and plays its opening out of sight, and this waits for its
  // first rows. One already live takes the new picks in place, without a jump.
  async function prepare(name, options) {
    await ensureWorker();
    let manifest = options.manifest ?? await manifestOf(name);
    if (options.picks) manifest = { ...manifest, picks: options.picks };
    const live = Boolean(slots.get(name)?.rows);
    const slot = slots.get(name) ?? { look: null, rows: null, count: 0, layout: null, ember: 0, tone: null };
    slots.set(name, slot);
    const formed = new Promise((resolve, reject) => { slot.waiter = { resolve, reject, rows: !live }; });
    inputs.reduced = presence.reduced();
    worker.postMessage({ type: "theme", slot: name, name, manifest, inputs, roster, prime: live ? 0 : PRIME,
                         commands: live ? [] : [command, ...(level === null ? [] : [`level ${level}`])] });
    presence.wake();
    try {
      await formed;
    } finally {
      slot.waiter = null;
    }
  }

  function drop(name) {
    const slot = slots.get(name);
    if (!slot) return;
    if (slot.rows) spare.push(slot.rows.buffer);
    slots.delete(name);
    worker?.postMessage({ type: "drop", slot: name });
  }

  async function switchTo(to, options) {
    if (wanted !== to) return;  // A later choice is queued: go straight to it.
    attach();
    if (to === "devs") presence.setPicks(options.picks);
    else {
      try {
        await prepare(to, options);
      } catch (error) {
        if (to !== showing) drop(to);
        throw error;
      }
    }
    if (to === showing) return;
    if (wanted !== to) {  // Formed for nothing: a newer choice came in meanwhile.
      drop(to);
      return;
    }
    const from = showing;
    emit("start", from, to);
    if (options.transition === "none" || presence.reduced()) {
      showing = to;
      if (from !== "devs") drop(from);
      emit("end", from, to);
      presence.wake();
      return;
    }
    await new Promise((done) => {
      change = { from, to, age: 0, done };
      showing = to;
      presence.wake();
    });
  }

  function finish() {
    const { from, to, done } = change;
    change = null;
    if (from !== "devs") drop(from);
    emit("end", from, to);
    done();
  }

  // The shared progress of a change, 0 to 1, or 1 when none is running.
  function veil() {
    return change ? 1 - Math.pow(1 - Math.min(1, change.age / VEIL), 1.7) : 1;
  }

  function mix(a, b, w) {
    return a.map((v, i) => v + (b[i] - v) * w);
  }

  function toneOf(name, dust) {
    if (name === "devs") return dust.devsTone;
    if (dust.tones?.[name]) return dust.tones[name];
    const slot = slots.get(name);
    if (!slot?.look) return dust.devsTone;
    if (!slot.tone || slot.toneOf !== dust) {
      slot.tone = dust.toneOf(slot.look);
      slot.toneOf = dust;
    }
    return slot.tone;
  }

  function tone(dust) {
    if (!change) return showing === "devs" ? null : toneOf(showing, dust);
    const a = toneOf(change.from, dust);
    const b = toneOf(change.to, dust);
    const v = veil();
    return { knee: mix(a.knee, b.knee, v), bloom: mix(a.bloom, b.bloom, v), hot: mix(a.hot, b.hot, v),
             tint: mix(a.tint, b.tint, v), target: mix(a.target, b.target, v) };
  }

  function adapt(dt) {
    const now = performance.now();
    seen.frames += 1;
    if (now - seen.windowAt >= 1000) {
      seen.fps = seen.windowAt ? (seen.frames * 1000) / (now - seen.windowAt) : 0;
      seen.frames = 0;
      seen.windowAt = now;
    }
    const camera = presence.camera();
    const key = camera ? `${camera.s.toFixed(4)},${camera.cy.toFixed(1)}` : "";
    seen.still = key === seen.cameraKey ? seen.still + dt : 0;
    seen.cameraKey = key;
    if (!presence.stats.paced) seen.gap += (Math.min(100, dt * 1000) - seen.gap) * 0.05;
    // A density that did not bring the frames closer was not the cause (a phone saving power draws 30 a second), so
    // the sharper one comes back for good.
    if (seen.trial && !presence.stats.paced && !change && (seen.trial.age += dt) >= 2 && seen.still >= 0.5) {
      if (seen.gap > 0.85 * seen.trial.gap) {
        presence.setDprCap(seen.trial.from);
        seen.settled = true;
      }
      seen.trial = null;
    }
    const heavy = (presence.stats.workMs ?? 0) > SLOW_MS;
    const late = !presence.stats.paced && !seen.settled && !seen.trial && presence.dprCap() > 2 && seen.gap > LATE_MS;
    seen.slowFor = heavy || late ? seen.slowFor + dt : 0;
    // A lower density only between moves, so the grains never change size mid-flight.
    const next = DENSITIES[DENSITIES.indexOf(presence.dprCap()) + 1];
    if (next && seen.slowFor >= 1 && seen.still >= 0.5 && !change) {
      if (!heavy) seen.trial = { from: presence.dprCap(), gap: seen.gap, age: 0 };
      presence.setDprCap(next);
      seen.slowFor = 0;
    }
  }

  const provider = {
    get devs() { return showing === "devs" || change?.from === "devs"; },
    balance() {
      if (!change) return BALANCE[showing];
      return BALANCE[change.from] + (BALANCE[change.to] - BALANCE[change.from]) * veil();
    },
    frame() {
      const v = veil();
      const side = (name) => (!change ? null : name === change.to ? [v, 1] : name === change.from ? [v, 2] : null);
      const sets = [];
      for (const name of change ? [change.from, change.to] : [showing]) {  // The old under the new.
        const slot = name === "devs" ? null : slots.get(name);
        if (!slot?.rows || !slot.look) continue;
        sets.push({ name, rows: slot.rows, count: slot.count, look: slot.look, active: 1792, ember: slot.ember,
                    veil: side(name) });
      }
      const devsVeil = change && (change.from === "devs" || change.to === "devs") ? side("devs") : null;
      const layerVeil = change && FLIGHTS[change.from] !== FLIGHTS[change.to] ? [v, FLIGHTS[change.to] ? 1 : 2] : null;
      return { devs: provider.devs, devsVeil, layerVeil, sets, tone, mix: provider.mix() };
    },
    // How much of each theme shows, adding up to 1.
    mix() {
      return change ? { [change.from]: 1 - veil(), [change.to]: veil() } : { [showing]: 1 };
    },
    mood(value) {
      command = value;
      level = null;
      worker?.postMessage({ type: "form", command: value });
    },
    level(value) {
      level = Math.round(value * 1000) / 1000;
      worker?.postMessage({ type: "form", command: `level ${level}` });
    },
    busy() {
      return Boolean(change) || [...slots.values()].some((s) => s.waiter) || inputs.open !== openTo ||
        (slots.size > 0 && (inputs.show_agents || inputs.open > 0));
    },
    paced(dt) {
      if (change) {
        change.age += dt;
        if (change.age >= VEIL) finish();
      }
      inputs.open += (openTo - inputs.open) * (1 - Math.exp(-5 * dt));
      if (Math.abs(openTo - inputs.open) < 0.002) inputs.open = openTo;
      requestRows();
      adapt(dt);
    },
  };

  return {
    // name: devs, koi-pond or neo. options: transition ("disperse", the default, or "none"), manifest (else fetched
    // from /themes/<name>/manifest.json) and picks (the owner's icon choices). Resolves once the change has played.
    setTheme(name, options = {}) {
      const to = ALIASES[name] ?? name;
      if (!(to in BALANCE)) return Promise.reject(new Error(`RookDust: no theme named ${name}`));
      wanted = to;
      const run = queue.then(() => switchTo(to, options));
      queue = run.catch(() => {});
      return run;
    },
    // The page's camera, as RookPresence.setCamera: {s, cy, rx, ry} in CSS px. The theme's balance goes on top.
    setCamera(value) {
      presence.setCamera(value);
    },
    // Koi Pond's inputs: open (0 to 1, the pond's agents out), closing, show_agents and family (colours by agent).
    setInputs(values) {
      const { open, ...rest } = values;
      Object.assign(inputs, rest);
      if (Number.isFinite(open)) openTo = Math.max(0, Math.min(1, open));
      presence.wake();
    },
    // Koi Pond's agents: {agents: [{id, family, seed, children, name_half, landed}], fit: {scale, rx, ry, y, left,
    // right}, hero_y}, in form units. Effects: {kind: launch, send, report, complete or hover, id}.
    roster(value) {
      roster = value;
      worker?.postMessage({ type: "roster", value });
      presence.wake();
    },
    effect(value) { worker?.postMessage({ type: "effect", value }); presence.wake(); },
    // Koi Pond's placements for names and taps (form units about Rook), from the theme whose names show.
    layout() {
      const name = change && change.age / VEIL < 0.45 ? change.from : showing;
      return slots.get(name)?.layout ?? null;
    },
    // Names fade out over the first 45% of a change and back over the rest.
    labelAlpha() {
      if (!change) return 1;
      const p = Math.min(1, change.age / VEIL);
      return p < 0.45 ? 1 - p / 0.45 : (p - 0.45) / 0.55;
    },
    labelTheme() { return change && change.age / VEIL < 0.45 ? change.from : showing; },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    theme: () => showing,
    changing: () => (change ? { from: change.from, to: change.to, progress: veil() } : null),
    stats() {
      const dust = presence.gl();
      return { theme: showing, changing: change ? { from: change.from, to: change.to, progress: veil() } : null,
               fps: Math.round(seen.fps * 10) / 10, frameMs: presence.stats.frameMs ?? 0,
               workMs: presence.stats.workMs ?? 0, drawMs: presence.stats.drawMs ?? 0,
               worker: { running: Boolean(worker), p50: seen.p50, p99: seen.p99, memory: seen.memory },
               dprCap: presence.dprCap(), gl: Boolean(dust), half: dust?.half ?? null, probe: dust?.probe?.value ?? null,
               warmMs: { ...seen.warm }, slots: [...slots.keys()], errors: seen.errors, error: seen.error };
    },
  };
})();
window.RookDust = RookDust;
