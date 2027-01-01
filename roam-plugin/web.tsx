import { Button, CopyButton, IconButton, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, str, Translations, type JsonValue } from "@earendil-works/pi-roam/v1";
import {
	appView, ChatBubbleIcon, CheckIcon, ChevronRightIcon, CloseIcon, ErrorLine, HostedView, NotAvailable, plugin, Popover,
	SettingsIcon, useAction, useHeld, useNarrowViewport, usePageSlot, usePopup, workspacePage, type Action, type AppProps,
	type Held,
} from "@earendil-works/pi-roam/v1/web";
import { useChrome } from "@earendil-works/pi-roam/v1/web/chrome";
import {
	applyPaneEdit, groupOf, PaneLayout, paneTree, splitPane, type Pane, type PaneId, type PaneNode,
} from "@earendil-works/pi-roam/v1/web/layout";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Console, Desk, Pairing, type Binding, type Live, type Mission, type OwnerEvent } from "./contract.ts";
import { Markdown, webAddress, Written } from "./markdown.tsx";
import { rook, RookApp } from "./plugin.ts";
import { agentOf, RookStage, type Theme } from "./stillwater.tsx";
import styles from "./rook.module.css";

const messages = rook.messages({ en: { title: "Rook" } });
const bridge = plugin("rook.bridge");
const Draft = bridge.pageSlot("draft", { initial: "", stored: { version: 1, schema: str() } });
const ChatSide = bridge.pageSlot("chat-side", { initial: "left", stored: { version: 1, schema: str() } });
const ChatFold = bridge.pageSlot("chat-fold", { initial: "open", stored: { version: 1, schema: str() } });
const ThemeSync = bridge.pageSlot("theme-sync", { initial: "on", stored: { version: 1, schema: str() } });
const LocalTheme = bridge.pageSlot("local-theme", { initial: "devs", stored: { version: 1, schema: str() } });
const HostChrome = bridge.pageSlot("host-chrome", { initial: "hidden", stored: { version: 1, schema: str() } });
const chat = "chat" as PaneId;
const focus = "focus" as PaneId;
const mission = "mission" as PaneId;
const read = ["live", "mission", "turns"] as const;
type Row = Record<string, JsonValue>;
type Send = (event: OwnerEvent) => Promise<{ kind: string }>;

export default defineFacet((_, self) => {
	const title = messages.message("title");
	self.contribute(Translations, messages.translations);
	workspacePage(self, Desk, { title, icon: ChatBubbleIcon });
	appView(self, { id: RookApp, title, icon: ChatBubbleIcon, chrome: "app", component: RookView });
});

const themeOf = (name: string | undefined): Theme => name === "koi-pond" || name === "neo" ? name : "devs";

function RookView(_props: AppProps) {
	const pairing = useHeld(Pairing, {}, ["status"]);
	const console = useHeld(Console, {}, read);
	const [sync, setSync] = usePageSlot(ThemeSync);
	const [local, setLocal] = usePageSlot(LocalTheme);
	const [hostChrome, setHostChrome] = usePageSlot(HostChrome);
	const showHostChrome = hostChrome === "shown";
	// With nothing of Rook to draw, the host's bar is the only way on.
	const lost = [pairing, console].some(({ kind }) => kind === "failed" || kind === "unavailable");
	useChrome(showHostChrome || lost);
	if (pairing.kind === "failed") return <ErrorLine text={pairing.error} />;
	if (pairing.kind === "unavailable") return <NotAvailable />;
	if (pairing.kind !== "ready") return null;
	const synced = sync !== "off";
	const theme = themeOf(synced ? console.kind === "ready" ? console.held.data.live.theme : undefined : local);
	const host: Host = { shown: showHostChrome, toggle: () => setHostChrome(showHostChrome ? "hidden" : "shown") };
	return <Pair held={pairing.held} theme={theme} host={host}>{(pair, settings) => {
		if (console.kind === "failed") return <ErrorLine text={console.error} />;
		if (console.kind !== "ready") return null;
		return <DeskView theme={theme} key={pair.installation_id} pair={pair} held={console.held} bare={!showHostChrome}
			settings={<div className={styles.tools}>
				<ThemeSwitcher theme={theme} synced={synced} pick={next => {
					setLocal(next);
					setSync("off");
				}} toggleSync={() => {
					// Leaving Rook's theme keeps what is on screen, so nothing changes until the owner picks.
					if (synced) setLocal(theme);
					setSync(synced ? "off" : "on");
				}} />
				{settings}
			</div>} />;
	}}</Pair>;
}

/** Pi Roam's own bar round Rook: hidden unless the owner asks for it. */
type Host = { shown: boolean; toggle: () => void };

function HostToggle({ host }: { host: Host }) {
	return <Button className={styles.button} hierarchy="tertiary" data-host-chrome-toggle=""
		onClick={host.toggle}>{host.shown ? "Hide Pi Roam bar" : "Show Pi Roam bar"}</Button>;
}

const THEMES: readonly { theme: Theme; name: string }[] = [
	{ theme: "devs", name: "Devs" }, { theme: "koi-pond", name: "Koi Pond" }, { theme: "neo", name: "Neo" },
];

/** This device's theme: Rook's own while synced, or one picked here that leaves Rook's alone. */
function ThemeSwitcher({ theme, synced, pick, toggleSync }: {
	theme: Theme; synced: boolean; pick: (theme: Theme) => void; toggleSync: () => void;
}) {
	const popup = usePopup();
	const id = useId();
	return <Popover.Root popup={popup}>
		<Popover.Trigger render={<IconButton className={styles.gear} density="default" aria-label="Theme settings"
			data-theme-switcher-trigger="" />}>
			<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
				strokeLinejoin="round" aria-hidden="true">
				<path d="M10 2.75a7.25 7.25 0 1 0 0 14.5c1.1 0 1.7-.75 1.7-1.6 0-.95-.7-1.25-.7-2.05 0-.75.6-1.35 1.45-1.35h1.6a3.2 3.2 0 0 0 3.2-3.25C17.25 5.4 14 2.75 10 2.75Z" />
				<path d="M6.4 10.4h.01M7.9 6.9h.01M11.9 6.3h.01" strokeWidth="2" />
			</svg>
		</Popover.Trigger>
		<Popover.Portal>
			<Popover.Positioner align="end" sideOffset={6}>
				<Popover.Popup className={`${styles.theme} ${styles.popover}`} data-theme={theme} data-theme-switcher="">
					<header>
						<Popover.Title>Theme</Popover.Title>
						<Popover.Close render={<IconButton className={styles.gear} aria-label="Close theme settings" />}>
							<CloseIcon />
						</Popover.Close>
					</header>
					<button type="button" className={styles.switchRow} role="switch" aria-checked={synced} data-theme-sync=""
						aria-labelledby={`${id}name`} aria-describedby={`${id}note`} onClick={toggleSync}>
						<span><strong id={`${id}name`}>Sync with Rook</strong>
							<small id={`${id}note`}>Follows Rook's active theme on this device</small></span>
						<i className={styles.switch} aria-hidden="true" />
					</button>
					<div className={styles.themes} role="group" aria-label="Theme">
						{THEMES.map(each => <button key={each.theme} type="button" data-theme-option={each.theme}
							aria-pressed={theme === each.theme} onClick={() => pick(each.theme)}>
							<i className={styles.swatch} aria-hidden="true">{each.theme === "devs" && <InfinityMark />}</i>
							{each.name}
						</button>)}
					</div>
				</Popover.Popup>
			</Popover.Positioner>
		</Popover.Portal>
	</Popover.Root>;
}

const LOOP = "M32 18C25.5 9.5 20.5 6 15.5 6 9 6 4.5 11.4 4.5 18S9 30 15.5 30C20.5 30 25.5 26.5 32 18S43.5 6 48.5 6"
	+ "C55 6 59.5 11.4 59.5 18S55 30 48.5 30C43.5 30 38.5 26.5 32 18Z";
const FRONT = "M15.5 30C20.5 30 25.5 26.5 32 18S43.5 6 48.5 6";
/** The middle of FRONT, where the two strands cross. */
const CROSSING = "M23.19 27.19C25.88 25.25 28.75 22.25 32 18S38.13 10.75 40.81 8.81";

/** Rook's emblem: one gold loop that passes over itself. The mask opens the gap where the back strand goes under. */
function InfinityMark({ large }: { large?: boolean }) {
	const id = useId();
	const strand = (d: string) => <>
		<path d={d} stroke={`url(#${id}gold)`} strokeWidth="6.5" strokeLinecap="butt" />
		<path d={d} stroke="#fdebb4" strokeWidth="1.1" transform="translate(-0.5 -1.4)" />
	</>;
	return <svg className={styles.infinity} data-infinity-mark="" data-large={large} viewBox="0 0 64 36" fill="none"
		strokeLinecap="round" aria-hidden="true">
		<defs>
			<linearGradient id={`${id}gold`} gradientUnits="userSpaceOnUse" x1="8" y1="2" x2="54" y2="34">
				<stop stopColor="#fde293" /><stop offset="0.5" stopColor="#ebb341" /><stop offset="1" stopColor="#c98822" />
			</linearGradient>
			<mask id={`${id}under`} maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="36">
				<path d="M0 0h64v36H0z" fill="#fff" />
				<path d={CROSSING} stroke="#000" strokeWidth="11.5" strokeLinecap="butt" />
			</mask>
		</defs>
		<g mask={`url(#${id}under)`}>{strand(LOOP)}</g>
		{strand(FRONT)}
	</svg>;
}

type Side = "left" | "right";

/** A window with Chat's pane on `side`: filled for a move there, or with an arrow for folding the pane away. */
function DockIcon({ side, fold }: { side: Side; fold?: boolean }) {
	return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
		strokeLinejoin="round" aria-hidden="true">
		<g transform={side === "right" ? "matrix(-1 0 0 1 20 0)" : undefined}>
			<rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2.5" />
			<path d="M8 3.75v12.5" />
			{fold ? <path d="M13.75 7.75 11.5 10l2.25 2.25" />
				: <path d="M8 3.75H5.25a2.5 2.5 0 0 0-2.5 2.5v7.5a2.5 2.5 0 0 0 2.5 2.5H8z" fill="currentColor" />}
		</g>
	</svg>;
}

function Moment({ at }: { at: number }) {
	const date = new Date(at);
	const clock = { hour: "numeric", minute: "2-digit" } as const;
	const today = date.toDateString() === new Date().toDateString();
	return <time dateTime={date.toISOString()} title={date.toLocaleString()}>
		{today ? date.toLocaleTimeString([], clock) : date.toLocaleString([], { month: "short", day: "numeric", ...clock })}
	</time>;
}

function Pair({ held, theme, host, children }: {
	theme: Theme; host: Host;
	held: Held<typeof Pairing, readonly ["status"]>;
	children: (pair: Binding, settings: ReactNode) => ReactNode;
}) {
	const action = useAction(held);
	const [minted, setMinted] = useState<{ code: string; expires_at: number } | null>(null);
	const pair = held.data.status;
	useEffect(() => {
		if (pair) setMinted(null);
	}, [pair?.installation_id]);
	if (!pair) return <section className={`${styles.theme} ${styles.pairStage}`}>
		<InfinityMark large />
		<h2>Pair Rook</h2>
		<p>Enter the one-time code on the device running Rook. The code expires in ten minutes.</p>
		<output className={styles.code}>{minted && <>
			<code>{minted.code}</code>
			<span>Expires at <Moment at={minted.expires_at} /></span>
			<CopyButton className={styles.button} hierarchy="secondary" value={minted.code}>Copy code</CopyButton>
		</>}</output>
		<Button className={styles.button} hierarchy={minted ? "tertiary" : "primary"} pending={action.pending} onClick={async () => {
			const result = await action.run(ctx => held.plain.mint({}, ctx));
			if (result.kind === "done") setMinted(result.value);
		}}>{minted ? "Create a new code" : "Create pairing code"}</Button>
		<HostToggle host={host} />
		<ErrorLine text={action.error} />
	</section>;
	return children(pair, <SettingsMenu theme={theme} host={host} pair={pair} action={action}
		rotate={async () => {
			const result = await action.run(ctx => held.plain.rotate({}, ctx));
			if (result.kind === "done") setMinted(result.value);
		}}
		unpair={async () => { await action.run(ctx => held.plain.revoke(ctx)); }} />);
}

/**
 * The one place for who is signed in. Rook has no account of its own yet, so it states the local workspace and nothing
 * else. A sign-in shared by every surface, such as a company account, replaces the body of this section.
 */
function AccountSeam() {
	return <section className={styles.setting} data-account-seam="">
		<h3>Account</h3>
		<div className={styles.settingRow}>
			<p>Local workspace<small>Signed in through Pi on this device</small></p>
			<Status tone="good">Active</Status>
		</div>
	</section>;
}

function SettingsMenu({ pair, theme, host, action, rotate, unpair }: {
	theme: Theme; host: Host;
	pair: Binding; action: Action; rotate: () => Promise<void>; unpair: () => Promise<void>;
}) {
	const popup = usePopup();
	const [confirm, setConfirm] = useState<"rotate" | "unpair" | null>(null);
	useEffect(() => {
		if (!popup.open) setConfirm(null);
	}, [popup.open]);
	return <Popover.Root popup={popup}>
		<Popover.Trigger render={<IconButton className={styles.gear} density="default" aria-label="Settings" />}>
			<SettingsIcon />
		</Popover.Trigger>
		<Popover.Portal>
			<Popover.Positioner align="end" sideOffset={6}>
				<Popover.Popup className={`${styles.theme} ${styles.popover}`} data-theme={theme} data-pairing-settings="">
					<header>
						<Popover.Title>Settings</Popover.Title>
						<Popover.Close render={<IconButton className={styles.gear} aria-label="Close settings" />}>
							<CloseIcon />
						</Popover.Close>
					</header>
					<AccountSeam />
					<section className={styles.setting} data-pairing="">
						<h3>Pairing</h3>
						<dl>
							<div><dt>Status</dt><dd>Paired</dd></div>
							<div><dt>Device</dt><dd><code>{pair.installation_id}</code></dd></div>
							<div><dt>Workspace</dt><dd><code>{pair.workspace}</code></dd></div>
						</dl>
						{confirm ? <>
							<p>{confirm === "rotate" ? "Disconnect Rook and create a new pairing code?"
								: "Unpair Rook? Sync stops until you pair again."}</p>
							<div className={styles.actions}>
								<Button className={styles.button} hierarchy="tertiary" autoFocus disabled={action.pending}
									onClick={() => setConfirm(null)}>Cancel</Button>
								<Button className={styles.button} hierarchy="secondary" semantic="negative" pending={action.pending}
									onClick={confirm === "rotate" ? rotate : unpair}>
									{confirm === "rotate" ? "Disconnect and rotate" : "Confirm unpair"}
								</Button>
							</div>
						</> : <>
							<p>Both actions disconnect Rook from this workspace.</p>
							<div className={styles.actions}>
								<Button className={styles.button} hierarchy="secondary" onClick={() => setConfirm("rotate")}>Rotate code</Button>
								<Button className={styles.button} hierarchy="secondary" semantic="negative"
									onClick={() => setConfirm("unpair")}>Unpair</Button>
							</div>
						</>}
						<ErrorLine text={action.error} />
					</section>
					<section className={styles.setting}>
						<h3>Host &amp; Plugins</h3>
						<div className={styles.settingRow}>
							<p>Pi Roam bar<small>Home, Plugins and preferences</small></p>
							<HostToggle host={host} />
						</div>
					</section>
				</Popover.Popup>
			</Popover.Positioner>
		</Popover.Portal>
	</Popover.Root>;
}

type Arrangement = `${"plain" | "staged"}-${Side}` | "collapsed-plain" | "collapsed-staged";

/** The widths for each arrangement. All of them place the same three groups, so a pane keeps its state as it moves. */
function layouts(): Record<Arrangement, PaneNode> {
	const initial = paneTree([chat, focus, mission]);
	const split = splitPane(initial, mission, initial.paneGroup, "right");
	const tree = splitPane(split, focus, initial.paneGroup, "right");
	const row = (...shares: [PaneId, number][]): PaneNode => ({
		kind: "split", direction: "row",
		children: shares.map(([pane]) => groupOf(tree, pane)!), sizes: shares.map(([, share]) => share),
	});
	return {
		"plain-left": row([chat, 0.38], [mission, 0.62]),
		"plain-right": row([mission, 0.62], [chat, 0.38]),
		"staged-left": row([chat, 0.26], [focus, 0.48], [mission, 0.26]),
		"staged-right": row([mission, 0.26], [focus, 0.48], [chat, 0.26]),
		// A collapsed Chat has no pane. The layout gives its share to the others by their own sizes.
		"collapsed-plain": row([chat, 0.38], [mission, 0.62]),
		"collapsed-staged": row([chat, 0.26], [focus, 0.74 * 0.62], [mission, 0.74 * 0.38]),
	};
}

/** A value as Markdown, so structured data reads as a list and never as raw JSON. */
function prose(value: JsonValue | undefined, indent = ""): string {
	if (value === null || value === undefined) return "";
	if (typeof value !== "object") return String(value);
	const entries: [string, JsonValue | undefined][] = Array.isArray(value)
		? value.map(each => ["", each]) : Object.entries(value).map(([key, each]) => [`**${key.replaceAll("_", " ")}** `, each]);
	return entries.map(([label, each]) => `${indent}- ${label}${each && typeof each === "object"
		? "\n" + prose(each, indent + "  ") : prose(each)}`).join("\n");
}

function describe(row: Row) {
	return prose(row.title || row.wish || row.name || row.question || row.text || row.summary || row.label);
}

const TONES = {
	working: ["working", "running", "active", "listening", "transcribing", "thinking", "speaking", "pending", "queued", "in progress"],
	asking: ["asking", "waiting", "blocked", "permission", "failed", "failing", "failure", "error", "changes requested",
		"conflicting", "conflicts"],
	good: ["ready", "live", "passing", "passed", "success", "approved", "mergeable"],
	info: ["done", "completed", "landed", "merged"],
} as const;
type Tone = keyof typeof TONES | "idle";
const toneOf = new Map(Object.entries(TONES).flatMap(([tone, names]) =>
	names.map((name): [string, Tone] => [name, tone as Tone])));
const tone = (status: string) => toneOf.get(status.toLowerCase().replaceAll("_", " ")) ?? "idle";

function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
	return <span className={styles.chip} data-tone={tone}><i className={styles.dot} aria-hidden="true" />{children}</span>;
}

const SOURCES: Partial<Record<string, string>> = { herdr: "Herdr", t3: "T3" };

/** Where a flight runs. A flight from T3 has the id machine/thread. */
function flightSource(row: Row) {
	const id = String(row.id ?? "");
	if (row.agent === "herdr" || id.startsWith("herdr:")) return "Herdr";
	return SOURCES[prose(row.source).toLowerCase()] ?? (id.includes("/") ? "T3" : "");
}

const LANDED_FLIGHTS: ReadonlySet<string> = new Set([
	"landed", "done", "completed", "settled", "finished", "closed", "idle", "stopped", "cancelled", "canceled",
]);
const FINISHED_WORK: ReadonlySet<string> = new Set([
	"done", "live", "completed", "landed", "merged", "closed", "dropped", "cancelled", "canceled",
]);

function isFlightActive(row: Row): boolean {
	const status = prose(row.status || row.state).toLowerCase().replaceAll("_", " ").trim();
	return !status || !LANDED_FLIGHTS.has(status);
}

function isWorkActive(row: Row): boolean {
	const state = prose(row.state || row.status).toLowerCase().replaceAll("_", " ").trim();
	return !FINISHED_WORK.has(state);
}

function countSubagents(row: Row): number {
	const children = row.subagents ?? row.children;
	if (!Array.isArray(children)) return 0;
	let total = 0;
	for (const child of children) {
		if (child !== null && typeof child === "object" && !Array.isArray(child)) {
			total += 1 + countSubagents(child);
		}
	}
	return total;
}

/** What a flight's light does: it runs along the lane for work, breathes for a question and holds still once landed. */
const lane = (row: Row) => ({
	"data-agent": agentOf(row),
	"data-state": !isFlightActive(row) ? "landed" : tone(prose(row.status || row.state)) === "asking" ? "asking" : "working",
});

function Flight({ row, nested, settled }: { row: Row; nested?: boolean; settled?: boolean }) {
	const children = row.subagents ?? row.children;
	const source = nested ? "" : flightSource(row);
	const title = prose(row.title || row.name || row.doing || row.id) || "Untitled flight";
	const doing = prose(row.doing);
	const status = prose(row.status || row.state);
	const subagents = Array.isArray(children) ? children.filter((child): child is Row =>
		child !== null && typeof child === "object" && !Array.isArray(child)) : [];
	const subCount = nested ? 0 : countSubagents(row);
	return <article className={nested ? styles.flight : `${styles.panel} ${styles.flight}`}
		data-flight-card="" data-settled={settled ? "" : undefined} data-tone={tone(status)}>
		{!nested && <span className={styles.lanes} aria-hidden="true">
			{[row, ...subagents].slice(0, 4).map((each, i) => <i key={i} {...lane(each)} />)}
		</span>}
		<div className={styles.titleRow}>
			<strong>{nested && <i className={styles.pip} {...lane(row)} aria-hidden="true" />}{title}</strong>
			{subCount > 0 && <span className={styles.badge} data-subagent-count="">
				{subCount} {subCount === 1 ? "subagent" : "subagents"}
			</span>}
			{source && <span className={styles.badge}>{source}</span>}
			{status && <Status tone={tone(status)}>{status}</Status>}
		</div>
		{doing && doing !== title && <p>{doing}</p>}
		{(row.machine || row.project) && <div className={styles.meta}>
			{row.machine && <span className={styles.badge}>{prose(row.machine)}</span>}
			{row.project && <span className={styles.badge}>{prose(row.project)}</span>}
		</div>}
		{subagents.length > 0 && <ul className={styles.branch}>
			{subagents.map((child, index) => <li key={String(child.id ?? index)}><Flight row={child} nested /></li>)}
		</ul>}
	</article>;
}

function FlightsView({ rows, snapshotAt, empty }: { rows: readonly Row[]; snapshotAt: number; empty: string }) {
	const [showLanded, setShowLanded] = useState(false);
	const active = rows.filter(isFlightActive);
	const landed = rows.filter(row => !isFlightActive(row));
	if (!active.length && !landed.length) {
		return <p>{snapshotAt ? empty : "Waiting for Rook's first update."}</p>;
	}
	return <div className={styles.flightsWrap} data-flights-view="">
		{active.length > 0 ? <div className={styles.cards} data-flights-active="">
			{active.map((row, index) => <Flight key={String(row.item_id ?? row.id ?? index)} row={row} />)}
		</div> : <p className={styles.quietNote}>{empty}</p>}
		{landed.length > 0 && <div className={styles.settledWrap}>
			<button type="button" className={styles.pill} data-flights-landed-toggle=""
				aria-expanded={showLanded} onClick={() => setShowLanded(current => !current)}>
				{showLanded ? `Hide recently landed (${landed.length})` : `Recently landed (${landed.length})`}
				<ChevronRightIcon aria-hidden />
			</button>
			{showLanded && <div className={styles.cards} data-flights-landed-list="">
				{landed.map((row, index) => <Flight key={String(row.item_id ?? row.id ?? index)} row={row} settled />)}
			</div>}
		</div>}
	</div>;
}

/** A field of a pull request in words. The sources send plain text, an object or a list of objects. */
function word(value: JsonValue | undefined): string {
	if (Array.isArray(value)) return [...new Set(value.map(word).filter(Boolean))].join(", ");
	if (value && typeof value === "object") {
		return word(value.state ?? value.status ?? value.conclusion ?? value.title ?? value.name ?? value.ref);
	}
	return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

const ARCHIVED_PRS_KEY = "rook.roam.archivedPrs.v1";
const HIDE_OLD_PRS_KEY = "rook.roam.hideOldPrs.v1";
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function loadArchivedPrs(): string[] {
	try {
		const raw = globalThis.localStorage?.getItem(ARCHIVED_PRS_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
	} catch {
		return [];
	}
}

function saveArchivedPrs(keys: readonly string[]) {
	try {
		globalThis.localStorage?.setItem(ARCHIVED_PRS_KEY, JSON.stringify(keys));
	} catch {
		// Ignore storage errors in restricted contexts.
	}
}

function loadHideOldPrs(): boolean {
	try {
		return globalThis.localStorage?.getItem(HIDE_OLD_PRS_KEY) === "1";
	} catch {
		return false;
	}
}

function saveHideOldPrs(hide: boolean) {
	try {
		globalThis.localStorage?.setItem(HIDE_OLD_PRS_KEY, hide ? "1" : "0");
	} catch {
		// Ignore storage errors in restricted contexts.
	}
}

function prKey(row: Row): string {
	const repo = word(row.repo ?? row.project).toLowerCase();
	const number = word(row.number);
	if (repo && number) return `${repo}#${number}`;
	const url = word(row.url);
	if (url) return url.toLowerCase();
	if (number) return `#${number}`;
	return String(row.id ?? describe(row) ?? "");
}

function parseStamp(value: JsonValue | undefined): number {
	if (typeof value === "string" && value.trim()) {
		const parsed = Date.parse(value);
		return Number.isFinite(parsed) ? parsed : 0;
	}
	return epochMs(value);
}

function prTime(row: Row): number {
	return parseStamp(row.updated_at ?? row.updated ?? row.created_at ?? row.created);
}

function prAgeStamp(row: Row): number {
	return parseStamp(row.created_at ?? row.created ?? row.updated_at ?? row.updated);
}

function isPrOlderThan30d(row: Row, now = Date.now()): boolean {
	const stamp = prAgeStamp(row);
	return stamp > 0 && now - stamp > THIRTY_DAYS_MS;
}

/** Human-readable relative age label such as "2h old", "6 days old", "1 week old", or "2 months old". */
function formatAge(ms: number, now = Date.now()): string {
	const diff = Math.max(0, now - ms);
	const mins = Math.floor(diff / 60_000);
	if (mins < 1) return "just now";
	if (mins < 60) return `${mins}m old`;
	const hours = Math.floor(diff / 3_600_000);
	if (hours < 24) return `${hours}h old`;
	const days = Math.floor(diff / 86_400_000);
	if (days < 7) return `${days} ${days === 1 ? "day" : "days"} old`;
	if (days < 30) {
		const weeks = Math.floor(days / 7);
		return `${weeks} ${weeks === 1 ? "week" : "weeks"} old`;
	}
	if (days < 365) {
		const months = Math.max(1, Math.floor(days / 30));
		return `${months} ${months === 1 ? "month" : "months"} old`;
	}
	const years = Math.floor(days / 365);
	return `${years} ${years === 1 ? "year" : "years"} old`;
}

function AgeBadge({ at }: { at: number }) {
	if (!at) return null;
	const date = new Date(at);
	const old = Date.now() - at > THIRTY_DAYS_MS;
	return <time className={styles.prAge} data-pr-age="" data-old={old ? "" : undefined}
		dateTime={date.toISOString()} title={date.toLocaleString()}>{formatAge(at)}</time>;
}

/** Priority tier for PRs: 0 = failing CI or conflicts, 1 = review/changes needed, 2 = ready/open, 3 = draft/waiting. */
function prPriority(row: Row): number {
	const state = word(row.state || row.status).toLowerCase().replaceAll("_", " ");
	const checks = word(row.checks ?? row.ci).toLowerCase().replaceAll("_", " ");
	const review = word(row.review ?? row.reviews ?? row.review_decision).toLowerCase().replaceAll("_", " ");
	if (row.has_conflict === true || /fail|error/.test(checks)) return 0;
	if (/changes requested|review required/.test(review) || row.upstream_feedback === true || state === "changes requested") return 1;
	if (state === "draft" || row.draft === true || row.waiting_on_upstream === true) return 3;
	return 2;
}

function prAccentTone(row: Row, archived?: boolean): Tone {
	if (archived) return "idle";
	const tier = prPriority(row);
	if (tier === 0) return "asking";
	if (tier === 1) return "working";
	if (tier === 2) {
		const state = word(row.state || row.status).toLowerCase();
		const review = word(row.review ?? row.reviews ?? row.review_decision).toLowerCase();
		if (state === "ready" || review === "approved") return "good";
		return "info";
	}
	return "idle";
}

function PullRequestRow({ row, archived, exiting, onArchive, onUnarchive }: {
	row: Row; archived?: boolean; exiting?: boolean;
	onArchive?: () => void; onUnarchive?: () => void;
}) {
	const title = describe(row) || "Untitled pull request";
	const address = webAddress(word(row.url));
	const source = word(row.orchestrator || row.source || row.agent);
	const signals = [
		{ label: "", value: word(row.state || row.status) },
		{ label: "CI ", value: word(row.checks ?? row.ci) },
		{ label: "", value: word(row.review ?? row.reviews ?? row.review_decision) },
		{ label: "", value: row.has_conflict === true ? "conflicts" : "" },
	].filter(({ value }) => value && value !== "none");
	const branch = word(row.branch ?? row.head ?? row.head_ref);
	const number = word(row.number);
	const thread = word(row.thread ?? row.flight);
	const places = [row.repo ?? row.project, row.machine].map(word).filter(Boolean);
	const ageAt = prAgeStamp(row);
	const tier = prPriority(row);
	return <div className={styles.feedSlot} data-exiting={exiting ? "" : undefined}>
		<div className={styles.feedClip}>
			<article className={`${styles.panel} ${styles.prRow}`} data-pull-request="" data-priority={tier}
				data-archived={archived ? "" : undefined} data-tone={prAccentTone(row, archived)}>
				<Glyph name="prs" />
				<div className={styles.prMain}>
					<div className={styles.titleRow}>
						{number && <code className={styles.number}>#{number}</code>}
						<strong>{address ? <a href={address} target="_blank" rel="noopener noreferrer">{title}</a> : title}</strong>
						{source && <span className={styles.badge}>{SOURCES[source.toLowerCase()] ?? source}</span>}
					</div>
					{signals.length > 0 && <div className={styles.meta}>{signals.map(({ label, value }) =>
						<Status key={label + value} tone={tone(value)}>{label}{value.replaceAll("_", " ").toLowerCase()}</Status>)}</div>}
					{(branch || places.length > 0 || ageAt > 0) && <div className={`${styles.meta} ${styles.places}`}>
						{places.map((place, index) => <span key={index}>{place}</span>)}
						{branch && <code>{branch}</code>}
						{ageAt > 0 && <AgeBadge at={ageAt} />}
					</div>}
					{thread && <p className={styles.prThread} data-pr-thread="" title={thread}>{thread}</p>}
				</div>
				<div className={styles.prActions}>
					{archived ? <Button className={styles.button} hierarchy="tertiary" data-pr-unarchive=""
						onClick={onUnarchive}>Unarchive</Button>
						: <Button className={styles.button} hierarchy="tertiary" data-pr-archive="" disabled={exiting}
							onClick={onArchive} aria-label="Archive" title="Archive">
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
								<rect x="3.4" y="4.6" width="17.2" height="4.6" rx="1.6" />
								<path d="M5 9.4v7.8a2.4 2.4 0 0 0 2.4 2.4h9.2a2.4 2.4 0 0 0 2.4-2.4V9.4M9.8 13h4.4" />
							</svg>
						</Button>}
				</div>
			</article>
		</div>
	</div>;
}

function PullRequestFeed({ rows, archivedKeys, hideOldPrs, snapshotAt, empty, onArchive, onUnarchive }: {
	rows: readonly Row[]; archivedKeys: ReadonlySet<string>; hideOldPrs: boolean; snapshotAt: number; empty: string;
	onArchive: (key: string) => void; onUnarchive: (key: string) => void;
}) {
	const [showArchived, setShowArchived] = useState(false);
	const [exiting, setExiting] = useState<ReadonlySet<string>>(() => new Set());
	const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

	useEffect(() => () => {
		for (const timer of timers.current.values()) clearTimeout(timer);
		timers.current.clear();
	}, []);

	const compare = (a: { row: Row; index: number }, b: { row: Row; index: number }) => {
		const prio = prPriority(a.row) - prPriority(b.row);
		if (prio !== 0) return prio;
		const timeDiff = prTime(b.row) - prTime(a.row);
		if (timeDiff !== 0) return timeDiff;
		const numA = Number(a.row.number) || 0;
		const numB = Number(b.row.number) || 0;
		if (numA !== numB) return numB - numA;
		return a.index - b.index;
	};

	const now = Date.now();
	const indexed = rows.map((row, index) => ({ key: prKey(row) || String(index), row, index }));
	const unarchived = indexed.filter(({ key }) => !archivedKeys.has(key));
	const hiddenOldCount = hideOldPrs ? unarchived.filter(({ row }) => isPrOlderThan30d(row, now)).length : 0;
	const active = (hideOldPrs ? unarchived.filter(({ row }) => !isPrOlderThan30d(row, now)) : unarchived).sort(compare);
	const archived = indexed.filter(({ key }) => archivedKeys.has(key)).sort(compare);

	const startArchive = (key: string) => {
		if (timers.current.has(key)) return;
		setExiting(prev => new Set([...prev, key]));
		const timer = setTimeout(() => {
			timers.current.delete(key);
			setExiting(prev => {
				const next = new Set(prev);
				next.delete(key);
				return next;
			});
			onArchive(key);
		}, 260);
		timers.current.set(key, timer);
	};

	if (!unarchived.length && !archived.length) {
		return <p>{snapshotAt ? empty : "Waiting for Rook's first update."}</p>;
	}
	return <div className={styles.prFeed} data-pr-feed="">
		{active.length > 0 ? active.map(({ key, row }) => <PullRequestRow key={key} row={row}
			exiting={exiting.has(key)} onArchive={() => startArchive(key)} />)
			: <p className={styles.quietNote}>{hiddenOldCount > 0
				? `All ${hiddenOldCount} active PR${hiddenOldCount === 1 ? " is" : "s are"} older than 30 days.`
				: "All tracked PRs are archived."}</p>}
		{archived.length > 0 && <div className={styles.archivedWrap}>
			<button type="button" className={styles.pill} data-pr-archived-toggle=""
				aria-expanded={showArchived} onClick={() => setShowArchived(current => !current)}>
				{showArchived ? `Hide archived (${archived.length})` : `Show archived (${archived.length})`}
				<ChevronRightIcon aria-hidden />
			</button>
			{showArchived && <div className={styles.archivedList} data-pr-archived-list="">
				{archived.map(({ key, row }) => <PullRequestRow key={key} row={row} archived
					onUnarchive={() => onUnarchive(key)} />)}
			</div>}
		</div>}
	</div>;
}

/** Dated timestamp for ledger rows, such as "Today · 3:12 PM" or "Dec 21 · 4:05 PM". */
function LedgerMoment({ at }: { at: number }) {
	const ms = epochMs(at);
	if (!ms) return null;
	const date = new Date(ms);
	const clock = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
	const now = new Date();
	const today = date.toDateString() === now.toDateString();
	const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString() === date.toDateString();
	const day = today ? "Today" : yesterday ? "Yesterday"
		: date.toLocaleDateString([], { month: "short", day: "numeric" });
	return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{day} · {clock}</time>;
}

function workTime(row: Row): number {
	return epochMs(row.changed) || epochMs(row.live_at) || epochMs(row.finished)
		|| epochMs(row.made) || epochMs(row.updated) || epochMs(row.created)
		|| epochMs(row.updated_at) || epochMs(row.created_at);
}

function WorkRow({ row, settled }: { row: Row; settled?: boolean }) {
	const [open, setOpen] = useState(false);
	const drawerId = useId();
	const state = prose(row.state || row.status);
	const stateKey = state.toLowerCase();
	const title = mailHeadline(describe(row)) || "Untitled work";
	const news = cleanMailBody(prose(row.news));
	const tryCmd = cleanMailBody(prose(row.try));
	const commit = word(row.commit);
	const waitsOn = word(row.waits_on);
	const stamp = workTime(row);
	const hasDrawer = Boolean(news || tryCmd || waitsOn);
	const preview = stateKey === "running" && news ? mailHeadline(news) : "";
	return <article className={`${styles.panel} ${styles.workRow}`} data-work-row="" data-state={stateKey}
		data-tone={tone(state)} data-open={open ? "" : undefined} data-settled={settled ? "" : undefined}>
		<button type="button" className={styles.workTrigger} data-work-trigger=""
			aria-expanded={hasDrawer ? open : undefined} aria-controls={hasDrawer ? drawerId : undefined}
			onClick={() => hasDrawer && setOpen(current => !current)}>
			<div className={styles.workMain}>
				<div className={styles.workTop}>
					{state && <Status tone={tone(state)}>{state}</Status>}
					{row.project && <span className={styles.badge}>{prose(row.project)}</span>}
					{row.machine && <span className={styles.badge}>{prose(row.machine)}</span>}
					{commit && <code className={styles.commit}>{commit.slice(0, 7)}</code>}
					{stamp > 0 && <span className={styles.workStamp}><LedgerMoment at={stamp} /></span>}
				</div>
				<strong className={styles.workTitle}>{title}</strong>
				{preview && !open && <p className={styles.workPreview}>{preview}</p>}
			</div>
			{hasDrawer && <ChevronRightIcon className={styles.mailChevron} aria-hidden />}
		</button>
		{hasDrawer && <div id={drawerId} className={styles.mailDrawer} hidden={!open}>
			{open && <div className={styles.mailBody} data-work-detail="">
				{waitsOn && <p className={styles.waitsOn}>Waiting on <strong>{waitsOn}</strong></p>}
				{news && <div className={styles.mailProse}><Markdown text={news} /></div>}
				{tryCmd && <div className={styles.try}><span className={styles.label}>Try</span><Written quiet reply={tryCmd} /></div>}
			</div>}
		</div>}
	</article>;
}

function WorkLedger({ heading, rows, snapshotAt, empty }: {
	heading: ReactNode; rows: readonly Row[]; snapshotAt: number; empty: string;
}) {
	const [query, setQuery] = useState("");
	const sorted = [...rows]
		.map((row, index) => ({ key: String(row.id ?? row.item_id ?? index), row, index, time: workTime(row), numId: Number(row.id) || 0 }))
		.sort((a, b) => (b.time - a.time) || (b.numId - a.numId) || (a.index - b.index));
	const needle = query.trim().toLowerCase();
	const filtered = needle ? sorted.filter(({ row }) => {
		const haystack = [
			describe(row), prose(row.project), prose(row.machine), prose(row.state || row.status),
			prose(row.news), prose(row.try), word(row.commit), word(row.waits_on),
		].join(" ").toLowerCase();
		return haystack.includes(needle);
	}) : sorted;
	const active = filtered.filter(({ row }) => isWorkActive(row));
	const completed = filtered.filter(({ row }) => !isWorkActive(row));

	if (!sorted.length) return <>
		<div className={styles.sectionHead}>{heading}</div>
		<p>{snapshotAt ? empty : "Waiting for Rook's first update."}</p>
	</>;
	return <div className={styles.ledger} data-work-ledger="">
		<div className={styles.sectionHead}>
			{heading}
			<div className={styles.searchBar} data-work-search-bar="">
				<svg className={styles.searchIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6"
					strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
					<circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" />
				</svg>
				<input type="search" className={styles.searchInput} data-work-search="" aria-label="Search work"
					placeholder="Search work" value={query}
					onChange={event => setQuery(event.currentTarget.value)} />
				{needle && <span className={styles.searchCount}>{filtered.length} of {sorted.length}</span>}
				{query && <button type="button" className={styles.searchClear} aria-label="Clear work search"
					onClick={() => setQuery("")}><CloseIcon /></button>}
			</div>
		</div>
		{filtered.length > 0 ? <>
			{active.length > 0 ? <div className={styles.ledgerList} data-work-active-list="">
				{active.map(({ key, row }) => <WorkRow key={key} row={row} />)}
			</div> : !needle && <p className={styles.quietNote}>No active work running right now.</p>}
			{completed.length > 0 && <div className={styles.settledGroup} data-work-completed="">
				<div className={styles.subHead} data-work-completed-heading="">
					<span className={styles.label}>Completed / Live ({completed.length})</span>
					<small>Finished and deployed items</small>
				</div>
				<div className={styles.ledgerList} data-work-completed-list="">
					{completed.map(({ key, row }) => <WorkRow key={key} row={row} settled />)}
				</div>
			</div>}
		</> : <p className={styles.quietNote}>No work matches "{query.trim()}".</p>}
	</div>;
}

/** Normalize Unix timestamps (seconds or milliseconds) to epoch milliseconds. */
function epochMs(value: JsonValue | undefined): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
	return value < 1e12 ? value * 1000 : value;
}

/** Compact relative timestamp with full local timestamp on hover. */
function RelativeMoment({ at }: { at: number }) {
	const ms = epochMs(at);
	if (!ms) return null;
	const date = new Date(ms);
	const diff = Math.max(0, Date.now() - ms);
	const mins = Math.floor(diff / 60_000);
	const hours = Math.floor(diff / 3_600_000);
	const clock = { hour: "numeric", minute: "2-digit" } as const;
	const today = date.toDateString() === new Date().toDateString();
	const text = mins < 1 ? "just now" : mins < 60 ? `${mins}m ago`
		: hours < 6 ? `${hours}h ago`
			: today ? date.toLocaleTimeString([], clock)
				: date.toLocaleString([], { month: "short", day: "numeric", ...clock });
	return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{text}</time>;
}

const WATCHER_TAIL = /(?:^|\n+)\s*Tell\s+\S+(?:\s+\S+)?\s+what was done and what (?:he|she|they) ha(?:s|ve) to decide[^\n]*(?:\n\s*Do not act on it as new work\.?)?\s*$/i;
const NO_NEW_WORK = /(?:^|\n+)\s*Do not act on it as new work\.?\s*$/i;

/** Strip internal watcher boilerplate instructions from display text while preserving all real content. */
function cleanMailBody(text: string): string {
	return text.replace(/\r\n?/g, "\n").replace(WATCHER_TAIL, "").replace(NO_NEW_WORK, "").trim();
}

/** Turn a raw summary line into a crisp plain-text one-line headline (no raw markdown tokens or internal ids). */
function mailHeadline(text: string): string {
	const firstLine = cleanMailBody(text).split("\n").find(line => line.trim()) ?? "";
	return firstLine
		.replace(/^#{1,6}\s+/, "")
		.replace(/^[-*+]\s+/, "")
		.replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
		.replace(/file:\/\/[^\s)\]]+/gi, match => match.replace(/[?#].*$/, "").split("/").pop() || match)
		.replace(/[*_`~]/g, "")
		.replace(/\s*\[id\s+\d+\]/gi, "")
		.replace(/\s+/g, " ")
		.trim();
}

function mailTime(row: Row): number {
	return epochMs(row.created) || epochMs(row.created_at) || epochMs(row.observed_at) || epochMs(row.updated) || epochMs(row.updated_at);
}

function mailTone(row: Row): Tone {
	if (row.state === "snoozed") return "idle";
	const kind = prose(row.kind).toLowerCase();
	if (kind === "decision" || kind === "question" || kind === "review") return "working";
	if (kind === "error" || kind === "blocked" || kind === "alert") return "asking";
	return "idle";
}

function mailAction(row: Row, action: "dismiss" | "snooze"): OwnerEvent {
	return { kind: "mailbox_action", payload: {
		item_id: row.item_id as string | number, revision: row.revision as string | number,
		action, ...(action === "snooze" ? { until: Date.now() + 3600000 } : {}),
	} };
}

function MailCard({ row, send, entering, exiting, onDismissStart, onDismissFail }: {
	row: Row; send: Send; entering?: boolean; exiting?: boolean;
	onDismissStart: () => void; onDismissFail: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const drawerId = useId();
	const rawSummary = describe(row);
	const cleanSummary = cleanMailBody(rawSummary).replace(/\s*\[id\s+\d+\]/gi, "").trim();
	const headline = mailHeadline(rawSummary) || "Untitled item";
	const rawDetail = prose(row.detail);
	const cleanDetail = cleanMailBody(rawDetail);
	const summaryLines = cleanSummary.split("\n").filter(line => line.trim());
	const hasExtraSummary = summaryLines.length > 1;
	const body = cleanDetail && cleanDetail !== cleanSummary
		? (hasExtraSummary ? `${cleanSummary}\n\n${cleanDetail}` : cleanDetail)
		: (hasExtraSummary ? cleanSummary : "");
	const kind = prose(row.kind) || "Item";
	const kindKey = kind.toLowerCase();
	const stamp = mailTime(row);
	const thread = word(row.thread);
	const pr = word(row.pr);
	const hasDrawer = Boolean(body || thread || pr);

	const act = async (action: "dismiss" | "snooze") => {
		if (busy || exiting) return;
		setBusy(true);
		if (action === "dismiss") onDismissStart();
		const result = await send(mailAction(row, action));
		if (result.kind !== "done") {
			setBusy(false);
			if (action === "dismiss") onDismissFail();
		} else if (action === "snooze") {
			setBusy(false);
		}
	};

	return <div className={styles.mailSlot} data-entering={entering ? "" : undefined} data-exiting={exiting ? "" : undefined}>
		<div className={styles.mailClip}>
			<article className={`${styles.panel} ${styles.mail}`} data-mail-card="" data-kind={kindKey}
				data-tone={mailTone(row)} data-open={open ? "" : undefined}>
				<div className={styles.mailRow}>
					<button type="button" className={styles.mailTrigger} data-mail-trigger=""
						aria-expanded={hasDrawer ? open : undefined} aria-controls={hasDrawer ? drawerId : undefined}
						onClick={() => hasDrawer && setOpen(current => !current)}>
						<div className={styles.mailMain}>
							<div className={styles.mailTop}>
								<span className={styles.mailKind} data-kind={kindKey}>{kind}</span>
								<div className={styles.mailMeta}>
									{row.state === "snoozed" && <span className={styles.badge}>snoozed{typeof row.snoozed_until === "number" && <>
										{" until "}<Moment at={epochMs(row.snoozed_until)} /></>}</span>}
									{row.project && <span className={styles.badge}>{prose(row.project)}</span>}
									{row.machine && <span className={styles.badge}>{prose(row.machine)}</span>}
									{stamp > 0 && <RelativeMoment at={stamp} />}
								</div>
							</div>
							<strong className={styles.mailTitle}>{headline}</strong>
						</div>
						{hasDrawer && <ChevronRightIcon className={styles.mailChevron} aria-hidden />}
					</button>
					<div className={styles.mailActions} data-mail-actions="">
						<Button className={styles.button} hierarchy="secondary" disabled={busy || exiting}
							onClick={() => void act("dismiss")}>Dismiss</Button>
						<Button className={styles.button} hierarchy="tertiary" disabled={busy || exiting}
							onClick={() => void act("snooze")}>Snooze 1h</Button>
					</div>
				</div>
				{hasDrawer && <div id={drawerId} className={styles.mailDrawer} hidden={!open}>
					{open && <div className={styles.mailBody} data-mail-detail="">
						{body && <div className={styles.mailProse}><Markdown text={body} /></div>}
						{(thread || pr) && <div className={`${styles.meta} ${styles.places}`}>
							{thread && <span>{thread}</span>}
							{pr && <code>{pr}</code>}
						</div>}
					</div>}
				</div>}
			</article>
		</div>
	</div>;
}

type MailEntry = { key: string; row: Row; entering?: boolean; exiting?: boolean };

/** Durable vertical Mailbox feed: anchored to original created time so in-place edits never jump items to the top. */
function MailboxFeed({ rows, snapshotAt, empty, send }: {
	rows: readonly Row[]; snapshotAt: number; empty: string; send: Send;
}) {
	const sorted = [...rows]
		.map((row, index) => ({ key: String(row.item_id ?? row.id ?? index), row, index, time: mailTime(row) }))
		.sort((a, b) => (b.time - a.time) || (a.index - b.index));
	const [entries, setEntries] = useState<MailEntry[]>(() => sorted.map(({ key, row }) => ({ key, row })));
	const seen = useRef<Set<string> | null>(null);
	const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

	useEffect(() => () => {
		for (const timer of timers.current.values()) clearTimeout(timer);
		timers.current.clear();
	}, []);

	const scheduleDrop = (key: string) => {
		if (timers.current.has(key)) return;
		const timer = setTimeout(() => {
			timers.current.delete(key);
			setEntries(current => current.filter(entry => !(entry.key === key && entry.exiting)));
		}, 280);
		timers.current.set(key, timer);
	};

	const signature = sorted.map(({ key, row }) => `${key}:${String(row.revision ?? "")}:${String(row.state ?? "")}:${String(row.updated ?? "")}:${String(row.summary ?? row.title ?? "")}`).join("|");
	useEffect(() => {
		const liveKeys = new Set(sorted.map(item => item.key));
		const initial = seen.current === null;
		const priorSeen = seen.current ?? new Set<string>();
		seen.current = new Set([...priorSeen, ...liveKeys]);

		setEntries(prev => {
			const prevMap = new Map(prev.map(entry => [entry.key, entry]));
			const next: MailEntry[] = [];
			for (const { key, row } of sorted) {
				const existing = prevMap.get(key);
				const pendingTimer = timers.current.get(key);
				if (pendingTimer && !existing?.exiting) {
					clearTimeout(pendingTimer);
					timers.current.delete(key);
				}
				next.push({
					key, row,
					entering: !initial && !priorSeen.has(key),
					exiting: existing?.exiting && Boolean(timers.current.get(key)),
				});
			}
			for (const entry of prev) {
				if (!liveKeys.has(entry.key)) {
					next.push({ ...entry, entering: false, exiting: true });
					scheduleDrop(entry.key);
				}
			}
			return next;
		});
	}, [signature]);

	if (!entries.length) return <p>{snapshotAt ? empty : "Waiting for Rook's first update."}</p>;
	return <div className={styles.mailFeed} data-mailbox-feed="">
		{entries.map(entry => <MailCard key={entry.key} row={entry.row} send={send}
			entering={entry.entering} exiting={entry.exiting}
			onDismissStart={() => {
				setEntries(current => current.map(each => each.key === entry.key ? { ...each, exiting: true } : each));
				scheduleDrop(entry.key);
			}}
			onDismissFail={() => {
				const timer = timers.current.get(entry.key);
				if (timer) {
					clearTimeout(timer);
					timers.current.delete(entry.key);
				}
				setEntries(current => current.map(each => each.key === entry.key ? { ...each, exiting: false } : each));
			}} />)}
	</div>;
}

const sections = [
	{ source: "flights", title: "Flights", heading: "Flights", empty: "All clear. Nothing in flight." },
	{ source: "prs", title: "PRs", heading: "Active PRs", empty: "No unmerged PRs managed by Rook right now." },
	{ source: "mailbox", title: "Mailbox", heading: "Mailbox", empty: "All clear. Nothing waiting for you." },
	{ source: "work", title: "Work", heading: "Work", empty: "No work is open. Ask Rook in Chat to add some." },
] as const;
type Source = (typeof sections)[number]["source"];

/**
 * A tab's icon. `face` parts are areas that fill in the filled drawing, `ink` parts are lines on a face, and `ghost`
 * parts show only while the icon plays.
 */
function Glyph({ name, playing }: { name: Source | "all"; playing?: boolean }) {
	return <svg className={styles.glyph} data-glyph={name} data-playing={playing ? "" : undefined} viewBox="0 0 24 24" fill="none"
		stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		{name === "all" && <>
			<rect x="3.4" y="3.4" width="7.2" height="9" rx="2.3" />
			<rect x="13.4" y="3.4" width="7.2" height="5.6" rx="2.3" />
			<rect x="13.4" y="11.6" width="7.2" height="9" rx="2.3" />
			<rect x="3.4" y="15" width="7.2" height="5.6" rx="2.3" />
		</>}
		{name === "flights" && <>
			<path d="M20.7 3.3 3.9 9.2a.75.75 0 0 0-.07 1.38l6.55 3.04 3.04 6.55a.75.75 0 0 0 1.38-.07Z" />
			<path d="M20.7 3.3 10.4 13.6" />
		</>}
		{name === "prs" && <>
			<path d="M6.3 8.4v7.2" />
			<path data-part="branch" d="M17.7 15.6V9.9a4 4 0 0 0-4-4h-2" />
			<path data-part="arrow" d="m13.7 3.1-2.8 2.8 2.8 2.8" />
			<path data-part="packet" data-ghost="" pathLength="1" strokeWidth="3.8" d="M17.7 15.6V9.9a4 4 0 0 0-4-4H8.9" />
			<circle data-part="trunk" cx="6.3" cy="5.9" r="2.5" /><circle data-part="base" cx="6.3" cy="18.1" r="2.5" />
			<circle data-part="commit" cx="17.7" cy="18.1" r="2.5" />
		</>}
		{name === "mailbox" && <>
			<path data-part="open" data-ghost="" d="M4.4 6.4 10.5 1.5a2.4 2.4 0 0 1 3 0l6.1 4.9" />
			<g data-part="letter" data-ghost="">
				<path data-face="" d="M7.6 3.2h8.8a1.2 1.2 0 0 1 1.2 1.2V15H6.4V4.4a1.2 1.2 0 0 1 1.2-1.2Z" />
				<path data-ink="" strokeWidth="1.2" d="M9.3 6.5h5.4" />
			</g>
			<rect data-face="" x="2.9" y="5.4" width="18.2" height="13.4" rx="3.1" />
			<path data-ink="" data-part="flap" d="m4.1 7.4 6.2 5.1a2.7 2.7 0 0 0 3.4 0l6.2-5.1" />
		</>}
		{name === "work" && <>
			<path d="M8.5 7.3V6.1a2.3 2.3 0 0 1 2.3-2.3h2.4a2.3 2.3 0 0 1 2.3 2.3v1.2" />
			<rect x="2.9" y="7.3" width="18.2" height="12.4" rx="3.1" />
			<path data-ink="" data-part="belt" d="M3 12.2a21 21 0 0 0 18 0M12 13v2.5" />
			<path data-ink="" data-part="check" data-ghost="" pathLength="1" d="m6.2 11.3 1.2 1.2 2.1-2.4" />
			<path data-ink="" data-part="bar" data-ghost="" d="M12 11.4h5.6" />
			<path data-ink="" data-part="bullet" data-ghost="" strokeWidth="2.4" d="M7.8 15.9h.01" />
			<path data-ink="" data-part="bar" data-ghost="" d="M12 15.9h4" />
		</>}
	</svg>;
}

const RAYS = [
	["red", "1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"],
	["green", "0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0"],
	["blue", "0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0"],
] as const;

/** A stylesheet resolves a url against its own file, so the page hands these to it. */
const LIT: CSSProperties & Record<`--${string}`, string> = { "--lit-body": "url(#rook-lit-body)", "--lit-rim": "url(#rook-lit-rim)" };

/** The gold that Devs' open tab fills with, and the filters that part Neo's moving icon into three colours of light. */
function IconLight() {
	return <svg className={styles.light} aria-hidden="true">
		<linearGradient id="rook-lit-body" gradientUnits="userSpaceOnUse" x1="12" y1="2.5" x2="12" y2="21.5">
			<stop stopColor="#17110a" /><stop offset=".42" stopColor="#26190a" />
			<stop offset=".74" stopColor="#6e4413" /><stop offset="1" stopColor="#d98e2c" />
		</linearGradient>
		<linearGradient id="rook-lit-rim" gradientUnits="userSpaceOnUse" x1="12" y1="3" x2="12" y2="21">
			<stop stopColor="#b87a29" /><stop offset="1" stopColor="#fbbd5e" />
		</linearGradient>
		{RAYS.map(([ray, values]) => <filter key={ray} id={`rook-ray-${ray}`} x="-60%" y="-60%" width="220%" height="220%"
			colorInterpolationFilters="sRGB"><feColorMatrix values={values} /></filter>)}
	</svg>;
}

/** One tab of Mission Control. Its icon plays when the pointer arrives, when the tab is pressed and when `beat` changes. */
function Tab({ name, theme, beat, pressed, className, onPress, children }: {
	name: Source | "all"; theme: Theme; beat: string | number; pressed: boolean; className: string; onPress: () => void; children: ReactNode;
}) {
	const [plays, setPlays] = useState(0);
	const [moving, setMoving] = useState(false);
	const until = useRef(0);
	const heard = useRef(beat);
	// A play that is under way finishes, so a press right after the pointer arrives never cuts it short.
	const play = () => {
		const now = performance.now();
		if (now < until.current) return;
		until.current = now + 950;
		setPlays(count => count + 1);
		setMoving(true);
	};
	useEffect(() => {
		if (!moving) return;
		const timer = setTimeout(() => setMoving(false), 950);
		return () => clearTimeout(timer);
	}, [moving]);
	useEffect(() => {
		if (heard.current === beat) return;
		heard.current = beat;
		play();
	}, [beat]);
	return <button type="button" className={className} aria-pressed={pressed}
		onPointerEnter={event => event.pointerType === "mouse" && play()}
		onClick={() => {
			play();
			onPress();
		}}>
		<span className={styles.art} data-moving={moving ? "" : undefined}>
			{(theme === "neo" ? RAYS : [[]]).map(([ray], i) => <span key={i} className={styles.ray}
				style={ray && moving ? { filter: `url(#rook-ray-${ray})` } : undefined}>
				{[styles.thin, styles.full].map(look => <span key={look} className={look}>
					<Glyph key={plays} name={name} playing={plays > 0} />
				</span>)}
			</span>)}
		</span>
		{children}
	</button>;
}

function Surface({ theme }: { theme: Theme }) {
	const id = useId();
	const gold = theme === "devs";
	const curve = gold ? "M0 35Q700 -21 1000 10" : "M-2000 21H-90C-45 21 -51 5 0 5S45 21 90 21H2000";
	return <svg className={styles.edge} viewBox={gold ? "0 0 1000 36" : "-100 0 200 22"}
		aria-hidden="true" preserveAspectRatio="none">
		<defs>
			<linearGradient id={id} gradientUnits="userSpaceOnUse" x1={gold ? 0 : -1000} x2={1000}>
				<stop stopColor="currentColor" stopOpacity=".12" />
				<stop offset={gold ? ".7" : ".5"} stopColor="currentColor" />
				<stop offset="1" stopColor="currentColor" stopOpacity={gold ? ".3" : ".12"} />
			</linearGradient>
		</defs>
		<path d={curve + (gold ? "V37H0Z" : "V23H-2000Z")} />
		<path d={curve} fill="none" stroke={`url(#${id})`} strokeWidth="1.1" />
	</svg>;
}

function Headline({ card, letter, flights, send, reply }: {
	card: Row | null; letter?: Row; flights: number; send: Send; reply: (headline: string) => void;
}) {
	const id = card?.card_id ?? card?.id;
	const title = card ? describe(card) || prose(card.tool) : letter ? mailHeadline(describe(letter)) : "";
	const detail = card ? card.desk ? "Answer this question at your desk." : "Waiting for your permission."
		: letter ? mailHeadline(prose(letter.detail)) || "Waiting for your answer." : "";
	return <div className={styles.hero}>
		<h1>{title || (card || letter ? "Rook needs an answer" : flights ? `${flights} in flight` : "All clear")}</h1>
		{detail && <p>{detail}</p>}
		{card ? !card.desk && (typeof id === "string" || typeof id === "number") && <div className={styles.keys}>
			{[true, false].map(answer => <Button key={String(answer)} className={styles.button}
				hierarchy={answer ? "primary" : "secondary"}
				onClick={() => send({ kind: "card_answer", payload: { card_id: id, answer } })}>
				{answer ? "Answer yes" : "No"}
			</Button>)}
		</div> : letter && <div className={styles.keys}>
			<Button className={styles.button} hierarchy="primary" onClick={() => reply(title)}>Answer</Button>
			<Button className={styles.button} hierarchy="secondary"
				onClick={() => send(mailAction(letter, "snooze"))}>Snooze 1 hour</Button>
			<Button className={styles.button} hierarchy="secondary"
				onClick={() => send(mailAction(letter, "dismiss"))}>Dismiss</Button>
		</div>}
	</div>;
}

function MissionControl({ theme, reply, live, snapshot, settings, showChat, send }: {
	theme: Theme; reply: (headline: string) => void;
	live: Live; snapshot: Mission; settings: ReactNode; showChat: ReactNode; send: Send;
}) {
	const [shown, setShown] = useState<Source | "all">("all");
	const [archivedList, setArchivedList] = useState<string[]>(loadArchivedPrs);
	const [hideOldPrs, setHideOldPrs] = useState<boolean>(loadHideOldPrs);
	const archivedKeys = new Set(archivedList);
	const archivePr = (key: string) => setArchivedList(current => {
		if (current.includes(key)) return current;
		const next = [...current, key];
		saveArchivedPrs(next);
		return next;
	});
	const unarchivePr = (key: string) => setArchivedList(current => {
		const next = current.filter(each => each !== key);
		saveArchivedPrs(next);
		return next;
	});
	const toggleHideOldPrs = () => setHideOldPrs(current => {
		const next = !current;
		saveHideOldPrs(next);
		return next;
	});
	const { flights, mailbox, work } = snapshot;
	const now = Date.now();
	const activeFlights = flights.filter(isFlightActive);
	const activeWork = work.filter(isWorkActive);
	const openMailbox = mailbox.filter(row => row.state !== "snoozed");
	const letter = openMailbox.filter(row => (!row.state || row.state === "open")
		&& (row.permission || ["needs", "decision", "question"].includes(prose(row.kind))))
		.sort((a, b) => mailTime(b) - mailTime(a))[0];
	const allPrs = snapshot.prs ?? [];
	const unarchivedPrs = allPrs.filter(row => !archivedKeys.has(prKey(row)));
	const oldPrCount = unarchivedPrs.filter(row => isPrOlderThan30d(row, now)).length;
	const visiblePrs = hideOldPrs ? unarchivedPrs.filter(row => !isPrOlderThan30d(row, now)) : unarchivedPrs;
	const rows: Record<Source, readonly Row[]> = {
		flights, mailbox, work, prs: allPrs,
	};
	const counts: Record<Source, number> = {
		flights: activeFlights.length, prs: visiblePrs.length, mailbox: openMailbox.length, work: activeWork.length,
	};
	const stale = (source: Source) => {
		const value = prose(snapshot.freshness[source]);
		return value === "ok" || value === "fresh" ? "" : value;
	};
	const activeFlightTones = activeFlights.map(row => tone(prose(row.status || row.state)));
	const activeWorkTones = activeWork.map(row => tone(prose(row.state || row.status)));
	const prNeedsAction = visiblePrs.some(row => prPriority(row) <= 1);
	const pulse: Partial<Record<Source, Tone | false>> = {
		flights: activeFlightTones.includes("asking") ? "asking" : activeFlightTones.includes("working") && "working",
		prs: prNeedsAction && "asking",
		work: activeWorkTones.includes("asking") ? "asking" : activeWorkTones.includes("working") && "working",
	};
	return <section className={`${styles.column} ${styles.mission}`}>
		<header className={styles.sky}>
			<RookStage theme={theme} flights={activeFlights} live={live} />
			<div className={styles.head}>
				<h2>Mission Control</h2>
				{live.connected && <Status tone="good">Connected</Status>}
				<small>{snapshot.snapshot_at ? <><span>Updated </span><Moment at={snapshot.snapshot_at} /></>
					: "Waiting for an update"}</small>
				{showChat}
				{settings}
			</div>
			{!live.connected && <p className={styles.stale} role="status">
				Rook disconnected. These details may be out of date.</p>}
			<Headline card={live.card} letter={letter} flights={activeFlights.length} send={send} reply={reply} />
		</header>
		<div className={styles.shelf}>
			{theme === "devs" && <Surface theme={theme} />}
			<IconLight />
			<div className={styles.strip} style={LIT} role="group" aria-label="Show in Mission Control">
				<Tab name="all" theme={theme} beat={Object.values(counts).join()} className={styles.all} pressed={shown === "all"}
					onPress={() => setShown("all")}>
					{theme !== "devs" && shown === "all" && <Surface theme={theme} />}All
				</Tab>
				{sections.map(({ source, title }) => <Tab key={source} name={source} theme={theme} beat={counts[source]}
					className={styles.metric} pressed={shown === source} onPress={() => setShown(shown === source ? "all" : source)}>
					{theme !== "devs" && shown === source && <Surface theme={theme} />}
					<b>{counts[source]}</b>
					{" "}<span className={styles.label}>{title}</span>
					{stale(source) ? <i className={styles.dot} data-stale="" title="This source is out of date" />
						: pulse[source] && <i className={styles.dot} data-tone={pulse[source]} />}
				</Tab>)}
			</div>
		</div>
		<div className={styles.board}>
			{sections.filter(({ source }) => shown === "all" || shown === source).map(({ source, heading, empty }) => {
				const title = <h3 className={styles.label}>{heading}{stale(source) && <small>{stale(source)}</small>}</h3>;
				return <section key={source} className={styles.section} data-section={source}
					data-empty={rows[source].length ? undefined : ""}>
					{source !== "work" && <div className={styles.sectionHead}>
						{title}
						{source === "prs" && allPrs.length > 0 && <button type="button" className={styles.filterBtn}
							data-pr-old-toggle="" aria-pressed={hideOldPrs} onClick={toggleHideOldPrs}>
							{hideOldPrs ? (oldPrCount > 0 ? `Show all (${oldPrCount} older)` : "Show all")
								: (oldPrCount > 0 ? `Hide >30d (${oldPrCount})` : "Hide >30d")}
						</button>}
					</div>}
					{source === "mailbox"
						? <MailboxFeed rows={rows.mailbox} snapshotAt={snapshot.snapshot_at} empty={empty} send={send} />
						: source === "prs"
							? <PullRequestFeed rows={allPrs} archivedKeys={archivedKeys} hideOldPrs={hideOldPrs}
								snapshotAt={snapshot.snapshot_at} empty={empty} onArchive={archivePr} onUnarchive={unarchivePr} />
							: source === "work"
								? <WorkLedger heading={title} rows={rows.work} snapshotAt={snapshot.snapshot_at} empty={empty} />
								: <FlightsView rows={rows.flights} snapshotAt={snapshot.snapshot_at} empty={empty} />}
				</section>;
			})}
		</div>
	</section>;
}

type Step = { label: string; detail: string; status: "running" | "done" | "error" };
const STATUS: Partial<Record<string, Step["status"]>> = {
	done: "done", completed: "done", error: "error", failed: "error", running: "running", active: "running",
};
const words = { running: "Running", done: "Done", error: "Failed" } as const;

/** Rook's actions in order. A step without its own status is done once another step or the answer follows it. */
function trail(activity: readonly JsonValue[], answered: boolean): Step[] {
	return activity.map((item, index) => {
		const row: Row = item !== null && typeof item === "object" && !Array.isArray(item) ? item : { label: item };
		return {
			label: prose(row.label) || describe(row) || prose(row.kind) || "Action", detail: prose(row.detail),
			status: STATUS[prose(row.status).toLowerCase()] ?? (answered || index < activity.length - 1 ? "done" : "running"),
		};
	});
}

function Mark({ status }: { status: Step["status"] }) {
	return <span className={styles.mark} data-tone={status === "running" ? "working" : undefined} aria-hidden="true">
		{status === "done" ? <CheckIcon /> : <i className={styles.dot} data-stale={status === "error" ? "" : undefined} />}
	</span>;
}

/** One line for what Rook is doing now. A press shows every step in order. */
function ActionTicker({ steps, quiet }: { steps: readonly Step[]; quiet?: boolean }) {
	const [open, setOpen] = useState(false);
	const id = useId();
	const running = steps.findLastIndex(step => step.status === "running");
	const at = running < 0 ? steps.length - 1 : running;
	const step = steps[at];
	if (!step) return null;
	return <div className={styles.ticker} data-quiet={quiet ? "" : undefined}>
		<button type="button" data-action-ticker="" data-status={step.status} aria-expanded={open} aria-controls={id}
			onClick={() => setOpen(!open)}>
			<Mark status={step.status} />
			<span key={`${at}:${step.label}:${step.status}`} className={styles.now}>
				<span className={styles.action}>{step.label}</span>
				{step.detail && <small>{step.detail}</small>}
			</span>
			{step.status === "done" && steps.length > 1 ? <span className={styles.chip}>{steps.length} actions</span>
				: <span className={step.status === "running" ? styles.hidden : styles.outcome}>{words[step.status]}</span>}
			<ChevronRightIcon aria-hidden />
		</button>
		<div id={id} className={styles.trail} hidden={!open}>
			{open && <ol data-action-trail="">
				{steps.map((each, index) => <li key={index} data-status={each.status}>
					<Mark status={each.status} />
					<span>{each.label}{each.detail && <> <small>{each.detail}</small></>}</span>
					<span className={styles.outcome}>{words[each.status]}</span>
				</li>)}
			</ol>}
		</div>
	</div>;
}

/** Hide legacy silent PASS rows and empty replies that predated backend suppression. */
function visibleTurn(payload: Row): boolean {
	const reply = payload.reply ?? payload.text;
	if (typeof reply === "string") {
		const trimmed = reply.trim();
		return trimmed.length > 0 && trimmed !== "PASS";
	}
	if (reply === null || reply === undefined) {
		return !("reply" in payload || "text" in payload);
	}
	return true;
}

/** The owner's prompt. Short prompts show cleanly; long voice transcripts clamp to 3 lines with an expand toggle. */
function Prompt({ text, header }: { text: string; header: ReactNode }) {
	const [open, setOpen] = useState(false);
	const id = useId();
	const collapsible = text.split("\n").length > 3 || text.length > 220;
	return <div className={styles.ask}>
		{header}
		<p id={id} data-clamped={collapsible && !open ? "" : undefined}>{text}</p>
		{collapsible && <button type="button" className={styles.pill} data-transcript-toggle=""
			aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
			{open ? "Hide transcript" : "Show transcript"}<ChevronRightIcon aria-hidden />
		</button>}
	</div>;
}

function Turn({ payload }: { payload: Row }) {
	const reply = payload.reply ?? payload.text;
	const activity = payload.activity ?? payload.actions;
	// Nothing runs in a turn that has ended, whatever its last update said.
	const steps = Array.isArray(activity) ? trail(activity, true).map((step): Step =>
		step.status === "running" ? { ...step, status: "done" } : step) : [];
	const asked = typeof payload.prompt === "string" && payload.prompt.trim() ? payload.prompt : "";
	const tag = typeof payload.label === "string" && payload.label.trim() ? `Rook · ${payload.label.trim()}` : "Rook";
	const by = (name: string) => <div className={styles.by}><span className={styles.label}>{name}</span>
		{typeof payload.created_at === "number" && <Moment at={payload.created_at} />}</div>;
	return <article className={styles.turn}>
		{asked ? <>
			<Prompt text={asked} header={by("You")} />
			<span className={styles.hidden}>Rook</span>
		</> : by(tag)}
		<ActionTicker steps={steps} quiet />
		{reply === undefined || reply === null
			? typeof payload.prompt === "string" ? <p className={styles.empty}>Rook left no written reply.</p>
				: <Markdown text={prose(payload)} />
			: <Written reply={prose(reply)} spoken={typeof payload.spoken === "string" ? payload.spoken : ""} />}
	</article>;
}

function Card({ card, send }: { card: Row; send: Send }) {
	const id = card.card_id ?? card.id;
	if (typeof id !== "string" && typeof id !== "number") return null;
	const options = Array.isArray(card.options) ? card.options.map(option => prose(option)).filter(Boolean) : [];
	return <section className={styles.card} data-tone="asking" aria-label="Rook needs an answer">
		<span className={styles.label}>Rook needs an answer</span>
		<p>{describe(card) || prose(card.tool)}</p>
		{options.length > 0 && <ul>{options.map((option, index) => <li key={index}>{option}</li>)}</ul>}
		{card.desk ? <small>Answer this question at your desk.</small> : <div className={styles.answers}>
			{[true, false].map(answer => <Button key={String(answer)} className={styles.button} hierarchy="secondary"
				onClick={() => send({ kind: "card_answer", payload: { card_id: id, answer } })}>{answer ? "Yes" : "No"}</Button>)}
		</div>}
	</section>;
}

/** Enter sends and Shift+Enter starts a new line. A held key or an input method's Enter never sends. */
const onEnter = (submit: () => void) => (event: KeyboardEvent) => {
	if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
	event.preventDefault();
	if (!event.repeat) submit();
};

const kinds = { board: "Board", widget: "Widget", doc: "Doc" } as const;

function DeskView({ pair, held, settings, theme, bare }: {
	theme: Theme; pair: Binding; held: Held<typeof Console, typeof read>; settings: ReactNode; bare: boolean;
}) {
	const { live, mission: snapshot, turns } = held.data;
	const target = snapshot.focused_target;
	const narrow = useNarrowViewport();
	const [savedSide, setSide] = usePageSlot(ChatSide, pair.installation_id);
	const [fold, setFold] = usePageSlot(ChatFold, pair.installation_id);
	const side: Side = savedSide === "right" ? "right" : "left";
	const other: Side = side === "left" ? "right" : "left";
	// A phone shows one pane at a time, so Chat always keeps its tab there.
	const folded = fold === "collapsed" && !narrow;
	const stage = target ? "staged" : "plain";
	const arrangement: Arrangement = folded ? `collapsed-${stage}` : `${stage}-${side}`;
	const [trees, setTrees] = useState(layouts);
	const [active, setActive] = useState(chat);
	const composer = useRef<HTMLTextAreaElement>(null);
	const [draft, setDraft] = usePageSlot(Draft, pair.installation_id);
	const [piece, setPiece] = useState<readonly string[]>([]);
	const [note, setNote] = useState("");
	const log = useRef<HTMLDivElement>(null);
	const pinned = useRef(true);
	const readAt = useRef(0);
	const geom = useRef({ clientWidth: 0, clientHeight: 0 });
	const pendingPrepend = useRef<number | null>(null);
	const [away, setAway] = useState(false);
	const action = useAction(held);
	const send = (event: OwnerEvent) => action.run(ctx => held.plain.send(event, ctx));
	const visibleTurns = turns.rows.filter(({ payload }) => visibleTurn(payload));
	const snapToBottom = () => {
		const el = log.current;
		if (!el) return;
		el.scrollTop = el.scrollHeight;
		readAt.current = el.scrollTop;
		geom.current = { clientWidth: el.clientWidth, clientHeight: el.clientHeight };
		pinned.current = true;
		setAway(false);
	};
	useEffect(() => {
		setPiece([]);
		setNote("");
	}, [target?.id]);
	// Keep Chat pinned to bottom on mount, font load, composer/card height changes, and any viewport/pane resize.
	useLayoutEffect(() => {
		const el = log.current;
		if (!el) return;
		const sync = () => {
			const nextH = el.scrollHeight;
			const nextW = el.clientWidth;
			const nextC = el.clientHeight;
			if (pendingPrepend.current !== null && nextH > pendingPrepend.current) {
				el.scrollTop += nextH - pendingPrepend.current;
				readAt.current = el.scrollTop;
				pendingPrepend.current = null;
				geom.current = { clientWidth: nextW, clientHeight: nextC };
				const gap = nextH - nextC - el.scrollTop;
				pinned.current = gap <= 48;
				setAway(!pinned.current && nextH - nextC > 64);
				return;
			}
			if (pinned.current) {
				el.scrollTop = nextH;
				readAt.current = el.scrollTop;
				setAway(false);
			} else {
				const gap = nextH - nextC - el.scrollTop;
				if (gap <= 48) {
					pinned.current = true;
					setAway(false);
				} else {
					setAway(nextH - nextC > 64);
				}
			}
			geom.current = { clientWidth: nextW, clientHeight: nextC };
		};
		sync();
		const observer = new ResizeObserver(sync);
		observer.observe(el);
		// The activity trail can still be expanding when the next reply starts.
		if (el.firstElementChild) observer.observe(el.firstElementChild);
		const onSettled = () => {
			if (pinned.current) sync();
		};
		el.addEventListener("transitionend", onSettled);
		let cancelled = false;
		const frame = requestAnimationFrame(() => {
			if (!cancelled && pinned.current) sync();
		});
		document.fonts?.ready.then(() => {
			if (!cancelled && pinned.current) sync();
		});
		return () => {
			cancelled = true;
			cancelAnimationFrame(frame);
			el.removeEventListener("transitionend", onSettled);
			observer.disconnect();
		};
	}, [folded]);
	// Snap before paint whenever new turns or live streaming text arrive while pinned.
	useLayoutEffect(() => {
		const el = log.current;
		if (!el) return;
		if (pendingPrepend.current !== null && el.scrollHeight > pendingPrepend.current) {
			el.scrollTop += el.scrollHeight - pendingPrepend.current;
			readAt.current = el.scrollTop;
			pendingPrepend.current = null;
			geom.current = { clientWidth: el.clientWidth, clientHeight: el.clientHeight };
			return;
		}
		if (pinned.current) snapToBottom();
	}, [visibleTurns.at(0)?.seq, visibleTurns.length, live.draft, live.activity.length]);
	// A pane that moves in the page loses its scroll position, so restore pinned bottom or the reader's spot.
	useLayoutEffect(() => {
		const el = log.current;
		if (!el) return;
		if (pinned.current) {
			snapToBottom();
		} else {
			el.scrollTop = readAt.current;
			geom.current = { clientWidth: el.clientWidth, clientHeight: el.clientHeight };
		}
	}, [arrangement]);
	const busy = live.state === "thinking" || live.state === "speaking";
	// Rook also shows life while it hears the owner. The composer still sends, since nothing runs yet to steer.
	const lively = busy || live.state === "listening" || live.state === "transcribing";
	const mode = live.busy_mode === "queue" ? "Queue" : "Steer";
	async function sendDraft() {
		if (!draft.trim() || action.pending) return;
		const result = await send({ kind: "chat_send", payload: { text: draft } });
		if (result.kind === "done") {
			setDraft(current => current === draft ? "" : current);
			snapToBottom();
		}
	}
	const panes: Pane[] = [];
	if (target) {
		const sendNote = async () => {
			if (!note.trim() || action.pending) return;
			const result = await send({ kind: "note", payload: { text: note, target } });
			if (result.kind === "done") setNote(current => current === note ? "" : current);
		};
		panes.push({
			pane: focus, title: target.title, closable: false, keepMounted: true,
			content: <section className={styles.column}>
				<header className={styles.head}>
					<span className={styles.label}>{kinds[target.kind]}</span>
					<h2 title={target.title}>{target.title}</h2>
				</header>
				<div className={styles.canvas} data-kind={target.kind}>
					<HostedView target={{ kind: "thing", thing: target.id, workspace: pair.workspace }}
						piece={piece} onPiece={setPiece} />
				</div>
				<div className={styles.dock}>
					<div className={styles.composer} data-inline="">
						<TextArea rows={1} aria-label="Note" placeholder="Add a note for Rook" value={note}
							onValueChange={setNote} onKeyDown={onEnter(() => void sendNote())} />
						<Button className={styles.button} hierarchy="secondary" disabled={!note.trim()} onClick={sendNote}>Send to Rook</Button>
					</div>
				</div>
			</section>,
		});
	}
	panes.push({
		pane: mission, title: "Mission Control", closable: false,
		content: <MissionControl theme={theme} reply={headline => {
			setFold("open");
			setActive(chat);
			const lead = `About "${headline}": `;
			setDraft(current => current.startsWith(lead) ? current : lead + current);
			requestAnimationFrame(() => composer.current?.focus());
		}} live={live} snapshot={snapshot} settings={settings} send={send} showChat={folded && <Button
			className={`${styles.button} ${styles.showChat}`} hierarchy="secondary" aria-label="Show chat"
			title={live.card ? "Rook needs an answer" : lively ? `Rook is ${live.state}` : undefined}
			onClick={() => {
				setFold("open");
				setActive(chat);
			}}>
			<DockIcon side={side} />Show Chat
			{(live.card || lively) && <i className={styles.dot} data-tone={live.card ? "asking" : "working"} />}
		</Button>} />,
	});
	if (!folded) panes.push({
		pane: chat, title: "Chat", closable: false, keepMounted: true,
		content: <section className={styles.column}>
			<header className={styles.head}>
				<h2>Chat</h2>
				<div className={styles.status} role="status">
					{live.connected ? <Status tone={tone(live.state)}>{live.state}</Status>
						: <Status tone="asking">Disconnected · Updates paused</Status>}
				</div>
				{!narrow && <div className={styles.tools}>
					<IconButton density="default" aria-label={`Move chat to ${other}`} title={`Move chat to ${other}`}
						onClick={({ currentTarget: button }) => {
							setSide(other);
							// The move takes the focus off the button, so give it back.
							requestAnimationFrame(() => button.focus({ preventScroll: true }));
						}}><DockIcon side={other} /></IconButton>
					<IconButton density="default" aria-label="Collapse chat" title="Collapse chat"
						onClick={() => setFold("collapsed")}><DockIcon side={side} fold /></IconButton>
				</div>}
			</header>
			<div className={styles.chatBody}>
				<div ref={log} className={styles.scroll} role="log" data-selectable=""
					onScroll={({ currentTarget: el }) => {
						const { scrollHeight, clientWidth, clientHeight, scrollTop } = el;
						const gap = scrollHeight - clientHeight - scrollTop;
						const viewportResized = clientWidth !== geom.current.clientWidth || clientHeight !== geom.current.clientHeight;
						if (viewportResized && pinned.current) {
							el.scrollTop = scrollHeight;
							readAt.current = el.scrollTop;
							geom.current = { clientWidth, clientHeight };
							setAway(false);
							return;
						}
						geom.current = { clientWidth, clientHeight };
						readAt.current = scrollTop;
						const nearBottom = gap <= 48;
						pinned.current = nearBottom;
						setAway(!nearBottom && scrollHeight - clientHeight > 64);
					}}>
					<div className={styles.feed}>
						{turns.moreAfter && <button type="button" className={styles.pill} data-center=""
							onClick={() => {
								if (log.current && !pinned.current) pendingPrepend.current = log.current.scrollHeight;
								void action.run(ctx => held.plain.more(ctx));
							}}>Earlier turns</button>}
						{!visibleTurns.length && !live.draft && !live.activity.length
							&& <p className={styles.empty}>Write to Rook below. Your conversation stays here.</p>}
						{visibleTurns.toReversed().map(({ turn_id, payload }) => <Turn key={turn_id} payload={payload} />)}
						{(live.activity.length > 0 || live.draft) && <div className={styles.live}>
							<ActionTicker steps={trail(live.activity,
								live.draft.trim().length > 0 || live.state === "speaking" || live.state === "ready")} />
							{live.draft && <div className={styles.draft} data-streaming={busy ? "" : undefined}><Markdown text={live.draft} /></div>}
						</div>}
					</div>
				</div>
				{away && <button type="button" className={styles.jump} data-jump-latest="" aria-label="Jump to latest"
					onClick={snapToBottom}>
					<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"
						strokeLinejoin="round" aria-hidden="true"><path d="M8 3.25v9.5M4.25 9.25 8 13l3.75-3.75" /></svg>
					Jump to latest
				</button>}
			</div>
			<div className={styles.dock}>
				<Surface theme={theme} />
				{live.card && <Card card={live.card} send={send} />}
				<div className={styles.composer} data-busy={busy ? "" : undefined}>
					<TextArea ref={composer} rows={1} aria-label="Message Rook" placeholder="Message Rook" value={draft} onValueChange={setDraft}
						onKeyDown={onEnter(() => void sendDraft())} />
					<div className={styles.actions}>
						<small>{mode} when busy</small>
						<Button className={`${styles.button} ${styles.stop}`} hierarchy="tertiary"
							onClick={() => send({ kind: "chat_stop", payload: {} })}>Stop</Button>
						<Button className={styles.button} hierarchy="primary" disabled={!draft.trim()} pending={action.pending} onClick={sendDraft}>
							{busy ? mode : "Send"}
						</Button>
					</div>
				</div>
			</div>
		</section>,
	});
	const shown = panes.some(({ pane }) => pane === active) ? active : folded ? mission : chat;
	return <div className={`${styles.theme} ${styles.app}`} data-theme={theme} data-bare={bare ? "" : undefined}
		data-connected={live.connected ? "" : undefined} data-colors={live.planet_colors !== false ? "" : undefined}>
		<ErrorLine text={action.error} />
		<PaneLayout panes={panes} tree={trees[arrangement]} focused={shown}
			onFocus={setActive} onClose={() => {}}
			onChange={edit => setTrees(current => ({ ...current, [arrangement]: applyPaneEdit(current[arrangement], edit) }))} />
	</div>;
}
