// The phone's theme: which of Devs, Koi Pond and Neo draws Rook, with the owner's icon picks, and the camera Rook is
// seen through. Load it after presence.js. Flights are not drawn around Rook here: they are dots in the top bar.
//
//   RookTheme.apply(snapshot.presence);         // And each live `presence` event's overlay.
//   RookTheme.setCamera({ s, cy, rx, ry });      // Every frame of a camera move: CSS px, s a scale.
//
// A theme change plays as RookDust's veil: the new theme forms out of sight, then takes over grain by grain.
"use strict";

window.RookTheme = (() => {
  const NAMES = { devs: "devs", koi: "koi-pond", "koi-pond": "koi-pond", koi_pond: "koi-pond", neo: "neo" };
  let wanted = null;  // The theme last asked for.
  let icons = {};  // The owner's icon choices, by theme: {speaking: "rotate", thinking: "paper-orb"}.
  const offered = { devs: { thinking: ["lattice", "astrolabe", "spinner"] } };  // Devs has no fetched manifest.
  const manifests = new Map();  // Theme name: its manifest, fetched once.
  const picksCache = new Map();  // Theme name: [key, picks], so a random run is drawn once a choice.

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

  // A snapshot's `presence`, or a live `presence` event's overlay: the theme and the icons.
  function apply(o, options) {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o.themes)) {
      for (const t of o.themes) if (t && typeof t.name === "string" && t.choices) offered[t.name] = t.choices;
    }
    const iconsChanged = o.icons && typeof o.icons === "object" && choicesKey(o.icons) !== choicesKey(icons);
    if (iconsChanged) icons = o.icons;
    const theme = typeof o.theme === "string" ? NAMES[o.theme] : null;
    return (theme && theme !== wanted) || iconsChanged
      ? setTheme(theme || wanted || RookDust.theme(), options) : null;
  }

  // The canvas is never remounted or scaled by CSS: the engine draws Rook at the camera's scale.
  const setCamera = (camera) => RookPresence.setCamera(camera);

  return { apply, setTheme, setCamera, theme: () => wanted ?? RookDust.theme() };
})();
