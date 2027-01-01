import { useEffect, useRef } from "react";
import type { Live } from "./contract.ts";
import { koi, neo } from "./grains.ts";
import styles from "./rook.module.css";

export type Theme = "devs" | "koi-pond" | "neo";
type State = Live["state"];
type Mix = Record<State, number>;

/** How each state carries itself: its light, the pace of its shimmer, the current along the figure and the embers. */
const POSES: Record<State, { light: number; pace: number; current: number; embers: number }> = {
	ready: { light: 1, pace: 1, current: .035, embers: .21 },
	listening: { light: 1, pace: .8, current: .05, embers: .16 },
	transcribing: { light: 1, pace: .8, current: .06, embers: .2 },
	thinking: { light: 1.06, pace: 1.7, current: .7, embers: .46 },
	speaking: { light: 1.04, pace: 1.2, current: .14, embers: .3 },
	permission: { light: 1, pace: .6, current: .02, embers: .12 },
	paused: { light: .66, pace: .3, current: 0, embers: .05 },
	dark: { light: .34, pace: .1, current: 0, embers: 0 },
};
const STATES = Object.keys(POSES) as State[];
const BLEND_SECONDS = .35;
const TURN = 2 * Math.PI;

const smooth = (x: number) => {
	const u = Math.min(1, Math.max(0, x));
	return u * u * (3 - 2 * u);
};
/** A narrow crest once per turn of `x`, with quiet water between crests. */
const crest = (x: number) => (.5 + .5 * Math.cos(x * TURN)) ** 4;
const CREST_MEAN = 35 / 128;
/** Speech as uneven syllables, never a steady pulse. */
const syllable = (x: number) => .25 + .75 * Math.abs(Math.sin(x * 5.3) * Math.sin(x * 2.1 + 1));
const fract = (x: number) => x - Math.floor(x);

/** `along` runs 0 to 1 down the figure, `reach` is the distance from its centre and `focal` the distance from where it looks. */
type Grain = {
	x: number; y: number; r: number; phase: number; light: number; color: string; crest: string;
	along: number; reach: number; focal: number; tx: number; ty: number;
};

const KOI_EYE = [-166, -49] as const;

/** The middle of Neo's arc from its left tip to its right, read off the grains themselves. */
function arcOf(points: readonly Grain[]) {
	const xs = points.map(g => g.x), ys = points.map(g => g.y);
	const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
	const turnOf = (g: Grain) => fract((-1.4 - Math.atan2(
		(g.y - (top + bottom) / 2) / (bottom - top), (g.x - (left + right) / 2) / (right - left))) / TURN);
	const turns = points.map(turnOf).sort((a, b) => a - b);
	const from = turns[Math.floor(turns.length * .004)], to = turns[Math.floor(turns.length * .996)];
	const bins = Array.from({ length: 33 }, () => [0, 0, 0]);
	for (const g of points) {
		g.along = Math.min(1, Math.max(0, (turnOf(g) - from) / (to - from)));
		const bin = bins[Math.round(g.along * 32)];
		bin[0] += g.x;
		bin[1] += g.y;
		bin[2]++;
	}
	const spine = bins.filter(bin => bin[2]).map(([x, y, n]) => [x / n, y / n]);
	return (along: number) => {
		const at = Math.min(.9999, Math.max(0, along)) * (spine.length - 1), i = Math.floor(at), f = at - i;
		const [x0, y0] = spine[i], [x1, y1] = spine[i + 1];
		const span = Math.hypot(x1 - x0, y1 - y0) || 1;
		return { x: x0 + (x1 - x0) * f, y: y0 + (y1 - y0) * f, tx: (x1 - x0) / span, ty: (y1 - y0) / span };
	};
}

function grains(theme: Theme): Grain[] {
	let seed = 71;
	const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
	const spread = () => (random() + random() + random() - 1.5);
	const still = { along: 0, reach: 0, focal: 0, tx: 1, ty: 0 };
	if (theme === "devs") {
		return Array.from({ length: 2800 }, () => {
			const a = random() * TURN;
			const scatter = (random() < .08 ? 18 : 6) * (.35 + Math.abs(Math.cos(a)));
			return {
				x: 168 * Math.sin(a) + spread() * scatter, y: 73 * Math.sin(2 * a) + spread() * scatter,
				r: .54 + random() * .96, phase: random() * 6.28, light: .4 + random() * .6,
				color: random() < .68 ? "#ffd689" : "#fff2cc", crest: "#ffeec2",
				...still, along: a / TURN,
			};
		});
	}

	const fish = theme === "koi-pond";
	const bytes = Uint8Array.from(atob(fish ? koi : neo), c => c.charCodeAt(0));
	const data = new DataView(bytes.buffer);
	return Array.from({ length: bytes.length / 4 }, (_, i) => {
		const p = data.getUint32(i * 4, true);
		const u = ((p & 1023) - 512) / 8, v = (((p >> 10) & 511) - 256) / 8;
		const light = ((p >> 19) & 255) / 255, z = (p >>> 27) / 15 - 1;
		const patch = (x: number, y: number, w: number, h: number) =>
			((u - x) / w) ** 2 + ((v - y) / h) ** 2 < 1 + spread() * .35;
		const red = fish && (patch(-25, -9, 9, 5.5) || patch(-1, -9, 14, 11) || patch(27, -1, 9, 8));
		const shade = z * .55 - (u * .35 + v * .95) / 34;
		const x = fish ? 4.3 * (u * .987 - v * .159) : u * 5.3, y = fish ? 4.3 * (u * .159 + v * .987) : v * 5.3;
		return {
			x, y,
			r: (fish ? 3.25 : 2.45) * (.5 + .42 * random()) * (1 + .4 * z), phase: random() * 6.28,
			light: Math.min(1, .3 + light * 1.15) * (.84 + .16 * z),
			color: red ? shade > .1 ? "#ff5029" : "#bb361f" : shade > .1 ? "#eefaf9" : "#90babb", crest: red ? "#ff8d62" : "#fbfff6",
			...still, along: (x + 220) / 470, tx: .987, ty: .159,
			reach: Math.min(1, Math.hypot((x - 15) / 240, y / 150)),
			focal: Math.hypot(x - KOI_EYE[0], y - KOI_EYE[1]) / 62,
		};
	});
}

/** Grains that exist only while a state needs them: rings on the pond, gold motes round the koi, light along Neo's arc. */
function strays(count: number) {
	let seed = 907;
	const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
	return Array.from({ length: count }, (_, i) => ({
		at: random(), phase: random() * TURN, lane: random() * 2 - 1, r: .7 + random() * 1.1, way: i % 2 ? 1 : -1,
	}));
}

const PRISM = ["#5aa2ff", "#7fe9d2", "#ffd76e", "#ff7d5c"];

type Stage = { show: (state: State, steps: number) => void; stop: () => void };

/** Paints Rook until `stop`. `show` changes what Rook is doing and keeps every grain where it is. */
function drawStage(canvas: HTMLCanvasElement, theme: Theme, first: State, firstSteps: number): Stage {
	const ctx = canvas.getContext("2d");
	if (!ctx) return { show: () => {}, stop: () => {} };
	const points = grains(theme);
	const gold = theme === "devs", fish = theme === "koi-pond";
	const glass = gold ? document.createElement("canvas").getContext("2d") : null;
	const arc = theme === "neo" ? arcOf(points) : null;
	if (arc) for (const g of points) {
		const { tx, ty } = arc(g.along);
		Object.assign(g, { tx, ty, reach: Math.abs(2 * g.along - 1), focal: Math.abs(g.along - .5) / .15 });
	}
	const extras = strays(gold ? 0 : 320);
	const motion = matchMedia("(prefers-reduced-motion: reduce)");
	const only = (state: State) => Object.fromEntries(STATES.map(each => [each, each === state ? 1 : 0])) as Mix;
	let frame = 0, last = 0, visible = true;
	let state = first, steps = firstSteps, mix = only(first), from = mix;
	// Each clock adds up its own speed, so a change of pace bends the motion and never jumps it.
	let clock = 0, since = -1, shimmer = 0, current = 0, embers = 0, stepAt = -9;

	const blend = (key: keyof typeof POSES[State], weights: Mix) =>
		STATES.reduce((sum, each) => sum + weights[each] * POSES[each][key], 0);
	const advance = (seconds: number) => {
		clock += seconds;
		const share = smooth((clock - since) / BLEND_SECONDS), target = only(state);
		mix = Object.fromEntries(STATES.map(each => [each, from[each] + (target[each] - from[each]) * share])) as Mix;
		shimmer += seconds * 1.8 * blend("pace", mix);
		current += seconds * blend("current", mix);
		embers += seconds * blend("embers", mix);
	};

	const paint = (weights: Mix) => {
		const t = clock;
		const { listening, transcribing, thinking, speaking, permission, paused, dark } = weights;
		const light = blend("light", weights), rest = weights.ready;
		const w = canvas.width, h = canvas.height;
		const scale = Math.min(w / 640, h / 346);
		ctx.resetTransform();
		ctx.globalAlpha = 1;
		ctx.clearRect(0, 0, w, h);
		ctx.translate(w * (gold ? .45 : .52), h * (gold ? .40 : .56));
		ctx.scale(scale, scale);
		ctx.globalCompositeOperation = fish ? "source-over" : "lighter";
		const sway = Math.sin(shimmer * .47) * 3;
		const swim = 13 + 4 * thinking - 6 * (permission + dark);
		// Crests read only against calmer grains, so the figure dims a little under them.
		const ground = 1 - .34 * (listening + transcribing + speaking) - .2 * thinking - .3 * permission;
		const stepAge = (t - stepAt) / 1.1;
		for (let i = 0; i < points.length; i++) {
			const g = points[i];
			const side = i % 2 ? 1 : -1;
			const wobble = Math.sin(shimmer + g.phase);
			let { x, y, along, reach, focal, tx, ty } = g;
			let scatterX = 0, scatterY = 0;
			if (gold) {
				// Two currents pass each other on the loop, so each grain finds its strand again where it now is.
				const home = along * TURN, a = home + side * current;
				const sin = Math.sin(a), cos = Math.cos(a);
				const width = (.35 + Math.abs(cos)) / (.35 + Math.abs(Math.cos(home)));
				scatterX = (x - 168 * Math.sin(home)) * width;
				scatterY = (y - 73 * Math.sin(2 * home)) * width;
				x = 168 * sin;
				y = 73 * Math.sin(2 * a);
				tx = 168 * cos;
				ty = 146 * Math.cos(2 * a);
				const span = Math.hypot(tx, ty);
				tx /= span;
				ty /= span;
				reach = Math.abs(sin);
				focal = Math.hypot(x, y) / 52;
				along = fract(a / TURN);
			}
			// The koi's head stays calm round its eye, so the drawn eye never leaves it.
			const loose = fish ? 1 - Math.exp(-focal * focal) : 1;
			let run = gold ? wobble * 1.2 : 0, lift = 0, glow = 0, tidy = 0;
			const sweep = gold ? (x + 168) / 336 : along;
			glow += rest * .4 * crest(sweep * .8 - t * .13);
			if (listening) {
				// Wave trains enter at the edge and close on the centre.
				const wave = crest(reach * 1.7 + t * .8);
				const push = listening * (wave - CREST_MEAN) * 7 * Math.min(1, reach * 4);
				if (arc) run += along < .5 ? push : -push;
				else {
					const span = Math.hypot(x, y) || 1;
					scatterX -= x / span * push;
					scatterY -= y / span * push;
				}
				lift += listening * 2.5 * Math.sin((reach * 1.7 + t * .8) * TURN) * side;
				glow += listening * wave * .95;
			}
			if (transcribing) {
				// Loose grains snap to their places as the front passes, then loosen before the next one.
				const age = fract(t / 1.35 - sweep * .62);
				const set = smooth(age / .17) * (1 - smooth((age - .36) / .64));
				const front = smooth(age / .1) * Math.exp(-Math.max(0, age - .1) * 13);
				const slack = transcribing * (1 - set) * 5;
				scatterX += slack * Math.cos(g.phase);
				scatterY += slack * Math.sin(g.phase);
				tidy = transcribing * set;
				lift -= transcribing * front * 4;
				glow += transcribing * (front * 1.1 + set * .22);
			}
			if (thinking) {
				// The two halves of the figure braid past each other, each with its own sparks.
				const braid = (along * 3 - t * .45) * TURN;
				lift += thinking * (gold ? 9 : 6.5) * side * Math.sin(braid);
				run += thinking * 3.5 * Math.cos(braid + g.phase * .2);
				glow += thinking * .85 * crest(along * 4 - side * t * 1.15 + side * .2);
			}
			if (speaking) {
				// Every syllable leaves the centre and ripples through the grains on its way out.
				const loud = speaking * syllable(t - reach * .55);
				const ripple = (reach * 1.9 - t * 1.6) * TURN + g.phase * .3;
				lift += loud * 6.5 * Math.sin(ripple);
				run += loud * 4 * Math.cos(ripple);
				glow += loud * 1.05 * crest(ripple / TURN);
			}
			if (permission) {
				const near = Math.exp(-focal * focal);
				const gleam = .5 + .5 * Math.sin(t * 2.7 + g.phase);
				lift += permission * near * 2.4 * Math.sin(t * 2.1 + g.phase);
				glow += permission * near * (.45 + .75 * gleam);
			}
			if (paused) lift += paused * 2.6 * Math.sin(t * .8 + g.phase);
			if (stepAge < 1.2) glow += thinking * 1.2 * Math.exp(-(((reach - stepAge * 1.15) / .1) ** 2)) * (1 - stepAge / 1.2);

			const keep = 1 - .68 * tidy - .35 * thinking;
			x += scatterX * (gold ? keep : loose) + (run * tx - lift * ty) * loose;
			y += scatterY * (gold ? keep : loose) + (run * ty + lift * tx) * loose + sway
				+ (fish ? Math.sin(shimmer * 1.11 - g.x * .013) * swim * ((g.x + 220) / 470) ** 2 : wobble * (1 - tidy));
			const r = g.r * (1 + .13 * wobble * (1 - tidy)) * (1 + (fish ? .14 : .3) * Math.min(1, glow));
			ctx.globalAlpha = Math.min(1, g.light * (.9 + wobble * .1) * (ground + glow) * light);
			if (arc) {
				const split = .013 + .012 * Math.min(1, glow);
				for (const k of [-1, 1]) {
					ctx.fillStyle = k < 0 ? "#367fff99" : "#ff702488";
					ctx.fillRect(x * (1 + k * split) - r, y * (1 + k * split) - r, 2 * r, 2 * r);
				}
				ctx.fillStyle = "#fff";
			} else {
				ctx.fillStyle = glow > .62 && g.light > .55 ? g.crest : g.color;
			}
			ctx.beginPath();
			ctx.arc(x, y, r, 0, 7);
			ctx.fill();
			if (fish) {
				ctx.fillStyle = "#ffffff99";
				ctx.fillRect(x - .53 * r, y - .6 * r, .65 * r, .65 * r);
			}
		}
		if (gold) {
			for (let i = 0; i < 90 + 90 * Math.ceil(thinking); i++) {
				const g = points[i];
				const age = fract(embers + g.phase);
				ctx.globalAlpha = .8 * (1 - age) * (i < 90 ? Math.min(1, blend("embers", weights) / .2) : thinking);
				ctx.fillStyle = age < .35 ? "#ffd689" : "#e8a23b";
				ctx.fillRect(g.x * (1 + age * .53) + Math.sin(shimmer * .55 + i) * age * 17, g.y - age * 108, 1.5, 1.5);
			}
			ctx.resetTransform();
			ctx.globalAlpha = .5 * Math.min(1, light);
			if (glass?.canvas.width) ctx.drawImage(glass.canvas, 0, 0);
		} else if (fish) {
			if (listening || speaking) for (let i = 0; i < 288; i++) {
				// Rings of droplets close on the koi while it listens, and leave it while it speaks.
				const e = extras[i], ring = i % 3 / 3;
				const angle = e.phase + i;
				for (const [weight, size] of [[listening, 1 - fract(t * .34 + ring)], [speaking, fract(t * .4 + ring)]]) {
					if (!weight) continue;
					ctx.globalAlpha = weight * .9 * Math.sin(size * Math.PI) * (.7 + .3 * Math.sin(t * 3 + e.phase));
					ctx.fillStyle = i % 4 ? "#a9efe3" : "#ffdc95";
					const rx = 60 + 235 * size + e.lane * 5, ry = 30 + 112 * size + e.lane * 4;
					ctx.beginPath();
					ctx.arc(10 + rx * Math.cos(angle), ry * Math.sin(angle) + sway, e.r * 1.35, 0, 7);
					ctx.fill();
				}
			}
			if (thinking) for (let i = 0; i < 130; i++) {
				const e = extras[i];
				const angle = e.phase + current * 1.9 * (1 + .35 * e.lane);
				const x = (205 + 42 * e.lane) * Math.cos(angle), y = (86 + 26 * e.lane) * Math.sin(angle);
				ctx.globalAlpha = thinking * (.65 + .35 * Math.sin(t * 4 + e.phase * 3));
				ctx.fillStyle = i % 3 ? "#ffd689" : "#fff2cc";
				ctx.beginPath();
				ctx.arc(10 + x * .987 - y * .159, x * .159 + y * .987 + sway, e.r * 1.7, 0, 7);
				ctx.fill();
			}
			const [ex, ey] = KOI_EYE;
			const eye = ctx.createRadialGradient(ex - 7, ey - 6 + sway, 0, ex, ey + sway, 20);
			eye.addColorStop(0, "#b7dcdb");
			eye.addColorStop(.3, "#122729");
			eye.addColorStop(1, "#000709");
			ctx.globalAlpha = Math.min(1, light + .25);
			ctx.fillStyle = eye;
			ctx.beginPath();
			ctx.arc(ex, ey + sway, 20, 0, 7);
			ctx.fill();
		} else if (arc && thinking) {
			// Four colours of light run the arc both ways.
			for (let i = 0; i < extras.length; i++) {
				const e = extras[i];
				const along = fract(e.at + e.way * current * .28 * (1 + .25 * e.lane));
				const at = arc(along);
				const off = e.way * 24 * Math.sin(along * 2 * TURN + e.way * .6) + e.lane * 3;
				ctx.globalAlpha = thinking * Math.sin(along * Math.PI) ** .6;
				ctx.fillStyle = PRISM[i % 4];
				ctx.beginPath();
				ctx.arc(at.x - at.ty * off, at.y + at.tx * off + sway, e.r * 1.6, 0, 7);
				ctx.fill();
			}
		}
	};
	const tick = (now: number) => {
		if (now - last >= 1000 / 30 - 1) {
			advance(Math.min(.1, (now - last) / 1000));
			paint(mix);
			last = now;
		}
		frame = requestAnimationFrame(tick);
	};
	const refresh = () => {
		cancelAnimationFrame(frame);
		if (!visible || document.hidden || !canvas.clientWidth || !canvas.clientHeight) return;
		const ratio = Math.min(devicePixelRatio, 2);
		canvas.width = Math.round(canvas.clientWidth * ratio);
		canvas.height = Math.round(canvas.clientHeight * ratio);
		if (glass) {
			// The reflection is diffuse enough to take once from Rook at rest and reuse until the stage changes size.
			const { width: w, height: h } = canvas;
			glass.canvas.width = 0;
			paint(only("ready"));
			glass.canvas.width = w;
			glass.canvas.height = h;
			glass.translate(0, h * 1.31);
			glass.scale(1, -.84);
			glass.filter = `blur(${Math.min(w / 640, h / 346) * 1.6}px)`;
			glass.drawImage(canvas, 0, 0);
			glass.filter = "none";
			glass.resetTransform();
			const fade = glass.createLinearGradient(0, h * .76, 0, h);
			fade.addColorStop(0, "#000");
			fade.addColorStop(1, "#0000");
			glass.globalCompositeOperation = "destination-in";
			glass.fillStyle = fade;
			glass.fillRect(0, 0, w, h);
		}
		if (motion.matches) mix = only(state);
		paint(mix);
		last = performance.now();
		if (!motion.matches) frame = requestAnimationFrame(tick);
	};
	const resize = new ResizeObserver(refresh);
	const view = new IntersectionObserver(([entry]) => {
		visible = entry.isIntersecting;
		refresh();
	});
	view.observe(canvas);
	resize.observe(canvas);
	motion.addEventListener("change", refresh);
	document.addEventListener("visibilitychange", refresh);
	return {
		show: (next, nextSteps) => {
			if (nextSteps > steps) stepAt = clock;
			steps = nextSteps;
			if (next === state) return;
			state = next;
			from = mix;
			since = clock;
			// A still stage has no next frame, so it takes the new pose at once.
			if (motion.matches) refresh();
		},
		stop: () => {
			cancelAnimationFrame(frame);
			resize.disconnect();
			view.disconnect();
			motion.removeEventListener("change", refresh);
			document.removeEventListener("visibilitychange", refresh);
		},
	};
}

export function RookStage({ theme, flights, state, connected, activityCount }: {
	theme: Theme; flights: number; state: State; connected: boolean; activityCount: number;
}) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const stage = useRef<Stage>(null);
	const shown = connected ? state : "dark";
	useEffect(() => {
		if (!canvas.current) return;
		const drawn = drawStage(canvas.current, theme, shown, activityCount);
		stage.current = drawn;
		return drawn.stop;
	}, [theme]);
	useEffect(() => stage.current?.show(shown, activityCount), [shown, activityCount]);
	return <div className={styles.stage} data-stage-state={connected ? state : "offline"} aria-hidden="true">
		{theme === "koi-pond" && <div className={styles.shadows}>
			{Array.from({ length: Math.min(flights, 4) }, (_, i) => <i key={i} />)}
		</div>}
		<canvas ref={canvas} data-infinity-mark="" />
	</div>;
}
