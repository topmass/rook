import {
	contribute, defineFacet, ThingId, ThingsList, WorkspaceId, type Reference,
} from "@earendil-works/pi-roam/v1";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { admitOwner, Http, ServerRuntime, workspaceServer } from "@earendil-works/pi-roam/v1/server";
import { Console, Desk, Pairing } from "./contract.ts";
import { rook, RookApp } from "./plugin.ts";
import { routes } from "./routes.ts";
import { Bridge, emptyMission, serveBridge } from "./store.ts";
import { SEND_PREFIX } from "./widget.ts";

const WatchDesk = rook.local("watch-desk", { version: 1, params: { workspace: WorkspaceId }, members: {} });
const WatchWidget = rook.local("watch-widget", {
	version: 1, params: { workspace: WorkspaceId, thing: ThingId }, members: {},
});

export default defineFacet(host => {
	workspaceServer(host, Desk, {
		making: async () => ({ private: false, showsThings: false, opensWith: { kind: "app", app: RookApp } }),
	});
	serveBridge(host);
	host.serve(Pairing, (_, _principal, _admitted, self) => {
		const bridge = self.get(Bridge, {});
		return {
			status: bridge.status, mint: (_, ctx) => bridge.mint({}, ctx),
			revoke: ctx => bridge.revoke(ctx), rotate: (_, ctx) => bridge.rotate({}, ctx),
		};
	}, { admit: admitOwner, untraced: true });
	host.serve(Console, (_, _principal, _admitted, self) => {
		const bridge = self.get(Bridge, {});
		const scope = self.derive([bridge.status], ([pair]) => ({ installation_id: pair?.installation_id ?? "" }));
		const turns = self.list("turns", [[bridge.turns.history, scope]], { first: 50 });
		const mission = self.liveQuery(bridge.missions.current, scope, { first: 1 });
		return {
			turns: turns.value, more: ctx => turns.more(ctx),
			mission: self.derive([mission], ([value]) => value.rows[0] ?? emptyMission),
			live: bridge.live, burst: bridge.burst, send: (action, ctx) => bridge.send(action, ctx),
		};
	}, { admit: admitOwner });

	host.serve(WatchWidget, ({ workspace, thing }, self) => {
		const widget = self.get(WidgetKind.contract, { workspace, thing });
		self.on(widget.widgetState!, async ({ value }, ctx) => {
			for (const [key, data] of Object.entries(value.value)) {
				if (!key.startsWith(SEND_PREFIX) || key === SEND_PREFIX) continue;
				const bridge = await ctx.get(Bridge, {});
				if (bridge.status.value?.workspace !== workspace) return;
				await bridge.submit({ widget: thing, key, value: data }, ctx);
				await widget.changeState!({ ops: [["d", [key]]] }, ctx);
			}
		});
		return {};
	});
	host.serve(WatchDesk, ({ workspace }, self) => {
		const runtime = self.registry(ServerRuntime);
		const widgets = self.get(ThingsList, { workspace, kind: WidgetKind.name, from: "" });
		const held = new Map<ThingId, Reference<typeof WatchWidget>>();
		self.on(widgets.list, ({ value }, ctx) => {
			const here = new Set(value.rows.filter(row => row.from === null && row.available).map(row => row.thing));
			for (const [thing, ref] of held) {
				if (!here.has(thing)) {
					ref.release();
					held.delete(thing);
				}
			}
			for (const thing of here) {
				if (!held.has(thing)) held.set(thing, runtime.value.host.hold(WatchWidget, { workspace, thing }, ctx));
			}
		});
		self.open(async () => null, () => { for (const ref of held.values()) ref.release(); });
		return {};
	});
	contribute(host, rook.id("routes"), self => {
		const bridge = self.get(Bridge, {});
		const runtime = self.registry(ServerRuntime);
		let desk: Reference<typeof WatchDesk> | undefined;
		self.on(bridge.status, ({ value }, ctx) => {
			desk?.release();
			desk = value ? runtime.value.host.hold(WatchDesk, { workspace: value.workspace }, ctx) : undefined;
		});
		self.open(async () => null, () => desk?.release());
		const handler = routes(bridge);
		self.contribute(Http, { routes: {
			"POST /_pi-roam/rook/pair": { public: true, handler },
			"POST /_pi-roam/rook/*": handler,
			"GET /_pi-roam/rook/*": handler,
		} });
		return {};
	});
});
