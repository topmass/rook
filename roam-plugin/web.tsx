import { Button, CopyButton, IconButton, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, str, Translations, type JsonValue } from "@earendil-works/pi-roam/v1";
import {
	appView, ChatBubbleIcon, CheckIcon, ChevronRightIcon, CloseIcon, ErrorLine, HostedView, NotAvailable, plugin, Popover,
	SettingsIcon, useAction, useHeld, usePageSlot, usePopup, workspacePage, type Action, type AppProps, type Held,
} from "@earendil-works/pi-roam/v1/web";
import {
	applyPaneEdit, PaneLayout, paneTree, splitPane, type Pane, type PaneId, type PaneNode,
} from "@earendil-works/pi-roam/v1/web/layout";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Console, Desk, Pairing, type Binding, type Live, type Mission, type OwnerEvent } from "./contract.ts";
import { Markdown, Written } from "./markdown.tsx";
import { rook, RookApp } from "./plugin.ts";
import styles from "./rook.module.css";

const messages = rook.messages({ en: { title: "Rook" } });
const Draft = plugin("rook.bridge").pageSlot("draft", { initial: "", stored: { version: 1, schema: str() } });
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

/** Rook's emblem: gold grains in a loose ring, sown as the phone app sows them. */
const grains = Array.from({ length: 64 }, (_, index) => {
	const noise = (salt: number) => Math.abs(Math.sin((index + 1) * salt) * 43758.5453) % 1;
	const angle = (index / 64) * Math.PI * 2 + noise(12.9898) * 0.3;
	const radius = 36 + (noise(78.233) - 0.5) * 11;
	return {
		cx: (50 + Math.cos(angle) * radius).toFixed(2), cy: (50 + Math.sin(angle) * radius).toFixed(2),
		r: 1.3 + noise(37.719) * 1.9, opacity: (0.45 + noise(93.989) * 0.55).toFixed(2),
	};
});

function Dust({ large }: { large?: boolean }) {
	return <svg className={styles.dust} data-large={large} viewBox="0 0 100 100" aria-hidden="true">
		<g>{grains.map((grain, index) => large || index % 2 === 0
			? <circle key={index} {...grain} r={(grain.r * (large ? 1 : 1.9)).toFixed(2)} /> : null)}</g>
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
		<Dust large />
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

/** One tree, so a pane keeps its place and its state, with the widths for each arrangement. */
function layouts(): { plain: PaneNode; staged: PaneNode } {
	const initial = paneTree([focus, mission, chat]);
	const split = splitPane(initial, chat, initial.paneGroup, "right");
	const tree = splitPane(split, mission, initial.paneGroup, "right");
	if (tree.kind !== "split") return { plain: tree, staged: tree };
	// The stage has no pane while nothing is focused, and the other two share the width by their own sizes.
	return { plain: { ...tree, sizes: [0.46, 0.56 * 0.54, 0.44 * 0.54] }, staged: { ...tree, sizes: [0.46, 0.27, 0.27] } };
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

const WORKING: ReadonlySet<string> = new Set(["working", "running", "active", "thinking", "speaking"]);
const ASKING: ReadonlySet<string> = new Set(["asking", "waiting", "blocked", "permission"]);
const tone = (status: string) => WORKING.has(status) ? "working" : ASKING.has(status) ? "asking" : "idle";

function Flight({ row }: { row: Row }) {
	const children = row.subagents ?? row.children;
	const herdr = row.source === "herdr" || row.agent === "herdr" || String(row.id).startsWith("herdr:");
	const title = prose(row.title || row.name || row.doing || row.id) || "Untitled flight";
	const doing = prose(row.doing);
	const status = prose(row.status || row.state);
	const nested = Array.isArray(children) ? children.filter((child): child is Row =>
		child !== null && typeof child === "object" && !Array.isArray(child)) : [];
	return <article className={styles.flight} data-tone={tone(status)}>
		<span className={styles.dot} aria-hidden="true" />
		<div className={styles.body}>
			<strong>{title}</strong>
			{doing && doing !== title && <p>{doing}</p>}
			<div className={styles.meta}>
				{herdr && <span className={styles.chip}>Herdr</span>}
				{status && <span className={styles.state}>{status}</span>}
				{row.machine && <span>{prose(row.machine)}</span>}
				{row.project && <span>{prose(row.project)}</span>}
			</div>
		</div>
		{nested.length > 0 && <ul className={styles.branch}>
			{nested.map((child, index) => <li key={String(child.id ?? index)}><Flight row={child} /></li>)}
		</ul>}
	</article>;
}

function Work({ row }: { row: Row }) {
	const state = prose(row.state || row.status);
	return <article className={styles.item} data-tone={tone(state)}>
		<div className={styles.itemHead}>
			{row.project && <span className={styles.tag}>{prose(row.project)}</span>}
			{state && <span className={styles.chip}><i className={styles.dot} aria-hidden="true" />{state}</span>}
		</div>
		<strong>{describe(row) || "Untitled work"}</strong>
		{row.news && <Written quiet reply={prose(row.news)} />}
		{row.try && <div className={styles.try}><span>Try</span><Written quiet reply={prose(row.try)} /></div>}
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
	return <article className={styles.item}>
		<div className={styles.itemHead}>
			<span className={styles.tag}>{prose(row.kind) || "Item"}</span>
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
	{ source: "flights", title: "Flights", empty: "No agents are working right now." },
	{ source: "mailbox", title: "Mailbox", empty: "Nothing is waiting for you." },
	{ source: "work", title: "Work", empty: "No work is open. Ask Rook in Chat to add some." },
] as const;

function MissionControl({ live, snapshot, settings, send }: {
	live: Live; snapshot: Mission; settings: ReactNode; send: Send;
}) {
	const [shown, setShown] = useState<(typeof sections)[number]["source"] | "all">("all");
	const stale = (source: string) => {
		const value = prose(snapshot.freshness[source]);
		return value === "ok" || value === "fresh" ? "" : value;
	};
	return <section className={styles.column}>
		<header className={styles.head}>
			<Dust />
			<h2>Mission Control</h2>
			{live.connected && <span className={styles.chip} data-tone="working">
				<i className={styles.dot} aria-hidden="true" />Connected</span>}
			<small>{snapshot.snapshot_at ? <>Updated <Moment at={snapshot.snapshot_at} /></> : "Waiting for an update"}</small>
			{settings}
		</header>
		{!live.connected && <p className={styles.stale} role="status">
			Rook disconnected. These details may be out of date.</p>}
		<div className={styles.strip} role="group" aria-label="Show in Mission Control">
			<button type="button" aria-pressed={shown === "all"} onClick={() => setShown("all")}>All</button>
			{sections.map(({ source, title }) => <button key={source} type="button" aria-pressed={shown === source}
				onClick={() => setShown(shown === source ? "all" : source)}>
				<b>{snapshot[source].length}</b> {title}
				{stale(source) && <i className={styles.dot} data-stale="" title="This source is out of date" />}
			</button>)}
		</div>
		<div className={styles.scroll}>
			{sections.filter(({ source }) => shown === "all" || shown === source).map(({ source, title, empty }) =>
				<section key={source} className={styles.section}>
					<h3 className={styles.label}>{title}{stale(source) && <small>{stale(source)}</small>}</h3>
					{!snapshot[source].length && <p className={styles.empty}>
						{snapshot.snapshot_at ? empty : "Waiting for Rook's first update."}</p>}
					{snapshot[source].map((row, index) => {
						const key = String(row.item_id ?? row.id ?? index);
						return source === "flights" ? <Flight key={key} row={row} />
							: source === "work" ? <Work key={key} row={row} /> : <Mail key={key} row={row} send={send} />;
					})}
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

function Turn({ payload }: { payload: Row }) {
	const reply = payload.reply ?? payload.text;
	const activity = payload.activity ?? payload.actions;
	// Nothing runs in a turn that has ended, whatever its last update said.
	const steps = Array.isArray(activity) ? trail(activity, true).map((step): Step =>
		step.status === "running" ? { ...step, status: "done" } : step) : [];
	return <article className={styles.turn}>
		{typeof payload.prompt === "string" && <>
			<div className={styles.askMeta}><span className={styles.micro}>You</span>
				{typeof payload.created_at === "number" && <Moment at={payload.created_at} />}</div>
			<p className={styles.ask}>{payload.prompt}</p>
		</>}
		<span className={styles.hidden}>Rook</span>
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
	return <section className={styles.card} aria-label="Rook needs an answer">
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
	const arrangement = target ? "staged" : "plain";
	const [trees, setTrees] = useState(layouts);
	const [active, setActive] = useState(chat);
	const [draft, setDraft] = usePageSlot(Draft, pair.installation_id);
	const [piece, setPiece] = useState<readonly string[]>([]);
	const [note, setNote] = useState("");
	const log = useRef<HTMLDivElement>(null);
	const pinned = useRef(true);
	const action = useAction(held);
	const send = (event: OwnerEvent) => action.run(ctx => held.plain.send(event, ctx));
	useEffect(() => {
		if (log.current) log.current.scrollTop = log.current.scrollHeight;
	}, [turns.rows.at(0)?.seq]);
	useEffect(() => {
		setPiece([]);
		setNote("");
	}, [target?.id]);
	// The new words are measured and scrolled to before the page paints, so the log never jumps.
	useLayoutEffect(() => {
		if (log.current && pinned.current) log.current.scrollTop = log.current.scrollHeight;
	}, [live.draft, live.activity.length]);
	const busy = live.state === "thinking" || live.state === "speaking";
	const mode = live.busy_mode === "queue" ? "Queue" : "Steer";
	async function sendDraft() {
		if (!draft.trim() || action.pending) return;
		const result = await send({ kind: "chat_send", payload: { text: draft } });
		if (result.kind === "done") setDraft(current => current === draft ? "" : current);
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
		content: <MissionControl live={live} snapshot={snapshot} settings={settings} send={send} />,
	}, {
		pane: chat, title: "Chat", closable: false, keepMounted: true,
		content: <section className={styles.column}>
			<header className={styles.head}>
				<h2>Chat</h2>
				<div className={styles.status} role="status" data-offline={live.connected ? undefined : ""}>
					<span>{live.connected ? "Connected" : "Disconnected · Updates paused"}</span>
					<span className={styles.chip} data-tone={live.connected ? tone(live.state) : "idle"}>
						<i className={styles.dot} aria-hidden="true" />{live.state}</span>
				</div>
			</header>
			<div ref={log} className={styles.scroll} role="log" data-selectable=""
				onScroll={({ currentTarget: el }) => {
					pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 72;
				}}>
				{turns.moreAfter && <button type="button" className={styles.pill} data-center=""
					onClick={() => action.run(ctx => held.plain.more(ctx))}>Earlier turns</button>}
				{!turns.rows.length && !live.draft && !live.activity.length
					&& <p className={styles.empty}>Write to Rook below. Your conversation stays here.</p>}
				{turns.rows.toReversed().map(({ turn_id, payload }) => <Turn key={turn_id} payload={payload} />)}
				{(live.activity.length > 0 || live.draft) && <div className={styles.live}>
					<ActionTicker steps={trail(live.activity,
						live.draft.trim().length > 0 || live.state === "speaking" || live.state === "ready")} />
					{live.draft && <div className={styles.draft} data-streaming={busy ? "" : undefined}><Markdown text={live.draft} /></div>}
				</div>}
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
	return <div className={`${styles.theme} ${styles.app}`}>
		<ErrorLine text={action.error} />
		<PaneLayout panes={panes} tree={trees[arrangement]} focused={active === focus && !target ? chat : active}
			onFocus={setActive} onClose={() => {}}
			onChange={edit => setTrees(current => ({ ...current, [arrangement]: applyPaneEdit(current[arrangement], edit) }))} />
	</div>;
}
