import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context, SIGN_IN_STORAGE, until, Workspace } from "@earendil-works/pi-roam/v1";
import { BoardKind } from "@earendil-works/pi-roam/v1/canvas";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { BROWSER_SKIP, Browser, DESKTOP, owner, PHONE, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { Console, Pairing } from "../contract.ts";
import { RookApp } from "../plugin.ts";

const root = new URL("../", import.meta.url).pathname;

it("pairs a device on a provider-free Pi and recovers durable work", async t => {
	let server = await testServer({ plugins: [root], recording: "recorded" }, context);
	t.after(async () => {
		await server.close(context);
		assert.deepEqual(server.errors, []);
	});
	const who = await owner(server, context);
	const { token } = await server.host.root(async ctx => (await ctx.get(SignIns, {})).issue({
		person: who.person, name: who.name, provider: "test", subject: who.person, label: "test", kind: "browser",
	}, ctx), context);
	let device = "";
	async function call(path: string, body?: object, bearer = device, expected = 200) {
		const result = await fetch("http://127.0.0.1:" + server.port + "/_pi-roam/rook/" + path, {
			method: body ? "POST" : "GET",
			headers: {
				"User-Agent": "rook/1", "Content-Type": "application/json",
				...(bearer ? { Authorization: "Bearer " + bearer } : {}),
			},
			body: JSON.stringify(body),
		});
		assert.equal(result.status, expected, path + " returned " + result.status);
		if (!result.ok) return;
		return result.json();
	}
	const client = await server.client(who, context);
	await call("pair-code", {}, "", 401);
	const pairing = await client.get(Pairing, {}, context);
	assert.equal(pairing.status.value, null);
	await call("pair", { code: "unused", installation_id: "unknown" }, "", 403);
	const installation_id = "test-installation";
	const { code } = await pairing.mint({}, context);
	const first = await call("pair", { code, installation_id });
	await call("pair", { code, installation_id }, "", 403);
	await call("pair-code", {}, first.token, 403);
	await call("health", undefined, token, 403);
	const retry = await call("pair-code", {}, token);
	const pair = await call("pair", { code: retry.code, installation_id, label: "Device" });
	assert.equal(pair.person, first.person);
	assert.equal(pair.workspace, first.workspace);
	assert.equal(pair.workspace_path, `/w/${pair.pi}/${pair.workspace}`);
	device = pair.token;
	await call("health", undefined, first.token, 401);
	const rookClient = await server.client({ kind: "person", person: pair.person, name: "Rook" }, context);
	await assert.rejects(rookClient.get(Pairing, {}, context));
	const store = await thingsStore(server.host, context);
	const roles = await store.rolesAt(pair.workspace, context);
	assert.equal(roles.find(r => r.party.kind === "person" && r.party.person === pair.person)?.role, "editor");
	const health = await call("health");
	assert.equal(health.connected, false);
	assert.equal(health.pi, pair.pi);
	assert.equal(health.workspace_path, `/w/${pair.pi}/${pair.workspace}`);
	await call("events?after_seq=-1", undefined, device, 400);
	const desk = await client.get(Workspace, { workspace: pair.workspace }, context);
	assert.deepEqual(desk.info.value.opensWith, { kind: "app", app: RookApp });
	assert.ok(desk.info.value.present && !desk.info.value.private && !desk.info.value.showsThings);
	const console = await client.get(Console, {}, context);
	assert.equal(console.live.value.busy_mode, "steer");
	const doc = await call("doc/make", { title: "Notes", markdown: "Hello" });
	assert.equal((await call("doc/read", { id: doc.id })).markdown, "Hello");
	await call("doc/write", { id: doc.id, markdown: "Draft" });
	await call("doc/edit", { id: doc.id, edits: [{ old: "Draft", new: "Final" }] });
	const document = await client.get(DocumentKind.contract, { workspace: pair.workspace, thing: doc.id }, context);
	assert.equal((await document.readText!({}, context)).markdown, "Final");
	await document.writeText!({ markdown: "Owner edit" }, context);
	assert.equal((await call("doc/read", { id: doc.id })).markdown, "Owner edit");
	document.release();

	const board = await call("board/make", { title: "Plan" });
	const ownBoard = await desk.makeThing!({ kind: BoardKind.name, name: "Shared", input: {} }, context);
	await call("board/clear", { id: ownBoard.thing }, device, 403);
	const item = { id: "box", x: 0, y: 0, w: 80, h: 60, rotation: 0,
		style: { color: "blue", stroke: "medium", fill: "tint" }, body: { kind: "rect" } };
	await call("board/draw", { id: board.id, items: [item] });
	assert.equal((await call("board/read", { id: board.id })).items[0].author.person, pair.person);
	await call("board/clear", { id: board.id });
	assert.deepEqual((await call("board/read", { id: board.id })).items, []);
	const widget = await call("widget/make", { title: "Poll", html: "<p>Start</p>" });
	const html = `<!doctype html><!--rook.send--><button>Vote</button><script>
		const button = document.querySelector("button");
		button.onclick = () => Promise.all([rook.send("a"), rook.send("b")]);
		pi.state.get().then(() => button.click());
	</script>`;
	assert.equal((await call("widget/write", { id: widget.id, html })).version, 2);
	assert.equal((await call("widget/edit", { id: widget.id, edits: [{ old: "Vote", new: "Choose" }] })).version, 3);
	await call("widget/state", { id: widget.id, ops: [["s", ["keep"], true]] });
	const page = await client.get(WidgetKind.contract, { workspace: pair.workspace, thing: widget.id }, context);
	await Promise.all(["a", "b"].map(value => page.changeState!({ ops: [["s", ["__rook_send_" + value], value]] }, context)));
	await until(page.widgetState!, s => s.revision >= 5, within("widget cleanup", context));
	assert.deepEqual((await call("widget/state", { id: widget.id })).value, { keep: true });
	page.release();
	const events = (await call("events?after_seq=0")).events;
	assert.equal(events.length, 2);
	assert.deepEqual(events.map((e: { payload: { value: string } }) => e.payload.value).sort(), ["a", "b"]);
	for (const event of events) {
		assert.equal(event.kind, "widget_submit");
		assert.equal(event.payload.source, "widget_page_data");
	}
	await call("events/ack", { ack_seq: 3 }, device, 400);
	await call("events/ack", { ack_seq: 1 });
	assert.equal((await call("events")).events[0].seq, 2);
	await call("events/ack", { ack_seq: 2 });
	await call("widget/state", { id: widget.id, ops: [["s", ["__rook_send_a"], "a"]] });
	const bursts: string[] = [];
	const listener = await console.burst.on(({ value }) => bursts.push(value.draft), context);
	await call("live", { state: "thinking", activity: [{ label: "Writing" }] });
	const commits = server.count("chord.store.commits");
	assert.ok(commits > 0);
	await call("live", { state: "speaking", draft: "Live", activity: ["Writing"] });
	await until(console.live, value => value.draft === "Live", within("live draft", context));
	assert.equal(server.count("chord.store.commits"), commits);
	assert.deepEqual(bursts, ["", "Live"]);
	listener.stop();
	assert.equal((await call("health")).connected, true);
	const turn = { turn_id: "one", prompt: "Question", reply: "Answer" };
	assert.equal((await call("turn", turn)).seq, 1);
	assert.equal((await call("turn", { ...turn, reply: "Updated" })).seq, 1);
	assert.equal((await call("turn", { ...turn, turn_id: "two" })).seq, 2);
	const target = { ...doc, kind: "doc" };
	await call("snapshot", { flights: [{ title: "Flight" }], work: [], mailbox: [{ item_id: 1, revision: 2 }],
		roster: [], snapshot_at: Date.now(), freshness: { flights: "fresh" }, focused_target: null });
	await call("focus", { focused_target: target });
	await until(console.mission, value => value.focused_target?.id === doc.id, within("focused document", context));
	await call("snapshot", {
		flights: [
			{ title: "Build", machine: "local", state: "working", subagents: [{ name: "Review", status: "running" }] },
			{ id: "herdr:agent", name: "Deploy", machine: "remote", state: "asking" },
		],
		work: [], mailbox: [], roster: [], snapshot_at: Date.now(), freshness: {},
	});
	await until(console.mission, value => value.flights.length === 2, within("new flights", context));
	assert.deepEqual(console.mission.value.focused_target, target);
	await console.send({ kind: "chat_send", payload: { text: "Hello" } }, context);
	await console.send({ kind: "chat_stop", payload: {} }, context);
	await console.send({ kind: "card_answer", payload: { card_id: 1, answer: false } }, context);
	await console.send({ kind: "mailbox_action", payload: { action: "dismiss", item_id: 1, revision: 2 } }, context);
	await console.send({ kind: "note", payload: { target, text: "Look here" } }, context);
	console.release();
	desk.release();
	pairing.release();
	assert.deepEqual(server.errors, []);
	server = await server.restart(context);
	const recovered = await server.client(who, context);
	const state = await recovered.get(Console, {}, context);
	assert.equal(state.live.value.draft, "");
	assert.equal(state.live.value.connected, false);
	assert.equal(state.mission.value.focused_target?.id, doc.id);
	const history = await state.turns.watch(context);
	assert.deepEqual(history.value.rows.map(r => r.seq), [2, 1]);
	assert.equal(history.value.rows[1].payload.reply, "Updated");
	await history.stop();
	for (let index = 3; index <= 51; index++) await call("turn", { turn_id: String(index), reply: "Next" });
	const paged = await state.turns.watch(context);
	assert.ok(paged.value.moreAfter);
	await state.more(context);
	await until(state.turns, value => value.rows.length === 51, within("older turns", context));
	await paged.stop();
	assert.equal((await call("health")).last_ack_seq, 2);
	const pending = (await call("events?after_seq=2")).events;
	assert.deepEqual(pending.map((e: { kind: string }) => e.kind),
		["chat_send", "chat_stop", "card_answer", "mailbox_action", "note"]);
	await call("events/ack", { ack_seq: 7 });
	assert.equal((await call("events/ack", { ack_seq: 4 })).last_ack_seq, 7);
	assert.deepEqual((await call("events")).events, []);
	await t.test("keeps Chat on desktop and phone and transfers two real widget sends", { skip: BROWSER_SKIP }, async () => {
		const browser = await Browser.start();
		try {
			const origin = "http://127.0.0.1:" + server.port;
			await browser.size(DESKTOP);
			await browser.open(origin + "/_pi-roam/signed-in");
			await browser.evaluate(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(token)})`);
			await browser.open(origin + "/w/" + store.pi + "/" + pair.workspace);
			const input = 'textarea[aria-label="Message Rook"]';
			await browser.wait(`document.querySelector('${input}')`);
			assert.ok(await browser.evaluate('document.querySelector("[data-form=split]") !== null'));
			assert.match(await browser.text("body"), /Mission Control/);
			const mission = await browser.text("[data-pane=mission]");
			assert.match(mission, /Rook disconnected/);
			assert.match(mission, /Build[\s\S]*working[\s\S]*local[\s\S]*Review[\s\S]*running/);
			assert.match(mission, /Deploy[\s\S]*Herdr[\s\S]*asking[\s\S]*remote/);
			assert.match(mission, /Pairing[\s\S]*Rotate code[\s\S]*Unpair/);
			await browser.click("footer button:last-child");
			await browser.wait('document.body.innerText.includes("Confirm unpair")');
			await browser.click("footer button:first-child");
			assert.equal((await call("health")).connected, false);
			await call("live", { state: "thinking" });
			await browser.wait('document.querySelector("[data-pane=chat]").innerText.includes("Steer when busy")');
			await call("live", { state: "speaking", busy_mode: "queue" });
			await browser.wait('document.querySelector("[data-pane=chat]").innerText.includes("Queue when busy")');
			await browser.type(input, "First");
			await browser.call("Input.dispatchKeyEvent", {
				type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8, text: "\r",
			});
			await browser.wait(`document.querySelector('${input}').value === 'First\\n'`);
			await browser.enter();
			await browser.wait(`document.querySelector('${input}').value === ''`);
			const sent = (await call("events")).events;
			assert.equal(sent.length, 1);
			assert.equal(sent[0].payload.text, "First\n");
			await call("events/ack", { ack_seq: sent[0].seq });
			await browser.type(input, "Unsent");
			await browser.size(PHONE);
			await browser.reload();
			await browser.wait(`document.querySelector('${input}')?.value === 'Unsent'`);
			await browser.click("[data-pane-chip=mission] button");
			await browser.wait('document.querySelector("[data-pane=mission]")');
			assert.ok(await browser.evaluate(`document.querySelector('${input}')?.value === 'Unsent'`));
			await browser.click("[data-pane-chip=chat] button");
			await browser.wait('document.querySelector("[data-pane=chat]")');
			await browser.size(DESKTOP);
			await call("focus", { focused_target: { ...board, kind: "board" } });
			await browser.wait("document.querySelector('[data-canvas-surface]')");
			const surface = await browser.box("[data-canvas-surface]");
			assert.ok(surface.width > 0 && surface.height > 0);
			const held = await recovered.get(WidgetKind.contract, { workspace: pair.workspace, thing: widget.id }, context);
			const before = held.widgetState!.value.revision;
			await call("focus", { focused_target: { ...widget, kind: "widget" } });
			await browser.wait("document.querySelector('iframe')");
			const frame = await browser.box("iframe");
			assert.ok(frame.width > 0 && frame.height > 0);
			await until(held.widgetState!, value => value.revision >= before + 4, within("two page submissions", context));
			assert.deepEqual(held.widgetState!.value.value, { keep: true });
			held.release();
			await browser.leave();
			assert.deepEqual(browser.errors, []);
			assert.deepEqual(server.pageErrors, []);
			const result = await call("events");
			assert.equal(result.events.length, 2);
		} finally {
			await browser.close();
		}
	});
	await call("focus", { focused_target: null });
	await until(state.mission, value => !value.focused_target, within("clear focus", context));
	state.release();
	const control = await recovered.get(Pairing, {}, context);
	const next = await control.rotate({}, context);
	await call("health", undefined, device, 401);
	const rotated = await call("pair", { code: next.code, installation_id }, "");
	assert.equal(rotated.person, pair.person);
	assert.equal(rotated.workspace, pair.workspace);
	device = rotated.token;
	await control.revoke(context);
	await call("health", undefined, device, 401);
	control.release();
});
