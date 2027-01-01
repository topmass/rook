// The WebAssembly side of `build.py --parity`. Modes:
//   node parity.mjs requests <parity.wasm> [requests.txt]   one JSON answer per request line, as examples/parity.rs
//   node parity.mjs ticks <dust-themes.wasm>                  tick cost of the shipped wasm through phone/dust-themes.js,
//                                                             each tick at its fastest of three runs
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const [mode, wasm, extra] = process.argv.slice(2);

if (mode === "requests") {
  const { instance } = await WebAssembly.instantiate(readFileSync(wasm), {});
  const x = instance.exports;
  for (const line of readFileSync(extra ?? 0, "utf8").trim().split("\n")) {
    const bytes = new TextEncoder().encode(line);
    const ptr = x.rook_alloc(bytes.length);
    new Uint8Array(x.memory.buffer).set(bytes, ptr);
    const out = x.rook_parity(ptr, bytes.length);
    x.rook_free(ptr, bytes.length);
    const len = new DataView(x.memory.buffer).getUint32(out, true);
    console.log(new TextDecoder().decode(new Uint8Array(x.memory.buffer, out + 4, len)));
  }
} else if (mode === "ticks") {
  const themes = createRequire(import.meta.url)(join(root, "phone", "dust-themes.js"));
  const engine = await themes.instantiate(readFileSync(wasm));
  const report = {};
  const { themes: names } = JSON.parse(readFileSync(join(root, "phone", "dust-themes.json"), "utf8"));
  // The engine is deterministic, so the same ticks run RUNS times on fresh themes, and each tick counts at its fastest.
  // Other work on the host slows single ticks at random, but a real slowdown shows in every run.
  const RUNS = 3;
  for (const [name, choreography] of Object.entries(names)) {
    let best = [], warm = 0, bad = 0, count = 0;
    for (let run = 0; run < RUNS; run++) {
      const theme = engine.create();
      if (!theme.config(JSON.parse(readFileSync(join(root, "themes", name, "manifest.json"), "utf8")))) {
        throw new Error(`${name}: the wasm refused its manifest`);
      }
      let start = performance.now();
      theme.warm();
      if (run === 0) warm = performance.now() - start;
      theme.roster({ agents: Array.from({ length: 6 }, (_, i) => ({ id: `t${i}`, family: 1 + (i % 3), seed: 77 * i,
        children: i % 2, name_half: 40 })), fit: { scale: 0.9, rx: 150, ry: 160 }, hero_y: 0 });
      const ms = [];
      let rows = new Float32Array(0);
      for (const state of ["rest", "listening", "thinking", "speaking", "activity Read", "activity Bash", "waiting",
        "error", "rest"]) {
        theme.form(state);
        for (let k = 0; k < 240; k++) {
          if (k % 3 === 0 && (state === "listening" || state === "speaking")) {
            theme.form(`level ${(0.5 + 0.5 * Math.sin(k / 3)).toFixed(3)}`);
          }
          if (k === 60 && choreography === "koi_pond") theme.effect({ kind: "send", id: "t2" });
          start = performance.now();
          theme.step([0, 0, 1, 0, 1, 1, 0, 1]);
          ms.push(performance.now() - start);
          const size = theme.count * themes.STRIDE;
          if (size > rows.length) rows = new Float32Array(size);
          theme.rows(rows);
          for (let i = 0; i < size; i++) if (!Number.isFinite(rows[i])) bad++;
        }
      }
      best = run === 0 ? ms : best.map((t, i) => Math.min(t, ms[i]));
      count = theme.count;
    }
    const ms = best.sort((a, b) => a - b);
    const at = (q) => ms[Math.min(ms.length - 1, Math.floor(q * ms.length))];
    report[name] = { warm_ms: +warm.toFixed(1), p50: +at(0.5).toFixed(3), p99: +at(0.99).toFixed(3),
                     max: +ms[ms.length - 1].toFixed(3), rows: count, nonfinite: bad };
  }
  console.log(JSON.stringify(report));
} else {
  console.error("usage: node parity.mjs requests <wasm> [file] | ticks <wasm>");
  process.exit(2);
}
