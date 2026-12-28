#!/usr/bin/env python3
"""Build Koi Pond and Neo for the phone: phone/dust-themes.wasm and phone/dust-themes.json.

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
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
PARTICLES = ROOT / "scripts" / "particles"
WASM_OUT = ROOT / "phone" / "dust-themes.wasm"
JSON_OUT = ROOT / "phone" / "dust-themes.json"
ABI = 1
EXPORTS = ["rook_abi_version", "rook_alloc", "rook_free", "rook_theme_new", "rook_theme_config", "rook_theme_warm",
           "rook_theme_form", "rook_theme_roster", "rook_theme_effect", "rook_theme_step", "rook_theme_rows",
           "rook_theme_layout"]


def sources():
    """Every file the wasm is built from, then the desktop files whose glue lib.rs ports."""
    built = [HERE / "Cargo.toml", HERE / "Cargo.lock", HERE / "src" / "lib.rs"]
    src = PARTICLES / "src"
    built += [src / n for n in ("json.rs", "pack.rs", "thinking.rs", "voice.rs")]
    built += sorted((src / "koi").rglob("*.rs")) + sorted((src / "neo").rglob("*.rs"))
    built += [PARTICLES / "activities.txt", PARTICLES / "voice.z", PARTICLES / "thinking.z"]
    built += [ROOT / "themes" / n / "manifest.json" for n in ("devs", "koi-pond", "neo")]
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
    for p in (home.parent, home):
        if p.is_symlink():
            raise SystemExit(f"refusing symlinked cache path {p}")
    home.mkdir(parents=True, exist_ok=True)
    marker = home / "source-manifest"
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
    manifest = {
        "abi": ABI, "hero_rows": 1792, "row_stride_bytes": 48, "inputs": 16, "look_rows": 51,
        "wasm": WASM_OUT.name, "wasm_bytes": len(data), "wasm_sha256": hashlib.sha256(data).hexdigest(),
        "source_hash": source_hash(), "imports": 0, "exports": EXPORTS,
        "themes": {"koi-pond": "koi_pond", "neo": "neo"},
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
    if manifest.get("abi") != ABI:
        problems.append(f"manifest ABI {manifest.get('abi')} != {ABI}")
    if manifest.get("wasm_sha256") != hashlib.sha256(data).hexdigest():
        problems.append("phone/dust-themes.wasm does not match its manifest")
    if manifest.get("source_hash") != source_hash():
        problems.append("the theme sources changed since the wasm was built")
    imports, exports = wasm_shape(data)
    if imports:
        problems.append(f"the wasm imports {imports} functions")
    if [e for e in EXPORTS if e not in exports]:
        problems.append("the wasm lacks ABI exports")
    if not max_grains_matches():
        problems.append("MAX_GRAINS in src/lib.rs no longer matches presence.rs")
    if str(Path.home()).encode() in data or str(ROOT.resolve()).encode() in data:
        problems.append("the wasm names a local path")
    guard = (PARTICLES / "src" / "koi" / "thinking.rs").read_text()
    if '#[cfg(not(target_arch = "wasm32"))]\n    std::thread::spawn(' not in guard:
        problems.append("koi/thinking.rs lost its wasm32 guard")
    if problems:
        raise SystemExit("dust-themes stale: " + "; ".join(problems) + ". Run scripts/particles-web/build.py")
    print(f"dust-themes ok: ABI {ABI}, {len(data)} bytes, 0 imports, sources {manifest['source_hash'][:12]}")


REQUESTS = [{"test": "koi_listen"}]
REQUESTS += [{"test": "koi_motif", "motif": m, "level": lv}
             for m in ("floating_ink", "breath_pearls") for lv in (0, 0.17, 0.85)]
REQUESTS += [{"test": "speech", "theme": "neo", "picks": {"speaking": v}, "level": lv}
             for v in ("crown", "halos", "struck-plate") for lv in (0, 0.17, 0.85)]
REQUESTS += [{"test": "speech", "theme": "neo", "picks": {"speaking": "crown"}, "level": 0.7, "held": True}]
REQUESTS += [{"test": "audit", "theme": t} for t in ("koi-pond", "neo")]


def close(a, b, path=""):
    """Native and wasm agree within libm rounding: the desktop's glibc and the wasm's Rust libm round sin, cos and pow
    a little differently, and a long chaotic run carries that into the last digits. Floats within 1% relative,
    counts within 0.1%, flags and names equal. Most measurements agree to 6 decimals."""
    if isinstance(a, dict):
        return all(close(a[k], b.get(k), f"{path}.{k}") for k in a if k != "digest")
    if isinstance(a, list):
        return len(a) == len(b) and all(close(x, y, path) for x, y in zip(a, b))
    if isinstance(a, bool) or isinstance(a, str) or a is None:
        return a == b
    if isinstance(a, int) and isinstance(b, int):
        return abs(a - b) <= max(1, 1e-3 * abs(a))
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(a - b) <= 1e-2 * max(1.0, abs(a))
    return a == b


def parity():
    home = build_home()
    target = home / "parity-target"
    run_cargo(target, "--features", "parity", "--example", "parity")
    run_cargo(target, "--features", "parity", "--lib", "--target", "wasm32-unknown-unknown")
    lines = "\n".join(json.dumps(r) for r in REQUESTS) + "\n"
    native = subprocess.run([str(target / "release" / "examples" / "parity")], input=lines, text=True,
                            capture_output=True, check=True).stdout.split("\n")
    with tempfile.TemporaryDirectory() as tmp:
        req = Path(tmp) / "requests.txt"
        req.write_text(lines)
        wasm = subprocess.run(["node", str(HERE / "parity.mjs"), "requests",
                               str(target / "wasm32-unknown-unknown" / "release" / "rook_dust_themes.wasm"), str(req)],
                              text=True, capture_output=True, check=True).stdout.split("\n")
    native = [json.loads(n) for n in native if n.strip()]
    wasm = [json.loads(w) for w in wasm if w.strip()]
    failures, notes = [], []
    for r, n, w in zip(REQUESTS, native, wasm):
        if not close(n, w):
            failures.append(f"native and wasm differ on {json.dumps(r)}: {n} vs {w}")
    out = dict(zip((json.dumps(r) for r in REQUESTS), wasm))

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
    for theme in ("koi-pond", "neo"):
        a = out[json.dumps({"test": "audit", "theme": theme})]
        print(f"50 ms motion audit, {theme}: {a['ticks']} ticks, steady-state largest lit step {a['steady_jump']:.1f} px "
              f"({a['steady_state']}), during changes {a['change_jump']:.1f} px, fewest lit grains {a['lit_min']}")
        for state, (mx, over, total) in a["states"].items():
            if mx > 9:
                print(f"    {state}: largest {mx:.1f} px, {over} of {total} lit grain-steps over 9 px "
                      f"({100 * over / max(total, 1):.3f}%)")
        if a["lit_min"] < 400:
            failures.append(f"{theme} went dark in the audit ({a['lit_min']} lit grains)")
        if a["steady_jump"] >= 9:
            notes.append(f"{theme}: a steady-state lit grain stepped {a['steady_jump']:.1f} px ({a['steady_state']})")
    ticks = json.loads(subprocess.run(["node", str(HERE / "parity.mjs"), "ticks", str(WASM_OUT)], text=True,
                                      capture_output=True, check=True).stdout)
    for theme, t in ticks.items():
        print(f"Worker tick, {theme} (shipped wasm, this machine): p50 {t['p50']} ms, p99 {t['p99']} ms (limit 6), "
              f"max {t['max']} ms, warm-up {t['warm_ms']} ms off the page thread, {t['rows']} rows")
        if t["p99"] >= 6 or t["nonfinite"]:
            failures.append(f"{theme} tick p99 {t['p99']} ms or non-finite rows")
    exact = sum(n == w for n, w in zip(native, wasm))
    print(f"Native and wasm agree on all {len(REQUESTS)} measurements ({exact} identical to 6 decimals, the rest "
          f"within libm rounding)" if not any("differ" in f for f in failures) else "Native and wasm DIFFER")
    for note in notes:
        print(f"NOTE: {note}")
    if failures:
        raise SystemExit("parity FAILED:\n  " + "\n  ".join(failures))
    print("parity ok")


if __name__ == "__main__":
    arg = sys.argv[1] if len(sys.argv) > 1 else ""
    {"": build, "--check": check, "--parity": parity}.get(arg, lambda: sys.exit(__doc__))()
