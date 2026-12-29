/* The phone's drawn marks: the bar's icons, Talk's faces, and the running dots that stand for flights.
 *
 * An icon is a plain vector drawing on a 24-unit grid with one stroke weight. A tap plays its own short story (a plane
 * takes off, a flap lifts), told in the theme's material. At rest nothing runs. Each icon is two drawings, one over the
 * other: in line, and filled with the theme's material for the place the owner chose.
 *
 * play(art) answers a touch. choose(art, on) fills the icon or empties it. face(art, name) turns Talk's microphone into
 * the stop square, or away for the send arrow. lanes(el, rows) draws flights as lines of dots, and flash(el, id) lights
 * one of them once. mount(root) draws every icon inside root.
 */
(() => {
  "use strict";

  const SVG = "http://www.w3.org/2000/svg";
  const OUT = "cubic-bezier(.22, 1, .36, 1)", SOFT = "cubic-bezier(.45, 0, .25, 1)", ARRIVE = "cubic-bezier(.16, 1, .3, 1)", GO = "cubic-bezier(.55, 0, .85, .3)";
  const reduced = () => window.RookMotion.reduced();
  const theme = () => document.documentElement.dataset.theme || "devs";
  const PACE = { "koi-pond": 1.16 };  // Water slows a move. Metal and light do not.

  const at = (x, y) => `${x}px ${y}px`;
  const polar = (cx, cy, r, a) => `${(cx + r * Math.cos(a * Math.PI / 180)).toFixed(2)} ${(cy + r * Math.sin(a * Math.PI / 180)).toFixed(2)}`;
  const BLADES = [0, 1, 2, 3, 4, 5].map((k) => `M${polar(12, 12.7, 3.3, k * 60)}L${polar(12, 12.7, 1.25, k * 60 + 82)}`).join("");

  /* parts: [tag, attributes, the point it turns about, its transform at rest].
     tone: a face. in: a line on a face. out: a line in the open. solid: a dot on a face. ghost: seen only while it moves.
     moves: [part, [[ms, pose, easing to the next], ...]]. Part -1 is the whole drawing. land: when the fill comes in. */
  const MARKS = {
    photo: {
      land: 170,
      parts: [
        ["path", { class: "tone", d: "M8.1 5.9 9.2 4.4a2 2 0 0 1 1.6-.8h2.4a2 2 0 0 1 1.6.8l1.1 1.5h1.6a3 3 0 0 1 3 3v7.7a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3V8.9a3 3 0 0 1 3-3Z" }],
        ["circle", { class: "in", cx: 12, cy: 12.7, r: 3.5 }, at(12, 12.7)],
        ["path", { class: "in ghost", d: BLADES, "stroke-width": 1.05 }, at(12, 12.7)],
        ["circle", { class: "solid", cx: 17.1, cy: 9.2, r: .95 }, at(17.1, 9.2)],
        ["path", { class: "in ghost", d: "M17.1 7.2v-1M17.1 11.2v1M15.1 9.2h-1M19.1 9.2h1", "stroke-width": 1.1 }, at(17.1, 9.2)],
      ],
      // The iris turns shut and opens again as the flash goes. The body takes the recoil.
      moves: [
        [-1, [[0, "none"], [120, "translateY(.7px) scale(.95)", ARRIVE], [330, "translateY(-.6px) scale(1.03)"], [600, "none"]]],
        [1, [[0, "none"], [190, "scale(.8)", ARRIVE], [440, "scale(1.1)"], [660, "none"]]],
        [2, [[0, { opacity: 0, transform: "rotate(-80deg) scale(1)" }], [90, { opacity: 1, transform: "rotate(-40deg) scale(1)" }], [210, { opacity: 1, transform: "rotate(10deg) scale(.62)" }, ARRIVE], [430, { opacity: .9, transform: "rotate(74deg) scale(1.05)" }], [600, { opacity: 0, transform: "rotate(96deg) scale(1.1)" }]]],
        [3, [[0, "none"], [190, "none"], [280, "scale(1.75)", ARRIVE], [620, "none"]]],
        [4, [[0, { opacity: 0, transform: "scale(.3)" }], [200, { opacity: 0, transform: "scale(.4)" }], [290, { opacity: 1, transform: "scale(1)" }, ARRIVE], [560, { opacity: 0, transform: "scale(1.45)" }]]],
      ],
    },
    type: {
      land: 330,
      parts: [
        ["rect", { class: "tone", x: 2.7, y: 5.8, width: 18.6, height: 12.4, rx: 3.1 }, at(12, 18)],
        ...[6.9, 10.3, 13.7, 17.1].map((x) => ["circle", { class: "solid", cx: x, cy: 9.9, r: 1 }, at(x, 9.9)]),
        ["path", { class: "in", d: "M8.6 14.3h6.8" }, at(12, 14.3)],
      ],
      // A quick word: four keys in a typist's order, then the space bar, and the board gives under each one.
      moves: [
        [-1, [[0, "none"], [70, "translateY(.5px)"], [150, "translateY(.1px) rotate(-1.2deg)"], [230, "translateY(.5px) rotate(1deg)"], [310, "translateY(.1px)"], [420, "translateY(1px)", ARRIVE], [620, "translateY(-.3px)"], [760, "none"]]],
        ...[1, 3, 2, 4].map((part, i) => [part, [[0, "none"], [Math.max(1, i * 75), "none"], [i * 75 + 60, "translateY(1.3px) scale(.62)", ARRIVE], [i * 75 + 210, "translateY(-.6px) scale(1.24)"], [i * 75 + 340, "none"]]]),
        [5, [[0, "none"], [320, "none"], [410, "translateY(1.1px) scaleX(.66)", ARRIVE], [570, "scaleX(1.1)"], [720, "none"]]],
      ],
    },
    themes: {
      land: 420,
      parts: [
        ["rect", { class: "tone tile", x: 9, y: 3.6, width: 6, height: 15.4, rx: 2.3 }, at(12, 15.9), "rotate(-36deg)"],
        ["rect", { class: "tone tile", x: 9, y: 3.6, width: 6, height: 15.4, rx: 2.3 }, at(12, 15.9), "rotate(36deg)"],
        ["rect", { class: "tone tile", x: 9, y: 3.6, width: 6, height: 15.4, rx: 2.3 }, at(12, 15.9)],
        ["circle", { class: "solid", cx: 12, cy: 15.8, r: 1 }, at(12, 15.8)],
      ],
      // The swatches close into one, it turns over like a card, and they fan open again.
      moves: [
        [0, [[0, "rotate(-36deg)"], [70, "rotate(-40deg)"], [250, "rotate(0deg)"], [370, "rotate(0deg)", ARRIVE], [660, "rotate(-42deg)"], [860, "rotate(-36deg)"]]],
        [1, [[0, "rotate(36deg)"], [70, "rotate(40deg)"], [250, "rotate(0deg)"], [390, "rotate(0deg)", ARRIVE], [690, "rotate(42deg)"], [890, "rotate(36deg)"]]],
        [2, [[0, "none"], [200, "none", GO], [300, "translateY(-1.2px) scaleX(.06)", ARRIVE], [480, "translateY(-.6px) scaleX(1.06)"], [700, "none"]]],
        [3, [[0, "none"], [200, "none", GO], [300, "translateY(-1.2px) scaleX(.06)", ARRIVE], [480, "translateY(-.6px) scale(1.3)"], [700, "none"]]],
      ],
    },
    command: {
      land: 300,
      parts: [
        ["rect", { class: "tone", x: 3.4, y: 3.4, width: 7.2, height: 9, rx: 2.3 }, at(7, 7.9)],
        ["rect", { class: "tone", x: 13.4, y: 3.4, width: 7.2, height: 5.6, rx: 2.3 }, at(17, 6.2)],
        ["rect", { class: "tone", x: 13.4, y: 11.6, width: 7.2, height: 9, rx: 2.3 }, at(17, 16.1)],
        ["rect", { class: "tone", x: 3.4, y: 15, width: 7.2, height: 5.6, rx: 2.3 }, at(7, 17.8)],
      ],
      // The cards rearrange: each short one grows as its neighbor makes room, and they settle back.
      moves: [
        [-1, [[0, "none"], [110, "scale(.92)", ARRIVE], [420, "scale(1.03)"], [700, "none"]]],
        [0, [[0, { height: "9px" }], [60, { height: "9px" }], [300, { height: "5.6px" }], [400, { height: "5.6px" }], [640, { height: "9.5px" }], [800, { height: "9px" }]]],
        [3, [[0, { y: "15px", height: "5.6px" }], [60, { y: "15px", height: "5.6px" }], [300, { y: "11.6px", height: "9px" }], [400, { y: "11.6px", height: "9px" }], [640, { y: "15.5px", height: "5.1px" }], [800, { y: "15px", height: "5.6px" }]]],
        [1, [[0, { height: "5.6px" }], [110, { height: "5.6px" }], [350, { height: "9px" }], [450, { height: "9px" }], [690, { height: "5.1px" }], [850, { height: "5.6px" }]]],
        [2, [[0, { y: "11.6px", height: "9px" }], [110, { y: "11.6px", height: "9px" }], [350, { y: "15px", height: "5.6px" }], [450, { y: "15px", height: "5.6px" }], [690, { y: "11.1px", height: "9.5px" }], [850, { y: "11.6px", height: "9px" }]]],
      ],
    },
    flights: {
      land: 560,
      parts: [
        ["path", { class: "out ghost", pathLength: 1, "stroke-dasharray": "1 1", "stroke-width": 1.2, d: "M-1.5 22.5C2.5 21.5 5.5 18.8 8.4 15.6" }],
        ["path", { class: "tone fly", d: "M20.7 3.3 3.9 9.2a.75.75 0 0 0-.07 1.38l6.55 3.04 3.04 6.55a.75.75 0 0 0 1.38-.07Z" }, at(12, 12)],
        ["path", { class: "in fly", d: "M20.7 3.3 10.4 13.6" }, at(12, 12)],
      ],
      // The plane draws back, leaves to the upper right, and banks in again from below with a line of air behind it.
      moves: [
        ...[1, 2].map((part) => [part, [[0, { transform: "none", opacity: 1 }], [130, { transform: "translate(-1.8px,1.8px) rotate(-7deg)", opacity: 1 }, GO], [330, { transform: "translate(13px,-13px) scale(.8)", opacity: 0 }, "steps(1, end)"], [340, { transform: "translate(-13px,11px) rotate(16deg) scale(.7)", opacity: 0 }, ARRIVE], [700, { transform: "translate(1px,-1px) rotate(-3deg) scale(1.02)", opacity: 1 }], [900, { transform: "none", opacity: 1 }]]]),
        [0, [[0, { opacity: 0, strokeDashoffset: 1 }], [350, { opacity: 0, strokeDashoffset: 1 }], [380, { opacity: .8, strokeDashoffset: 1 }, ARRIVE], [600, { opacity: .8, strokeDashoffset: 0 }], [860, { opacity: 0, strokeDashoffset: -1 }]]],
      ],
    },
    mailbox: {
      land: 560,
      parts: [
        ["path", { class: "out ghost", d: "M4.4 6.4 10.5 1.5a2.4 2.4 0 0 1 3 0l6.1 4.9" }, at(12, 6.6)],
        ["path", { class: "tone ghost", d: "M7.6 3.2h8.8a1.2 1.2 0 0 1 1.2 1.2V15H6.4V4.4A1.2 1.2 0 0 1 7.6 3.2Z" }],
        ["path", { class: "in ghost", d: "M9.3 6.5h5.4", "stroke-width": 1.2 }],
        ["rect", { class: "tone", x: 2.9, y: 5.4, width: 18.2, height: 13.4, rx: 3.1 }],
        ["path", { class: "in", d: "m4.1 7.4 6.2 5.1a2.7 2.7 0 0 0 3.4 0l6.2-5.1" }, at(12, 7)],
      ],
      // The flap lifts, a letter looks out, and both go home.
      moves: [
        [-1, [[0, "none"], [130, "translateY(1.1px) scale(.97)", ARRIVE], [420, "translateY(.9px)"], [700, "translateY(-.5px)"], [900, "none"]]],
        [4, [[0, "none"], [60, "none"], [200, "scaleY(0)", "steps(1, end)"], [600, "scaleY(0)", ARRIVE], [760, "scaleY(1.14)"], [900, "none"]]],
        [0, [[0, { opacity: 0, transform: "scaleY(0)" }], [190, { opacity: 0, transform: "scaleY(0)" }], [200, { opacity: 1, transform: "scaleY(.05)" }, ARRIVE], [350, { opacity: 1, transform: "scaleY(1)" }], [500, { opacity: 1, transform: "scaleY(1)" }, GO], [600, { opacity: 1, transform: "scaleY(.05)" }], [610, { opacity: 0, transform: "scaleY(0)" }]]],
        ...[1, 2].map((part) => [part, [[0, { opacity: 0, transform: "translateY(5px)" }], [230, { opacity: 0, transform: "translateY(5px)" }], [240, { opacity: 1, transform: "translateY(4px)" }, ARRIVE], [430, { opacity: 1, transform: "translateY(-4.3px)" }], [490, { opacity: 1, transform: "translateY(-3.8px)" }, GO], [600, { opacity: 1, transform: "translateY(5px)" }], [610, { opacity: 0, transform: "translateY(5px)" }]]]),
      ],
    },
    prs: {
      land: 520,
      parts: [
        ["path", { class: "out", d: "M6.3 8.4v7.2" }],
        ["path", { class: "out", d: "M17.7 15.6V9.9a4 4 0 0 0-4-4h-2" }],
        ["path", { class: "out", d: "m13.7 3.1-2.8 2.8 2.8 2.8" }, at(11, 5.9)],
        ["path", { class: "out ghost", pathLength: 1, "stroke-dasharray": "0 2", "stroke-width": 3.8, d: "M17.7 15.6V9.9a4 4 0 0 0-4-4H8.9" }],
        ["circle", { class: "tone", cx: 6.3, cy: 5.9, r: 2.5 }, at(6.3, 5.9)],
        ["circle", { class: "tone", cx: 6.3, cy: 18.1, r: 2.5 }, at(6.3, 18.1)],
        ["circle", { class: "tone", cx: 17.7, cy: 18.1, r: 2.5 }, at(17.7, 18.1)],
      ],
      // One change leaves its branch, runs along the line and lands in the trunk, which feels it.
      moves: [
        [6, [[0, "none"], [110, "scale(.68)", ARRIVE], [300, "scale(1.12)"], [460, "none"]]],
        [3, [[0, { opacity: 0, strokeDashoffset: 0 }], [130, { opacity: 0, strokeDashoffset: 0 }], [160, { opacity: 1, strokeDashoffset: 0 }], [470, { opacity: 1, strokeDashoffset: -1 }], [500, { opacity: 0, strokeDashoffset: -1 }]]],
        [2, [[0, "none"], [300, "none"], [450, "translateX(-1.5px)", ARRIVE], [700, "none"]]],
        [4, [[0, "none"], [440, "none"], [540, "scale(1.42)", ARRIVE], [820, "none"]]],
        [5, [[0, "none"], [560, "none"], [660, "scale(1.16)", ARRIVE], [880, "none"]]],
      ],
    },
    work: {
      land: 430,
      parts: [
        ["path", { class: "out", d: "M8.5 7.3V6.1a2.3 2.3 0 0 1 2.3-2.3h2.4a2.3 2.3 0 0 1 2.3 2.3v1.2" }, at(12, 4)],
        ["rect", { class: "tone", x: 2.9, y: 7.3, width: 18.2, height: 12.4, rx: 3.1 }, at(12, 4)],
        ["path", { class: "in", d: "M3 12.2a21 21 0 0 0 18 0" }, at(12, 4)],
        ["path", { class: "in", d: "M12 13v2.5" }, at(12, 13.6)],
      ],
      // Picked up by the handle, it swings once, sets down, and the clasp clicks.
      moves: [
        [-1, [[0, "none"], [90, "translateY(.8px)", ARRIVE], [270, "translateY(-2.2px)"], [560, "translateY(-1.8px)", GO], [660, "translateY(.6px)"], [820, "none"]]],
        [0, [[0, "none"], [130, "none"], [300, "rotate(-5deg)"], [460, "rotate(4deg)"], [600, "rotate(-1deg)"], [680, "none"]]],
        ...[1, 2].map((part) => [part, [[0, "none"], [130, "none"], [320, "rotate(-9deg)"], [490, "rotate(6deg)"], [630, "rotate(-1.5deg)"], [700, "none"]]]),
        [3, [[0, "none"], [130, "none"], [320, "translateX(1.3px)"], [490, "translateX(-.9px)"], [640, "none"], [730, "scaleY(.35)", ARRIVE], [900, "none"]]],
      ],
    },
    talk: {
      land: 0,
      parts: [
        ["rect", { class: "in capsule", x: 9, y: 3.5, width: 6, height: 10, rx: 3 }, at(12, 13.5)],
        ["path", { class: "in cradle", d: "M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" }, at(12, 18)],
        ["path", { class: "in ghost", d: "M4.6 5.6a7.5 7.5 0 0 0-1.5 4.2M19.4 5.6a7.5 7.5 0 0 1 1.5 4.2" }, at(12, 10)],
        ["path", { class: "in ghost", d: "M1.7 3.8a11 11 0 0 0-2 6M22.3 3.8a11 11 0 0 1 2 6" }, at(12, 10)],
      ],
      // The capsule dips into its cradle, and two waves leave it.
      moves: [
        [0, [[0, "none"], [120, "translateY(1.1px) scale(1.04,.86)", ARRIVE], [360, "translateY(-.5px) scale(.98,1.06)"], [560, "none"]]],
        [1, [[0, "none"], [120, "translateY(.4px) scaleX(1.05)", ARRIVE], [380, "none"]]],
        [2, [[0, { opacity: 0, transform: "scale(.7)" }], [100, { opacity: 0, transform: "scale(.7)" }], [230, { opacity: 1, transform: "scale(.98)" }], [640, { opacity: 0, transform: "scale(1.1)" }]]],
        [3, [[0, { opacity: 0, transform: "scale(.72)" }], [190, { opacity: 0, transform: "scale(.72)" }], [340, { opacity: .8, transform: "scale(.96)" }], [800, { opacity: 0, transform: "scale(1.08)" }]]],
      ],
    },
    send: { land: 0, parts: [["path", { class: "in", d: "M12 19V5.5M6.5 10.8 12 5.3l5.5 5.5" }, at(12, 12)]],
      // The arrow leaves, and the next one is already there.
      moves: [[0, [[0, { transform: "none", opacity: 1 }], [90, { transform: "translateY(1.5px)", opacity: 1 }, GO], [260, { transform: "translateY(-13px)", opacity: 0 }, "steps(1, end)"], [270, { transform: "translateY(12px)", opacity: 0 }, ARRIVE], [560, { transform: "none", opacity: 1 }]]]] },
  };

  function draw(name, cls) {
    const svg = document.createElementNS(SVG, "svg"), whole = document.createElementNS(SVG, "g");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", `glyph ${cls}`);
    whole.style.transformOrigin = "12px 12px";
    svg.append(whole);
    const parts = MARKS[name].parts.map(([tag, attributes, origin, rest]) => {
      let part = document.createElementNS(SVG, tag);
      for (const [key, value] of Object.entries(attributes)) part.setAttribute(key, value);
      if (cls === "full" && attributes.class.includes("tile")) {  // A dark gap keeps three filled cards apart.
        const card = part, gap = part.cloneNode();
        gap.setAttribute("class", "gap");
        part = document.createElementNS(SVG, "g");
        part.append(gap, card);
      }
      if (origin) part.style.transformOrigin = origin;
      if (rest) part.style.transform = rest;
      whole.append(part);
      return part;
    });
    return { svg, whole, parts };
  }

  const drawn = new WeakMap();  // The .art element: { name, rays, playing, landing }.
  function ray(name) {
    const el = document.createElement("span"), looks = [draw(name, "thin"), draw(name, "full")];
    el.className = "ray";
    el.append(...looks.map((look) => look.svg));
    return { el, looks };
  }
  function markOf(art) {
    let mark = drawn.get(art);
    if (!mark) {
      const name = art.dataset.art, first = ray(name);
      art.replaceChildren(first.el);
      drawn.set(art, mark = { name, rays: [first], playing: [], landing: 0 });
    }
    return mark;
  }

  // The icon answers a touch. While it still moves, another call changes nothing, so a tap plays one story.
  function play(art) {
    if (!art || reduced()) return;
    const mark = markOf(art), { land, moves } = MARKS[mark.name], look = theme(), pace = PACE[look] ?? 1;
    if (mark.playing.some((move) => move.playState === "running")) return;
    // Neo's moving icon is three, one for each color of the light. Red runs ahead of green, and blue behind.
    if (look === "neo" && mark.rays.length === 1) {
      mark.rays.push(ray(mark.name), ray(mark.name));
      art.append(mark.rays[1].el, mark.rays[2].el);
      art.classList.add("parted");
    }
    mark.landing = performance.now() + land * pace;
    mark.playing = mark.rays.flatMap(({ looks }, i) => looks.flatMap(({ whole, parts }) => moves.map(([part, keys]) => {
      const total = keys.at(-1)[0];
      return (part < 0 ? whole : parts[part]).animate(keys.map(([ms, pose, easing = SOFT]) => ({
        ...(typeof pose === "string" ? { transform: pose } : pose), easing, offset: ms / total })),
      { duration: total * pace, delay: i * 8, fill: "backwards" });
    })));
    if (look === "koi-pond") {  // The icon floats: it bobs once or twice after the touch.
      art.firstElementChild.animate(Array.from({ length: 25 }, (_, i) => {
        const s = i / 11;
        return { transform: `translateY(${(1.5 * Math.exp(-s / 0.5) * Math.sin(s * 7.2) * Math.min(1, s / 0.3) * (1 - i / 24)).toFixed(3)}px)` };
      }), 2200);
    }
    if (look === "neo") {
      Promise.allSettled(mark.playing.map((move) => move.finished)).then(() => {
        for (const extra of mark.rays.splice(1)) extra.el.remove();
        art.classList.remove("parted");
      });
    }
  }

  // The place the owner chose: the theme's material fills the icon as its story lands, and leaves faster than it came.
  // Devs' heat climbs from the foot, water fills the koi's from below, and Neo's light opens from the middle.
  const heat = { maskImage: "linear-gradient(to top, #000 42%, #0000 58%)", maskSize: "100% 260%" };
  const light = { maskImage: "radial-gradient(circle, #000 40%, #0000 52%)", maskPosition: "50%", maskRepeat: "no-repeat" };
  const FILL = {
    devs: [{ ...heat, maskPosition: "0 0" }, { ...heat, maskPosition: "0 100%" }],
    "koi-pond": [0, 0.3, 0.6, 1].map((p) => ({ clipPath: `polygon(-10% 112%, ${Array.from({ length: 13 }, (_, i) =>
      `${i * 10 - 10}% ${(108 - 120 * p + 7 * (1 - p) * Math.sin(i * 0.9 + p * 9)).toFixed(1)}%`).join(", ")}, 110% 112%)` })),
    neo: [{ ...light, maskSize: "0% 0%" }, { ...light, maskSize: "360% 360%" }],
  };
  function choose(art, on) {
    if (!art || art.hasAttribute("data-chosen") === Boolean(on)) return;
    const mark = markOf(art), delay = on ? Math.max(0, mark.landing - performance.now()) : 40;
    art.toggleAttribute("data-chosen", Boolean(on));
    if (reduced()) return;
    for (const { looks: [thin, full] } of mark.rays) {
      if (on) {
        full.svg.animate(FILL[theme()] ?? FILL.devs, { duration: 420, delay, easing: ARRIVE, fill: "backwards" });
        thin.svg.animate([{ opacity: 1 }, { opacity: 1, offset: 0.35 }, { opacity: 0 }], { duration: 300, delay, fill: "backwards" });
      } else {
        full.svg.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, delay, fill: "backwards" });
        thin.svg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, delay, fill: "backwards" });
      }
    }
  }

  const face = (art, name) => { if (art && art.dataset.face !== name) art.dataset.face = name; };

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

  const mount = (root = document) => { for (const art of root.querySelectorAll(".art")) markOf(art); };

  window.RookGlyphs = { play, choose, face, lanes, flash, agentOf, mount };
})();
