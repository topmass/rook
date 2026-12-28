// Run with node scripts/particles-web/check-orrery.mjs. No browser or native bridge.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = name => readFileSync(new URL("../../phone/" + name, import.meta.url), "utf8");

function load(desktop = false) {
  const presence = { stats: {}, setLayer(fn) { this.frame = fn; }, setCamera(c) { this.camera = c; } };
  const page = vm.createContext({
    RookPresence: presence, performance, TextEncoder, matchMedia: () => ({ matches: false }),
    document: { createElement: () => ({ style: {} }) },
  });
  page.window = page;
  if (desktop) vm.runInContext(read("peek.js"), page);
  vm.runInContext(read("flights.js"), page);
  if (!desktop) vm.runInContext(read("orrery.js"), page);
  return page;
}

const roster = count => Array.from({ length: count }, (_, i) => ({
  id: "desk/" + i, title: "Flight " + i, state: i === 2 ? "asking" : "working",
  model: ["codex", "claude", "gemini"][i % 3], children: [{ id: "moon" + i }],
}));

function desktop() {
  const page = load(true), hash = createHash("sha256");
  for (const mode of ["overlay", "peek"]) {
    const f = vm.runInContext("RookFlights.create()", page);
    const ctx = { mode, drawable: true, resting: true };
    if (mode === "peek") ctx.peek = { open: true, scale: 0.88, fy: -7, span: 2 * Math.PI, arc: 0 };
    const items = roster(4).map(r => ({ ...r, name: r.title }));
    f.setView(mode === "peek" ? "peek" : "hover");
    f.setColors(true);
    f.apply(items.slice(1), 0);
    f.pointer(true, null, 0);
    for (let tick = 0; tick <= 360; tick++) {
      const t = tick / 30;
      if (tick === 70) f.send([{ id: "s", name: "Open", flight: items[0].id, launch: true }], t);
      if (tick === 100) f.apply(items, t);
      if (tick === 160) f.send([{ id: "c", name: "Steer", flight: items[1].id }], t);
      if (tick === 190) f.pulse(items[1].id, "in", t);
      if (tick === 205) f.apply(items.slice(1), t);
      const { count, offsetY, rows, hues } = f.step(t, ctx);
      hash.update(JSON.stringify([count, offsetY, f.labels, f.boxes(), f.info()]));
      hash.update(rows.subarray(0, 6 * count));
      hash.update(hues.subarray(0, count));
    }
  }
  return hash.digest("hex");
}

// Overlay and Peek golden recorded from 716efc1 before the phone projection.
assert.equal(desktop(), "964fbfc9bd5c15dcdc1e83bb30695ffb28ce0a99454c08584b558f444d06ee5c");

let frames = 0, grains = 0, maxTravel = 0, labels = 0, targets = 0;
function finite(value) {
  if (typeof value === "number") assert.ok(Number.isFinite(value));
  else if (value && typeof value === "object") Object.values(value).forEach(finite);
}

function mobile(width, height, count, sweep = false, anchorTop = null) {
  const page = load(), presence = page.RookPresence;
  const canvas = { getBoundingClientRect: () => ({ width, height }) };
  const container = {
    children: [], get lastElementChild() { return this.children.at(-1); },
    append(node) { this.children.push(node); node.remove = () => this.children.pop(); },
  };
  const o = page.RookOrrery.create({ canvas, labels: container, anchorTop });
  const agents = roster(count);
  agents[1].children = [];
  agents[3].children.push({ id: "sibling" });
  o.setView("always");
  o.setColors(true);
  o.apply(agents.slice(1));
  const prev = new Float32Array(4096 * 6);
  let previousCount = 0, lastOrigin = 0, lastScale = 1, beforePulse;
  for (let tick = 0; tick <= 720; tick++) {
    if (sweep) {
      const q = Math.min(1, Math.max(0, (tick - 316) / 160));
      const k = q * q * (3 - 2 * q);
      const c = { s: 1 - 0.6 * k, cy: 270 - 198 * k,
                  rx: (width / 2 - 58) * (1 - k) + 112 * k, ry: 190 - 167 * k };
      o.setCamera(c);
      assert.equal(presence.camera, c);
      const fit = o.fit(width, height, anchorTop, c);
      finite(fit);
      assert.equal(fit.rx, c.rx);
      assert.equal(fit.ry, c.ry);
    }
    if (tick === 60) {
      o.setMood("thinking", "launch");
      o.send([{ id: "launch", name: "New", launch: true }]);
    }
    if (tick === 75) {
      o.send([{ id: "launch", flight: agents[0].id, outcome: "landed" }]);
      o.apply(agents);
    }
    if (tick === 235) {
      o.setMood("quiet");
      o.send([agents[1].id, agents[2].id]);
    }
    if (tick === 283) o.pulse(agents[3].id, "in");
    if (tick === 320) {
      agents[3].children.shift();
      o.apply(agents);
    }
    if (tick === 390) o.apply(agents.map((a, i) => i === 2 ? { ...a, state: "landed" } : a));
    if (tick === 510) o.setView("hover");
    if (tick === 640) {
      o.setView("always");
      o.setMood("resting");
      o.send([agents[2].id]);
      o.apply(agents);
    }
    const { rows, hues, count: n, offsetY } = presence.frame(tick / 60, 1 / 60);
    const s = presence.camera?.s ?? 1;
    const origin = presence.camera?.cy ?? (anchorTop ?? height / 2) + offsetY;
    const info = o.info();
    finite(info);
    if (tick === 282) beforePulse = info.grains;
    if (tick === 286) assert.ok(info.grains > beforePulse);
    if (tick === 90) assert.ok(info.shocks && info.planets.find(p => p.id === agents[0].id).bangAt);
    if (tick === 265) {
      assert.equal(info.throws, 2);
      assert.equal(info.shocks, 1);
    }
    if (tick === 466) {
      const p = info.planets[0];
      o.setTitles("hover");
      assert.equal(o.hit(width / 2 + s * p.last[0], origin + s * (p.last[1] - 6)), p.id);
    }
    if (tick === 469) {
      assert.equal(o.labels().length, 1);
      assert.equal(o.labels()[0].id, info.planets[0].id);
      o.setTitles("always");
      o.hit(0, 0);
    }
    if (tick === 490) assert.equal(info.bodies, count - 1);
    if (tick === 635) assert.ok(n && info.out === 1, "A phone needs no hover to show flights");
    if (tick === 720) {
      assert.ok(n && info.shocks === 2);
      assert.ok(info.planets.find(p => p.id === agents[2].id).bangAt > 10);
    }
    for (let i = 0; i < n; i++) {
      const k = 6 * i, x = width / 2 + s * rows[k], y = origin + s * rows[k + 1];
      for (let j = k; j < k + 6; j++) assert.ok(Number.isFinite(rows[j]));
      assert.ok(Number.isFinite(hues[i]));
      if (x < 0 || y < 0 || x > width || y > height) assert.fail(`${width}x${height} tick ${tick} grain ${i} at ${x},${y}`);
      if (i >= previousCount || rows[k + 2] <= 0 || prev[k + 2] <= 0) continue;
      const travel = Math.hypot(s * rows[k] - lastScale * prev[k], y - lastOrigin - lastScale * prev[k + 1]);
      if (travel > 9) assert.fail(`${width}x${height} / ${count} tick ${tick} grain ${i}/${n} moved ${travel} px from ${prev[k]},${prev[k+1]} to ${rows[k]},${rows[k+1]}`);
      maxTravel = Math.max(maxTravel, travel);
    }
    assert.equal(container.children.length, o.labels().length);
    for (const box of o.boxes()) {
      finite(box);
      assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.w <= width && box.y + box.h <= height);
      targets++;
    }
    for (const [i, l] of o.labels().entries()) {
      finite(l);
      assert.equal(container.children[i].textContent, l.text);
      const p = info.planets.find(p => p.id === l.id);
      const extent = l.id === agents[1].id ? 1.24 : 1.92;
      const top = origin + s * (p.last[1] - 6 + extent * p.last[3]) + 9;
      assert.ok(Math.abs(l.y - Math.max(4, Math.min(height - 4 - l.h, top))) < 0.001);
      assert.ok(l.x >= 4 && l.y >= 4 && l.x + l.w <= width - 4 && l.y + l.h <= height - 4);
      labels++;
    }
    prev.set(rows.subarray(0, n * 6));
    previousCount = n;
    lastOrigin = origin;
    lastScale = s;
    frames++;
    grains += n;
  }
  o.setView("off");
  assert.equal(presence.frame(12.5, 1 / 60).count, 0);
  o.setView("always");
  o.apply(agents);
  o.setLayerEnabled(false);  // Koi Pond swims its own agents: the layer stays for names and draws no grain.
  assert.equal(presence.frame(13, 1 / 60).count, 0);
  assert.equal(container.children.length, 0);
  o.setLayerEnabled(true);
  assert.equal(typeof presence.frame, "function");
  o.destroy();
  assert.equal(presence.frame, null);
}

for (const count of [6, 9]) {
  for (const size of [[360, 740], [390, 844], [412, 915]]) {
    mobile(...size, count);
    mobile(...size, count, true);
  }
  mobile(260, 150, count);
  mobile(390, 260, count, false, 110);
}
console.log(`Desktop matches. ${frames} frames, ${grains} rows, ${labels} labels, ${targets} targets, max travel ${maxTravel.toFixed(3)} px/tick`);
