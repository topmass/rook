// The place Rook lives in: the ground behind it, one small shadow for each flight, and the edge of the bar. Each theme has
// its own. Devs is a breath of light in the black, Koi Pond is deep water and Neo is night glass with a horizon.
//
// A ground is painted once and then only moved, so it costs a frame nothing. The shadows swim on the browser's own
// compositor. The bar's canvas is drawn again only while something in it moves. app.js calls camera() when the view
// moves, step() once a frame, and tap(), theme() and flights() when those things happen.
"use strict";

const RookSurface = (() => {
  const { mix, clamp, smooth } = window.RookMotion;
  const NAMES = ["devs", "koi-pond", "neo"];
  const CHANGE = 0.65;  // Seconds from one theme's surface to the next.
  const EXTRA = 160;  // How far the ground reaches past the screen, for the view that moves it most.
  const QUIET = window.rookCheckPresence === "quiet";  // The checks test the page, not its pixels (see presence.js).
  const easeOut = (t) => 1 - (1 - clamp(t)) ** 3;
  const weights = { devs: 1, "koi-pond": 0, neo: 0 };
  let now = "devs", from = null, age = CHANGE;
  let ground, edge, haze, pen, W = 0, H = 0, unit = 1, middle = 366, DPR = 1;

  /* ---- The grounds ---- */
  const HEAD = `#version 300 es
precision highp float;
precision highp int;
out vec4 result;
uniform vec2 size;
uniform vec3 ring[2];  // Koi Pond: each ring's middle and reach.
uniform float px;
float h21(vec2 p) {
  uvec2 q = uvec2(ivec2(floor(p))) * uvec2(1597334677u, 3812015801u);
  uint n = (q.x ^ q.y) * 1597334677u;
  n ^= n >> 15u; n *= 2246822519u; n ^= n >> 13u;
  return float(n >> 8u) / 16777216.0;
}
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + 1.0), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + 17.0; a *= 0.5; }
  return s;
}
vec3 shade(vec2 p, float wide);
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / px;
  vec3 c = shade(p, size.x / px);
  c += (h21(gl_FragCoord.xy) + h21(gl_FragCoord.yx + 7.0) - 1.0) / 255.0;
  result = vec4(c, 1.0);
}`;
  // Pond water seen from above: light folds into a net near the surface and dies with depth.
  const WATER = `
float net(vec2 p) {
  float t = 2.7, c = 1.0;
  vec2 q = mod(p * 6.28318, 6.28318) - 250.0, i = q;
  for (int n = 0; n < 5; n++) {
    float k = t * (1.0 - 3.5 / float(n + 1));
    i = q + vec2(cos(k - i.x) + sin(k + i.y), sin(k - i.y) + cos(k + i.x));
    c += 1.0 / length(vec2(q.x / (sin(i.x + k) / 0.005), q.y / (cos(i.y + k) / 0.005)));
  }
  c = 1.17 - pow(c / 5.0, 1.4);
  return pow(abs(c), 8.0);
}
vec3 shade(vec2 p, float wide) {
  vec2 slope = vec2(0.0);
  float crest = 0.0;
  for (int i = 0; i < 2; i++) {
    vec2 v = p - ring[i].xy;
    float d = length(v), reach = ring[i].z, f = i == 0 ? 1.0 : 0.55;
    float env = exp(-pow(d / reach, 2.0) * 1.6) * smoothstep(0.0, reach * 0.12, d), w = sin(d * (0.17 - 0.045 * d / reach));
    slope += normalize(v + 1e-4) * w * env * f;
    crest += pow(max(0.0, w), 6.0) * env * f;
  }
  vec2 u = p / wide;
  float light = smoothstep(1.35, -0.1, length((u - vec2(0.22, -0.06)) * vec2(0.95, 0.62)));
  vec3 c = mix(vec3(0.006, 0.030, 0.038), vec3(0.012, 0.112, 0.124), smoothstep(0.0, 0.62, light));
  c = mix(c, vec3(0.050, 0.270, 0.268), pow(light, 2.6) * 0.8);
  c *= 0.82 + 0.36 * fbm(u * vec2(3.0, 2.2) + slope * 0.05);
  float k = net(u * 0.78 + slope * 0.022 + 0.07 * vec2(fbm(u * 3.0), fbm(u * 3.0 + 9.0)));
  c += vec3(0.42, 0.86, 0.80) * min(k, 1.2) * 0.30 * pow(light, 1.5);
  c += vec3(0.62, 0.94, 0.90) * crest * 0.115 * (0.35 + light);
  c += vec3(0.30, 0.62, 0.60) * dot(slope, normalize(vec2(-0.6, -0.8))) * 0.055 * (0.4 + light);
  return pow(max(c, 0.0), vec3(0.78));
}`;
  // Night glass: black, lit by the folds of light a prism throws. The colors part only at the edges.
  const NIGHT = `
vec3 hue(float t) { return max(vec3(0.0), vec3(1.5 - abs(t * 4.0 - 0.55) * 1.05, 1.35 - abs(t * 4.0 - 1.95) * 0.95, 1.45 - abs(t * 4.0 - 3.35))); }
vec3 fold(vec2 u, float y0, float amp, float fr, float ph, float part, float fall) {
  vec3 r = vec3(0.0), n = vec3(0.0);
  float b = y0 + amp * sin(u.x * fr + ph) + 0.09 * (vn(u * 1.5 + ph) - 0.5);
  for (int i = 0; i < 13; i++) {
    float t = float(i) / 12.0, g = b + (0.5 - t) * part - u.y, e = max(g, 0.0);
    vec3 h = hue(t);
    n += h;
    r += h * smoothstep(-0.0012, 0.0026, g) * (0.035 * exp(-e * fall) + 0.16 * exp(-e * fall * 6.0) + 0.95 * exp(-e * 95.0));
  }
  return r / n;
}
vec3 shade(vec2 p, float wide) {
  vec2 u = p / wide;
  float light = smoothstep(1.42, -0.05, length((u - vec2(0.14, -0.02)) * vec2(0.78, 0.66)));
  vec3 c = mix(vec3(0.0050, 0.0064, 0.0088), vec3(0.024, 0.031, 0.041), light);
  c += vec3(0.030, 0.040, 0.055) * smoothstep(0.38, 0.8, fbm(vec2(u.x * 1.3 + u.y * 0.9, u.y * 2.6 - u.x * 0.7) * 1.5 + 4.0)) * light;
  float along = 0.25 + 0.75 * vn(vec2(u.x * 2.6 + 1.0, 3.0));
  c += fold(u, 0.375, 0.105, 2.3, 0.35, 0.020, 5.5) * pow(light, 1.3) * 0.62 * along;
  c += fold(u, 0.505, -0.125, 2.0, 1.35, 0.030, 6.0) * pow(light, 1.6) * 0.50 * (1.2 - along * 0.6);
  c += fold(u, 0.305, 0.055, 3.1, 2.2, 0.013, 8.0) * pow(light, 1.3) * 0.34;
  return pow(max(c, 0.0), vec3(0.80));
}`;
  const SCENES = { "koi-pond": WATER, neo: NIGHT };
  const frame = () => new Promise((done) => (document.hidden ? setTimeout(done, 16) : requestAnimationFrame(done)));

  // Paints a ground on a canvas of its own, a strip each frame, and gives the graphics memory back.
  async function paint(name) {
    const px = Math.min(2, devicePixelRatio || 1), c = document.createElement("canvas");
    c.width = Math.round(W * px);
    c.height = Math.round((H + EXTRA) * px);
    const gl = QUIET ? null : c.getContext("webgl2", { antialias: false, depth: false, preserveDrawingBuffer: true });
    if (!gl) return null;
    const soon = gl.getExtension("KHR_parallel_shader_compile"), p = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }`], [gl.FRAGMENT_SHADER, HEAD + SCENES[name]]]) {
      const s = gl.createShader(kind);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    while (soon && !gl.isContextLost() && !gl.getProgramParameter(p, soon.COMPLETION_STATUS_KHR)) await frame();
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      console.warn("Rook ground:", name, ...gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)));
      return null;
    }
    gl.useProgram(p);
    gl.uniform2f(gl.getUniformLocation(p, "size"), c.width, c.height);
    gl.uniform1f(gl.getUniformLocation(p, "px"), px);
    gl.uniform3fv(gl.getUniformLocation(p, "ring"),
      [70 * unit, middle - 36 * unit, 300 * unit, 330 * unit, middle + 104 * unit, 150 * unit]);
    gl.enable(gl.SCISSOR_TEST);
    const strips = 10, tall = Math.ceil(c.height / strips);
    for (let i = 0; i < strips; i++) {
      gl.scissor(0, i * tall, c.width, tall);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      await frame();
    }
    const out = document.createElement("canvas");
    out.width = c.width;
    out.height = c.height;
    out.getContext("2d", { alpha: false }).drawImage(c, 0, 0);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return out;
  }

  const grounds = new Map();  // The theme's name: its canvas, or the promise of one.
  let painted = "";
  function groundOf(name) {
    if (!SCENES[name] || !W) return;
    if (grounds.has(name)) return;
    const size = painted;
    grounds.set(name, null);
    paint(name).then((c) => {
      if (!c || size !== painted) return;
      c.className = "ground-layer";
      ground.prepend(c);
      grounds.set(name, c);
      c.style.opacity = "0";
      c.animate([{ opacity: 0 }, { opacity: weights[name] }], { duration: 300 });
      show();
    }).catch((error) => console.warn("Rook ground:", error));
  }

  // Light worked out pixel by pixel, with a little noise so that no step of it shows. draw(x, y) gives [r, g, b, dark],
  // 0 to 1, with x and y in px of the screen.
  function light(cls, wide, tall, sx, sy, draw) {
    const c = document.createElement("canvas");
    c.className = cls;
    c.width = Math.round(wide * sx);
    c.height = Math.round(tall * sy);
    c.style.inlineSize = `${wide}px`;
    c.style.blockSize = `${tall}px`;
    const x = c.getContext("2d"), image = x.createImageData(c.width, c.height), d = image.data;
    for (let j = 0, k = 0; j < c.height; j++) for (let i = 0; i < c.width; i++, k += 4) {
      const [r, g, b, dark] = draw((i + 0.5) / sx, (j + 0.5) / sy), a = Math.max(r, g, b), noise = Math.random() + Math.random() - 1;
      const seen = Math.max(a, dark) * 255 + (a > 0.0005 ? noise : 0), n = Math.max(1, Math.round(seen));
      d[k] = 255 * 255 * r / n; d[k + 1] = 255 * 255 * g / n; d[k + 2] = 255 * 255 * b / n; d[k + 3] = seen < 0.5 ? 0 : n;
    }
    x.putImageData(image, 0, 0);
    return c;
  }

  let breath, horizon;
  const BREATH = 900, LIP = 90;  // Heights in px: the breath of light, and what the horizon's layer holds above the line.
  function lights() {
    breath?.remove();
    horizon?.remove();
    const srgb = (v) => v ** (1 / 2.2), base = srgb(0.0008);
    breath = light("ground-light", 2 * W, BREATH, 0.5, 0.5, (x, y) => {
      const d = Math.hypot(x - W, (y - BREATH / 2) * 1.18) / (300 * unit), e = Math.exp(-d * d * 1.5);
      const v = Math.max(0, srgb(0.0008 + 0.0056 * e) - base - 0.0015);
      return [v * 0.985, v * 0.99, v * 1.04, 0];
    });
    const hue = (t) => [1.5 - Math.abs(t * 4 - 0.55) * 1.05, 1.35 - Math.abs(t * 4 - 1.95) * 0.95, 1.45 - Math.abs(t * 4 - 3.35)].map((v) => Math.max(0, v));
    const tall = Math.max(LIP + 200, H - middle + 100);
    horizon = light("ground-light", W, tall, 0.25, Math.min(3, devicePixelRatio || 1), (x, y) => {
      const u = x / W, k = (y - LIP) / 412, mid = Math.exp(-(((u - 0.5) * 2.3) ** 2)), below = k > 0;
      const out = below ? [0.060, 0.078, 0.105].map((v) => v * Math.exp(-k * 6.5) * mid) : [0.030, 0.040, 0.056].map((v) => v * Math.exp(k * 9) * mid);
      if (Math.abs(k) < 0.02) {
        const rim = [0, 0, 0], sum = [0, 0, 0];
        for (let i = 0; i < 9; i++) {
          const h = hue(i / 8), q = Math.exp(-((k - (i / 8 - 0.5) * 0.010) ** 2) * 160000);
          for (let n = 0; n < 3; n++) { rim[n] += h[n] * q; sum[n] += h[n]; }
        }
        for (let n = 0; n < 3; n++) out[n] += rim[n] / sum[n] * 1.1 * mid * mid;
      }
      return [...out.map((v) => Math.min(1, v ** 0.8)), below ? 0.34 * smooth(0, 0.004, k) : 0];
    });
    ground.append(breath, horizon);
  }

  function show() {
    for (const [name, c] of grounds) if (c) shown(c, weights[name]);
    place();
  }
  function shown(el, opacity) {
    el.style.opacity = opacity.toFixed(3);
    el.style.visibility = opacity > 0.002 ? "visible" : "hidden";
  }

  // Where the camera looks: cy, Rook's middle; plane, the top of the surface below it; zoom, 1 with Rook alone; alone, how
  // much Rook has the screen to itself.
  const eye = { cy: 366, plane: 502, zoom: 1, alone: 1 };
  function camera(view) {
    Object.assign(eye, view);
    place();
  }
  function place() {
    if (!breath) return;
    const y = -(middle - eye.cy) * 0.5;
    for (const c of grounds.values()) if (c) c.style.transform = `translate3d(0,${y.toFixed(2)}px,0)`;
    schoolEl.style.transform = `translate3d(0,${(y * 1.3).toFixed(2)}px,0)`;
    breath.style.transform = `translate3d(${(-W / 2).toFixed(2)}px,${(eye.cy - BREATH / 2).toFixed(2)}px,0) scale(${Math.max(0.5, eye.zoom).toFixed(4)})`;
    shown(breath, weights.devs);
    horizon.style.transform = `translate3d(0,${(eye.plane - LIP).toFixed(2)}px,0)`;
    shown(horizon, weights.neo * smooth(0.5, 1, eye.alone));
  }

  /* ---- The flights' shadows: one for each flight, and a smaller one beside it for each helper. No names. ---- */
  const CAST = { "koi-pond": { ink: "#000a0d", blur: 2.3, deep: 0.86 }, neo: { ink: "#000102", blur: 0.8, deep: 0.96 } };
  const SHAPE = {
    // A koi far below, seen from above, its nose to the right.
    "koi-pond"(x, len, bend) {
      const fill = (points) => {
        x.beginPath();
        points.forEach(([u, v], i) => x[i ? "lineTo" : "moveTo"](u * len, (v + bend * (u - 0.1) * (u - 0.1)) * len));
        x.closePath();
        x.fill();
      };
      const body = Array.from({ length: 25 }, (_, i) => {
        const t = i / 24;
        return [0.5 - t * 0.82, 0.125 * Math.sin(Math.PI * Math.min(1, t ** 0.62)) ** 0.8 * (1 - 0.35 * t) + 0.012];
      });
      fill([...body, ...body.slice().reverse().map(([u, v]) => [u, -v])]);
      fill([[-0.26, 0.02], [-0.4, 0.05], [-0.6, 0.15], [-0.53, 0.02], [-0.58, -0.11], [-0.4, -0.05], [-0.26, -0.02]]);
      for (const m of [1, -1]) fill([[0.2, 0.09 * m], [0.1, 0.2 * m], [-0.02, 0.27 * m], [0.02, 0.15 * m], [0.08, 0.09 * m]]);
    },
    // A sliver that passes between the light and the glass.
    neo(x, len) {
      x.beginPath();
      x.moveTo(len * 0.56, 0);
      x.quadraticCurveTo(0, -len * 0.19, -len * 0.56, 0);
      x.quadraticCurveTo(0, len * 0.19, len * 0.56, 0);
      x.fill();
    },
  };
  function shadow(theme, len, bend) {
    const c = document.createElement("canvas"), px = Math.min(2, devicePixelRatio || 1), box = Math.ceil(len * 1.35) + 16;
    const { ink, blur, deep } = CAST[theme], x = c.getContext("2d", {}), far = 4096;
    c.className = "shadow-art";
    c.width = c.height = box * px;
    c.style.inlineSize = c.style.blockSize = `${box}px`;
    // The shape is drawn off the canvas and only its blurred shadow falls on it, which every browser can do.
    const cast = (color, soft, dy) => {
      x.setTransform(px, 0, 0, px, (box / 2) * px - far, (box / 2 + dy) * px);
      x.shadowColor = color;
      x.shadowBlur = soft * 2 * px;
      x.shadowOffsetX = far;
      SHAPE[theme](x, len, bend);
    };
    if (theme === "neo") {  // A thread of light on the edge that faces the light, its colors a hair apart.
      x.globalCompositeOperation = "lighter";
      for (const [color, dy] of [["#ff4a3648", -1.15], ["#3dff8f48", -0.8], ["#4a74ff48", -0.45]]) cast(color, 0.5, dy);
      x.globalCompositeOperation = "source-over";
    }
    x.globalAlpha = deep;
    cast(ink, blur, 0);
    return c;
  }

  // Each one's own slow loop: its middle and size as shares of the screen, its tilt, the seconds it takes, where it starts.
  const LOOPS = [
    { x: 0.52, y: 0.31, w: 0.42, h: 0.20, tilt: 0.25, s: 74, at: 0.90, len: 62, bend: 0.5, way: 1 },
    { x: 0.40, y: 0.30, w: 0.34, h: 0.15, tilt: -0.5, s: 62, at: 0.55, len: 50, bend: -0.5, way: -1 },
    { x: 0.46, y: 0.50, w: 0.40, h: 0.17, tilt: 0.15, s: 83, at: 0.42, len: 66, bend: 0.45, way: 1 },
    { x: 0.58, y: 0.47, w: 0.33, h: 0.21, tilt: -0.3, s: 69, at: 0.15, len: 48, bend: -0.5, way: -1 },
  ];
  const YOUNG = [[-38, 24, 27, 0.2], [-6, 38, 24, -0.2]];  // A helper: beside its flight, its length and its own turn.
  function swim(theme, seat) {
    const { x, y, w, h, tilt, s, at, way } = LOOPS[seat], steps = 48, points = [];
    for (let i = 0; i <= steps; i++) {
      const a = (at + way * i / steps) * 6.28318, u = w * W * Math.cos(a), v = h * H * (Math.sin(a) + 0.22 * Math.sin(2 * a + seat));
      points.push([x * W + u * Math.cos(tilt) - v * Math.sin(tilt), y * H + u * Math.sin(tilt) + v * Math.cos(tilt)]);
    }
    let turn = 0;
    const frames = points.map(([px, py], i) => {
      const [ax, ay] = points[(i + steps - 1) % steps], [bx, by] = points[(i + 1) % steps];
      let a = theme === "neo" ? -0.35 + 0.55 * Math.sin((i / steps) * 6.28318 + seat * 2) : Math.atan2(by - ay, bx - ax);
      if (i) a += Math.round((turn - a) / 6.28318) * 6.28318;
      turn = a;
      return { transform: `translate3d(${px.toFixed(1)}px,${py.toFixed(1)}px,0) rotate(${a.toFixed(3)}rad)` };
    });
    return [frames, { duration: s * 1000 * (theme === "neo" ? 1.35 : 1), iterations: Infinity }];
  }

  const schoolEl = document.createElement("div");
  schoolEl.className = "school";
  const school = new Map();  // The flight's id: { el, seat, theme, size, young }.
  let up = [], casting = true;
  function flights(list) {
    if (list) up = list;
    const want = casting && CAST[now] && W ? up.slice(0, LOOPS.length) : [], still = window.RookMotion.reduced();
    for (const [id, one] of school) {
      const flight = want.find((f) => f.id === id);
      if (flight && one.theme === now && one.size === W && one.still === still && one.young === Math.min(2, flight.helpers)) continue;
      school.delete(id);
      one.el.animate({ opacity: 0 }, { duration: 500, fill: "forwards" }).finished.then(() => one.el.remove(), () => one.el.remove());
    }
    for (const { id, helpers } of want) {
      if (school.has(id)) continue;
      const taken = new Set([...school.values()].map((one) => one.seat)), seat = LOOPS.findIndex((_, i) => !taken.has(i));
      const el = document.createElement("div"), { len, bend, s, at } = LOOPS[seat], young = Math.min(2, helpers);
      el.className = "shadow";
      const add = (long, dx, dy, turn, i) => {
        const art = shadow(now, long * unit, bend), half = parseFloat(art.style.inlineSize) / 2, sway = now === "neo" ? 0.05 : 0.13;
        art.style.translate = `${(dx * unit - half).toFixed(1)}px ${(dy * unit - half).toFixed(1)}px`;
        art.style.rotate = `${turn}rad`;
        if (!still) art.animate([{ transform: `skewY(${-sway}rad)` }, { transform: `skewY(${sway}rad)` }],
          { duration: (1500 + 9 * long + 170 * i) * (now === "neo" ? 2.4 : 1), iterations: Infinity, direction: "alternate", easing: "ease-in-out", delay: -900 * seat - 400 * i });
        el.append(art);
      };
      add(len, 0, 0, 0, 0);
      YOUNG.slice(0, young).forEach(([dx, dy, long, turn], i) => add(long, dx, dy, turn, i + 1));
      schoolEl.append(el);
      const path = el.animate(...swim(now, seat));
      path.currentTime = ((up.findIndex((f) => f.id === id) * 7) % s) * 1000 * at;
      if (still) path.pause();
      el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 900 });
      school.set(id, { el, seat, theme: now, size: W, young, still });
    }
  }

  /* ---- The edge of the bar ---- */
  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  // bar: its tint. side, glow: the edge's colors at the sides and in the middle.
  // rim: the edge's strength in the middle and at the sides, the width of the middle, and its light in the air above.
  const BAR = {
    devs: { bar: rgb("#070606"), side: rgb("#77726a"), glow: rgb("#f0a53a"), rim: [0.73, 0.335, 108, 0.45], hear: [0.98, 0.35, 120, 0.9] },
    "koi-pond": { bar: rgb("#08292f"), side: rgb("#a9dcd4"), glow: rgb("#e9fffa"), rim: [0.80, 0.42, 110, 0], hear: [0.80, 0.42, 110, 0] },
    neo: { bar: rgb("#0b0e12"), side: rgb("#b8c6dc"), glow: rgb("#ffffff"), rim: [0.84, 0.48, 130, 0], hear: [0.84, 0.48, 130, 0] },
  };
  const pulse = (s, up, down) => (s < 0 ? 0 : smooth(0, 1, s / up) * Math.exp(-Math.max(0, s - up) / down));
  const voice = (d) => Math.exp(-((d / 128) ** 2));
  const quiet = (d) => 0.35 + 0.65 * Math.min(1, Math.abs(d) / 40);
  const wave = (d, t, a, b) => { const e = voice(d); return e * 16 - Math.sin((d + 206) * 0.105 - t * a) * Math.sin((d + 206) * 0.031 + 1.1 + t * b) * 13 * e * quiet(d); };
  // How high the edge stands d px from the middle. half: half the bar's width. t: seconds. loud: how high the voice lifts it.
  const LINE = {
    // One arc of one circle: the limb of a dark world that Rook lights.
    devs(d, half, t, hear, loud) {
      const r = (half * half + 961) / 62, rest = Math.abs(d) < half ? Math.sqrt(r * r - d * d) - (r - 31) : 0;
      if (!hear) return rest;
      const e = voice(d);
      return rest + hear * (-5 * e + loud * e * e * (5.5 * Math.cos(d * 0.088 + Math.sin(t * 1.7) * 1.6) * (0.7 + 0.3 * Math.cos(t * 5.1)) + 2.6 * Math.sin(d * 0.143 + 0.5 + t * 2.9)));
    },
    // Water that swells over Talk.
    "koi-pond"(d, half, t, hear, loud) {
      let y = 21 * Math.exp(-(Math.abs(d / 86) ** 3.4));
      if (hear) y = mix(y, loud * wave(d, t, 3.4, 1.3), hear);
      for (const { x, at } of taps) {
        const s = t - at;
        if (s < 0 || s > 2) continue;
        const off = Math.abs(d - x), far = off - 135 * s;
        y += 3.6 * Math.exp(-((off / 30) ** 2)) * pulse(s, 0.13, 0.20) + 1.9 * Math.cos(far / 7) * Math.exp(-((far / 22) ** 2)) * Math.exp(-s / 0.5) * smooth(0, 0.12, s);
      }
      return y;
    },
    // One shallow lens.
    neo(d, half, t, hear, loud) {
      const rest = 21 * Math.max(0, 1 - (d / half) ** 2) ** 2.2;
      return hear ? mix(rest, 0.9 * loud * wave(d, t, 3.8, 1.5), hear) : rest;
    },
  };
  // How far Neo's red and blue stand from green.
  function parting(d, half, t, hear) {
    let part = 0.12 + 0.75 * Math.abs(d) / half;
    if (hear) part = mix(part, 0.5 + 5 * voice(d) * Math.sin((d + 206) * 0.045 + 0.6 + t * 1.8), hear);
    for (const { x, at } of taps) part += 3.4 * Math.exp(-(((d - x) / 34) ** 2)) * pulse(t - at, 0.09, 0.24);
    return part;
  }

  let taps = [];  // Where a finger landed: { x from the middle, y from the edge, at, seed }.
  let hear = 0, loud = 0.6, stale = true, odd = false, clock = 0;
  function tap(x, y) {
    taps = [...taps.slice(-3), { x: x - W / 2, y, at: clock, seed: Math.random() * 1e6 }];
  }

  const HOT = [[0, [255, 214, 138]], [0.22, [246, 170, 62]], [0.6, [222, 128, 34]], [1, [176, 84, 20]]];
  function heat(t) {
    const k = HOT.findIndex(([at], i) => i === HOT.length - 1 || t <= HOT[i + 1][0]), [a, p] = HOT[k], [b, q] = HOT[Math.min(k + 1, HOT.length - 1)];
    return p.map((v, i) => Math.round(mix(v, q[i], b > a ? clamp((t - a) / (b - a)) : 0)));
  }
  const dice = (s) => () => { s = Math.sin(s * 127.1 + 311.7) * 43758.5453; return (s -= Math.floor(s)); };
  // Flecks leave the metal where a finger struck it.
  function flecks({ x, y, at, seed }, share) {
    const rnd = dice(seed);
    for (let i = 0; i < 9; i++) {
      const [start, wait, long, high, side, size, low] = Array.from({ length: 7 }, rnd);
      const u = (clock - at - 0.10 - 0.20 * wait) / (0.55 + 0.60 * long);
      if (u <= 0 || u >= 1) continue;
      const r = (0.75 + 0.75 * size ** 2) * (1 - 0.35 * u) * 1.15;
      pen.fillStyle = `rgba(${heat(u)},${(share * Math.min(1, u / 0.12) * (1 - u) ** 1.2).toFixed(3)})`;
      pen.fillRect(x + (start - 0.5) * 17 + (side - 0.5) * 9 * easeOut(u) + 1.2 * Math.sin(u * 7 + i) - r / 2, y + 2 - 9 * low - (13 + 17 * high) * easeOut(u * 0.9) - r / 2, r, r);
    }
  }
  // Two rings on the water, seen a little from the side.
  function rings({ x, y, at }, share) {
    for (const [wait, size, light] of [[0.04, 34, 0.50], [0.20, 25, 0.30]]) {
      const u = (clock - at - wait) / 1.05;
      if (u <= 0 || u >= 1) continue;
      const r = 9 + size * easeOut(u);
      pen.lineWidth = 1.1 - 0.7 * u;
      pen.strokeStyle = `rgba(226,255,249,${(share * light * (1 - u) ** 1.6).toFixed(3)})`;
      pen.beginPath();
      pen.ellipse(x, y + 3, r, r * 0.46, 0, 0, 7);
      pen.stroke();
    }
  }

  const ROOM = 62;  // The canvas reaches this far above the edge at the screen's sides.
  const HAZE = 0.5;  // What the bar does to the air above it is soft, so its own canvas is half as fine.
  function draw(soft) {
    const half = W / 2, bend = Math.min(half, 300), tall = edge.height / DPR, live = NAMES.filter((n) => weights[n] > 0.001);
    const sum = (f) => live.reduce((all, n) => { const v = f(BAR[n], n); return all ? all.map((a, i) => a + weights[n] * v[i]) : v.map((a) => a * weights[n]); }, null);
    const bar = sum((m) => m.bar), side = sum((m) => m.side), glow = sum((m) => m.glow);
    const rim = sum((m) => m.rim.map((v, i) => mix(v, m.hear[i], hear))), night = weights.neo, day = weights.devs;
    pen.setTransform(DPR, 0, 0, DPR, half * DPR, ROOM * DPR);
    pen.clearRect(-half, -ROOM, W, tall);
    const heights = [], parts = [];
    for (let d = -half; d <= half + 1.9; d += 2) {
      heights.push(live.reduce((y, n) => y + weights[n] * LINE[n](d, bend, clock, hear, loud), 0));
      parts.push(night > 0.001 ? night * parting(d, half, clock, hear) : 0);
    }
    const trace = (k = 0) => { heights.forEach((y, i) => pen[i ? "lineTo" : "moveTo"](i * 2 - half, -y - k * parts[i])); };
    const paint = (light, strength, over = 1) => {
      const f = pen.createLinearGradient(-half, 0, half, 0);
      for (let i = 0; i <= 16; i++) {
        const d = (i / 8 - 1) * half, mid = Math.exp(-((d / rim[2]) ** 2)), c = light ?? side.map((v, k) => mix(v, glow[k], mid));
        f.addColorStop(i / 16, `rgba(${c.map(Math.round)},${clamp(strength(d, mid) * over).toFixed(4)})`);
      }
      return f;
    };
    // The bar shades what lies just above it, or lights it where the edge is a lamp.
    if (soft) {
      const fine = pen;
      pen = haze.getContext("2d");
      pen.setTransform(HAZE, 0, 0, HAZE, half * HAZE, ROOM * HAZE);
      pen.clearRect(-half, -ROOM, W + 2, tall + 2);
      pen.lineJoin = "round";
      pen.beginPath();
      trace();
      if (day < 0.999) {
        for (const wide of [8, 18, 40]) {
          pen.lineWidth = wide;
          pen.strokeStyle = `rgba(0,0,0,${(0.08 * (1 - day)).toFixed(3)})`;
          pen.stroke();
        }
      }
      if (rim[3] > 0.001) {
        // One blurred shadow of the line, cast from beyond the canvas: many faint strokes would show as bands.
        const far = 4 * W;
        pen.save();
        pen.translate(-far, 0);
        pen.shadowOffsetX = far * HAZE;
        pen.beginPath();
        trace();
        pen.strokeStyle = paint([255, 255, 255], (d, mid) => mid);
        for (const [wide, blur, k] of [[5, 9, 0.62], [16, 30, 0.42]]) {
          pen.lineWidth = wide;
          pen.shadowBlur = blur * HAZE;
          pen.shadowColor = `rgba(${glow.map(Math.round)},${(k * rim[3]).toFixed(3)})`;
          pen.stroke();
        }
        pen.restore();
      }
      pen = fine;
    }
    pen.lineJoin = "round";
    pen.beginPath();
    trace();
    pen.lineTo(half, tall);
    pen.lineTo(-half, tall);
    pen.closePath();
    pen.fillStyle = `rgb(${bar.map(Math.round)})`;
    pen.fill();
    const strike = (d) => taps.reduce((all, { x, at }) => all + Math.exp(-(((d - x) / 34) ** 2)) * pulse(clock - at, 0.10, 0.36), 0);
    const along = (d, mid) => mix(rim[1], rim[0], mid) + 0.55 * strike(d);
    pen.lineWidth = 1.05;
    if (night > 0.001) {
      pen.globalCompositeOperation = "lighter";
      for (const [color, k] of [[[255, 0, 0], 1], [[0, 255, 0], 0], [[0, 0, 255], -1]]) {
        pen.strokeStyle = paint(color, along, night * 0.92);
        pen.beginPath();
        trace(k);
        pen.stroke();
      }
      pen.globalCompositeOperation = "source-over";
    }
    if (night < 0.999) {
      pen.strokeStyle = paint(null, along, 1 - night);
      pen.beginPath();
      trace();
      pen.stroke();
    }
    for (const one of taps) {
      if (day > 0.001) flecks(one, day);
      if (weights["koi-pond"] > 0.001) rings(one, weights["koi-pond"]);
    }
  }

  /* ---- One frame. Gives back whether anything here still moves. ---- */
  function step(dt, state) {
    clock += dt;
    const listening = state.hear > 0.001 || hear > 0.001, turning = age < CHANGE;
    if (turning) {
      age = Math.min(CHANGE, age + dt);
      const k = smooth(0, CHANGE, age);
      for (const n of NAMES) weights[n] = mix(from[n], n === now ? 1 : 0, k);
      show();
    }
    hear = state.hear;
    loud = mix(loud, state.hear > 0.001 ? 0.45 + 1.5 * state.level : 0.6, 1 - Math.exp(-dt * 14));
    const touched = taps.length > 0;
    taps = taps.filter(({ at }) => clock - at < 1.6);
    if (!W || !(stale || turning || listening || touched)) return false;
    // The air follows the voice at half the pace of the edge. Its light is too soft to show the difference.
    odd = !odd;
    draw(stale || turning || odd);
    stale = false;
    return turning || listening || taps.length > 0;
  }

  function theme(name, animate = true) {
    if (!NAMES.includes(name) || name === now) return;
    from = { ...weights };
    now = name;
    age = !animate || window.RookMotion.reduced() ? CHANGE - 0.001 : 0;
    groundOf(name);
    flights();
  }

  // The screen's size: W and H in px, middle where Rook stands alone, unit the stage's scale (1 on a 412 px screen).
  function size(next) {
    DPR = Math.min(3, devicePixelRatio || 1);
    const tall = Math.max(next.H, next.W === W ? H : 0), changed = next.W !== W || tall !== H || next.middle > middle + 1;
    if (changed) {
      ({ W, unit, middle } = next);
      H = tall;
      painted = `${W}x${H}`;
      for (const c of grounds.values()) c?.remove();
      grounds.clear();
      lights();
      groundOf(now);
      flights();
      show();
    }
    const wide = Math.round(W * DPR), high = Math.round((next.bar + ROOM) * DPR);
    if (edge.width !== wide || edge.height !== high) {
      edge.width = wide;
      edge.height = high;
      haze.width = Math.ceil(wide / DPR * HAZE);
      haze.height = Math.ceil(high / DPR * HAZE);
      stale = true;
    }
  }

  function mount(els) {
    ({ ground, edge } = els);
    pen = edge.getContext("2d");
    haze = edge.cloneNode();
    haze.removeAttribute("id");
    edge.before(haze);
    ground.append(schoolEl);
  }

  return {
    mount, size, theme, camera, step, tap, flights, weights,
    get casting() { return casting; },
    set casting(on) { casting = Boolean(on); flights(); },
  };
})();
window.RookSurface = RookSurface;
