import { Button, CopyButton, IconButton, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, str, Translations, type JsonValue } from "@earendil-works/pi-roam/v1";
import {
	appView, ChatBubbleIcon, CheckIcon, ChevronRightIcon, CloseIcon, ErrorLine, HostedView, NotAvailable, plugin, Popover,
	SettingsIcon, useAction, useHeld, useNarrowViewport, usePageSlot, usePopup, workspacePage, type Action, type AppProps,
	type Held,
} from "@earendil-works/pi-roam/v1/web";
import {
	applyPaneEdit, groupOf, PaneLayout, paneTree, splitPane, type Pane, type PaneId, type PaneNode,
} from "@earendil-works/pi-roam/v1/web/layout";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Console, Desk, Pairing, type Binding, type Live, type Mission, type OwnerEvent } from "./contract.ts";
import { Markdown, webAddress, Written } from "./markdown.tsx";
import { rook, RookApp } from "./plugin.ts";
import styles from "./rook.module.css";

const messages = rook.messages({ en: { title: "Rook" } });
const bridge = plugin("rook.bridge");
const Draft = bridge.pageSlot("draft", { initial: "", stored: { version: 1, schema: str() } });
const ChatSide = bridge.pageSlot("chat-side", { initial: "left", stored: { version: 1, schema: str() } });
const ChatFold = bridge.pageSlot("chat-fold", { initial: "open", stored: { version: 1, schema: str() } });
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
	appView(self, { id: RookApp, title, icon: ChatBubbleIcon, component: RookView });
});

function RookView(_props: AppProps) {
	const pairing = useHeld(Pairing, {}, ["status"]);
	const console = useHeld(Console, {}, read);
	if (pairing.kind === "failed") return <ErrorLine text={pairing.error} />;
	if (pairing.kind === "unavailable") return <NotAvailable />;
	if (pairing.kind !== "ready") return null;
	return <Pair held={pairing.held}>{(pair, settings) => {
		if (console.kind === "failed") return <ErrorLine text={console.error} />;
		if (console.kind !== "ready") return null;
		return <DeskView key={pair.installation_id} pair={pair} held={console.held} settings={settings} />;
	}}</Pair>;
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

function Pair({ held, children }: {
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
		<ErrorLine text={action.error} />
	</section>;
	return children(pair, <PairingSettings pair={pair} action={action}
		rotate={async () => {
			const result = await action.run(ctx => held.plain.rotate({}, ctx));
			if (result.kind === "done") setMinted(result.value);
		}}
		unpair={async () => { await action.run(ctx => held.plain.revoke(ctx)); }} />);
}

function PairingSettings({ pair, action, rotate, unpair }: {
	pair: Binding; action: Action; rotate: () => Promise<void>; unpair: () => Promise<void>;
}) {
	const popup = usePopup();
	const [confirm, setConfirm] = useState<"rotate" | "unpair" | null>(null);
	useEffect(() => {
		if (!popup.open) setConfirm(null);
	}, [popup.open]);
	return <Popover.Root popup={popup}>
		<Popover.Trigger render={<IconButton className={styles.gear} density="default" aria-label="Pairing settings" />}>
			<SettingsIcon />
		</Popover.Trigger>
		<Popover.Portal>
			<Popover.Positioner align="end" sideOffset={6}>
				<Popover.Popup className={`${styles.theme} ${styles.popover}`} data-pairing-settings="">
					<header>
						<Popover.Title>Pairing</Popover.Title>
						<Popover.Close render={<IconButton className={styles.gear} aria-label="Close pairing settings" />}>
							<CloseIcon />
						</Popover.Close>
					</header>
					<dl>
						<div><dt>Status</dt><dd>Paired</dd></div>
						<div><dt>Device</dt><dd><code>{pair.installation_id}</code></dd></div>
						<div><dt>Workspace</dt><dd><code>{pair.workspace}</code></dd></div>
					</dl>
					<section className={styles.danger}>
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
	working: ["working", "running", "active", "thinking", "speaking", "pending", "queued", "in progress"],
	asking: ["asking", "waiting", "blocked", "permission", "failed", "failing", "failure", "error", "changes requested",
		"conflicting", "conflicts"],
	good: ["ready", "passing", "passed", "success", "approved", "mergeable"],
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

function Flight({ row, nested }: { row: Row; nested?: boolean }) {
	const children = row.subagents ?? row.children;
	const source = nested ? "" : flightSource(row);
	const title = prose(row.title || row.name || row.doing || row.id) || "Untitled flight";
	const doing = prose(row.doing);
	const status = prose(row.status || row.state);
	const subagents = Array.isArray(children) ? children.filter((child): child is Row =>
		child !== null && typeof child === "object" && !Array.isArray(child)) : [];
	return <article className={nested ? styles.flight : `${styles.panel} ${styles.flight}`}>
		<div className={styles.titleRow}>
			<strong>{title}</strong>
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

/** A field of a pull request in words. The sources send plain text, an object or a list of objects. */
function word(value: JsonValue | undefined): string {
	if (Array.isArray(value)) return [...new Set(value.map(word).filter(Boolean))].join(", ");
	if (value && typeof value === "object") {
		return word(value.state ?? value.status ?? value.conclusion ?? value.title ?? value.name ?? value.ref);
	}
	return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function PullRequest({ row }: { row: Row }) {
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
	return <article className={styles.panel} data-pull-request="">
		<div className={styles.titleRow}>
			{number && <code className={styles.number}>#{number}</code>}
			<strong>{address ? <a href={address} target="_blank" rel="noopener noreferrer">{title}</a> : title}</strong>
			{source && <span className={styles.badge}>{SOURCES[source.toLowerCase()] ?? source}</span>}
		</div>
		{signals.length > 0 && <div className={styles.meta}>{signals.map(({ label, value }) =>
			<Status key={label + value} tone={tone(value)}>{label}{value.replaceAll("_", " ").toLowerCase()}</Status>)}</div>}
		{(branch || places.length > 0) && <div className={`${styles.meta} ${styles.places}`}>
			{places.map((place, index) => <span key={index}>{place}</span>)}
			{branch && <code>{branch}</code>}
		</div>}
		{thread && <p className={styles.prThread} data-pr-thread="" title={thread}>{thread}</p>}
	</article>;
}

function Work({ row }: { row: Row }) {
	const state = prose(row.state || row.status);
	return <article className={styles.panel}>
		{(row.project || state) && <div className={styles.itemHead}>
			{row.project && <span className={styles.badge}>{prose(row.project)}</span>}
			{state && <Status tone={tone(state)}>{state}</Status>}
		</div>}
		<strong>{describe(row) || "Untitled work"}</strong>
		{row.news && <Written quiet reply={prose(row.news)} />}
		{row.try && <div className={styles.try}><span className={styles.label}>Try</span><Written quiet reply={prose(row.try)} /></div>}
	</article>;
}

function Mail({ row, send }: { row: Row; send: Send }) {
	const act = (action: "dismiss" | "snooze") => send({
		kind: "mailbox_action", payload: {
			item_id: row.item_id as string | number, revision: row.revision as string | number,
			action, ...(action === "snooze" ? { until: Date.now() + 3600000 } : {}),
		},
	});
	const summary = describe(row);
	const detail = prose(row.detail);
	return <article className={`${styles.panel} ${styles.mail}`} data-tone={row.state === "snoozed" ? "idle" : "asking"}>
		<div className={styles.itemHead}>
			<span className={styles.label}>{prose(row.kind) || "Item"}</span>
			<div className={styles.meta}>
				{row.state === "snoozed" && <span>snoozed{typeof row.snoozed_until === "number" && <>
					{" until "}<Moment at={row.snoozed_until * 1000} /></>}</span>}
				{row.project && <span>{prose(row.project)}</span>}
				{row.machine && <span>{prose(row.machine)}</span>}
			</div>
		</div>
		<strong>{summary || "Untitled item"}</strong>
		{detail && detail !== summary && <Written quiet reply={detail} />}
		<div className={styles.actions}>
			<Button className={styles.button} hierarchy="secondary" onClick={() => act("dismiss")}>Dismiss</Button>
			<Button className={styles.button} hierarchy="tertiary" onClick={() => act("snooze")}>Snooze 1h</Button>
		</div>
	</article>;
}

const sections = [
	{ source: "flights", title: "Flights", heading: "Flights", empty: "No agents are working right now." },
	{ source: "prs", title: "PRs", heading: "Active PRs", empty: "No unmerged PRs managed by Rook right now." },
	{ source: "mailbox", title: "Mailbox", heading: "Mailbox", empty: "All clear. Nothing waiting for you." },
	{ source: "work", title: "Work", heading: "Work", empty: "No work is open. Ask Rook in Chat to add some." },
] as const;
type Source = (typeof sections)[number]["source"];

function MissionControl({ live, snapshot, settings, showChat, send }: {
	live: Live; snapshot: Mission; settings: ReactNode; showChat: ReactNode; send: Send;
}) {
	const [shown, setShown] = useState<Source | "all">("all");
	const { flights, mailbox, work } = snapshot;
	const rows: Record<Source, readonly Row[]> = {
		flights, mailbox, work, prs: snapshot.prs ?? [],
	};
	const stale = (source: Source) => {
		const value = prose(snapshot.freshness[source]);
		return value === "ok" || value === "fresh" ? "" : value;
	};
	const inFlight = flights.map(row => tone(prose(row.status || row.state)));
	const pulse: Partial<Record<Source, Tone | false>> = {
		flights: inFlight.includes("asking") ? "asking" : inFlight.includes("working") && "working",
		mailbox: mailbox.some(row => row.state !== "snoozed") && "asking",
	};
	return <section className={styles.column}>
		<header className={styles.head}>
			<InfinityMark />
			<h2>Mission Control</h2>
			{live.connected && <Status tone="good">Connected</Status>}
			<small>{snapshot.snapshot_at ? <><span>Updated </span><Moment at={snapshot.snapshot_at} /></>
				: "Waiting for an update"}</small>
			{showChat}
			{settings}
		</header>
		{!live.connected && <p className={styles.stale} role="status">
			Rook disconnected. These details may be out of date.</p>}
		<div className={styles.strip} role="group" aria-label="Show in Mission Control">
			<button type="button" className={styles.all} aria-pressed={shown === "all"} onClick={() => setShown("all")}>All</button>
			{sections.map(({ source, title }) => <button key={source} type="button" className={styles.metric}
				aria-pressed={shown === source} onClick={() => setShown(shown === source ? "all" : source)}>
				<b data-zero={rows[source].length ? undefined : ""}>{rows[source].length}</b>
				{" "}<span className={styles.label}>{title}</span>
				{stale(source) ? <i className={styles.dot} data-stale="" title="This source is out of date" />
					: pulse[source] && <i className={styles.dot} data-tone={pulse[source]} />}
			</button>)}
		</div>
		<div className={`${styles.scroll} ${styles.board}`}>
			{sections.filter(({ source }) => shown === "all" || shown === source).map(({ source, heading, empty }) =>
				<section key={source} className={styles.section} data-section={source}
					data-empty={rows[source].length ? undefined : ""}>
					<h3 className={styles.label}>{heading}{stale(source) && <small>{stale(source)}</small>}</h3>
					{rows[source].length ? <div className={styles.cards}>{rows[source].map((row, index) => {
						const key = String(row.item_id ?? row.id ?? row.url ?? index);
						switch (source) {
							case "flights": return <Flight key={key} row={row} />;
							case "prs": return <PullRequest key={key} row={row} />;
							case "mailbox": return <Mail key={key} row={row} send={send} />;
							case "work": return <Work key={key} row={row} />;
						}
					})}</div> : <p>{snapshot.snapshot_at ? empty : "Waiting for Rook's first update."}</p>}
				</section>)}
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

function DeskView({ pair, held, settings }: { pair: Binding; held: Held<typeof Console, typeof read>; settings: ReactNode }) {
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
		content: <MissionControl live={live} snapshot={snapshot} settings={settings} send={send} showChat={folded && <Button
			className={`${styles.button} ${styles.showChat}`} hierarchy="secondary" aria-label="Show chat"
			title={live.card ? "Rook needs an answer" : busy ? `Rook is ${live.state}` : undefined}
			onClick={() => {
				setFold("open");
				setActive(chat);
			}}>
			<DockIcon side={side} />Show Chat
			{(live.card || busy) && <i className={styles.dot} data-tone={live.card ? "asking" : "working"} />}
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
				{live.card && <Card card={live.card} send={send} />}
				<div className={styles.composer} data-busy={busy ? "" : undefined}>
					<TextArea aria-label="Message Rook" placeholder="Message Rook" value={draft} onValueChange={setDraft}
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
	return <div className={`${styles.theme} ${styles.app}`}>
		<ErrorLine text={action.error} />
		<PaneLayout panes={panes} tree={trees[arrangement]} focused={shown}
			onFocus={setActive} onClose={() => {}}
			onChange={edit => setTrees(current => ({ ...current, [arrangement]: applyPaneEdit(current[arrangement], edit) }))} />
	</div>;
}
