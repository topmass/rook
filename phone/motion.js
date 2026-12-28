/* Rook phone motion primitives.
 * Frozen seed contract loaded before presence.js and app.js.
 * Track 3 tunes named spring and tween curves from the visual design specification.
 */
(() => {
  "use strict";

  const reduced = () =>
    Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  function fold(el, open) {
    if (!el) return;
    const isOpen = Boolean(open);
    el.dataset.open = isOpen ? "true" : "false";
    if ("inert" in el) {
      el.inert = !isOpen;
    } else if (!isOpen) {
      el.setAttribute("inert", "");
    } else {
      el.removeAttribute("inert");
    }
  }

  window.RookMotion = {
    springs: {
      fold: { durationMs: 240, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      sheet: { durationMs: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      tab: { durationMs: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    },
    reduced,
    fold,
  };
})();
