// Rook's stage engine. Devs flies the desktop's own forms (assets/forms.json) on springs, after RookPresence in
// phone/presence.js. Koi Pond and Neo step the desktop's own choreography (assets/dust-themes.wasm) at 60 ticks a second,
// after RookDust there. Both draw through dustgl.ts, and as plain dots on a 2D canvas where WebGL 2 is missing.
import wasmUrl from "./assets/dust-themes.wasm?url";
import formsUrl from "./assets/forms.json?url";
import koiUrl from "./assets/koi-pond-manifest.json?url";
import neoUrl from "./assets/neo-manifest.json?url";
import type { JsonValue } from "@earendil-works/pi-roam/v1";
import type { Live } from "./contract.ts";
import {
	dustGL, toneOfLook, toneOfRows, type Dust, type Grains, type HeroSet, type Look, type StrandPoint, type Tone, type Veil,
} from "./dustgl.ts";

export type Theme = "devs" | "koi-pond" | "neo";
type HeroTheme = Exclude<Theme, "devs">;
/** An agent in the pond. Families: 0 gold, 1 Codex, 2 Antigravity, 3 Claude. */
export type PondAgent = { id: string; family: number; children: number };
export type Scene = {
	theme: Theme; state: Live["state"];
	/** The desktop's own key for the tool in use, such as Read, or nothing. */
	activity: string;
	/** The owner's icon choices, by theme: {"koi-pond": {thinking: "paper-orb"}}. */
	icons: Record<string, JsonValue>;
	agents: readonly PondAgent[];
	/** Whether the pond's agents wear their family's colour. */
	families: boolean;
};
export type Stage = { show(scene: Scene): void; stop(): void };
export type Engine = "webgl2" | "canvas2d";

// -- The desktop's engine ---------------------------------------------------------------------------------------------

const ABI = 1, STRIDE = 12, INPUTS = 16, LOOK_FLOATS = 51 * 4;
type Exports = {
	memory: WebAssembly.Memory; rook_abi_version(): number; rook_alloc(size: number): number; rook_free(at: number, size: number): void;
	rook_theme_new(): number; rook_theme_warm(theme: number): void; rook_theme_rows(theme: number): number;
	rook_theme_config(theme: number, at: number, size: number): number; rook_theme_form(theme: number, at: number, size: number): void;
	rook_theme_roster(theme: number, at: number, size: number): void; rook_theme_step(theme: number, inputs: number): number;
	rook_devs_targets(at: number, size: number, now: number, age: number): number;
};
type Choreography = ReturnType<typeof wrap>;
type ThemeHandle = ReturnType<Choreography["create"]>;

/** phone/dust-themes.js in types. Every call reads the memory again, because any call may grow it and detach old views. */
function wrap(x: Exports) {
	if (x.rook_abi_version() !== ABI) throw new Error(`dust-themes ABI ${x.rook_abi_version()}, the stage expects ${ABI}`);
	const encoder = new TextEncoder();
	const input = x.rook_alloc(INPUTS * 4);
	function withText<T>(text: string, use: (at: number, size: number) => T): T {
		const bytes = encoder.encode(text), at = x.rook_alloc(bytes.length);
		new Uint8Array(x.memory.buffer).set(bytes, at);
		try {
			return use(at, bytes.length);
		} finally {
			x.rook_free(at, bytes.length);
		}
	}
	return {
		create() {
			const theme = x.rook_theme_new();
			let count = 0;
			return {
				/** Takes a manifest with the owner's picks in it and returns its look. */
				config(manifest: object) {
					const at = withText(JSON.stringify(manifest), (p, n) => x.rook_theme_config(theme, p, n));
					if (!at) throw new Error("the engine refused a theme's manifest");
					return new Float32Array(x.memory.buffer, at, LOOK_FLOATS).slice();
				},
				warm: () => x.rook_theme_warm(theme),
				form: (command: string) => withText(command, (p, n) => x.rook_theme_form(theme, p, n)),
				roster: (value: object) => withText(JSON.stringify(value), (p, n) => x.rook_theme_roster(theme, p, n)),
				/** `inputs` are Theme::step's in scripts/particles-web/src/lib.rs. Returns the row count. */
				step(inputs: readonly number[]) {
					const view = new Float32Array(x.memory.buffer, input, INPUTS);
					view.fill(0);
					view.set(inputs);
					return count = x.rook_theme_step(theme, input);
				},
				/** The last step's rows, in `into` when they fit there. */
				rows(into: Float32Array) {
					const from = new Float32Array(x.memory.buffer, x.rook_theme_rows(theme), count * STRIDE);
					if (into.length < from.length) return from.slice();
					into.set(from);
					return into;
				},
			};
		},
		/** A Devs form's 640 grains as x, y, light, depth. The view lasts until the next call. */
		devsTargets(name: string, now: number, age: number) {
			const at = withText(name, (p, n) => x.rook_devs_targets(p, n, now, age));
			return at ? new Float32Array(x.memory.buffer, at, 640 * 4) : null;
		},
	};
}

type Packed = Record<string, string>;
type Forms = {
	grains: number; loopPeriod: number; tilt: number; thinkTurn: number; thinkForms: string[];
	grain: Packed; activities: Record<string, string[]>; look: Look;
	forms: Record<string, { type: string } & Record<string, string>> & { sphere: { spin: number; fit: [number, number, number] } };
	meta: { helix: { spin: number; yaw_base: number; pitch: number; persp: number } };
};
type Manifest = { choices?: Record<string, string[]> };
type Assets = { engine: Choreography; forms: Forms; manifests: Record<HeroTheme, Manifest> };

async function loadAssets(): Promise<Assets> {
	const get = async (url: string) => {
		const response = await fetch(url);
		if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
		return response;
	};
	const engine = async () => {
		const response = await get(wasmUrl);
		// Streaming needs the server to name the type. Without it, compile from the bytes.
		const { instance } = response.headers.get("content-type")?.startsWith("application/wasm")
			? await WebAssembly.instantiateStreaming(response) : await WebAssembly.instantiate(await response.arrayBuffer());
		return wrap(instance.exports as unknown as Exports);
	};
	const json = async (url: string) => (await get(url)).json();
	// As the desktop sends it: a manifest without its private keys.
	const manifest = async (url: string): Promise<Manifest> =>
		Object.fromEntries(Object.entries(await json(url)).filter(([key]) => !key.startsWith("_")));
	const [wasm, forms, koi, neo] = await Promise.all([engine(), json(formsUrl), manifest(koiUrl), manifest(neoUrl)]);
	return { engine: wasm, forms, manifests: { "koi-pond": koi, neo } };
}
let loading: Promise<Assets> | undefined;
const assets = () => loading ??= loadAssets().catch(error => {
	loading = undefined;
	throw error;
});
/** Theme handles live as long as the page, so a stage hands its own back for the next one. */
const spare: Record<HeroTheme, ThemeHandle[]> = { "koi-pond": [], neo: [] };

// -- The owner's picks (picksFor of phone/theme.js) -------------------------------------------------------------------

const DEVS_CHOICES: Record<string, string[]> = { thinking: ["lattice", "astrolabe", "spinner"] };

/** The engine takes one name, or a list it takes turns through: rotate the theme's own order, random a long run. */
function picksFor(choices: Record<string, string[]>, chosen: JsonValue | undefined): Record<string, string | string[]> {
	if (!chosen || typeof chosen !== "object" || Array.isArray(chosen)) return {};
	const picks: Record<string, string | string[]> = {};
	for (const [category, choice] of Object.entries(chosen)) {
		const names = choices[category];
		if (typeof choice !== "string" || !names?.length) continue;
		if (choice === "rotate") picks[category] = [...names];
		else if (choice === "random") picks[category] = Array.from({ length: 512 }, () => names[Math.floor(Math.random() * names.length)]);
		else if (names.includes(choice)) picks[category] = choice;
	}
	return picks;
}

// -- Shared motion ----------------------------------------------------------------------------------------------------

const { sin, cos, abs, hypot, PI, exp, min, max, floor } = Math;
const TAU = 2 * PI;
const glide = (dt: number, tau: number) => 1 - exp(-dt / tau);
const smooth = (v: number) => {
	const x = max(0, min(1, v));
	return x * x * (3 - 2 * x);
};
const chance = (n: number) => {
	const s = sin(n * 12.9898) * 43758.5453;
	return s - floor(s);
};

/**
 * A voice for a surface that hears none: about four syllables a second, each with its own loudness, and a trough after
 * each word. It runs from .22 to .88.
 */
function cadence(t: number) {
	const beat = t * 4.2 + .8 * sin(t * 1.3), syllable = floor(beat);
	const loud = chance(syllable) < .24 ? .08 : .5 + .5 * chance(syllable + .5);
	return .22 + .66 * loud * sin(PI * (beat - syllable)) ** .8;
}

// -- Devs -------------------------------------------------------------------------------------------------------------

/** The resting loop's height in the canvas, a little above the working forms' middle. */
const REST_Y = -6;
const SWITCH_FLY = .35, SWITCH_SCATTER = 9 / .49, LOOSE_SETTLE = .45, STIFF = 1.08, DAMP = 1.18;
/** Desktop sketches land by 2 s and the four rows finish at 2.6 s. The stage flies the grains itself. */
const SETTLED_AGE = 3;
const EAR_POLE = [.26, -.22, .94] as const;
const SPEAK_RIPPLE = .3, WAVE_RISE = .1, WAVE_GAP = .15, WAVE_SECONDS = 1.1, WAVE_WIDTH = .7, WAVE_MAX = 6;
/** Each desktop grain becomes ten fine ones, as on the phone (phone/stillwater.js). The 2D canvas keeps the desktop's own. */
const DENSE = 10;
const FINE_LOOK = {
	sprite_base_px: .8, sprite_span_px: 1.1, sprite_floor_px: .7, sprite_far_floor_px: .55, depth_size_gain: .42,
	gaussian_k: 2.6, spark_radius_px: 1.8, spark_k: 3, sparkle_fraction: .1, sparkle_boost: 2.25, energy_gain: 1.2,
	bloom_strength: .42, highlight_knee: 1.3,
};

function unpack(text: string, unit: number) {
	const ints = new Int16Array(Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer);
	return Float32Array.from(ints, v => v / unit);
}

/** Depth shading, as devs_pack._depth_shade has it: far grains at .30, near ones up to 1.38. */
const shade = (z: number) => .30 + 1.08 * (.5 + .5 * z) ** 1.25;
const within = (z: number) => max(-1, min(1, z));

/** Devs' grains: RookPresence's step, without the page around it. */
function devsGrains({ engine, forms: data }: Assets, dense: number) {
	const own = data.grains, N = own * dense;
	let seed = 7;
	const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
	const gauss = () => Math.sqrt(-2 * Math.log(random() + 1e-9)) * cos(TAU * random());
	const fill = (make: (grain: number, more: boolean) => number) => {
		const out = new Float32Array(N);
		for (let i = 0; i < N; i++) out[i] = make(i % own, i >= own);
		return out;
	};
	// Each fine grain takes the spring of some desktop grain, never its own neighbour's. Most are faint and a few bright.
	const constant = (key: string, unit: number) => {
		const list = unpack(data.grain[key], unit);
		return dense === 1 ? list : Float32Array.from({ length: N }, (_, i) => list[((i % own) * 7 + floor(i / own) * 91) % own]);
	};
	const g = {
		omega: constant("omega", 1000), delay: constant("delay", 1000), curl: constant("curl", 1000), freq: constant("freq", 1000),
		phase: constant("phase", 1000), base: constant("base", 1000), tone: constant("tone", 1), blue: constant("blue", 1000),
	};
	if (dense > 1) {
		for (let i = own; i < N; i++) g.phase[i] = random() * 6.28;
		for (let i = 0; i < N; i++) g.base[i] = .18 + .82 * random() ** 2.4;
	}

	type Put = (x: Float32Array, y: Float32Array, b: Float32Array, z: Float32Array) => void;
	/** Fine grains between each grain and its near neighbours, chosen from a form's first frame, so an edge stays an edge. */
	function refine(rows: Float32Array) {
		const near = new Uint16Array(own * 5), away = new Float32Array(5);
		for (let i = 0; i < own; i++) {
			away.fill(Infinity);
			for (let j = 0; j < own; j++) {
				if (j === i) continue;
				const dx = rows[i * 4] - rows[j * 4], dy = rows[i * 4 + 1] - rows[j * 4 + 1], dz = (rows[i * 4 + 3] - rows[j * 4 + 3]) * 46;
				const d = dx * dx + dy * dy + dz * dz;
				if (d >= away[4]) continue;
				let k = 4;
				for (; k > 0 && away[k - 1] > d; k--) {
					away[k] = away[k - 1];
					near[i * 5 + k] = near[i * 5 + k - 1];
				}
				away[k] = d;
				near[i * 5 + k] = j;
			}
		}
		const mate = fill(grain => near[grain * 5 + floor(random() * 5)]), at = fill((_, more) => more ? random() : 0);
		const dx = fill((_, more) => more ? gauss() * .22 : 0), dy = fill((_, more) => more ? gauss() * .22 : 0);
		return (frame: Float32Array): Put => (x, y, b, z) => {
			for (let i = 0; i < N; i++) {
				const k = (i % own) * 4, m = mate[i] * 4;
				const vx = frame[m] - frame[k], vy = frame[m + 1] - frame[k + 1];
				// Where a line wraps or a page turns, ease back to the grain and leave the gap open.
				const u = at[i] * min(1, 64 / (vx * vx + vy * vy));
				x[i] = frame[k] + vx * u + dx[i];
				y[i] = frame[k + 1] + vy * u + dy[i];
				b[i] = frame[k + 2] + (frame[m + 2] - frame[k + 2]) * u;
				z[i] = frame[k + 3] + (frame[m + 3] - frame[k + 3]) * u;
			}
		};
	}

	const baked = (form: string, key: string, unit: number) => unpack(data.forms[form][key], unit);
	const loop = { along: baked("loop", "along", 1000), off: baked("loop", "off", 1000) };
	const helix = {
		u: baked("helix", "u", 10000), turn: baked("helix", "turn", 1), rung: baked("helix", "rung", 1),
		v: baked("helix", "v", 1000), oy: baked("helix", "oy", 1000), oz: baked("helix", "oz", 1000),
	};
	const sphere = { x: baked("sphere", "x", 10), y: baked("sphere", "y", 10), z: baked("sphere", "z", 10) };
	if (dense > 1) {
		loop.along = fill(() => random() * TAU - 1.57);
		loop.off = fill(() => {
			const u = random();
			return gauss() * (u < .66 ? .95 : u < .95 ? 2.1 : u < .985 ? 4.6 : 12);
		});
		const { u, v, rung, turn, oy, oz } = helix;
		helix.turn = fill(k => turn[k]);
		helix.rung = fill(k => rung[k]);
		helix.u = fill((k, more) => rung[k] ? u[k] + (more ? gauss() * .002 : 0) : random() * 2 - 1);
		helix.v = fill((k, more) => rung[k] && more ? random() * 2 - 1 : v[k]);
		helix.oy = fill((k, more) => oy[k] * .8 + (more ? gauss() * .8 : 0));
		helix.oz = fill((k, more) => oz[k] * .8 + (more ? gauss() * .8 : 0));
		const globe = new Float32Array(own * 4);
		for (let i = 0; i < own; i++) globe.set([sphere.x[i], sphere.y[i], 0, sphere.z[i] / 46], i * 4);
		sphere.x = new Float32Array(N);
		sphere.y = new Float32Array(N);
		sphere.z = new Float32Array(N);
		refine(globe)(globe)(sphere.x, sphere.y, new Float32Array(N), sphere.z);
		for (let i = 0; i < N; i++) sphere.z[i] *= 46;
	}

	const list = () => new Float32Array(N);
	const x = list(), y = list(), vx = list(), vy = list(), depth = list(), zn = list(), loose = list();
	const tx = list(), ty = list(), tb = list(), tz = list(), ox = list(), oy = list(), ob = list(), oz = list();
	const rows = new Float32Array(N * 6);
	const refined = new Map<string, ReturnType<typeof refine>>();
	/** How large a tool's form stands and where its middle is, measured once. */
	const measured = new Map<string, readonly [number, number, number]>();
	const heard = new Float32Array(32);
	const turns = new Map<string, number>();
	let form = "loop", prev = "loop", formAt = -10, prevAt = -10, thinkingSince = -1, activitySince = -1;
	let loosen = 0, pace = 1, intensity = .85, share = .035, voice = 0, carry = 0;
	// Rook's voice while it speaks: the envelope, its last dip, and a wave for each syllable.
	let env = 0, envWas = 0, trough = 0, armed = false, waves: [number, number][] = [];

	const live = (name: string, t: number, since: number, still: boolean) =>
		engine.devsTargets(name, still ? 0 : t, SETTLED_AGE + (still ? 0 : max(0, t - since)));

	/** Where each grain belongs in a form at time `t`. */
	function targets(name: string, t: number, since: number, still: boolean, ...[px, py, pb, pz]: Parameters<Put>) {
		if (name === "loop") {
			const flow = t * TAU / data.loopPeriod;
			for (let i = 0; i < N; i++) {
				const a = loop.along[i] + flow, sa = sin(a), ca = cos(a);
				px[i] = 60 * sa;
				py[i] = REST_Y + 52 * sa * ca + loop.off[i];
				pb[i] = .55 + .225 * (ca + 1);
				pz[i] = 0;
			}
		} else if (name === "helix") {
			const { spin, yaw_base, pitch, persp } = data.meta.helix;
			const held = heard.reduce((sum, v) => sum + v, 0) / heard.length, twist = .048 * (1 + .12 * held), turn = t * spin;
			const yaw = yaw_base + .10 * sin(t * .28), cy = cos(yaw), sy = sin(yaw), cp = cos(pitch), sp = sin(pitch);
			for (let i = 0; i < N; i++) {
				const u = helix.u[i], x0 = 68 * u, lv = levelAt(abs(u) * 8), r = helixRadius(u, lv);
				const ph = twist * x0 + turn + (helix.turn[i] ? PI : 0), rung = helix.rung[i];
				const y0 = rung ? helix.v[i] * r * sin(ph) : r * sin(ph) + helix.oy[i];
				const z0 = rung ? helix.v[i] * r * cos(ph) : r * cos(ph) + helix.oz[i];
				const x1 = x0 * cy + z0 * sy, z1 = z0 * cy - x0 * sy, y2 = y0 * cp - z1 * sp, z2 = y0 * sp + z1 * cp;
				const p = 1 / (1 - z2 / persp), z = within(z2 / 28);
				px[i] = x1 * p;
				py[i] = y2 * p;
				pz[i] = z;
				pb[i] = shade(z) * (rung ? .68 + .34 * lv : 1.04 + .28 * lv);
			}
		} else if (name === "sphere") {
			const { spin, fit: [fit, dx, dy] } = data.forms.sphere;
			const ca = cos(t * spin), sa = sin(t * spin), ct = cos(data.tilt), st = sin(data.tilt);
			// Each wave is a ring: its angle from the ear pole and its strength. It fades out as it nears the far side.
			const rings = waves.map(([start, loud]) => {
				const p = max(0, (t - start) / WAVE_SECONDS);
				return [PI * p, .5 * loud * smooth(p / .12) * cos(PI / 2 * p)];
			});
			const [ex, ey, ez] = EAR_POLE;
			for (let i = 0; i < N; i++) {
				const x0 = sphere.x[i], y0 = sphere.y[i], z0 = sphere.z[i];
				const z1 = z0 * ca - x0 * sa;
				let x1 = x0 * ca + z0 * sa, y2 = y0 * ct - z1 * st, z2 = y0 * st + z1 * ct;
				if (rings.length) {
					const away = Math.acos(within((x1 * ex + y2 * ey + z2 * ez) / 46));
					let wave = 0;
					for (const [at, strength] of rings) {
						const u = away - at;
						if (u > -WAVE_WIDTH && u < WAVE_WIDTH) wave += strength * (1 + cos(u * PI / WAVE_WIDTH));
					}
					const swell = 1 + SPEAK_RIPPLE * wave;
					x1 *= swell;
					y2 *= swell;
					z2 = z2 * swell + 30 * wave;
				}
				const z = within(z2 / 46);
				px[i] = x1 * fit + dx;
				py[i] = y2 * fit + dy;
				pz[i] = z;
				pb[i] = shade(z);
			}
		} else {
			const frame = live(name, t, since, still);
			if (!frame) return;
			let put = refined.get(name);
			if (!put) refined.set(name, put = refine(frame));
			put(frame)(px, py, pb, pz);
		}
	}
	const levelAt = (at: number) => heard[floor(at)] + (heard[floor(at) + 1] - heard[floor(at)]) * (at - floor(at));
	const helixRadius = (u: number, lv: number) => 22.5 * (1 - .28 * u ** 4) * (1 + .36 * lv * (.45 + .55 * (1 - u * u)));

	/** The helix's two glowing strands. They fade while the grains fly to another form. */
	function strands(t: number): StrandPoint[][] {
		const fade = max(0, min(1, 1 - loosen));
		if (form !== "helix" || fade <= .01) return [];
		const { spin, yaw_base, pitch, persp } = data.meta.helix;
		const held = heard.reduce((sum, v) => sum + v, 0) / heard.length, twist = .048 * (1 + .12 * held);
		const yaw = yaw_base + .10 * sin(t * .28), cy = cos(yaw), sy = sin(yaw), cp = cos(pitch), sp = sin(pitch);
		return [0, PI].map(turn => Array.from({ length: 64 }, (_, k): StrandPoint => {
			const u = -1 + 2 * k / 63, lv = levelAt(abs(u) * 8), r = helixRadius(u, lv), ph = twist * 68 * u + t * spin + turn;
			const y0 = r * sin(ph), z0 = r * cos(ph), x1 = 68 * u * cy + z0 * sy, z1 = z0 * cy - 68 * u * sy;
			const y2 = y0 * cp - z1 * sp, z2 = y0 * sp + z1 * cp, p = 1 / (1 - z2 / persp), z = within(z2 / 28);
			return [x1 * p, y2 * p, z, shade(z), lv, fade * min(1, (1 - abs(u)) / .10)];
		}));
	}

	/** Which form a state takes, as the overlay's Scene.step chooses it. */
	function choose(scene: Scene, thinking: readonly string[], t: number) {
		const plain = scene.state !== "thinking" || !data.activities[scene.activity];
		if (plain) activitySince = -1;
		if (scene.state !== "thinking" || !plain) thinkingSince = -1;
		switch (scene.state) {
			case "ready": case "dark": return "loop";
			case "listening": return "helix";
			case "transcribing": return "rows";
			case "speaking": case "paused": return "sphere";
			case "permission": return "question";
		}
		if (!plain) {
			if (activitySince < 0) activitySince = t;
			// Ranking gear also prices it, so the sword and the coins take turns.
			const key = scene.activity === "find_upgrades" && floor((t - activitySince) / 2.2) % 2 ? "find_price" : scene.activity;
			const rotation = data.activities[key];
			if (rotation.includes(form)) return form;
			const turn = (turns.get(rotation.join()) ?? -1) + 1;
			turns.set(rotation.join(), turn);
			return rotation[turn % rotation.length];
		}
		// Plain thinking alternates the rook with each of the thinking forms.
		const [anchor, ...shipped] = data.thinkForms, others = thinking.length ? thinking : shipped;
		if (thinkingSince < 0) thinkingSince = t;
		const turn = floor((t - thinkingSince) / data.thinkTurn);
		return turn % 2 === 0 ? anchor : others[floor(turn / 2) % others.length];
	}

	/** The voice envelope and its syllable waves: it rises in .04 s and falls in .12 s, and a syllable starts on a rise. */
	function speak(level: number, t: number, dt: number) {
		const said = min(1, level) ** .55;
		env += (said - env) * glide(dt, said > env ? .04 : .12);
		if (env < envWas && !armed) {
			armed = true;
			trough = env;
		}
		trough = min(trough, env);
		if (armed && env - trough > WAVE_RISE && t - (waves.at(-1)?.[0] ?? -Infinity) >= WAVE_GAP) {
			waves = [...waves, [t, env] as [number, number]].slice(-WAVE_MAX);
			armed = false;
		}
		envWas = env;
		waves = waves.filter(([start]) => t - start < WAVE_SECONDS);
		for (const wave of waves) if (t - wave[0] < .2) wave[1] = max(wave[1], env);
		voice += (said - voice) * glide(dt, .1);
	}

	function enter(next: string, t: number) {
		prev = form;
		prevAt = formAt;
		form = next;
		formAt = t;
		pace = 1;
		loosen = 1;
		loose.fill(-Infinity);
	}

	function pack() {
		for (let i = 0, k = 0; i < N; i++) {
			rows[k++] = x[i];
			rows[k++] = y[i];
			rows[k++] = depth[i];
			rows[k++] = zn[i];
			rows[k++] = vx[i];
			rows[k++] = vy[i];
		}
	}

	const grains = {
		N, rows, constants: g satisfies Grains, x, y, vx, vy, strands,
		get form() { return form; },
		get intensity() { return intensity; },
		get share() { return share; },
		step(scene: Scene, thinking: readonly string[], level: number, t: number, dt: number) {
			const { state } = scene, listening = state === "listening", speaking = state === "speaking";
			heard.copyWithin(1, 0);
			heard[0] = listening ? level : 0;
			speak(speaking ? level : 0, t, dt);
			const goal = form === "loop" ? .85 : listening ? .8 + .4 * level : speaking ? .9 + .3 * voice : .9;
			intensity += (goal - intensity) * glide(dt, .25);
			share += ((state !== "thinking" ? .035 : scene.activity ? .09 : .06) - share) * glide(dt, .8);
			const next = choose(scene, thinking, t);
			if (next !== form) enter(next, t);
			loosen *= exp(-dt / .35);
			// Once formed, the listening and speaking grains answer the voice within a frame or two.
			if ((form === "helix" || form === "sphere") && t - formAt > .9) pace += ((form === "sphere" ? 1.5 : 2.2) - pace) * glide(dt, .2);
			// Listening and speaking switch at once, so the voice never waits. So does the loop at a turn's end.
			const fly = listening || speaking || form === "loop" ? 0 : SWITCH_FLY;
			if (form !== "loop" && loosen <= .05 && t >= formAt + .3 + fly + LOOSE_SETTLE) {
				for (carry += N * .025 * dt; carry >= 1; carry--) {
					const i = floor(Math.random() * N);
					loose[i] = t + .8 + Math.random() * .8;
					vx[i] += (Math.random() * 2 - 1) * 14;
					vy[i] += (Math.random() * 2 - 1) * 14;
				}
			}
			targets(form, t, formAt, false, tx, ty, tb, tz);
			const moving = t - formAt < .3 + max(fly, .3);
			if (moving) targets(prev, t, prevAt, false, ox, oy, ob, oz);
			// A long step splits, shorter for stiffer springs, so the springs stay stable.
			const steps = Math.ceil(dt / min(.034, .075 / (pace * STIFF))), h = dt / steps;
			const jitter = (35 + 900 * loosen) * pace * pace;
			for (let i = 0; i < N; i++) {
				const since = t - formAt - g.delay[i];
				let gx = tx[i], gy = ty[i], light = tb[i], far = tz[i];
				if (moving && since < fly) {
					// Eased from the old form's place to the new one's, each grain straying a little on its own way.
					const u = since <= 0 ? 0 : 1 - (1 - since / fly) ** 3, s = SWITCH_SCATTER * g.curl[i] * g.curl[i] * sin(PI * u);
					gx = ox[i] + (gx - ox[i]) * u + s * cos(i * 2.39996);
					gy = oy[i] + (gy - oy[i]) * u + s * sin(i * 2.39996);
					light = ob[i] + (light - ob[i]) * u;
					far = oz[i] + (far - oz[i]) * u;
				}
				depth[i] = light;
				zn[i] = far;
				const w = g.omega[i] * STIFF * pace, k = w * w * (loose[i] > t ? .03 : 1);
				const bend = since > 0 && since < .5 / pace ? g.curl[i] * k * .5 * (1 - since * 2 * pace) : 0;
				const p = t * g.freq[i] + g.phase[i], jx = jitter * sin(p), jy = jitter * cos(p * 2);
				for (let s = 0; s < steps; s++) {
					const dx = gx - x[i], dy = gy - y[i];
					vx[i] += (k * dx - DAMP * w * vx[i] + jx - bend * dy) * h;
					vy[i] += (k * dy - DAMP * w * vy[i] + jy + bend * dx) * h;
					x[i] += vx[i] * h;
					y[i] += vy[i] * h;
				}
			}
			pack();
		},
		/** Takes the state's form at once, with no flight: the first picture, and every one for reduced motion. */
		pose(scene: Scene, thinking: readonly string[], t: number) {
			const { state } = scene;
			const next = choose(scene, thinking, t);
			if (next !== form) enter(next, t);
			loosen = 0;
			heard.fill(state === "listening" ? .55 : 0);
			waves = state === "speaking" ? [[t - .32, .8], [t - .72, .6]] : [];
			intensity = .9;
			targets(form, t, formAt, true, x, y, depth, zn);
			vx.fill(0);
			vy.fill(0);
			pack();
		},
		/** A tool form's size and middle, from its own grains: at most 68 units tall and 94 wide, as the phone trims it. */
		trim(name: string) {
			const known = measured.get(name);
			if (known) return known;
			const frame = live(name, 0, 0, true);
			const span = (axis: number) => {
				const sorted = Float32Array.from({ length: own }, (_, i) => frame?.[i * 4 + axis] ?? 0).sort();
				return [sorted[floor(own * .02)], sorted[floor(own * .98)]];
			};
			const [l, r] = span(0), [top, bottom] = span(1);
			const trim = [min(1, 68 / (bottom - top), 94 / (r - l)), -(l + r) / 2, -(top + bottom) / 2] as const;
			measured.set(name, trim);
			return trim;
		},
	};
	return grains;
}

/** Embers leave Rook's own dust, rise, sway, cool and go out (phone/stillwater.js). A change of form sheds many. */
function emberField() {
	const MOST = 240, rows = new Float32Array(MOST * 5);
	type Ember = Record<"x" | "y" | "vx" | "vy" | "age" | "life" | "size" | "turn" | "rate" | "lift" | "heat", number>;
	const alive: Ember[] = [];
	let owed = 0, calm = 0, clock = 0;
	function shed({ x, y, vx, vy, constants: { base }, form }: ReturnType<typeof devsGrains>) {
		for (let tries = 0; tries < 12; tries++) {
			const i = floor(Math.random() * x.length), px = x[i], py = y[i] + (form === "loop" ? 6 : 0);
			// More leave from the outside and the top, where they show against the dark, and from quick grains.
			const out = min(1, hypot(px / 52, py / 36)), fast = min(1, max(0, hypot(vx[i], vy[i]) - 40) / 160);
			if (Math.random() > (.35 * base[i] + .65 * fast) * (.10 + .9 * out ** 3) * (py < 0 ? 1 : .55)) continue;
			const a = Math.atan2(py, px), push = 2.8 + 11.8 * Math.random() ** 2;
			alive.push({
				x: x[i], y: y[i], vx: cos(a) * push, vy: sin(a) * push * .5 - (2 + 4.2 * Math.random()), age: 0,
				life: 1.4 + 2.2 * Math.random() ** 1.3, size: 1.05 + 1.55 * Math.random() ** 2.2, turn: Math.random() * 6.28,
				rate: 1.4 + 2.2 * Math.random(), lift: 11.8 + 19.4 * Math.random(), heat: .75 + .25 * Math.random(),
			});
			return;
		}
	}
	return {
		rows, get count() { return alive.length; },
		step(dt: number, grains: ReturnType<typeof devsGrains>, share: number) {
			clock += dt;
			if (share > .01) {
				let sum = 0, n = 0;
				for (let i = 0; i < grains.N; i += 13, n++) sum += hypot(grains.vx[i], grains.vy[i]);
				const stir = sum / n;
				calm = calm ? calm + (min(stir, calm * 1.4) - calm) * min(1, 1.2 * dt) : stir;
				owed = min(5, owed + dt * 60 * share * (.42 + min(4.2, max(0, stir / max(8, calm) - 1.3) * 2.2)));
				for (; owed >= 1; owed--) if (alive.length < MOST) shed(grains);
			}
			const f = dt * 60;
			for (let i = alive.length - 1; i >= 0; i--) {
				const p = alive[i];
				p.age += dt;
				if (p.age > p.life) {
					alive[i] = alive[alive.length - 1];
					alive.pop();
					continue;
				}
				p.vy += (-p.lift - p.vy) * min(1, .026 * f);
				p.vx += (sin(clock * p.rate + p.turn) * 3.8 - p.vx) * min(1, .03 * f);
				p.x += p.vx * dt;
				p.y += p.vy * dt;
			}
			alive.forEach((p, i) => {
				const t = p.age / p.life;
				rows.set([p.x, p.y, p.size * (1 - .35 * t),
					min(1, p.age / .12) * min(1, (1 - t) / .45) * p.heat * (.82 + .18 * sin(p.age * 21 + p.turn)), t], i * 5);
			});
		},
	};
}

// -- The framing ------------------------------------------------------------------------------------------------------

/**
 * How each theme frames each state: its size, its middle in form units, and how far it reaches below that middle. Every
 * form fits inside 64 units above and below the stage's middle at size 1, its widest swing included.
 */
type Frame = readonly [size: number, x: number, y: number, foot: number];
const FRAMES: Record<HeroTheme, Partial<Record<Scene["state"] | "tool", Frame>> & { other: Frame }> = {
	"koi-pond": {
		ready: [1.34, 0, 4, 30], dark: [1.34, 0, 5, 30], listening: [1.02, 0, 5, 48], transcribing: [1.04, 0, 8, 46],
		permission: [1.14, 0, 1, 46], tool: [1.3, 0, 0, 30], other: [1.05, 0, 0, 54],
	},
	neo: {
		ready: [1.72, 0, -1, 24], dark: [1.72, 0, -2, 24], speaking: [1.2, 0, -4, 42], permission: [1.16, 0, 5, 42],
		tool: [1.04, 0, 3, 46], other: [1.16, 0, 0, 46],
	},
};
/** The phone's sizes for Devs' own forms, which stand half as large again here. The lattice is a little smaller and higher, off the shelf. */
const DEVS_FRAMES: Partial<Record<string, readonly [number, number, number]>> = {
	loop: [1, .2, 6.7], helix: [.89, .2, .25], rook: [.63, .2, .4], lattice: [.75, 0, -11], sphere: [.71, -.3, .85],
};
const BASE_UNITS = 128;

// -- The stage --------------------------------------------------------------------------------------------------------

const TICK = 1 / 60, CATCH_UP = 4;
/** Ticks of a theme's opening played out of sight before it shows: two seconds. */
const PRIME = 120;
/** Rook's own rows come first, then its agents'. */
const HERO_GRAINS = 1792;
/** Seconds a theme change takes. */
const VEIL_SECONDS = 1;

type Slot = {
	name: HeroTheme; handle: ThemeHandle; manifest: Manifest; look: Float32Array; tone: Tone;
	rows: Float32Array; count: number; due: number; primed: number; command: string; picks: string;
};

/** The state as the words Koi Pond and Neo take (Theme::form in scripts/particles-web/src/lib.rs). */
function commandOf({ state, activity }: Scene) {
	if (state === "ready") return "rest";
	if (state === "dark") return "quiet";
	if (state === "paused") return "speaking";
	if (state === "permission") return "waiting";
	return state === "thinking" && activity ? `activity ${activity}` : state;
}

/** A steady number for an agent, so it swims the same way each time. */
const seedOf = (id: string) => {
	let hash = 2166136261;
	for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
	return hash >>> 0;
};
const blend = (a: readonly number[], b: readonly number[], w: number) => a.map((v, i) => v + (b[i] - v) * w);

/** Draws Rook into `host` until `stop`. `show` changes what Rook is doing and keeps every grain where it is. */
export function startStage(host: HTMLElement, first: Scene, onEngine: (engine: Engine) => void): Stage {
	const motion = matchMedia("(prefers-reduced-motion: reduce)");
	let canvas = document.createElement("canvas");
	canvas.dataset.infinityMark = "";
	host.append(canvas);
	let scene = first, stopped = false, visible = true, frame = 0, last = 0, clock = 0;
	let stock: Assets | undefined, dust: Dust | null = null, flat: CanvasRenderingContext2D | null = null, fine: Look;
	let grains: ReturnType<typeof devsGrains>, embers: ReturnType<typeof emberField>;
	const slots = new Map<HeroTheme, Slot>();
	let showing: Theme | null = null;
	let change: { from: Theme | null; to: Theme; age: number } | null = null;
	let devsPicks: string[] = [], devsPicked = "";
	let spokeAt = -1, open = 0, roster = "";
	// The stage's size in CSS pixels, then Rook's place on it.
	let width = 0, height = 0, dpr = 1, middle = 0, centre = 0, room = 0, band = 0, base = 1;
	let camera: number[] | null = null;

	const veil = () => change ? 1 - (1 - min(1, change.age / VEIL_SECONDS)) ** 1.7 : 1;
	const side = (theme: Theme): Veil | null =>
		!change ? null : theme === change.to ? [veil(), 1] : theme === change.from ? [veil(), 2] : null;
	const shows = (theme: Theme) => showing === theme || change?.from === theme;
	const weight = (theme: Theme) => !change ? Number(showing === theme)
		: theme === change.to ? veil() : theme === change.from ? 1 - veil() : 0;

	function framing(theme: Theme): Frame {
		const { state, activity } = scene;
		if (theme !== "devs") return FRAMES[theme][state === "thinking" && activity ? "tool" : state === "paused" ? "speaking" : state] ?? FRAMES[theme].other;
		const [size, x, y] = DEVS_FRAMES[grains.form] ?? grains.trim(grains.form);
		return [size * 1.5, x, y, grains.form === "loop" ? 30 : 36 / size];
	}
	/** The camera eases between forms, so a change of form never looks like a cut. */
	function aim(dt: number) {
		const goal = [0, 0, 0, 0];
		let total = 0;
		for (const theme of ["devs", "koi-pond", "neo"] as const) {
			const w = weight(theme) || (!change?.from && change?.to === theme ? 1 : 0);
			if (!w) continue;
			const [size, x, y, foot] = framing(theme);
			// A narrow stage holds the widest forms, the resting ones, by their width.
			const held = min(size, room / (132 * base));
			[held, x, y, foot].forEach((v, i) => goal[i] += v * w);
			total += w;
		}
		if (!total) return;
		const k = camera ? 1 - exp(-3.2 * dt) : 1;
		camera = goal.map((v, i) => camera ? camera[i] + (v / total - camera[i]) * k : v / total);
	}

	/** Koi Pond's agents and the water they have, in form units about Rook. */
	function syncRoster(slot: Slot) {
		const unit = base * FRAMES["koi-pond"].ready![0], rx = room / 2 / unit, ry = band / 2 / unit;
		const value = JSON.stringify({
			agents: scene.agents.slice(0, 16).map(agent => ({ ...agent, seed: seedOf(agent.id), name_half: 0, landed: false })),
			hero_y: REST_Y, fit: { scale: .42, rx, ry, x: 0, y: REST_Y, left: -rx, right: rx },
		});
		if (value === roster) return;
		roster = value;
		slot.handle.roster(JSON.parse(value));
	}
	const inputs = (steps: number) => [REST_Y, 0, open, scene.agents.length ? 0 : 1, 1, scene.families ? 1 : 0, motion.matches ? 1 : 0, steps];

	/** Gives a theme the owner's picks and the state's words, each only when it changed. */
	function direct(slot: Slot) {
		const picks = JSON.stringify(scene.icons[slot.name] ?? null);
		if (slot.picks !== picks) {
			slot.picks = picks;
			slot.look = slot.handle.config({ ...slot.manifest, picks: picksFor(slot.manifest.choices ?? {}, scene.icons[slot.name]) });
			slot.tone = toneOfRows(slot.look);
		}
		if (slot.name === "koi-pond") syncRoster(slot);
		const command = commandOf(scene);
		if (slot.command === command) return;
		slot.command = command;
		slot.handle.form(command);
	}
	function slotOf(name: HeroTheme) {
		let slot = slots.get(name);
		if (!slot) {
			const handle = spare[name].pop() ?? stock!.engine.create();
			slots.set(name, slot = {
				name, handle, manifest: stock!.manifests[name], look: new Float32Array(), tone: toneOfLook(fine), rows: new Float32Array(HERO_GRAINS * STRIDE),
				count: 0, due: 0, primed: 0, command: "", picks: "",
			});
			if (name === "koi-pond") roster = "";
			direct(slot);
			handle.warm();
		}
		return slot;
	}
	function drop(name: Theme | null) {
		const slot = name && name !== "devs" && slots.get(name);
		if (!slot) return;
		slots.delete(slot.name);
		spare[slot.name].push(slot.handle);
	}
	function advance(slot: Slot, steps: number) {
		if (steps < 1) return;
		slot.count = slot.handle.step(inputs(steps));
		slot.rows = slot.handle.rows(slot.rows);
	}

	/** Forms the wanted theme out of sight, then hands the stage to it. True once it shows. */
	function turnTo(theme: Theme) {
		if (theme !== "devs") {
			const slot = slotOf(theme);
			direct(slot);
			if (slot.primed < PRIME) {
				advance(slot, 8);
				slot.primed += 8;
				return;
			}
		} else grains.pose(scene, devsPicks, clock);
		change = { from: showing, to: theme, age: 0 };
		showing = theme;
	}

	function step(dt: number) {
		clock += dt;
		const voiced = scene.state === "speaking" || scene.state === "listening", level = voiced ? cadence(clock) : 0;
		if (change && (change.age += dt) >= VEIL_SECONDS) {
			drop(change.from);
			change = null;
		}
		if (!change && scene.theme !== showing) turnTo(scene.theme);
		// A theme left before it ever showed goes back.
		for (const name of slots.keys()) if (!shows(name) && name !== scene.theme) drop(name);
		open += ((scene.agents.length ? 1 : 0) - open) * (1 - exp(-5 * dt));
		const speaks = clock - spokeAt >= .05;
		if (speaks) spokeAt = clock;
		for (const slot of slots.values()) {
			if (!shows(slot.name)) continue;
			direct(slot);
			if (speaks && (voiced || scene.state === "paused")) slot.handle.form(`level ${level.toFixed(3)}`);
			slot.due += dt / TICK;
			const steps = min(CATCH_UP, floor(slot.due));
			slot.due = min(1, slot.due - steps);
			advance(slot, steps);
		}
		if (shows("devs")) {
			grains.step(scene, devsPicks, level, clock, dt);
			embers.step(dt, grains, flat ? 0 : weight("devs") * (scene.state === "dark" ? 0 : 1));
		}
		aim(dt);
	}

	function tone(): Tone {
		const of = (theme: Theme) => theme === "devs" ? toneOfLook(fine) : slots.get(theme)?.tone ?? toneOfLook(fine);
		const to = of(showing ?? "devs");
		if (!change?.from) return to;
		const from = of(change.from), v = veil();
		return {
			knee: blend(from.knee, to.knee, v), bloom: blend(from.bloom, to.bloom, v), hot: blend(from.hot, to.hot, v),
			tint: blend(from.tint, to.tint, v), target: blend(from.target, to.target, v),
		};
	}

	function draw() {
		if (!camera || !showing) return;
		const [size, x, y, foot] = camera, unit = base * size;
		const origin = [(middle + x * unit) * dpr, (centre + y * unit) * dpr] as const;
		const sets: HeroSet[] = [...slots.values()].filter(({ name }) => shows(name))
			.map(({ name, rows, count, look }) => ({ rows, count, look, veil: side(name) }));
		const devs = shows("devs") ? {
			rows: grains.rows, strands: grains.strands(clock), intensity: grains.intensity, share: grains.share, veil: side("devs"),
			embers: embers.rows, emberCount: embers.count, emberShare: weight("devs"),
		} : null;
		if (!dust) return drawFlat(devs, sets, unit * dpr, origin);
		const top = centre + (foot + 4) * unit;
		dust.draw({
			devs, sets, tone: tone(), time: clock, reduced: motion.matches, dpr, scale: unit * dpr, origin,
			levels: base * dpr >= 3.6 ? 4 : base * dpr >= 2 ? 3 : 2,
			glass: { top, depth: max(.3, min(unit / 2.4, (centre + band / 2 + 28 - top) / 84)), devs: weight("devs"), neo: weight("neo") },
		});
	}

	/** The same grains as plain dots, in their theme's own colours. */
	function drawFlat(devs: { rows: Float32Array; intensity: number; veil: Veil | null } | null, sets: readonly HeroSet[],
		scale: number, origin: readonly [number, number]) {
		if (!flat) return;
		const c = flat;
		c.setTransform(1, 0, 0, 1, 0, 0);
		c.clearRect(0, 0, canvas.width, canvas.height);
		c.setTransform(scale, 0, 0, scale, ...origin);
		c.globalCompositeOperation = "lighter";
		const colour = (rgb: ArrayLike<number>) =>
			`rgb(${Array.from(rgb, v => Math.round(255 * min(1, max(0, v)) ** (1 / 2.2))).join()})`;
		const dot = (x: number, y: number, light: number, r: number, i: number, veil: Veil | null) => {
			const turn = .74 * chance(i), lit = veil ? smooth((veil[0] - turn) / .26) : 1;
			const shown = light * (veil?.[1] === 2 ? 1 - lit : lit);
			if (shown < .02) return;
			c.globalAlpha = min(1, shown);
			c.beginPath();
			c.arc(x, y, r, 0, 7);
			c.fill();
		};
		if (devs) {
			const { base: own, tone } = grains.constants;
			const tones = fine.dark.tones_lin.map(colour);
			for (let i = 0; i < grains.N; i++) {
				c.fillStyle = tones[tone[i]] ?? tones[1];
				const k = i * 6;
				dot(devs.rows[k], devs.rows[k + 1], own[i] * devs.rows[k + 2] * devs.intensity, .9 + .3 * devs.rows[k + 3], i, devs.veil);
			}
		}
		for (const { rows, count, look, veil } of sets) {
			// Four tones for Rook, then three for each agent family, as HERO_VERT reads them.
			const at = (row: number) => colour(look.subarray(row * 4, row * 4 + 3));
			const tones = [0, 1, 2, 3].map(at), families = Array.from({ length: 9 }, (_, i) => at(12 + i));
			for (let i = 0; i < count; i++) {
				const k = i * STRIDE, tone = floor(rows[k + 9]) & 3, family = floor(rows[k + 9]) >> 2, agent = i >= HERO_GRAINS;
				c.fillStyle = family && tone < 3 ? families[min(2, family - 1) * 3 + tone] : tones[tone];
				dot(rows[k], rows[k + 1], rows[k + 2] * (agent ? .32 : .8),
					(agent ? .57 : .95) * (1 + .28 * rows[k + 3]) * max(.3, rows[k + 6]), i, veil);
			}
		}
	}

	/** One crisp picture of the state, for an owner who asked for less motion. */
	function still() {
		for (const name of slots.keys()) if (name !== scene.theme) drop(name);
		change = null;
		showing = scene.theme;
		open = scene.agents.length ? 1 : 0;
		if (scene.theme === "devs") grains.pose(scene, devsPicks, clock);
		else {
			const slot = slotOf(scene.theme);
			direct(slot);
			for (let left = 2 * PRIME; left > 0; left -= 8) {
				if (scene.state === "speaking" || scene.state === "listening") slot.handle.form("level 0.6");
				advance(slot, 8);
			}
		}
		camera = null;
		aim(0);
		draw();
	}

	function tick(now: number) {
		step(min(.1, (now - last) / 1000));
		last = now;
		draw();
		frame = requestAnimationFrame(tick);
	}

	/** Measures the stage and starts or stops the frames, whichever its place on the page now needs. */
	function refresh() {
		cancelAnimationFrame(frame);
		if (stopped || !stock || !visible || document.hidden) return;
		width = host.clientWidth;
		height = host.clientHeight;
		if (!width || !height) return;
		dpr = min(devicePixelRatio, 2);
		const w = Math.round(width * dpr), h = Math.round(height * dpr);
		if (canvas.width !== w) canvas.width = w;
		if (canvas.height !== h) canvas.height = h;
		// Beside the headline where there is room for both, across the stage where the headline sits below it.
		const wide = width >= 480, measure = min(width, 1440);
		room = wide ? min(.54 * measure, 752) : width;
		middle = wide ? width - (width - measure) / 2 - room / 2 : width / 2;
		// Rook keeps to the band between the header's controls and the shelf, whose edge rises into the stage.
		// On a phone it stands in the room that .hero leaves above the headline.
		const over = wide ? 44 : 40;
		band = wide ? height - over - 28 : 152;
		centre = over + band / 2;
		base = band / BASE_UNITS;
		// The pond's rings and the ground's light sit under Rook.
		host.style.setProperty("--rook-x", `${middle}px`);
		host.style.setProperty("--rook-y", `${centre}px`);
		if (motion.matches) return still();
		last = performance.now();
		frame = requestAnimationFrame(tick);
	}

	function pickDevs() {
		const key = JSON.stringify(scene.icons.devs ?? null);
		if (key === devsPicked) return;
		devsPicked = key;
		const forms: Record<string, string> = { lattice: "lattice", astrolabe: "astrolabe", spinner: "spinner2_a" };
		devsPicks = [picksFor(DEVS_CHOICES, scene.icons.devs).thinking ?? []].flat().map(name => forms[name]);
	}

	function prepare() {
		fine = { ...stock!.forms.look, ...FINE_LOOK };
		grains = devsGrains(stock!, DENSE);
		embers = emberField();
		dust = dustGL(canvas, fine, grains.constants);
		if (!dust) {
			// A canvas that once gave a WebGL context gives no 2D one.
			const fresh = canvas.cloneNode() as HTMLCanvasElement;
			canvas.replaceWith(fresh);
			canvas = fresh;
			flat = canvas.getContext("2d");
			grains = devsGrains(stock!, 1);
		}
		canvas.addEventListener("webglcontextlost", lost);
		canvas.addEventListener("webglcontextrestored", restored);
		pickDevs();
		grains.pose(scene, devsPicks, clock);
		onEngine(dust ? "webgl2" : "canvas2d");
	}
	// The browser may take the graphics chip back for a while.
	const lost = (event: Event) => event.preventDefault();
	const restored = () => {
		dust = dustGL(canvas, fine, grains.constants);
		refresh();
	};

	const resize = new ResizeObserver(refresh);
	const view = new IntersectionObserver(([entry]) => {
		visible = entry.isIntersecting;
		refresh();
	});
	motion.addEventListener("change", refresh);
	document.addEventListener("visibilitychange", refresh);
	assets().then(loaded => {
		if (stopped) return;
		stock = loaded;
		prepare();
		view.observe(host);
		resize.observe(host);
	}).catch(error => console.warn("Rook's stage did not start", error));

	return {
		show(next) {
			scene = next;
			if (!stock || stopped) return;
			pickDevs();
			// A still stage has no next frame, so it takes the new pose at once.
			if (motion.matches) refresh();
		},
		stop() {
			stopped = true;
			cancelAnimationFrame(frame);
			resize.disconnect();
			view.disconnect();
			motion.removeEventListener("change", refresh);
			document.removeEventListener("visibilitychange", refresh);
			canvas.removeEventListener("webglcontextlost", lost);
			canvas.removeEventListener("webglcontextrestored", restored);
			for (const name of slots.keys()) drop(name);
			// A page holds only so many WebGL contexts, so this one goes back now.
			if (dust) canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
			canvas.remove();
		},
	};
}
