import { useEffect, useRef } from "react";
import { koi, neo } from "./grains.ts";
import styles from "./rook.module.css";

export type Theme = "devs" | "koi-pond" | "neo";

function grains(theme: Theme) {
	let seed = 71;
	const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
	const spread = () => (random() + random() + random() - 1.5);
	if (theme === "devs") {
		return Array.from({ length: 2800 }, () => {
			const a = random() * 2 * Math.PI;
			const scatter = (random() < .08 ? 18 : 6) * (.35 + Math.abs(Math.cos(a)));
			return {
				x: 168 * Math.sin(a) + spread() * scatter, y: 73 * Math.sin(2 * a) + spread() * scatter,
				r: .54 + random() * .96, phase: random() * 6.28, light: .4 + random() * .6,
				color: random() < .68 ? "#ffd689" : "#fff2cc",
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
		return {
			x: fish ? 4.3 * (u * .987 - v * .159) : u * 5.3,
			y: fish ? 4.3 * (u * .159 + v * .987) : v * 5.3,
			r: (fish ? 3.25 : 2.45) * (.5 + .42 * random()) * (1 + .4 * z), phase: random() * 6.28,
			light: Math.min(1, .3 + light * 1.15) * (.84 + .16 * z),
			color: red ? shade > .1 ? "#ff5029" : "#bb361f" : shade > .1 ? "#eefaf9" : "#90babb",
		};
	});
}

function drawStage(canvas: HTMLCanvasElement, theme: Theme) {
	const ctx = canvas.getContext("2d");
	if (!ctx) return;
	const points = grains(theme);
	const gold = theme === "devs", fish = theme === "koi-pond";
	const glass = gold ? document.createElement("canvas").getContext("2d") : null;
	const motion = matchMedia("(prefers-reduced-motion: reduce)");
	let frame = 0, last = 0, visible = true;
	const paint = (time: number) => {
		const t = time / 1000;
		const w = canvas.width, h = canvas.height;
		const scale = Math.min(w / 640, h / 346);
		ctx.resetTransform();
		ctx.clearRect(0, 0, w, h);
		ctx.translate(w * (gold ? .45 : .52), h * (gold ? .40 : .56));
		ctx.scale(scale, scale);
		ctx.globalCompositeOperation = fish ? "source-over" : "lighter";
		const sway = Math.sin(t * .85) * 3;
		for (const g of points) {
			const shimmer = Math.sin(t * 1.8 + g.phase);
			const x = g.x + (gold ? shimmer * 1.2 : 0);
			const y = g.y + sway + (fish ? Math.sin(t * 2 - x * .013) * 13 * ((x + 220) / 470) ** 2 : shimmer);
			const r = g.r * (1 + .13 * shimmer);
			ctx.globalAlpha = g.light * (.9 + shimmer * .1);
			if (theme === "neo") {
				for (const k of [-1, 1]) {
					ctx.fillStyle = k < 0 ? "#367fff99" : "#ff702488";
					ctx.fillRect(x * (1 + k * .013) - r, y * (1 + k * .013) - r, 2 * r, 2 * r);
				}
				ctx.fillStyle = "#fff";
			} else {
				ctx.fillStyle = g.color;
			}
			ctx.beginPath();
			ctx.arc(x, y, r, 0, 7);
			ctx.fill();
			if (fish) {
				ctx.fillStyle = "#ffffff99";
				ctx.fillRect(x - .53 * r, y - .6 * r, .65 * r, .65 * r);
			}
		}
		ctx.globalAlpha = 1;
		if (gold) {
			for (let i = 0; i < 90; i++) {
				const g = points[i];
				const age = (t * .21 + g.phase) % 1;
				ctx.globalAlpha = .8 * (1 - age);
				ctx.fillStyle = age < .35 ? "#ffd689" : "#e8a23b";
				ctx.fillRect(g.x * (1 + age * .53) + Math.sin(t + i) * age * 17, g.y - age * 108, 1.5, 1.5);
			}
			// The reflection is diffuse enough to reuse until the stage changes size.
			if (glass && !time) {
				glass.canvas.width = w;
				glass.canvas.height = h;
				glass.translate(0, h * 1.31);
				glass.scale(1, -.84);
				glass.filter = `blur(${scale * 1.6}px)`;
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
			ctx.resetTransform();
			ctx.globalAlpha = .5;
			if (glass) ctx.drawImage(glass.canvas, 0, 0);
		} else if (fish) {
			const eye = ctx.createRadialGradient(-173, -55 + sway, 0, -166, -49 + sway, 20);
			eye.addColorStop(0, "#b7dcdb");
			eye.addColorStop(.3, "#122729");
			eye.addColorStop(1, "#000709");
			ctx.fillStyle = eye;
			ctx.beginPath();
			ctx.arc(-166, -49 + sway, 20, 0, 7);
			ctx.fill();
		}
	};
	const tick = (now: number) => {
		if (now - last >= 1000 / 30 - 1) {
			paint(now);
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
		paint(0);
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
	return () => {
		cancelAnimationFrame(frame);
		resize.disconnect();
		view.disconnect();
		motion.removeEventListener("change", refresh);
		document.removeEventListener("visibilitychange", refresh);
	};
}

export function RookStage({ theme, flights }: { theme: Theme; flights: number }) {
	const canvas = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		if (canvas.current) return drawStage(canvas.current, theme);
	}, [theme]);
	return <div className={styles.stage} aria-hidden="true">
		{theme === "koi-pond" && <div className={styles.shadows}>
			{Array.from({ length: Math.min(flights, 4) }, (_, i) => <i key={i} />)}
		</div>}
		<canvas ref={canvas} data-infinity-mark="" />
	</div>;
}
