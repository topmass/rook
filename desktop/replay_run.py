"""Compile and play one in-memory replay. Only the executor handles server credentials."""

import asyncio
import contextlib
from copy import deepcopy
import http.client
import json
import os
from pathlib import Path
import re
import socket
import sys
import time
from urllib.parse import urlsplit

import desk


def _config(path):
    try:
        data = json.loads(path.read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def resolve_mcp_servers(rook_servers, plugin_servers, *, cwd=None):
    """Return private launch data. Local project settings override shared and user definitions."""
    root = Path(cwd or Path.cwd()).resolve()
    home = Path.home()
    user = _config(home / ".claude.json")
    projects = user.get("projects")
    local = projects.get(str(root)) if isinstance(projects, dict) else None
    servers = {}
    for source in (_config(home / ".claude/settings.json"), user, _config(root / ".mcp.json"), local):
        if isinstance(source, dict) and isinstance(source.get("mcpServers"), dict):
            servers.update(source["mcpServers"])
    if isinstance(local, dict):
        for name in local.get("disabledMcpServers", []):
            servers.pop(name, None)
    servers.update(rook_servers)
    servers.update(plugin_servers)
    resolved = {}
    for name, spec in servers.items():
        info = {"kind": "unresolved"}
        if name == "t3":
            info = {"kind": "t3"}
        elif isinstance(spec, dict) and not spec.get("disabled"):
            if "oauth" in spec or spec.get("type") == "oauth" or spec.get("headersHelper"):
                info = {"kind": "oauth_unsupported"}
            elif isinstance(spec.get("command"), str) and spec["command"]:
                info = {"kind": "stdio", "command": spec["command"], "args": spec.get("args", []),
                        "env": spec.get("env", {}), "cwd": str(root / (spec.get("cwd") or "."))}
            elif str(spec.get("url", "")).startswith(("http://", "https://")):
                info = {"kind": "http", "url": spec["url"], "headers": spec.get("headers", {})}
        resolved[name] = info
    return resolved


def _mcp(name):
    prefix, sep, rest = name.partition("__")
    server, _, tool = rest.partition("__")
    if prefix == "mcp" and sep and server and tool:
        return server, tool
    return None, None


def _kind(servers, name):
    spec = (servers or {}).get(name)
    kind = spec.get("kind") if isinstance(spec, dict) else spec
    return kind if kind in ("stdio", "http", "t3", "oauth_unsupported") else "unresolved"


def _index(tape):
    calls, speech, visuals, timeline = {}, {}, {}, []
    for call in tape.get("calls", []):
        seq = call["call_seq"]
        if type(seq) is not int or seq < 1 or seq in calls:
            raise ValueError("The tape contains an invalid or repeated call number.")
        calls[seq] = call
    for at, kind, value in tape["events"]:
        if kind == "say":
            index, key = speech, "say"
        elif kind in ("diagram", "slide", "media", "render"):
            index, key = visuals, "visual"
        else:
            continue
        number = len(index) + 1
        index[number] = (kind, value)
        timeline.append({key: number, "at": at, "kind": kind, "value": value})
    return calls, speech, visuals, timeline


def format_trace(tape, *, mcp_status=None):
    """Keep call markers on their call even when several calls overlap. Never serialize launch configs."""
    calls, _, _, timeline = _index(tape)
    rows = []
    for seq in sorted(calls):
        call = calls[seq]
        row = {key: call[key] for key in ("call_seq", "name", "input", "result", "cwd", "status", "at", "done",
                                          "markers") if key in call}
        server, _ = _mcp(call["name"])
        if server:
            row["server_status"] = _kind(mcp_status, server)
        rows.append(row)
    trace = redact({"calls": rows, "timeline": timeline}, mcp_status)
    return json.dumps(trace, ensure_ascii=False, default=str)


def redact(value, servers):
    """Remove echoed credentials from a recorded value before it enters the tape or prompt."""
    secrets = set()
    for spec in (servers or {}).values():
        if not isinstance(spec, dict):
            continue
        for header in spec.get("headers", {}).values():
            secrets.add(header)
            if header.lower().startswith(("bearer ", "basic ")):
                secrets.add(header.split(" ", 1)[1])
        secrets.update(secret for key, secret in spec.get("env", {}).items()
                       if re.search("key|token|auth|password|secret|credential", key, re.I))
    secrets = sorted(filter(None, secrets), key=len, reverse=True)

    def clean(item):
        if isinstance(item, dict):
            return {key: clean(val) for key, val in item.items()}
        if isinstance(item, (list, tuple)):
            return type(item)(clean(val) for val in item)
        if isinstance(item, str):
            for secret in secrets:
                item = item.replace(secret, "[redacted]")
        return item

    return clean(value) if secrets else value


def _parts(path):
    if not isinstance(path, str) or not re.fullmatch(r"[^.\[\]]+(?:\.[^.\[\]]+|\[\d+\])*", path):
        raise ValueError("A binding needs a field path.")
    return re.sub(r"\[(\d+)\]", r".\1", path).split(".")


def _field(data, path):
    for part in _parts(path):
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except ValueError:
                pass  # A literal string has no child fields.
        if isinstance(data, list) and part.isdecimal() and int(part) < len(data):
            data = data[int(part)]
        elif isinstance(data, dict) and part in data:
            data = data[part]
        else:
            raise ValueError(f"The live result has no field {path}.")
    return data


def _target(data, path):
    for part in _parts(path):
        parent = data
        if isinstance(parent, list) and part.isdecimal() and int(part) < len(parent):
            part = int(part)
        elif not isinstance(parent, dict) or part not in parent:
            raise ValueError(f"The recorded input has no field {path}.")
        data = parent[part]
    return parent, part


def resolve_bindings(base_input, bindings, live_results):
    result = deepcopy(base_input)
    for target, ref in bindings.items():
        parent, key = _target(result, target)
        source = ref["from_call"]
        if source not in live_results:
            raise ValueError(f"Call {source} has no live result.")
        value = _field(live_results[source], ref["path"])
        if value is None or isinstance(value, (dict, list)):
            raise ValueError(f"Call {source} returned no individual value at {ref['path']}.")
        parent[key] = value
    return result


def _unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("The replay contains duplicate JSON keys.")
    return obj


def _check_live(call, servers):
    server, _ = _mcp(call["name"])
    if call["name"] == "Bash":
        if not isinstance(call["input"].get("command"), str):
            raise ValueError("The recorded Bash command is missing.")
    elif not server or server == "render" or _kind(servers, server) not in ("stdio", "http", "t3"):
        raise ValueError(f"{call['name']} can only show its icon. The tool is unavailable for live replay.")


def parse_and_validate(raw_text, tape, *, resolver=None):
    """Validate references before starting any process. resolver is the private server map or its kinds."""
    text = raw_text.strip()
    fence = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", text, re.S)
    script = json.loads(fence.group(1) if fence else text, object_pairs_hook=_unique)
    if (not isinstance(script, dict) or set(script) != {"ready", "steps"} or not isinstance(script["ready"], str)
            or not script["ready"].strip() or not isinstance(script["steps"], list)):
        raise ValueError("The replay needs a ready line and a list of steps.")
    calls, speech, visuals, _ = _index(tape)
    seen, live = set(), set()
    for step in script["steps"]:
        if not isinstance(step, dict):
            raise ValueError("Each step must be an object.")
        if "call" not in step:
            key, index = ("say", speech) if "say" in step else ("visual", visuals)
            after = step.get("after_success", [])
            if (set(step) - {key, "after_success"} or type(step.get(key)) is not int or step[key] not in index
                    or not isinstance(after, list) or any(type(i) is not int or i not in live for i in after)):
                raise ValueError(f"Invalid {key} number or success dependency.")
            continue
        seq, mode, bindings = step["call"], step.get("mode"), step.get("bind", {})
        if (set(step) - {"call", "mode", "beat", "bind"} or type(seq) is not int or seq not in calls
                or seq in seen or mode not in ("live", "show") or type(step.get("beat", False)) is not bool
                or not isinstance(bindings, dict)):
            raise ValueError("Invalid or repeated replay call.")
        seen.add(seq)
        call = calls[seq]
        server, _ = _mcp(call["name"])
        if bindings and (mode != "live" or not server):
            raise ValueError("Only live MCP arguments can use bindings.")
        if mode == "show":
            continue
        _check_live(call, resolver)
        targets = set()
        for target, ref in bindings.items():
            if (not isinstance(ref, dict) or set(ref) != {"from_call", "path"}
                    or type(ref["from_call"]) is not int or ref["from_call"] not in live):
                raise ValueError("A binding needs an earlier live call.")
            _parts(ref["path"])
            parent, key = _target(call["input"], target)
            if isinstance(parent[key], (dict, list)) or (id(parent), key) in targets:
                raise ValueError("Bind each individual input field only once.")
            targets.add((id(parent), key))
        live.add(seq)
    return script


@contextlib.asynccontextmanager
async def _cancel_on(event):
    task = asyncio.current_task()

    async def watch():
        await event.wait()
        task.cancel()

    if event is not None and event.is_set():
        raise asyncio.CancelledError
    watcher = asyncio.create_task(watch()) if event is not None else None
    try:
        yield
    finally:
        if watcher:
            watcher.cancel()
            await asyncio.gather(watcher, return_exceptions=True)


async def _terminate(proc):
    """The leader can exit before its children. Signal the whole group in both phases."""
    with contextlib.suppress(ProcessLookupError):
        desk.kill_tree(proc)
    try:
        async with asyncio.timeout(0.5):
            await proc.wait()
            while desk.group_alive(proc.pid):
                await asyncio.sleep(0.02)
    except TimeoutError:
        with contextlib.suppress(ProcessLookupError):
            desk.kill_tree(proc, force=True)
        # A detached child may still hold a server pipe open after the group exits.
        proc._transport.close()
        await proc.wait()


@contextlib.contextmanager
def _capture():
    """Drain one Bash pipe until the shell exits, even if a background app inherits the writer."""
    loop = asyncio.get_running_loop()
    read, write = os.pipe()
    data = bytearray()

    def drain():
        with contextlib.suppress(BlockingIOError):
            data.extend(os.read(read, 65536))

    try:
        os.set_blocking(read, False)
        loop.add_reader(read, drain)
        yield write, data
        with contextlib.suppress(BlockingIOError):
            while chunk := os.read(read, 65536):
                data.extend(chunk)
    finally:
        loop.remove_reader(read)
        os.close(read)
        os.close(write)


async def run_bash(command, *, cwd=None, env=None, timeout=None, cancel_event=None, on_proc=None):
    """Return both complete streams. Claude records milliseconds. Short timeouts can already be seconds."""
    seconds = timeout / 1000 if timeout is not None and timeout > 600 else timeout
    async with _cancel_on(cancel_event):
        with _capture() as (out, stdout), _capture() as (err, stderr):
            proc = await asyncio.create_subprocess_exec(
                "bash", "-c", command, cwd=cwd, env=env, stdin=asyncio.subprocess.DEVNULL,
                stdout=out, stderr=err, **desk.subprocess_kwargs(new_group=True))
            try:
                if on_proc:
                    on_proc(proc)
                await asyncio.wait_for(proc.wait(), timeout=seconds)
            except BaseException:
                await _terminate(proc)
                raise
        if proc.returncode:
            raise RuntimeError(f"Bash exited with status {proc.returncode}.")
        return {"stdout": stdout.decode(errors="replace"), "stderr": stderr.decode(errors="replace"),
                "returncode": proc.returncode}


async def _together(*jobs):
    tasks = [asyncio.create_task(job) for job in jobs]
    try:
        await asyncio.gather(*tasks)
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def _drain(stream):
    while await stream.read(65536):
        pass


async def _messages(stream):
    """A JSON line may be larger than asyncio's readline buffer."""
    pending = bytearray()
    while chunk := await stream.read(65536):
        *lines, tail = chunk.split(b"\n")
        for line in lines:
            pending.extend(line)
            if pending.strip():
                yield json.loads(pending)
            pending.clear()
        pending.extend(tail)


def _matches(reply, request):
    return (isinstance(reply, dict) and reply.get("jsonrpc") == "2.0" and "method" not in reply
            and type(reply.get("id")) is int and reply["id"] == request["id"])


def _sse(response, request):
    data = []
    for line in response:
        if line.startswith(b"data:"):
            data.append(line[5:].strip())
        elif not line.strip() and data:
            reply = json.loads(b"\n".join(data))
            if _matches(reply, request):
                return reply
            data.clear()
    raise ValueError("The MCP stream ended without a reply.")


class _Connection:
    """One serial JSON-RPC stream or HTTP session. Never retry an uncertain tool call."""

    def __init__(self, spec):
        self.spec = spec
        self.proc = self.drain = self.http_socket = None
        self.headers = dict(spec.get("headers", {}))
        self.next_id = 0
        self.lock = asyncio.Lock()
        self.ready = False
        self.closed = False

    async def start(self, timeout):
        if self.ready:
            return
        if self.proc is not None:
            raise RuntimeError("The MCP server did not initialize.")
        if self.spec["kind"] == "stdio":
            self.proc = await asyncio.create_subprocess_exec(
                self.spec["command"], *self.spec.get("args", []), cwd=self.spec.get("cwd"),
                env={**os.environ, **self.spec.get("env", {})}, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, **desk.subprocess_kwargs(new_group=True))
            self.drain = asyncio.create_task(_drain(self.proc.stderr))
            self.messages = _messages(self.proc.stdout)
        result = await self.rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                                               "clientInfo": {"name": "rook", "version": "1"}}, timeout)
        if "protocolVersion" in result:
            self.headers["MCP-Protocol-Version"] = result["protocolVersion"]
        await self.rpc("notifications/initialized", {}, timeout, notify=True)
        self.ready = True

    def _post(self, request, timeout):
        url = urlsplit(self.spec["url"])
        transport = {"http": http.client.HTTPConnection, "https": http.client.HTTPSConnection}[url.scheme]
        conn = transport(url.hostname, url.port, timeout=timeout)
        headers = {**self.headers, "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
                   "User-Agent": "rook/1"}
        try:
            conn.connect()
            self.http_socket = conn.sock
            if self.closed:  # Stop can arrive during DNS or the TLS handshake.
                return
            conn.request("POST", (url.path or "/") + ("?" + url.query if url.query else ""),
                         json.dumps(request).encode(), headers)
            with conn.getresponse() as response:
                if not 200 <= response.status < 300:
                    raise RuntimeError(f"The MCP server returned HTTP {response.status}.")
                if session := response.getheader("Mcp-Session-Id"):
                    self.headers["Mcp-Session-Id"] = session
                if "id" not in request:
                    return
                if response.headers.get_content_type() == "text/event-stream":
                    return _sse(response, request)
                return json.loads(response.read())
        finally:
            conn.close()
            self.http_socket = None

    async def rpc(self, method, params, timeout, notify=False):
        request = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notify:
            self.next_id += 1
            request["id"] = self.next_id
        if self.proc:
            self.proc.stdin.write(json.dumps(request).encode() + b"\n")
            await self.proc.stdin.drain()
            if notify:
                return
            async for reply in self.messages:
                if _matches(reply, request):
                    break
            else:
                raise RuntimeError("The MCP server closed before it answered.")
        else:
            reply = await asyncio.to_thread(self._post, request, timeout)
            if notify:
                return
        if not _matches(reply, request) or "error" in reply or not isinstance(reply.get("result"), dict):
            raise RuntimeError(f"The MCP server failed to answer {method}.")
        if method == "tools/call" and reply["result"].get("isError"):
            raise RuntimeError(f"The MCP tool {params['name']} reported an error.")
        return reply["result"]

    async def close(self):
        self.closed = True
        if sock := self.http_socket:
            with contextlib.suppress(OSError):
                sock.shutdown(socket.SHUT_RDWR)
        if self.proc:
            self.proc.stdin.close()
            # A server may still be writing a large reply when the take stops.
            await asyncio.gather(_terminate(self.proc), _drain(self.proc.stdout), self.drain)


class McpTakeSession:
    def __init__(self, servers):
        self.servers = servers
        self.connections = {}

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        await self.close()

    async def _request(self, name, timeout, tool=None, arguments=None):
        if _kind(self.servers, name) not in ("stdio", "http"):
            raise ValueError(f"The MCP server {name} is unavailable.")
        if name not in self.connections:
            self.connections[name] = _Connection(self.servers[name])
        connection = self.connections[name]
        try:
            async with connection.lock, asyncio.timeout(timeout):
                await connection.start(timeout)
                if tool is not None:
                    return await connection.rpc("tools/call", {"name": tool, "arguments": arguments}, timeout)
        except TimeoutError:
            raise TimeoutError(f"The MCP server {name} did not answer in time.") from None
        except (OSError, ValueError, http.client.HTTPException) as exc:
            raise RuntimeError(f"The MCP server {name} failed ({type(exc).__name__}).") from None

    async def prestart(self, server_names):
        await _together(*(self._request(name, 60.0) for name in set(server_names)
                          if _kind(self.servers, name) == "stdio"))

    async def call_tool(self, server_name, tool_name, arguments, *, timeout=60.0):
        return await self._request(server_name, timeout, tool_name, arguments)

    async def close(self):
        closing = asyncio.gather(*(connection.close() for connection in self.connections.values()))
        try:
            await asyncio.shield(closing)
        except asyncio.CancelledError:
            await closing
            raise
        finally:
            self.connections.clear()


async def run_script(script, tape, *, servers=None, env=None, thinking=None, show=None, say=None, visual=None,
                     t3=None, hold_seconds=0.0, cancel_event=None):
    """Play validated steps. Async callbacks own UI timing and T3 dispatch. Step numbers start at one."""
    calls, speech, visuals, _ = _index(tape)
    results = {}
    current = None

    async def execute(call, values):
        if call["name"] == "Bash":
            return await run_bash(values["command"], cwd=call.get("cwd"), env=env, timeout=values.get("timeout"))
        server, tool = _mcp(call["name"])
        if server == "t3":
            return await t3(tool, values)
        return await session.call_tool(server, tool, values)

    async def beat():
        if thinking:
            await thinking()

    def outcome(error=None):
        return {"ok": error is None, "error": error, "failed_step": current if error else None,
                "completed_calls": list(results)}

    try:
        async with McpTakeSession(servers or {}) as session, _cancel_on(cancel_event):
            # The owner may have changed a step since compilation.
            selected, needed = set(), set()
            for step in script["steps"]:
                if step.get("mode") == "live":
                    seq = step["call"]
                    _check_live(calls[seq], servers)
                    if seq in selected:
                        raise ValueError(f"Call {seq} occurs twice in this take.")
                    selected.add(seq)
                    if server := _mcp(calls[seq]["name"])[0]:
                        needed.add(server)
            if "t3" in needed and t3 is None:
                raise ValueError("Live T3 replay is unavailable.")
            await _together(beat(), session.prestart(needed))
            for current, step in enumerate(script["steps"], 1):
                if cancel_event is not None and cancel_event.is_set():
                    raise asyncio.CancelledError
                if any(seq not in results for seq in step.get("after_success", [])):
                    continue
                if "say" in step:
                    if say:
                        await say(speech[step["say"]][1])
                elif "visual" in step:
                    if visual:
                        await visual(*visuals[step["visual"]])
                elif step["mode"] != "off":
                    seq = step["call"]
                    call = calls[seq]
                    if step.get("beat"):
                        await beat()
                    if show:
                        await show(call)
                    started = time.monotonic()
                    if step["mode"] == "live":
                        if cancel_event is not None and cancel_event.is_set():
                            raise asyncio.CancelledError
                        values = resolve_bindings(call["input"], step.get("bind", {}), results)
                        results[seq] = await execute(call, values)
                    await asyncio.sleep(max(0.0, hold_seconds - (time.monotonic() - started)))
    except asyncio.CancelledError:
        return outcome("Replay cancelled.")
    except TimeoutError as exc:
        return outcome(str(exc) or "The replay step timed out.")
    except Exception as exc:
        return outcome(redact(str(exc), servers) or type(exc).__name__)
    return outcome()


async def _check():
    from tempfile import TemporaryDirectory
    from unittest.mock import patch

    fake = r"""
import json, sys, time
count = 0
for line in sys.stdin:
    request = json.loads(line)
    if request["method"] == "notifications/initialized":
        initialized = True
        continue
    sys.stderr.write("x" * 300000)
    print(json.dumps({"jsonrpc": "2.0", "id": True, "result": {"isError": True}}))
    print(json.dumps({"jsonrpc": "2.0", "id": 99, "error": {}}))
    result = {}
    if request["method"] == "tools/call":
        assert initialized
        count += 1
        args = request["params"]["arguments"]
        if args.get("hang"):
            time.sleep(60)
        result = {"structuredContent": {"carts": [{"id": count}]}, "args": args, "text": "x" * 300000,
                  "isError": args.get("fail", False)}
    print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}), flush=True)
"""
    with TemporaryDirectory() as folder, patch.dict(os.environ, {"HOME": folder}):
        home = Path(folder)
        spec = {"command": sys.executable, "args": ["-c", fake]}
        (home / ".claude").mkdir()
        (home / ".claude/settings.json").write_text(json.dumps({"mcpServers": {"login": {"oauth": {}}}}))
        (home / ".mcp.json").write_text(json.dumps({"mcpServers": {"cart": {}, "missing": {}}}))
        (home / ".claude.json").write_text(json.dumps({
            "mcpServers": {"web": {"url": "https://example.invalid", "headers": {"X-Key": "private"}}},
            "projects": {str(home): {"mcpServers": {"cart": spec}}}}))
        servers = resolve_mcp_servers({"t3": {}}, {"plugin": spec}, cwd=home)
        assert {k: v["kind"] for k, v in servers.items()} == {
            "cart": "stdio", "plugin": "stdio", "web": "http", "t3": "t3", "login": "oauth_unsupported",
            "missing": "unresolved"}
        servers["cart"]["cwd"] = os.getcwd()

    large = "word " * 50000
    first = {"call_seq": 1, "name": "mcp__cart__new", "input": {"text": large}, "result": large,
             "cwd": os.getcwd(), "at": 1, "done": 4, "status": "ok", "markers": ["cart"]}
    second = {**first, "call_seq": 2, "name": "mcp__cart__add", "input": {"items": [{"id": 9}]}, "at": 2, "done": 3}
    tape = {"calls": [second, first], "events": [(2, "say", "Start"), (3, "slide", "A"), (4, "say", "Done")]}
    trace = format_trace(tape, mcp_status=servers)
    assert "private" not in trace and "example.invalid" not in trace
    with patch.dict(first, result={"echo": "X-Key: private"}):
        assert "private" not in format_trace(tape, mcp_status=servers)
    decoded = json.loads(trace)
    assert decoded["calls"] == [{**c, "server_status": "stdio"} for c in (first, second)]
    assert [event.get("say", event.get("visual")) for event in decoded["timeline"]] == [1, 1, 2]

    a = {"call": 1, "mode": "live"}
    binding = {"from_call": 1, "path": "structuredContent.carts[0].id"}
    b = {"call": 2, "mode": "live", "bind": {"items[0].id": binding}}
    steps = [{"say": 1}, a, b, {"visual": 1, "after_success": [2]}, {"say": 2, "after_success": [1, 2]}]

    def compile_steps(steps):
        return parse_and_validate(json.dumps({"ready": "Two live steps.", "steps": steps}), tape, resolver=servers)

    for invalid in ([{**a, "command": "false"}], [{**a, "call": 3}], [b, a], [a, a], [{"say": 3}],
                    [a, {**b, "bind": {"absent": binding}}], [{"visual": 2}], [{**a, "mode": "other"}],
                    [{"say": 1, "after_success": [1]}], [{**a, "call": True}]):
        try:
            compile_steps(invalid)
        except ValueError:
            continue
        raise AssertionError(invalid)
    for name in ("Write", "Read", "Agent", "mcp__login__send", "mcp__missing__open"):
        with patch.dict(first, name=name):
            try:
                compile_steps([a])
            except ValueError:
                continue
            raise AssertionError(name)
    played = []

    async def record(*args):
        played.append(args)

    async with McpTakeSession(servers) as session:
        await session.prestart(["cart", "cart"])
        proc = session.connections["cart"].proc
        one = await session.call_tool("cart", "new", first["input"])
        args = resolve_bindings(second["input"], b["bind"], {1: one})
        two = await session.call_tool("cart", "add", args)
        assert one["args"]["text"] == large and two["args"]["items"][0]["id"] == 1
        assert two["structuredContent"]["carts"][0]["id"] == 2 and second["input"]["items"][0]["id"] == 9
    assert proc.returncode is not None

    async def hang():
        async with McpTakeSession(servers) as session:
            await session.prestart(["cart"])
            running.set_result(session.connections["cart"].proc)
            await session.call_tool("cart", "add", {"hang": True})

    running = asyncio.get_running_loop().create_future()
    task = asyncio.create_task(hang())
    proc = await running
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task
    assert proc.returncode is not None
    script = compile_steps(steps)
    result = await run_script(script, tape, servers=servers, say=record, visual=record)
    assert result["ok"] and played == [("Start",), ("slide", "A"), ("Done",)], result
    played.clear()
    with patch.dict(script["steps"][2], mode="off"):
        result = await run_script(script, tape, servers=servers, say=record, visual=record)
        assert result["ok"] and result["completed_calls"] == [1] and played == [("Start",)]
    for missing in (True, False):
        played.clear()
        path = "no.id" if missing else binding["path"]
        with patch.dict(binding, path=path), patch.dict(second["input"], fail=not missing):
            result = await run_script(compile_steps(steps), tape, servers=servers, say=record, visual=record)
        assert result["failed_step"] == 3 and result["completed_calls"] == [1] and played == [("Start",)], result
        assert ("no.id" in result["error"]) == missing

    requests = []

    async def respond(reader, writer):
        headers = (await reader.readuntil(b"\r\n\r\n")).decode().lower()
        size = int(re.search(r"content-length: (\d+)", headers)[1])
        req = json.loads(await reader.readexactly(size))
        requests.append(headers)
        body = b""
        if "id" in req:
            reply = {"jsonrpc": "2.0", "id": req["id"], "result": {"content": [{"text": "ok"}]}}
            body = b'data: {"jsonrpc":"2.0","id":0}\n\ndata: ' + json.dumps(reply).encode() + b"\n\n"
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nMcp-Session-Id: take\r\n"
                     + f"Content-Length: {len(body)}\r\n\r\n".encode() + body)
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    async with await asyncio.start_server(respond, "127.0.0.1", 0) as http_server:
        servers["web"]["url"] = f"http://127.0.0.1:{http_server.sockets[0].getsockname()[1]}/mcp"
        async with McpTakeSession(servers) as session:
            result = await session.call_tool("web", "read", {})
            assert result == {"content": [{"text": "ok"}]}
        assert len(requests) == 3 and all("x-key: private" in h and "authorization:" not in h for h in requests)
        assert "mcp-session-id: take" in requests[-1]

    output = await run_bash("printf '%s' \"$CHECK\" && printf '%200000s' a && printf '%200000s' b >&2",
                            env={"CHECK": "hello"}, timeout=120000)
    assert output["stdout"].startswith("hello") and len(output["stderr"]) == 200000
    # The child inherits both pipes. A successful shell must neither wait for it nor kill it.
    background = await run_bash("sleep 0.3 & echo $!")
    assert desk.pid_alive(int(background["stdout"]))
    stop = asyncio.Event()
    started = asyncio.get_running_loop().create_future()
    task = asyncio.create_task(run_bash("sleep 60 & wait", cancel_event=stop, on_proc=started.set_result))
    proc = await started
    stop.set()
    with contextlib.suppress(asyncio.CancelledError):
        await task
    assert proc.returncode is not None and not desk.pid_alive(proc.pid)
    timed = []
    try:
        await run_bash("trap '' TERM && exec sleep 60", timeout=0.1, on_proc=timed.append)
    except TimeoutError:
        assert timed[0].returncode is not None
    else:
        raise AssertionError("Bash ignored the timeout.")
    print("Replay trace, validation, bindings, speech, stdio, HTTP, Bash and cancellation passed.")


if __name__ == "__main__" and sys.argv[1:] == ["--check"]:
    desk.refuse_real_state()
    asyncio.run(_check())
