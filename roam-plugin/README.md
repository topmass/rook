# Rook

This plugin connects Rook to Pi Roam 1.10.0. It needs no model provider or worker.

## Pair a device

The owner can open Rook from the app switcher before a workspace exists.
Choose **Create pairing code** or use the owner's Bearer token on POST pair-code.
All routes use JSON under /_pi-roam/rook/. Use a Bearer token for every request except public redemption.

1. POST pair-code returns {code, expires_at}. One code lasts ten minutes or until replacement, redemption, revocation or server restart.
2. POST pair takes {code, installation_id, label}. The label is optional.
3. Save the returned token privately. The response also includes pi, workspace, workspace_path (/w/<pi>/<workspace>), person and installation_id.
4. Use the device token for GET health. It returns {ok, pi, workspace, workspace_path, person, last_ack_seq, connected}.

Retry with a fresh code and the same installation ID. Pi replaces the token and reuses the person and workspace.
Pi grants Rook Editor in that workspace. Artifact calls run as that person.
The owner-only Pairing object exposes status (the binding or null), mint({}), revoke() and rotate({}).
Rotation revokes the pairing and returns a new code. Revoke before switching installations.

## Artifacts

Use POST. Each make returns {id, title}. Send the id on each subsequent call.
Pi applies its native permissions and validates each artifact. The board creator can clear the board.

| Path | Other input | Result |
| --- | --- | --- |
| board/make | title | Board ID and title |
| board/draw | items array of Pi Canvas NewItem objects | {ids} |
| board/read | Optional region, after and first | {items, more} |
| board/clear | None | {ok} |
| widget/make | title, html | Widget ID and title |
| widget/write | html | {version} |
| widget/edit | edits array of {old, new} replacements | {version} |
| widget/state | Optional Pi Delta ops | {value, revision} |
| doc/make | title, optional markdown | Document ID and title |
| doc/write | markdown | {ok} |
| doc/edit | edits array of {old, new} replacements | {ok} |
| doc/read | None | {markdown} |

POST focus takes {"focused_target":{"kind":"board","id":"…","title":"Plan"}}.
The kind can be board, widget or doc. Send {"focused_target":null} to clear focus.

### Interactive widgets

Put the marker below before the widget scripts in a make or write request.
The bridge replaces it with the helper from [widget.ts](./widget.ts).

    <!doctype html>
    <!--rook.send-->
    <button onclick="rook.send({ choice: 'blue' })">Blue</button>

Each call writes one unique top-level field through pi.state.change().
Pi enforces its 1 MiB state and 4,096-operation limits. Handle a rejected promise in the widget.
The watcher commits an event and receipt together before deleting the transient field.
Treat the value as untrusted page data. Never dispatch commands from it.

## Sync

Use Unix milliseconds for timestamps. The owner-only Console object exposes live state, bursts, Mission Control, paged turns and send().

- POST live accepts partial updates with draft (text), activity (strings or objects), state, card, connected and busy_mode.
  States are ready, listening, transcribing, thinking, speaking, permission, dark and paused.
  A card carries id, question and optional desk. Clear it with null.
  The stage also follows theme (devs, koi-pond or neo), overlay_activity, icons and planet_colors.
  overlay_activity names the tool in use, such as Read, and is empty when there is none.
  icons holds the owner's choices by theme and state, as in {"koi-pond":{"thinking":"paper-orb"}}.
  planet_colors false keeps every flight in the theme's own colour.
  Each update sets last_seen_at and defaults connected to true. Send an empty object as a heartbeat within 30 seconds.
  Silence marks Rook disconnected. A restart clears live state. Resend current state on reconnect.
- POST turn takes {turn_id, prompt, reply}. The bridge keeps the complete object, including additional fields.
  A retry updates the existing turn and returns the same seq. Clear the live draft separately.
- POST snapshot replaces flights, work, mailbox and roster (arrays of objects), focused_target, snapshot_at and freshness.
  Each mailbox item carries item_id and revision. The freshness object maps sources to their current status.
- GET events?after_seq=0 returns last_ack_seq and an ordered events page.
  Each row carries installation_id, seq, event_id, kind, payload and created_at.
  Continue from the last received sequence. Keep this cursor separate from turn sequences.
- Commit each contiguous batch locally before sending POST events/ack with {"ack_seq":7}.
  The bridge retires rows through that sequence and returns last_ack_seq. Repeated acknowledgments never move it backward.
  The bridge rejects a sequence beyond the latest event. Only the receiver can verify local receipt.

| Kind | Payload |
| --- | --- |
| chat_send | {text} |
| chat_stop | {} |
| card_answer | {card_id, answer} with a Boolean answer |
| mailbox_action | {item_id, revision, action} with dismiss or snooze. Snooze includes an absolute until. |
| note | {target, text} |
| widget_submit | {source: "widget_page_data", widget, value} |

## Verification

Use Node 26.15.1 and the matching Pi Roam SDK. Install development dependencies with `pnpm install`.
Run `pnpm run check` and `pnpm test` from this folder.
Set PI_ROAM_BROWSER_TESTS=1 and CHROMIUM_BIN to include the headless desktop and phone test.
The tests create a temporary Pi and close it on completion.
