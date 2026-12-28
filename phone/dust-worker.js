// Rook's Koi Pond and Neo choreography off the page's thread. The page (phone/presence.js, RookDust) owns the clock: it
// posts {type: "frame", now} once a drawn frame, and this worker steps each live theme at a fixed 60 Hz up to that
// moment, then posts the rows back in transferred buffers that the page returns for reuse. One wasm instance warms the
// heavy figures (lanterns, the struck plate) and steps the animation, so the warm-up never holds the page.
"use strict";

importScripts("/dust-themes.js");

const TICK = 1000 / 60;
const CATCH_UP = 4;  // Ticks at most per frame. A longer gap (a hidden page) jumps ahead instead of racing.
let engine = null;
const themes = new Map();  // slot: { name, theme, look, ticks, origin, ready }
const pool = [];  // Returned row buffers, reused.
const costs = new Float64Array(600);  // The latest tick times in ms, for p50 and p99.
let costAt = 0, costCount = 0;
let pending = Promise.resolve();

function buffer(bytes) {
  for (let i = 0; i < pool.length; i++) if (pool[i].byteLength >= bytes) return pool.splice(i, 1)[0];
  return new ArrayBuffer(Math.max(bytes, 1792 * 48));
}

function quantile(q) {
  if (!costCount) return 0;
  const list = Array.from(costs.subarray(0, Math.min(costCount, costs.length))).sort((a, b) => a - b);
  return list[Math.min(list.length - 1, Math.floor(q * list.length))];
}

async function init(url) {
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) throw new Error(`dust-themes.wasm: HTTP ${response.status}`);
  engine = await RookDustThemes.instantiate(response);
  postMessage({ type: "ready", abi: engine.abi });
}

// A theme in a slot: a new manifest configures it (Koi Pond keeps its pond), warms its figures, then plays its
// opening out of sight until it has formed, before the page shows it.
function values(i, steps) {
  return [i.rest_y || 0, i.form_y || 0, i.open || 0, i.closing ? 1 : 0, i.show_agents ? 1 : 0,
          i.family ? 1 : 0, i.reduced ? 1 : 0, steps, 0, 0, 0, 0, 0, 0, 0, 0];
}

function theme(slot, name, manifest, commands, prime, inputs, roster) {
  let entry = themes.get(slot);
  if (!entry || entry.name !== name) {
    entry = { name, theme: engine.create(), look: null, ticks: 0, origin: null, ready: false };
    themes.set(slot, entry);
  }
  entry.look = entry.theme.config(manifest);
  if (!entry.look) {
    themes.delete(slot);
    postMessage({ type: "refused", slot, name });
    return;
  }
  if (roster) entry.theme.roster(roster);
  const start = performance.now();
  entry.theme.warm();
  const warm = performance.now() - start;
  for (const c of commands || []) entry.theme.form(c);
  for (let left = prime || 0; left > 0; left -= 8) {
    entry.theme.step(values(inputs || {}, Math.min(8, left)));
    entry.ticks += Math.min(8, left);
  }
  entry.ready = true;
  entry.origin = null;
  postMessage({ type: "theme", slot, name, look: entry.look, warm_ms: warm });
}

function frame(msg) {
  const out = [];
  const transfer = [];
  for (const [slot, entry] of themes) {
    if (!entry.ready) continue;
    if (entry.origin === null) entry.origin = msg.now - entry.ticks * TICK;
    let due = Math.floor((msg.now - entry.origin) / TICK) - entry.ticks;
    if (due > CATCH_UP) {  // Jump the clock ahead rather than run a burst of ticks.
      entry.origin = msg.now - (entry.ticks + CATCH_UP) * TICK;
      due = CATCH_UP;
    }
    if (due <= 0 && !msg.force) continue;
    const i = msg.inputs || {};
    const start = performance.now();
    const count = entry.theme.step(values(i, Math.max(0, due)));
    const cost = (performance.now() - start) / Math.max(1, due);
    if (due > 0) {
      costs[costAt] = cost;
      costAt = (costAt + 1) % costs.length;
      costCount++;
      entry.ticks += due;
    }
    const rows = new Float32Array(buffer(count * 48), 0, count * 12);
    entry.theme.rows(rows);
    const layout = entry.theme.layout(i.open || 0, 0);
    out.push({ slot, name: entry.name, count, rows: rows.buffer, layout, ticks: entry.ticks });
    transfer.push(rows.buffer);
  }
  // Always answer, so the page knows it may ask again: an empty list when no tick was due.
  postMessage({ type: "rows", frames: out, p50: quantile(0.5), p99: quantile(0.99),
                memory: engine ? engine.memory() : 0 }, transfer);
}

onmessage = (event) => {
  const msg = event.data;
  // Messages run in order. Init is the only one that waits, and every later message waits for it.
  pending = pending.then(() => {
    switch (msg.type) {
      case "init": return init(msg.url);
      case "theme": return theme(msg.slot, msg.name, msg.manifest, msg.commands, msg.prime, msg.inputs, msg.roster);
      case "drop": themes.delete(msg.slot); return;
      case "form": for (const e of themes.values()) e.theme.form(msg.command); return;
      case "roster": for (const e of themes.values()) e.theme.roster(msg.value); return;
      case "effect": for (const e of themes.values()) e.theme.effect(msg.value); return;
      case "frame":
        for (const b of msg.buffers || []) pool.push(b);
        if (pool.length > 6) pool.length = 6;
        return frame(msg);
      case "reset-stats": costCount = costAt = 0; return;
    }
  }).catch((error) => postMessage({ type: "error", message: String(error?.message || error) }));
};
