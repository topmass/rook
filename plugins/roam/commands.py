"""Pi Roam pairing, workspace commands, and the two-way link to Rook."""
import argparse
import getpass
import http.client
import json
from pathlib import Path
import signal
import sys
import threading
import time
from urllib.parse import urlsplit
import uuid

import desk
import relay
import settings

HELP = """relay.py roam setup [URL] [--code CODE] [--label LABEL]   Pair Pi Roam and enable the plugin.
relay.py roam status|board|widget|doc|open|clear           Check the connection or manage the workspace.
relay.py roam-link                                         Sync Pi Roam with Rook."""

KINDS = ("board", "widget", "doc")
ERRORS = (OSError, http.client.HTTPException, ValueError, KeyError, TypeError)


def config_path():
    return desk.config_dir() / "rook/roam.json"


def request(config, path, body=None):
    url = urlsplit(config["url"])
    if url.scheme not in ("http", "https") or not url.hostname or url.username or url.query or url.fragment:
        raise ValueError("Use the Pi Roam server URL, including http:// or https://.")
    connection = http.client.HTTPSConnection if url.scheme == "https" else http.client.HTTPConnection
    client = connection(url.hostname, url.port, timeout=10)
    headers = {"User-Agent": "rook/1", "Content-Type": "application/json"}
    if path != "pair":
        headers["Authorization"] = "Bearer " + config["token"]
    try:
        data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
        client.request("POST" if data is not None else "GET", url.path + "/_pi-roam/rook/" + path, data, headers)
        response = client.getresponse()
        raw = response.read()
        if not 200 <= response.status < 300:
            try:
                reason = json.loads(raw)["error"]
            except (ValueError, TypeError, KeyError):
                reason = response.reason
            raise OSError(f"Pi Roam returned HTTP {response.status}. {reason}")
        return json.loads(raw)
    finally:
        client.close()


def config_file():
    try:
        return json.loads(config_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}


def workspace_url(base_url, info):
    path = info.get("workspace_path")
    if isinstance(path, str) and path.startswith("/"):
        return base_url.rstrip("/") + path
    if info.get("pi") and info.get("workspace"):
        return f"{base_url.rstrip('/')}/w/{info['pi']}/{info['workspace']}"
    return None


def setup(args):
    config = config_file()
    url = (args.url or config.get("url") or input("Pi Roam URL: ")).strip().rstrip("/")
    code = args.code or getpass.getpass("Pi Roam pairing code: ").strip()
    if not config.get("installation_id"):
        config = {"installation_id": str(uuid.uuid4()), "url": url}
        settings.atomic_write_text(config_path(), json.dumps(config))
    installation = config["installation_id"]
    label = args.label or config.get("label") or "Rook"
    pair = request({"url": url}, "pair", {"code": code, "installation_id": installation, "label": label})
    if pair["installation_id"] != installation or not pair["token"]:
        raise ValueError("Pi Roam did not confirm this installation.")
    config = {"url": url, "installation_id": installation, "label": label,
              "token": pair["token"], "workspace": pair["workspace"], "person": pair["person"]}
    health = request(config, "health")
    if not health.get("ok") or any(health[key] != config[key] for key in ("workspace", "person")):
        raise ValueError("Pi Roam could not verify the paired workspace and person.")
    pi_id = pair.get("pi") or health.get("pi")
    ws_path = pair.get("workspace_path") or health.get("workspace_path")
    if pi_id:
        config["pi"] = pi_id
    if ws_path:
        config["workspace_path"] = ws_path
    direct = workspace_url(url, config)
    if direct:
        config["workspace_url"] = direct
    settings.atomic_write_text(config_path(), json.dumps(config, indent=2) + "\n")
    saved, previous = settings.read_settings(strict=True)
    saved["plugins"] = {**saved.get("plugins", {}), "roam": True}
    settings.write_settings(saved, previous, updated={"plugins"})
    print(f"Rook paired with workspace {config['workspace']} at {url}.")
    if direct:
        print(f"Open Rook directly: {direct}")
    print("Restart Rook to start syncing.")


def status(config):
    result = {key: config[key] for key in ("url", "workspace", "person")}
    if config.get("pi"):
        result["pi"] = config["pi"]
    if direct := (config.get("workspace_url") or workspace_url(config["url"], config)):
        result["workspace_url"] = direct
    result["roam_busy_mode"] = settings.roam_busy_mode_in_force(settings.read_settings()[0])[0]
    try:
        health = request(config, "health")
        pi_id = health.get("pi") or result.get("pi")
        direct = workspace_url(config["url"], health) or result.get("workspace_url")
        return {**result, **({"pi": pi_id} if pi_id else {}),
                **({"workspace_url": direct} if direct else {}),
                "ok": health["ok"], "last_ack_seq": health["last_ack_seq"], "connected": health["connected"]}
    except ERRORS as error:
        return {**result, "ok": False, "last_ack_seq": None, "error": str(error)}


def focus(config, kind, id, title=None):
    if kind not in KINDS or not id:
        raise ValueError("Supply a board, widget, or doc and its ID.")
    return set_focus(config, {"kind": kind, "id": id, "title": title or id})


def set_focus(config, target):
    body = {"focused_target": target}
    result = request(config, "focus", body)
    relay.ask_rook("roam", json.dumps({"action": "focus", **body}), wait=1)
    return result


def parser():
    cli = argparse.ArgumentParser(prog="relay.py roam")
    commands = cli.add_subparsers(dest="command", required=True)
    pair = commands.add_parser("setup")
    pair.add_argument("url", nargs="?")
    pair.add_argument("--code")
    pair.add_argument("--label")
    for name in ("status", "clear", "roam_open", "roam_status"):
        commands.add_parser(name)
    show = commands.add_parser("open")
    show.add_argument("kind", choices=KINDS)
    show.add_argument("id")
    show.add_argument("title", nargs="?")
    for kind in KINDS:
        actions = commands.add_parser(kind).add_subparsers(dest="action", required=True)
        verbs = {"board": ("draw", "read", "clear"), "widget": ("write", "edit", "state"),
                 "doc": ("write", "edit", "read")}
        for verb in ("make", "open", *verbs[kind]):
            action = actions.add_parser(verb)
            action.add_argument("title" if verb == "make" else "id")
            if verb == "open":
                action.add_argument("title", nargs="?")
            elif verb in ("make", "write") and kind != "board":
                source = action.add_mutually_exclusive_group(required=verb == "write")
                source.add_argument("--html" if kind == "widget" else "--markdown", dest="text")
                source.add_argument("--file")
            elif verb in ("draw", "edit", "state"):
                source = action.add_mutually_exclusive_group(required=verb != "state")
                source.add_argument("json", nargs="?")
                source.add_argument("--file")
    return cli


def read_file(path):
    return sys.stdin.read() if path == "-" else Path(path).read_bytes().decode("utf-8")


def artifact(config, args):
    kind, action = args.command, args.action
    if action == "open":
        return focus(config, kind, args.id, args.title)
    body = {"title": args.title} if action == "make" else {"id": args.id}
    if action in ("make", "write") and kind != "board":
        text = read_file(args.file) if args.file else args.text
        if text is None:
            text = "<!doctype html>" if kind == "widget" else ""
        body["html" if kind == "widget" else "markdown"] = text
    elif action in ("draw", "edit", "state") and (args.file or args.json is not None):
        raw = read_file(args.file) if args.file else args.json
        if not args.file and (raw == "-" or raw.startswith("@")):
            raw = read_file(raw.removeprefix("@"))
        body[{"draw": "items", "edit": "edits", "state": "ops"}[action]] = json.loads(raw)
    return request(config, f"{kind}/{action}", body)


def roam(argv):
    args = parser().parse_args(argv)
    try:
        if args.command == "setup":
            return setup(args)
        config = config_file()
        if not config.get("token"):
            sys.exit("Pair Rook first with relay.py roam setup URL.")
        if args.command == "status":
            info = status(config)
            print(f"Pi Roam at {info['url']} is " + ("reachable." if info["ok"] else "unreachable."))
            if info.get("workspace_url"):
                print(f"Open directly: {info['workspace_url']}")
            print(f"Workspace {info['workspace']}, person {info['person']}.")
            print(f"last_ack_seq = {info['last_ack_seq']}, roam_busy_mode = {info['roam_busy_mode']}")
            if not info["ok"]:
                sys.exit(info["error"])
            return
        if args.command == "roam_status":
            result = status(config)
        elif args.command == "roam_open":
            data = json.load(sys.stdin)
            result = focus(config, data["kind"], data["id"], data.get("title"))
        elif args.command == "open":
            result = focus(config, args.kind, args.id, args.title)
        elif args.command == "clear":
            result = set_focus(config, None)
        else:
            result = artifact(config, args)
        print(json.dumps(result, ensure_ascii=False))
    except (*ERRORS, EOFError) as error:
        sys.exit(f"Pi Roam could not complete the command. {error}")


def ask(payload):
    body = json.dumps(payload)
    path = None
    try:
        if payload["action"] == "ingest" and len(body.encode()) > 200_000:
            path = desk.runtime_dir().resolve() / f"rook-roam-ingest-{uuid.uuid4()}.json"
            batch = {"installation_id": payload["installation_id"], "events": payload["events"]}
            settings.atomic_write_text(path, json.dumps(batch))
            body = json.dumps({"action": "ingest", "handoff_path": str(path)})
        reply = relay.ask_rook("roam", body, wait=25)
    finally:
        if path:
            path.unlink(missing_ok=True)
    if reply and payload["action"] == "sync" and "handoff_path" in reply:
        path = Path(reply["handoff_path"])
        if (not path.is_absolute() or path.parent.resolve() != desk.runtime_dir().resolve()
                or not path.match("rook-roam-handoff-*.json") or path.is_symlink() or not path.is_file()):
            raise ValueError("Rook returned an invalid sync file.")
        try:
            reply = json.loads(path.read_text(encoding="utf-8"))
        finally:
            path.unlink(missing_ok=True)
    if not reply or reply.get("ok") is not True:
        raise OSError((reply or {}).get("error", "Rook is unavailable."))
    return reply


def poll(config, after):
    page = request(config, f"events?after_seq={after}")
    events = page["events"]
    after = max(after, page["last_ack_seq"])
    if not events:
        return after, False
    for seq, event in enumerate(events, after + 1):
        if event["seq"] != seq or event["installation_id"] != config["installation_id"]:
            raise ValueError("Pi Roam returned events out of order or for a different installation.")
    receipt = ask({"action": "ingest", "installation_id": config["installation_id"], "events": events})
    ack = receipt["ack_seq"]
    if type(ack) is not int or not after < ack <= events[-1]["seq"]:
        raise ValueError("Rook did not confirm a contiguous event sequence.")
    confirmed = request(config, "events/ack", {"ack_seq": ack})
    return confirmed["last_ack_seq"], True


def inbound(config, stop, resend):
    after, delay = 0, 1
    while not stop.is_set():
        try:
            after, active = poll(config, after)
            delay = 1
            if not active:
                stop.wait(1)
        except ERRORS as error:
            print(f"Pi Roam could not receive events. {error}", file=sys.stderr)
            resend.set()
            stop.wait(delay)
            delay = min(15, delay * 2)


def outbound(config, stop, resend):
    cursor = turn_cursor = 0
    last_live = None
    sent_at = 0
    pending = False
    delay = 1
    while not stop.is_set():
        try:
            force = last_live is None or resend.is_set()
            resend.clear()
            timeout = 15.0 if force else max(0, sent_at + (0.25 if pending else 15) - time.monotonic())
            sync = ask({"action": "sync", "installation_id": config["installation_id"],
                        "cursor": 0 if force else cursor, "turn_cursor": turn_cursor, "timeout": timeout})
            if stop.is_set():
                return
            live = sync["live"]
            elapsed = time.monotonic() - sent_at
            pending = live != last_live
            immediate = force or any(live.get(key) != last_live.get(key)
                                     for key in ("state", "card", "busy_mode", "overlay_activity", "theme", "icons", "planet_colors"))
            if immediate or elapsed >= 15 or (pending and elapsed >= 0.25):
                request(config, "live", live)
                last_live, sent_at, pending = live, time.monotonic(), False
            if force or sync["changed"]["snapshot"]:
                snapshot = sync["snapshot"].copy()
                # A fresh Rook has no focus cache. Only an explicit clear should close the owner's item.
                if snapshot.get("focused_target") is None:
                    snapshot.pop("focused_target", None)
                request(config, "snapshot", snapshot)
            for turn in sync["turns"]:
                if stop.is_set():
                    return
                if time.monotonic() - sent_at >= 15:
                    request(config, "live", live)
                    sent_at = time.monotonic()
                request(config, "turn", turn)
                turn_cursor = turn["seq"]
            cursor, turn_cursor = sync["cursor"], sync["turn_cursor"]
            delay = 1
        except ERRORS as error:
            print(f"Pi Roam could not send updates. {error}", file=sys.stderr)
            resend.set()
            stop.wait(delay)
            delay = min(15, delay * 2)


def link(argv):
    config = config_file()
    if not config.get("token"):
        sys.exit("Pair Rook first with relay.py roam setup URL.")
    stop, resend = threading.Event(), threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    sender = threading.Thread(target=outbound, args=(config, stop, resend), daemon=True)
    sender.start()
    try:
        inbound(config, stop, resend)
    finally:
        stop.set()
        sender.join(timeout=1)


COMMANDS = {"roam": roam, "roam-link": link}
