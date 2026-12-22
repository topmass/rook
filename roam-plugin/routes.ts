import {
	arr, checkValue, forbidden, int, invalid, isChordError, obj, opt, str, ThingId, ThingPlace, Workspace, withTicks,
	type Ctx, type JsonValue, type PiRoamPrincipal, type Reference, type Schema, type Static, type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { BoardKind, NewItem, Rect } from "@earendil-works/pi-roam/v1/canvas";
import { StateOps, WidgetEdits, WidgetHtml, WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { DocumentEdits, DocumentKind, DocumentMarkdown } from "@earendil-works/pi-roam/v1/markdown-documents";
import { callerKey, OwnerAccess, Things, type HttpRoute } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Fields, Focus, Live, Mission } from "./contract.ts";
import { type Bridge, Redeem } from "./store.ts";
import { widgetHelper } from "./widget.ts";

function read<S extends Schema>(schema: S, value: unknown): Static<S> {
	const error = checkValue(schema, value);
	if (error) throw invalid("args", error);
	return value as Static<S>;
}

const nonempty = str({ min: 1 });
const sequence = int({ min: 0 });
const drawItems = arr(NewItem);
const region = obj({ region: opt(Rect), after: opt(int()), first: opt(int()) });
const response = (value: JsonValue, status = 200) => ({ kind: "json" as const, value, status });

function granted<T>(member: T | undefined): T {
	if (!member) throw forbidden("Pi did not grant this operation.");
	return member;
}

export function routes(bridge: Reference<typeof Bridge>): HttpRoute {
	const handle = dispatch(bridge);
	return async (request, ctx) => {
		try {
			return await handle(request, ctx);
		} catch (error) {
			if (isChordError(error, "invalid")) return response({ error: error.message }, 400);
			if (isChordError(error, "gone")) return response({ error: "Artifact unavailable." }, 404);
			throw error;
		}
	};
}

async function workspaceLink(workspace: WorkspaceId, ctx: Ctx) {
	const pi = await (await ctx.get(Things, {})).pi({}, ctx);
	return { pi, workspace_path: `/w/${pi}/${workspace}` };
}

function dispatch(bridge: Reference<typeof Bridge>): HttpRoute {
	return async (request, ctx) => {
		const path = request.path.slice("/_pi-roam/rook/".length);
		const denied = response({ error: "Access denied." }, 403);
		if (request.method === "POST" && path === "pair") {
			const result = await bridge.pair(read(Redeem, await request.json()), ctx);
			return result
				? response({ ...result.binding, ...(await workspaceLink(result.binding.workspace, ctx)), token: result.token })
				: denied;
		}
		const header = request.headers.get("authorization");
		if (!header?.toLowerCase().startsWith("bearer ")) return denied;
		const caller = await (await ctx.get(SignIns, {})).verify(header.slice(7), ctx);
		const principal = ctx.principal as PiRoamPrincipal;
		if (caller?.kind !== "person" || principal.kind !== "person" || caller.person !== principal.person) return denied;
		if (request.method === "POST" && path === "pair-code") {
			const access = await ctx.get(OwnerAccess, { callerKey: callerKey(caller) });
			return access.owner.value ? response(await bridge.mint({}, ctx)) : denied;
		}
		const pair = bridge.status.value;
		if (!pair || pair.person !== caller.person) return denied;
		const { workspace, person } = pair;
		if (request.method === "GET") {
			if (path === "health") return response({
				ok: true, ...(await workspaceLink(workspace, ctx)), workspace, person,
				last_ack_seq: await bridge.watermark({}, ctx), connected: bridge.live.value.connected,
			});
			if (path === "events") {
				const after = read(sequence, Number(request.query.get("after_seq") ?? 0));
				return response(await bridge.poll(after, ctx));
			}
			return response({ error: "Unknown route." }, 404);
		}
		const body = read(Fields, await request.json(Number.MAX_SAFE_INTEGER));
		if (bridge.status.value?.person !== person) return denied;
		return response(await post(bridge, workspace, path, body, ctx));
	};
}

async function checkPlace(workspace: WorkspaceId, thing: ThingId, ctx: Ctx) {
	if ((await ctx.get(ThingPlace, { thing })).workspace.value !== workspace) throw invalid("args", "Wrong workspace.");
}

async function post(bridge: Reference<typeof Bridge>, workspace: WorkspaceId,
	path: string, body: Static<typeof Fields>, ctx: Ctx): Promise<JsonValue> {
	const html = () => read(WidgetHtml, body.html).replace("<!--rook.send-->", () => widgetHelper);
	switch (path) {
		case "events/ack":
			return { last_ack_seq: await bridge.ack(read(sequence, body.ack_seq), ctx) };
		case "live":
			await bridge.update(read(Live, { ...bridge.live.value, connected: true, ...body, last_seen_at: Date.now() }), ctx);
			return { ok: true };
		case "turn":
			return { seq: await bridge.turn({ turn_id: read(nonempty, body.turn_id), payload: body }, ctx) };
		case "snapshot": {
			const snapshot = read(Mission, { focused_target: null, prs: [], ...body });
			for (const item of snapshot.mailbox) {
				if (!["string", "number"].includes(typeof item.item_id) ||
					!["string", "number"].includes(typeof item.revision)) throw invalid("args", "Invalid mailbox revision.");
			}
			if (snapshot.focused_target) await checkPlace(workspace, snapshot.focused_target.id, ctx);
			await bridge.snapshot({ data: snapshot, preserveFocus: !Object.hasOwn(body, "focused_target") }, ctx);
			return { ok: true };
		}
		case "focus": {
			const target = read(Focus, body.focused_target);
			if (target) await checkPlace(workspace, target.id, ctx);
			await bridge.focus(target, ctx);
			return { ok: true };
		}
	}
	if (path.endsWith("/make")) {
		const name = read(nonempty, body.title);
		const place = withTicks(await ctx.get(Workspace, { workspace }), "make");
		if (!place) throw forbidden("The workspace does not permit creation.");
		const make = async (kind: typeof BoardKind.name, input: JsonValue) => {
			const { thing } = await place.makeThing({ kind, name, input }, ctx);
			return { id: thing, title: name };
		};
		switch (path) {
			case "board/make": return make(BoardKind.name, {});
			case "widget/make": return make(WidgetKind.name, { html: html() });
			case "doc/make": return make(DocumentKind.name, { markdown: read(DocumentMarkdown, body.markdown ?? "") });
		}
	}
	const thing = read(ThingId, body.id);
	await checkPlace(workspace, thing, ctx);
	const at = { workspace, thing };
	switch (path) {
		case "board/draw": {
			const board = await ctx.get(BoardKind.contract, at);
			return { ids: await granted(board.add)({ items: read(drawItems, body.items) }, ctx) };
		}
		case "board/read": {
			const { id: _, ...args } = body;
			const board = await ctx.get(BoardKind.contract, at);
			return granted(board.readItems)(read(region, args), ctx);
		}
		case "board/clear":
			await granted((await ctx.get(BoardKind.contract, at)).clear)(ctx);
			return { ok: true };
		case "widget/write":
			return { version: await granted((await ctx.get(WidgetKind.contract, at)).writeVersion)({ html: html() }, ctx) };
		case "widget/edit":
			return { version: await granted((await ctx.get(WidgetKind.contract, at)).edit)({ edits: read(WidgetEdits, body.edits) }, ctx) };
		case "widget/state": {
			const widget = await ctx.get(WidgetKind.contract, at);
			if (body.ops !== undefined) await granted(widget.changeState)({ ops: read(StateOps, body.ops) }, ctx);
			return granted(widget.widgetState).value;
		}
		case "doc/read": return granted((await ctx.get(DocumentKind.contract, at)).readText)({}, ctx);
		case "doc/write":
			await granted((await ctx.get(DocumentKind.contract, at)).writeText)({ markdown: read(DocumentMarkdown, body.markdown) }, ctx);
			return { ok: true };
		case "doc/edit":
			await granted((await ctx.get(DocumentKind.contract, at)).edit)({ edits: read(DocumentEdits, body.edits) }, ctx);
			return { ok: true };
		default: throw invalid("args", "Unknown route.");
	}
}
