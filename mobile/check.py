#!/usr/bin/env python3
"""Static and privacy checks for the Rook mobile shell and preview APK.

Standard library only. Runs cleanly inside or outside scripts/release-checks.
Usage:
    python3 mobile/check.py --static
    python3 mobile/check.py --privacy --staged [--names FILE]
    python3 mobile/check.py --privacy --range BASE..HEAD [--names FILE]
    python3 mobile/check.py --privacy --apk PATH [--names FILE]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree

REPO = Path(__file__).resolve().parent.parent
MOBILE = REPO / "mobile"
ANDROID = "{http://schemas.android.com/apk/res/android}"
PERMISSIONS = {
    "android.permission." + name for name in (
        "INTERNET", "RECORD_AUDIO", "MODIFY_AUDIO_SETTINGS", "POST_NOTIFICATIONS",
        "FOREGROUND_SERVICE", "FOREGROUND_SERVICE_MEDIA_PLAYBACK", "VIBRATE", "ACCESS_NETWORK_STATE",
    )
} | {"com.rook.companion.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"}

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


def _load_private_terms(names_path: Path) -> tuple[list[str], list[str]]:
    terms: set[str] = set()
    if names_path.is_file():
        for raw in names_path.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw.strip()
            if line and not line.startswith("#") and len(line) > 1:
                terms.add(line)
    if not terms:
        raise SystemExit(f"mobile/check.py: private names file missing or empty: {names_path}")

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
    for number, (name, pat) in enumerate(patterns):
        if pat.search(data):
            hits.append(f"{label}: matched private pattern {number + 1} ({'home path' if name == 'home-path' else 'name or host'})")
    return hits


def _git(*args: str) -> bytes:
    proc = subprocess.run(["git", "-C", str(REPO), *args], capture_output=True, check=True)
    return proc.stdout


def scan_staged(patterns: list[tuple[str, re.Pattern[bytes]]]) -> list[str]:
    hits: list[str] = []
    out = _git("diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z")
    for raw_path in filter(None, out.split(b"\0")):
        rel = os.fsdecode(raw_path)
        if _is_excluded(rel):
            continue
        hits.extend(_scan_bytes(f"{rel} (path)", rel.encode("utf-8"), patterns))
        blob = _git("show", f":{rel}")
        hits.extend(_scan_bytes(rel, blob, patterns))
    return hits


def scan_range(rev_range: str, patterns: list[tuple[str, re.Pattern[bytes]]]) -> list[str]:
    hits: list[str] = []
    seen = set()
    for commit in _git("rev-list", rev_range, "--").decode().splitlines():
        summary = _git("show", "-s", "--format=%ae%n%ce%n%B", commit)
        author, committer, message = summary.split(b"\n", 2)
        for email in (author, committer):
            if not re.fullmatch(rb"[^@\s]+@users\.noreply\.github\.com", email):
                hits.append(f"{commit[:12]}: commit email must use GitHub noreply")
                break
        hits.extend(_scan_bytes(f"{commit[:12]} (message)", message, patterns))
        paths = _git("diff-tree", "--root", "-m", "-r", "--no-commit-id", "--name-only",
                     "--diff-filter=ACMR", "-z", commit)
        for raw_path in set(paths.split(b"\0")) - {b""}:
            rel = os.fsdecode(raw_path)
            if _is_excluded(rel):
                continue
            obj = f"{commit}:{rel}"
            blob_id = _git("rev-parse", obj)
            if (rel, blob_id) not in seen:
                seen.add((rel, blob_id))
                hits.extend(_scan_bytes(f"{rel} (path)", raw_path, patterns))
                hits.extend(_scan_bytes(rel, _git("cat-file", "blob", blob_id.decode().strip()), patterns))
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
                data = zf.read(info)
                if ext == ".dex":
                    # Names are DEX strings. Instructions can contain the same byte sequence by chance.
                    hits.extend(_scan_bytes(f"apk:{name} (strings)", dex_strings(data), patterns))
                    hits.extend(_scan_bytes(f"apk:{name}", data, patterns[:1]))
                    continue
                hits.extend(_scan_bytes(f"apk:{name}", data, patterns))
                if ext in {".arsc", ".xml"}:
                    for offset in (0, 1):
                        decoded = data[offset:].decode("utf-16-le", errors="replace").encode()
                        hits.extend(_scan_bytes(f"apk:{name} (UTF-16)", decoded, patterns))
    return hits


def dex_strings(data: bytes) -> bytes:
    if len(data) < 112 or not data.startswith(b"dex\n"):
        raise ValueError("The APK contains an invalid DEX header.")
    count, table = struct.unpack_from("<II", data, 56)
    if table + count * 4 > len(data):
        raise ValueError("The APK contains an invalid DEX string table.")
    strings = []
    for (offset,) in struct.iter_unpack("<I", data[table:table + count * 4]):
        # Each entry begins with the UTF-16 length in unsigned LEB128.
        for _ in range(5):
            if offset >= len(data):
                raise ValueError("The APK contains an invalid DEX string offset.")
            size_byte = data[offset]
            offset += 1
            if size_byte < 128:
                break
        else:
            raise ValueError("The APK contains an invalid DEX string length.")
        end = data.find(b"\0", offset)
        if end < 0:
            raise ValueError("The APK contains an unterminated DEX string.")
        strings.append(data[offset:end])
    return b"\0".join(strings)


def web_files() -> dict[str, Path]:
    phone = REPO / "phone"
    result = {}
    for path in phone.rglob("*"):
        rel = path.relative_to(phone)
        if (path.is_file() and path.name != "sw.js" and path.suffix != ".py"
                and not any(p.startswith(".") or p == "__pycache__" for p in rel.parts)
                and not any(parent.is_symlink() for parent in (path, *path.parents) if phone in parent.parents)):
            result["assets/public/" + rel.as_posix()] = path
    return result


def apk_command(tool: Path | str, *args: str, env: dict | None = None) -> bytes:
    result = subprocess.run([str(tool), *args], capture_output=True, timeout=30, env=env)
    if result.returncode:
        raise ValueError(f"{Path(tool).name} exited with status {result.returncode}")
    return result.stdout


def preview_fingerprint() -> str:
    if not (signing := os.environ.get("ROOK_ANDROID_KEYSTORE_PROPS")):
        raise ValueError("Set ROOK_ANDROID_KEYSTORE_PROPS to check the preview signer.")
    props = Path(signing)
    values = dict(line.split("=", 1) for line in props.read_text().splitlines() if "=" in line)
    store = props.parent / values["storeFile"]
    java = os.environ.get("JAVA_HOME")
    keytool = Path(java) / "bin/keytool" if java else shutil.which("keytool")
    if not keytool:
        raise ValueError("Keytool is required to check the preview signer.")
    env = dict(os.environ, ROOK_APK_CHECK_PASSWORD=values["storePassword"])
    der = apk_command(keytool, "-exportcert", "-keystore", str(store), "-alias", values["keyAlias"],
                      "-storepass:env", "ROOK_APK_CHECK_PASSWORD", env=env)
    return hashlib.sha256(der).hexdigest()


def check_apk(path: Path) -> list[str]:
    errors = []
    sdk = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if not sdk:
        return ["Set ANDROID_HOME to check the APK."]
    tools = Path(sdk) / "build-tools/35.0.0"
    aapt2 = tools / "aapt2"
    badging = apk_command(aapt2, "dump", "badging", str(path)).decode()
    xml = apk_command(aapt2, "dump", "xmltree", "--file", "AndroidManifest.xml", str(path)).decode()
    signing = apk_command(tools / "apksigner", "verify", "--print-certs", str(path)).decode()
    if not all(s in badging for s in (
        "package: name='com.rook.companion'", "minSdkVersion:'24'", "targetSdkVersion:'36'", "compileSdkVersion='36'"
    )):
        errors.append("The APK ID or SDK versions do not match the contract.")
    permissions = set(re.findall(r"^uses-permission: name='([^']+)'", badging, re.M))
    if permissions != PERMISSIONS:
        errors.append(f"APK permissions differ from the contract: {sorted(permissions ^ PERMISSIONS)}")
    if ("application-debuggable" in badging or not re.search(r":launchMode\([^)]*\)=(?:2|0x0*2)\b", xml)
            or not re.search(r":windowSoftInputMode\([^)]*\)=(?:16|0x0*10)\b", xml)
            or not all(f'"android.intent.action.{action}"' in xml for action in ("SEND", "SEND_MULTIPLE"))):
        errors.append("The APK must disable debugging and declare singleTask, adjustResize, and both share actions.")
    signers = re.findall(r"^Signer #\d+ certificate SHA-256 digest: (\w+)$", signing, re.M)
    if signers != [preview_fingerprint()]:
        errors.append("The APK signer does not match the configured preview key.")
    with zipfile.ZipFile(path) as apk:
        files = [entry.filename for entry in apk.infolist() if not entry.is_dir()]
        if len(files) != len(set(files)):
            errors.append("The APK contains duplicate entries.")
        if any(Path(name).name == "sw.js" or name.endswith(".py") for name in files):
            errors.append("The APK contains a service worker or Python source.")
        expected = web_files()
        actual = {name for name in files if name.startswith("assets/public/")}
        # Capacitor generates two Cordova entry points even when the app has no Cordova plugins.
        actual -= {"assets/public/cordova.js", "assets/public/cordova_plugins.js"}
        for name in sorted(expected.keys() ^ actual):
            errors.append(f"The APK web asset set differs: {name}")
        for name in sorted(expected.keys() & actual):
            if hashlib.sha256(apk.read(name)).digest() != hashlib.sha256(expected[name].read_bytes()).digest():
                errors.append(f"The APK web asset differs from the source: {name}")
    return errors


def check_static() -> list[str]:
    errors: list[str] = []
    gitignore_path = REPO / ".gitignore"
    if not gitignore_path.is_file():
        return [".gitignore is missing"]
    lines = {line.strip() for line in gitignore_path.read_text(encoding="utf-8").splitlines()}
    for entry in REQUIRED_GITIGNORE:
        if entry not in lines:
            errors.append(f".gitignore missing required entry: {entry}")

    for rel in ("phone/native-bridge.js", "phone/tokens.css", "phone/motion.js", "docs/plans/mobile-flagship-contract.md",
                "mobile/scripts/sync-web.mjs", "mobile/pnpm-lock.yaml", "mobile/android/gradle/wrapper/gradle-wrapper.jar"):
        if not (REPO / rel).is_file():
            errors.append(f"Missing required seed file: {rel}")

    pkg = json.loads((MOBILE / "package.json").read_text())
    versions = pkg["dependencies"] | pkg["devDependencies"]
    expected = {
        "@capacitor/" + name: "8.7.2" for name in ("core", "cli", "android", "ios")
    } | {
        "@capacitor/haptics": "8.0.3", "@capacitor/keyboard": "8.0.7", "@capacitor/app": "8.1.3",
        "@capacitor/network": "8.0.2", "@capacitor-community/keep-awake": "8.0.1",
    }
    if (versions != expected or pkg["engines"]["node"] != "22.22.0"
            or pkg["packageManager"] != "pnpm@10.33.0"):
        errors.append("The pinned Capacitor dependencies or Node toolchain differ from the contract.")
    config = json.loads((MOBILE / "capacitor.config.json").read_text())
    if (config["appId"] != "com.rook.companion" or config["webDir"] != "www"
            or config["server"] != {"hostname": "localhost", "androidScheme": "https"}
            or config["android"]["resolveServiceWorkerRequests"] is not False
            or config["plugins"]["SystemBars"]["insetsHandling"] != "css"):
        errors.append("The Capacitor origin, service worker, or inset settings differ from the contract.")
    android = MOBILE / "android"
    for file, pins in {
        "variables.gradle": ("minSdkVersion = 24", "compileSdkVersion = 36", "targetSdkVersion = 36"),
        "app/build.gradle": ("buildToolsVersion = '35.0.0'", "debuggable false", "ROOK_ANDROID_KEYSTORE_PROPS"),
        "build.gradle": ("com.android.tools.build:gradle:8.13.0",),
        "gradle.properties": ("org.gradle.jvmargs=-Xmx2g", "org.gradle.workers.max=2"),
        "gradle/wrapper/gradle-wrapper.properties": ("gradle-8.14.3-bin.zip", "distributionSha256Sum="),
    }.items():
        content = (android / file).read_text()
        if not all(pin in content for pin in pins):
            errors.append(f"The Android pins differ from the contract in {file}.")
    manifest = ElementTree.parse(android / "app/src/main/AndroidManifest.xml").getroot()
    application = manifest.find("application")
    activity = manifest.find("application/activity")
    if (application is None or activity is None or application.get(ANDROID + "allowBackup") != "false"
            or application.get(ANDROID + "usesCleartextTraffic") != "false"
            or activity.get(ANDROID + "launchMode") != "singleTask"
            or activity.get(ANDROID + "windowSoftInputMode") != "adjustResize"):
        errors.append("The source manifest must disable cleartext and backup, and set singleTask and adjustResize.")
    if not os.access(REPO / "scripts/android-setup.sh", os.X_OK) or not os.access(android / "gradlew", os.X_OK):
        errors.append("The Android setup and Gradle wrapper must be executable.")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Static and privacy checks for Rook mobile.")
    parser.add_argument("--static", action="store_true", help="Run fast static repo checks.")
    parser.add_argument("--privacy", action="store_true", help="Scan for private names, hosts, and home paths.")
    parser.add_argument("--staged", action="store_true", help="Scan staged git index entries.")
    parser.add_argument("--range", dest="rev_range", help="Scan git commit range BASE..HEAD.")
    parser.add_argument("--apk", type=Path, help="Verify a signed preview APK and compare its web assets.")
    parser.add_argument("--names", type=Path, default=None, help="Private names file override.")
    parser.add_argument("--strict-names", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args(argv)

    if not args.static and not args.privacy and not args.apk:
        parser.error("Pass --static, --privacy, or --apk.")

    failures: list[str] = []
    try:
        if args.static:
            failures.extend(check_static())
        if args.apk:
            failures.extend(check_apk(args.apk))
        if args.privacy:
            names_path = args.names or _default_names_path()
            anycase, exact = _load_private_terms(names_path)
            patterns = _compile_patterns(anycase, exact)
            if not (args.staged or args.rev_range or args.apk):
                parser.error("--privacy requires --staged, --range BASE..HEAD, or --apk PATH.")
            if args.staged:
                failures.extend(scan_staged(patterns))
            if args.rev_range:
                failures.extend(scan_range(args.rev_range, patterns))
            if args.apk:
                failures.extend(scan_apk(args.apk, patterns))
    except (OSError, ValueError, KeyError, ElementTree.ParseError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        failures.append(str(error))

    if failures:
        for item in failures:
            print(f"FAIL: {item}", file=sys.stderr)
        return 1

    print("mobile/check.py: ok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
