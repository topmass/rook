import {
	and, arr, bool, eq, event, evolveTable, forbidden, gt, int, invalid, json, lte, method, nul, obj, opt, queries, query,
	str, union, uuidv7, Workspace, withTicks, type Ctx, type FacetHost, type PiRoamPrincipal, type Static, type Tx,
} from "@earendil-works/pi-roam/v1";
import { hashToken, makeWorkspace, matchesHash, newToken, Things } from "@earendil-works/pi-roam/v1/server";
import { SignInFlow, SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Binding, Code, Desk, Fields, Focus, Live, Mission, OwnerEvent, Turn, Value } from "./contract.ts";
import { rook } from "./plugin.ts";

const Pair = rook.table("pair", {
	version: 1, columns: { slot: int(), binding: json(Binding, { version: 1 }) }, key: ["slot"],
});
const Turns = rook.table("turns", {
	version: 1,
	columns: { installation_id: str(), turn_id: str(), seq: int(), payload: json(Fields, { version: 1 }) },
	key: ["installation_id", "turn_id"], indexes: { by_seq: ["installation_id", "seq", "turn_id"] },
});
const MissionV1 = obj({
	flights: arr(Fields), work: arr(Fields), mailbox: arr(Fields), roster: arr(Fields),
	focused_target: Focus, snapshot_at: int(), freshness: Fields,
});
const MissionsV1 = rook.table("mission-control", {
	version: 1, columns: { installation_id: str(), data: json(MissionV1, { version: 1 }) }, key: ["installation_id"],
});
const Missions = evolveTable(MissionsV1, t => t.json("data", json(Mission, {
	version: 2,
	migrate: old => ({ ...(old as Static<typeof MissionV1>), prs: [] }),
})));
const Cursors = rook.table("cursors", {
	version: 1, columns: { installation_id: str(), turn: int(), sent: int(), ack: int() }, key: ["installation_id"],
});
const Events = rook.table("events", {
	version: 1,
	columns: {
		installation_id: str(), seq: int(), event_id: str(), kind: str(),
		payload: json(Fields, { version: 1 }), created_at: int(),
	},
	key: ["installation_id", "seq", "event_id"],
});
// An ack can race the widget's cleanup, so receipts must survive outbox retirement.
const Receipts = rook.table("receipts", {
	version: 1, columns: { event_id: str() }, key: ["event_id"],
});

const Scope = obj({ installation_id: str() });
export const Redeem = obj({ code: str(), installation_id: str({ min: 1 }), label: opt(str()) });
export const Bridge = rook.local("bridge", {
	version: 1, params: {},
	members: {
		status: union([Binding, nul()]), live: Live, burst: event(Live),
		mint: method(obj({}), Code), revoke: method(), rotate: method(obj({}), Code),
		pair: method(Redeem, union([obj({ binding: Binding, token: str() }), nul()])),
		turns: queries(Turn, { history: Scope }), missions: queries(Mission, { current: Scope }),
		update: method(Live), turn: method(obj({ turn_id: str(), payload: Fields }), int()),
		snapshot: method(obj({ data: Mission, preserveFocus: bool() })), focus: method(Focus),
		send: method(OwnerEvent),
		submit: method(obj({ widget: str(), key: str(), value: Value })),
		poll: method(int(), obj({ events: arr(Fields), last_ack_seq: int() })),
		ack: method(int(), int()), watermark: method(obj({}), int()),
	},
});

export const emptyMission: Mission = {
	flights: [], work: [], mailbox: [], roster: [], prs: [], focused_target: null, snapshot_at: 0, freshness: {},
};
const offline: Live = {
	draft: "", activity: [], state: "ready", card: null, connected: false, last_seen_at: 0, busy_mode: "steer",
	theme: "devs",
};

async function workspaceFor(person: Binding["person"], ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(Things, {});
	const pi = await things.pi({}, ctx);
	const parent = await ctx.get(Workspace, { workspace: pi });
	const children = await parent.children.watch(ctx);
	const existing = children.value.rows.find(row => row.kind === Desk.name);
	await children.stop();
	const { workspace } = existing ?? await makeWorkspace(things, Desk, {
		workspace: pi, name: "Rook", input: {}, by: { kind: "plugin", plugin: rook.name },
	}, ctx);
	const desk = await ctx.get(Workspace, { workspace });
	await withTicks(desk, "share")!.setRole({ party: { kind: "person", person }, role: "editor" }, ctx);
	return workspace;
}

export function serveBridge(host: FacetHost<PiRoamPrincipal>) {
	host.serve(Bridge, (_, self) => {
		const pair = self.table(Pair);
		const turns = self.table(Turns);
		const missions = self.table(Missions);
		const events = self.table(Events);
		const receipts = self.table(Receipts);
		const cursors = self.table(Cursors);
		const flow = self.get(SignInFlow, {});
		const signIns = self.get(SignIns, {});
		const status = self.derive([self.query(pair, query(Pair), 1)], ([rows]) => rows[0]?.binding ?? null);
		const scope = () => {
			if (!status.value) throw forbidden("Pair Rook first.");
			return { installation_id: status.value.installation_id };
		};
		const cursor = async (tx: Tx) => (await tx.get(cursors, scope())) ?? { ...scope(), turn: 0, sent: 0, ack: 0 };
		const live = self.writable(offline);
		const burst = self.events<Live>();
		let timeout: ReturnType<typeof setTimeout> | undefined;
		self.open(async () => null, () => clearTimeout(timeout));

		let pending: { hash: string; expires_at: number } | undefined;
		let pairing = false;
		const mint = async () => {
			if (pairing) throw forbidden("Pairing is in progress.");
			const code = newToken(16);
			const expires_at = Date.now() + 10 * 60_000;
			pending = { hash: hashToken(code), expires_at };
			return { code, expires_at };
		};
		const revoke = async (ctx: Ctx<PiRoamPrincipal>) => {
			if (pairing) throw forbidden("Pairing is in progress.");
			pending = undefined;
			const current = status.value;
			if (!current) return null;
			pairing = true;
			try {
				await flow.revokeIdentity({ provider: "rook", subject: current.installation_id }, ctx);
				await self.tx(tx => tx.delete(pair, { slot: 1 }), ctx);
				clearTimeout(timeout);
				live.set(offline);
				return null;
			} finally {
				pairing = false;
			}
		};
		const enqueue = (kind: OwnerEvent["kind"] | "widget_submit", payload: Static<typeof Fields>,
			ctx: Ctx, event_id = uuidv7()) => self.tx(async tx => {
			if (kind === "widget_submit") {
				if (await tx.get(receipts, { event_id })) return null;
				tx.put(receipts, { event_id });
			}
			const current = await cursor(tx);
			const seq = current.sent + 1;
			tx.put(cursors, { ...current, sent: seq });
			tx.put(events, { installation_id: current.installation_id, seq, event_id, kind, payload, created_at: Date.now() });
			return null;
		}, ctx);

		return {
			status, mint, revoke, rotate: async (_, ctx) => { await revoke(ctx); return mint(); },
			pair: async ({ code, installation_id, label }, ctx) => {
				if (pairing || !pending || pending.expires_at <= Date.now() || !matchesHash(code, pending.hash)) return null;
				if (status.value && status.value.installation_id !== installation_id) return null;
				pending = undefined;
				pairing = true;
				try {
					const identity = { provider: "rook", subject: installation_id };
					await flow.revokeIdentity(identity, ctx);
					const result = await flow.complete({
						...identity, name: "Rook", makes: "person", kind: "device", label: label ?? "Rook",
					}, ctx);
					if (result.kind !== "signed-in") return null;
					try {
						const workspace = await workspaceFor(result.person, ctx);
						const binding = { installation_id, person: result.person, workspace };
						await self.tx(tx => tx.put(pair, { slot: 1, binding }), ctx);
						return { binding, token: result.issued.token };
					} catch (error) {
						await signIns.revoke({ person: result.person, signIn: result.issued.signIn }, ctx);
						throw error;
					}
				} finally {
					pairing = false;
				}
			},
			live: self.derive([live], ([value]) => value), burst,
			update: async value => {
				clearTimeout(timeout);
				live.set(value);
				burst.emit(value);
				if (value.connected) timeout = setTimeout(() => live.set({ ...value, connected: false }), 30_000);
				return null;
			},
			turns: self.queries(turns, { map: row => row }, {
				history: ({ installation_id }: { installation_id: string }) => query(Turns)
					.where(r => eq(r.installation_id, installation_id))
					.orderBy(r => r.seq, "desc").orderBy(r => r.turn_id, "desc"),
			}),
			turn: ({ turn_id, payload }, ctx) => self.tx(async tx => {
				const key = { ...scope(), turn_id };
				const previous = await tx.get(turns, key);
				const current = await cursor(tx);
				const seq = previous?.seq ?? current.turn + 1;
				if (!previous) tx.put(cursors, { ...current, turn: seq });
				tx.put(turns, { ...key, seq, payload });
				return seq;
			}, ctx),
			missions: self.queries(missions, { map: row => row.data }, {
				current: ({ installation_id }: { installation_id: string }) =>
					query(Missions).where(r => eq(r.installation_id, installation_id)),
			}),
			snapshot: ({ data, preserveFocus }, ctx) => self.tx(async tx => {
				const key = scope();
				const focused_target = preserveFocus
					? (await tx.get(missions, key))?.data.focused_target ?? null : data.focused_target;
				tx.put(missions, { ...key, data: { ...data, focused_target } });
				return null;
			}, ctx),
			focus: (focused_target, ctx) => self.tx(async tx => {
				const data = (await tx.get(missions, scope()))?.data ?? emptyMission;
				tx.put(missions, { ...scope(), data: { ...data, focused_target } });
				return null;
			}, ctx),
			send: ({ kind, payload }, ctx) => enqueue(kind, payload, ctx),
			submit: ({ widget, key, value }, ctx) => enqueue("widget_submit",
				{ source: "widget_page_data", widget, value }, ctx, widget + ":" + key),
			watermark: async (_, ctx) => (await cursors.get(scope(), ctx))?.ack ?? 0,
			poll: async (after, ctx) => {
				const { installation_id } = scope();
				const rows = query(Events).where(r => and(eq(r.installation_id, installation_id), gt(r.seq, after)))
					.orderBy(r => r.seq, "asc").orderBy(r => r.event_id, "asc");
				const page = await events.page(rows, 100, ctx);
				return { events: page.items, last_ack_seq: (await cursors.get({ installation_id }, ctx))?.ack ?? 0 };
			},
			ack: (seq, ctx) => self.tx(async tx => {
				const current = await cursor(tx);
				if (seq > current.sent) throw invalid("args", "The ack exceeds the outbox sequence.");
				if (seq <= current.ack) return current.ack;
				tx.deleteWhere(events, r => and(eq(r.installation_id, current.installation_id), lte(r.seq, seq)));
				tx.put(cursors, { ...current, ack: seq });
				return seq;
			}, ctx),
		};
	}, { untraced: true });
}
