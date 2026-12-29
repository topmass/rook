/* The phone's drawn marks: the bar's icons, Talk's faces, and the running dots that stand for flights.
 *
 * An icon is a plain vector drawing on a 24-unit grid with one stroke weight. A tap plays its own short move (a plane
 * takes off, a flap lifts), with anticipation, a small overshoot and a settle. At rest nothing runs.
 *
 * play(art) answers a touch. face(art, name) turns Talk's microphone into the
 * stop square or the voice wave, and wave(art, level, time) moves that wave. lanes(el, rows) draws flights as lines of
 * dots, and flash(el, id) lights one of them once. mount(root) draws every icon inside root.
 */
(() => {
  "use strict";

  const SVG = "http://www.w3.org/2000/svg";
  const OUT = "cubic-bezier(.22, 1, .36, 1)", BOTH = "cubic-bezier(.65, 0, .35, 1)", LEAVE = "cubic-bezier(.5, 0, .75, 0)";
  const reduced = () => window.RookMotion.reduced();

  // Each part: [tag, attributes, the point it turns and scales about, its transform at rest]. "tone" parts carry the
  // fill that depth and the chosen state use. A move is [part, keyframes, options], and part -1 is the whole drawing.
  const ICONS = {
    photo: {
      parts: [
        ["path", { class: "tone", d: "M8.1 5.9 9.2 4.4a2 2 0 0 1 1.6-.8h2.4a2 2 0 0 1 1.6.8l1.1 1.5h1.6a3 3 0 0 1 3 3v7.7a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3V8.9a3 3 0 0 1 3-3Z" }],
        ["circle", { cx: 12, cy: 12.7, r: 3.5 }, "12px 12.7px"],
        ["circle", { class: "solid", cx: 17.1, cy: 9.2, r: 0.95 }, "17.1px 9.2px"],
      ],
      // The iris closes and opens, and the flash goes.
      moves: [
        [-1, ["none", "scale(.93)", "scale(1.03)", "none"], { duration: 460, offset: [0, 0.22, 0.6, 1] }],
        [1, ["none", "scale(.36)", "scale(1.14)", "none"], { duration: 520, offset: [0, 0.3, 0.68, 1] }],
        [2, ["none", "scale(2.3)", "none"], { duration: 380, delay: 130, offset: [0, 0.3, 1] }],
      ],
    },
    type: {
      parts: [
        ["rect", { class: "tone", x: 2.7, y: 5.8, width: 18.6, height: 12.4, rx: 3.1 }],
        ...[6.9, 10.3, 13.7, 17.1].map((x) => ["circle", { class: "solid", cx: x, cy: 9.9, r: 1 }, `${x}px 9.9px`]),
        ["path", { d: "M8.6 14.3h6.8" }, "12px 14.3px"],
      ],
      // Four keys go down one after another, then the space bar.
      moves: [
        ...[1, 3, 2, 4].map((part, i) => [part, ["none", "translateY(1.5px) scale(.7)", "translateY(-.4px) scale(1.16)", "none"],
          { duration: 300, delay: i * 62, offset: [0, 0.34, 0.7, 1] }]),
        [5, ["none", "translateY(1.1px) scaleX(.72)", "scaleX(1.06)", "none"], { duration: 340, delay: 250, offset: [0, 0.34, 0.72, 1] }],
      ],
    },
    themes: {
      parts: [
        ["rect", { class: "tone", x: 9, y: 3.6, width: 6, height: 15.4, rx: 2.3 }, "12px 15.9px", "rotate(-36deg)"],
        ["rect", { class: "tone", x: 9, y: 3.6, width: 6, height: 15.4, rx: 2.3 }, "12px 15.9px", "rotate(36deg)"],
        ["rect", { class: "tone", x: 9, y: 3.6, width: 6, height: 15.4, rx: 2.3 }, "12px 15.9px"],
        ["circle", { class: "solid", cx: 12, cy: 15.8, r: 1 }, "12px 15.8px"],
      ],
      // The swatches fold behind the front one and fan out again.
      moves: [
        [0, ["rotate(-36deg)", "rotate(0deg)", "rotate(-43deg)", "rotate(-36deg)"], { duration: 620, offset: [0, 0.32, 0.72, 1] }],
        [1, ["rotate(36deg)", "rotate(0deg)", "rotate(43deg)", "rotate(36deg)"], { duration: 620, delay: 40, offset: [0, 0.32, 0.72, 1] }],
        [2, ["none", "translateY(.9px)", "translateY(-.5px)", "none"], { duration: 540, offset: [0, 0.3, 0.7, 1] }],
      ],
    },
    command: {
      parts: [
        ["rect", { class: "tone", x: 3.4, y: 3.4, width: 7.2, height: 9, rx: 2.3 }, "7px 7.9px"],
        ["rect", { class: "tone", x: 13.4, y: 3.4, width: 7.2, height: 5.6, rx: 2.3 }, "17px 6.2px"],
        ["rect", { class: "tone", x: 13.4, y: 11.6, width: 7.2, height: 9, rx: 2.3 }, "17px 16.1px"],
        ["rect", { class: "tone", x: 3.4, y: 15, width: 7.2, height: 5.6, rx: 2.3 }, "7px 17.8px"],
      ],
      // The four cards land one after another, clockwise.
      moves: [0, 1, 2, 3].map((part) => [part, ["none", "scale(.66)", "scale(1.09)", "none"],
        { duration: 400, delay: part * 52, offset: [0, 0.32, 0.7, 1] }]),
    },
    flights: {
      parts: [
        ["path", { class: "tone", d: "M20.7 3.3 3.9 9.2a.75.75 0 0 0-.07 1.38l6.55 3.04 3.04 6.55a.75.75 0 0 0 1.38-.07Z" }],
        ["path", { d: "M20.7 3.3 10.4 13.6" }],
      ],
      // The plane draws back, takes off to the upper right, and comes in again from the lower left.
      moves: [[-1, [
        { transform: "none", opacity: 1, easing: OUT },
        { transform: "translate(-2px,2px) rotate(-5deg)", opacity: 1, offset: 0.2, easing: LEAVE },
        { transform: "translate(13px,-13px) scale(.86)", opacity: 0, offset: 0.46, easing: "steps(1, end)" },
        { transform: "translate(-13px,13px) scale(.86)", opacity: 0, offset: 0.48, easing: OUT },
        { transform: "translate(.7px,-.7px)", opacity: 1, offset: 0.86, easing: BOTH },
        { transform: "none", opacity: 1 },
      ], { duration: 780 }]],
    },
    mailbox: {
      parts: [
        ["rect", { class: "tone", x: 2.9, y: 5.4, width: 18.2, height: 13.4, rx: 3.1 }],
        ["path", { d: "m4.1 7.4 6.2 5.1a2.7 2.7 0 0 0 3.4 0l6.2-5.1" }, "12px 7px"],
      ],
      // The flap lifts open and falls shut.
      moves: [
        [-1, ["none", "translateY(1px)", "translateY(-.6px)", "none"], { duration: 560, offset: [0, 0.3, 0.74, 1] }],
        [1, ["none", "scaleY(-1)", "scaleY(-.92)", "scaleY(1.14)", "none"], { duration: 640, offset: [0, 0.32, 0.46, 0.8, 1] }],
      ],
    },
    prs: {
      parts: [
        ["circle", { class: "tone", cx: 6.3, cy: 5.9, r: 2.5 }, "6.3px 5.9px"],
        ["circle", { class: "tone", cx: 6.3, cy: 18.1, r: 2.5 }, "6.3px 18.1px"],
        ["circle", { class: "tone", cx: 17.7, cy: 18.1, r: 2.5 }, "17.7px 18.1px"],
        ["path", { d: "M6.3 8.4v7.2" }],
        ["path", { pathLength: 1, "stroke-dasharray": "1 1", d: "M17.7 15.6V9.9a4 4 0 0 0-4-4h-2" }],
        ["path", { d: "m13.7 3.1-2.8 2.8 2.8 2.8" }, "11px 5.9px"],
      ],
      // The branch leaves its node, runs up and lands in the line.
      moves: [
        [2, ["none", "scale(.7)", "scale(1.1)", "none"], { duration: 360, offset: [0, 0.32, 0.7, 1] }],
        [4, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 420, delay: 70, easing: OUT, fill: "backwards" }],
        [5, [{ transform: "translateX(4px)", opacity: 0 }, { transform: "translateX(-1.2px)", opacity: 1, offset: 0.7 }, { transform: "none", opacity: 1 }],
          { duration: 320, delay: 230, easing: OUT, fill: "backwards" }],
        [0, ["none", "scale(1.28)", "none"], { duration: 360, delay: 360, offset: [0, 0.34, 1] }],
      ],
    },
    work: {
      parts: [
        ["path", { d: "M8.5 7.3V6.1a2.3 2.3 0 0 1 2.3-2.3h2.4a2.3 2.3 0 0 1 2.3 2.3v1.2" }],
        ["rect", { class: "tone", x: 2.9, y: 7.3, width: 18.2, height: 12.4, rx: 3.1 }, "12px 19.7px"],
        ["path", { d: "M3 12.2a21 21 0 0 0 18 0" }],
        ["path", { d: "M12 13v2.5" }, "12px 14.2px"],
      ],
      // Picked up by the handle: the case follows a moment later and sets down.
      moves: [
        [0, ["none", "translateY(1px)", "translateY(-2.6px)", "translateY(.4px)", "none"], { duration: 560, offset: [0, 0.16, 0.42, 0.8, 1] }],
        ...[1, 2, 3].map((part) => [part, ["none", "translateY(-1.7px)", "translateY(.4px)", "none"], { duration: 500, delay: 80, offset: [0, 0.36, 0.76, 1] }]),
      ],
    },
    talk: {
      parts: [
        ["rect", { class: "capsule" }],
        ["path", { class: "cradle", d: "M5.5 11.3a6.5 6.5 0 0 0 13 0M12 17.8v3" }, "12px 12px"],
        ["path", { class: "voice", d: "" }],
      ],
      moves: [[-1, ["none", "scale(.84)", "scale(1.05)", "none"], { duration: 420, offset: [0, 0.26, 0.66, 1] }]],
    },
  };

  const drawn = new WeakMap();  // The .art element: { svg, parts, playing }.

  function draw(art) {
    if (drawn.has(art)) return drawn.get(art);
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "glyph");
    const parts = ICONS[art.dataset.art].parts.map(([tag, attributes, origin, rest]) => {
      const part = document.createElementNS(SVG, tag);
      for (const [name, value] of Object.entries(attributes)) part.setAttribute(name, value);
      if (origin) part.style.transformOrigin = origin;
      if (rest) part.style.transform = rest;
      svg.append(part);
      return part;
    });
    art.replaceChildren(svg);
    const glyph = { svg, parts, playing: [] };
    drawn.set(art, glyph);
    return glyph;
  }

  // The icon answers a touch. While it still moves, another call changes nothing, so a tap plays one move.
  function play(art) {
    if (!art || reduced()) return;
    const glyph = draw(art);
    if (glyph.playing.some((move) => move.playState === "running")) return;
    glyph.playing = ICONS[art.dataset.art].moves.map(([part, frames, { offset, ...timing }]) => {
      const steps = frames.map((frame, i) => (typeof frame === "string"
        ? { transform: frame, offset: offset[i], easing: i ? BOTH : OUT } : frame));
      return (part < 0 ? glyph.svg : glyph.parts[part]).animate(steps, timing);
    });
  }

  const face = (art, name) => { if (art && art.dataset.face !== name) art.dataset.face = name; };

  // Talk's wave: one path of round-capped bars about the drawing's middle, taller where the voice is louder.
  const BARS = 11, PITCH = 4.1;
  function wave(art, level, time) {
    const path = draw(art).parts[2];
    let d = "";
    for (let i = 0; i < BARS; i++) {
      const from = (i - (BARS - 1) / 2) / ((BARS - 1) / 2);  // -1 to 1 across the wave.
      const body = 1 - 0.62 * from * from;
      const sway = 0.62 + 0.38 * Math.sin(time * (5.1 + 1.7 * Math.sin(i * 2.4)) + i * 1.9);
      const half = 0.5 + 0.9 * body * (0.5 + 0.5 * Math.sin(time * 2.6 - i * 0.62)) + 10 * level * body * sway;
      d += `M${(12 + from * PITCH * (BARS - 1) / 2).toFixed(2)} ${(12 - half).toFixed(2)}v${(2 * half).toFixed(2)}`;
    }
    path.setAttribute("d", d);
  }

  // Flights as lines of dots: one line each, a light running along it while the flight works. A flight that needs the
  // owner holds still and glows. rows: [{ id, state, agent }]. Kept lines keep their place in the run.
  function lanes(el, rows) {
    const old = new Map([...el.children].map((lane) => [lane.dataset.id, lane]));
    el.replaceChildren(...rows.map(({ id, state, agent }) => {
      const lane = old.get(id) ?? document.createElement("i");
      lane.dataset.id = id;
      lane.dataset.state = state;
      lane.dataset.agent = agent || "";
      return lane;
    }));
  }

  // Rook wrote to a flight, or heard from it: its line lights up once.
  function flash(el, id) {
    const lane = [...el.children].find((lane) => lane.dataset.id === id);
    if (lane && !reduced()) lane.animate([{ backgroundColor: "oklch(91% .075 83)" }, {}], { duration: 900, easing: OUT });
  }

  // The family a flight's agent belongs to, for "Color each flight by its agent".
  function agentOf(flight) {
    const name = `${flight.agent ?? ""} ${flight.model ?? ""}`.toLowerCase();
    return /codex|gpt|\bsol\b/.test(name) ? "codex" : /claude|opus|sonnet|haiku|fable/.test(name) ? "claude"
      : /antigravity|gemini|neon/.test(name) ? "antigravity" : "other";
  }

  const mount = (root = document) => { for (const art of root.querySelectorAll(".art")) draw(art); };

  window.RookGlyphs = { play, face, wave, lanes, flash, agentOf, mount };
})();
