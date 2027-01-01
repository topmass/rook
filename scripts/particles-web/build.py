#!/usr/bin/env python3
"""Build Devs, Koi Pond and Neo for the phone: phone/dust-themes.wasm and phone/dust-themes.json.

  python3 scripts/particles-web/build.py            build the wasm and write its manifest
  python3 scripts/particles-web/build.py --check    fail when the wasm or its manifest is stale (fast, no Cargo)
  python3 scripts/particles-web/build.py --parity   build the parity variant natively and as wasm, compare them,
                                                    and assert the Particle-First Law limits

The theme code is the desktop engine's own (scripts/particles/src). The manifest records a hash of every source the
wasm is built from, and of the desktop files whose glue src/lib.rs ports, so a change to any of them shows here.
Cargo output goes to one owned folder under ~/.cache/rust-builds, never into the repository.
"""
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
sys.path.insert(0, str(ROOT / "desktop"))
from pack_player import valid_choices

PARTICLES = ROOT / "scripts" / "particles"
WASM_OUT = ROOT / "phone" / "dust-themes.wasm"
JSON_OUT = ROOT / "phone" / "dust-themes.json"
ABI = 1
EXPORTS = ["rook_abi_version", "rook_alloc", "rook_free", "rook_theme_new", "rook_theme_config", "rook_theme_warm",
           "rook_theme_form", "rook_theme_roster", "rook_theme_effect", "rook_theme_step", "rook_theme_rows",
           "rook_theme_layout", "rook_devs_targets"]


def manifests():
    return sorted((ROOT / "themes").glob("*/manifest.json"))


def sources():
    """Every file the wasm is built from, then the desktop files whose glue lib.rs ports."""
    built = [HERE / "Cargo.toml", HERE / "Cargo.lock", HERE / "src" / "lib.rs"]
    src = PARTICLES / "src"
    built += [src / n for n in ("json.rs", "pack.rs", "sketch.rs", "thinking.rs", "voice.rs")]
    modules = re.findall(r'particles/src/(\w+)/mod\.rs"', (HERE / "src/lib.rs").read_text())
    for module in sorted(modules):
        built += sorted((src / module).rglob("*.rs"))
    built += [PARTICLES / "activities.txt", PARTICLES / "voice.z", PARTICLES / "thinking.z", PARTICLES / "sketch.z"]
    built += manifests()
    ported = [src / n for n in ("lib.rs", "presence.rs", "orbit.rs", "gpu.rs")]
    return built + ported


def source_hash():
    h = hashlib.sha256()
    for path in sources():
        h.update(str(path.relative_to(ROOT)).encode() + b"\0")
        h.update(path.read_bytes() if path.exists() else b"<missing>")
        h.update(b"\0")
    return h.hexdigest()


def leb(data, i):
    value = shift = 0
    while True:
        byte = data[i]
        i += 1
        value |= (byte & 0x7F) << shift
        shift += 7
        if byte < 0x80:
            return value, i


def wasm_shape(data):
    """The import count and export names of a wasm module."""
    if data[:8] != b"\0asm\x01\0\0\0":
        raise SystemExit("not a wasm module")
    i, imports, exports = 8, 0, []
    while i < len(data):
        sid, size = data[i], None
        size, i = leb(data, i + 1)
        end = i + size
        if sid == 2:
            imports, _ = leb(data, i)
        elif sid == 7:
            count, j = leb(data, i)
            for _ in range(count):
                n, j = leb(data, j)
                exports.append(data[j:j + n].decode())
                j += n + 1
                _, j = leb(data, j)
        i = end
    return imports, exports


def themes():
    """Read the Rust lookup tables without Cargo. Pack silently defaults an unknown pick."""
    src = PARTICLES / "src"
    pack = (src / "pack.rs").read_text()
    lib = (HERE / "src/lib.rs").read_text()
    flags = {name: flag for flag, name in re.findall(
        r'let (\w+) = custom\["choreography"\]\.text\(\) == Some\("([^"]+)"\)', pack)}
    thinking = re.findall(r'\((true|false|_), (true|false|_), "([^"]+)"\) => "([^"]+)"', pack)
    forms = {"send_genesis"}
    for file, table in (("sketch.rs", "NAMES"), ("thinking.rs", "FORMS")):
        body = (src / file).read_text().split(f"pub const {table}:")[1].split("];")[0]
        forms.update(re.findall(r'"(\w+)"', body))
    supported = {}
    for path in manifests():
        m = json.loads(path.read_text())
        if m.get("kind") != "points":
            continue
        name = path.parent.name
        choreography = m.get("choreography")
        flag = flags.get(choreography) if isinstance(choreography, str) else None
        if "choreography" in m:
            if not flag or f"pack.is_{flag}()" not in lib or f"mod {flag};" not in lib:
                raise SystemExit(f"{name}: wire choreography {choreography!r} into scripts/particles-web/src/lib.rs and pack.rs")
            supported[name] = m
        # The first two columns of thinking_form are is_koi and is_neo.
        allowed = {"thinking": {pick for koi, neo, pick, form in thinking if form in forms
                                and koi in ("_", str(flag == "koi").lower())
                                and neo in ("_", str(flag == "neo").lower())}}
        if flag and (src / flag / "voices/mod.rs").exists():
            voices = (src / flag / "voices/mod.rs").read_text()
            allowed["speaking"] = {v.replace("_", "-") for v in re.findall(r'\("([^"]+)", (?:Motif|Voice)::', voices)}
        if flag == "neo":
            rest = pack.split("let rest_named =")[1].split("};")[0]
            allowed["rest"] = set(re.findall(r'"([\w-]+)"', rest))
        choices = m.get("choices", {})
        if not valid_choices(choices):
            raise SystemExit(f"{name}: choices must list at least two distinct variants per category")
        for category, variants in choices.items():
            if (category not in allowed or f'picked(&custom, "{category}"' not in pack
                    or set(variants) - allowed[category]):
                raise SystemExit(f"{name}: invalid or unmapped {category} choices {variants!r} in pack.rs")

    keys = set()
    for line in (PARTICLES / "activities.txt").read_text().splitlines():
        key, _, names = line.partition(" ")
        variants = names.split()
        if not key or key in keys or not variants or len(set(variants)) != len(variants) or set(variants) - forms:
            raise SystemExit(f"Invalid or duplicate activity in activities.txt: {line!r}")
        keys.add(key)
    mapping = (src / "neo/mod.rs").read_text().split("pub fn for_activity(")[1].split("_ => return None")[0]
    missing = keys ^ set(re.findall(r'"(\w+)"', mapping))
    if missing:
        raise SystemExit(f"activities.txt and Neo for_activity disagree on {sorted(missing)}")
    return supported


def max_grains_matches():
    lib = (HERE / "src" / "lib.rs").read_text()
    presence = (PARTICLES / "src" / "presence.rs").read_text()
    want = "pub const MAX_GRAINS: usize = 16384;"
    return want in lib and want in presence


def cargo():
    found = shutil.which("cargo") or str(Path.home() / ".cargo" / "bin" / "cargo")
    if not Path(found).exists():
        raise SystemExit("cargo is missing")
    return found


def build_home():
    ws = HERE.resolve()
    home = Path.home() / ".cache" / "rust-builds" / f"particles-web-{hashlib.sha256(str(ws).encode()).hexdigest()[:12]}"
    marker = home / "source-manifest"
    for p in (home.parent.parent, home.parent, home, home / "target", marker):
        if p.is_symlink():
            raise SystemExit(f"refusing symlinked cache path {p}")
    home.mkdir(parents=True, exist_ok=True)
    if marker.exists() and marker.read_text().strip() != str(ws / "Cargo.toml"):
        raise SystemExit(f"wrong Cargo workspace in {marker}")
    if not marker.exists():
        marker.write_text(f"{ws / 'Cargo.toml'}\n")
    return home


def run_cargo(target_dir, *args):
    env = dict(os.environ, CARGO_TARGET_DIR=str(target_dir), CARGO_BUILD_BUILD_DIR=str(target_dir))
    env["PATH"] = f"{Path(cargo()).parent}:{env.get('PATH', '')}"
    # Panic locations name source files: keep the builder's home and checkout out of the published wasm.
    crates = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")) / "registry" / "src"
    # rustc applies the last prefix that matches, so the widest goes first.
    remap = [f"--remap-path-prefix={Path.home()}=~", f"--remap-path-prefix={ROOT.resolve()}=rook",
             f"--remap-path-prefix={crates}=crates"]
    env["RUSTFLAGS"] = " ".join([*remap, env.get("RUSTFLAGS", "")]).strip()
    subprocess.run([cargo(), "build", "--release", "--manifest-path", str(HERE / "Cargo.toml"), *args],
                   check=True, env=env)


def build():
    discovered = themes()
    target = build_home() / "target"
    run_cargo(target, "--lib", "--target", "wasm32-unknown-unknown")
    data = (target / "wasm32-unknown-unknown" / "release" / "rook_dust_themes.wasm").read_bytes()
    imports, exports = wasm_shape(data)
    if imports:
        raise SystemExit(f"the wasm imports {imports} functions; it must import none")
    missing = [e for e in EXPORTS if e not in exports]
    if missing:
        raise SystemExit(f"the wasm lacks {missing}")
    WASM_OUT.write_bytes(data)
    roam_assets = ROOT / "roam-plugin" / "assets"
    if roam_assets.is_dir():
        (roam_assets / "dust-themes.wasm").write_bytes(data)
        for name in ("koi-pond", "neo"):
            src = ROOT / "themes" / name / "manifest.json"
            if src.exists():
                (roam_assets / f"{name}-manifest.json").write_bytes(src.read_bytes())
    manifest = {
        "abi": ABI, "hero_rows": 1792, "row_stride_bytes": 48, "inputs": 16, "look_rows": 51,
        "wasm": WASM_OUT.name, "wasm_bytes": len(data), "wasm_sha256": hashlib.sha256(data).hexdigest(),
        "source_hash": source_hash(), "imports": 0, "exports": EXPORTS,
        "themes": {name: m["choreography"] for name, m in discovered.items()},
        "sources": [str(p.relative_to(ROOT)) for p in sources()],
    }
    JSON_OUT.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"built {WASM_OUT.relative_to(ROOT)}: {len(data)} bytes, 0 imports, {len(exports)} exports")


def check():
    problems = []
    if not WASM_OUT.exists() or not JSON_OUT.exists():
        raise SystemExit("dust-themes: missing phone/dust-themes.wasm or .json; run scripts/particles-web/build.py")
    manifest = json.loads(JSON_OUT.read_text())
    data = WASM_OUT.read_bytes()
    discovered = themes()
    if manifest.get("themes") != {name: m["choreography"] for name, m in discovered.items()}:
        problems.append("theme list differs from the choreography manifests")
    if manifest.get("sources") != [str(p.relative_to(ROOT)) for p in sources()]:
        problems.append("source list differs from the build inputs")
    if manifest.get("abi") != ABI:
        problems.append(f"manifest ABI {manifest.get('abi')} != {ABI}")
    if manifest.get("wasm_bytes") != len(data) or manifest.get("wasm_sha256") != hashlib.sha256(data).hexdigest():
        problems.append("phone/dust-themes.wasm does not match its manifest")
    if manifest.get("source_hash") != source_hash():
        problems.append("the theme sources changed since the wasm was built")
    imports, exports = wasm_shape(data)
    if imports:
        problems.append(f"the wasm imports {imports} functions")
    if (manifest.get("exports") != EXPORTS or manifest.get("imports") != 0 or "memory" not in exports
            or {e for e in exports if e.startswith("rook_")} != set(EXPORTS)):
        problems.append("unexpected wasm ABI exports or import metadata")
    if not max_grains_matches():
        problems.append("MAX_GRAINS in src/lib.rs no longer matches presence.rs")
    if (str(Path.home()).encode() in data or str(ROOT.resolve()).encode() in data
            or re.search(rb"/(?:home|Users)/|[A-Za-z]:\\Users\\", data)):
        problems.append("the wasm names a local path")
    guard = (PARTICLES / "src" / "koi" / "thinking.rs").read_text()
    if '#[cfg(not(target_arch = "wasm32"))]\n    std::thread::spawn(' not in guard:
        problems.append("koi/thinking.rs lost its wasm32 guard")
    roam_assets = ROOT / "roam-plugin" / "assets"
    if roam_assets.is_dir():
        roam_wasm = roam_assets / "dust-themes.wasm"
        if not roam_wasm.exists() or roam_wasm.read_bytes() != data:
            problems.append("roam-plugin/assets/dust-themes.wasm differs from phone/dust-themes.wasm")
        for name in ("koi-pond", "neo"):
            src = ROOT / "themes" / name / "manifest.json"
            dst = roam_assets / f"{name}-manifest.json"
            if src.exists() and (not dst.exists() or dst.read_bytes() != src.read_bytes()):
                problems.append(f"roam-plugin/assets/{name}-manifest.json differs from themes/{name}/manifest.json")
    if problems:
        raise SystemExit("dust-themes stale: " + "; ".join(problems) + ". Run scripts/particles-web/build.py")
    print(f"dust-themes ok: ABI {ABI}, {len(data)} bytes, 0 imports, sources {manifest['source_hash'][:12]}, "
          f"themes {', '.join(discovered)}")


REQUESTS = [{"test": "koi_listen"}]
REQUESTS += [{"test": "koi_motif", "motif": m, "level": lv}
             for m in ("floating_ink", "breath_pearls") for lv in (0, 0.17, 0.85)]
REQUESTS += [{"test": "speech", "theme": "neo", "picks": {"speaking": v}, "level": lv}
             for v in ("crown", "halos", "struck-plate") for lv in (0, 0.17, 0.85)]
REQUESTS += [{"test": "speech", "theme": "neo", "picks": {"speaking": "crown"}, "level": 0.7, "held": True}]
# Keep the original uninterrupted motion audit, including the direct thinking-to-speech change.
DAY = [("rest", 150), ("listening", 240), ("transcribing", 90), ("thinking", 900), ("speaking", 360),
       ("activity Read", 240), ("activity Bash", 240), ("activity WebSearch", 240), ("waiting", 180),
       ("error", 200), ("rest", 200), ("listening", 120), ("speaking", 120), ("rest", 200)]


def audits(discovered):
    for name, manifest in discovered.items():
        yield {"test": "audit", "theme": name, "plan": DAY}
        choices = manifest.get("choices", {})
        # Cover independent categories together. A rotation is a list in Pack, never the literal name "rotate".
        picks = [{key: variants[i % len(variants)] for key, variants in choices.items()}
                 for i in range(max(map(len, choices.values()), default=0))]
        for pick in [*picks, choices]:
            rotate = pick is choices
            turns = len(choices.get("thinking", [])) if rotate else 1
            if manifest["choreography"] == "koi_pond":
                turns *= 2  # The dual koi return between lanterns.
            period = round(60 * manifest.get("states", {}).get("thinking", {}).get("turn", 6))
            thinking = max(0, turns if rotate else turns - 1) * period + 120
            plan = [("rest", 120), ("listening", 150), ("transcribing", 120), ("thinking", thinking),
                    ("activity Read", 120), ("activity Bash", 120), ("activity WebSearch", 120),
                    ("activity git", 120), ("genesis", 270), ("speaking", 180), ("waiting", 120),
                    ("error", 120), ("rest", 150)]
            if rotate and manifest["choreography"] == "koi_pond":
                plan += [(f"effect {kind}", 270) for kind in ("launch", "send", "report", "complete")]
            yield {"test": "audit", "theme": name, "picks": pick, "plan": plan}
        # Test the entry-based rotations through wraparound from a fresh rest pose.
        entries = max(len(choices.get(k, [])) for k in ("speaking", "rest"))
        if entries:
            yield {"test": "audit", "theme": name, "picks": choices, "cycle": True,
                   "plan": [("rest", 120)] + [("speaking", 150), ("rest", 150)] * (entries + 1)}


def difference(a, b, path=""):
    """Report the first difference, including its transition, tick, and sampled grain."""
    if isinstance(a, dict) and isinstance(b, dict):
        if a.keys() != b.keys():
            return f"{path} keys differ: {sorted(a.keys() ^ b.keys())}"
        for key in a:
            if diff := difference(a[key], b[key], f"{path}.{key}"):
                return diff
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return f"{path} lengths differ: {len(a)} vs {len(b)}"
        if path.endswith(".samples"):
            # A rounding difference can move a single Neo spring. Bound both the outlier and the whole sample.
            error = 0.
            for i, ((x, y, d), (u, v, e)) in enumerate(zip(a, b)):
                error += abs(x - u) + abs(y - v)
                if math.hypot(x - u, y - v) > 1.25 or abs(d - e) > 0.005:
                    return f"{path}[{i}]: {a[i]} vs {b[i]}"
            if not a or error > 0.03 * 2 * len(a):
                return f"{path}: mean coordinate error exceeds 0.03 px"
        else:
            for i, (x, y) in enumerate(zip(a, b)):
                if diff := difference(x, y, f"{path}[{i}]"):
                    return diff
    elif type(a) is not type(b) or a is None:
        return f"{path}: {a} vs {b}"
    elif isinstance(a, float):
        # Cumulative travel on the struck plate depends on hundreds of steps of sand motion.
        tolerance = 0.003 * abs(a) if path == ".travel" else 0.02 if path.startswith(".checkpoints.") else 0.001
        if not math.isclose(a, b, rel_tol=0, abs_tol=tolerance):
            return f"{path}: {a} vs {b}"
    elif type(a) is int:
        tolerance = max(1, abs(a) * 0.001) if path.startswith(".states.") else int(path.endswith(".lit"))
        if abs(a - b) > tolerance:
            return f"{path}: {a} vs {b}"
    elif a != b:
        return f"{path}: {a} vs {b}"


def parity():
    if not shutil.which("node"):
        raise SystemExit("Particle parity requires Node.js")
    discovered = themes()
    target = Path(os.environ["CARGO_TARGET_DIR"]).resolve() if os.getenv("CARGO_TARGET_DIR") else build_home() / "target"
    run_cargo(target, "--features", "parity", "--example", "parity")
    run_cargo(target, "--features", "parity", "--lib", "--target", "wasm32-unknown-unknown")
    native = [target / "release/examples/parity"]
    wasm = ["node", HERE / "parity.mjs", "requests", target / "wasm32-unknown-unknown/release/rook_dust_themes.wasm"]
    requests = [*audits(discovered), *REQUESTS]
    env = os.environ.copy()
    env.pop("ROOK_NEO_REST", None)  # The desktop override would replace explicit rest picks.

    def measure(request):
        payload = dict(request)
        if "theme" in request:
            payload["manifest"] = {**discovered[request["theme"]], "picks": request.get("picks", {})}
        line = json.dumps(payload) + "\n"
        return [json.loads(subprocess.check_output(cmd, input=line, text=True, env=env)) for cmd in (native, wasm)]

    failures, notes, out = [], [], {}
    exact = checkpoints = 0
    # Keep the worker timing test outside this pool so it measures an idle machine.
    with ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 1)) as pool:
        for r, (n, w) in zip(requests, pool.map(measure, requests)):
            label = {k: v for k, v in r.items() if k != "plan"}
            if diff := difference(n, w):
                failures.append(f"native and wasm differ on {label}: {diff}")
            if r["test"] == "audit":
                checkpoints += len(w["checkpoints"])
                if not w["checkpoints"] or min(n["lit_min"], w["lit_min"]) < 400:
                    failures.append(f"{label}: missing checkpoints or dark tick ({n['lit_min']}, {w['lit_min']})")
                mode = "entry rotation" if r.get("cycle") else r.get("picks", "default")
                print(f"{r['theme']} {mode}: {len(w['checkpoints'])} checkpoints, "
                      f"minimum lit {w['lit_min']}, hero alone {w['hero_min']}")
            exact += n == w
            out[json.dumps(label)] = w

    listen = out[json.dumps(REQUESTS[0])]
    print(f"Koi listening drop: radius {listen['quiet_r']:.2f} -> {listen['loud_r']:.2f} px, "
          f"drift {100 * listen['drift']:.2f}% (limit 3%), light {listen['quiet_energy']:.0f} -> "
          f"{listen['loud_energy']:.0f}, upper {listen['quiet_upper']:.0f} -> {listen['loud_upper']:.0f}, "
          f"hover span {listen['lev_span']:.2f} px, shadow grains outside the oval {listen['shadow_outside']}")
    print(f"  (info) outer 120 grains of drop and shadow {listen['outer_quiet']:.2f} -> {listen['outer_loud']:.2f} px, "
          f"{100 * listen['outer_drift']:.2f}%: the shadow ripples brighten with each word")
    if not (listen["drift"] < 0.03 and listen["loud_energy"] > 1.45 * listen["quiet_energy"]
            and listen["loud_upper"] > 1.35 * listen["quiet_upper"] and listen["lev_span"] < 3.5
            and listen["shadow_outside"] == 0):
        failures.append("Koi listening drop breaks the Particle-First Law")

    def motif(kind, name, level, extra=None):
        req = {"test": kind, **({"motif": name} if kind == "koi_motif" else {"theme": "neo", "picks": {"speaking": name}}),
               "level": level, **(extra or {})}
        return out[json.dumps(req)]

    for name in ("floating_ink", "breath_pearls"):
        quiet, soft, loud = (motif("koi_motif", name, lv) for lv in (0, 0.17, 0.85))
        drift = loud["outline"] / quiet["outline"] - 1
        print(f"Koi {name}: outer-120 outline {quiet['outline']:.2f} -> {loud['outline']:.2f} px ({100 * drift:+.2f}%, "
              f"limit 3%), travel {quiet['travel']:.0f} -> {loud['travel']:.0f} px, soft voice {soft['travel']:.0f} px, "
              f"largest lit step {max(quiet['jump'], soft['jump'], loud['jump']):.2f} px (limit 9)")
        if not (abs(drift) < 0.03 and loud["travel"] > 1.5 * quiet["travel"]
                and abs(soft["travel"] / loud["travel"] - 1) < 0.15
                and max(quiet["jump"], soft["jump"], loud["jump"]) < 9 and loud["bounded"]):
            failures.append(f"Koi {name} breaks the Particle-First Law")
    for name in ("crown", "halos", "struck-plate"):
        quiet, soft, loud = (motif("speech", name, lv) for lv in (0, 0.17, 0.85))
        drift = loud["outline"] / quiet["outline"] - 1
        print(f"Neo {name} (full theme, 50 ms speech): outer-120 outline {quiet['outline']:.2f} -> "
              f"{loud['outline']:.2f} px ({100 * drift:+.2f}%, limit 3%), travel {quiet['travel']:.0f} -> "
              f"{loud['travel']:.0f} px, largest lit step {loud['jump']:.1f} px, fewest lit {loud['lit_min']}")
        if abs(drift) >= 0.03 and name == "crown":
            failures.append(f"Neo {name} outline pumps with the voice ({100 * drift:+.2f}%)")
        elif abs(drift) >= 0.03:
            notes.append(f"Neo {name} outline changes {100 * drift:+.2f}% with the voice "
                         f"(desktop choreography, identical natively; Crown is the default and is held to 3%)")
        if loud["jump"] >= 9:
            notes.append(f"Neo {name} speaking moves a lit grain {loud['jump']:.1f} px in one tick "
                         f"(desktop choreography, identical natively)")
    held = motif("speech", "crown", 0.7, {"held": True})
    quiet = motif("speech", "crown", 0)
    print(f"  (info) Neo crown at one held level 0.7: outline {held['outline']:.2f} px "
          f"({100 * (held['outline'] / quiet['outline'] - 1):+.2f}% from silence); real speech is the measure above")
    for theme in discovered:
        a = out[json.dumps({"test": "audit", "theme": theme})]
        print(f"50 ms motion audit, {theme}: {a['ticks']} ticks, steady-state largest lit step {a['steady_jump']:.1f} px "
              f"({a['steady_state']}), during changes {a['change_jump']:.1f} px, fewest lit grains {a['lit_min']}")
        for state, (mx, over, total) in a["states"].items():
            if mx > 9:
                print(f"    {state}: largest {mx:.1f} px, {over} of {total} lit grain-steps over 9 px "
                      f"({100 * over / max(total, 1):.3f}%)")
        if a["steady_jump"] >= 9:
            notes.append(f"{theme}: a steady-state lit grain stepped {a['steady_jump']:.1f} px ({a['steady_state']})")
    ticks = json.loads(subprocess.check_output(["node", HERE / "parity.mjs", "ticks", WASM_OUT], text=True))
    if ticks.keys() != discovered.keys():
        failures.append("worker themes differ from the discovered manifests")
    for theme, t in ticks.items():
        print(f"Worker tick, {theme} (shipped wasm, this machine, each tick at its fastest of 3 runs): p50 {t['p50']} ms, "
              f"p99 {t['p99']} ms (limit 6), max {t['max']} ms, warm-up {t['warm_ms']} ms off the page thread, {t['rows']} rows, "
              f"{t['nonfinite']} non-finite values")
        if t["p99"] >= 6 or t["nonfinite"]:
            failures.append(f"{theme} tick p99 {t['p99']} ms or non-finite rows")
    if not any("differ" in f for f in failures):
        print(f"Native and wasm agree on {len(requests)} measurements and {checkpoints} checkpoints "
              f"({exact} measurements identical to 6 decimals)")
    for note in notes:
        print(f"NOTE: {note}")
    if failures:
        raise SystemExit("parity FAILED:\n  " + "\n  ".join(failures))
    print("parity ok")


if __name__ == "__main__":
    arg = sys.argv[1] if len(sys.argv) > 1 else ""
    {"": build, "--check": check, "--parity": parity}.get(arg, lambda: sys.exit(__doc__))()
