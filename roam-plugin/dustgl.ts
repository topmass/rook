// Rook's WebGL 2 renderer: this page's copy of DustGL in phone/presence.js, with its shaders kept line for line. Each
// grain is a soft sprite added into a half-float buffer, hot sparkles twinkle and glints catch the light, a Kawase glow
// goes on top and the warm tone curve brings it to the screen. Koi Pond and Neo draw through HERO, the port of koi_dust in
// scripts/particles/src/dust.wgsl. The dark glass below Rook and the embers come from phone/stillwater.js.

type Rgb = readonly [number, number, number];
export type Look = {
	sparkle_fraction: number; sparkle_boost: number; twinkle_rate: number; blue_max_share: number; energy_gain: number;
	spark_radius_px: number; spark_k: number; sprite_base_px: number; sprite_span_px: number; sprite_floor_px: number;
	sprite_far_floor_px: number; depth_size_gain: number; gaussian_k: number; glint_strength: number; streak_strength: number;
	bloom_strength: number; bloom_threshold: number; bloom_knee: number; bloom_tint: Rgb; tonemap_exposure: number;
	highlight_target: Rgb; highlight_knee: number; highlight_cap: number; dither_strength: number;
	dark: { tones_lin: readonly [Rgb, Rgb, Rgb]; accent_lin: Rgb; ember_lin: Rgb; spark_lin: Rgb };
};
/** The glow and the tone curve: bloom threshold and knee, strength and exposure, then highlight knee, cap and dither. */
export type Tone = {
	knee: readonly number[]; bloom: readonly number[]; hot: readonly number[]; tint: readonly number[]; target: readonly number[];
};
/** A theme change, from 0 to 1, and this theme's side of it: 1 arriving, 2 leaving. */
export type Veil = readonly [progress: number, side: 1 | 2];
/** One point of a helix strand: x, y, depth, brightness, voice level and fade. */
export type StrandPoint = readonly [number, number, number, number, number, number];
/** Each Devs grain's own brightness, gold tone and rank for the blue accent. */
export type Grains = { base: Float32Array; tone: Float32Array; blue: Float32Array };
export type DevsFrame = {
	/** Six floats a grain: x, y, light, depth, vx, vy. */
	rows: Float32Array; strands: readonly (readonly StrandPoint[])[];
	intensity: number; share: number; veil: Veil | null;
	/** Five floats an ember: x, y, side, light, age. */
	embers: Float32Array; emberCount: number; emberShare: number;
};
/** Twelve floats a row, as rook_theme_rows has them, and the theme's 51-row look. */
export type HeroSet = { rows: Float32Array; count: number; look: Float32Array; veil: Veil | null };
export type Frame = {
	devs: DevsFrame | null; sets: readonly HeroSet[]; tone: Tone; time: number; reduced: boolean;
	/** Device pixels to a CSS pixel, device pixels to a form unit, and the form's origin in device pixels from the top left. */
	dpr: number; scale: number; origin: readonly [number, number];
	/** How many times the glow halves the picture. Fixed for a stage size, so a zoom never changes its reach. */
	levels: number;
	/** The dark glass below Rook: its top in CSS pixels, its depth, and how much of Devs and Neo it shows. */
	glass: { top: number; depth: number; devs: number; neo: number };
};
export type Dust = { draw(frame: Frame): void };

export const toneOfLook = (look: Look): Tone => ({
	knee: [look.bloom_threshold, look.bloom_knee], bloom: [look.bloom_strength, look.tonemap_exposure],
	hot: [look.highlight_knee, look.highlight_cap, look.dither_strength], tint: look.bloom_tint, target: look.highlight_target,
});
/** The glow and tone of a theme's 51-row look (scripts/particles/src/pack.rs). */
export const toneOfRows = (l: Float32Array): Tone => ({
	knee: [l[189], l[190]], bloom: [l[188], l[191]], hot: [l[192], l[193], l[198]],
	tint: [l[168], l[169], l[170]], target: [l[172], l[173], l[174]],
});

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
uniform sampler2D hdr_tex, bloom_tex, glass_tex;
uniform float part;  // How far Neo's glass bends each colour.
uniform vec2 mid_px;  // Rook's middle, counted from the bottom left.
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
  vec4 hdr = texelFetch(hdr_tex, ivec2(gl_FragCoord.xy), 0), low = texture(glass_tex, uv);
  if (part > 0.0) {
    vec2 v = (gl_FragCoord.xy - mid_px) * part / vec2(textureSize(hdr_tex, 0));
    hdr.r = texture(hdr_tex, uv - v).r;
    hdr.b = texture(hdr_tex, uv + v).b;
  }
  vec3 rgb = hdr.rgb
           + u_bloom.x * mix(u_bloom_tint, vec3(0.86), smoothstep(0.45, 0.85, bl.b / max(bl.r, 1e-4))) * bl;
  float y = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  if (y <= 1e-5) { result = low; return; }
  float y_tm = 1.0 - exp(-u_bloom.y * y);
  float t_hot = y / (y + u_hot.x);
  float hot = min(u_hot.y, t_hot * t_hot * 0.88);
  vec3 htarg = mix(u_htarget, vec3(0.93, 0.95, 1.0), smoothstep(0.45, 0.85, rgb.b / max(rgb.r, 1e-4)));
  vec3 lin = rgb * (y_tm / max(y, 1e-5)) * (1.0 - hot) + htarg * (y_tm * hot);
  vec3 sr = vec3(srgb(lin.r), srgb(lin.g), srgb(lin.b));
  float tri = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))) * 2.0 - 1.0;
  sr = clamp(sr + vec3(sign(tri) * (1.0 - sqrt(1.0 - abs(tri))) * (0.5 / 255.0) * u_hot.z), 0.0, 1.0);
  float alpha = max(sr.r, max(sr.g, sr.b));
  result = vec4(sr, alpha) + low * (1.0 - alpha);
}`;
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
/** Adds a quarter of full light, for the check of the half-float target. */
const PROBE_FRAG = `#version 300 es
precision highp float;
out vec4 result;
void main() { result = vec4(0.25, 0.25, 0.25, 0.0); }`;
const LIGHT_GLSL = `
vec3 lin(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
vec3 srgb(vec3 c) { return mix(12.92 * c, 1.055 * pow(max(c, 0.0031308), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }`;
/** Embers: crisp squares that cool from pale gold to a low orange. */
const EMBER_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec4 a0;  // x, y, side in CSS px, light
layout(location = 1) in float a1;  // How far it has cooled.
uniform float scale, px, share;
uniform vec2 origin, size_px;
out vec2 v_at;
flat out float v_half;
flat out vec3 v_col;
${LIGHT_GLSL}
void main() {
  float h = max(0.6, 0.5 * a0.z * px);
  vec2 off = (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * (h + 1.0);
  v_at = off;
  v_half = h;
  float t = a1;
  vec3 c = t < 0.22 ? mix(vec3(1.0, 0.839, 0.541), vec3(0.965, 0.667, 0.243), t / 0.22)
    : t < 0.6 ? mix(vec3(0.965, 0.667, 0.243), vec3(0.871, 0.502, 0.133), (t - 0.22) / 0.38)
    : mix(vec3(0.871, 0.502, 0.133), vec3(0.690, 0.329, 0.078), (t - 0.6) / 0.4);
  v_col = lin(c) * a0.w * share * 1.35;
  vec2 p = (origin + a0.xy * scale + off) / size_px * 2.0 - 1.0;
  gl_Position = vec4(p.x, -p.y, 0.0, 1.0);
}`;
const EMBER_FRAG = `#version 300 es
precision highp float;
in vec2 v_at;
flat in float v_half;
flat in vec3 v_col;
out vec4 result;
void main() {
  vec2 e = clamp(v_half + 0.5 - abs(v_at), 0.0, 1.0);
  result = vec4(v_col * e.x * e.y, 0.0);
}`;
/** Rook's light a quarter as large: what the glass below sees of it. */
const SMALL_FRAG = `#version 300 es
precision highp float;
uniform sampler2D src;
uniform vec2 step_px;  // One step of four source pixels, in uv.
uniform float exposure;
out vec4 result;
vec3 seen(vec2 uv) {
  vec3 c = texture(src, uv).rgb;
  float m = max(c.r, max(c.g, c.b));
  return c * (1.0 - exp(-exposure * m)) / max(m, 1e-5);
}
void main() {
  vec2 uv = gl_FragCoord.xy * step_px, q = step_px * 0.25;
  result = vec4(0.25 * (seen(uv + q * vec2(-1.0, -1.0)) + seen(uv + q * vec2(1.0, -1.0)) + seen(uv + q * vec2(-1.0, 1.0)) + seen(uv + q)), 1.0);
}`;
const GLASS_FRAG = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D near_tex;
uniform vec2 size_css;  // The canvas in CSS px.
uniform float css;  // CSS px to one pixel here.
uniform vec4 place;  // The glass's top, Rook's middle x and y, and the glass's depth (1 is the phone's).
uniform vec2 kind;  // How much of Devs and Neo shows.
out vec4 result;
${LIGHT_GLSL}
vec3 near_at(vec2 p) { return texture(near_tex, vec2(p.x, size_css.y - p.y) / size_css).rgb; }
void main() {
  vec2 p = vec2(gl_FragCoord.x * css, size_css.y - gl_FragCoord.y * css);
  float k = place.w, g = p.y - place.x;
  vec3 light = vec3(0.0);
  // Devs stands over still, dark glass. The glass has no edge: its light comes up out of the black, softens as it goes
  // deeper and is gone before any word.
  if (kind.x > 0.001 && g > 0.0 && g < 130.0 * k) {
    float e = g / k, h = e / 0.80, r = (0.7 + 0.026 * h) * k, w = 0.0;
    vec3 s = vec3(0.0);
    for (int i = 0; i < 24; i++) {
      float t = (float(i) + 0.5) / 24.0, a = float(i) * 2.39996, q = exp(-t * 2.0);
      s += near_at(vec2(p.x, place.x - h * k) + r * sqrt(t) * vec2(cos(a), sin(a) * 1.9)) * q;
      w += q;
    }
    s /= w;
    float v = max(s.r, max(s.g, s.b));
    vec3 back = mix(vec3(1.0, 0.60, 0.22), vec3(1.0, 0.70, 0.32), smoothstep(0.05, 0.6, v));
    light += kind.x * srgb(back * v * 0.135 * smoothstep(2.0, 34.0, e) * exp(-pow(e / 54.0, 2.4)));
  }
  // Neo stands over a mirror of night glass.
  if (kind.y > 0.001 && g > 0.0 && g < 150.0 * k) {
    vec2 q = vec2(p.x, place.x - g), v = (q - place.yz) * 0.013;
    vec3 s = vec3(0.0);
    for (int i = 0; i < 9; i++) {
      float t = (float(i) + 0.5) / 9.0, a = float(i) * 2.39996;
      vec2 u = q + 1.7 * k * sqrt(t) * vec2(cos(a), sin(a));
      s += vec3(near_at(u - v).r, near_at(u).g, near_at(u + v).b);
    }
    light += kind.y * srgb(s / 9.0) * 0.42 * (1.0 - g / (150.0 * k));
  }
  result = vec4(light, max(light.r, max(light.g, light.b)));
}`;

/** The Devs grain: GRAIN_VERT and GRAIN_FRAG of phone/presence.js for the form's own grains. Its flights layer has no place here. */
function grainShaders(look: Look) {
	const f = (v: number) => v.toFixed(4);
	const v3 = (v: readonly number[]) => `vec3(${v.map(f).join(", ")})`;
	const { tones_lin: [t0, t1, t2], accent_lin, ember_lin, spark_lin } = look.dark;
	return [`#version 300 es
layout(location = 0) in vec4 a0;  // x, y, depth brightness, z
layout(location = 1) in vec2 a1;  // vx, vy
layout(location = 2) in vec3 a2;  // base, tone, blue rank
uniform int spark;
uniform float intensity, share, scale, u_time;
uniform vec2 origin, size_px;
out vec2 v_uv;
flat out vec3 v_col;
${VEIL_GLSL}
void main() {
  float b = a2.x;
  float d_val = a0.z;
  uint gid = uint(gl_InstanceID);
  bool is_spark = ((gid * 2654435761u) % 100u) < ${Math.round(look.sparkle_fraction * 100)}u;
  if (d_val <= 0.002 || (spark == 1 && !is_spark)) {
    gl_Position = vec4(-2.0, -2.0, 0.0, 1.0);
    v_uv = vec2(0.0);
    v_col = vec3(0.0);
    return;
  }
  float zi = clamp(a0.w, -1.0, 1.0);
  float tw = is_spark ? (0.68 + 0.56 * (0.5 + 0.5 * sin(u_time * ${f(look.twinkle_rate)} + float(gid) * 1.6180339887))) : 1.0;
  float rad;
  vec3 col;
  vec3 sp_col = ${v3(spark_lin)};
  float stretch = 0.0;
  vec2 vdir = vec2(1.0, 0.0);
  if (spark == 1) {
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
      col = t == 3 ? ${v3(accent_lin)} : t == 0 ? ${v3(t0)} : t == 1 ? ${v3(t1)} : ${v3(t2)};
      if (t < 3 && zi != 0.0) {  // The gold's warmth by depth.
        col.g = clamp(col.g * (1.0 + 0.12 * zi), 0.34, 0.95);
        col.b = clamp(col.b * (1.0 + 0.28 * zi), 0.03, 0.60);
      }
      col *= (0.38 + 0.50 * norm_b) * d_val * intensity * ${f(look.energy_gain)};
    }
    if (is_spark || t < 3) {
      float h1 = float((gid * 1597334677u) & 65535u) / 32768.0 - 1.0;
      float h2 = float((gid * 3812015801u) & 65535u) / 32768.0 - 1.0;
      vec3 nrm = normalize(vec3(a0.x / 52.0 + 0.55 * h1, a0.y / 52.0 + 0.55 * h2,
                                max(0.05, 0.65 + 0.55 * zi) + 0.25 * sin(u_time * 0.9 + float(gid) * 0.73)));
      float ndh = dot(nrm, vec3(-0.30, -0.42, 0.856));
      if (ndh > 0.55) col += vec3(1.0, 0.84, 0.44)
        * (pow(ndh, 20.0) * 1.45 * ${f(look.glint_strength)} * d_val * intensity * ${f(look.energy_gain)});
    }
    float spd = length(a1);
    if (spd > 18.0) {
      stretch = min(1.35, ((spd - 18.0) / 145.0) * ${f(look.streak_strength)});
      vdir = a1 / spd;
    }
  }
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vec2 centre = origin + a0.xy * scale;
  float r_maj = rad * (1.0 + stretch);
  float r_min = rad / sqrt(1.0 + 0.50 * stretch);
  vec2 offs = vdir * (corner.x * (r_maj + 0.5)) + vec2(-vdir.y, vdir.x) * (corner.y * (r_min + 0.5));
  vec2 p = (centre + offs) / size_px * 2.0 - 1.0;
  gl_Position = vec4(p.x, -p.y, 0.0, 1.0);
  v_uv = vec2(corner.x * ((r_maj + 0.5) / r_maj), corner.y * ((r_min + 0.5) / r_min));
  float lit = veil_lit(gid, centre);
  if (lit < 1.0) {
    col *= lit;
    v_uv /= mix(0.45, 1.0, lit);
  }
  v_col = col;
}`, `#version 300 es
precision highp float;
precision highp int;
in vec2 v_uv;
flat in vec3 v_col;
uniform int spark;
out vec4 result;
void main() {
  float u2 = dot(v_uv, v_uv);
  if (u2 >= 1.0) discard;
  result = vec4(v_col * (exp((spark == 1 ? -${f(look.spark_k)} : -${f(look.gaussian_k)}) * u2) * (1.0 - u2)), 0.0);
}`] as const;
}

/** Compiles the renderer on `canvas`, or returns null where WebGL 2 or a half-float buffer is missing. */
export function dustGL(canvas: HTMLCanvasElement, look: Look, grains: Grains): Dust | null {
	const gl = canvas.getContext("webgl2", {
		alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: "low-power",
	});
	// Many phones offer only the half-float extension. Either makes RGBA16F renderable.
	if (!gl || !(gl.getExtension("EXT_color_buffer_float") ?? gl.getExtension("EXT_color_buffer_half_float"))) return null;

	function program(vs: string, fs: string) {
		const p = gl!.createProgram();
		for (const [type, source] of [[gl!.VERTEX_SHADER, vs], [gl!.FRAGMENT_SHADER, fs]] as const) {
			const shader = gl!.createShader(type)!;
			gl!.shaderSource(shader, source);
			gl!.compileShader(shader);
			gl!.attachShader(p, shader);
			gl!.deleteShader(shader);
		}
		gl!.linkProgram(p);
		if (!gl!.getProgramParameter(p, gl!.LINK_STATUS)) {
			throw new Error(gl!.getAttachedShaders(p)?.map(each => gl!.getShaderInfoLog(each)).join("\n") || "link failed");
		}
		const u: Record<string, WebGLUniformLocation | null> = {};
		for (let k = gl!.getProgramParameter(p, gl!.ACTIVE_UNIFORMS) as number; k--;) {
			const name = gl!.getActiveUniform(p, k)!.name;
			u[name] = gl!.getUniformLocation(p, name);
		}
		return { p, u };
	}
	/** One instanced layout: each attribute's size in floats, packed in `stride` floats. */
	function instances(buffers: readonly (readonly [WebGLBuffer, number, readonly number[]])[]) {
		const vao = gl!.createVertexArray();
		gl!.bindVertexArray(vao);
		let at = 0;
		for (const [buffer, stride, sizes] of buffers) {
			gl!.bindBuffer(gl!.ARRAY_BUFFER, buffer);
			let offset = 0;
			for (const size of sizes) {
				gl!.enableVertexAttribArray(at);
				gl!.vertexAttribPointer(at, size, gl!.FLOAT, false, stride * 4, offset * 4);
				gl!.vertexAttribDivisor(at++, 1);
				offset += size;
			}
		}
		gl!.bindVertexArray(null);
		return vao;
	}
	function texture(w: number, h: number) {
		const t = gl!.createTexture();
		gl!.bindTexture(gl!.TEXTURE_2D, t);
		gl!.texStorage2D(gl!.TEXTURE_2D, 1, gl!.RGBA16F, w, h);
		gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR);
		gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
		gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
		gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
		return t;
	}

	let progs;
	try {
		progs = {
			grain: program(...grainShaders(look)), strand: program(STRAND_VERT, STRAND_FRAG), hero: program(HERO_VERT, HERO_FRAG),
			ember: program(EMBER_VERT, EMBER_FRAG), down: program(FULL_VERT, DOWN_FRAG), up: program(FULL_VERT, UP_FRAG),
			small: program(FULL_VERT, SMALL_FRAG), glass: program(FULL_VERT, GLASS_FRAG), tone: program(FULL_VERT, TONE_FRAG),
			probe: program(FULL_VERT, PROBE_FRAG),
		};
	} catch (error) {
		if (!gl.isContextLost()) console.warn("Rook's stage: the WebGL 2 shaders failed", error);
		return null;
	}
	const { grain, strand, hero, ember, down, up, small, glass, tone: curve, probe } = progs;
	const fbo = gl.createFramebuffer(), empty = gl.createVertexArray();
	const grainBuf = gl.createBuffer(), stillBuf = gl.createBuffer(), heroBuf = gl.createBuffer(), emberBuf = gl.createBuffer();
	const strandBuf = gl.createBuffer(), strandVao = gl.createVertexArray();
	const grainVao = instances([[grainBuf, 6, [4, 2]], [stillBuf, 3, [3]]]);
	const heroVao = instances([[heroBuf, 12, [4, 4, 4]]]);
	const emberVao = instances([[emberBuf, 5, [4, 1]]]);
	gl.bindVertexArray(strandVao);
	gl.bindBuffer(gl.ARRAY_BUFFER, strandBuf);
	for (const k of [0, 1]) {
		gl.enableVertexAttribArray(k);
		gl.vertexAttribPointer(k, 3, gl.FLOAT, false, 24, 12 * k);
	}
	const still = new Float32Array(grains.base.length * 3);
	for (let i = 0; i < grains.base.length; i++) {
		still[i * 3] = grains.base[i];
		still[i * 3 + 1] = grains.tone[i];
		still[i * 3 + 2] = grains.blue[i];
	}
	gl.bindBuffer(gl.ARRAY_BUFFER, stillBuf);
	gl.bufferData(gl.ARRAY_BUFFER, still, gl.STATIC_DRAW);

	const quad = () => gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
	function target(t: WebGLTexture | null, w: number, h: number) {
		gl!.bindFramebuffer(gl!.FRAMEBUFFER, t && fbo);
		if (t) gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, t, 0);
		gl!.viewport(0, 0, w, h);
	}
	function sample(unit: number, t: WebGLTexture, name: WebGLUniformLocation | null) {
		gl!.activeTexture(gl!.TEXTURE0 + unit);
		gl!.bindTexture(gl!.TEXTURE_2D, t);
		gl!.uniform1i(name, unit);
	}

	// A driver that advertises the extension can still fail to draw or to add, so 0.25 twice must read back as 0.5.
	function probed() {
		const hdr = texture(1, 1), px = new Float32Array(4);
		target(hdr, 1, 1);
		let ok = gl!.checkFramebufferStatus(gl!.FRAMEBUFFER) === gl!.FRAMEBUFFER_COMPLETE;
		if (ok) {
			gl!.clearColor(0, 0, 0, 0);
			gl!.clear(gl!.COLOR_BUFFER_BIT);
			gl!.useProgram(probe.p);
			gl!.bindVertexArray(empty);
			gl!.enable(gl!.BLEND);
			gl!.blendFunc(gl!.ONE, gl!.ONE);
			quad();
			quad();
			gl!.disable(gl!.BLEND);
			gl!.readPixels(0, 0, 1, 1, gl!.RGBA, gl!.FLOAT, px);
			ok = Math.abs(px[0] - .5) < .03;
		}
		gl!.deleteTexture(hdr);
		return ok;
	}
	if (!probed()) return null;

	let size = "";
	/** The full buffer, then each blur level down by half, then the way back up. */
	let tex: WebGLTexture[] = [], dims: [number, number][] = [];
	let quarter: WebGLTexture, below: WebGLTexture;
	function fit(W: number, H: number, levels: number) {
		const next = `${W}x${H}x${levels}`;
		if (size === next) return;
		if (size) for (const t of [...tex, quarter, below]) gl!.deleteTexture(t);
		size = next;
		dims = [[W, H]];
		for (let k = 0; k < levels; k++) dims.push([Math.ceil(dims[k][0] / 2), Math.ceil(dims[k][1] / 2)]);
		tex = dims.map(([w, h]) => texture(w, h));
		tex.push(texture(...dims[levels - 1]));
		quarter = texture(Math.ceil(W / 4), Math.ceil(H / 4));
		below = texture(Math.ceil(W / 4), Math.ceil(H / 4));
	}

	/** The helix's two strands, as mitred ribbons of light, under its grains. */
	function drawStrands({ strands, intensity }: DevsFrame, { scale, origin }: Frame, W: number, H: number) {
		gl!.useProgram(strand.p);
		gl!.uniform2f(strand.u.size_px, W, H);
		gl!.bindVertexArray(strandVao);
		gl!.bindBuffer(gl!.ARRAY_BUFFER, strandBuf);
		for (const points of strands) {
			const n = points.length, verts = new Float32Array(n * 12);
			points.forEach(([sx, sy, zn, bd, lv, fade], k) => {
				const a = points[Math.max(0, k - 1)], b = points[Math.min(n - 1, k + 1)];
				const tx = (b[0] - a[0]) * scale, ty = (b[1] - a[1]) * scale, tl = Math.hypot(tx, ty) || 1;
				const nx = -ty / tl, ny = tx / tl;
				const hw = (2.15 + .65 * zn + .55 * lv) * scale;
				const en = .56 * bd * (.85 + .35 * lv) * intensity * fade * look.energy_gain;
				const col = [en, (.66 + .14 * zn) * en, (.14 + .12 * Math.max(0, zn)) * en];
				const px = origin[0] + sx * scale, py = origin[1] + sy * scale;
				verts.set([px - nx * hw, py - ny * hw, -1, ...col, px + nx * hw, py + ny * hw, 1, ...col], k * 12);
			});
			gl!.bufferData(gl!.ARRAY_BUFFER, verts, gl!.STREAM_DRAW);
			gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, n * 2);
		}
	}

	function drawDevs(devs: DevsFrame, frame: Frame, W: number, H: number) {
		if (devs.strands.length) drawStrands(devs, frame, W, H);
		const { p, u } = grain;
		gl!.useProgram(p);
		gl!.uniform1f(u.intensity, devs.intensity);
		gl!.uniform1f(u.share, devs.share);
		gl!.uniform1f(u.scale, frame.scale);
		gl!.uniform1f(u.u_time, frame.time % 3600);
		gl!.uniform2f(u.origin, ...frame.origin);
		gl!.uniform2f(u.size_px, W, H);
		gl!.uniform2f(u.rook_px, ...frame.origin);
		gl!.uniform3f(u.veil, devs.veil?.[0] ?? 1, devs.veil?.[1] ?? 0, devs.veil ? 1 : 0);
		gl!.bindVertexArray(grainVao);
		gl!.bindBuffer(gl!.ARRAY_BUFFER, grainBuf);
		gl!.bufferData(gl!.ARRAY_BUFFER, devs.rows, gl!.STREAM_DRAW);
		for (const spark of [0, 1]) {
			gl!.uniform1i(u.spark, spark);
			gl!.drawArraysInstanced(gl!.TRIANGLE_STRIP, 0, 4, devs.rows.length / 6);
		}
		if (!devs.emberCount) return;
		gl!.useProgram(ember.p);
		gl!.uniform1f(ember.u.scale, frame.scale);
		gl!.uniform1f(ember.u.px, frame.dpr);
		gl!.uniform1f(ember.u.share, devs.emberShare);
		gl!.uniform2f(ember.u.origin, ...frame.origin);
		gl!.uniform2f(ember.u.size_px, W, H);
		gl!.bindVertexArray(emberVao);
		gl!.bindBuffer(gl!.ARRAY_BUFFER, emberBuf);
		gl!.bufferData(gl!.ARRAY_BUFFER, devs.embers, gl!.STREAM_DRAW, 0, devs.emberCount * 5);
		gl!.drawArraysInstanced(gl!.TRIANGLE_STRIP, 0, 4, devs.emberCount);
	}

	/** Koi Pond and Neo: each live theme's rows, with its own look and side of the veil. */
	function drawSets(frame: Frame, W: number, H: number) {
		const { p, u } = hero;
		gl!.useProgram(p);
		gl!.uniform1f(u.scale, frame.scale);
		gl!.uniform1f(u.u_time, frame.time % 3600);
		gl!.uniform1i(u.reduced, frame.reduced ? 1 : 0);
		gl!.uniform1i(u.carried, 0);
		gl!.uniform2f(u.origin, ...frame.origin);
		gl!.uniform2f(u.size_px, W, H);
		gl!.uniform2f(u.rook_px, ...frame.origin);
		gl!.uniform1i(u.active_count, 1792);
		gl!.uniform1f(u.err, 0);
		gl!.bindVertexArray(heroVao);
		gl!.bindBuffer(gl!.ARRAY_BUFFER, heroBuf);
		for (const set of frame.sets) {
			gl!.bufferData(gl!.ARRAY_BUFFER, set.rows, gl!.STREAM_DRAW, 0, set.count * 12);
			gl!.uniform4fv(u["look[0]"], set.look);
			gl!.uniform3f(u.veil, set.veil?.[0] ?? 1, set.veil?.[1] ?? 0, set.veil ? 1 : 0);
			for (const spark of [0, 1]) {
				gl!.uniform1i(u.spark, spark);
				gl!.drawArraysInstanced(gl!.TRIANGLE_STRIP, 0, 4, set.count);
			}
		}
	}

	return {
		draw(frame) {
			const W = canvas.width, H = canvas.height;
			if (!W || !H || gl.isContextLost()) return;
			const { levels, tone, origin, dpr } = frame;
			fit(W, H, levels);

			// The grains, added in light.
			target(tex[0], W, H);
			gl.clearColor(0, 0, 0, 0);
			gl.clear(gl.COLOR_BUFFER_BIT);
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.ONE, gl.ONE);
			if (frame.devs) drawDevs(frame.devs, frame, W, H);
			if (frame.sets.length) drawSets(frame, W, H);
			gl.disable(gl.BLEND);

			// The glow: the brightest parts only, blurred down and one step back up.
			gl.bindVertexArray(empty);
			gl.useProgram(down.p);
			gl.uniform2f(down.u.u_knee, tone.knee[0], tone.knee[1]);
			for (let k = 1; k <= levels; k++) {
				target(tex[k], ...dims[k]);
				sample(0, tex[k - 1], down.u.src_tex);
				gl.uniform2f(down.u.half_px, 1 / dims[k - 1][0], 1 / dims[k - 1][1]);
				gl.uniform1i(down.u.soft_knee, k === 1 ? 1 : 0);
				quad();
			}
			const [uw, uh] = dims[levels - 1];
			gl.useProgram(up.p);
			target(tex[levels + 1], uw, uh);
			sample(0, tex[levels], up.u.src_tex);
			sample(1, tex[levels - 1], up.u.tap_tex);
			gl.uniform2f(up.u.pixel, 1 / uw, 1 / uh);
			gl.uniform2f(up.u.half_px, 1 / uw, 1 / uh);
			quad();

			// The light in the dark glass below Rook.
			const w4 = Math.ceil(W / 4), h4 = Math.ceil(H / 4), { top, depth, devs, neo } = frame.glass;
			if (devs + neo > 0) {
				gl.useProgram(small.p);
				target(quarter, w4, h4);
				sample(0, tex[0], small.u.src);
				gl.uniform1f(small.u.exposure, tone.bloom[1]);
				gl.uniform2f(small.u.step_px, 4 / W, 4 / H);
				quad();
				gl.useProgram(glass.p);
				target(below, w4, h4);
				sample(0, quarter, glass.u.near_tex);
				gl.uniform2f(glass.u.size_css, W / dpr, H / dpr);
				gl.uniform1f(glass.u.css, 4 / dpr);
				gl.uniform4f(glass.u.place, top, origin[0] / dpr, origin[1] / dpr, depth);
				gl.uniform2f(glass.u.kind, devs, neo);
				quad();
			} else {
				target(below, w4, h4);
				gl.clear(gl.COLOR_BUFFER_BIT);
			}

			// The tone curve, onto the page.
			gl.useProgram(curve.p);
			target(null, W, H);
			sample(0, tex[0], curve.u.hdr_tex);
			sample(1, tex[levels + 1], curve.u.bloom_tex);
			sample(2, below, curve.u.glass_tex);
			gl.uniform2f(curve.u.u_bloom, tone.bloom[0], tone.bloom[1]);
			gl.uniform3f(curve.u.u_hot, tone.hot[0], tone.hot[1], tone.hot[2]);
			gl.uniform3f(curve.u.u_bloom_tint, tone.tint[0], tone.tint[1], tone.tint[2]);
			gl.uniform3f(curve.u.u_htarget, tone.target[0], tone.target[1], tone.target[2]);
			gl.uniform1f(curve.u.part, .0065 * neo);
			gl.uniform2f(curve.u.mid_px, origin[0], H - origin[1]);
			quad();
		},
	};
}
