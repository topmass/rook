// Phone flight layer. create({ presence, canvas, labels, anchorTop, onRoster, onEffect }) attaches to RookPresence.
// Feed apply(flights), send(ids or send rows), pulse(id, way), setMood(mood, kind),
// setView, setTitles and setColors from the snapshot and live overlay. setLayerEnabled(false)
// yields the layer to the koi theme: the names then follow Koi Pond's own placements (RookDust.layout).
// fit(width, height, anchorTop, camera), labels and hit use canvas-local CSS pixels. setCamera({s, cy, rx, ry})
// updates both layers. Pass null to reset. onRoster(roster) hears Koi Pond's agents and ring whenever they change,
// and onEffect({kind, id}) each launch, send, report and return, for RookDust.roster and RookDust.effect.
// A hit on the loop opens hover mode. A planet tap selects its title and returns its id.
// info() reports the underlying flights. destroy() releases the layer and its labels.
"use strict";

window.RookOrrery = (() => {
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
  const REST_Y = -6;  // The resting loop's centre below Rook's, in form units: the ring circles it.
  const FONT = "550 13px/17px var(--sans)";
  const BASE = { devs: 0.88, "koi-pond": 0.67, neo: 0.84 };

  function fit(width, height, anchorTop = null, camera = null) {
    const cx = width / 2, cy = camera?.cy ?? anchorTop ?? height / 2, s = camera?.s ?? 1;
    const half = Math.min(cy - 6 * s, height - cy + 6 * s);
    // Keep room on both sides for condensing grains and the outermost moons.
    const change = window.RookDust?.changing();
    const base = change ? BASE[change.from] + (BASE[change.to] - BASE[change.from]) * change.progress
                        : BASE[window.RookDust?.theme() ?? "devs"];
    const margin = Math.max(22, 65 * base * s);
    const rx = Math.max(0, Math.min(camera?.rx ?? cx - Math.max(margin, Math.min(58, cx / 4)), cx - 22));
    const ry = Math.max(0, Math.min(camera?.ry ?? Math.min(190, half - margin), half - 22));
    const scale = Math.max(0, Math.min(base, (cx - rx) / (40 * s), (half - ry) / (40 * s)));
    return { width, height, cx, cy, rx, ry, s, scale, open: rx > 0 && ry > 0, span: 2 * Math.PI };
  }

  // A stable 32-bit seed for an id, as the flights hash theirs.
  function seedOf(id) {
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    return h >>> 0;
  }

  function create({ presence = window.RookPresence, canvas = document.getElementById("dust"),
                    labels = null, anchorTop = null, onRoster = null, onEffect = null } = {}) {
    const flights = RookFlights.create({ mobile: true });
    const ctx = { resting: true, thinking: false, drawable: true };
    let now = 0, enabled = true, boxes = [], geometry, camera = null, sequence = 0, rosterKey = "";
    const lean = new Map();
    const known = new Map();  // Flight id: { name, family, children, landed }, in the snapshot's order.
    const measurer = document.createElement("canvas").getContext?.("2d");
    if (measurer) measurer.font = FONT.replace("var(--sans)", getComputedStyle(canvas).getPropertyValue("--sans"));
    const textWidth = text => Math.min(112, 12 + (measurer?.measureText(text).width ?? text.length * 7));
    const labelWidth = (name, asking) => Math.max(textWidth(name), asking ? textWidth("Needs you") : 0);
    document.fonts?.ready.then(() => {
      for (const k of known.values()) k.width = labelWidth(k.name, k.asking);
    });
    const { width: startWidth, height: startHeight } = canvas.getBoundingClientRect();
    const size = { width: startWidth, height: startHeight };  // Kept by the observer: no layout read a frame.
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(([entry]) => {
      size.width = entry.contentRect.width;
      size.height = entry.contentRect.height;
    }) : null;
    observer?.observe(canvas);
    const NONE = { rows: null, hues: null, count: 0, offsetY: 0 };

    let homeAt = null, leaving = false;
    // Copy before WebGL releases the drawing buffer: one planet a frame while Rook rests at Home, so a copy never
    // lands in the middle of a camera move. A planet still without a portrait gets one as the camera leaves.
    function capture(source, dpr) {
      const theme = RookDust.theme(), koi = theme === "koi-pond";
      const { cx, cy, s } = geometry;
      let changed = false;
      function copy(id, x, y, radius) {
        const cache = known.get(id)?.portraits;
        if (changed || !cache || cache[theme] || !radius) return;
        const reach = radius * (koi ? 1.4 : 2.05) * s;
        const image = cache[theme] ?? document.createElement("canvas");
        image.width = image.height = 162;
        image.getContext("2d").drawImage(source, (cx + x * s - reach) * dpr, (cy + y * s - reach) * dpr,
                                         2 * reach * dpr, 2 * reach * dpr, 0, 0, 162, 162);
        cache[theme] = image;
        changed = true;
      }
      if (koi) {
        for (const p of RookDust.layout()?.placements ?? []) {
          if (p.label_alpha >= 0.89) copy(p.id, p.x, p.y, p.radius);
        }
      } else {
        const info = flights.info();
        for (const p of info.planets) {
          if (p.last && (leaving || p.nameA === 1)) copy(p.id, p.last[0], p.last[1] + REST_Y, p.last[3]);
        }
      }
      if (changed) window.dispatchEvent(new Event("rook-portraits"));
    }

    function portraits(paint) {
      const theme = RookDust.theme();
      for (const [id, k] of known) {
        const image = k.portraits[theme];
        if (image) paint(id, image, 0, 0, image.width);
      }
    }

    function drawLabels(list) {
      boxes = list;
      if (!labels) return;
      while (labels.children.length > list.length) labels.lastElementChild.remove();
      list.forEach(({ id, text, asking, x, y, w, h, alpha }, i) => {
        let node = labels.children[i];
        if (!node) {
          node = document.createElement("button");
          node.onclick = () => window.RookCommand?.openFlight(node.value, node);
          node.style.cssText = "position:absolute;inset:0 auto auto 0;" +
            `white-space:nowrap;overflow:clip;text-overflow:ellipsis;text-align:center;font:${FONT};color:var(--ivory);` +
            "text-shadow:0 0 6px var(--obsidian),0 0 12px var(--obsidian)";
          labels.append(node);
        }
        if (node.textContent !== text) node.textContent = text;
        if (node.value !== id) node.value = id;
        const cls = asking ? "asking" : "";
        if (node.className !== cls) node.className = cls;
        node.style.inlineSize = w + "px";
        node.style.blockSize = h + "px";
        node.style.transform = `translate(${x}px,${y}px)`;
        node.style.opacity = alpha;
      });
    }

    // The flights' names, or Koi Pond's while it swims: each placement carries its label's span and top.
    function nameList(width, height) {
      const { cx, cy, s, open } = geometry;
      const dust = window.RookDust;
      const fade = dust?.labelAlpha?.() ?? 1;
      const list = [];
      if (!open || !fade) return list;
      if (dust?.labelTheme?.() === "koi-pond") {
        for (const p of dust.layout()?.placements ?? []) {
          const { name: text, width: w, asking } = known.get(p.id) ?? {};
          if (!text || p.label_alpha <= 0.01) continue;
          const h = asking ? 32 : 17, above = p.label_top < p.y;
          const gap = p.moons ? 8 : 0;
          const x = clamp(cx + s * (p.label_left + p.label_right) / 2 - w / 2, 4, width - w - 4);
          const y = clamp(cy + s * p.label_top + (above ? 17 - h - gap : gap), 4, height - h - 4);
          list.push({ id: p.id, text, asking, x, y, w, h, alpha: Math.min(1, p.label_alpha / 0.9) * fade });
        }
        return list;
      }
      if (!enabled) return list;
      for (const l of flights.labels) {
        if (l.kind !== "name") continue;
        const { width: w = textWidth(l.text), asking } = known.get(l.id) ?? {};
        const h = asking ? 32 : 17;
        const x = clamp(cx + s * l.x - w / 2, 4, width - w - 4);
        const y = clamp(cy + s * l.y, 4, height - h - 4);
        list.push({ id: l.id, text: l.text, asking, x, y, w, h, alpha: l.a * fade });
      }
      return list;
    }

    // Koi Pond's agents and ring in form units about Rook, as scripts/particles-web Theme::roster takes them.
    function koiRoster() {
      const { width, cx, rx, ry, s, scale } = geometry;
      const agents = [...known].slice(0, 16).map(([id, k]) => ({
        id, family: k.family, seed: seedOf(id), children: k.children, landed: k.landed,
        name_half: k.name ? k.width / s / 2 : 0,
      }));
      return { agents, hero_y: REST_Y, fit: { scale, rx: rx / s, ry: ry / s, x: 0, y: REST_Y,
                                              left: -cx / s, right: (width - cx) / s } };
    }

    function frame(t) {
      now = t;
      const { width, height } = observer ? size : canvas.getBoundingClientRect();
      // RookPresence's camera carries the theme's balance. A page without one keeps the camera it was given.
      const lens = typeof presence.camera === "function" ? presence.camera() ?? camera : camera;
      geometry = fit(width, height, anchorTop, lens);
      const { rx, ry, s } = geometry;
      if (onRoster) {
        const roster = koiRoster();
        const key = JSON.stringify(roster, (k, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v));
        if (key !== rosterKey) {
          rosterKey = key;
          onRoster(roster);
        }
      }
      ctx.mobile = { ...geometry, rx: rx / s, ry: ry / s, labels: boxes };
      const result = enabled ? flights.step(t, ctx) : NONE;
      result.afterDraw = null;
      result.portraits = null;
      const home = camera?.s === 1 && window.RookDust && !RookDust.changing();
      leaving = (homeAt !== null || leaving) && !home && !RookDust.changing();
      homeAt = home ? homeAt ?? t : null;
      if (leaving || (home && t - homeAt >= 1)) {
        leaving = leaving && (camera?.s ?? 1) > 0.8;
        for (const k of known.values()) {
          if (!k.landed && !k.portraits[RookDust.theme()]) {
            result.afterDraw = capture;
            if (enabled) result.portraits = flights.portraitFrame(t);
            break;
          }
        }
      }
      const list = nameList(width, height);
      const targets = list.map(() => 0);
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if (Math.abs(a.y - b.y) >= a.h + 12) continue;
        const distance = b.x + b.w / 2 - (a.x + a.w / 2);
        const overlap = (a.w + b.w) / 2 + 12 - Math.abs(distance);
        if (overlap <= 0) continue;
        const shift = distance > 0 ? overlap / 2 : -overlap / 2;
        targets[i] -= shift;
        targets[j] += shift;
      }
      for (const id of lean.keys()) if (!list.some(l => l.id === id)) lean.delete(id);
      list.forEach((l, i) => {
        const old = lean.get(l.id) ?? 0, dx = old + 0.12 * (targets[i] - old);
        lean.set(l.id, dx);
        l.x = clamp(l.x + dx, 4, width - l.w - 4);
      });
      drawLabels(list);
      return result;
    }

    function targets() {
      if (!geometry?.open) return [];
      const { cx, cy, s } = geometry;
      if (!enabled) {  // Koi Pond: a tap lands on a fish.
        return (window.RookDust?.layout()?.placements ?? []).map((p) => {
          const r = Math.max(11, s * p.radius);
          return { id: p.id, x: cx + s * p.x - r, y: cy + s * p.y - r, w: 2 * r, h: 2 * r };
        });
      }
      return flights.boxes().map(([id, x, y, w, h]) => ({
        id, x: cx + s * x, y: cy + s * y, w: s * w, h: s * h,
      }));
    }

    function hit(x, y) {
      if (!geometry?.open) return null;
      const { cx, cy, s } = geometry;
      let id = null, nearest = Infinity;
      for (const box of targets()) {
        const { w, h } = box, dx = x - box.x - w / 2, dy = y - box.y - h / 2;
        const d = dx * dx + dy * dy;
        if (Math.abs(dx) <= w / 2 && Math.abs(dy) <= h / 2 && d < nearest) {
          id = box.id;
          nearest = d;
        }
      }
      if (enabled) flights.pointer(Math.abs(x - cx) <= 65 * s && Math.abs(y - cy + 6 * s) <= 32 * s, id, now);
      else onEffect?.({ kind: "hover", id: id ?? "" });
      presence.wake?.();
      return id;
    }

    // The flights' layer stays on for the names and the roster, and draws no grain while Koi Pond swims its own.
    function setLayerEnabled(on) {
      if (enabled === on) return;
      enabled = on;
      presence.wake?.();
    }

    presence.setLayer(frame);
    return {
      setCamera(value) {
        camera = value;
        if (typeof presence.setCamera === "function") presence.setCamera(value);
      },
      apply(items) {
        const list = (Array.isArray(items) ? items : []).filter(f => f && typeof f === "object" && f.id);
        const ids = new Set(list.map(f => String(f.id)));
        for (const [id, k] of known) {
          if (!ids.has(id) && !k.landed) onEffect?.({ kind: "complete", id });
          if (!ids.has(id)) known.delete(id);
        }
        for (const f of list) {
          const id = String(f.id), old = known.get(id), landed = f.state === "landed";
          const name = String(f.name || f.title || "");
          const family = RookFlights.hueOf(f.model, f.agent);
          const children = Array.isArray(f.children) ? Math.min(6, f.children.length) : 0;
          const portraits = old?.family === family && old.children === children ? old.portraits : {};
          const asking = f.state === "asking";
          const width = labelWidth(name, asking);
          known.set(id, { name, width, asking, family, children, landed, portraits });
          if (!old && !landed) onEffect?.({ kind: "launch", id });
          else if (old && !old.landed && landed) onEffect?.({ kind: "complete", id });
        }
        flights.apply(items.map(f => f && ({ ...f, name: f.name || f.title })), now);
        presence.wake?.();
      },
      send(items) {
        const rows = items.map(e => typeof e === "string" ? { id: `tap-${++sequence}`, flight: e, name: e } : e);
        for (const e of rows) if (e && known.has(String(e.flight ?? e.id))) onEffect?.({ kind: "send", id: String(e.flight ?? e.id) });
        flights.send(rows, now);
        presence.wake?.();
      },
      pulse(id, way) {
        if (way === "in" && known.has(String(id))) onEffect?.({ kind: "report", id: String(id) });
        flights.pulse(id, way, now);
        presence.wake?.();
      },
      setMood(mood, kind) {
        ctx.resting = mood === "resting" || mood === "quiet";
        ctx.thinking = mood === "thinking";
        ctx.drawable = mood !== "dark";
        ctx.form = kind;
      },
      setView(v) { flights.setView(v); presence.wake?.(); },
      setTitles: flights.setTitles,
      setColors(on) {
        if (on !== ctx.colors) for (const k of known.values()) k.portraits = {};
        ctx.colors = on;
        flights.setColors(on);
      },
      portraits, setLayerEnabled, fit, hit, boxes: targets, labels: () => boxes, info: flights.info,
      roster: () => (geometry ? koiRoster() : null),
      destroy() {
        observer?.disconnect();
        drawLabels([]);
        presence.setLayer(null);
      },
    };
  }

  return { create, fit };
})();
