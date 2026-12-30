// A thin wrapper over phone/dust-themes.wasm, the desktop's Devs, Koi Pond and Neo choreography (scripts/particles-web).
// phone/dust-worker.js loads it with importScripts, and the Node checks require it. Every call re-reads the wasm memory,
// because any call may grow it and detach the old views.
"use strict";

(function (root) {
  const ABI = 1;
  const HERO = 1792;
  const STRIDE = 12;  // f32 values a row: [x, y, d, z], [vx, vy, rad, salt], [crest, tone, mode, shade].
  const INPUTS = 16;
  const LOOK_ROWS = 51;

  async function instantiate(source) {
    let bytes = source;
    if (typeof Response !== "undefined" && source instanceof Response) {
      // Stream when the server names the type, else fall back to the bytes (a file: or mistyped response).
      if (WebAssembly.instantiateStreaming && source.headers.get("content-type")?.startsWith("application/wasm")) {
        const { instance } = await WebAssembly.instantiateStreaming(source.clone(), {}).catch(() => ({}));
        if (instance) return wrap(instance);
      }
      bytes = await source.arrayBuffer();
    }
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return wrap(instance);
  }

  function wrap(instance) {
    const x = instance.exports;
    const abi = x.rook_abi_version();
    if (abi !== ABI) throw new Error(`dust-themes ABI ${abi}, page expects ${ABI}`);
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    const input = x.rook_alloc(INPUTS * 4);
    const f32 = () => new Float32Array(x.memory.buffer);
    const u8 = () => new Uint8Array(x.memory.buffer);

    function withText(text, fn) {
      const bytes = enc.encode(typeof text === "string" ? text : JSON.stringify(text));
      const ptr = x.rook_alloc(bytes.length);
      u8().set(bytes, ptr);
      try { return fn(ptr, bytes.length); } finally { x.rook_free(ptr, bytes.length); }
    }

    function create() {
      const h = x.rook_theme_new();
      let count = 0;
      return {
        // A theme manifest with its picks. Returns the look (51 rows of 4) or null for a theme it cannot draw.
        config(manifest) {
          const ptr = withText(manifest, (p, n) => x.rook_theme_config(h, p, n));
          return ptr ? f32().slice(ptr / 4, ptr / 4 + LOOK_ROWS * 4) : null;
        },
        warm: () => x.rook_theme_warm(h),
        form: (command) => withText(String(command), (p, n) => x.rook_theme_form(h, p, n)),
        roster: (value) => withText(value, (p, n) => x.rook_theme_roster(h, p, n)),
        effect: (value) => withText(value, (p, n) => x.rook_theme_effect(h, p, n)) === 1,
        // values: up to INPUTS numbers (see scripts/particles-web/src/lib.rs Theme::step). Returns the row count.
        step(values) {
          const view = f32();
          view.fill(0, input / 4, input / 4 + INPUTS);
          for (let i = 0; i < Math.min(INPUTS, values.length); i++) view[input / 4 + i] = values[i];
          count = x.rook_theme_step(h, input);
          return count;
        },
        // The last step's rows, copied into out (a Float32Array of at least count * 12) or a new array.
        rows(out = null) {
          const ptr = x.rook_theme_rows(h);
          const src = f32().subarray(ptr / 4, ptr / 4 + count * STRIDE);
          if (!out) return src.slice();
          out.set(src);
          return out;
        },
        get count() { return count; },
        layout(open = 0, offset = 0) {
          const ptr = x.rook_theme_layout(h, open, offset);
          if (!ptr) return null;
          const len = new DataView(x.memory.buffer).getUint32(ptr, true);
          return JSON.parse(dec.decode(u8().slice(ptr + 4, ptr + 4 + len)));
        },
      };
    }

    // The view is valid until the next call. Older cached modules lack the Devs export.
    function devsTargets(name, now, age) {
      if (!x.rook_devs_targets) return null;
      const ptr = withText(name, (p, n) => x.rook_devs_targets(p, n, now, age));
      return ptr ? new Float32Array(x.memory.buffer, ptr, 640 * 4) : null;
    }

    return { abi, create, devsTargets, memory: () => x.memory.buffer.byteLength };
  }

  const api = { ABI, HERO, STRIDE, INPUTS, LOOK_ROWS, instantiate };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RookDustThemes = api;
})(typeof self !== "undefined" ? self : globalThis);
