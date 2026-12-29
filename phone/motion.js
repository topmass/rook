/* Rook phone motion: one set of springs for everything that moves, and the helpers that use them.
 * Loaded before presence.js, app.js and command.js. Every spring has a mass of 1: k is stiffness, c is damping.
 * The same springs also exist as CSS linear() curves (see tokens.css), so compositor animations match live ones.
 */
(() => {
  "use strict";

  const SPRINGS = {
    camera: { k: 150, c: 24.5 },  // Rook, the ring and the two views move together. Never overshoots.
    sheet: { k: 300, c: 32 },  // Sheets, the composer, the toast and the flying title.
    settle: { k: 420, c: 36 },  // Lists closing a gap, content making room.
    press: { k: 900, c: 46 },  // Talk coming back after a press.
  };

  const calm = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };
  const reduced = () => Boolean(calm.matches);
  const mix = (a, b, t) => a + (b - a) * t;
  const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
  // Past an edge a dragged surface follows the finger less and less.
  const rubber = (over, room) => (over * room * 0.55) / (room + 0.55 * over);
  // Where a flick comes to rest: the current position plus velocity * 0.499, velocity in units per second.
  const project = (velocity) => (velocity * 0.998) / (1 - 0.998) / 1000;

  // A live spring. A finger can hold it (held), throw it (to with a velocity), or set it (jump).
  class Spring {
    constructor(value, kind = "camera") {
      this.value = this.target = value;
      this.velocity = 0;
      this.held = false;
      Object.assign(this, SPRINGS[kind] ?? SPRINGS.camera);
    }
    to(target, velocity) {
      this.target = target;
      if (velocity !== undefined) this.velocity = velocity;
    }
    jump(value) {
      this.value = this.target = value;
      this.velocity = 0;
    }
    get moving() {
      return this.held || this.value !== this.target || this.velocity !== 0;
    }
    // Stepped at 240 Hz inside each frame, so a slow frame never changes the curve.
    step(dt) {
      if (this.held) return;
      if (reduced()) return this.jump(this.target);
      for (let left = Math.min(dt, 0.064); left > 0; left -= 1 / 240) {
        const h = Math.min(left, 1 / 240);
        this.velocity += (this.k * (this.target - this.value) - this.c * this.velocity) * h;
        this.value += this.velocity * h;
      }
      if (Math.abs(this.velocity) < 0.002 && Math.abs(this.target - this.value) < 0.0005) this.jump(this.target);
    }
  }

  // The same spring as a CSS easing and duration, worked out from k and c.
  const cache = {};
  function easing(kind) {
    if (cache[kind]) return cache[kind];
    const { k, c } = SPRINGS[kind] ?? SPRINGS.settle;
    let x = 0, v = 0, t = 0;
    const path = [0];
    while (t < 2 && (Math.abs(1 - x) > 0.001 || Math.abs(v) > 0.01)) {
      v += (k * (1 - x) - c * v) / 1000;
      x += v / 1000;
      t += 0.001;
      path.push(x);
    }
    const stops = 32;
    const points = Array.from({ length: stops + 1 }, (_, i) => +path[Math.round((i / stops) * (path.length - 1))].toFixed(4));
    points[stops] = 1;
    return (cache[kind] = { easing: `linear(${points.join(", ")})`, duration: Math.round(t * 1000) });
  }

  // A compositor animation on a spring curve. Reduced motion lands at once.
  function animate(el, frames, kind = "settle", extra = {}) {
    if (!el?.animate) return { finished: Promise.resolve(), cancel() {} };
    return el.animate(frames, reduced() ? { duration: 1 } : { ...easing(kind), fill: "backwards", ...extra });
  }

  // A 3D icon plays its sheet once: 48 frames in 8 columns, at 60 a second. The first and last frames are its resting
  // pose. A tap while it plays changes nothing, so the motion always settles.
  const SHEET = Array.from({ length: 49 }, (_, i) => ({
    offset: i / 48, easing: "step-end",
    backgroundPosition: `${((i % 48 % 8) / 7) * 100}% ${(Math.floor((i % 48) / 8) / 5) * 100}%`,
  }));
  function play(art, delay = 0) {
    if (!art?.animate || reduced() || art.getAnimations().some((a) => a.id === "play")) return;
    art.animate(SHEET, { id: "play", duration: 800, delay });
  }

  // Change layout once, then slide: remember where each element is, let the page change, and play the difference.
  function glide(els, change, kind = "settle") {
    const from = els.map((el) => el.getBoundingClientRect().top);
    change();
    els.forEach((el, i) => {
      if (!el.isConnected) return;
      const gap = from[i] - el.getBoundingClientRect().top;
      if (Math.abs(gap) > 0.5) animate(el, [{ transform: `translateY(${gap}px)` }, { transform: "none" }], kind);
    });
  }

  // Everything after an element up to a stop element: what moves when it grows or shrinks.
  function below(el, stop) {
    const out = [];
    for (let node = el; node && node !== stop; node = node.parentElement) {
      for (let n = node.nextElementSibling; n; n = n.nextElementSibling) out.push(n);
    }
    return out;
  }

  // The contract's fold: .fold[data-open] > .fold-inner. The row switches at once (no layout per frame), the content
  // after it glides into place, and the opened parts drop in, up to 8 of them, 28 ms apart.
  function fold(el, open, { stop = null, animateIn = true } = {}) {
    if (!el) return;
    const isOpen = Boolean(open);
    const apply = () => {
      el.dataset.open = isOpen ? "true" : "false";
      if ("inert" in el) el.inert = !isOpen;
      else if (isOpen) el.removeAttribute("inert");
      else el.setAttribute("inert", "");
    };
    if (!stop || reduced()) apply();
    else glide(below(el, stop), apply);
    if (isOpen && animateIn && !reduced()) {
      const inner = el.querySelector(":scope > .fold-inner") ?? el;
      [...inner.children].slice(0, 8).forEach((part, i) => animate(part,
        [{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }], "settle", { delay: 40 + i * 28 }));
    }
  }

  // A list redraw that keeps its rows in view: kept rows glide from where they were, new rows rise 14 px, 30 ms apart.
  // key(el) names a row; find() lists the rows; change() redraws.
  function settleList(find, key, change) {
    const was = new Map(find().map((el) => [key(el), el.getBoundingClientRect()]));
    change();
    let fresh = 0;
    for (const el of find()) {
      const old = was.get(key(el));
      if (!old) {
        if (fresh < 8) animate(el, [{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }],
          "settle", { delay: fresh++ * 30 });
        continue;
      }
      const now = el.getBoundingClientRect();
      const dx = old.left - now.left, dy = old.top - now.top;
      if (Math.abs(dx) + Math.abs(dy) > 1) animate(el, [{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }]);
    }
  }

  // A sheet that rises from the bottom. It follows the finger, keeps its speed when let go, gives a little past the
  // top, and closes when it would land under 60% open. It runs its own frames while it moves.
  const sheets = [];
  class Sheet {
    constructor(el, { onmove = () => {}, onclose = null } = {}) {
      Object.assign(this, { el, onmove, onclose, spring: new Spring(0, "sheet"), shown: false, frame: 0, last: 0 });
      sheets.push(this);
      let grip = null;
      const size = () => Math.max(1, el.offsetHeight - 40);
      el.addEventListener("pointerdown", (e) => {
        const body = e.target.closest(".body");
        if (e.target.closest(".foot, [data-pan], input, textarea") || (body && body.scrollTop > 0)) return;
        grip = { y: e.clientY, at: this.spring.value, t: e.timeStamp, v: 0, last: e.clientY, body };
      });
      el.addEventListener("pointermove", (e) => {
        if (!grip) return;
        if (!grip.on) {
          const dy = e.clientY - grip.y;
          if (Math.abs(dy) < 8) return;
          if (grip.body && dy < 0) { grip = null; return; }
          grip.on = true;
          grip.y = e.clientY;
          try { el.setPointerCapture(e.pointerId); } catch { /* The pointer already left. */ }
          this.spring.held = true;
          this.run();
          return;
        }
        const raw = grip.at - (e.clientY - grip.y) / size();
        this.spring.jump(raw > 1 ? 1 + rubber((raw - 1) * size(), 120) / size() : raw);
        this.spring.held = true;
        grip.v = mix(grip.v, (e.clientY - grip.last) / Math.max(1, e.timeStamp - grip.t), 0.6);
        grip.last = e.clientY;
        grip.t = e.timeStamp;
        this.paint();
      });
      const letGo = () => {
        const v = grip?.on ? (-grip.v * 1000) / size() : null;
        grip = null;
        if (v === null) return;
        this.spring.held = false;
        if (this.spring.value + project(v) < 0.6) this.close(v); else this.spring.to(1, v);
        this.run();
      };
      el.addEventListener("pointerup", letGo);
      el.addEventListener("pointercancel", letGo);
      // A touch pull would start the page's own pan, which cancels the pointer, so only the grab bar could close the
      // sheet. Hold the pan back while the sheet has the finger, or while a pull goes down from the top of the body.
      let start = null;
      el.addEventListener("touchstart", (e) => { start = { clientX: e.touches[0].clientX, clientY: e.touches[0].clientY }; }, { passive: true });
      el.addEventListener("touchmove", (e) => {
        if (!grip || !start || !e.cancelable) return;
        const dx = e.touches[0].clientX - start.clientX, dy = e.touches[0].clientY - start.clientY;
        if (grip.on || (Math.abs(dy) > 4 && Math.abs(dy) > Math.abs(dx) && (dy > 0 || !grip.body))) e.preventDefault();
      }, { passive: false });
    }
    open() {
      if (!this.shown) this.from = document.activeElement;
      this.shown = true;
      this.el.style.visibility = "visible";
      this.el.tabIndex = -1;
      this.el.focus({ preventScroll: true });
      this.spring.to(1);
      this.run();
    }
    close(v) {
      if (!this.shown) return;
      this.shown = false;
      this.spring.to(0, v);
      this.run();
      this.onclose?.();
      this.from?.focus?.({ preventScroll: true });
    }
    run() {
      if (this.frame) return;
      this.last = performance.now();
      const tick = (now) => {
        const dt = clamp((now - this.last) / 1000, 0, 0.05);
        this.last = now;
        this.spring.step(dt);
        this.paint();
        this.frame = this.spring.moving ? requestAnimationFrame(tick) : 0;
      };
      this.frame = requestAnimationFrame(tick);
    }
    paint() {
      const v = this.spring.value, size = Math.max(1, this.el.offsetHeight - 40);
      this.el.style.transform = `translate3d(0,${((1 - v) * size + (v > 0.001 ? 0 : 60)).toFixed(2)}px,0)`;
      this.el.style.visibility = v > 0.001 ? "visible" : "hidden";
      this.el.inert = !this.shown;
      this.onmove(clamp(v));
    }
  }

  window.RookMotion = {
    // Durations and curves for CSS-side motion. fold takes settle, sheet takes sheet, tab takes camera.
    springs: {
      fold: { durationMs: easing("settle").duration, easing: easing("settle").easing },
      sheet: { durationMs: easing("sheet").duration, easing: easing("sheet").easing },
      tab: { durationMs: easing("camera").duration, easing: easing("camera").easing },
      camera: { ...SPRINGS.camera }, settle: { ...SPRINGS.settle }, press: { ...SPRINGS.press },
    },
    SPRINGS, Spring, Sheet, sheets, easing, animate, play, glide, below, fold, settleList,
    mix, clamp, smooth, rubber, project, reduced, calm,
  };
})();
