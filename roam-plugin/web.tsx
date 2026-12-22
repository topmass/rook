import { Button, TextArea } from "@earendil-works/elanor-react";
import { defineFacet, str, Translations, type JsonValue } from "@earendil-works/pi-roam/v1";
import {
	appView, ChatBubbleIcon, ErrorLine, HostedView, NotAvailable, plugin, useAction, useEvents,
	useHeld, usePageSlot, workspacePage, type AppProps, type Held,
} from "@earendil-works/pi-roam/v1/web";
import {
	applyPaneEdit, PaneLayout, paneTree, splitPane, type Pane, type PaneId, type PaneNode,
} from "@earendil-works/pi-roam/v1/web/layout";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Console, Desk, Pairing, type Binding, type OwnerEvent } from "./contract.ts";
import { rook, RookApp } from "./plugin.ts";
import styles from "./rook.module.css";

const messages = rook.messages({ en: { title: "Rook" } });
const Draft = plugin("rook.bridge").pageSlot("draft", { initial: "", stored: { version: 1, schema: str() } });
const chat = "chat" as PaneId;
const focus = "focus" as PaneId;
const mission = "mission" as PaneId;
const read = ["live", "mission", "turns"] as const;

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
	return <Pair held={pairing.held}>{(pair, footer) => {
		if (console.kind === "failed") return <ErrorLine text={console.error} />;
		if (console.kind !== "ready") return null;
		return <DeskView key={pair.installation_id} pair={pair} held={console.held} footer={footer} />;
	}}</Pair>;
}

function Pair({ held, children }: {
	held: Held<typeof Pairing, readonly ["status"]>;
	children: (pair: Binding, footer: ReactNode) => ReactNode;
}) {
	const action = useAction(held);
	const [code, setCode] = useState("");
	const [confirm, setConfirm] = useState<"rotate" | "unpair" | null>(null);
	const pair = held.data.status;
	useEffect(() => {
		if (pair) setCode("");
		setConfirm(null);
	}, [pair?.installation_id]);
	if (!pair) return <section className={styles.column}>
		<h2>Pair Rook</h2>
		<p>Enter the one-time code on the device running Rook. The code expires in ten minutes.</p>
		<Button pending={action.pending} onClick={async () => {
			const result = await action.run(ctx => held.plain.mint({}, ctx));
			if (result.kind === "done") setCode(result.value.code);
		}}>Create pairing code</Button>
		<output>{code}</output>
		<ErrorLine text={action.error} />
	</section>;
	return children(pair, <footer className={styles.pairing}>
		<h3>Pairing</h3>
		{confirm ? <>
			<p>{confirm === "rotate" ? "Disconnect Rook and create a new pairing code?"
				: "Unpair Rook? Sync stops until you pair again."}</p>
			<div className={styles.actions}>
				<Button disabled={action.pending} onClick={() => setConfirm(null)}>Cancel</Button>
				<Button pending={action.pending} onClick={async () => {
					if (confirm === "rotate") {
						const result = await action.run(ctx => held.plain.rotate({}, ctx));
						if (result.kind === "done") setCode(result.value.code);
					} else {
						await action.run(ctx => held.plain.revoke(ctx));
					}
				}}>{confirm === "rotate" ? "Disconnect and rotate" : "Confirm unpair"}</Button>
			</div>
		</> : <div className={styles.actions}>
			<Button onClick={() => setConfirm("rotate")}>Rotate code</Button>
			<Button onClick={() => setConfirm("unpair")}>Unpair</Button>
		</div>}
		<ErrorLine text={action.error} />
	</footer>);
}

function layout(): PaneNode {
	const initial = paneTree([chat, focus, mission]);
	const split = splitPane(initial, mission, initial.paneGroup, "right");
	const tree = splitPane(split, focus, initial.paneGroup, "right");
	return tree.kind === "split" ? { ...tree, sizes: [0.32, 0.44, 0.24] } : tree;
}

function describe(row: Record<string, JsonValue>) {
	return String(row.title ?? row.name ?? row.question ?? row.text ?? row.summary ?? row.label ?? JSON.stringify(row));
}

function Flight({ row }: { row: Record<string, JsonValue> }) {
	const children = row.subagents ?? row.children;
	const herdr = row.source === "herdr" || row.agent === "herdr" || String(row.id).startsWith("herdr:");
	return <article className={styles.flight}>
		<strong>{String(row.title || row.name || row.doing || row.id)}</strong>
		<div className={styles.badges}>
			{herdr && <small>Herdr</small>}
			{(row.status || row.state) && <small>{String(row.status || row.state)}</small>}
			{row.machine && <small>{String(row.machine)}</small>}
		</div>
		{Array.isArray(children) && children.map((child, index) =>
			child && typeof child === "object" && !Array.isArray(child)
				? <Flight key={String(child.id ?? index)} row={child} /> : null)}
	</article>;
}

function DeskView({ pair, held, footer }: { pair: Binding; held: Held<typeof Console, typeof read>; footer: ReactNode }) {
	const { live, mission: snapshot, turns } = held.data;
	const target = snapshot.focused_target;
	const [tree, setTree] = useState(layout);
	const [active, setActive] = useState(chat);
	const [draft, setDraft] = usePageSlot(Draft, pair.installation_id);
	const [piece, setPiece] = useState<readonly string[]>([]);
	const [note, setNote] = useState("");
	const log = useRef<HTMLDivElement>(null);
	const action = useAction(held);
	const send = (event: OwnerEvent) => action.run(ctx => held.plain.send(event, ctx));
	useEffect(() => {
		if (log.current) log.current.scrollTop = log.current.scrollHeight;
	}, [turns.rows.at(0)?.seq]);
	useEffect(() => {
		setPiece([]);
		setNote("");
	}, [target?.id]);
	useEvents(held.plain.burst, () => {
		const el = log.current;
		if (el && el.scrollHeight - el.clientHeight - el.scrollTop < 48) el.scrollTop = el.scrollHeight;
	});
	const cardId = live.card?.card_id ?? live.card?.id;
	const status = live.connected ? "Connected" : "Disconnected · Updates paused";
	const busy = live.state === "thinking" || live.state === "speaking";
	const mode = live.busy_mode === "queue" ? "Queue" : "Steer";
	async function sendDraft() {
		if (!draft.trim() || action.pending) return;
		const result = await send({ kind: "chat_send", payload: { text: draft } });
		if (result.kind === "done") setDraft(current => current === draft ? "" : current);
	}
	const panes: Pane[] = [{
		pane: chat, title: "Chat", closable: false, keepMounted: true,
		content: <section className={styles.column}>
			<strong role="status">{status} · {live.state}</strong>
			<div ref={log} className={styles.scroll} role="log">
				{turns.moreAfter && <Button onClick={() => action.run(ctx => held.plain.more(ctx))}>Earlier turns</Button>}
				{turns.rows.toReversed().map(({ turn_id, payload }) => <article key={turn_id}>
					{typeof payload.prompt === "string" && <p><b>You</b> {payload.prompt}</p>}
					<p><b>Rook</b> {String(payload.reply ?? payload.text ?? JSON.stringify(payload))}</p>
				</article>)}
				{live.activity.map((line, index) => <div key={index}>
					{typeof line === "string" ? line : [describe(line), line.detail].filter(Boolean).join(" · ")}
				</div>)}
				{live.draft && <p>{live.draft}</p>}
			</div>
			{live.card && (typeof cardId === "string" || typeof cardId === "number") && <div>
				<p>{describe(live.card)}</p>
				{live.card.desk ? <p>Answer this question at your desk.</p> : [true, false].map(answer => <Button key={String(answer)} onClick={() =>
					send({ kind: "card_answer", payload: { card_id: cardId, answer } })}>{answer ? "Yes" : "No"}</Button>)}
			</div>}
			<TextArea aria-label="Message Rook" placeholder="Message Rook" value={draft} onValueChange={setDraft}
				onKeyDown={event => {
					if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
					event.preventDefault();
					if (!event.repeat) void sendDraft();
				}} />
			<div className={styles.actions}>
				<small>{mode} when busy</small>
				<Button onClick={() => send({ kind: "chat_stop", payload: {} })}>Stop</Button>
				<Button hierarchy="primary" disabled={!draft.trim()} pending={action.pending} onClick={sendDraft}>
					{busy ? mode : "Send"}
				</Button>
			</div>
		</section>,
	}];
	if (target) panes.push({
		pane: focus, title: target.title, closable: false, keepMounted: true,
		content: <div className={styles.host}>
			<HostedView target={{ kind: "thing", thing: target.id, workspace: pair.workspace }}
				piece={piece} onPiece={setPiece} />
			<div className={styles.actions}>
				<TextArea rows={1} aria-label="Note" placeholder="Add a note" value={note} onValueChange={setNote} />
				<Button disabled={!note.trim()} onClick={async () => {
					const result = await send({ kind: "note", payload: { text: note, target } });
					if (result.kind === "done") setNote(current => current === note ? "" : current);
				}}>Send to Rook</Button>
			</div>
		</div>,
	});
	panes.push({
		pane: mission, title: "Mission Control", closable: false,
		content: <section className={styles.column}>
			{live.connected ? <strong>Paired · Connected</strong>
				: <strong className={styles.stale} role="status">Rook disconnected. These details may be out of date.</strong>}
			<small>{snapshot.snapshot_at ? "Updated " + new Date(snapshot.snapshot_at).toLocaleString() : "Waiting for an update"}</small>
			<div className={styles.scroll}>
				{(["flights", "work", "mailbox"] as const).map(source => <section key={source}>
					<h3>{source} · {snapshot[source].length}</h3>
					{snapshot.freshness[source] != null && <small>{typeof snapshot.freshness[source] === "string"
						? snapshot.freshness[source] : JSON.stringify(snapshot.freshness[source])}</small>}
					{snapshot[source].map((row, i) => source === "flights"
						? <Flight key={String(row.id ?? i)} row={row} />
						: <div key={String(row.item_id ?? i)}>
						<p>{describe(row)}</p>
						{source === "mailbox" && <div className={styles.actions}>
							{(["dismiss", "snooze"] as const).map(choice => <Button key={choice} onClick={() => send({
								kind: "mailbox_action", payload: {
									item_id: row.item_id as string | number, revision: row.revision as string | number,
									action: choice, ...(choice === "snooze" ? { until: Date.now() + 3600000 } : {}),
								},
							})}>{choice === "dismiss" ? "Dismiss" : "Snooze 1h"}</Button>)}
						</div>}
					</div>)}
				</section>)}
				{footer}
			</div>
		</section>,
	});
	return <div className={styles.app}>
		<ErrorLine text={action.error} />
		<PaneLayout panes={panes} tree={tree} focused={active === focus && !target ? chat : active}
			onFocus={setActive} onChange={edit => setTree(current => applyPaneEdit(current, edit))} onClose={() => {}} />
	</div>;
}
