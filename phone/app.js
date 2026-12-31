// Rook on the phone: one continuous place. Rook and the ring of flights sit on one canvas that never leaves the
// screen, and every view (the conversation, Rook only, listening, themes, Command Center) is a camera position on it.
// The gold Talk button never moves: tap to talk and tap to send, or hold and let go. Below Rook is everything Rook says
// and does, newest first. Typing is the second way in, and from protocol 4 photos can go with either. It speaks
// protocol versions 1 to 4 (see phone/standin.py). Every word from the server is shown as text, never as HTML.
// The same page runs in a browser and inside the native app: window.RookNative (native-bridge.js) carries the
// transport, storage, haptics and audio focus, and is a plain passthrough in a browser.
"use strict";

const $ = (id) => document.getElementById(id);
const native = window.RookNative ?? { isNative: false, platform: "web", storageKey: (k) => String(k), haptic() {},
  keepAwake() {}, fetch: window.fetch.bind(window), rawFetch: window.fetch.bind(window), EventSource: window.EventSource,
  mediaUrl: (p) => String(p), ready: () => Promise.resolve(), audio: {}, share: {}, hosts: {}, keyboard: {} };
const haptic = (kind) => { try { native.haptic(kind); } catch { /* A tap still works without a buzz. */ } };
const net = (...args) => native.fetch(...args);

// Every key this phone keeps is namespaced by the native profile, so two Rooks on one phone never share an outbox.
const store = {
  get(key) {
    try { return JSON.parse(localStorage.getItem(native.storageKey(key))); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(native.storageKey(key), JSON.stringify(value)); } catch { /* A private window keeps nothing. */ }
  },
};

const IN_FLIGHT = new Set(["hearing", "queued", "accepted", "handed", "working"]);
const PENDING_WORDS = {
  sending: "Sending", offline: "Waits to send",
  hearing: "Transcribing", queued: "Queued", accepted: "Queued", handed: "Thinking", working: "Working",
};

const app = {
  exchanges: [],  // {key, turn, cmd, text, state, answer, at, client, source, phase, error, images}
  outbox: [],  // Typed requests the server has not acknowledged: {id, text, at, images}. Read in start().
  protocol: 1,  // The snapshot's protocol version: 4 and up takes photos.
  card: null,
  notificationTurn: null,  // A cold launch may receive the tap before the conversation.
  rook: "resting",
  dark: false,
  held: null,
  work: [],
  activity: new Map(),  // turn -> [{kind, label, detail, icon}], live only
  drafts: new Map(),  // turn -> the answer so far, live only
  narration: new Map(),  // turn -> the server's playback ledger
  lastId: 0,
  stream: null,
  connected: false,
  machine: "",
  backoff: 1000,
  collapsed: false,  // Rook only: the text is tucked away on this phone. Read in start().
  themeSync: true,
  desktopPresence: { theme: "devs", icons: {}, planet_colors: true },
  presence: null,  // The phone's current look and live flights.
};
// A request waits in the outbox at most this long: well inside the record's one-day memory of command ids, so a resend
// can never run a request twice. The check compares the two windows.
const OUTBOX_MAX_SECONDS = 20 * 3600;
const sending = new Set();  // Command ids with a post on the wire, so a flush never sends one twice at once.

class Unpaired extends Error {}

// Command ids. A plain-http page on the home network has no crypto.randomUUID, which needs a secure page, so there the
// same 122 random bits are drawn by hand.
function newId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((v) => v.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

async function api(path, body, opts = {}) {
  const init = body === undefined ? { cache: "no-store" }
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  if (opts.keepalive) init.keepalive = true;
  const res = await net(path, init);
  if (res.status === 401) {
    showPairing();
    throw new Unpaired();
  }
  let data = {};
  try { data = (await res.json()) ?? {}; } catch { /* A body that is not JSON counts as empty. */ }
  return { status: res.status, data };
}

function make(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

// Answers are text with a little markdown: paragraphs, lists, fenced code, headings, and inline code, links, bold and
// italics. Code and links are set aside first, so emphasis never reaches inside them. Every part is a DOM node made
// from text, and only an http or https address becomes a link. With links off, a link keeps only its words, and so
// do a picture and a link to a file or path. Tables, quotes and rules are drawn as blocks.
const INLINE = new RegExp([
  /(`[^`\n]+`)/, /(!?)\[([^\]\n]+)\]\(([^\s()]+)\)/, /(https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]])/,
  /\*\*(\S(?:.*?\S)?)\*\*/,
  // Underscores and single stars need no letter before them, so snake_case stays as it is. The letter before is kept.
  /(^|[^\w*])(?:__(\S(?:.*?\S)?)__(?!\w)|\*([^\s*](?:.*?[^\s*])?)\*(?![\w*])|_([^\s_](?:.*?[^\s_])?)_(?!\w))/,
].map((re) => re.source).join("|"), "g");

function spans(text, links = true) {
  text = String(text);
  const out = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    const [whole, code, image, label, target, bare, bold, before, ...emphasis] = m;
    if (m.index > at) out.push(text.slice(at, m.index));
    at = m.index + whole.length;
    if (code) out.push(make("code", null, code.slice(1, -1)));
    else if (label !== undefined || bare) {
      // A picture, or a link to a file or path, keeps only its words.
      const href = bare || (!image && /^https?:\/\//.test(target) ? target : "");
      const words = label !== undefined ? spans(label, false) : [bare.replace(/^https?:\/\/(?:www\.)?/, "")];
      if (!links || !href) { out.push(...words); continue; }
      const a = make("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.append(...words);
      out.push(a);
    } else {
      if (before) out.push(before);
      const el = make(bold !== undefined || emphasis[0] !== undefined ? "strong" : "em");
      el.append(...spans(bold ?? emphasis.find((x) => x !== undefined), links));
      out.push(el);
    }
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

function inline(tag, text, cls) {
  const el = make(tag, cls);
  el.append(...spans(text));
  return el;
}

// A thread's report can reach the mailbox on one line, its line breaks folded into spaces. This puts a break back
// before each heading, list item, quote and rule that sits inside a line, and lays a folded table out row by row.
// Code spans are set aside first, so nothing inside one moves.
function unfold(line) {
  const kept = [];
  const text = line.replace(/`[^`]*`/g, (code) => `\0${kept.push(code) - 1}\0`);
  return mend(text).replace(/\0(\d+)\0/g, (_, k) => kept[Number(k)]);
}

function mend(line) {
  // A report cut at a bold or heading "For Rook:" leaves a lone ** or a bare ### behind. Neither marks anything.
  line = line.replace(/(^|\s)\*\*(?=\s|$)/g, "$1").replace(/(^|\s)#{1,6}\s*$/, "");
  // A table: the |---|---| row gives its width, the header is the row just before it, and body rows follow.
  const sep = /\|(?:\s*:?-{3,}:?\s*\|)+/.exec(line);
  if (sep) {
    const n = sep[0].split("|").length - 2;
    let start = sep.index, found = 0;
    while (found <= n && start > 0 && (start = line.lastIndexOf("|", start - 1)) >= 0) found++;
    if (found === n + 1) {
      const row = new RegExp(`^\\s*(\\|(?:[^|]*\\|){${n}})`);
      const rows = [line.slice(start, sep.index).trim(), sep[0]];
      let rest = line.slice(sep.index + sep[0].length), m;
      while ((m = row.exec(rest))) {
        rows.push(m[1]);
        rest = rest.slice(m[0].length);
      }
      return [mend(line.slice(0, start)), ...rows, mend(rest.trim())].filter((s) => s.trim()).join("\n");
    }
  }
  return line
    .replace(/\s+(#{2,6}\s)/g, "\n$1")
    .replace(/([.:!?)*"])\s+(-{3,}|\*{3,})(?:\s+|$)/g, "$1\n$2\n")
    .replace(/([.:!?)*"])\s+([-*•]|\d{1,2}[.)])\s+(?=\S)/g, "$1\n$2 ")
    .replace(/(\S)\s+-\s+(?=\*\*|\[|\0)/g, "$1\n- ")
    .replace(/([.:!?)"])\s+>\s+/g, "$1\n> ");
}

function renderAnswer(text, root, markLead = true, prose = false) {
  let lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  if (prose) {
    let fenced = false;
    lines = lines.flatMap((line) => {
      if (line.trimStart().startsWith("```")) fenced = !fenced;
      return fenced || line.trimStart().startsWith("```") ? [line] : unfold(line).split("\n");
    });
  }
  const item = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/;
  const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  let para = [];
  const endPara = () => {
    if (para.length) root.append(inline("p", para.join(prose ? "\n" : " ")));
    para = [];
  };
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (line.trimStart().startsWith("```")) {
      endPara();
      const code = [];
      for (i++; i < lines.length && !lines[i].trimStart().startsWith("```"); i++) code.push(lines[i]);
      i++;
      const pre = make("pre");
      pre.append(make("code", null, code.join("\n")));
      root.append(pre);
    } else if (item.test(line)) {
      endPara();
      const list = make(item.exec(line)[1] ? "ol" : "ul");
      for (let m; i < lines.length && (m = item.exec(lines[i])); i++) list.append(inline("li", m[2]));
      root.append(list);
    } else if (/^#{1,6}\s/.test(line)) {
      endPara();
      // A heading that runs on is a heading whose paragraph was folded into it: it reads as a paragraph.
      const words = line.replace(/^#+\s+/, "");
      root.append(inline(words.length > 80 ? "p" : "h3", words));
      i++;
    } else if (/^\s*\|/.test(line) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? "")) {
      endPara();
      const table = make("table"), head = make("tr");
      head.append(...cells(line).map((c) => inline("th", c)));
      table.append(head);
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) {
        const tr = make("tr");
        tr.append(...cells(lines[i]).map((c) => inline("td", c)));
        table.append(tr);
      }
      const wrap = make("div", "table");
      wrap.dataset.pan = "";  // A wide table scrolls sideways under the finger, not the view.
      wrap.append(table);
      root.append(wrap);
    } else if (/^\s*>/.test(line)) {
      endPara();
      const quote = make("blockquote");
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.append(inline("p", lines[i].replace(/^\s*>\s?/, "")));
      root.append(quote);
    } else if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      endPara();
      root.append(make("hr"));
      i++;
    } else {
      if (line.trim()) para.push(line.trim());
      else endPara();
      i++;
    }
  }
  endPara();
  if (markLead) root.firstElementChild?.classList.add("lead");
}

function clock(at) {
  return new Date(at * 1000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
}

function fromRequest(r) {
  return { key: `t:${r.turn}`, turn: r.turn, text: r.text ?? "", state: r.state, answer: r.answer ?? null,
           at: r.at ?? Date.now() / 1000, client: r.client, source: r.source };
}

function whereFrom(x) {
  const me = store.get("rook.device");
  if (x.cmd || (me && (x.client === me.id || x.client === me.name))) {
    if (!x.images) return "";
    return x.voice || x.source === "spoken" ? "Spoken on this phone" : "This phone";
  }
  if (!x.client || x.client === "desktop") return x.source === "spoken" ? "Spoken at the desk" : "At the desk";
  return `From ${x.client}`;
}

// What Rook does during a turn: one line per activity event, each with its icon. ICONS names the sprite's symbols;
// an unknown name falls back to the plain dot. KIND_WORDS is the presence's label for the newest line.
const ICONS = new Set(["thinking", "reading", "searching", "running", "editing", "sending", "launching", "waiting",
                       "showing", "drawing", "timing", "game", "speaking", "tool", "dot"]);
const KIND_WORDS = {
  thinking: "Thinking", reading: "Reading", searching: "Searching", running: "Running a command",
  editing: "Writing", sending: "Sending to a thread", launching: "Starting a thread", waiting: "Waiting",
  showing: "Showing media", drawing: "Drawing", timing: "Setting a timer", game: "In the game",
  speaking: "Speaking", tool: "Working",
};
// The interface's own icons, which no activity can name.
const UI_ICONS = new Set(["mic", "type", "list", "play", "pause", "chevron", "photo", "voice", "stop", "send", "dismiss",
                          "themes", "command", "flights", "mailbox", "pr", "work", "back", "gear", "ask", "snooze"]);
const RUNNING = new Set(["handed", "working"]);
const TRAIL_MAX = 60;  // A turn keeps at most this many lines; the oldest go first.
let stepCount = 0;  // Numbers every line, so a redraw notices a new one even when the oldest was dropped.

function icon(name, cls = "icon") {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("class", cls);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", `#i-${ICONS.has(name) || UI_ICONS.has(name) ? name : "dot"}`);
  svg.append(use);
  return svg;
}

function stepIcon(step) {
  return step.icon && ICONS.has(step.icon) ? step.icon : step.icon ? "dot" : ICONS.has(step.kind) ? step.kind : "dot";
}

// The fold's one line: what Rook did, counted by kind, in the order it first did each. Thinking alone says so.
const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const count = (n, noun) => `${NUMBER_WORDS[n] ?? n} ${noun}${n === 1 ? "" : "s"}`;
const times = (verb) => (n) => (n === 1 ? verb : n === 2 ? `${verb} twice` : `${verb} ${NUMBER_WORDS[n] ?? n} times`);
const DID = {
  reading: times("read"), searching: times("searched"), running: (n) => `ran ${count(n, "command")}`,
  editing: (n) => `edited ${count(n, "file")}`, sending: (n) => `sent ${count(n, "message")}`,
  launching: (n) => `started ${count(n, "thread")}`, waiting: times("waited"),
  showing: (n) => (n === 1 ? "showed something on screen" : `showed ${NUMBER_WORDS[n] ?? n} things on screen`),
  drawing: (n) => `drew ${count(n, "diagram")}`, timing: (n) => `set ${count(n, "timer")}`,
  game: () => "checked the game", speaking: times("spoke"), tool: (n) => `used ${count(n, "tool")}`,
};

function summarise(steps) {
  const counts = new Map();
  for (const step of steps) {
    const kind = step.kind in DID || step.kind === "thinking" ? step.kind : "tool";
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  counts.delete("thinking");
  const said = [...counts].map(([kind, n]) => DID[kind](n));
  if (!said.length) return "Rook thought it through.";
  const last = said.pop();
  return `Rook ${said.length ? `${said.join(", ")} and ${last}` : last}.`;
}

function drawStep(step) {
  const li = make("li", "step");
  const words = make("div", "step-words");
  words.append(make("p", "step-label", step.label ?? ""));
  if (step.detail) words.append(make("p", "step-detail", step.detail));
  li.append(icon(stepIcon(step)), words);
  return li;
}

const openTrails = new Set();  // Turns whose folded trail the owner opened, so a redraw keeps it open.

// The trail while the turn runs: one line that changes as Rook moves on, with every step folded under it. When the
// answer arrives, one quiet line says what Rook did. Both open on a tap, and an open trail stays open.
function drawTrail(slot, x, steps, done) {
  const shape = done ? "fold" : "live";
  if (!steps.length) {
    slot.trail.replaceChildren();
    slot.trailShape = null;
    return;
  }
  if (slot.trailShape !== shape || (shape === "fold" && slot.trailCount !== steps.length)) {
    slot.trailShape = shape;
    slot.trailCount = 0;
    slot.list = make("ol", "trail-list");
    const fold = make("details", `trail trail-${shape}`);
    fold.open = openTrails.has(x.turn);
    fold.addEventListener("toggle", () => {
      if (fold.open) openTrails.add(x.turn);
      else openTrails.delete(x.turn);
    });
    const summary = make("summary", "trail-summary");
    const chevron = icon("dot", "icon trail-chevron");
    chevron.replaceChildren(chevronPath());
    if (shape === "live") {
      slot.ticker = make("span", "ticker");
      summary.append(slot.ticker, chevron);
    } else {
      const marks = make("span", "trail-marks");
      for (const name of [...new Set(steps.map(stepIcon))].slice(0, 3)) marks.append(icon(name));
      summary.append(marks, make("span", "trail-said", summarise(steps)), chevron);
    }
    fold.append(summary, slot.list);
    slot.trail.replaceChildren(fold);
  }
  if (slot.trailFirst !== steps[0]) {  // The oldest lines were dropped: draw the list again.
    slot.list.replaceChildren();
    slot.trailCount = 0;
    slot.trailFirst = steps[0];
  }
  for (const step of steps.slice(slot.trailCount)) slot.list.append(drawStep(step));
  slot.trailCount = steps.length;
  slot.list.querySelector(".step-now")?.classList.remove("step-now");
  if (shape === "live") {
    slot.list.lastElementChild?.classList.add("step-now");
    tick(slot, steps.at(-1));
  }
}

// The ticker holds one line. A new step glides up into it while the line before leaves upward, inside a box of one
// fixed height, so nothing around it moves. Quick steps cut a leaving line short.
function tick(slot, step) {
  if (slot.ticker.dataset.step === String(step.n)) return;
  slot.ticker.dataset.step = step.n;
  const line = make("span", "ticker-line");
  line.append(icon(stepIcon(step)), make("span", "ticker-label", step.label ?? ""));
  for (const old of [...slot.ticker.children]) {
    if (old.classList.contains("leaving") || RookMotion.reduced()) old.remove();
    else {
      old.classList.add("leaving");
      old.addEventListener("animationend", (e) => e.target === old && old.remove());
    }
  }
  slot.ticker.append(line);
}

function chevronPath() {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "m9 6 6 6-6 6");
  return path;
}

const openDetails = new Set();  // Turns whose written details the owner expanded, kept across redraws.

function splitAnswer(text) {
  const trimmed = String(text || "").trim();
  const match = /\r?\n[ \t]*\r?\n/.exec(trimmed);
  if (!match) return { lead: trimmed, details: "" };
  const lead = trimmed.slice(0, match.index).trim();
  const details = trimmed.slice(match.index + match[0].length).trim();
  return details ? { lead, details } : { lead: trimmed, details: "" };
}

function isPlayingTurn(turnId) {
  return Boolean(turnId && voice.playing && voice.queue?.turn === turnId);
}

function markCut(line, piece) {
  const words = [...line.querySelectorAll(".word")];
  const tokens = (text) => text?.match(/\S+/g) ?? [];
  const cut = tokens(piece.text);
  const start = words.findIndex((_, i) => cut.every((word, j) => words[i + j]?.textContent === word));
  if (start < 0) return false;
  const middle = start + tokens(piece.heard).length;
  const end = middle + tokens(piece.middle).length;
  words.forEach((word, i) => word.classList.add(i < middle ? "said" : i < end ? "middle" : "unheard"));
  words.at(-1).after(make("span", "cut-mark", "Interrupted"));
  return true;
}

function narrationLine(piece) {
  const line = make("p", "narration", piece.text);
  const wrapper = make("div");
  wrapper.append(line);
  wordsOf(wrapper);
  if (piece.state === "cut") markCut(line, piece);
  else if (piece.state === "played") line.querySelectorAll(".word").forEach((w) => w.classList.add("said"));
  else {
    line.dataset.state = piece.state;
    lightNarration(line, piece);
    if (piece.state === "paused") line.append(make("span", "cut-mark", "Paused"));
  }
  return line;
}

function drawBody(x, draft, steps) {
  if (x.phase === "failed") {
    return [make("p", "turn-note turn-error",
                 x.old ? x.error : `Rook did not take this request. ${x.error ?? ""}`.trim())];
  }
  // While this phone speaks the reply, the text follows the voice: the sentences said so far, and the one being said,
  // word by word. The written answer settles in once the voice is done.
  const mine = x.turn ? phoneSpeech(x.turn) : null;
  if (mine) {
    const answer = make("div", "answer");
    answer.append(...mine.said.map((text) => narrationLine({ text, state: "played" })));
    if (mine.now) answer.append(narrationLine({ text: mine.now.text, state: "speaking", clock: phoneClock }));
    return [answer];
  }
  const spoken = app.narration.get(x.turn)?.pieces.filter((p) =>
    ["played", "speaking", "paused", "cut"].includes(p.state)) ?? [];
  if (spoken.length && (!x.answer || IN_FLIGHT.has(x.state) || spoken.some((p) => ["speaking", "paused"].includes(p.state)))) {
    const answer = make("div", "answer");
    answer.append(...spoken.map(narrationLine));
    return [answer];
  }
  if (x.answer || draft) {
    const answer = make("div", x.answer ? "answer" : "answer draft");
    if (!x.answer) {  // The answer so far ends in a glimmering grain, where the words are still arriving.
      renderAnswer(draft, answer);
      let tail = answer.lastElementChild;
      while (tail && /^(UL|OL)$/.test(tail.tagName)) tail = tail.lastElementChild;
      (tail ?? answer).append(make("span", "draft-grain"));
      return [answer];
    }
    // The spoken part first, in Rook's voice, then Play and Details, then the details when they are open. The details
    // stay inside .answer (its text is the whole answer); CSS orders the pills between the two.
    const { lead, details } = splitAnswer(x.answer);
    const key = x.turn || x.key;
    const expanded = openDetails.has(key);
    renderAnswer(lead, answer);
    answer.toggleAttribute("data-long", plainWords(lead).length > 160);
    if (x.turn) wordsOf(answer);
    const last = spoken.at(-1);
    if (last?.state === "cut" && !isPlayingTurn(x.turn) && !markCut(answer, last)) {
      answer.prepend(narrationLine(last));
    }
    let fold = null;
    if (details) {
      fold = make("div", "fold answer-details");
      fold.id = `details-${String(key).replace(/[^\w-]/g, "_")}`;
      const inner = make("div", "fold-inner");
      renderAnswer(details, inner, false);
      fold.append(inner);
      RookMotion.fold(fold, expanded, { animateIn: false });
      answer.append(fold);
    }
    const nodes = [answer];
    if (x.turn || details) {
      const actions = make("div", "answer-actions");
      if (x.turn) {
        const playing = isPlayingTurn(x.turn);
        const btn = make("button", playing ? "answer-pill answer-play is-playing" : "answer-pill answer-play");
        btn.type = "button";
        btn.setAttribute("aria-pressed", String(playing));
        btn.setAttribute("aria-label", playing ? "Pause Rook's voice" : "Play Rook's voice");
        const length = make("time", null, clipLength(x.turn, lead));
        btn.append(icon(playing ? "pause" : "play"), make("span", "pill-label", playing ? "Pause" : "Play"), length);
        if (playing) {
          const track = make("i", "track"), run = make("i");
          run.dataset.seconds = clipSeconds.get(x.turn) ?? plainWords(lead).split(/\s+/).length / SPOKEN_WORDS_PER_SECOND;
          track.append(run);
          length.before(track);
        }
        btn.addEventListener("click", () => { haptic("press"); toggleTurnAudio(x.turn); });
        actions.append(btn);
      }
      if (details) {
        const toggle = make("button", "answer-pill answer-details-toggle");
        toggle.type = "button";
        toggle.setAttribute("aria-expanded", String(expanded));
        toggle.setAttribute("aria-controls", fold.id);
        toggle.append(make("span", "pill-label", "Details"), icon("chevron", "icon turner"));
        toggle.addEventListener("click", () => {
          const next = !openDetails.has(key);
          if (next) openDetails.add(key);
          else openDetails.delete(key);
          toggle.setAttribute("aria-expanded", String(next));
          RookMotion.fold(fold, next, { stop: $("talk") });
          if (next) {
            haptic("expand");
            // The newest reply steps Rook back to read: the page scrolls until the reply is at the top.
            if (toggle.closest(".turn") === firstTurn()) scrollTalkTo(readingScroll());
          }
        });
        actions.append(toggle);
      }
      nodes.push(actions);
    }
    return nodes;
  }
  if (x.phase || IN_FLIGHT.has(x.state)) {
    if (steps.length && !x.phase) return [];  // The trail says what Rook is doing.
    const note = make("p", "pending", PENDING_WORDS[x.phase ?? x.state]);
    note.prepend(make("span", "pending-grains"));
    if (x.phase === "offline") note.classList.add("pending-offline");
    return [note];
  }
  if (x.state === "interrupted") return [make("p", "turn-note", "Rook stopped before it answered.")];
  if (x.state) return [make("p", "turn-note", "Rook closed this request without an answer.")];
  return [];
}

// Word by word: each word of the spoken part gets its own span, so playback can light it. The spaces stay text, so
// the answer's text is exactly what Rook wrote.
function wordsOf(answer) {
  for (const part of answer.children) {
    if (part.classList.contains("answer-details") || /^(PRE|UL|OL)$/.test(part.tagName)) continue;
    const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const node of texts) {
      const pieces = node.textContent.split(/(\s+)/);
      if (pieces.length < 2 && !pieces[0]) continue;
      const frag = document.createDocumentFragment();
      for (const piece of pieces) {
        if (!piece) continue;
        if (/^\s+$/.test(piece)) frag.append(piece);
        else frag.append(make("span", "word", piece));
      }
      node.replaceWith(frag);
    }
  }
}

// The clip's length on the Play pill: the real one once a clip has played, else an estimate from the words.
const clipSeconds = new Map();  // turn -> seconds
const SPOKEN_WORDS_PER_SECOND = 2.6;
function clipLength(turn, lead) {
  const words = plainWords(lead).split(/\s+/).filter(Boolean).length;
  const seconds = Math.max(1, Math.round(clipSeconds.get(turn) ?? words / SPOKEN_WORDS_PER_SECOND));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// The conversation is keyed by request. Each exchange has three parts, the request, the trail and the answer, and
// each is redrawn only when its own data changes, so a draft four times a second leaves the trail and the scroll alone.
const HUMAN_SOURCES = new Set(["spoken", "typed"]);
const INTERNAL_PROMPT_LABELS = {
  startup: "Startup prompt",
  watch: "Watcher context",
  batch: "Queued updates prompt",
  timer: "Timer prompt",
};
const openPrompts = new Set();

function isHumanExchange(x) {
  return Boolean(x.cmd || x.voice || !x.source || HUMAN_SOURCES.has(x.source));
}

function isSilentPass(x) {
  return !isHumanExchange(x) && typeof x.answer === "string" && x.answer.trim().toUpperCase() === "PASS";
}

// A background turn's PASS, or a draft still on its way to it, as session.py's _is_real_proactive_draft reads drafts.
function isPassing(x, text) {
  const upper = String(text ?? "").trim().toUpperCase().replace(/[.!]$/, "");
  return !isHumanExchange(x) && Boolean(upper) && "PASS".startsWith(upper);
}

// The owner's words fold behind a pill: spoken asks start folded, typed ones open (ASK_FOLD, keyed on source, never on
// voice). The full words always stay in the page, and the owner's choice survives every redraw.
const ASK_FOLD = { spoken: true, typed: false };
const openAsks = new Map();  // key -> true or false, once the owner has chosen

function askSource(x) {
  if (!isHumanExchange(x)) return "system";
  return x.source === "spoken" || x.voice ? "spoken" : "typed";
}

function askOpen(x, source) {
  const key = x.turn || x.key;
  if (openAsks.has(key)) return openAsks.get(key);
  if (source === "system") return openPrompts.has(key);
  return !(ASK_FOLD[source] ?? false);
}

function drawAskHead(x) {
  const source = askSource(x);
  const key = x.turn || x.key;
  const shown = x.images ? ` · ${count(x.images, "photo")}` : "";
  const open = askOpen(x, source);
  const id = `ask-${String(key).replace(/[^\w-]/g, "_")}`;
  const pill = make("button", "ask-pill");
  pill.type = "button";
  pill.setAttribute("aria-expanded", String(open));
  pill.setAttribute("aria-controls", id);
  const label = source === "system" ? INTERNAL_PROMPT_LABELS[x.source] || "System prompt"
    : source === "spoken" ? "You said" : "You typed";
  const text = make("span", "pill-text", label);
  if (source !== "system") text.append(" ", make("time", null, clock(x.at)));
  pill.append(icon(source === "spoken" ? "mic" : source === "typed" ? "type" : "list"), text, icon("chevron", "icon turner"));
  const fold = make("div", "fold");
  fold.id = id;
  const inner = make("div", "fold-inner");
  const origin = whereFrom(x);
  if (origin) inner.append(make("p", "ask-meta", origin + shown));
  if (!x.text) inner.append(make("p", "ask ask-waiting", "Your words are on their way to Rook."));
  else inner.append(make("p", source === "system" ? "ask ask-internal" : "ask", x.text));
  fold.append(inner);
  RookMotion.fold(fold, open, { animateIn: false });
  pill.addEventListener("click", () => {
    const next = pill.getAttribute("aria-expanded") !== "true";
    openAsks.set(key, next);
    if (source === "system") (next ? openPrompts.add(key) : openPrompts.delete(key));
    pill.setAttribute("aria-expanded", String(next));
    RookMotion.fold(fold, next, { stop: $("talk") });
  });
  return [pill, fold];
}

const drawn = new Map();  // key -> {el, head, trail, body, sigs}

function drawExchange(x) {
  let slot = drawn.get(x.key);
  if (!slot) {
    slot = { el: make("article", "turn"), head: make("div", "turn-head"), trail: make("div", "turn-trail"),
             body: make("div", "turn-body"), sigs: {} };
    slot.el.append(slot.head, slot.trail, slot.body);
    drawn.set(x.key, slot);
  }
  const steps = (x.turn && app.activity.get(x.turn)) || [];
  const done = !(x.phase || IN_FLIGHT.has(x.state)) || Boolean(x.answer);
  const draft = x.turn && !x.answer && !awaitsVoice(x) ? app.drafts.get(x.turn) ?? null : null;
  const mine = x.turn ? phoneSpeech(x.turn) : null;
  const sigs = {
    head: JSON.stringify([x.text, x.at, x.client, x.source, Boolean(x.cmd), Boolean(x.voice), x.images ?? 0]),
    trail: JSON.stringify([steps.length, steps.at(-1)?.n, done]),
    // The details' fold is left out: its toggle opens it in place, and a redraw reads openDetails.
    body: JSON.stringify([x.state, x.answer, x.phase, x.error, draft, steps.length > 0, isPlayingTurn(x.turn),
                          mine && [mine.said.length, mine.now?.id]]),
  };
  if (slot.sigs.head !== sigs.head) {
    slot.head.replaceChildren(...drawAskHead(x));
  }
  slot.el.dataset.source = askSource(x);
  slot.el.dataset.state = x.phase ?? x.state ?? "";
  slot.el.classList.toggle("playing", isPlayingTurn(x.turn));
  if (slot.sigs.trail !== sigs.trail) drawTrail(slot, x, steps, done);
  if (slot.sigs.body !== sigs.body) slot.body.replaceChildren(...drawBody(x, draft, steps));
  slot.sigs = sigs;
  if (x.turn) slot.el.dataset.turn = x.turn;
  return slot.el;
}

// Newest first, right under the presence, so Rook's latest words hang beneath Rook. Older exchanges lie further
// down. Growth at the top never moves what the owner scrolled to: the browser anchors the scroll to what they read.
function render() {
  const previous = firstTurn()?.querySelector(".answer-actions");
  app.exchanges.sort((a, b) => b.at - a.at);
  const visible = app.exchanges.filter((x) => !isSilentPass(x));
  const keep = new Set(visible.map((x) => x.key));
  for (const [key, slot] of drawn) if (!keep.has(key)) { slot.el.remove(); drawn.delete(key); }
  let last = $("empty");
  speakingLines.clear();
  for (const x of visible) {
    const narration = app.narration.get(x.turn);
    const slot = drawn.get(x.key);
    if (slot && slot.narration !== narration) slot.sigs.body = null;
    const el = drawExchange(x);
    drawn.get(x.key).narration = narration;
    const active = x.turn && phoneSpeech(x.turn)?.now ? { clock: phoneClock }
      : narration?.pieces.find((p) => p.state === "speaking");
    const line = active && el.querySelector('.narration[data-state="speaking"]');
    if (line) speakingLines.set(line, active);
    if (last.nextElementSibling !== el) last.after(el);  // Moves only what is out of order.
    last = el;
  }
  $("empty").hidden = visible.length > 0;
  if (speakingLines.size) wake();
  const actions = firstTurn()?.querySelector(".answer-actions");
  if (actions && actions !== previous) requestAnimationFrame(clearDock);
  if (app.notificationTurn && !$("shell").hidden) {
    const el = $("talk").querySelector(`article.turn[data-turn="${CSS.escape(app.notificationTurn)}"]`);
    if (el) {
      app.notificationTurn = null;
      requestAnimationFrame(() => {
        const first = firstTurn();
        if (first && el.isConnected) scrollTalkTo(el === first ? 0 : readingScroll() + el.offsetTop - first.offsetTop);
      });
    }
  }
  renderPresence();
  renderCard();
  renderStop();
  renderCollapse();
  const flag = $("work-flag");
  if (flag) flag.hidden = !app.work.some((w) => w.state === "waiting");
}

let renderQueued = false;
function renderSoon() {  // Events coalesce into one draw per frame.
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function runningTurn() {
  const live = app.exchanges.filter((x) => x.turn && !x.answer && (RUNNING.has(x.state)
    || (IN_FLIGHT.has(x.state) && app.activity.has(x.turn))));
  return live.at(-1)?.turn ?? null;
}

// Rook's presence: the mood and the small-caps label under it, as the desktop shows them. Resting has no label.
function presenceMood() {
  const turn = runningTurn();
  const doing = turn && app.rook !== "speaking" ? app.activity.get(turn)?.at(-1) : null;
  const heard = app.exchanges.some((x) => x.state === "hearing"
    || (x.voice && x.cmd && (!x.text) && x.phase !== "failed" && (x.phase || IN_FLIGHT.has(x.state))));
  if (voice.phase === "recording" || voice.phase === "asking") return ["listening", null];
  if (ui.preview && performance.now() < ui.preview.until) return [ui.preview.mood, null, true];
  if (voice.phase === "uploading" || heard) return ["transcribing", null];
  if (voice.playing) return ["speaking", null];
  if (app.card) return ["waiting", null];
  if (app.away) return ["away", null];
  if (doing) return ["thinking", doing];
  const desk = app.rook;
  if (desk === "listening" || desk === "transcribing" || desk === "speaking" || desk === "thinking") return [desk, null];
  if (desk === "error") return ["error", null];
  return [app.dark ? "dark" : "resting", null];
}

const MOOD_LABELS = { listening: "Listening", transcribing: "Transcribing", thinking: "Thinking" };

function renderPresence() {
  const [mood, doing, preview] = presenceMood();
  const label = mood === "thinking" && doing ? KIND_WORDS[doing.kind] ?? "Thinking" : MOOD_LABELS[mood]
    ?? (mood === "speaking" && app.collapsed && !app.card ? "Speaking" : "");  // With no text to read, speech says so too.
  $("presence-label").textContent = label;
  $("shell").dataset.mood = mood;
  const talkLabel = voice.phase === "recording" ? "Stop and send to Rook"
    : voice.playing ? "Stop Rook speaking and talk" : "Talk to Rook";
  $("presence").setAttribute("aria-label", talkLabel);
  syncViews();
  if (voice.phase !== "recording") $("clock").textContent = "0:00";
  if (typeof RookPresence !== "undefined") RookPresence.set(mood, doing?.kind ?? null, { preview });
  renderNote();
}

// One quiet line under the presence: the connection first, then the newest thing voice has to say.
let noteText = "";
let noteTimer;
function note(text, seconds = 8) {
  noteText = text;
  clearTimeout(noteTimer);
  if (seconds) noteTimer = setTimeout(() => { noteText = ""; renderNote(); }, seconds * 1000);
  renderNote();
}

function renderNote() {
  const line = $("presence-note");
  const words = app.away ? (voice.pending ? "Rook is out of reach. Your recording waits here and sends when Rook is back."
    : "Rook is out of reach. What you type waits here and sends when Rook is back.") : noteText || app.held?.label || "";
  line.textContent = words;
  line.hidden = !words;
}

// Voice in: a tap on the presence starts a recording, a second tap sends it. A tap while Rook speaks on the phone
// stops the speech at once and starts a recording, as a talk key does at the desk.
const RECORD_MAX_SECONDS = 3600;  // One hour: about 14 MB of Opus at 32 kbps, inside the server's 25 MiB.
const RECORD_MAX_BYTES = 24 * 1024 * 1024;
const RECORD_MIN_SECONDS = 0.5;
const voice = {
  phase: "idle",  // idle, asking (the microphone is opening), recording, uploading
  stream: null, recorder: null, chunks: [], bytes: 0, startedAt: 0, why: null, capTimer: null,
  audio: null, meter: null, pending: null, uploading: false, retryTimer: null, wake: null,
  playing: false, queue: null, muted: new Set(), old: new Set(), played: [], els: [], cur: 0, failedTurn: null,
  maxSeconds: RECORD_MAX_SECONDS,
};

function onPresenceTap() {
  unlockAudio();
  if (voice.phase === "recording") return finishRecording("tap");
  if (voice.phase === "asking") return;
  if (voice.playing || voice.queue) stopSpeech();
  startRecording();
}

// Minimal valid 44-byte silent PCM WAV data URI used to genuinely unlock <audio> elements inside iOS user gestures.
const SILENT_WAV = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

function unlockAudio() {
  // Play a tiny silent clip inside a user gesture so iOS Safari / standalone PWA allows async el.play() seconds later.
  for (const el of voice.els) {
    if (el.dataset.unlocked === "1" || el.dataset.piece) continue;
    el.dataset.unlocked = "1";
    const prevMuted = el.muted;
    el.muted = true;
    el.src = SILENT_WAV;
    const p = el.play();
    if (p && typeof p.then === "function") {
      p.then(() => {
        if (!el.dataset.piece) {
          el.pause();
          el.removeAttribute("src");
        }
        el.muted = prevMuted;
      }).catch(() => {
        el.muted = prevMuted;
        delete el.dataset.unlocked;
      });
    } else {
      el.muted = prevMuted;
    }
  }
  try {  // The tap also starts the audio clock that measures Rook's speech for the globe.
    voice.audio ??= new AudioContext();
    voice.audio.resume();
  } catch { /* The globe then moves to a stand-in rhythm. */ }
}

// Rook's speech level as it plays here, as the desk measures its own: the RMS of each 50 ms, under 0.01 silent, times
// 3.5. The analyser listens to a copy of the element's sound (captureStream), so playback never depends on it.
// Where a browser has no captureStream, or the audio clock is not running, the globe moves to a stand-in rhythm.
function speechLevels(el) {
  speechLevelsOff();
  const ctx = voice.audio;
  if (!ctx || ctx.state !== "running" || typeof el.captureStream !== "function") return;
  try {
    const stream = el.captureStream();
    if (!stream.getAudioTracks().length) return;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    voice.speechSource = source;
    voice.speechMeter = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) sum += v * v;
      const rms = Math.sqrt(sum / samples.length);
      RookPresence.setSpeech(rms < 0.01 ? 0 : Math.min(1, rms * 3.5));
    }, 50);
  } catch {
    speechLevelsOff();
  }
}

function speechLevelsOff() {
  clearInterval(voice.speechMeter);
  voice.speechMeter = null;
  voice.speechSource?.disconnect();
  voice.speechSource = null;
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    note("This browser cannot record here. Type below instead.");
    return;
  }
  voice.phase = "asking";
  renderPresence();
  try { await native.audio.beginRecording?.(); } catch { /* The browser still records. */ }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    voice.phase = "idle";
    native.audio.endRecording?.();
    haptic("error");
    note(err?.name === "NotAllowedError" || err?.name === "SecurityError"
      ? "Rook cannot use the microphone. Allow it for this site in the browser's settings, or type below."
      : "The microphone did not start. Tap Rook to try again, or type below.", 12);
    renderPresence();
    return;
  }
  let recorder;
  try {
    recorder = new MediaRecorder(stream, { audioBitsPerSecond: 32000 });
  } catch {
    recorder = new MediaRecorder(stream);
  }
  Object.assign(voice, { stream, recorder, chunks: [], bytes: 0, startedAt: performance.now(), why: null });
  recorder.ondataavailable = (e) => {
    if (!e.data.size) return;
    voice.chunks.push(e.data);
    voice.bytes += e.data.size;
    if (voice.bytes > RECORD_MAX_BYTES) finishRecording("long");
  };
  recorder.onstop = recorded;
  recorder.start(1000);
  voice.capTimer = setTimeout(() => finishRecording("long"), voice.maxSeconds * 1000);
  meterOn(stream);
  keepAwake(true);
  voice.phase = "recording";
  noteText = "";
  renderPresence();
}

function finishRecording(why) {
  if (voice.phase !== "recording") return;
  voice.why = why;
  clearTimeout(voice.capTimer);
  voice.phase = "uploading";
  try { voice.recorder.stop(); } catch { recorded(); }
  for (const track of voice.stream.getTracks()) track.stop();
  meterOff();
  native.audio.endRecording?.();
  if (why !== "cancel") haptic("send");
  renderPresence();
}

// Cancel while listening: the recording stops and nothing is sent.
function cancelRecording() {
  if (voice.phase === "asking") return;
  finishRecording("cancel");
}

async function recorded() {
  const seconds = (performance.now() - voice.startedAt) / 1000;
  const type = voice.recorder?.mimeType || voice.chunks[0]?.type || "audio/webm";
  const blob = new Blob(voice.chunks, { type });
  Object.assign(voice, { recorder: null, stream: null, chunks: [] });
  if (voice.why === "cancel") {
    voice.phase = "idle";
    keepAwake(false);
    renderPresence();
    return;
  }
  if (seconds < RECORD_MIN_SECONDS || !blob.size) {
    voice.phase = "idle";
    note("That was too short to hear. Tap once to start, and again to send.");
    renderPresence();
    return;
  }
  if (voice.why === "long") note("That reached the longest recording Rook takes, so Rook took what you said so far.", 10);
  const id = newId();
  // The photos in the tray go with what was said, those still being prepared too, as a typed request waits for them.
  while (photos.busy) await new Promise((done) => setTimeout(done, 50));
  const images = takePhotos(id);
  voice.pending = { id, blob, at: Date.now() / 1000, images };
  app.exchanges.push({ key: `c:${id}`, cmd: id, voice: true, text: "", at: voice.pending.at, phase: "sending", images });
  $("talk").scrollTop = 0;
  render();
  uploadPending();
}

async function uploadPending() {
  const job = voice.pending;
  if (!job || voice.uploading) return;
  voice.uploading = true;
  voice.phase = "uploading";
  const x = app.exchanges.find((e) => e.cmd === job.id);
  try {
    const refused = job.images ? await uploadPhotos(job.id) : null;
    if (refused) {  // Rook will not take a photo: the recording does not go without it.
      voice.pending = null;
      photos.held.delete(job.id);
      if (x) Object.assign(x, { phase: "failed", error: refused });
      return;
    }
    const headers = { "Content-Type": job.blob.type, "X-Rook-Command": job.id };
    if (job.images) headers["X-Rook-Images"] = String(job.images);  // Rook refuses it if it holds fewer.
    const res = await net("/audio", { method: "POST", body: job.blob, headers });
    if (res.status === 401) return showPairing();
    let data = {};
    try { data = (await res.json()) ?? {}; } catch { /* An empty body reads as a refusal below. */ }
    if (missingPhotos(job.id, res.status, data)) throw new Error("photos");
    if (res.status === 429) {
      note(data.error ?? "Rook is still hearing your last recording.");
      throw new Error("busy");
    }
    if (res.status >= 500) throw new Error("busy");
    voice.pending = null;
    photos.held.delete(job.id);
    if (x && data.ok) {
      const twin = app.exchanges.find((e) => e.turn === data.turn && e !== x);
      if (twin) {
        twin.voice = true;
        twin.images ??= x.images;
        app.exchanges = app.exchanges.filter((e) => e !== x);
      } else {
        Object.assign(x, { turn: data.turn, phase: null, state: x.state ?? "accepted" });
      }
    } else if (x) {
      Object.assign(x, { phase: "failed", error: data.error ?? "Rook did not take the recording." });
    }
  } catch (err) {
    if (err instanceof Unpaired) return;
    // Kept, with its id and its photos, and sent again once Rook answers: the server runs one command id once.
    clearTimeout(voice.retryTimer);
    voice.retryTimer = setTimeout(uploadPending, 3000);
  } finally {
    voice.uploading = false;
    if (!voice.pending && voice.phase === "uploading") voice.phase = "idle";
    render();
  }
}

function meterOn(stream) {
  try {
    voice.audio ??= new AudioContext();
    voice.audio.resume();
    const source = voice.audio.createMediaStreamSource(stream);
    const analyser = voice.audio.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let floor = 0.01, helixLevel = 0;
    voice.meter = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) sum += v * v;
      const rms = Math.sqrt(sum / samples.length);
      floor = Math.min(rms, floor * 1.002 + 0.00002);
      ui.level = Math.min(1, Math.max(0, (rms - floor) * 9));
      helixLevel = mix(helixLevel, ui.level, 1 - Math.exp(-0.033 * 16));
      if (typeof RookPresence !== "undefined") RookPresence.setLevel(helixLevel);
      renderClock();
    }, 33);
    voice.meterSource = source;
  } catch {
    voice.meter = null;  // Without a meter the ring still listens; it only does not move with the voice.
  }
}

function meterOff() {
  clearInterval(voice.meter);
  voice.meter = null;
  ui.level = 0;
  voice.meterSource?.disconnect();
  if (typeof RookPresence !== "undefined") RookPresence.setLevel(0);
}

async function keepAwake(on) {
  try { native.keepAwake?.(on); } catch { /* The browser's own wake lock follows. */ }
  try {
    if (on && !voice.wake && "wakeLock" in navigator && !document.hidden) {
      voice.wake = await navigator.wakeLock.request("screen");
      voice.wake.addEventListener("release", () => { voice.wake = null; });
    } else if (!on && voice.wake) {
      await voice.wake.release();
    }
  } catch { /* The screen may still sleep; nothing else changes. */ }
}

// Voice out: each speech event names a piece of the answer. The pieces play in order on two audio elements that take
// turns, so the next piece is loaded while one plays and starts the moment it ends.
const PREFER_M4A = (() => {
  try { return new Audio().canPlayType('audio/ogg; codecs="opus"') === ""; } catch { return false; }
})();

function speechUrl(piece) {
  const base = `/speech/${encodeURIComponent(piece.id)}`;
  return PREFER_M4A ? `${base}?format=m4a` : base;
}

function isOlderTurn(turn) {
  if (voice.old.has(turn)) return true;
  const mine = app.exchanges.find((e) => e.turn === turn);
  return Boolean(mine && app.exchanges.some((e) => e.turn && e.turn !== turn && e.at > mine.at));
}

function hearSpeech(d) {
  const me = store.get("rook.device")?.id;
  if (!d.turn || !d.id || !me || d.device !== me || voice.muted.has(d.turn) || voice.failedTurn === d.turn
      || isOlderTurn(d.turn)) return;
  const walkaway = window.RookWalkaway;
  if (walkaway && !walkaway.shouldAcceptSpeechChunk(d.turn)) return;
  if (walkaway) {
    walkaway.markSpeechStreamTurn(d.turn);
    if (document.visibilityState !== "visible" && walkaway.isEnabled() && d.text) {
      walkaway.postLocalUpdate(d.turn, d.text, { silent: true });
    }
  }
  if (!voice.queue || voice.queue.turn !== d.turn) {
    if (voice.queue) voice.old.add(voice.queue.turn);
    stopSpeech(false);
    voice.queue = { turn: d.turn, next: 0, pieces: new Map(), said: [], now: null, endedAt: 0 };
  }
  if (Number.isInteger(d.index) && d.index >= voice.queue.next) voice.queue.pieces.set(d.index, d);
  pumpSpeech();
}

// This phone's own voice for a turn, piece by piece: the texts it has said and the piece playing (q.now). Null for a
// whole-turn replay, which keeps the written answer, and once the voice is done with the turn: the turn has ended and
// nothing plays or waits, and either the answer's spoken part is all said or SPEECH_SETTLE_MS have passed in silence.
const SPEECH_SETTLE_MS = 4000;
function phoneSpeech(turn) {
  const q = voice.queue;
  if (!q || q.whole || q.turn !== turn || !(q.said.length || q.now)) return null;
  if (q.now || q.pieces.size) return q;
  const x = app.exchanges.find((e) => e.turn === turn);
  if (!x || IN_FLIGHT.has(x.state)) return q;
  if (!x.answer) return null;
  const said = q.said.join(" ").split(/\s+/).filter(Boolean).length;
  const lead = plainWords(splitAnswer(x.answer).lead).split(" ").filter(Boolean).length;
  return said < lead && performance.now() - q.endedAt < SPEECH_SETTLE_MS ? q : null;
}

// A reply this phone will speak: its draft stays hidden, so the words come in with the voice, not ahead of it.
function awaitsVoice(x) {
  return Boolean(x.voice && x.turn && IN_FLIGHT.has(x.state) && !voice.muted.has(x.turn) && voice.failedTurn !== x.turn
    && !(voice.queue?.turn === x.turn && voice.queue.whole));
}

// How far the phone's voice is into the clip playing, in seconds, and the clip's length (0 while unknown).
function phoneClock() {
  const el = voice.els[voice.cur];
  const known = el && Number.isFinite(el.duration) && el.duration > 0;
  return { at: known ? el.currentTime : 0, seconds: known ? el.duration : 0 };
}

function pumpSpeech() {
  const q = voice.queue;
  if (!q) return;
  const piece = q.pieces.get(q.next);
  const el = voice.els[voice.cur];
  if (!voice.playing && piece) {
    voice.playing = true;
    q.now = piece;
    loadPiece(el, piece).then(() => voice.queue === q && el.play()).then(() => {
      if (voice.queue !== q) return;
      voice.played.push(piece.id);
      // Heard only on screen: a hidden app can resolve play() and still make no sound, so its notification plays it.
      if (document.visibilityState === "visible") window.RookWalkaway?.markTurnPlayed?.(q.turn);
      speaking(true);
      if (typeof RookPresence !== "undefined") speechLevels(el);
    }).catch((err) => {
      if (voice.queue !== q) return;
      if (err && err.name === "NotAllowedError") {
        voice.playing = false;
        showAudioUnlockPrompt(el, piece, q.turn);
      } else {
        speechFailed(q.turn);
      }
    });
  }
  // The piece after this one waits, loaded, in the other element.
  const after = q.pieces.get(q.next + (voice.playing ? 1 : 0));
  const other = voice.els[voice.cur ^ 1];
  if (voice.playing && after && other.dataset.piece !== after.id) loadPiece(other, after).catch(() => {});
}

// A browser plays the clip from its address. The native app fetches it through the bridge, which carries the
// device's cookie, and plays it from a blob address that goes when the clip is done.
async function loadPiece(el, piece) {
  if (el.dataset.piece === piece.id) return;
  el.dataset.piece = piece.id;
  dropBlob(el);
  if (!native.isNative) {
    el.src = speechUrl(piece);
    el.load();
    return;
  }
  await native.loadSpeech(el, speechUrl(piece), () => el.dataset.piece === piece.id);
}

function dropBlob(el) {
  if (native.isNative) native.dropBlob(el);
}

function pieceEnded(event) {
  if (event.target === voice.els[voice.cur]) reportPlayback(true);
  dropBlob(event.target);
  const q = voice.queue;
  voice.playing = false;
  if (!q) return speaking(false);
  if (q.now && !q.whole) q.said.push(q.now.text);
  q.now = null;
  q.endedAt = performance.now();
  q.pieces.delete(q.next);
  q.next += 1;
  voice.cur ^= 1;
  pumpSpeech();
  renderSoon();
  if (!voice.playing) {
    clearTimeout(voice.settle);
    voice.settle = setTimeout(renderSoon, SPEECH_SETTLE_MS + 50);
    // Speech may still be on its way; the sphere settles after a short pause with nothing to play,
    // and we release finished <audio> sources so iOS drops the stale Now Playing lock-screen widget.
    clearTimeout(voice.quiet);
    voice.quiet = setTimeout(() => {
      if (voice.playing) return;
      speaking(false);
      if (!voice.queue || voice.queue.pieces.size === 0) {
        for (const el of voice.els) {
          el.pause();
          el.removeAttribute("src");
          el.load();
          dropBlob(el);
          delete el.dataset.piece;
        }
      }
    }, 700);
  }
}

function showAudioUnlockPrompt(el, piece, turn) {
  let bar = document.getElementById("rook-audio-unlock");
  if (bar) bar.remove();
  bar = document.createElement("div");
  bar.id = "rook-audio-unlock";
  bar.className = "rook-pwa-banner";
  const label = document.createElement("span");
  label.textContent = "Rook has audio ready";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "rook-pwa-btn";
  btn.textContent = "Play Voice";
  btn.addEventListener("click", () => {
    bar.remove();
    unlockAudio();
    if (!voice.queue || voice.queue.turn !== turn) return;
    voice.playing = true;
    el.play().then(() => {
      voice.played.push(piece.id);
      window.RookWalkaway?.markTurnPlayed?.(turn);
      speaking(true);
      if (typeof RookPresence !== "undefined") speechLevels(el);
    }).catch(() => speechFailed(turn));
  });
  bar.append(label, btn);
  document.body.prepend(bar);
}

function speechFailed(turn) {
  stopSpeech(false);
  voice.failedTurn = turn;
  note("Rook's voice did not play on this phone. The answer is below in text.", 12);
}

let playbackReport = Promise.resolve();
function reportPlayback(ended) {
  const el = voice.els[voice.cur];
  if (!voice.playing || !voice.queue || !el?.dataset.piece || el.error || !Number.isFinite(el.duration) || el.duration <= 0) return;
  const elapsed = ended ? el.duration : el.currentTime;
  if (!ended && (!(elapsed > 0) || elapsed >= el.duration)) return;
  const body = { id: newId(), kind: ended ? "playback_end" : "playback_cut", turn: voice.queue.turn,
    clip: el.dataset.piece, elapsed, duration: el.duration };
  playbackReport = playbackReport.then(() => api("/command", body, { keepalive: true })).catch(() => {
    if (!ended) note("Rook could not save where playback stopped.");
  });
}

function stopSpeech(mute = true) {
  reportPlayback(false);
  if (mute && voice.queue) voice.muted.add(voice.queue.turn);
  for (const el of voice.els) {
    el.pause();
    el.removeAttribute("src");
    dropBlob(el);
    delete el.dataset.piece;
  }
  voice.queue = null;
  voice.playing = false;
  speaking(false);
}

function speaking(on) {
  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.metadata = on ? new MediaMetadata({ title: "Rook", artist: "Speaking",
        artwork: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }] }) : null;
      navigator.mediaSession.playbackState = on ? "playing" : "none";
    } catch { /* Lock-screen controls are a courtesy. */ }
  }
  if (!on) speechLevelsOff();
  try { on ? native.audio.beginSpeaking?.() : native.audio.endSpeaking?.(); } catch { /* Audio focus is a courtesy. */ }
  if (!on && voice.phase === "idle") keepAwake(false);
  renderPresence();
  renderSoon();
}

function setupVoice() {
  voice.els = [$("voice-a"), $("voice-b")];
  for (const el of voice.els) {
    el.addEventListener("ended", pieceEnded);
    el.addEventListener("error", () => { if (voice.playing && el === voice.els[voice.cur]) speechFailed(voice.queue?.turn); });
  }
  if ("mediaSession" in navigator) {
    for (const action of ["pause", "stop"]) {
      try { navigator.mediaSession.setActionHandler(action, () => stopSpeech()); } catch { /* Not offered here. */ }
    }
  }
  $("presence").addEventListener("click", onPresenceTap);
  const toggle = $("ask-voice");
  const aloud = () => toggle.getAttribute("aria-pressed") === "true";
  toggle.setAttribute("aria-pressed", String(store.get("rook.aloud") === true));
  toggle.addEventListener("click", () => {
    toggle.setAttribute("aria-pressed", String(!aloud()));
    store.set("rook.aloud", aloud());
    if (aloud()) unlockAudio();
  });
}

async function startTurnAudioStream(turnId) {
  const url = `/speech/turn/${encodeURIComponent(turnId)}${PREFER_M4A ? "?format=m4a" : ""}`;
  stopSpeech(false);
  const el = voice.els[voice.cur];
  if (!el) return { ok: false, url };
  const x = app.exchanges.find((e) => e.turn === turnId);
  const q = { turn: turnId, next: 0, pieces: new Map(), whole: true, said: [], endedAt: 0,
              now: { id: `turn:${turnId}`, text: plainWords(splitAnswer(x?.answer).lead) } };
  voice.queue = q;
  el.dataset.piece = `turn:${turnId}`;
  voice.playing = true;
  try {
    if (native.isNative) await native.loadSpeech(el, url, () => voice.queue === q);
    else el.src = url;
    if (voice.queue !== q) return { ok: false, url, cancelled: true };
    await el.play();
    if (voice.queue !== q) return { ok: false, url, cancelled: true };
    speaking(true);
    if (typeof RookPresence !== "undefined") speechLevels(el);
    return { ok: true, url };
  } catch (err) {
    if (voice.queue !== q) return { ok: false, url, cancelled: true };
    stopSpeech(false);
    el.load();
    return { ok: false, url, err };
  }
}

async function toggleTurnAudio(turnId) {
  if (!turnId) return false;
  if (isPlayingTurn(turnId)) {
    stopSpeech(false);
    return true;
  }
  unlockAudio();
  const res = await startTurnAudioStream(turnId);
  if (!res.ok && !res.cancelled) {
    note("Rook's voice could not play for that reply.");
  }
  return res.ok;
}

async function playTurnAudio(turnId) {
  const walkaway = window.RookWalkaway;
  if (!turnId || !walkaway || !walkaway.beginTurnAudio(turnId)) return false;
  let played = false;
  try {
    const res = await startTurnAudioStream(turnId);
    played = res.ok;
    if (!res.ok && res.err && res.err.name === "NotAllowedError") {
      walkaway.showPlayAudioBanner(turnId, res.url);
    }
    return played;
  } finally {
    walkaway.finishTurnAudio(turnId, { played: played && document.visibilityState === "visible" });
  }
}

function deliverWalkawayUpdate(turnId, preview) {
  const walkaway = window.RookWalkaway;
  if (!walkaway || !turnId) return;
  const isActive = document.visibilityState === "visible";
  const aloud = $("ask-voice")?.getAttribute("aria-pressed") === "true";
  // Android handles background notifications. Only the owner's voice setting can start playback here.
  const willPlayAudio = (walkaway.isEnabled() && native.platform !== "android") || (isActive && aloud);
  if (!isActive && walkaway.isEnabled() && preview) {
    walkaway.postLocalUpdate(turnId, preview, { silent: willPlayAudio });
  }
  if (!willPlayAudio || !walkaway.canStartTurnAudio(turnId)) return;
  playTurnAudio(turnId);
}

// Stop: while a turn runs and the field is empty, the send control's place offers Stop for that turn.
const stops = new Map();  // turn -> "sent" | "stale"

function renderStop() {
  const turn = (voice.playing && voice.queue?.turn) || app.exchanges.find((x) => app.narration.get(x.turn)?.active_id)?.turn
    || runningTurn();
  const show = Boolean(turn) && !$("ask-text").value.trim() && stops.get(turn) !== "stale";
  const button = $("ask-stop");
  button.hidden = !show;
  $("ask-send").hidden = show;
  button.disabled = show && stops.get(turn) === "sent";
  button.setAttribute("aria-label", button.disabled ? "Stopping this turn" : "Stop this turn");
  button.dataset.turn = turn ?? "";
}

async function stopTurn() {
  const button = $("ask-stop");
  const turn = button.dataset.turn;
  if (!turn) return;
  button.disabled = true;
  if (voice.queue?.turn === turn) {
    stopSpeech();
    await playbackReport;
    if (!app.exchanges.some((x) => x.turn === turn && IN_FLIGHT.has(x.state))) return render();
  }
  try {
    const { data } = await api("/command", { id: newId(), kind: "stop", turn });
    if (data.ok) stops.set(turn, "sent");
    else if (data.error === "stale") stops.set(turn, "stale");  // That turn had already ended: the control goes.
  } catch (err) {
    if (err instanceof Unpaired) return;
  }
  render();
}

function renderLink() {
  app.away = !(navigator.onLine && app.connected);
  const shell = $("shell");
  const link = app.away ? (navigator.onLine ? "connecting" : "down") : "up";
  shell.dataset.link = link;
  $("link-label").textContent = { up: app.machine || "Connected", connecting: "Reconnecting", down: "Offline" }[link];
  renderPresence();
}

let linkTimer;
function setConnected(up) {
  app.connected = up;
  clearTimeout(linkTimer);
  if (up) renderLink();
  else linkTimer = setTimeout(renderLink, 1200);  // A routine reconnect passes without a flicker.
  for (const x of app.exchanges) if (x.cmd && !x.turn && x.phase !== "failed") x.phase = up ? "sending" : "offline";
  render();
}

// The waiting card: what asks, for what, in the card's own words, with Allow and Decline. It redraws whenever its id
// or its words change.
let cardShown = null;
let cardBusy = false;  // An answer is on its way: the buttons stay inactive, even on a card drawn meanwhile.
function renderCard() {
  const box = $("card");
  const card = app.card;
  if (!card) {
    box.hidden = true;
    cardShown = null;
    return;
  }
  // Drawn again when the card itself changes: a stored card, replayed, has only a summary, and the live or whole one
  // with the same id brings its full words after it.
  if (cardShown === card) return;
  cardShown = card;
  $("card-note").hidden = true;
  box.replaceChildren();
  box.append(make("h2", "card-title", card.tool ? `Rook wants to use ${card.tool}.` : "Rook needs your answer."));
  box.lastChild.id = "card-title";
  if (card.count > 1) box.append(make("p", "turn-note", `Card 1 of ${card.count}`));
  const question = make("div", "card-question");
  question.append(make("p", null, card.question ?? ""));
  for (const option of card.options ?? []) {
    question.append(make("p", "card-option", typeof option === "string" ? option : option.label ?? ""));
  }
  box.append(question);
  if (card.desk) {  // A question with options is answered at the desk in this release.
    box.append(make("p", "turn-note", "Answer this one at your desk."));
    box.hidden = false;
    return;
  }
  const row = make("div", "card-actions");
  const allow = make("button", "button button-primary", "Allow");
  const decline = make("button", "button", "Decline");
  allow.type = decline.type = "button";
  allow.disabled = decline.disabled = cardBusy;
  allow.addEventListener("click", () => answerCard(card, true, [allow, decline]));
  decline.addEventListener("click", () => answerCard(card, false, [allow, decline]));
  row.append(decline, allow);
  box.append(row);
  box.hidden = false;
}

function cardNote(text) {
  const note = $("card-note");
  note.textContent = text;
  note.hidden = false;
  clearTimeout(cardNote.timer);
  cardNote.timer = setTimeout(() => {
    note.hidden = true;
    render();  // A presence-only view held open for the note tucks the text away again.
  }, 7000);
}

async function answerCard(card, allow, buttons) {
  for (const b of buttons) b.disabled = true;
  cardBusy = true;
  try {
    const { data } = await api("/command", { id: newId(), kind: "card", card: card.id, allow, answers: {} });
    if (data.ok || data.error === "stale") {
      if (app.card?.id === card.id) app.card = null;
      if (data.error === "stale") cardNote("That card had already closed, so nothing changed.");
      render();
      return;
    }
    cardNote(data.error ?? "Rook did not take the answer. Try again.");
  } catch (err) {
    if (err instanceof Unpaired) return;
    cardNote("The answer did not reach Rook. Try again.");
  } finally {
    cardBusy = false;
    for (const b of document.querySelectorAll("#card .card-actions button")) b.disabled = false;
  }
}

// Presence only: the text tucks away below the screen and Rook fills it. The arrow at the bottom brings the text back
// as it was, since it stays laid out while hidden. A card opens the text until it is answered, and its note keeps it
// open until it has been read: neither can wait unseen. A new ending to a request (an answer, a refusal, no answer)
// and work that waits on the owner mark the arrow with a dot.
let seenEnds = null;  // The endings there were when the text was last in view, so the arrow can mark new ones.
const ends = () => app.exchanges.map((x) => {
  const end = x.answer ? "answer" : x.phase === "failed" ? "failed"
    : x.state && !x.phase && !IN_FLIGHT.has(x.state) ? "closed" : null;
  return end && `${x.key} ${end}`;
}).filter(Boolean);

function setCollapsed(on) {
  const keys = document.activeElement === (on ? $("collapse") : $("expand"));  // A keyboard user keeps a focus.
  app.collapsed = on;
  store.set("rook.collapsed", on);
  render();
  if (keys) (on ? $("expand") : $("collapse")).focus({ preventScroll: true });
}

function renderCollapse() {
  const shell = $("shell");
  const on = app.collapsed && !app.card && $("card-note").hidden;
  shell.classList.toggle("asking", Boolean(app.card));
  if (shell.classList.contains("collapsed") !== on) {
    if (on) document.activeElement?.blur();  // The keyboard closes; the words typed so far stay in the field.
    shell.classList.toggle("collapsed", on);
    for (const el of [$("collapse"), $("talk")]) el.inert = on;
    $("expand").inert = $("headline").inert = !on;
    for (const el of [$("collapse"), $("expand")]) el.setAttribute("aria-expanded", String(!on));
    if (on && typeOpen()) closeType();
    syncViews();
  }
  if (!on && seenEnds) seenEnds = new Set(ends());
  const fresh = seenEnds ? ends().filter((key) => !seenEnds.has(key)).length : 0;
  const waiting = app.work.some((w) => w.state === "waiting") || Boolean(app.held);
  $("expand-flag").hidden = !fresh && !waiting;
  const news = [fresh && (fresh === 1 ? "one new reply" : `${NUMBER_WORDS[fresh] ?? fresh} new replies`),
                waiting && "something waits on you"].filter(Boolean);
  $("expand").setAttribute("aria-label", ["Show the text", ...news].join(", "));
  renderCaption();
}

// Live captions: with the text tucked away, Rook's newest words show under it, as the desk's captions do. An answer
// still being written shows its last words, a finished one its first. They go CAPTION_SECONDS after the newest word,
// unless Rook is still speaking.
const CAPTION_SECONDS = 20;
const CAPTION_CHARACTERS = 180;
let captionAt = 0;
let captionTimer;

function captionFresh() {
  captionAt = Date.now();
  clearTimeout(captionTimer);
  captionTimer = setTimeout(renderSoon, CAPTION_SECONDS * 1000 + 50);
}

function plainWords(text) {
  return String(text).replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/^\s*(?:[-*•]|\d+[.)]|#+)\s+/gm, "")
    .replace(/[`*]/g, "").replace(/\s+/g, " ").trim();
}

// Rook alone: one line says what matters now. First the owner's own request while Rook works on it, then what waits for the
// owner, then what Rook does, then a new reply. Nothing at rest, and nothing while Rook's words show in its place.
function renderHeadline() {
  const line = $("headline"), [mood, doing, preview] = presenceMood();
  if (preview) return;  // Themes shows a shape for a moment, and nothing happened.
  const own = app.exchanges.find((x) => x.turn && x.turn === runningTurn());
  const working = mood === "transcribing" ? ["One moment", "Reading back what you said"]
    : mood === "thinking" ? [doing ? KIND_WORDS[doing.kind] ?? "Thinking" : "Thinking", own?.text && isHumanExchange(own) ? own.text : ""] : null;
  const top = window.RookCommand?.top?.();
  const reply = seenEnds && app.exchanges.find((x) => x.answer && !isSilentPass(x) && !seenEnds.has(`${x.key} answer`));
  const says = !$("caption").hidden || mood === "speaking" ? null
    : working && (mood === "transcribing" || working[1]) ? working
    : top ? [top.title, top.note, top.asking ? "asking" : "letter"]
    : working ?? (reply ? ["One new reply", isHumanExchange(reply) ? reply.text ?? "" : ""] : null);
  const sig = JSON.stringify(says);
  if (line.dataset.sig === sig) return;
  line.dataset.sig = sig;
  line.toggleAttribute("data-asking", says?.[2] === "asking");
  line.toggleAttribute("data-letter", Boolean(says?.[2]));
  line.replaceChildren(...(says ? [make("strong", null, says[0]), make("small", null, says[1])] : []));
  if (says) RookMotion.animate(line, [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], "settle");
}

function renderCaption() {
  drawCaption();
  renderHeadline();
}

function drawCaption() {
  if (spoken.key !== null) return;  // Rook's voice draws the caption itself (spokenFrame).
  const line = $("caption");
  const x = app.exchanges[0];  // render sorts the newest first.
  const draft = x?.turn && !x.answer ? app.drafts.get(x.turn) : null;
  let words = x ? plainWords(x.answer ?? draft ?? "") : "";
  // What the voice says, or will say, shows only as it is said, never ahead of it or again after it.
  if (x && (awaitsVoice(x) || spoken.turn === x.turn || isPassing(x, x.answer ?? draft))) words = "";
  const live = voice.playing || app.rook === "speaking" || Date.now() - captionAt < CAPTION_SECONDS * 1000;
  line.hidden = !words || !live || !$("shell").classList.contains("collapsed");
  if (line.hidden) return;
  if (words.length > CAPTION_CHARACTERS) {
    words = draft ? `…${words.slice(-CAPTION_CHARACTERS).replace(/^\S*\s/, "")}`
      : `${words.slice(0, CAPTION_CHARACTERS).replace(/\s\S*$/, "")}…`;
  }
  line.textContent = words;
}

// With the text tucked away, the caption follows Rook's voice as the desk's captions do (phone/presence-host.js,
// newCaption): the sentence being said, in pages of at most two lines, each word rising in as the voice reaches it.
// The voice is this phone's own, or the desk's (the narration ledger). Between two sentences of one reply the last
// page stays, and once the voice is done it fades.
const WORD_IN = 0.26, WORD_RISE = 6, SPOKEN_HOLD_MS = 600, SPOKEN_OUT_MS = 600;
const spoken = { key: null, turn: null, pages: [], page: -1, heldAt: 0 };

function voiceNow() {
  const q = voice.queue;
  if (q?.now && voice.playing) return { key: q.now.id, turn: q.turn, text: q.now.text, ...phoneClock() };
  for (const [turn, n] of app.narration) {
    const p = n.pieces.find((piece) => piece.state === "speaking" || piece.state === "paused");
    if (!p?.text) continue;
    const at = p.state === "speaking" ? (performance.now() - p.from) / 1000 : p.elapsed || 0;
    if (p.duration > 0 && at > p.duration + 1) continue;  // The desk's word that it ended is still on its way.
    return { key: p.id, turn, text: p.text, seconds: p.duration > 0 ? p.duration : 0, at };
  }
  return null;
}

function spokenPages(words, line) {
  const lines = parseFloat(getComputedStyle(line).lineHeight);
  const fill = (part) => line.replaceChildren(...part.flatMap((w, k) => [...(k ? [" "] : []), make("span", "cap-word", w)]));
  const fits = (part) => { fill(part); return line.offsetHeight <= 2 * lines + 1; };
  const pages = [];
  while (words.length) {
    let n = 1;
    while (n < words.length && fits(words.slice(0, n + 1))) n++;
    // A page ends at the last clause break in the second half of what fits, so a thought stays whole.
    let cut = n;
    if (n < words.length) for (let k = n; k > Math.floor(n / 2); k--) if (/[,;:]$/.test(words[k - 1])) { cut = k; break; }
    pages.push(words.slice(0, cut));
    words = words.slice(cut);
  }
  return pages;
}

function spokenFrame() {
  const line = $("caption");
  const tucked = $("shell").classList.contains("collapsed");
  const v = tucked ? voiceNow() : null;
  const now = performance.now();
  if (!v) {
    if (spoken.key === null) return;
    const q = voice.queue;
    const between = tucked && (q && q.turn === spoken.turn && phoneSpeech(q.turn) || app.rook === "speaking");
    if (between) spoken.heldAt = now;
    const out = tucked ? (now - spoken.heldAt - SPOKEN_HOLD_MS) / SPOKEN_OUT_MS : 1;
    line.style.opacity = out > 0 ? Math.max(0, 1 - out).toFixed(3) : "";
    if (out < 1) return;
    spoken.key = null;
    spoken.pages = [];
    line.style.opacity = "";
    line.hidden = true;
    line.replaceChildren();
    renderCaption();
    return;
  }
  if (v.key !== spoken.key) {
    line.hidden = false;
    renderHeadline();
    line.style.opacity = "";
    line.style.visibility = "hidden";
    const words = v.text.split(/\s+/).filter(Boolean);
    const starts = wordStarts(words);
    const sentences = [[]];  // A page never runs from one sentence into the next.
    for (const w of words) {
      sentences.at(-1).push(w);
      if (/[.!?]$/.test(w)) sentences.push([]);
    }
    let i = 0;
    spoken.pages = sentences.filter((part) => part.length).flatMap((part) => spokenPages(part, line))
      .map((page) => page.map((w) => ({ w, start: starts[i++] })));
    line.style.visibility = "";
    Object.assign(spoken, { key: v.key, turn: v.turn, page: -1 });
  }
  spoken.heldAt = now;
  const seconds = v.seconds || v.text.length * 0.053;  // Until the clip's length is known, the desk's reading pace.
  const at = v.seconds ? v.at : 0;
  let page = 0;
  while (page + 1 < spoken.pages.length && spoken.pages[page + 1][0].start * seconds <= at) page++;
  if (page !== spoken.page) {
    spoken.page = page;
    const words = spoken.pages[page] ?? [];
    line.replaceChildren(...words.flatMap((word, k) => {
      word.el = make("span", "cap-word", word.w);
      word.shown = -1;
      return [...(k ? [" "] : []), word.el];
    }));
  }
  for (const word of spoken.pages[page] ?? []) {
    const e = Math.round(100 * (1 - (1 - Math.min(1, Math.max(0, (at - word.start * seconds) / WORD_IN))) ** 3)) / 100;
    if (e === word.shown) continue;
    word.shown = e;
    word.el.style.opacity = e;
    word.el.style.transform = e < 1 ? `translateY(${(WORD_RISE * (1 - e)).toFixed(2)}px)` : "";
  }
}

function setupCollapse() {
  $("collapse").addEventListener("click", () => {
    ui.peeking = false;
    setCollapsed(true);
  });
  $("expand").addEventListener("click", () => {
    ui.peeking = ui.view.listen.target === 1;
    setCollapsed(false);
  });
  $("headline").addEventListener("click", () => {
    haptic("press");
    if ($("headline").hasAttribute("data-letter")) go("command");
    else setCollapsed(false);
  });
  setupPull();
}

// Pull down to leave Rook alone. Swipe up or down to read, even while talking.
// The camera follows the finger and keeps its speed on release.
const PULL_SLOP = 10;

function setupPull() {
  const shell = $("shell");
  let pull = null;
  let swallow = false;  // The click that ends a pull is not a tap.
  shell.addEventListener("pointerdown", (e) => {
    if (pull || !e.isPrimary || e.button > 0) return;
    const collapsed = shell.classList.contains("collapsed"), listening = ui.view.listen.target === 1;
    // Send acts on pointerup. The arrow can move under the finger before the click arrives.
    swallow = collapsed && Boolean(e.target.closest("#ask-mic"));
    if (shell.dataset.view === "center") return;
    if (e.target.closest(".dock, .sheet, .composer, .scrim, .toast, input, textarea, .card, [data-pan], [data-swipe]")) return;
    const reveal = collapsed || (listening && !ui.peeking);
    if (!reveal && !e.target.closest("#presence, #collapse") && (!e.target.closest("#talk") || $("talk").scrollTop > 0)) return;
    const alone = reveal ? 0 : 1, peek = reveal && listening ? 1 : 0;
    const driven = [[ui.view.alone, Number(collapsed), alone], [ui.view.peek, Number(ui.peeking), peek]]
      .filter(([, from, to]) => from !== to);
    pull = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, last: 0, v: 0,
      reveal, alone, peek, driven, travel: clamp(ui.H * 0.32, 200, 320) };
  });
  shell.addEventListener("pointermove", (e) => {
    if (!pull || e.pointerId !== pull.id) return;
    const dx = Math.abs(e.clientX - pull.x), dy = e.clientY - pull.y;
    const way = pull.reveal ? Math.abs(dy) : dy;
    if (!pull.on) {
      if (way < 0 || (dx > PULL_SLOP && dx > way)) { pull = null; return; }
      if (way < PULL_SLOP) return;
      pull.on = swallow = true;
      if (pull.reveal) shell.classList.add("revealing");
      try { shell.setPointerCapture(e.pointerId); } catch { /* Already gone. */ }
    }
    pull.v = mix(pull.v, (way - pull.last) / Math.max(1, e.timeStamp - pull.t), 0.6);
    pull.last = way;
    pull.t = e.timeStamp;
    const { travel } = pull;
    pull.g = way > travel ? 1 + rubber(way - travel, 80) / travel : Math.max(0, way / travel);
    for (const [spring, from, to] of pull.driven) {
      spring.jump(mix(from, to, pull.g));
      spring.held = true;
    }
  });
  // The browser cancels the pointer when it starts scrolling. Leave the words free to scroll up.
  let start = null;
  shell.addEventListener("touchstart", (e) => { start = e.touches[0]; }, { passive: true });
  shell.addEventListener("touchmove", (e) => {
    if (!pull || !start || !e.cancelable) return;
    const dx = e.touches[0].clientX - start.clientX, dy = e.touches[0].clientY - start.clientY;
    if (pull.on || (Math.abs(dy) > Math.abs(dx) && (pull.reveal || dy > 0))) e.preventDefault();
  }, { passive: false });
  const end = (e) => {
    if (!pull || e.pointerId !== pull.id) return;
    const p = pull;
    pull = null;
    if (!p.on) return;
    shell.classList.remove("revealing");
    // A short nudge on Rook should settle back even if the finger moved quickly.
    const vg = p.last > 3 * PULL_SLOP ? p.v * 1000 / p.travel : 0;
    for (const [spring, from, to] of p.driven) {
      spring.held = false;
      spring.velocity = vg * (to - from);
    }
    if (p.g + project(vg) > 0.5) {
      ui.peeking = Boolean(p.peek);
      if (app.collapsed !== Boolean(p.alone)) setCollapsed(Boolean(p.alone));
    }
    syncViews();
  };
  for (const kind of ["pointerup", "pointercancel"]) shell.addEventListener(kind, end);
  shell.addEventListener("click", (e) => {
    if (!swallow) return;
    swallow = false;
    e.stopPropagation();
    e.preventDefault();
  }, true);
}

// Sending: a request shows at once, goes out with an id made here, and a retry reuses that id.
function saveOutbox() {
  store.set("rook.outbox", app.outbox);
}

function send(text) {
  const msg = { id: newId(), text, at: Date.now() / 1000 };
  if ($("ask-voice").getAttribute("aria-pressed") === "true") msg.voice = true;  // Answered aloud on this phone too.
  const images = takePhotos(msg.id);
  if (images) msg.images = images;  // The outbox keeps the count; the photos themselves stay in memory.
  app.outbox.push(msg);
  saveOutbox();
  app.exchanges.push({ key: `c:${msg.id}`, cmd: msg.id, text, at: msg.at, phase: app.connected ? "sending" : "offline",
                       images });
  render();
  $("talk").scrollTop = 0;
  flush();
}

let retryTimer;
async function flush() {
  if (!app.connected) return;
  for (const msg of [...app.outbox]) {
    if (sending.has(msg.id)) continue;
    const x = app.exchanges.find((e) => e.cmd === msg.id);
    if (Date.now() / 1000 - msg.at > OUTBOX_MAX_SECONDS) {  // Too old to send safely: the owner decides.
      app.outbox = app.outbox.filter((m) => m.id !== msg.id);
      saveOutbox();
      photos.held.delete(msg.id);
      if (x) Object.assign(x, { phase: "failed", old: true, error: "Not sent: too old. Send it again." });
      render();
      continue;
    }
    sending.add(msg.id);
    try {
      const command = { id: msg.id, kind: "ask", text: msg.text, mode: "queue", at: msg.at };
      if (msg.voice) command.voice = true;
      if (msg.images) command.images = msg.images;  // Rook refuses it if it holds fewer.
      // Its photos first, then the request under the same id. A photo Rook will not take ends the request here.
      const refused = msg.images ? await uploadPhotos(msg.id) : null;
      const { status, data } = refused ? { status: 400, data: { ok: false, error: refused } }
        : await api("/command", command);
      if (status >= 500) throw new Error("server");
      if (missingPhotos(msg.id, status, data)) throw new Error("photos");
      app.outbox = app.outbox.filter((m) => m.id !== msg.id);
      saveOutbox();
      photos.held.delete(msg.id);
      if (x && data.ok) {
        const twin = app.exchanges.find((e) => e.turn === data.turn && e !== x);
        if (twin) {
          twin.images ??= x.images;
          app.exchanges = app.exchanges.filter((e) => e !== x);
        } else {
          Object.assign(x, { turn: data.turn, phase: null, state: x.state ?? "accepted" });
        }
      } else if (x) {
        Object.assign(x, { phase: "failed", error: data.error });
      }
    } catch (err) {
      if (err instanceof Unpaired) return;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(flush, 3000);
    } finally {
      sending.delete(msg.id);
    }
    render();
  }
}

// Photos (protocol 4) go with the next request, typed or spoken. Each is drawn again here, upright and at most
// IMAGE_SIDE px on its long side, as a JPEG under Rook's 4 MB for one image. The tray's previews are canvases, since
// the page loads images from Rook only. Photos live in memory only: a reload drops them, and says so. Just before its
// request goes, each is uploaded with POST /image under the request's command id, and the request names how many went,
// so a retry carries the same id, a photo Rook already took is not sent again, and one Rook lost, as in a restart, is.
// The long side Rook's vision models work at, as the desk's screenshots keep within 2000 px.
const IMAGE_SIDE = 1600;
const IMAGE_QUALITY = [0.85, 0.7, 0.55];  // Tried in turn until the photo fits.
const IMAGE_LABEL = "a photo";
// Rook drops a photo no request claimed within ten minutes, so a request still unsent after nine sends its photos
// again. Rook keeps one copy of the same bytes for the same request: sending them twice never doubles them, and starts
// their time again.
const IMAGE_HOLD_SECONDS = 9 * 60;
const photos = {
  tray: [],  // {blob, width, height, thumb}: what the next request takes
  held: new Map(),  // command id -> [{blob, label, at}], until Rook has the request; at: when Rook took the photo
  busy: 0,  // Photos still being drawn.
  maxBytes: 4 * 1024 * 1024,  // Rook's limit for one image (server.py MAX_IMAGE_BYTES).
};

class PhotoRefused extends Error {}  // Its message is the sentence the owner sees.

function photosOffered() {
  return app.protocol >= 4 && typeof createImageBitmap === "function";
}

async function addPhotos(files) {
  const take = [...files];
  photos.busy += take.length;
  renderPhotos();
  for (const file of take) {
    try {
      photos.tray.push(await preparePhoto(file));
    } catch (err) {
      note(err instanceof PhotoRefused ? err.message : "That photo could not be read on this phone, so it was left out.");
    } finally {
      photos.busy -= 1;
      renderPhotos();
    }
  }
}

async function preparePhoto(file) {
  if (file.type && !file.type.startsWith("image/")) throw new PhotoRefused("That file is not a photo, so it was left out.");
  let bitmap;
  try {  // Upright as the camera held it: the photo's own orientation applies.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    bitmap = await createImageBitmap(file);  // A browser without the option; it reads the orientation by itself.
  }
  try {
    const scale = Math.min(1, IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = make("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";  // A clear part of a PNG turns white in the JPEG, not black.
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    let blob = null;
    for (const quality of IMAGE_QUALITY) {
      blob = await new Promise((done) => canvas.toBlob(done, "image/jpeg", quality));
      if (!blob || blob.size <= photos.maxBytes) break;
    }
    if (!blob) throw new Error("toBlob");
    if (blob.size > photos.maxBytes) {
      throw new PhotoRefused("That photo is too large to send, even made smaller, so it was left out.");
    }
    return { blob, width, height, thumb: thumbnail(bitmap) };
  } finally {
    bitmap.close();
  }
}

function thumbnail(bitmap) {
  const side = Math.round(56 * Math.min(3, window.devicePixelRatio || 1));
  const canvas = make("canvas", "photo-thumb");
  canvas.width = canvas.height = side;
  canvas.setAttribute("aria-hidden", "true");
  const crop = Math.min(bitmap.width, bitmap.height);  // The middle square, as a camera roll shows it.
  canvas.getContext("2d").drawImage(bitmap, (bitmap.width - crop) / 2, (bitmap.height - crop) / 2, crop, crop,
                                    0, 0, side, side);
  return canvas;
}

// The tray over the field: a thumbnail for each photo, each with its own remove button. Drawn only when it changes,
// so a focused remove button keeps its focus through the conversation's redraws.
function renderPhotos() {
  if (!photosOffered() && photos.tray.length) {
    photos.tray = [];
    note("This Rook does not take photos, so the ones attached were removed.");
  }
  const button = $("attach");
  button.hidden = !photosOffered();
  $("photo-open").hidden = !photosOffered();
  const have = photos.tray.length;
  button.setAttribute("aria-label", have ? `Attach a photo, ${count(have, "photo")} attached` : "Attach a photo");
  const list = $("photos");
  list.replaceChildren(...photos.tray.map((photo, i) => {
    const li = make("li", "photo");
    const remove = make("button", "photo-remove");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove photo ${i + 1} of ${have}`);
    remove.append(icon("dot"));
    remove.firstChild.replaceChildren(crossPath());
    remove.addEventListener("click", () => removePhoto(i));
    li.append(photo.thumb, remove);
    return li;
  }));
  for (let i = 0; i < photos.busy; i++) {
    const li = make("li", "photo photo-busy");
    li.append(make("span", "pending-grains"), make("span", "visually-hidden", "Preparing a photo"));
    list.append(li);
  }
  list.hidden = !list.childElementCount;
  store.set("rook.tray", have);
  updateSendState();
}

function updateSendState() {
  const sendBtn = $("ask-send");
  const textEl = $("ask-text");
  if (!sendBtn || !textEl) return;
  sendBtn.disabled = !(textEl.value.trim() || photos.tray.length > 0);
}

function crossPath() {
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M7.5 7.5l9 9M16.5 7.5l-9 9");
  return path;
}

function removePhoto(index) {
  photos.tray.splice(index, 1);
  renderPhotos();
  const left = document.querySelectorAll("#photos .photo-remove");  // The focus stays in the tray, or goes back to attach.
  (left[Math.min(index, left.length - 1)] ?? $("attach")).focus();
}

// A request takes the tray: its photos are held under its command id until Rook has the request.
function takePhotos(id) {
  const have = photos.tray.length;
  if (!have) return 0;
  photos.held.set(id, photos.tray.map((photo) => ({ blob: photo.blob, label: IMAGE_LABEL, at: 0 })));
  photos.tray = [];
  renderPhotos();
  return have;
}

// Uploads the request's photos Rook does not hold yet. Returns null when Rook has them all, or Rook's sentence for one
// it will not take. Throws when it should be tried again: no answer, busy, or a server fault.
async function uploadPhotos(id) {
  for (const image of photos.held.get(id) ?? []) {
    if (image.at && Date.now() / 1000 - image.at < IMAGE_HOLD_SECONDS) continue;
    const res = await net("/image", { method: "POST", body: image.blob, headers: {
      "Content-Type": image.blob.type || "image/jpeg", "X-Rook-Command": id, "X-Rook-Image-Label": image.label } });
    if (res.status === 401) {
      showPairing();
      throw new Unpaired();
    }
    let data = {};
    try { data = (await res.json()) ?? {}; } catch { /* An empty body reads as a refusal below. */ }
    if (res.status === 429 || res.status >= 500) throw new Error("busy");
    if (!data.ok) return data.error ?? "Rook did not take the photo.";
    image.at = Date.now() / 1000;
  }
  return null;
}

// Rook refused the request because it holds fewer of its photos than it names, as after a restart: each is sent
// again before the request is tried again.
function missingPhotos(id, status, data) {
  if (status !== 409 || data?.error !== "images") return false;
  for (const image of photos.held.get(id) ?? []) image.at = 0;
  return true;
}

function setupPhotos() {
  const input = $("attach-file");
  $("attach").addEventListener("click", () => input.click());  // The phone offers its camera and its photos.
  input.addEventListener("change", () => {
    const files = [...input.files];
    input.value = "";  // The same photo can be picked again after it was removed.
    if (!files.length) return;
    addPhotos(files);
    openType();  // The tray shows in the composer, where the words that go with the photos are typed.
  });
  if (store.get("rook.tray") > 0) note("The photos you attached were dropped when the page reloaded.", 12);
  renderPhotos();
}

// The event stream. Each stored event carries its sequence number as its id, and each applies once.
const APPLY = {
  request(d) {
    if (d.state === "empty") {  // A recording with no words in it, or one that failed: no exchange, one quiet line.
      app.exchanges = app.exchanges.filter((e) => e.turn !== d.turn);
      note(d.reason === "failed" ? "That did not go through. Say it again."
        : "Rook heard no words in that recording.");
      return;
    }
    let x = app.exchanges.find((e) => e.turn === d.turn);
    if (!x) {
      // The event can beat the post's own answer: adopt the request this phone is still sending.
      x = app.exchanges.find((e) => e.cmd && !e.turn && e.text === d.text);
      if (x) x.turn = d.turn;
    }
    if (!x) {
      x = fromRequest(d);
      app.exchanges.push(x);
    }
    x.phase = null;
    x.state = d.state ?? x.state;
    if (d.text !== undefined) x.text = d.text;
    if (d.answer !== undefined) x.answer = d.answer;
    if (x.answer || !IN_FLIGHT.has(x.state)) app.drafts.delete(d.turn);
    if (d.answer) captionFresh();
    if (d.state === "answered" || d.state === "closed") {
      const walkaway = window.RookWalkaway;
      if (walkaway && walkaway.shouldAutoDeliverRequest(x, d.route)) {
        const preview = walkaway.spokenPreview(x.answer);
        if (preview) deliverWalkawayUpdate(d.turn, preview);
      }
    }
  },
  notice(d) {
    const walkaway = window.RookWalkaway;
    if (walkaway && !walkaway.shouldAutoDeliverNotice(d.route)) return;
    const body = String(d.text || d.summary || "").trim();
    if (!body) return;
    note(body, 10);
    if (d.turn) {
      deliverWalkawayUpdate(d.turn, body);
    } else if (walkaway && document.visibilityState !== "visible" && walkaway.isEnabled()) {
      walkaway.postLocalUpdate(null, body, { silent: false });
    }
  },
  activity(d) {
    if (!d.turn) return;
    const steps = app.activity.get(d.turn) ?? [];
    steps.push({ kind: d.kind, label: d.label, detail: d.detail, icon: d.icon, n: ++stepCount });
    app.activity.set(d.turn, steps.slice(-TRAIL_MAX));
    app.drafts.delete(d.turn);  // Tool calls clear drafts. Playback has its own lifetime.
  },
  narration(d) {
    if (!d.turn || !Array.isArray(d.pieces)) return;
    // The two devices can have different wall clocks. Anchor the server's position to this phone's clock.
    const active = d.pieces.find((p) => p.state === "speaking");
    if (active) active.from = performance.now() - 1000 * (active.elapsed ?? (Date.now() / 1000 - active.started_at));
    app.narration.set(d.turn, d);
    captionFresh();
  },
  speech(d) {
    hearSpeech(d);
  },
  draft(d) {
    if (!d.turn) return;
    const x = app.exchanges.find((e) => e.turn === d.turn);
    if (x?.answer) return;  // The final answer has arrived; a late draft never covers it.
    if (d.text) {
      app.drafts.set(d.turn, d.text);
      captionFresh();
    } else {
      app.drafts.delete(d.turn);
    }
  },
  card(d) {
    if (d.state === "resolved") {
      if (app.card?.id === d.id) app.card = null;
    } else if (!app.card || app.card.id !== d.id || d.live) {
      // A live card carries its full words. A stored one, replayed, keeps only a summary, and the phone reads the
      // whole card from the snapshot.
      app.card = d;
      if (!d.live && !d.desk) wholeCard(d.id);
    }
  },
  state(d) {
    if (d.state !== undefined) app.rook = d.state;
    if (d.dark !== undefined) app.dark = Boolean(d.dark);
    if (d.held !== undefined) app.held = d.held;
  },
  lists(d) {
    if (d.list !== "mailbox") loadWork();
    window.RookCommand?.onEvent?.("lists", d);
  },
  presence(d) {
    const overlay = d.overlay ?? d;
    const known = {};
    for (const k of ["theme", "themes", "icons", "planet_colors", "flights", "flights_view", "flight_titles"]) {
      if (overlay?.[k] !== undefined) known[k] = overlay[k];
    }
    if (overlay?.pack !== undefined && known.theme === undefined) known.theme = overlay.pack;
    if (Object.keys(known).length) applyPresence(known);
    for (const e of [...(Array.isArray(overlay?.send) ? overlay.send : []), overlay?.flight_pulse]) {
      if (e) RookGlyphs.flash($("aloft-lanes"), String(e.flight ?? e.id ?? e));
    }
    dispatchEvent(new CustomEvent("rook:presence", { detail: overlay }));
  },
  center(d) {
    window.RookCommand?.onEvent?.("center", d);
  },
};

function onEvent(kind, e) {
  let data;
  try { data = JSON.parse(e.data); } catch { return; }
  // A live event has no id of its own: a browser repeats the last id on it, so only a stored one is checked.
  if (!data.live) {
    if (e.lastEventId && Number(e.lastEventId) <= app.lastId) return;  // Applied already.
    if (e.lastEventId) app.lastId = Number(e.lastEventId);
  }
  APPLY[kind](data);
  renderSoon();
}

function connect() {
  app.stream?.close();
  const es = new (native.EventSource ?? EventSource)(`/events?after=${app.lastId}`);
  app.stream = es;
  es.onopen = () => {
    app.backoff = 1000;
    setConnected(true);
    flush();
    uploadPending();
    if (native.platform === "android" && document.hidden) return;  // Visibility restores the lists.
    loadWork();  // A change made while the stream was down sends no event.
    window.RookCommand?.onEvent?.("reconnect", {});
  };
  es.onerror = () => {
    setConnected(false);
    // A browser retries a dropped stream by itself, but gives up for good on a refused one.
    if (es.readyState === EventSource.CLOSED) {
      setTimeout(attach, app.backoff);
      app.backoff = Math.min(app.backoff * 2, 15000);
    }
  };
  for (const kind of Object.keys(APPLY)) es.addEventListener(kind, (e) => onEvent(kind, e));
  es.addEventListener("snapshot", () => attach());  // The cursor is too old: read the whole state again.
}

function applySnapshot(s) {
  app.lastId = Number(s.cursor) || 0;
  app.machine = s.machine || s.computer || s.hostname || "";
  if ((Number(s.protocol) || 1) !== app.protocol) {
    app.protocol = Number(s.protocol) || 1;
    renderPhotos();
  }
  app.rook = (typeof s.state === "object" ? s.state?.state : s.state) ?? "resting";
  app.dark = Boolean(s.dark);
  app.held = s.held ?? null;
  app.card = s.card ?? null;
  app.work = s.work ?? app.work;
  const local = app.exchanges.filter((x) => x.cmd && !x.turn);
  app.exchanges = (s.requests ?? []).map(fromRequest).concat(local);
  app.narration.clear();
  for (const row of s.requests ?? []) {
    if (row.delivery) APPLY.narration({ ...row.delivery, turn: row.turn });
  }
  for (const d of Object.values(s.narration ?? {})) APPLY.narration(d);
  // A phone that attaches mid-turn shows what Rook is doing at once. A line without a turn is the running turn's.
  const fresh = new Map();
  const running = app.exchanges.filter((x) => x.turn && IN_FLIGHT.has(x.state)).at(-1)?.turn;
  for (const step of Array.isArray(s.activity) ? s.activity : []) {
    const turn = step.turn ?? running;
    if (!turn) continue;
    if (!fresh.has(turn)) fresh.set(turn, []);
    fresh.get(turn).push({ kind: step.kind, label: step.label, detail: step.detail, icon: step.icon, n: ++stepCount });
  }
  for (const [turn, steps] of fresh) app.activity.set(turn, steps.slice(-TRAIL_MAX));
  if (s.presence && typeof s.presence === "object") applyPresence(s.presence);
  dispatchEvent(new CustomEvent("rook:snapshot", { detail: s }));
}

async function wholeCard(id) {
  try {
    const { status, data } = await api("/snapshot");
    if (status === 200 && data.card?.id === id && app.card?.id === id) {
      app.card = data.card;
      render();
    }
  } catch {}  // The summary stays, with its buttons.
}

async function attach() {
  app.stream?.close();
  try {
    const { status, data } = await api("/snapshot");
    if (status !== 200) throw new Error("snapshot");
    applySnapshot(data);
    seenEnds ??= new Set(ends());  // What the phone opens on is not new.
    showShell();
    render();
    connect();
  } catch (err) {
    if (err instanceof Unpaired) return;
    if ($("pair").hidden) {
      showShell();
      setConnected(false);
    }
    app.backoff = Math.min(app.backoff * 2, 15000);
    setTimeout(attach, app.backoff);
  }
}

// The work list: what waits on the owner, then what finished, then what runs. Read-only in this release.
const WORK_GROUPS = [
  ["Waiting on you", ["waiting"]],
  ["Finished", ["done", "live"]],
  ["Running", ["running", "sent", "drafted"]],
];

function renderWork(error) {
  const body = $("work-body");
  body.replaceChildren();
  if (error) {
    body.append(make("p", "empty", "Rook did not send the work list. Close it and open it again in a moment."));
    return;
  }
  for (const [title, states] of WORK_GROUPS) {
    const items = app.work.filter((w) => states.includes(w.state));
    if (!items.length) continue;
    const group = make("section", "work-group");
    group.append(make("h3", "label work-heading", title));
    const list = make("ul", "work-list");
    for (const w of items) {
      const li = make("li", "work-item");
      li.append(make("p", "work-project label", w.project || "No project"), inline("p", w.wish ?? "", "work-wish"));
      if (w.news) li.append(inline("p", w.news, "work-news"));
      if (w.try) li.append(inline("p", w.try, "work-try"));
      list.append(li);
    }
    group.append(list);
    body.append(group);
  }
  if (!body.childElementCount) body.append(make("p", "empty", "Nothing is on the work list."));
}

async function loadWork() {
  try {
    const { data } = await api("/work");
    app.work = Array.isArray(data) ? data : data.work ?? [];
    renderWork();
    render();
  } catch (err) {
    if (!(err instanceof Unpaired) && !$("work").hidden) renderWork(true);
  }
}

function openWork() {
  if (ui.sheets.settings?.shown) ui.sheets.settings.close();
  $("work").hidden = false;
  renderWork();
  loadWork();
  $("work-close").focus();
  syncBackGuard();
}

function closeWork() {
  $("work").hidden = true;
  $("work-open")?.focus({ preventScroll: true });
}

// The stage. One camera looks at Rook, and every view is a position for it (DESIGN_SPEC section 6). A position is a few
// numbers: s (Rook's scale), cy (Rook's centre from the top), rx and ry (the room kept around Rook), gloss (how well the
// ground below reflects Rook), still (1 where Rook has the screen to itself) and floor (how far below Rook Neo's horizon
// lies). Views blend these numbers, never two
// pictures, and everything else follows with transforms and opacity from one frame loop.
const { Spring, mix, clamp, smooth, rubber, project } = RookMotion;
const HELD = 260;  // A press on Talk longer than this is a hold: let go and it sends.
const FULL = 2.62;  // Rook's scale when it stands alone on a 412 px screen.
const DUST_BOX = 280;  // Until the engine takes the camera, the canvas is this box around Rook.
const ui = {
  view: {
    command: new Spring(0, "camera"), listen: new Spring(0, "camera"), themes: new Spring(0, "camera"),
    alone: new Spring(0, "camera"), type: new Spring(0, "sheet"),
    press: new Spring(0, "press"), peek: new Spring(0, "camera"),
  },
  peeking: false,
  poses: {}, W: 390, H: 844, SAFE: 0, level: 0, ringLevel: 0, top: 0, last: 0, key: "", pressAt: 0, zoom: 1,
  airAt: 0, landed: false, preview: null, previewVoice: null, sheets: {}, guard: false, ignorePop: false,
};

function measure() {
  const shell = $("shell");
  ui.W = shell.clientWidth || innerWidth;
  ui.H = shell.clientHeight || innerHeight;
  ui.SAFE = parseFloat(getComputedStyle(document.querySelector(".topbar")).top) || 0;
  const { W, H, SAFE } = ui;
  const full = FULL * Math.min(W, 520, 0.6 * H) / 412;  // A larger screen gives Rook more room, up to here.
  const tall = clamp((H - SAFE) / 887, 0.8, 1.1), small = Math.min(1, tall);
  const room = Math.max(300, ($("themes").offsetHeight || 0.64 * H + 40) - 40);
  const free = (H - SAFE - room) / 2;
  const p = ui.poses;
  p.alone = { s: full, cy: H * 0.4, rx: W / 2 - 16, ry: Math.min(180, H * 0.4 - SAFE - 66), gloss: 1, still: 1, floor: 141 };
  p.listen = { ...p.alone, floor: 172 };
  p.home = { s: full * 0.72 * small, cy: SAFE + 160 * tall, rx: W / 2 - 46, ry: 100 * tall, gloss: 0.7, still: 0, floor: 141 };
  p.read = { s: full * 0.4, cy: SAFE + 92, rx: W / 2 - 46, ry: 45, gloss: 0.5, still: 0, floor: 141 };
  p.themes = { s: full * 0.72 * small, cy: SAFE + free + 10, rx: W / 2 - 62, ry: Math.max(40, Math.min(126, free - 44)),
               gloss: 0.7, still: 0, floor: 141 };
  p.command = { s: full * 0.27, cy: SAFE + 44, rx: 60, ry: 22, gloss: 0, still: 0, floor: 141 };  // Between Back and Settings.
  p.homeEnd = SAFE + 336 * tall;
  p.readEnd = SAFE + 160;
  p.commandEnd = SAFE + 94;
  window.RookSurface?.size({ W, H, unit: full / FULL, middle: p.alone.cy, bar: document.querySelector(".dock").offsetHeight });
  $("command").style.setProperty("--command-top", `${p.commandEnd}px`);
  $("talk").style.setProperty("--air", `${p.homeEnd}px`);
  ui.key = "";
}

const blend = (a, b, t) => (t <= 0 ? a : Object.fromEntries(Object.keys(a).map((k) => [k, mix(a[k], b[k], t)])));
const readingScroll = () => Math.max(0, ui.poses.homeEnd - ui.poses.readEnd);

// A style is written only when it changes, so a frame costs what moves in it and nothing else.
const written = new WeakMap();
function put(el, name, value) {
  let had = written.get(el);
  if (!had) written.set(el, had = {});
  if (had[name] === value) return;
  had[name] = value;
  el.style.setProperty(name, value);
}
function move(el, x, y, opacity, hide) {
  put(el, "transform", `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)`);
  put(el, "opacity", opacity.toFixed(3));
  if (hide) put(el, "visibility", opacity > 0.01 ? "visible" : "hidden");
}

// The engine takes the camera when it can (RookTheme.setCamera draws Rook on one full-screen canvas). Until then the canvas is a box around Rook, placed with a transform, drawn sharper when it grows.
function applyCamera(pose) {
  if (typeof window.RookTheme?.setCamera === "function") {
    if (!$("shell").classList.contains("camera-engine")) $("shell").classList.add("camera-engine");
    // Devs stands over dark metal and Neo over its horizon, so both see themselves below. Koi Pond's water does not reflect.
    const { devs = 1, neo = 0 } = window.RookSurface?.weights ?? {};
    window.RookTheme.setCamera({ s: pose.s, cx: pose.cx, cy: pose.cy, rx: pose.rx, ry: pose.ry,
      depth: pose.s / ui.poses.alone.s, plane: pose.plane,
      gloss: devs * pose.gloss + neo * smooth(0.5, 1, pose.still) });
    return;
  }
  const z = pose.s * 1.1;
  $("dust").style.transform = `translate3d(${(pose.cx - DUST_BOX / 2).toFixed(2)}px,${(pose.cy - DUST_BOX / 2).toFixed(2)}px,0) scale(${z.toFixed(4)})`;
  const want = z > 1.05 ? Math.min(2, Math.ceil(z * 4) / 4) : 1;
  if (want !== ui.zoom && typeof RookPresence !== "undefined") {
    ui.zoom = want;
    RookPresence.setZoom(want);
  }
}

let commandKids = [];
let parts = null;  // The page's own elements that frame() moves. They are never replaced.
function frame(dt) {
  const v = ui.view;
  for (const s of Object.values(v)) s.step(dt);
  parts ??= Object.assign(Object.fromEntries(["shell", "talk", "command", "presence", "presence-label", "back", "link", "ask-mic", "ask-form", "aloft", "presence-note"].map((id) => [id, $(id)])),
    Object.fromEntries(["wash", "hearing", "alone", "stage-face", "command-face", "listen-face", "dock", "heat"].map((name) => [name, document.querySelector("." + name)])));
  const { shell, talk, command } = parts;
  const stageFace = parts["stage-face"], commandFace = parts["command-face"];
  parts.stageSlots ??= [...stageFace.querySelectorAll(".slot")];
  parts.commandSlots ??= [...commandFace.querySelectorAll(".slot")];
  const c = clamp(v.command.value), l = v.listen.value, t = v.themes.value, k = clamp(v.type.value), a = v.alone.value;
  const lc = l * (1 - clamp(v.peek.value));  // The camera can leave the listening view while Talk stays open.
  const p = ui.poses;
  const read = clamp(ui.top / Math.max(1, readingScroll()));
  let pose = blend(p.home, p.read, read * (1 - lc) * (1 - a));
  pose = blend(pose, p.alone, a);
  // Rook clears the way first. Command Center words show only where Rook has already passed.
  pose = blend(blend(blend(pose, p.listen, lc), p.themes, t), p.command, smooth(0, 0.68, c));
  const { devs = 1, neo = 0 } = window.RookSurface?.weights ?? {};
  pose = { ...pose, cx: ui.W / 2, plane: pose.cy + mix(136, pose.floor, neo / (devs + neo || 1)) * pose.s / FULL };
  ui.pose = pose;

  // The voice level: the bar's edge and the light in Talk rise with it, smoothed at 16 per second.
  ui.ringLevel = mix(ui.ringLevel, voice.phase === "recording" ? ui.level : 0, 1 - Math.exp(-dt * 16));
  const turning = window.RookSurface?.step(dt, { hear: clamp(l), level: ui.ringLevel }) ?? false;
  const key = [pose.s, pose.cy, pose.rx, pose.ry, c, l, t, k, a, v.peek.value, read, v.press.value, ui.ringLevel, ui.W, ui.H, devs, neo]
    .map((n) => n === 0 || n === 1 ? n : n.toFixed(3)).join(" ");
  if (key === ui.key) return turning;
  ui.key = key;

  applyCamera(pose);
  window.RookSurface?.camera({ cy: pose.cy, plane: pose.plane, zoom: pose.s / p.alone.s, alone: clamp(pose.still) });
  put(parts.presence, "transform", `translate3d(${pose.cx.toFixed(2)}px,${pose.cy.toFixed(2)}px,0) scale(${(pose.s / 1.7).toFixed(4)})`);
  const wordsAt = mix(p.homeEnd, p.readEnd, read);
  move(parts["presence-label"], 0, wordsAt - 34, (1 - c) * (1 - t) * (1 - smooth(0, 0.5, a)));
  // The words fade out as they reach Rook, and the ground settles behind them.
  put(talk, "--fade", `${(p.readEnd * read).toFixed(1)}px`);
  put(command, "--fade", `${(p.commandEnd * c).toFixed(1)}px`);
  move(parts.wash, 0, wordsAt - 70, (1 - smooth(0, 0.8, a)) * (1 - smooth(0, 0.8, lc)) * (1 - smooth(0, 0.7, c)) * (1 - clamp(t)));
  move(talk, -0.3 * ui.W * c, 26 * Math.max(lc, a), (1 - smooth(0, 0.7, c)) * (1 - smooth(0, 0.6, lc)) * (1 - 0.75 * t) * (1 - smooth(0, 0.6, a)));
  put(command, "visibility", c > 0.001 ? "visible" : "hidden");
  const away = c > 0.5 || shell.classList.contains("collapsed"), view = c > 0.5 ? "center" : "chat";
  if (command.inert !== c < 0.5) command.inert = c < 0.5;
  if (talk.inert !== away) talk.inert = away;
  if (shell.dataset.view !== view) shell.dataset.view = view;
  if (c > 0.001 && c < 0.999 || !commandKids.length) commandKids = [...command.children];
  // Sections slide in from the right, each 10% further out. Lower sections show first and the headline last.
  commandKids.forEach((el, i) => move(el, (1 - c) * ui.W * (1 + 0.1 * i), 0,
    smooth(Math.max(0.12, 0.5 - 0.13 * i), Math.max(0.55, 0.88 - 0.1 * i), c)));
  if (c > 0.999 && !ui.landed) { ui.landed = true; haptic("state"); }
  if (c < 0.5) ui.landed = false;

  // Rook alone: one line over the bar says what matters now. While Rook listens, the time takes its place.
  move(parts.alone, 0, 14 * (1 - a), smooth(0.4, 1, a) * (1 - smooth(0, 0.5, lc)) * (1 - smooth(0, 0.5, c)), true);
  move(parts.hearing, 0, 14 * (1 - lc), smooth(0.4, 1, lc) * (1 - c), true);

  // Between the two views the icons change over one after another.
  const shown = 1 - smooth(0, 0.5, l);
  move(stageFace, 0, 0, (c < 0.7 ? 1 : 0) * shown, true);
  move(commandFace, 0, 0, (c > 0.3 ? 1 : 0) * shown, true);
  parts.stageSlots.forEach((slot, i) => {
    const gone = smooth(0.06 * i, 0.4 + 0.06 * i, c);
    move(slot, 0, 12 * gone, 1 - gone);
  });
  parts.commandSlots.forEach((slot, i) => {
    const here = smooth(0.34 + 0.06 * i, 0.76 + 0.06 * i, c);
    move(slot, 0, 16 * (1 - here), here);
  });
  move(parts["listen-face"], 0, 0, smooth(0.5, 1, l), true);
  const inside = Math.max(c, clamp(t));  // Command Center and Themes have a way back at the top.
  move(parts.back, -10 * (1 - inside), 0, smooth(0.5, 1, inside), true);
  put(parts.link, "opacity", (1 - smooth(0, 0.4, inside)).toFixed(3));
  put(parts["presence-note"], "opacity", (1 - smooth(0, 0.4, c)).toFixed(3));
  move(parts.aloft, 0, -8 * smooth(0, 0.5, inside), (1 - smooth(0, 0.3, inside)) * (1 - smooth(0, 0.5, lc)), true);
  const talkKey = parts["ask-mic"];
  put(talkKey, "transform", `scale(${(1 - 0.045 * v.press.value).toFixed(4)})`);
  put(parts.heat, "opacity", clamp(0.9 * v.press.value + 0.35 * l * (0.6 + 0.4 * ui.ringLevel)).toFixed(3));
  move(parts["ask-form"], 0, 10 * (1 - k), k, true);
  put(parts.dock, "opacity", (1 - smooth(0, 0.6, k)).toFixed(3));
  put(parts.dock, "pointer-events", k > 0.5 ? "none" : "");
  return true;
}

// Word by word: while a reply plays, its words light up as far as the voice has got. A whole-turn clip knows its
// length; pieces of a live answer are timed at the usual speaking rate.
const speakingLines = new Map();
function lightNarration(line, piece) {
  const { at, seconds } = piece.clock ? piece.clock() : {
    at: piece.state === "speaking" ? (performance.now() - piece.from) / 1000 : piece.elapsed || 0,
    seconds: piece.duration };
  const words = line.querySelectorAll(".word");
  line.starts ??= wordStarts([...words].map((w) => w.textContent));
  const n = seconds > 0 ? line.starts.filter((start) => start * seconds <= at).length : 0;
  if (line.dataset.said !== String(n)) {
    line.dataset.said = n;
    words.forEach((word, i) => word.classList.toggle("said", i < n));
  }
}

// When each word starts, as a share of the clip: by its letters, with a pause after a clause or a sentence, as the
// desk times its captions (phone/presence-host.js, weight).
function wordStarts(words) {
  const weight = (w) => w.length + 1 + (/[.!?]$/.test(w) ? 8 : /[,;:]$/.test(w) ? 4 : 0);
  const total = words.reduce((sum, w) => sum + weight(w), 0) || 1;
  let at = 0;
  return words.map((w) => {
    const start = at / total;
    at += weight(w);
    return start;
  });
}

let lit = { turn: null, n: -1 };
function lightWords(now) {
  for (const [line, piece] of speakingLines) lightNarration(line, piece);
  const turn = voice.playing ? voice.queue?.turn : null;
  if (!turn) {
    if (lit.turn) lit = { turn: null, n: -1 };
    return;
  }
  const el = voice.els[voice.cur];
  if (lit.turn !== turn) lit = { turn, n: -1, from: now };
  const track = document.querySelector(`.turn.playing[data-turn="${CSS.escape(turn)}"] .track i`);
  const run = (done) => { if (track) put(track, "transform", `scaleX(${clamp(done).toFixed(4)})`); };
  if (track && !el?.dataset.piece?.startsWith("turn:")) run((now - lit.from) / 1000 / track.dataset.seconds);
  const words = document.querySelectorAll(`.turn.playing[data-turn="${CSS.escape(turn)}"] .answer > :not(.answer-details,.narration) .word`);
  if (!words.length) return;
  let n;
  if (el?.dataset.piece?.startsWith("turn:") && Number.isFinite(el.duration) && el.duration > 0) {
    clipSeconds.set(turn, el.duration);
    run(el.currentTime / el.duration);
    n = Math.ceil(words.length * (el.currentTime / el.duration));
  } else {
    n = Math.floor(((now - lit.from) / 1000) * SPOKEN_WORDS_PER_SECOND);
  }
  n = Math.min(words.length, n);
  if (n === lit.n && words[0].classList.contains("said") === n > 0) return;
  lit.n = n;
  words.forEach((w, i) => w.classList.toggle("said", i < n));
}

// The loop runs only while something moves: a spring, the voice, or the words under it. A hidden page draws nothing.
let looping = false;
function wake() {
  if (looping || document.hidden) return;
  looping = true;
  ui.last = performance.now();
  requestAnimationFrame(loop);
}

function loop(now) {
  if (document.hidden || $("shell").hidden) { looping = false; return; }
  const dt = clamp((now - ui.last) / 1000, 0, 0.05);
  ui.last = now;
  const changed = frame(dt);
  lightWords(now);
  spokenFrame();
  const busy = changed || Object.values(ui.view).some((s) => s.moving) || voice.playing || speakingLines.size
    || spoken.key !== null
    || voice.phase === "recording" || ui.ringLevel > 0.002;
  if (busy) requestAnimationFrame(loop);
  else looping = false;
}

function firstTurn() {
  return $("talk").querySelector("article.turn");
}

function clearDock() {
  if (ui.view.alone.held || ui.view.peek.held) return;
  const actions = firstTurn()?.querySelector(".answer-actions");
  if (!actions || !ui.poses.home || $("shell").hidden) return;
  const banner = document.querySelector(".reconnect:not(.hidden)");
  const edge = (banner || document.querySelector(".dock")).getBoundingClientRect().top;
  const top = $("talk").scrollTop;
  const overlap = actions.getBoundingClientRect().bottom + 24 - edge;
  if (overlap > 0 && top < readingScroll()) scrollTalkTo(Math.min(readingScroll(), top + Math.ceil(overlap)));
}

// Rook steps back to read: the words scroll on the camera spring. A touch stops it.
let scrolling = 0;
function scrollTalkTo(top) {
  const talk = $("talk");
  const s = new Spring(talk.scrollTop, "camera");
  s.to(top);
  const run = ++scrolling;
  let last = performance.now();
  const go = (now) => {
    if (run !== scrolling) return;
    s.step(clamp((now - last) / 1000, 0, 0.05));
    last = now;
    talk.scrollTop = s.value;
    if (Math.abs(s.value - top) > 0.5 && s.moving) requestAnimationFrame(go);
  };
  requestAnimationFrame(go);
}

// The views. Listening follows the voice; Command Center and themes follow the owner.
function go(where) {
  if (where === "command") {
    if (app.collapsed) setCollapsed(false);
    ui.view.command.to(1);
    window.RookCommand?.onEvent?.("reconnect", {});
    syncBackGuard();
  } else {
    ui.view.command.to(0);
  }
  if (RookMotion.reduced()) ($(where === "command" ? "command" : "talk")).animate?.([{ opacity: 0 }, { opacity: 1 }], 160);
}

function syncViews() {
  const listening = voice.phase === "recording" || voice.phase === "asking";
  const shell = $("shell"), collapsed = shell.classList.contains("collapsed");
  shell.classList.toggle("recording", listening);
  if (listening && ui.view.listen.target !== 1) {
    haptic("state");
    ui.view.command.to(0);
    $("live").textContent = "Go ahead";
  }
  ui.view.listen.to(listening ? 1 : 0);
  if (!listening) ui.peeking = false;
  ui.view.peek.to(ui.peeking ? 1 : 0);
  if (voice.playing || listening) wake();
  ui.view.alone.to(collapsed ? 1 : 0);
  const talk = $("ask-mic");
  const stop = listening || voice.playing;
  for (const art of talk.querySelectorAll(".art")) RookGlyphs.face(art, listening ? "send" : stop ? "stop" : "mic");
  talk.dataset.face = stop ? "stop" : "talk";
  talk.setAttribute("aria-label", listening ? "Send" : voice.playing ? "Stop Rook speaking and talk" : "Talk to Rook");
  talk.setAttribute("aria-pressed", String(listening));
  talk.dataset.phase = voice.phase;
}

// Talk: tap to start and tap to send, or hold for more than 260 ms and let go to send. Pressing Talk while Rook
// speaks stops Rook and starts listening.
function setupTalk() {
  const talk = $("ask-mic");
  talk.addEventListener("pointerdown", (e) => {
    try { talk.setPointerCapture(e.pointerId); } catch { /* Already gone. */ }
    ui.view.press.to(1);
    ui.sheets.themes.close();
    haptic("press");
    unlockAudio();
    ui.pressAt = performance.now();
    if (voice.playing || voice.queue) {
      stopSpeech();  // Then talk, from any view, as a tap on the presence or a talk key at the desk does.
      if (voice.phase === "recording" || voice.phase === "asking") { ui.pressAt = 0; return; }
    }
    if (voice.phase === "recording") { ui.pressAt = -1; return; }
    if (voice.phase === "asking") { ui.pressAt = 0; return; }
    if ($("shell").dataset.view === "center") go("stage");
    startRecording();
  });
  talk.addEventListener("pointerup", () => {
    ui.view.press.to(0);
    const held = ui.pressAt > 0 && performance.now() - ui.pressAt > HELD;
    if (voice.phase === "recording" && (ui.pressAt === -1 || held)) finishRecording("tap");
    ui.pressAt = 0;
  });
  talk.addEventListener("pointercancel", () => { ui.view.press.to(0); ui.pressAt = 0; });
  // A keyboard or a screen reader sends a click with no pointer.
  talk.addEventListener("click", (e) => {
    if (e.detail !== 0) return;
    unlockAudio();
    if (voice.phase === "recording") return finishRecording("tap");
    if (voice.playing || voice.queue) stopSpeech();
    if (voice.phase !== "asking") startRecording();
  });
  $("cancel").addEventListener("click", () => { haptic("dismiss"); cancelRecording(); });
}

function renderClock() {
  if (voice.phase !== "recording") return;
  const s = Math.floor((performance.now() - voice.startedAt) / 1000);
  const text = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  if ($("clock").textContent !== text) $("clock").textContent = text;
}

// Typing: the composer opens over the dock. A subject (from Command Center) shows above the field, and the draft is
// prefilled so the owner can change every word before it goes.
function openType({ subject = null, text = null } = {}) {
  if (app.collapsed) setCollapsed(false);
  const field = $("ask-text");
  $("subject").hidden = !subject;
  $("subject-text").textContent = subject ?? "";
  if (text !== null && text !== undefined) {
    field.value = text;
    field.dispatchEvent(new Event("input"));
  }
  ui.view.type.to(1);
  put($("ask-form"), "visibility", "visible");
  field.focus({ preventScroll: true });
  const at = field.value.length;
  try { field.setSelectionRange(at, at); } catch { /* Not every field takes a selection. */ }
  syncBackGuard();
}

function closeType() {
  ui.view.type.to(0);
  $("ask-text").blur();
  settleBackGuard();
}

const typeOpen = () => ui.view.type.target === 1;

// The toast: one line, an Undo for five seconds when there is something to undo.
let toasts = 0;
async function toast(text, undo) {
  const el = $("toast"), run = ++toasts;
  el.replaceChildren(make("span", null, text));
  if (undo) {
    const b = make("button", null, "Undo");
    b.type = "button";
    b.addEventListener("click", () => { haptic("press"); undo(); hide(); });
    el.append(b);
  }
  el.style.visibility = "visible";
  document.body.style.setProperty("--toast-space", (el.offsetHeight + 8) + "px");
  RookMotion.animate(el, [{ opacity: 0, transform: "translateY(16px)" }, { opacity: 1, transform: "none" }], "sheet");
  async function hide() {
    if (run !== toasts) return;
    await el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "linear" }).finished.catch(() => {});
    if (run === toasts) {
      el.style.visibility = "hidden";
      document.body.style.removeProperty("--toast-space");
    }
  }
  await new Promise((done) => setTimeout(done, 5000));
  hide();
}

// Sheets: themes, settings, and Command Center's detail (drawn by command.js). The scrim follows the highest one.
function scrimFor() {
  const open = Object.values(ui.sheets).filter((s) => s !== ui.sheets.themes).map((s) => (s.shown ? s.spring.value : 0));
  const detail = ui.sheets.detail?.spring.value ?? 0;
  const scrim = document.querySelector(".scrim");
  scrim.style.opacity = (0.72 * Math.max(detail, ui.sheets.settings?.spring.value ?? 0)).toFixed(3);
  scrim.style.pointerEvents = open.some((v) => v > 0) ? "auto" : "none";
}

// Each icon choice plays on Rook for 3.6 s.
const THEME_FALLBACK = [
  { name: "koi-pond", title: "Koi Pond", choices: { thinking: ["pagoda-lantern", "paper-orb"],
                                                    speaking: ["floating-ink", "breath-pearls"] } },
  { name: "devs", title: "Devs", choices: { thinking: ["lattice", "astrolabe", "spinner"] } },
  { name: "neo", title: "Neo", choices: { rest: ["horizon-halo", "mobius-crescent"],
                                          thinking: ["octahedron", "synthesis", "rosette"],
                                          speaking: ["crown", "halos", "struck-plate"] } },
];
const CATEGORY_ORDER = ["rest", "thinking", "speaking", "listening"];
const ICON_MODES = ["rotate", "random"];
const words = (slug) => String(slug).replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase());

function themeCatalog() {
  const known = Array.isArray(app.presence?.themes) && app.presence.themes.length ? app.presence.themes : THEME_FALLBACK;
  const place = (t) => THEME_FALLBACK.findIndex((x) => x.name === t.name) + 1 || 9;
  return known.filter((t) => t && t.name && t.web !== false).sort((a, b) => place(a) - place(b));
}

function chosenIcon(theme, category) {
  const t = themeCatalog().find((x) => x.name === theme);
  const picked = app.presence?.icons?.[theme]?.[category];
  const list = t?.choices?.[category] ?? [];
  return list.includes(picked) || ICON_MODES.includes(picked) ? picked : "default";
}

function picksFor(theme) {
  const box = make("div", "picks");
  const t = themeCatalog().find((x) => x.name === theme);
  box.dataset.choices = JSON.stringify(t?.choices ?? {});
  const cats = Object.keys(t?.choices ?? {}).filter((c) => (t.choices[c] ?? []).length)
    .sort((a, b) => (CATEGORY_ORDER.indexOf(a) + 1 || 9) - (CATEGORY_ORDER.indexOf(b) + 1 || 9));
  for (const category of cats) {
    const row = make("div", "pick");
    row.setAttribute("role", "radiogroup");
    row.setAttribute("aria-label", words(category));
    const chips = make("div", "chips");
    chips.dataset.pan = "";
    for (const choice of ["default", ...t.choices[category], ...ICON_MODES]) {
      const chip = make("button", "chip", words(choice));
      chip.type = "button";
      chip.setAttribute("role", "radio");
      chip.dataset.category = category;
      chip.dataset.choice = choice;
      chips.append(chip);
    }
    row.append(make("h3", null, words(category)), chips);
    box.append(row);
  }
  return box;
}

// What the theme draws beyond Rook itself: Devs' embers, or the flights' shadows on Koi Pond's water and Neo's glass.
// Each is this phone's own choice.
const EXTRAS = {
  embers: { label: "Embers", hint: "Small flecks leave Rook as it moves", store: "rook.embers",
            get on() { return window.RookStage?.engine?.shedding !== false; },
            set on(v) { if (window.RookStage?.engine) RookStage.engine.shedding = v; } },
  shadows: { label: "Flight shadows", hint: "One small shadow for each flight", store: "rook.shadows",
             get on() { return window.RookSurface?.casting !== false; },
             set on(v) { if (window.RookSurface) RookSurface.casting = v; } },
};
const extraOf = (theme) => (theme === "devs" ? "embers" : "shadows");

function toggleOf(key, label, hint) {
  const toggle = make("button", "toggle"), text = make("span", null, label);
  toggle.type = "button";
  toggle.dataset.toggle = key;
  toggle.setAttribute("role", "switch");
  if (hint) text.append(make("small", null, hint));
  toggle.append(text, make("i"));
  return toggle;
}
const extraToggle = (key) => toggleOf(key, EXTRAS[key].label, EXTRAS[key].hint);

function drawThemes() {
  const sheet = $("themes");
  const now = $("shell").dataset.theme;
  const cards = make("div", "theme-row");
  cards.setAttribute("role", "radiogroup");
  cards.setAttribute("aria-label", "Theme");
  for (const t of themeCatalog()) {
    const card = make("button", "theme");
    card.type = "button";
    card.setAttribute("role", "radio");
    card.setAttribute("aria-checked", String(t.name === now));
    card.dataset.theme = t.name;
    const look = make("span", "look");
    const still = make("img");
    still.alt = "";
    still.src = "/assets/theme-" + encodeURIComponent(t.name) + ".png";
    look.append(still);
    card.append(look, t.title || words(t.name));
    cards.append(card);
  }
  const body = make("div", "body");
  body.append(make("h2", null, "Themes"), cards, extraToggle(extraOf(now)), picksFor(now),
    toggleOf("sync", "Sync with desktop"), toggleOf("planet_colors", "Color each flight by its agent"));
  sheet.replaceChildren(make("div", "grab"), body);
  refreshThemes();
}

// The id of the newest choice still on its way. Until its answer comes, what the server says about the look is older
// than what the owner sees, so it is kept for later and never drawn. Two quick choices then play one change each.
let choosing = null;
async function presenceCommand(change) {
  const id = choosing = newId();
  try {
    const { status, data } = await api("/command", { id, kind: "presence", ...change }).finally(() => {
      if (choosing === id) choosing = null;
    });
    if (status === 200 && data.ok) {
      if (data.presence) applyPresence(data.presence);
      return true;
    }
  } catch (err) {
    if (err instanceof Unpaired) return false;
  }
  haptic("error");
  toast("Rook did not make that change. Try again in a moment.");
  return false;
}

function appearance(p) {
  return { theme: p?.theme ?? "devs", icons: p?.icons ?? {}, planet_colors: p?.planet_colors !== false };
}

function applyPresence(p) {
  if (!p || typeof p !== "object") return;
  app.desktopPresence = { ...app.desktopPresence, ...p };
  if (app.themeSync && !choosing) return showPresence(p);
  const { theme, icons, planet_colors, ...live } = p;
  showPresence(live);
}

function showPresence(p) {
  app.presence = { ...(app.presence ?? {}), ...p };
  if (p.theme && p.theme !== $("shell").dataset.theme) setTheme(p.theme);
  try { window.RookTheme?.apply?.(p); } catch { /* The page keeps its look. */ }
  drawAloft();
  if (ui.sheets.themes?.shown && (p.theme || p.icons || p.themes || p.planet_colors !== undefined)) refreshThemes();
  syncViews();
}

// The flights that are up: one line of dots each, four at most, those that need the owner first. The words count them
// all, or say how many need the owner.
function drawAloft() {
  const { flights = [], flights_view, planet_colors } = app.presence;
  const up = flights_view === "off" ? [] : flights.filter((f) => f?.id && f.state !== "landed");
  const asking = up.filter((f) => f.state === "asking"), need = asking.length;
  $("shell").toggleAttribute("data-colors", planet_colors !== false);
  const pill = $("aloft"), arrives = pill.hidden && up.length > 0;
  pill.hidden = !up.length;
  pill.toggleAttribute("data-asking", need > 0);
  window.RookSurface?.flights([...asking, ...up.filter((f) => f.state !== "asking")].slice(0, 4)
    .map((f) => ({ id: String(f.id), helpers: f.children?.length ?? 0 })));
  RookGlyphs.lanes($("aloft-lanes"), [...asking, ...up.filter((f) => f.state !== "asking")].slice(0, 4).map((f) => ({
    id: String(f.id), state: f.state === "asking" ? "asking" : "working", agent: RookGlyphs.agentOf(f),
  })));
  $("aloft-text").textContent = need ? `${need} need${need === 1 ? "s" : ""} you` : `${up.length} in flight`;
  pill.setAttribute("aria-label", `${count(up.length, "flight")} up${need ? `, ${need} waiting for you` : ""}. Open Flights`);
  if (arrives) RookMotion.animate(pill, [{ opacity: 0, scale: 0.9 }, { opacity: 1, scale: 1 }], "settle");
}

// A theme changes grain by grain (RookTheme.setTheme loads the manifest and runs RookDust's disperse transition).
function setTheme(name, animate = true) {
  document.documentElement.dataset.theme = $("shell").dataset.theme = name;
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle($("shell")).getPropertyValue("--obsidian").trim();
  window.RookSurface?.theme(name, animate);
  if (!window.RookTheme) window.RookDust?.setTheme?.(name, { transition: "disperse" });
  ui.key = "";
  wake();
}

function refreshThemes() {
  const sheet = $("themes");
  const now = $("shell").dataset.theme;
  for (const card of sheet.querySelectorAll(".theme")) card.setAttribute("aria-checked", String(card.dataset.theme === now));
  const old = sheet.querySelector(".picks");
  const choices = themeCatalog().find((t) => t.name === now)?.choices;
  if (old.dataset.choices !== JSON.stringify(choices ?? {})) {
    old.replaceWith(picksFor(now));
  }
  const extra = extraOf(now);
  let own = sheet.querySelector('[data-toggle="embers"], [data-toggle="shadows"]');
  if (own.dataset.toggle !== extra) {
    const next = extraToggle(extra);
    own.replaceWith(next);
    own = next;
  }
  own.setAttribute("aria-checked", String(EXTRAS[extra].on));
  for (const chips of sheet.querySelectorAll(".chips")) {
    const choice = chosenIcon(now, chips.firstElementChild.dataset.category);
    for (const chip of chips.children) {
      const checked = chip.dataset.choice === choice;
      if (chip.getAttribute("aria-checked") === String(checked)) continue;
      chip.setAttribute("aria-checked", String(checked));
      if (checked) chip.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
  sheet.querySelector('[data-toggle="sync"]').setAttribute("aria-checked", String(app.themeSync));
  sheet.querySelector('[data-toggle="planet_colors"]').setAttribute("aria-checked", String(app.presence?.planet_colors !== false));
}

async function changeAppearance(change, command = change) {
  showPresence(change);
  if (!app.themeSync) {
    store.set("local_presence", appearance(app.presence));
    return;
  }
  if (!await presenceCommand(command) && app.themeSync && !choosing) showPresence(appearance(app.desktopPresence));
}

function setupThemes() {
  const sheet = $("themes");
  sheet.addEventListener("click", (e) => {
    const card = e.target.closest(".theme"), chip = e.target.closest(".chip"), toggle = e.target.closest("[data-toggle]");
    const theme = $("shell").dataset.theme;
    if (card && card.dataset.theme !== theme) {
      haptic("theme");
      changeAppearance({ theme: card.dataset.theme });
      sheet.querySelectorAll(".pick").forEach((p, i) => RookMotion.animate(p,
        [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], "settle", { delay: 60 + i * 40 }));
    } else if (chip) {
      haptic("press");
      const { category, choice } = chip.dataset;
      const icons = structuredClone(app.presence?.icons ?? {});
      if (choice === "default") delete icons[theme]?.[category];
      else (icons[theme] ??= {})[category] = choice;
      changeAppearance({ icons }, { icon: { theme, category, choice } });
      previewMood(category);
    } else if (toggle) {
      haptic("press");
      if (toggle.dataset.toggle === "sync") {
        app.themeSync = !app.themeSync;
        if (!app.themeSync) store.set("local_presence", appearance(app.presence));
        store.set("theme_sync", app.themeSync);
        if (app.themeSync) showPresence(appearance(app.desktopPresence));
        else refreshThemes();
      } else if (EXTRAS[toggle.dataset.toggle]) {
        const extra = EXTRAS[toggle.dataset.toggle];
        extra.on = !extra.on;
        store.set(extra.store, extra.on);
        refreshThemes();
      } else {
        changeAppearance({ planet_colors: toggle.getAttribute("aria-checked") !== "true" });
      }
    }
  });
}

function previewMood(category) {
  const mood = { rest: "resting", thinking: "thinking", speaking: "speaking", listening: "listening" }[category];
  if (!mood) return;
  ui.preview = { mood, until: performance.now() + 3600 };
  previewVoice(mood === "speaking");
  renderPresence();
  setTimeout(renderPresence, 3650);
}

// A Speaking preview moves as if Rook said one sentence, without sound: [seconds, loudness] for each syllable, with
// a comma's pause and a breath at the end. Loudness 0 is a pause.
const PREVIEW_SENTENCE = [[0.2, 0.7], [0.15, 0.45], [0.14, 0.6], [0.32, 0.9], [0.34, 0], [0.18, 0.55], [0.14, 0.4],
  [0.26, 0.85], [0.17, 0.5], [0.13, 0.45], [0.36, 0.75], [0.6, 0]];
const SENTENCE_SECONDS = PREVIEW_SENTENCE.reduce((sum, [len]) => sum + len, 0);

// Sends the sentence's level every 50 ms, as the speech meter does, until the preview ends. Real speech sends its own.
function previewVoice(on) {
  clearInterval(ui.previewVoice);
  ui.previewVoice = null;
  if (!on) return;
  const from = performance.now();
  const lift = PREVIEW_SENTENCE.map(() => 0.85 + 0.3 * Math.random());
  ui.previewVoice = setInterval(() => {
    if (ui.preview?.mood !== "speaking" || performance.now() >= ui.preview.until) return previewVoice(false);
    if (voice.playing) return;
    let at = ((performance.now() - from) / 1000) % SENTENCE_SECONDS, i = 0;
    while (at >= PREVIEW_SENTENCE[i][0]) at -= PREVIEW_SENTENCE[i++][0];
    const [len, loud] = PREVIEW_SENTENCE[i];
    const phase = at / (len * 0.8);  // Each syllable sounds for 80% of its time, then a short gap.
    RookPresence.setSpeech(phase < 1 ? Math.min(1, loud * lift[i]) * Math.sin(Math.PI * phase) : 0);
  }, 50);
}

function openThemes() {
  if (ui.sheets.themes.shown) return ui.sheets.themes.close();
  drawThemes();
  measure();
  RookGlyphs.choose($("themes-open").querySelector(".art"), true);
  ui.sheets.themes.open();
  ui.view.themes.to(1);
  syncBackGuard();
}

// Settings: the connection, background updates, the older work list, and on the native app, which Rook to use.
function drawSettings() {
  const sheet = $("settings");
  const body = make("div", "body");
  body.append(make("h2", "sheet-title", "Settings"));
  const where = make("div", "setting");
  const label = make("span", null, "Rook");
  label.append(make("small", null, native.isNative ? "The Rook this phone is paired with" : location.host));
  where.append(label, make("span", "value", app.away ? "Reconnecting" : app.machine || "Connected"));
  where.id = "setting-link";
  body.append(where);
  if (native.isNative) {
    const change = make("button", "setting", "Change Rook");
    change.type = "button";
    change.id = "change-rook";
    change.addEventListener("click", () => { ui.sheets.settings.close(); showPairing(); });
    body.append(change);
  }
  const work = make("button", "setting");
  work.type = "button";
  work.id = "work-open";
  work.setAttribute("aria-controls", "work");
  const flag = make("span", "flag");
  flag.id = "work-flag";
  flag.hidden = true;
  work.append(make("span", null, "Work list"), flag);
  work.addEventListener("click", openWork);
  body.append(work);
  const alerts = document.getElementById("rook-background-updates");
  if (alerts) body.append(alerts);
  sheet.replaceChildren(make("div", "grab"), body);
}

function openSettings() {
  const alerts = document.getElementById("rook-background-updates");
  if (alerts && !$("settings").contains(alerts)) $("settings").querySelector(".body")?.append(alerts);
  const value = $("setting-link")?.querySelector(".value");
  if (value) value.textContent = app.away ? "Reconnecting" : app.machine || "Connected";
  ui.sheets.settings.open();
  syncBackGuard();
}

// Android back and Escape close one thing at a time: the work list, a detail, themes, settings, the composer, a
// focused section, then Command Center. One history entry stands in for everything open.
function anythingOpen() {
  return !$("work").hidden || Object.values(ui.sheets).some((s) => s.shown) || typeOpen()
    || Boolean(window.RookCommand?.focused?.()) || ui.view.command.target === 1;
}

function closeTop() {
  if (!$("work").hidden) return closeWork();
  if (ui.sheets.detail?.shown) return window.RookCommand?.back?.() || ui.sheets.detail.close();
  if (ui.sheets.themes?.shown) return ui.sheets.themes.close();
  if (ui.sheets.settings?.shown) return ui.sheets.settings.close();
  if (typeOpen()) return closeType();
  if (window.RookCommand?.focused?.()) return window.RookCommand.back();
  if (ui.view.command.target === 1) return go("stage");
}

function syncBackGuard() {
  if (ui.guard || !anythingOpen()) return;
  history.pushState({ rook: "open" }, "");
  ui.guard = true;
}

// Something closed by its own button: when nothing is left open, the stand-in history entry goes too.
function settleBackGuard() {
  queueMicrotask(() => {
    if (!ui.guard || anythingOpen()) return;
    ui.guard = false;
    ui.ignorePop = true;
    history.back();
  });
}

function setupBack() {
  window.addEventListener("popstate", () => {
    if (ui.ignorePop) { ui.ignorePop = false; return; }
    ui.guard = false;
    closeTop();
    syncBackGuard();
  });
  addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !anythingOpen()) return;
    e.preventDefault();
    closeTop();
    settleBackGuard();
  });
}

// Swipe left anywhere on the stage for Command Center, right to come back. The view follows the finger and keeps its
// speed on release, so a short flick is enough.
function setupSwipe() {
  const shell = $("shell");
  let pan = null;
  shell.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button > 0 || shell.classList.contains("collapsed")) return;
    if (e.target.closest(".dock, .sheet, .composer, [data-pan], [data-swipe], .scrim, input, textarea, .card, #work, .toast")) return;
    pan = { x: e.clientX, y: e.clientY, at: ui.view.command.value, last: e.clientX, t: e.timeStamp, v: 0, id: e.pointerId };
  });
  shell.addEventListener("pointermove", (e) => {
    if (!pan || e.pointerId !== pan.id) return;
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    if (!pan.on) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { pan = null; return; }
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      if ((pan.at < 0.5 && dx > 0) || (pan.at > 0.5 && dx < 0)) { pan = null; return; }
      pan.on = true;
      pan.x = e.clientX;
      ui.view.command.held = true;
      try { shell.setPointerCapture(e.pointerId); } catch { /* Already gone. */ }
      return;
    }
    pan.v = mix(pan.v, (e.clientX - pan.last) / Math.max(1, e.timeStamp - pan.t), 0.6);
    pan.last = e.clientX;
    pan.t = e.timeStamp;
    const raw = pan.at - (e.clientX - pan.x) / ui.W;
    ui.view.command.jump(raw > 1 ? 1 + rubber((raw - 1) * ui.W, 120) / ui.W : raw < 0 ? -rubber(-raw * ui.W, 120) / ui.W : raw);
    ui.view.command.held = true;
  });
  const end = () => {
    const p = pan?.on ? pan : null;
    pan = null;
    if (!p) return;
    ui.view.command.held = false;
    const v = (-p.v * 1000) / ui.W, there = ui.view.command.value + project(v) > 0.5;
    ui.view.command.to(there ? 1 : 0, v);
    if (there) go("command");
    else { if (window.RookCommand?.focused?.()) window.RookCommand.focus(window.RookCommand.focused()); settleBackGuard(); }
  };
  shell.addEventListener("pointerup", end);
  shell.addEventListener("pointercancel", end);
  // The click that ends a swipe is not a tap.
  shell.addEventListener("click", (e) => {
    if (ui.view.command.held) { e.stopPropagation(); e.preventDefault(); }
  }, true);
}

function setupStage() {
  ui.sheets.themes = new RookMotion.Sheet($("themes"), {
    onmove: scrimFor,
    onclose: () => {
      if (ui.preview) { ui.preview = null; previewVoice(false); renderPresence(); }
      ui.view.themes.to(0);
      RookGlyphs.choose($("themes-open").querySelector(".art"), false);
      settleBackGuard();
    },
  });
  ui.sheets.settings = new RookMotion.Sheet($("settings"), { onmove: scrimFor, onclose: settleBackGuard });
  document.querySelector(".scrim").addEventListener("click", () => {
    for (const s of Object.values(ui.sheets)) s.close();
  });
  document.querySelector(".outside").addEventListener("click", () => ui.sheets.themes.close());
  // An icon answers the finger at once, before the tap ends, and so does the bar under it.
  document.querySelector(".dock").addEventListener("pointerdown", (e) => {
    const slot = e.target.closest(".slot"), art = slot?.querySelector(".art");
    if (!art) return;
    RookGlyphs.play(art);
    const at = art.getBoundingClientRect(), bar = e.currentTarget.getBoundingClientRect();
    window.RookSurface?.tap(at.x + at.width / 2 - bar.x, at.y + at.height / 2 - bar.y);
    wake();
  });
  document.querySelector(".stage-face").addEventListener("click", (e) => {
    const what = e.target.closest("[data-do]")?.dataset.do;
    if (what) haptic("press");
    if (what !== "themes") ui.sheets.themes.close();
    ({ photo: () => $("attach-file").click(), type: () => openType(), themes: openThemes, command: () => go("command") })[what]?.();
  });
  document.querySelector(".command-face").addEventListener("click", (e) => {
    const b = e.target.closest("[data-focus]");
    if (!b) return;
    haptic("press");
    window.RookCommand?.focus?.(b.dataset.focus);
    syncBackGuard();
    settleBackGuard();
  });
  $("back").addEventListener("click", () => {
    haptic("press");
    if (ui.sheets.themes.shown) ui.sheets.themes.close();
    else if (window.RookCommand?.focused?.()) window.RookCommand.back();
    else go("stage");
    settleBackGuard();
  });
  $("gear").addEventListener("click", () => { haptic("press"); openSettings(); });
  $("aloft").addEventListener("click", () => {
    haptic("press");
    if (window.RookCommand?.focused?.() !== "flights") window.RookCommand?.focus?.("flights");
    go("command");
  });
  $("close-composer").addEventListener("click", closeType);
  $("subject-clear").addEventListener("click", () => { $("subject").hidden = true; $("subject-text").textContent = ""; });
  $("talk").addEventListener("pointerdown", () => { scrolling++; });
  setupTalk();
  setupThemes();
  setupBack();
  setupSwipe();
  drawSettings();
  // Every spring wakes the loop when it is given somewhere to go.
  for (const spring of Object.values(ui.view)) {
    const to = spring.to.bind(spring), jump = spring.jump.bind(spring);
    spring.to = (...args) => { to(...args); wake(); };
    spring.jump = (...args) => { jump(...args); wake(); };
  }
  RookGlyphs.mount();
  window.RookSurface?.mount({ ground: $("ground"), edge: $("edge") });
  for (const extra of Object.values(EXTRAS)) extra.on = store.get(extra.store) !== false;
  measure();
  new ResizeObserver(() => { measure(); wake(); }).observe($("shell"));
  // The scroll place is kept here, so no frame has to ask for it and make the page work out its styles early.
  $("talk").addEventListener("scroll", () => { ui.top = $("talk").scrollTop; wake(); }, { passive: true });
  document.addEventListener("visibilitychange", wake);
  if (window.RookCommand) {
    $("detail").removeAttribute("inert");
    RookCommand.mount({
      root: $("command"),
      detailEl: $("detail"),
      api, newId, toast, haptic, renderAnswer, spans,
      compose: ({ subject, text }) => openType({ subject, text }),
      setCount: (n, mail) => {
        for (const [badge, count] of [[$("needs"), n], [$("mail-count"), mail]]) {
          const more = count > Number(badge.textContent);
          badge.textContent = count ? String(count) : "";
          if (!more) continue;
          RookGlyphs.play(badge.parentElement.querySelector(".art"));
          RookMotion.animate(badge, [{ transform: "scale(.4)" }, { transform: "scale(1.18)", offset: 0.45 }, { transform: "none" }]);
        }
        renderHeadline();
      },
      onFocusChange: (section) => {
        // The plate slides from one choice to the next, and appears in place when nothing was chosen.
        const lit = document.querySelector(".lit");
        lit.toggleAttribute("data-slide", Boolean(document.querySelector('.command-face [aria-pressed="true"]')));
        for (const b of document.querySelectorAll(".command-face [data-focus]")) {
          const art = b.querySelector(".art"), chosen = b.dataset.focus === section;
          b.setAttribute("aria-pressed", String(chosen));
          if (chosen) {
            lit.dataset.at = section;
            RookGlyphs.play(art);
          }
          RookGlyphs.choose(art, chosen);
        }
        commandKids = [...$("command").children];
        ui.key = "";
        wake();
      },
      onSheet: scrimFor,
      isOpen: () => ui.view.command.target === 1,
    });
    // command.js drives the detail sheet with its own RookMotion.Sheet; the back stack reads it from there.
    ui.sheets.detail = RookMotion.sheets.find((s) => s.el === $("detail")) ?? null;
  } else {
    $("command-open").hidden = true;  // An older server or a page without Command Center.
  }
  wake();
}

// The native app: shared photos and text arrive from other apps, the keyboard reports its height, a call takes the
// microphone, and the owner can pair with more than one Rook. In a browser every hook here does nothing.
function setupNative() {
  const off = (fn) => { try { return fn(); } catch { return null; } };
  off(() => native.keyboard.onChange?.(() => { fitViewport(); measure(); }));
  off(() => native.audio.onInterrupted?.(() => {
    if (voice.phase === "recording") {
      cancelRecording();
      note("A call took the microphone, so nothing was sent. Say it again when you are ready.", 10);
    }
    if (voice.playing || voice.queue) stopSpeech(false);
  }));
  off(() => native.share.onShare?.(async ({ id, text, url, files }) => {
    try {
      if (files?.length && photosOffered()) await addPhotos(files);
      const words = [text, url].filter(Boolean).join("\n");
      if (words || files?.length) openType({ text: words ? `${$("ask-text").value}${$("ask-text").value ? "\n" : ""}${words}` : null });
    } finally {
      native.share.ack?.(id);
    }
  }));
  // Opening an update leaves playback to the Play button.
  off(() => native.background.onOpen?.(({ turn }) => {
    const open = () => {
      for (let i = 0; i < 8 && anythingOpen(); i++) closeTop();
      go("stage");
      app.notificationTurn = turn;
      if (app.collapsed) {
        ui.peeking = ui.view.listen.target === 1;
        setCollapsed(false);
      } else renderSoon();
    };
    if (document.visibilityState === "visible") open();
    else document.addEventListener("visibilitychange", open, { once: true });
  }));
  // Another Rook chosen: everything this page holds belongs to the old one, so the page starts again.
  off(() => native.hosts.onChange?.(() => location.reload()));
  if (!native.isNative) return;
  $("host-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const field = $("host-url"), value = field.value.trim();
    if (!value) return;
    const error = $("pair-error");
    error.hidden = true;
    try {
      const host = await native.hosts.add(value);
      if (!host) throw new Error("refused");
      field.value = "";
      await native.hosts.select(host.id ?? host);
    } catch {
      error.textContent = "Rook did not answer at that address. Check it and try again.";
      error.hidden = false;
    }
    drawHosts();
  });
}

let hostsFound = [];
let stopDiscovery = null;
async function drawHosts() {
  let known = [];
  let active = null;
  try { [known, active] = await Promise.all([native.hosts.list(), native.hosts.active()]); } catch { /* None yet. */ }
  const all = [...(known ?? [])];
  for (const h of hostsFound) if (!all.some((k) => (k.id ?? k.url) === (h.id ?? h.url))) all.push(h);
  const list = $("host-list");
  list.replaceChildren(...all.map((h) => {
    const li = make("li", "host");
    const b = make("button", "host-pick");
    b.type = "button";
    const id = h.id ?? h.url;
    const current = active && (active.id ?? active) === id;
    b.setAttribute("aria-current", String(Boolean(current)));
    b.append(make("span", "host-name", h.name || h.label || h.url || String(id)));
    if (h.url && h.name) b.append(make("small", "host-url", h.url));
    b.addEventListener("click", async () => {
      haptic("press");
      try {
        const added = known.some((k) => (k.id ?? k.url) === id) ? h : await native.hosts.add(h.url ?? id);
        await native.hosts.select(added?.id ?? id);
      } catch {
        $("pair-error").textContent = "Rook did not answer there. Try again in a moment.";
        $("pair-error").hidden = false;
      }
    });
    li.append(b);
    return li;
  }));
  $("hosts").hidden = false;
}

// The native app's own Rook picker sits above the pairing code: Rooks it knows, and Rooks it finds nearby.
function showHosts() {
  drawHosts();
  if (stopDiscovery) return;
  stopDiscovery = (() => {
    try {
      return native.hosts.discover((h) => {
        if (!h || hostsFound.some((k) => (k.id ?? k.url) === (h.id ?? h.url))) return;
        hostsFound.push(h);
        drawHosts();
      });
    } catch { return null; }
  })();
}

// Screens.
function showPairing() {
  app.stream?.close();
  $("shell").hidden = true;
  $("pair").hidden = false;
  window.RookWalkaway?.syncVisibility?.();
  const name = $("pair-name");
  if (!name.value) {
    const ua = navigator.userAgent;
    name.value = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Pixel/.test(ua) ? "Pixel"
      : /Android/.test(ua) ? "Android phone" : "Phone";
  }
  if ($("pair-code").value) name.focus();  // A code from the link (see start): only the name is left.
  if (native.isNative) showHosts();
}

function showShell() {
  stopDiscovery?.();
  stopDiscovery = null;
  $("pair").hidden = true;
  $("pair-code").value = "";  // A code from an old link never comes back on a later pairing screen.
  $("shell").hidden = false;
  window.RookWalkaway?.syncVisibility?.();
}

async function pair(event) {
  event.preventDefault();
  const error = $("pair-error");
  const code = $("pair-code").value.replace(/\s+/g, "");
  const name = $("pair-name").value.trim();
  error.hidden = true;
  if (!code || !name) {
    error.textContent = code ? "Give this phone a name." : "Enter the pairing code from Rook.";
    error.hidden = false;
    return;
  }
  const button = event.target.querySelector("button");
  button.disabled = true;
  try {
    const res = await net("/pair", { method: "POST", headers: { "Content-Type": "application/json" },
                                       body: JSON.stringify({ code, name }) });
    let data = {};
    try { data = await res.json(); } catch { /* Shown as the plain sentence below. */ }
    if (res.ok && data.ok) {
      store.set("rook.device", data.device ?? { name });
      $("pair-code").value = "";
      await attach();
    } else {
      error.textContent = data.error ?? "That code is wrong or has expired. Ask Rook for a new one.";
      error.hidden = false;
    }
  } catch {
    error.textContent = "Rook did not answer. Check that this phone is on your tailnet, then try again.";
    error.hidden = false;
  }
  button.disabled = false;
}

// The phone's keyboard: the app fills 100dvh normally (avoiding iOS standalone PWA visualViewport double-insets)
// and tracks visualViewport.height while the software keyboard is open so the field stays above the keys.
function fitViewport() {
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement.style;
  const keyboard = window.innerHeight - vv.height > 120;
  document.documentElement.classList.toggle("keyboard", keyboard);
  if (keyboard) {
    root.setProperty("--app-height", `${vv.height}px`);
    root.setProperty("--app-top", `${vv.offsetTop}px`);
  } else {
    root.removeProperty("--app-height");
    root.removeProperty("--app-top");
  }
}

async function start() {
  try { await native.ready(); } catch { /* A browser has nothing to wait for. */ }
  app.themeSync = store.get("theme_sync") !== false;
  if (!app.themeSync) {
    app.presence = appearance(store.get("local_presence"));
    setTheme(app.presence.theme, false);
    $("dust").style.visibility = "hidden";
    Promise.resolve(window.RookTheme?.apply?.(app.presence, { transition: "none" }))
      .finally(() => { $("dust").style.visibility = ""; });
  }
  app.outbox = store.get("rook.outbox") ?? [];
  app.collapsed = store.get("rook.collapsed") === true;
  addEventListener("pointerdown", () => { document.documentElement.dataset.input = "touch"; }, true);
  addEventListener("keydown", () => { document.documentElement.dataset.input = "key"; }, true);
  fitViewport();
  window.visualViewport?.addEventListener("resize", fitViewport);
  window.visualViewport?.addEventListener("scroll", fitViewport);

  $("pair-form").addEventListener("submit", pair);
  // A pairing link (#code=482913) fills in the code, and the address drops it.
  const linked = new URLSearchParams(location.hash.slice(1)).get("code");
  if (linked) {
    $("pair-code").value = linked;
    history.replaceState(null, "", location.pathname + location.search);
  }
  const text = $("ask-text");
  const ask = $("ask-form");
  text.addEventListener("input", () => {
    updateSendState();
    renderStop();
  });
  $("ask-stop").addEventListener("click", stopTurn);
  setupVoice();
  window.RookWalkaway?.registerAppHooks({
    unlockAudio,
    playTurn: playTurnAudio,
    stopSpeech: () => stopSpeech(false),
    isPlaying: () => voice.playing,
    refreshSnapshot: async () => {
      try {
        const { status, data } = await api("/snapshot");
        if (status === 200) {
          applySnapshot(data);
          render();
        }
      } catch {}
    },
  });
  setupPhotos();
  setupCollapse();
  if (typeof window.RookTheme?.setCamera === "function") $("shell").classList.add("camera-engine");
  if (typeof RookPresence !== "undefined") {
    RookPresence.load($("dust"), { stage: window.RookStage?.engine }).then(() => {
      if (ui.pose) applyCamera(ui.pose);
      if (app.presence) window.RookTheme?.apply?.(app.presence);
      renderPresence();
    }).catch(() => {});
  }
  text.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && window.matchMedia("(pointer: fine)").matches) {
      e.preventDefault();
      ask.requestSubmit();
    }
  });
  ask.addEventListener("submit", (e) => {
    e.preventDefault();
    const words = text.value.trim();
    const hasPhotos = photos.tray.length > 0;
    if (!words && !hasPhotos) return;
    if ($("ask-voice")?.getAttribute("aria-pressed") === "true") unlockAudio();
    if (photos.busy) {  // The request waits for its photos, so none is left behind for the next one.
      note("A photo is still being prepared. Send again in a moment.");
      return;
    }
    const prompt = words || (photos.tray.length === 1 ? "Look at this photo." : "Look at these photos.");
    text.value = "";
    send(prompt);
    updateSendState();
  });
  $("work-close").addEventListener("click", () => { closeWork(); settleBackGuard(); });
  setupStage();
  setupNative();
  function reconnectOnWake() {
    app.backoff = 1000;
    const wasAway = app.away;
    renderLink();
    // On iOS lock/wake, EventSource often stays stuck in CONNECTING or on a half-open dead socket: re-attach cleanly.
    if (!app.connected || !app.stream || app.stream.readyState !== EventSource.OPEN) {
      attach();
    } else if (wasAway && !app.away) window.RookCommand?.onEvent?.("reconnect", {});
  }
  window.addEventListener("online", reconnectOnWake);
  window.addEventListener("offline", renderLink);
  window.addEventListener("rook-offline", clearDock);
  window.addEventListener("pageshow", (e) => {
    if (e.persisted || !app.connected) reconnectOnWake();
  });
  let wasHidden = document.hidden;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      if (wasHidden || !app.connected || !app.stream || app.stream.readyState !== EventSource.OPEN) {
        app.backoff = 1000;
        attach();
      }
      wasHidden = false;
    } else {
      wasHidden = true;
    }
  });

  for (const msg of app.outbox) {
    const x = { key: `c:${msg.id}`, cmd: msg.id, text: msg.text, at: msg.at, phase: "offline", images: msg.images };
    if (msg.images) {  // Its photos were in memory only: the request does not go without them.
      Object.assign(x, { phase: "failed", old: true,
                         error: "Not sent: its photos were dropped when the page reloaded. Attach them and send it again." });
    }
    app.exchanges.push(x);
  }
  if (app.outbox.some((msg) => msg.images)) {
    app.outbox = app.outbox.filter((msg) => !msg.images);
    saveOutbox();
  }
  attach();
}

start();
