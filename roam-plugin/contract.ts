import {
	arr, bool, int, listOf, map, method, nul, obj, oneOf, opt, PersonId, Server, str,
	ThingId, union, unknown, WorkspaceId, type JsonValue, type Schema, type Static,
} from "@earendil-works/pi-roam/v1";
import { rook } from "./plugin.ts";

export const Desk = rook.workspace("desk", { leaf: false, showsThings: false, input: obj({}) });
export const Value = unknown() as Schema<JsonValue>;
export const Fields = map(Value);
export const Binding = obj({ installation_id: str(), workspace: WorkspaceId, person: PersonId });
export type Binding = Static<typeof Binding>;
export const Code = obj({ code: str(), expires_at: int() });

export const Pairing = rook.remote("pairing", {
	version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
	state: { status: union([Binding, nul()]) },
	methods: { mint: method(obj({}), Code), revoke: method(), rotate: method(obj({}), Code) },
});

export const Target = obj({ kind: oneOf("board", "widget", "doc"), id: ThingId, title: str() });
export const Focus = union([Target, nul()]);
export const Live = obj({
	draft: str(), activity: arr(union([str(), Fields])),
	state: oneOf("ready", "listening", "transcribing", "thinking", "speaking", "permission", "dark", "paused"),
	card: union([Fields, nul()]), connected: bool(), last_seen_at: int(), busy_mode: str(),
	theme: opt(str()), overlay_activity: opt(str()), icons: opt(Fields), planet_colors: opt(bool()),
});
export type Live = Static<typeof Live>;
export type MissionPr = Static<typeof Fields> & {
	created_at?: string;
	updated_at?: string;
};
export const Mission = obj({
	flights: arr(Fields), work: arr(Fields), mailbox: arr(Fields), roster: arr(Fields),
	prs: opt(arr(Fields)),
	focused_target: Focus, snapshot_at: int(), freshness: Fields,
});
export type Mission = Static<typeof Mission>;
export const Turn = obj({ installation_id: str(), turn_id: str(), seq: int(), payload: Fields });
export const OwnerEvent = union([
	obj({ kind: oneOf("chat_send"), payload: obj({ text: str({ min: 1 }) }) }),
	obj({ kind: oneOf("chat_stop"), payload: obj({}) }),
	obj({ kind: oneOf("card_answer"), payload: obj({ card_id: union([str(), int()]), answer: bool() }) }),
	obj({ kind: oneOf("mailbox_action"), payload: obj({
		item_id: union([str(), int()]), revision: union([str(), int()]),
		action: oneOf("dismiss", "snooze"), until: opt(int()),
	}) }),
	obj({ kind: oneOf("note"), payload: obj({ target: Target, text: str({ min: 1 }) }) }),
]);
export type OwnerEvent = Static<typeof OwnerEvent>;

export const Console = rook.remote("console", {
	version: 1, params: {}, hostAddress: () => Server(), admission: obj({}),
	state: { live: Live, mission: Mission, turns: listOf(Turn) },
	events: { burst: Live },
	methods: { more: method(), send: method(OwnerEvent) },
});
