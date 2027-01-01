import { useEffect, useRef, useState } from "react";
import type { Static } from "@earendil-works/pi-roam/v1";
import type { Fields, Live } from "./contract.ts";
import { startStage, type Engine, type PondAgent, type Stage, type Theme } from "./engine.ts";
import styles from "./rook.module.css";

export type { Theme };
type Row = Static<typeof Fields>;

const FAMILIES = ["other", "codex", "antigravity", "claude"] as const;
export type Family = (typeof FAMILIES)[number];

/** The family a flight's agent belongs to, as on the phone. */
export function agentOf(flight: Row): Family {
	const name = `${flight.agent ?? ""} ${flight.model ?? ""}`.toLowerCase();
	return /codex|gpt|\bsol\b/.test(name) ? "codex" : /claude|opus|sonnet|haiku|fable/.test(name) ? "claude"
		: /antigravity|gemini|neon/.test(name) ? "antigravity" : "other";
}

/** Rook itself, in the form its state has on the desktop, with a pond agent for each flight. */
export function RookStage({ theme, flights, live }: { theme: Theme; flights: readonly Row[]; live: Live }) {
	const host = useRef<HTMLDivElement>(null);
	const stage = useRef<Stage>(null);
	const [engine, setEngine] = useState<Engine>();
	const agents = flights.map((flight, index): PondAgent => ({
		id: String(flight.id ?? flight.title ?? index), family: FAMILIES.indexOf(agentOf(flight)),
		children: [flight.subagents ?? flight.children].flat().filter(child => child && typeof child === "object").length,
	}));
	const scene = {
		theme, state: live.connected ? live.state : "dark" as const, activity: live.overlay_activity ?? "",
		icons: live.icons ?? {}, agents, families: live.planet_colors !== false,
	};
	useEffect(() => {
		const started = startStage(host.current!, scene, setEngine);
		stage.current = started;
		return started.stop;
	}, []);
	useEffect(() => stage.current?.show(scene), [JSON.stringify(scene)]);
	return <div ref={host} className={styles.stage} data-stage-state={live.connected ? live.state : "offline"}
		data-stage-engine={engine} aria-hidden="true" />;
}
