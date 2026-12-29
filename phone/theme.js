// The phone's theme: which of Devs, Koi Pond and Neo draws Rook, with the owner's icon picks, and the one camera every
// layer shares. Load it after presence.js, flights.js and orrery.js.
//
//   const orrery = RookTheme.attach({ canvas, labels });  // The Orrery, wired to Koi Pond's roster and effects.
//   RookTheme.apply(snapshot.presence);                    // And each live `presence` event's overlay.
//   RookTheme.setCamera({ s, cy, rx, ry });                 // Every frame of a camera move: CSS px, s a scale.
//   RookTheme.positions(width, height, safeTop, sheetTop)   // The design's named camera positions, to blend.
//
// A theme change plays as RookDust's veil: the new theme forms out of sight, then takes over grain by grain.
"use strict";

window.RookTheme = (() => {
  const FLIGHTS = { devs: true, "koi-pond": false, neo: true };  // Koi Pond swims its own agents.
  const NAMES = { devs: "devs", koi: "koi-pond", "koi-pond": "koi-pond", koi_pond: "koi-pond", neo: "neo" };
  let orrery = null;
  let flightsVisible = true;
  let wanted = null;  // The theme last asked for.
  let icons = {};  // The owner's icon choices, by theme: {speaking: "rotate", thinking: "paper-orb"}.
  const offered = { devs: { thinking: ["lattice", "astrolabe", "spinner"] } };  // Devs has no fetched manifest.
  const manifests = new Map();  // Theme name: its manifest, fetched once.
  const picksCache = new Map();  // Theme name: [key, picks], so a random run is drawn once a choice.
  let unsubscribe = null;

  // The same choices give the same key, in any order and with or without a theme that has none left. The server's
  // answer to a choice then never sets the theme a second time.
  const choicesKey = (all) => JSON.stringify(Object.entries(all)
    .map(([name, chosen]) => [name, Object.entries(chosen ?? {}).sort()]).filter(([, chosen]) => chosen.length).sort());

  // The engine takes one name, or a list it takes turns through: rotate the theme's own order, random a long run.
  function runOf(names, choice) {
    if (!Array.isArray(names) || !names.length) return null;
    if (choice === "rotate") return [...names];
    if (choice === "random") return Array.from({ length: 512 }, () => names[Math.floor(Math.random() * names.length)]);
    return names.includes(choice) ? [choice] : null;
  }

  // overlay.py `select`: the owner's picks for a theme's manifest, made once per choice.
  function picksFor(name, manifest) {
    const chosen = icons[name];
    const choices = manifest?.choices ?? offered[name];
    if (!chosen || typeof chosen !== "object" || !choices || typeof choices !== "object") return null;
    const key = JSON.stringify(Object.entries(chosen).map(([k, v]) => [String(k), String(v)]).sort());
    const cached = picksCache.get(name);
    if (cached?.[0] === key) return cached[1];
    const picks = {};
    for (const [category, choice] of JSON.parse(key)) {
      const run = runOf(choices[category], choice);
      if (run) picks[category] = choice === "rotate" || choice === "random" ? run : choice;
    }
    const value = Object.keys(picks).length ? picks : null;
    picksCache.set(name, [key, value]);
    return value;
  }

  async function manifestOf(name) {
    if (!manifests.has(name)) {
      const load = window.RookNative?.fetch ?? fetch;
      const response = await load(`/themes/${encodeURIComponent(name)}/manifest.json`, { credentials: "same-origin" });
      if (!response.ok) throw new Error(`${name}: manifest HTTP ${response.status}`);
      const raw = await response.json();
      // As the desktop sends it: a points manifest without its private keys.
      manifests.set(name, { kind: "points", ...Object.fromEntries(Object.entries(raw).filter(([k]) => !k.startsWith("_"))) });
    }
    return manifests.get(name);
  }

  // Draws a theme. A name the phone cannot draw keeps the current one. Resolves once the change has played.
  async function setTheme(value, options = {}) {
    const name = NAMES[value] ?? null;
    if (!name) return;
    wanted = name;
    try {
      const manifest = name === "devs" ? null : await manifestOf(name);
      if (wanted !== name) return;
      const picks = picksFor(name, manifest);
      await RookDust.setTheme(name, { transition: options.transition ?? "disperse", manifest, picks });
    } catch (error) {
      if (wanted === name) wanted = null;
      console.warn("Rook theme:", error);
    }
  }

  // The Orrery, with Koi Pond's agents and effects wired to RookDust, and the flights' grains handed over in a change.
  function attach(options = {}) {
    orrery = RookOrrery.create({
      ...options,
      onRoster: (roster) => RookDust.roster(roster),
      onEffect: (effect) => RookDust.effect(effect),
    });
    orrery.setLayerEnabled(FLIGHTS[RookDust.theme()]);
    unsubscribe?.();
    unsubscribe = RookDust.on(({ phase, to }) => {
      // Flights arriving light from the change's start. Flights leaving go dark with it, then stop.
      if (phase === "start" && FLIGHTS[to]) orrery.setLayerEnabled(true);
      if (phase === "end") orrery.setLayerEnabled(FLIGHTS[to]);
    });
    return orrery;
  }

  // A snapshot's `presence`, or a live `presence` event's overlay: theme and icons, the flights and how they show.
  function apply(o, options) {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o.themes)) {
      for (const t of o.themes) if (t && typeof t.name === "string" && t.choices) offered[t.name] = t.choices;
    }
    const iconsChanged = o.icons && typeof o.icons === "object" && choicesKey(o.icons) !== choicesKey(icons);
    if (iconsChanged) icons = o.icons;
    const theme = typeof o.theme === "string" ? NAMES[o.theme] : null;
    const change = (theme && theme !== wanted) || iconsChanged
      ? setTheme(theme || wanted || RookDust.theme(), options) : null;
    if (typeof o.planet_colors === "boolean") RookDust.setInputs({ family: o.planet_colors });
    if (!orrery) return change;
    if (typeof o.flights_view === "string") {
      flightsVisible = o.flights_view !== "off";
      orrery.setView(o.flights_view);
    }
    if (typeof o.flight_titles === "string") orrery.setTitles(o.flight_titles);
    if (typeof o.planet_colors === "boolean") orrery.setColors(o.planet_colors);
    if (Array.isArray(o.send)) orrery.send(o.send);
    if (Array.isArray(o.flights)) {
      orrery.apply(o.flights);
    }
    if (Array.isArray(o.flights) || o.flights_view) {
      const show = flightsVisible && (o.flights?.length ?? orrery.roster()?.agents.length) > 0;
      RookDust.setInputs({ show_agents: show, open: show ? 1 : 0 });
    }
    if (o.flight_pulse && typeof o.flight_pulse === "object") orrery.pulse(o.flight_pulse.id, o.flight_pulse.way);
    return change;
  }

  // The one camera: Rook, the ring and the names move together, and the canvas is never remounted or scaled by CSS.
  function setCamera(camera) {
    if (orrery) orrery.setCamera(camera);
    else RookPresence.setCamera(camera);
  }

  // The design's camera positions (section 6): width and height of the app, the safe top inset and, for Themes, the
  // top of the theme sheet. Blend their four numbers, never two pictures.
  function positions(width, height, safe = 0, sheetTop = height * 0.45) {
    const top = safe + 44;
    const ry = Math.min(183, Math.max(113, (0.592 * height - top - 110) / 2));
    const home = { s: 1, cy: top + 30 + ry, rx: width / 2 - 58, ry };
    const listenCy = 0.395 * height;
    const free = (sheetTop - safe) / 2;
    return {
      home,
      reading: { s: 0.56, cy: top + 62, rx: width / 2 - 46, ry: 45 },
      listening: { s: 1.14, cy: listenCy, rx: width / 2 - 42, ry: Math.min(ry + 24, listenCy - top - 22) },
      themes: { s: 0.84, cy: safe + free + 6, rx: width / 2 - 62, ry: Math.min(126, free - 44) },
      command: { s: 0.4, cy: safe + 58, rx: 112, ry: 30 },
    };
  }

  function mix(a, b, w) {
    return { s: a.s + (b.s - a.s) * w, cy: a.cy + (b.cy - a.cy) * w, rx: a.rx + (b.rx - a.rx) * w,
             ry: a.ry + (b.ry - a.ry) * w };
  }

  return { attach, apply, setTheme, setCamera, positions, mix, theme: () => wanted ?? RookDust.theme(),
           portraits: paint => orrery?.portraits(paint), orrery: () => orrery };
})();
