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
	await call("live", { state: "pondering" }, device, 400);
	assert.equal(server.count("chord.store.commits"), commits);
	assert.deepEqual(bursts, ["", "Live"]);
	listener.stop();
	const look = { overlay_activity: "Read", icons: { "koi-pond": { thinking: "paper-orb" } }, planet_colors: false };
	await call("live", look);
	await until(console.live, value => value.overlay_activity === "Read", within("the stage's own fields", context));
	assert.deepEqual(console.live.value.icons, look.icons);
	assert.equal(console.live.value.planet_colors, false);
	await call("live", { planet_colors: "off" }, device, 400);
	await call("live", { overlay_activity: "", icons: {}, planet_colors: true });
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
	const nowIso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
	await call("snapshot", {
		flights: [
			{ title: "Build", machine: "local", state: "working", subagents: [{ name: "Review", status: "running" }] },
			{ id: "herdr:agent", name: "Deploy", machine: "remote", state: "asking" },
			{ id: "desk/old", title: "Settled thread", machine: "local", state: "landed" },
		],
		work: [], mailbox: [], roster: [],
		prs: [
			{ repo: "org/rook", number: 11, title: "Draft theme tweak", url: "https://github.com/org/rook/pull/11",
				branch: "draft/theme", state: "draft", ci: "pending", project: "rook", created_at: nowIso(6) },
			{ repo: "org/rook", number: 42, title: "Fix chat", url: "https://github.com/org/rook/pull/42",
				branch: "fix/chat", state: "ready", ci: "passing", thread: "Rook Tech", project: "rook",
				created_at: "2026-11-21T09:15:00Z", updated_at: "2026-11-28T11:30:00Z" },
			{ repo: "org/rook", number: 15, title: "Audit release", url: "https://github.com/org/rook/pull/15",
				branch: "audit/release", state: "open", ci: "failing", has_conflict: true, created_at: nowIso(2),
				thread: "From Rook: Neon Reviewer long multi-line handoff summary that would otherwise stretch the active pull request card vertically across many lines in Mission Control" },
			{ repo: "org/rook", number: 28, title: "Needs review", url: "https://github.com/org/rook/pull/28",
				branch: "feat/review", state: "open", ci: "passing", review_decision: "changes_requested", project: "rook", created_at: nowIso(10) },
		],
		snapshot_at: Date.now(), freshness: { prs: "ok" },
	});
	await until(console.mission, value => value.flights.length === 3 && (value.prs?.length ?? 0) === 4,
		within("new flights and prs", context));
	assert.equal(console.mission.value.prs?.[1]?.number, 42);
	assert.equal(console.mission.value.prs?.[1]?.created_at, "2026-11-21T09:15:00Z");
	assert.equal(console.mission.value.prs?.[1]?.updated_at, "2026-11-28T11:30:00Z");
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
			// Headless Chromium draws the stage in software, which slows every click. It shows only while it is under test.
			const showStage = (shown: boolean) => browser.evaluate(`void (rest => {
				if (!rest.cssRules.length) document.adoptedStyleSheets.push(rest);
				rest.replaceSync(${JSON.stringify(`[data-stage-state] { display: ${shown ? "block" : "none"} }`)});
			})(globalThis.stageRest ??= new CSSStyleSheet())`);
			await showStage(false);
			const gap = () => browser.evaluate<number>(
				"(log => log.scrollHeight - log.clientHeight - log.scrollTop)(document.querySelector('[role=log]'))");
			// Initial load snaps straight to the newest messages at the bottom, and stays pinned across viewport resizes.
			await browser.wait("document.querySelectorAll('[role=log] article').length >= 10");
			await browser.wait("(log => log.scrollHeight > log.clientHeight && (log.scrollHeight - log.clientHeight - log.scrollTop) <= 2)(document.querySelector('[role=log]'))");
			assert.ok(await gap() <= 2);
			assert.equal(await browser.evaluate("document.querySelector('[data-jump-latest]')"), null);
			await browser.size({ ...DESKTOP, width: 1020, height: 600 });
			await browser.wait("(log => (log.scrollHeight - log.clientHeight - log.scrollTop) <= 2)(document.querySelector('[role=log]'))");
			assert.ok(await gap() <= 2);
			await browser.size(DESKTOP);
			await browser.wait("(log => (log.scrollHeight - log.clientHeight - log.scrollTop) <= 2)(document.querySelector('[role=log]'))");
			assert.ok(await gap() <= 2);
			assert.ok(await browser.evaluate('document.querySelector("[data-form=split]") !== null'));
			assert.match(await browser.text("body"), /Mission Control/);
			const mission = await browser.text("[data-pane=mission]");
			assert.match(mission, /Rook disconnected/);
			const tile = (index: number) => `[data-pane=mission] [role=group] button:nth-child(${index})`;
			// Active-only Flights count: 2 active + 1 landed -> tile reads 2, landed sits behind Recently landed (1).
			assert.match(await browser.text(tile(2)), /^2\b/);
			assert.match(mission, /Build[\s\S]*1 subagent[\s\S]*working[\s\S]*local[\s\S]*Review[\s\S]*running/);
			assert.match(mission, /Deploy[\s\S]*Herdr[\s\S]*asking[\s\S]*remote/);
			assert.doesNotMatch(mission, /Settled thread/);
			assert.match(await browser.text("[data-flights-landed-toggle]"), /Recently landed \(1\)/);
			// One lane for a flight and one for each subagent. Their light runs while Rook is connected and holds still otherwise.
			const lanes = (play: string) => `(rows => rows.join() === "working ${play},working ${play},asking ${play}" && rows)(
				[...document.querySelectorAll("[data-flights-active] > article > span:first-child > [data-state]")].map(each =>
					each.dataset.state + " " + each.getAnimations({ subtree: true }).map(({ playState }) => playState).join("+")))`;
			await browser.wait(lanes("paused"));
			await browser.click("[data-flights-landed-toggle]");
			await browser.wait("document.querySelector('[data-flights-landed-list]')");
			assert.match(await browser.text("[data-flights-landed-list]"), /Settled thread[\s\S]*landed/);
			await browser.click("[data-flights-landed-toggle]");
			await browser.wait("!document.querySelector('[data-flights-landed-list]')");
			// PRs sort by action priority (failing/conflict -> review/changes -> ready -> draft) with human age labels.
			const prOrder = await browser.evaluate<string[]>(
				`[...document.querySelectorAll("[data-pr-feed] [data-pull-request]")].map(el => el.querySelector("code")?.textContent?.trim() ?? "")`);
			assert.deepEqual(prOrder, ["#15", "#28", "#42", "#11"]);
			const prSlot1 = await browser.box("[data-pr-feed] > div:nth-child(1)");
			const prSlot2 = await browser.box("[data-pr-feed] > div:nth-child(2)");
			assert.ok(prSlot1.y < prSlot2.y && Math.abs(prSlot1.x - prSlot2.x) < 2);
			const pull42 = "[data-pr-feed] > div:nth-child(3) [data-pull-request]";
			assert.match(await browser.text(pull42),
				/#42[\s\S]*Fix chat[\s\S]*ready[\s\S]*CI passing[\s\S]*org\/rook[\s\S]*fix\/chat[\s\S]*month old[\s\S]*Rook Tech/);
			assert.equal(await browser.evaluate(`document.querySelector("${pull42} a").href`), "https://github.com/org/rook/pull/42");
			assert.match(await browser.text("[data-pr-feed] > div:nth-child(2) [data-pr-age]"), /1 week old/);
			assert.match(await browser.text("[data-pr-feed] > div:nth-child(4) [data-pr-age]"), /6 days old/);
			const longThread = await browser.box("[data-pr-feed] > div:nth-child(1) [data-pr-thread]");
			assert.ok(longThread.height <= 46, `clamped PR thread height was ${longThread.height}px`);
			// Hide >30d filters out PR #42 (>30d old) and updates the PRs metric count; Show all restores it.
			assert.match(await browser.text(tile(3)), /^4\b/);
			await browser.click("[data-pr-old-toggle]");
			await browser.wait("document.querySelectorAll('[data-pr-feed] [data-pull-request]:not([data-archived])').length === 3");
			assert.match(await browser.text(tile(3)), /^3\b/);
			assert.match(await browser.text("[data-pr-old-toggle]"), /Show all \(1 older\)/);
			await browser.click("[data-pr-old-toggle]");
			await browser.wait("document.querySelectorAll('[data-pr-feed] [data-pull-request]:not([data-archived])').length === 4");
			assert.match(await browser.text(tile(3)), /^4\b/);
			// Archiving a PR fades it out, updates the PRs metric count, persists, and can be unarchived cleanly.
			await browser.click(`${pull42} [data-pr-archive]`);
			await browser.wait("document.querySelectorAll('[data-pr-feed] [data-pull-request]:not([data-archived])').length === 3");
			assert.match(await browser.text(tile(3)), /^3\b/);
			assert.match(await browser.text("[data-pr-archived-toggle]"), /Show archived \(1\)/);
			await browser.click("[data-pr-archived-toggle]");
			await browser.wait("document.querySelector('[data-pr-archived-list]')");
			assert.match(await browser.text("[data-pr-archived-list]"), /#42[\s\S]*Fix chat/);
			await browser.click("[data-pr-archived-list] [data-pr-unarchive]");
			await browser.wait("!document.querySelector('[data-pr-archived-toggle]')");
			assert.match(await browser.text(tile(3)), /^4\b/);
			const listed = () => browser.evaluate<string[]>(
				"[...document.querySelectorAll('[data-section]')].map(each => each.dataset.section)");
			assert.deepEqual(await listed(), ["flights", "prs", "mailbox", "work"]);
			await browser.click(tile(3));
			await browser.wait("document.querySelectorAll('[data-section]').length === 1");
			assert.deepEqual(await listed(), ["prs"]);
			assert.equal(await browser.evaluate(`document.querySelector("${tile(3)}").getAttribute("aria-pressed")`), "true");
			await browser.click(tile(3));
			await browser.wait("document.querySelectorAll('[data-section]').length === 4");
			// No text in the workspace falls back to a serif.
			const stacks = await browser.evaluate<string[]>(`[...new Set([...document.querySelectorAll("[data-pane-layout] *")]
				.map(each => getComputedStyle(each).fontFamily))]`);
			assert.ok(stacks.length > 0);
			assert.deepEqual(stacks.filter(stack => /(?<!sans-)serif|georgia|times/i.test(stack)), []);
			assert.doesNotMatch(await browser.text("body"), /Rotate code|Unpair/);
			const has = (selector: string, words: string) =>
				`document.querySelector(${JSON.stringify(selector)})?.innerText.includes(${JSON.stringify(words)})`;
			const gear = 'button[aria-label="Settings"]';
			const settings = "[data-pairing-settings]";
			const pairingSection = settings + " [data-pairing]";
			await browser.click(gear);
			await browser.settled(settings);
			assert.match(await browser.text(settings),
				/Settings[\s\S]*Account[\s\S]*Local workspace[\s\S]*Pairing[\s\S]*Paired[\s\S]*Rotate code[\s\S]*Unpair[\s\S]*Host & Plugins/);
			await browser.click(pairingSection + " button:last-child");
			await browser.wait(has(settings, "Confirm unpair"));
			await browser.click(pairingSection + " button:first-child");
			await browser.wait(has(settings, "Rotate code"));
			await browser.click(pairingSection + " button:first-child");
			await browser.wait(has(settings, "Disconnect and rotate"));
			await browser.escape();
			await browser.wait(`!document.querySelector("${settings}")`);
			await browser.click(gear);
			await browser.settled(settings);
			assert.doesNotMatch(await browser.text(settings), /Disconnect and rotate|Confirm unpair/);
			await browser.click(gear);
			await browser.wait(`!document.querySelector("${settings}")`);
			assert.equal((await call("health")).connected, false);

			// Pi Roam's own bar stays away until the owner asks for it, and leaves again the same way.
			const appTop = "document.querySelector('[data-pane=mission]').getBoundingClientRect().y";
			const hostToggle = "[data-host-chrome-toggle]";
			assert.equal(await browser.evaluate(appTop), 0);
			for (const [words, place] of [["Hide Pi Roam bar", "> 20"], ["Show Pi Roam bar", "=== 0"]]) {
				await browser.click(gear);
				await browser.settled(settings);
				await browser.click(hostToggle);
				await browser.wait(`${has(hostToggle, words)} && ${appTop} ${place}`);
				await browser.escape();
				await browser.wait(`!document.querySelector("${settings}")`);
			}

			// The stage names what Rook is doing, and keeps its canvas from one state to the next.
			const stage = "[data-stage-state]";
			await showStage(true);
			await browser.wait(`document.querySelector('[data-stage-engine="webgl2"]')`);
			assert.ok((await browser.box("[data-pane=mission] header [data-infinity-mark]")).width > 0);
			assert.equal(await browser.evaluate(`document.querySelector("${stage}").dataset.stageState`), "offline");
			await browser.evaluate(`void (document.querySelector("${stage} canvas").kept = true)`);
			for (const state of ["listening", "transcribing", "thinking", "speaking", "permission", "paused", "dark", "ready"]) {
				await call("live", { state });
				await browser.wait(`document.querySelector('[data-stage-state="${state}"]')`);
			}
			assert.equal(await browser.evaluate(`document.querySelector("${stage} canvas").kept`), true);
			await browser.wait(lanes("running"));

			// The stage draws the desktop's own forms, and each state has a form of its own in each theme.
			/** How brightly each part of the canvas is lit, as a 32 by 12 grid, read in the frame that drew it. */
			const picture = () => browser.evaluate<number[]>(`new Promise(done => requestAnimationFrame(() => {
				const small = new OffscreenCanvas(32, 12).getContext("2d");
				small.drawImage(document.querySelector("${stage} canvas"), 0, 0, 32, 12);
				done([...small.getImageData(0, 0, 32, 12).data].filter((_, i) => i % 4 === 3));
			}))`);
			const light = (grid: readonly number[]) => grid.reduce((sum, v) => sum + v, 0);
			/** How much of two pictures lies in different places: 0 for the same form, 1 for two that never overlap. */
			const apart = (a: readonly number[], b: readonly number[]) =>
				a.reduce((sum, v, i) => sum + Math.abs(v / light(a) - b[i] / light(b)), 0) / 2;
			for (const theme of ["devs", "koi-pond", "neo"]) {
				const seen: [string, number[]][] = [];
				for (const [state, overlay_activity] of [["ready", ""], ["listening", ""], ["thinking", ""], ["speaking", ""], ["thinking", "Read"]]) {
					await call("live", { theme, state, overlay_activity });
					await new Promise(done => setTimeout(done, state === "ready" ? 2500 : 1300));
					const name = `${theme} ${state} ${overlay_activity}`, grid = await picture();
					assert.ok(light(grid) > 800, `${name} drew ${light(grid)}`);
					for (const [other, drawn] of seen) {
						assert.ok(apart(grid, drawn) > .3, `${name} and ${other} differ by ${apart(grid, drawn)}`);
					}
					seen.push([name, grid]);
				}
			}
			// One theme turns into the next grain by grain, so the stage is never empty on the way.
			await call("live", { state: "ready", overlay_activity: "" });
			const during = (async () => {
				const lit: number[] = [];
				for (const end = Date.now() + 3000; Date.now() < end;) lit.push(light(await picture()));
				return lit;
			})();
			await call("live", { theme: "devs" });
			const lit = await during;
			assert.ok(Math.min(...lit) > 800, `the stage's light fell to ${Math.min(...lit)}`);

			// Without WebGL 2 the same grains show on a plain canvas.
			const { identifier } = await browser.call("Page.addScriptToEvaluateOnNewDocument", { source: `{
				const context = HTMLCanvasElement.prototype.getContext;
				HTMLCanvasElement.prototype.getContext = function (kind, ...more) {
					return kind === "webgl2" ? null : context.call(this, kind, ...more);
				};
			}` }) as { identifier: string };
			await browser.reload();
			await browser.wait(`document.querySelector('[data-stage-engine="canvas2d"]')`);
			for (const theme of ["devs", "koi-pond", "neo"]) {
				await call("live", { theme });
				await new Promise(done => setTimeout(done, 1500));
				assert.ok(light(await picture()) > 400, `${theme} drew nothing on a plain canvas`);
			}
			await browser.call("Page.removeScriptToEvaluateOnNewDocument", { identifier });
			await call("live", { theme: "devs" });
			await browser.reload();
			await showStage(false);

			// This device follows Rook's theme until the owner picks one here, and again once it syncs.
			const wears = (theme: string) => `document.querySelector("[data-pane=mission]").closest("[data-theme]").dataset.theme === "${theme}"`;
			const syncSwitch = "[data-theme-sync]";
			const synced = (on: boolean) => `document.querySelector("${syncSwitch}").getAttribute("aria-checked") === "${on}"`;
			await browser.wait(wears("devs"));
			await call("live", { theme: "koi-pond" });
			await browser.wait(wears("koi-pond"));
			await browser.click("[data-theme-switcher-trigger]");
			await browser.settled("[data-theme-switcher]");
			assert.ok(await browser.evaluate(synced(true)));
			await browser.click('[data-theme-option="neo"]');
			await browser.wait(`${wears("neo")} && ${synced(false)}`);
			assert.equal(await browser.evaluate(`document.querySelector('[data-theme-option="neo"]').getAttribute("aria-pressed")`), "true");
			await call("live", { theme: "devs", draft: "Theme moved" });
			await browser.wait(has("[role=log]", "Theme moved"));
			assert.ok(await browser.evaluate(wears("neo")));
			await browser.click(syncSwitch);
			await browser.wait(`${wears("devs")} && ${synced(true)}`);
			await call("live", { theme: "koi-pond" });
			await browser.wait(wears("koi-pond"));
			await browser.click(syncSwitch);
			await browser.wait(`${wears("koi-pond")} && ${synced(false)}`);
			await browser.click(syncSwitch);
			await browser.wait(synced(true));
			await browser.escape();
			await browser.wait("!document.querySelector('[data-theme-switcher]')");
			// Mission Control's board fills the viewport floor seamlessly in every theme, matching Chat's base ground.
			for (const theme of ["koi-pond", "neo", "devs"]) {
				await call("live", { theme });
				await browser.wait(wears(theme));
				const seam = await browser.evaluate<{ boardBottom: number; missionBottom: number; sameFloor: boolean }>(`(() => {
					const mission = document.querySelector("[data-pane=mission] section");
					const chatCol = document.querySelector("[data-pane=chat] section");
					const board = mission.querySelector("[data-section]")?.parentElement;
					return {
						boardBottom: Math.round(board.getBoundingClientRect().bottom),
						missionBottom: Math.round(mission.getBoundingClientRect().bottom),
						sameFloor: getComputedStyle(mission).backgroundColor === getComputedStyle(chatCol).backgroundColor,
					};
				})()`);
				assert.ok(seam.boardBottom >= seam.missionBottom - 1, `${theme}: board stopped short (${seam.boardBottom} < ${seam.missionBottom})`);
				assert.ok(seam.sameFloor, `${theme}: mission floor differs from chat floor`);
			}
			await call("live", { theme: "devs", draft: "", connected: false });
			await browser.wait(`${wears("devs")} && document.querySelector('[data-stage-state="offline"]')`);

			const nowSec = Math.floor(Date.now() / 1000);
			await call("snapshot", {
				flights: [], roster: [], prs: [], snapshot_at: Date.now(), freshness: { work: "stale" },
				work: [
					{ id: "101", project: "site", wish: "Older done task", state: "done", news: "Finished cleanup.", changed: nowSec - 3600 },
					{ id: "102", project: "site", wish: "Ship the page", state: "running", news: "The **build** passed.", try: "pnpm dev", commit: "abcdef1234", changed: nowSec - 30 },
				],
				mailbox: [
					{
						item_id: "m1", revision: 1, kind: "update", project: "rook", machine: "desktop",
						title: "Older build report [id 1402]", created: nowSec - 600, updated: nowSec - 600,
						detail: [
							"### What changed",
							"- Updated **scroll** in [web.tsx](file:///tmp/workspace/roam-plugin/web.tsx).",
							"",
							"Tell the owner what was done and what they have to decide, if anything. Do not act on it as new work.",
						].join("\n"),
					},
					{
						item_id: "m2", revision: 2, kind: "decision", project: "site",
						title: "Pick a colour", created: nowSec - 60, updated: nowSec - 60,
						detail: { first_choice: "gold" },
					},
				],
			});
			const lists = "[data-pane=mission]";
			await browser.wait(has(lists, "Pick a colour"));
			const items = await browser.text(lists);
			assert.match(items, /All clear\. Nothing in flight\.[\s\S]*No unmerged PRs managed by Rook right now\.[\s\S]*decision[\s\S]*Pick a colour[\s\S]*Dismiss[\s\S]*Snooze 1h[\s\S]*Older build report/);
			assert.match(items, /stale[\s\S]*running[\s\S]*site[\s\S]*abcdef1[\s\S]*Ship the page[\s\S]*The build passed\./);
			assert.doesNotMatch(items, /[{}]|\*\*|###|file:\/\/\/|\[id 1402\]|first_choice/);
			// An open Mailbox item counts as quietly as any other tab: the same look, and no dot.
			const look = (index: number) => browser.evaluate<string>(`(({ color, backgroundColor, fontSize, fontWeight, borderRadius }) =>
				[color, backgroundColor, fontSize, fontWeight, borderRadius].join(" "))(getComputedStyle(document.querySelector("${tile(index)} b")))`);
			assert.match(await browser.text(tile(4)), /^2\b/);
			assert.equal(await look(4), await look(2));
			assert.equal(await browser.evaluate(`document.querySelector("${tile(4)} [data-tone], ${tile(4)} [data-stale]")`), null);
			// Work's search bar keeps clear of the sticky tabs in every theme, at rest and focused, wide and narrow.
			await browser.click(tile(5));
			await browser.wait("document.querySelectorAll('[data-section]').length === 1");
			for (const size of [DESKTOP, { ...DESKTOP, width: 820 }]) {
				await browser.size(size);
				for (const theme of ["devs", "koi-pond", "neo"]) {
					await call("live", { theme, connected: false });
					await browser.wait(wears(theme));
					for (const act of ["blur", "focus"]) {
						await browser.evaluate(`document.querySelector("[data-work-search]").${act}()`);
						const bar = await browser.box("[data-work-search-bar]");
						const strip = await browser.box("[data-pane=mission] [role=group]");
						assert.ok(bar.y >= strip.y + strip.height, `${theme} ${act} at ${size.width}px: search ${bar.y}, tabs end ${strip.y + strip.height}`);
					}
				}
			}
			await browser.size(DESKTOP);
			await call("live", { theme: "devs", connected: false });
			await browser.click(tile(1));
			await browser.wait("document.querySelectorAll('[data-section]').length === 4");
			// Active-only Work count: 1 running + 1 done -> WORK tile reads 1, completed sits under Completed / Live (1).
			assert.match(await browser.text(tile(5)), /^1\b/);
			assert.match(await browser.text("[data-work-completed-heading]"), /Completed \/ Live \(1\)/);
			// Work renders as a newest-first vertical ledger with click-to-expand details and live client-side search.
			const workRow1 = await browser.box("[data-work-active-list] [data-work-row]");
			const workRow2 = await browser.box("[data-work-completed-list] [data-work-row]");
			assert.ok(workRow1.y < workRow2.y && Math.abs(workRow1.x - workRow2.x) < 2);
			assert.match(await browser.text("[data-work-active-list] [data-work-row]"), /Ship the page/);
			assert.match(await browser.text("[data-work-completed-list] [data-work-row]"), /Older done task/);
			assert.equal(await browser.evaluate("document.querySelector('[data-work-detail]')"), null);
			await browser.click("[data-work-active-list] [data-work-row] [data-work-trigger]");
			await browser.wait("document.querySelector('[data-work-detail]')");
			assert.match(await browser.text("[data-work-detail]"), /The build passed\.[\s\S]*Try[\s\S]*pnpm dev/);
			await browser.type("[data-work-search]", "Older done");
			await browser.wait("document.querySelectorAll('[data-work-row]').length === 1");
			assert.match(await browser.text("[data-work-row]"), /Older done task/);
			await browser.click('button[aria-label="Clear work search"]');
			await browser.wait("document.querySelectorAll('[data-work-row]').length === 2");
			// Vertical feed order: newest-created item (m2) sits directly above older-created item (m1), full-width.
			const topMail = await browser.box("[data-mail-card]:nth-of-type(1)");
			const firstSlot = await browser.box("[data-mailbox-feed] > div:nth-child(1)");
			const secondSlot = await browser.box("[data-mailbox-feed] > div:nth-child(2)");
			assert.ok(firstSlot.y < secondSlot.y && Math.abs(firstSlot.x - secondSlot.x) < 2);
			assert.ok(topMail.width > 180);
			// Editing an older item in place (newer updated, same created) keeps it anchored below newer-created items.
			await call("snapshot", {
				flights: [], roster: [], prs: [], snapshot_at: Date.now(), freshness: { work: "stale" },
				work: [
					{ id: "101", project: "site", wish: "Older done task", state: "done", news: "Finished cleanup.", changed: nowSec - 3600 },
					{ id: "102", project: "site", wish: "Ship the page", state: "running", news: "The **build** passed.", try: "pnpm dev", commit: "abcdef1234", changed: nowSec - 30 },
				],
				mailbox: [
					{
						item_id: "m1", revision: 2, kind: "update", project: "rook", machine: "desktop",
						title: "Older build report (updated)", created: nowSec - 600, updated: nowSec,
						detail: [
							"### What changed",
							"- Updated **scroll** in [web.tsx](file:///tmp/workspace/roam-plugin/web.tsx).",
							"",
							"Tell the owner what was done and what they have to decide, if anything. Do not act on it as new work.",
						].join("\n"),
					},
					{
						item_id: "m2", revision: 2, kind: "decision", project: "site",
						title: "Pick a colour", created: nowSec - 60, updated: nowSec - 60,
						detail: { first_choice: "gold" },
					},
				],
			});
			await browser.wait(has(lists, "Older build report (updated)"));
			assert.match(await browser.text("[data-mailbox-feed] > div:nth-child(1)"), /Pick a colour/);
			assert.match(await browser.text("[data-mailbox-feed] > div:nth-child(2)"), /Older build report \(updated\)/);
			// Click-to-expand renders Markdown cleanly with basename file chips and strips watcher boilerplate.
			assert.equal(await browser.evaluate("document.querySelector('[data-mail-detail]')"), null);
			await browser.click("[data-mailbox-feed] > div:nth-child(2) [data-mail-trigger]");
			await browser.wait("document.querySelector('[data-mail-detail]')");
			const detailText = await browser.text("[data-mail-detail]");
			assert.match(detailText, /What changed[\s\S]*Updated scroll in web\.tsx/);
			assert.doesNotMatch(detailText, /###|\*\*|file:\/\/\/|Do not act on it as new work|Tell the owner/);
			assert.equal(await browser.text("[data-mail-detail] strong"), "scroll");
			assert.equal(await browser.text("[data-mail-detail] code"), "web.tsx");
			// Expand first card to verify structured object detail renders cleanly too.
			await browser.click("[data-mailbox-feed] > div:nth-child(1) [data-mail-trigger]");
			await browser.wait(has("[data-mailbox-feed] > div:nth-child(1) [data-mail-detail]", "first choice gold"));
			// Clicking Dismiss triggers smooth fade-out and emits mailbox_action without toggling drawer.
			await browser.click("[data-mailbox-feed] > div:nth-child(1) [data-mail-actions] button:first-of-type");
			await browser.wait("document.querySelectorAll('[data-mail-card]').length === 1");
			const dismissedEvents = (await call("events?after_seq=7")).events;
			assert.equal(dismissedEvents.at(-1)?.kind, "mailbox_action");
			assert.equal(dismissedEvents.at(-1)?.payload?.item_id, "m2");
			await call("events/ack", { ack_seq: dismissedEvents.at(-1).seq });
			await browser.click(tile(4));
			await browser.wait("!" + has(lists, "Ship the page"));
			assert.match(await browser.text(lists), /Older build report/);

			const last = "[role=log] article:last-of-type";
			const count = (selector: string) =>
				browser.evaluate<number>(`document.querySelectorAll(${JSON.stringify(last + " " + selector)}).length`);
			const reply = [
				"The **deploy** ran `pnpm test`.", "## Results", "1. First\n   - Nested\n2. Second", "> Quoted *words*",
				"```sh\necho **raw**\n```", "[Site](https://example.com/a) and [Unsafe](javascript:alert(1))", "The final line.",
			].join("\n\n");
			await call("turn", { turn_id: "written", prompt: "How did it go?", reply });
			await browser.wait(has(last, "The final line."));
			// Full reply details render expanded by default, with no Show details gate or toggle on short prompts.
			assert.match(await browser.text(last),
				/How did it go\?[\s\S]*The deploy ran pnpm test\.[\s\S]*Results[\s\S]*First[\s\S]*Nested[\s\S]*Second[\s\S]*Quoted words[\s\S]*The final line\./);
			assert.doesNotMatch(await browser.text(last), /Show details|Hide details|Show transcript/);
			assert.equal(await count("button"), 0);
			assert.equal(await browser.text(last + " strong"), "deploy");
			assert.equal(await browser.text(last + " code"), "pnpm test");
			assert.equal(await browser.text(last + " pre code"), "echo **raw**");
			assert.deepEqual([await count("ol > li"), await count("ol ul > li"), await count("blockquote em"), await count("a")], [2, 1, 1, 1]);
			assert.deepEqual(await browser.evaluate(
				`(({ href, rel, target }) => [href, rel, target])(document.querySelector(${JSON.stringify(last + " a")}))`,
			), ["https://example.com/a", "noopener noreferrer", "_blank"]);
			await call("turn", { turn_id: "spoken", prompt: "And now?", reply: "Every check is green.", spoken: "All done." });
			await browser.wait(has(last, "Every check is green."));
			assert.match(await browser.text(last), /And now\?[\s\S]*All done\.[\s\S]*Every check is green\./);
			assert.equal(await count("button"), 0);
			// Long voice transcripts clamp cleanly behind a Show transcript / Hide transcript toggle.
			const longPrompt = [
				"Line one of the voice transcript.",
				"Line two asking about the build status.",
				"Line three mentioning the deployment target.",
				"Line four with extra context about the rollout.",
				"Line five confirming the final check.",
			].join("\n");
			await call("turn", { turn_id: "long-prompt", prompt: longPrompt, reply: "Everything is live." });
			await browser.wait(has(last, "Everything is live."));
			const toggle = last + " [data-transcript-toggle]";
			assert.match(await browser.text(toggle), /Show transcript/);
			const clampedH = (await browser.box(last + " p[data-clamped]")).height;
			await browser.click(toggle);
			await browser.wait(has(toggle, "Hide transcript"));
			assert.equal(await browser.evaluate(`document.querySelector(${JSON.stringify(last + " p[data-clamped]")})`), null);
			const expandedH = (await browser.box(last + " p")).height;
			assert.ok(expandedH > clampedH, `expanded transcript (${expandedH}) should exceed clamped (${clampedH})`);
			await browser.click(toggle);
			await browser.wait(has(toggle, "Show transcript"));
			await call("turn", { turn_id: "short", reply: "One short line." });
			await browser.wait(has(last, "One short line."));
			assert.equal(await count("button"), 0);
			// Legacy PASS and blank turns are hidden defensively so old watcher rows never clutter Chat.
			await call("turn", { turn_id: "legacy-pass", prompt: "Watcher noise", reply: "PASS" });
			await call("turn", { turn_id: "legacy-empty", prompt: "Blank noise", reply: "   " });
			await call("turn", { turn_id: "after-pass", reply: "Visible reply after pass." });
			await browser.wait(has(last, "Visible reply after pass."));
			const logText = await browser.text("[role=log]");
			assert.doesNotMatch(logText, /Watcher noise|Blank noise|\bPASS\b/);

			const ticker = "[data-action-ticker]";
			const statuses = (selector: string) => browser.evaluate<string[]>(
				`[...document.querySelectorAll(${JSON.stringify(selector)})].map(each => each.dataset.status)`);
			const steps: object[] = [{ label: "Sending this to the Tech build thread." }];
			await call("live", { state: "thinking", activity: steps });
			await browser.wait(has(ticker, "Tech build thread"));
			assert.deepEqual(await statuses(ticker), ["running"]);
			const line = (await browser.box(ticker)).height;
			steps.push({ label: "Running a command.", detail: "pnpm test" });
			await call("live", { activity: steps });
			await browser.wait(has(ticker, "Running a command."));
			assert.match(await browser.text(ticker), /pnpm test/);
			assert.doesNotMatch(await browser.text(ticker), /Tech build thread/);
			assert.equal((await browser.box(ticker)).height, line);
			assert.equal(await browser.evaluate("document.querySelector('[data-action-trail]')"), null);
			await browser.click(ticker);
			await browser.wait("document.querySelector('[data-action-trail]')");
			assert.deepEqual(await statuses("[data-action-trail] li"), ["done", "running"]);
			steps.push({ label: "Sending to Designer", status: "done" });
			await call("live", { activity: steps });
			await browser.wait(has(ticker, "Sending to Designer"));
			assert.deepEqual(await statuses(ticker), ["done"]);
			assert.match(await browser.text(ticker), /3 actions/);
			assert.deepEqual(await statuses("[data-action-trail] li"), ["done", "done", "done"]);
			assert.match(await browser.text("[data-action-trail]"),
				/Tech build thread[\s\S]*Running a command\.[\s\S]*pnpm test[\s\S]*Sending to Designer/);
			await browser.settled(ticker);
			await browser.click(ticker);
			await browser.wait("!document.querySelector('[data-action-trail]')");
			await call("live", { activity: ["Reading the notes", { label: "Checking the page", status: "failed" }, "Writing"] });
			await browser.wait(has(ticker, "Writing"));
			await browser.click(ticker);
			await browser.wait("document.querySelector('[data-action-trail]')");
			assert.deepEqual(await statuses("[data-action-trail] li"), ["done", "error", "running"]);

			const streamed = "[data-streaming]";
			const written = ["The **build** ran `pnpm test`.", "- First\n- Second", ...Array(12).fill("Another paragraph.")].join("\n\n");
			await call("live", { state: "speaking", draft: written + "\n\nThe newest words." });
			await browser.wait(has(streamed, "The newest words."));
			assert.deepEqual(await statuses("[data-action-trail] li"), ["done", "error", "done"]);
			assert.equal(await browser.text(streamed + " strong"), "build");
			assert.equal(await browser.text(streamed + " code"), "pnpm test");
			assert.equal(await browser.evaluate(`document.querySelectorAll("${streamed} li").length`), 2);
			assert.equal(await browser.evaluate(`document.querySelector("${streamed} button")`), null);
			assert.ok(await gap() < 1);
			await browser.evaluate(`new Promise(done => {
				const log = document.querySelector("[role=log]");
				log.addEventListener("scroll", () => requestAnimationFrame(done), { once: true });
				log.scrollTop -= 200;
			})`);
			await browser.wait("document.querySelector('[data-jump-latest]')");
			await call("live", { draft: written + "\n\nThe newest words.\n\nWords below the reader." });
			await browser.wait(has(streamed, "Words below the reader."));
			assert.ok(await gap() > 200);
			await browser.click("[data-jump-latest]");
			await browser.wait("!document.querySelector('[data-jump-latest]')");
			await browser.wait("(log => (log.scrollHeight - log.clientHeight - log.scrollTop) <= 2)(document.querySelector('[role=log]'))");
			const afterJump = await gap();
			assert.ok(afterJump <= 2, `gap after jump was ${afterJump}`);
			await call("live", { state: "paused" });
			await browser.wait(`!document.querySelector("${streamed}")`);
			await call("live", { draft: "", activity: [] });
			await browser.wait(`!document.querySelector("${ticker}")`);
			await call("turn", { turn_id: "trailed", reply: "Sent.",
				activity: ["Reading the notes", { label: "Sending it", status: "running" }] });
			await browser.wait(has(last, "Sent."));
			assert.match(await browser.text(last), /Sending it2 actionsSent\.$/);
			await browser.click(last + " " + ticker);
			await browser.wait(`document.querySelector("${last} [data-action-trail]")`);
			assert.deepEqual(await statuses(last + " [data-action-trail] li"), ["done", "done"]);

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
			await showStage(false);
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
			const left = async (pane: string) => (await browser.box(`[data-pane=${pane}]`)).x;
			const near = async (pane: string, share: number) => {
				const actual = (await browser.box(`[data-pane=${pane}]`)).width / DESKTOP.width;
				assert.ok(Math.abs(actual - share) < 0.01, `${pane} takes ${actual} of the width`);
			};
			await near("focus", 0.48);
			await near("mission", 0.26);
			await near("chat", 0.26);
			assert.ok(await left("chat") < await left("focus") && await left("focus") < await left("mission"));
			await call("focus", { focused_target: null });
			await browser.wait('!document.querySelector("[data-pane=focus]")');
			await near("mission", 0.62);
			await near("chat", 0.38);
			assert.ok(await left("chat") < await left("mission"));
			await browser.click('button[aria-label="Move chat to right"]');
			await browser.wait(`document.querySelector('button[aria-label="Move chat to left"]')`);
			assert.ok(await left("chat") > await left("mission"));
			await near("chat", 0.38);
			await browser.click('button[aria-label="Collapse chat"]');
			await browser.wait('!document.querySelector("[data-pane=chat]")');
			await near("mission", 1);
			await browser.reload();
			await showStage(false);
			const show = 'button[aria-label="Show chat"]';
			await browser.wait(`document.querySelector('${show}')`);
			assert.equal(await browser.evaluate('document.querySelector("[data-pane=chat]")'), null);
			await browser.click(show);
			await browser.wait(`document.querySelector('${input}')?.value === 'Unsent'`);
			assert.ok(await left("chat") > await left("mission"));
			await browser.click('button[aria-label="Move chat to left"]');
			await browser.wait(`document.querySelector('button[aria-label="Move chat to right"]')`);
			assert.ok(await left("chat") < await left("mission"));
			assert.equal(await browser.evaluate(`document.querySelector('${input}').value`), "Unsent");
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
