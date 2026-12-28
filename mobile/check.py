#!/usr/bin/env python3
"""Static and privacy checks for the Rook mobile shell and preview APK.

Standard library only. Runs cleanly inside or outside scripts/release-checks.
Usage:
    python3 mobile/check.py --static
    python3 mobile/check.py --privacy --staged [--names FILE] [--strict-names]
    python3 mobile/check.py --privacy --range BASE..HEAD [--names FILE] [--strict-names]
    python3 mobile/check.py --privacy --apk PATH [--names FILE] [--strict-names]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import socket
import subprocess
import sys
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent

REQUIRED_GITIGNORE = (
    "/mobile/node_modules/",
    "/mobile/www/",
    "/mobile/android/.gradle/",
    "/mobile/android/build/",
    "/mobile/android/app/build/",
    "/mobile/android/local.properties",
    "/mobile/android/app/src/main/assets/public/",
    "/mobile/android/app/src/main/assets/capacitor.config.json",
    "/mobile/android/app/src/main/assets/capacitor.plugins.json",
    "*.apk",
    "*.keystore",
    "*.jks",
)

EXCLUDED_PREFIXES = ("wow/", "stage/", "docs/local/", ".agent-memory/")
EXCLUDED_EXACT = {"AGENTS.md"}
BINARY_SCAN_EXTS = {".wasm", ".dex", ".arsc", ".xml", ".json", ".js", ".html", ".css", ".txt", ".properties", ".svg"}
HOME_PATH_RE = re.compile(rb"(?:/home/[A-Za-z0-9._-]+/|/Users/[A-Za-z0-9._-]+/|C:\\\\Users\\\\[A-Za-z0-9._-]+\\\\)")


def _default_names_path() -> Path:
    env = os.environ.get("ROOK_PRIVATE_NAMES")
    if env:
        return Path(env)
    cfg = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    return cfg / "rook/private-names.txt"


def _load_private_terms(names_path: Path, strict_names: bool) -> tuple[list[str], list[str]]:
    terms: set[str] = set()
    if names_path.is_file():
        for raw in names_path.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw.strip()
            if line and not line.startswith("#") and len(line) > 1:
                terms.add(line)
    elif strict_names:
        raise SystemExit(f"mobile/check.py: private names file missing: {names_path}")

    host = socket.gethostname().split(".")[0].strip()
    if len(host) > 1 and host.lower() not in ("localhost", "runner"):
        terms.add(host)

    cfg = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    machines_file = cfg / "rook/machines.json"
    if machines_file.is_file():
        try:
            data = json.loads(machines_file.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                for key in data:
                    if isinstance(key, str) and len(key) > 1:
                        terms.add(key)
        except (OSError, ValueError):
            pass

    home = str(Path.home())
    if len(home) > 1:
        terms.add(home)

    anycase = sorted(t for t in terms if t == t.lower())
    exact = sorted(t for t in terms if t != t.lower())
    return anycase, exact


def _compile_patterns(anycase: list[str], exact: list[str]) -> list[tuple[str, re.Pattern[bytes]]]:
    patterns: list[tuple[str, re.Pattern[bytes]]] = [("home-path", HOME_PATH_RE)]
    for term in anycase:
        raw = term.encode("utf-8")
        if re.fullmatch(rb"[A-Za-z0-9_]+", raw):
            pat = re.compile(rb"\b" + re.escape(raw) + rb"\b", re.IGNORECASE)
        else:
            pat = re.compile(re.escape(raw), re.IGNORECASE)
        patterns.append((term, pat))
    for term in exact:
        raw = term.encode("utf-8")
        if re.fullmatch(rb"[A-Za-z0-9_]+", raw):
            pat = re.compile(rb"\b" + re.escape(raw) + rb"\b")
        else:
            pat = re.compile(re.escape(raw))
        patterns.append((term, pat))
    return patterns


def _is_excluded(rel_path: str) -> bool:
    if rel_path in EXCLUDED_EXACT:
        return True
    return any(rel_path.startswith(prefix) for prefix in EXCLUDED_PREFIXES)


def _scan_bytes(label: str, data: bytes, patterns: list[tuple[str, re.Pattern[bytes]]]) -> list[str]:
    hits: list[str] = []
    for name, pat in patterns:
        if pat.search(data):
            hits.append(f"{label}: matched private pattern ({name})")
    return hits


def _git(*args: str) -> bytes:
    proc = subprocess.run(["git", "-C", str(REPO), *args], capture_output=True, check=True)
    return proc.stdout


def scan_staged(patterns: list[tuple[str, re.Pattern[bytes]]]) -> list[str]:
    hits: list[str] = []
    out = _git("diff", "--cached", "--name-only", "--diff-filter=ACMR").decode("utf-8", errors="replace")
    for rel in (line.strip() for line in out.splitlines() if line.strip()):
        if _is_excluded(rel):
            continue
        hits.extend(_scan_bytes(f"{rel} (path)", rel.encode("utf-8"), patterns))
        blob = _git("show", f":{rel}")
        hits.extend(_scan_bytes(rel, blob, patterns))
    return hits


def scan_range(rev_range: str, patterns: list[tuple[str, re.Pattern[bytes]]]) -> list[str]:
    hits: list[str] = []
    msgs = _git("log", "--format=%H %s%n%b", rev_range)
    hits.extend(_scan_bytes(f"commit-messages ({rev_range})", msgs, patterns))

    out = _git("diff", "--name-only", "--diff-filter=ACMR", rev_range).decode("utf-8", errors="replace")
    _, _, head_rev = rev_range.partition("..")
    target_rev = head_rev or "HEAD"
    for rel in (line.strip() for line in out.splitlines() if line.strip()):
        if _is_excluded(rel):
            continue
        hits.extend(_scan_bytes(f"{rel} (path)", rel.encode("utf-8"), patterns))
        blob = _git("show", f"{target_rev}:{rel}")
        hits.extend(_scan_bytes(rel, blob, patterns))
    return hits


def scan_apk(apk_path: Path, patterns: list[tuple[str, re.Pattern[bytes]]]) -> list[str]:
    if not apk_path.is_file():
        return [f"{apk_path}: APK file not found"]
    hits: list[str] = []
    with zipfile.ZipFile(apk_path, "r") as zf:
        for info in zf.infolist():
            name = info.filename
            hits.extend(_scan_bytes(f"apk:{name} (path)", name.encode("utf-8"), patterns))
            ext = Path(name).suffix.lower()
            if ext in BINARY_SCAN_EXTS or name.startswith("assets/"):
                hits.extend(_scan_bytes(f"apk:{name}", zf.read(info), patterns))
    return hits


def check_static() -> list[str]:
    errors: list[str] = []
    gitignore_path = REPO / ".gitignore"
    if not gitignore_path.is_file():
        return [".gitignore is missing"]
    lines = {line.strip() for line in gitignore_path.read_text(encoding="utf-8").splitlines()}
    for entry in REQUIRED_GITIGNORE:
        if entry not in lines:
            errors.append(f".gitignore missing required entry: {entry}")

    for rel in ("phone/native-bridge.js", "phone/tokens.css", "phone/motion.js", "docs/plans/mobile-flagship-contract.md"):
        if not (REPO / rel).is_file():
            errors.append(f"Missing required seed file: {rel}")

    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Static and privacy checks for Rook mobile.")
    parser.add_argument("--static", action="store_true", help="Run fast static repo checks.")
    parser.add_argument("--privacy", action="store_true", help="Scan for private names, hosts, and home paths.")
    parser.add_argument("--staged", action="store_true", help="Scan staged git index entries.")
    parser.add_argument("--range", dest="rev_range", help="Scan git commit range BASE..HEAD.")
    parser.add_argument("--apk", type=Path, help="Scan an APK zip archive including assets, DEX, and WASM.")
    parser.add_argument("--names", type=Path, default=None, help="Private names file override.")
    parser.add_argument("--strict-names", action="store_true", help="Fail if private names file is missing.")
    args = parser.parse_args(argv)

    if not args.static and not args.privacy:
        parser.error("Pass --static and/or --privacy.")

    failures: list[str] = []
    if args.static:
        failures.extend(check_static())

    if args.privacy:
        names_path = args.names or _default_names_path()
        anycase, exact = _load_private_terms(names_path, args.strict_names)
        patterns = _compile_patterns(anycase, exact)
        if not (args.staged or args.rev_range or args.apk):
            parser.error("--privacy requires --staged, --range BASE..HEAD, or --apk PATH.")
        if args.staged:
            failures.extend(scan_staged(patterns))
        if args.rev_range:
            failures.extend(scan_range(args.rev_range, patterns))
        if args.apk:
            failures.extend(scan_apk(args.apk, patterns))

    if failures:
        for item in failures:
            print(f"FAIL: {item}", file=sys.stderr)
        return 1

    print("mobile/check.py: ok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
