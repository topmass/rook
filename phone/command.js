/* The phone's Command Center. The stage and the headline share one count. */
(() => {
  "use strict";

  const motion = window.RookMotion;
  const sections = {
    flights: { title: "Flights", field: "flights", empty: "No flights are up." },
    mailbox: { title: "Mailbox", field: "items", empty: "All clear. Nothing is waiting for you." },
    prs: { title: "Active PRs", field: "prs", empty: "No open pull requests." },
    work: { title: "Work", field: "entries", empty: "Nothing on the work list." },
  };
  const names = Object.keys(sections);
  for (const section of Object.values(sections)) Object.assign(section, { rows: [], fresh: "loading" });
  const pending = new Map();
  let ctx, root, detail, summary, shelf, focused = null, scope = "open", query = "", presenceTimer;
  const now = () => Date.now() / 1000;
  const title = (item) => item.title || item.wish || item.summary || item.name || "";
  const displayTitle = (item) => title(item).replace(/^\s*#{1,6}\s+/, "").replace(/\.$/, "");
  const preview = (item) => item.preview || item.news || "";
  const words = (s) => String(s || "").replaceAll("_", " ").toLowerCase().replace(/^./, (c) => c.toUpperCase());
  const count = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
  const say = (n, one, many) => `${count[n] || n} ${n === 1 ? one : many}`;
  // Titles and one-line notes show their inline markdown as plain styled words, with no links inside a button.
  const md = (text) => ctx.spans(text, false);
  const rich = new Set(["Waiting on", "Next"]);

  function el(tag, cls, ...children) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    for (const child of children) if (child != null) node.append(child);
    return node;
  }

  function svg(tag, attrs, ...children) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    node.append(...children);
    return node;
  }

  const icon = (name, tone = "") => svg("svg", { class: tone, "aria-hidden": true }, svg("use", { href: "#i-" + name }));

  // A flight as lines of dots: its own line, then one for each helper, four at most.
  function lanes(flight) {
    const block = el("i", "lanes");
    block.setAttribute("aria-hidden", "true");
    window.RookGlyphs.lanes(block, [flight, ...(flight.children || [])].slice(0, 4).map((f) => ({
      id: String(f.id), state: ["asking", "landed"].includes(f.state) ? f.state : "working", agent: window.RookGlyphs.agentOf(f),
    })));
    return block;
  }

  function age(item, ago = false) {
    const at = item.since || item.updated || item.updated_at || item.changed || item.at || item.created || item.created_at;
    const minutes = Math.floor((now() - (Number(at) || Date.parse(at) / 1000)) / 60);
    if (!Number.isFinite(minutes)) {
      const text = String(item.age ?? "").replace(/(\d)([a-z])/gi, "$1 $2");
      return el("time", "", ago && /^\d/.test(text) && !text.endsWith(" ago") ? text + " ago" : text);
    }
    if (minutes < 1) return el("time", "", "Now");
    if (minutes >= 1440 && minutes < 2880) return el("time", "", "Yesterday");
    const text = minutes < 60 ? minutes + " min" : minutes < 1440 ? Math.floor(minutes / 60) + " h"
      : Math.floor(minutes / 1440) + " days";
    return el("time", "", text + (ago ? " ago" : ""));
  }

  const letters = () => sections.mailbox.rows.filter((m) => m.state === "open" && !(m.snoozed_until > now()) && !pending.has(m.id));
  // The flights that ask the owner something no letter in the mailbox asks already.
  const asks = (mail) => sections.flights.rows.filter((f) => f.state === "asking" && !mail.some((m) =>
    m.thread && (!m.machine || !f.machine || m.machine === f.machine) &&
    [f.thread, f.thread_id, f.id, String(f.id).replace(/^[^/]+\//, "")].includes(m.thread)));
  const waiting = (mail = letters()) => mail.length + asks(mail).length;

  // The one thing to show first: a letter that needs an answer or a review, then a flight that asks, then any letter.
  function lead(mail = letters()) {
    const letter = mail.find((m) => status("mail", m)[3]), flight = letter ? null : asks(mail)[0];
    return letter ? ["mail", letter] : flight ? ["flight", flight] : mail.length ? ["mail", mail[0]] : null;
  }
  const leadId = () => { const first = lead(); return first && first[0] + first[1].id; };

  // The same thing in one line, for the headline under Rook.
  function top() {
    const [type, item] = lead() ?? [];
    if (!item) return null;
    const note = type === "mail" && item.permission ? "Waiting for your permission"
      : type === "mail" && !status(type, item)[3] ? "In your mailbox"
      : type === "mail" && status(type, item)[3] === "Review" ? "Ready for your review" : "Waiting for your answer";
    return { title: displayTitle(item), note, asking: note.startsWith("Waiting") };
  }

  function drawSummary() {
    const mail = letters(), need = waiting(mail), flights = sections.flights.rows.length;
    const ready = sections.prs.rows.filter((p) => p.can_merge === true).length;
    const [type, item] = lead(mail) ?? [];
    if (item) {
      const button = el("button", "lead", el("strong", "", ...md(displayTitle(item))),
        el("span", "", ...md((type === "mail" ? preview(item) : item.doing) || top().note)));
      button.dataset.type = type;
      button.dataset.id = item.id;
      summary.replaceChildren(button, type === "mail" ? mailActions(status(type, item)[3])
        : el("div", "acts", action("answer", "Answer", true)));
      summary.onclick = (e) => {
        const act = e.target.closest("[data-act]")?.dataset.act;
        if (act) actOn(type, item, act);
        else if (e.target.closest(".lead")) openDetail(type, item, button.firstChild);
      };
    } else {
      summary.onclick = null;
      summary.replaceChildren(el("h1", "", "Nothing needs you"),
        el("p", "", say(flights, "flight is", "flights are") + " up. " + say(ready, "PR is", "PRs are") + " ready to merge."));
    }
    const stale = Object.values(sections).filter((s) => s.fresh === "stale");
    if (stale.length) {
      const at = Math.min(...stale.map((s) => s.at || now()));
      summary.append(el("p", "stale", "Last updated ", el("time", "", Math.max(0, Math.floor((now() - at) / 60)) + " min"), " ago"));
    }
    ctx.setCount(need, mail.length);
  }

  function status(type, item) {
    if (type === "flight") return item.state === "asking" ? ["Needs you", "asking"]
      : item.state === "landed" ? ["Landed", "good"] : ["Working", "working"];
    if (type === "mail") {
      if (item.permission || ["needs", "question", "decision"].includes(item.kind)) {
        return [item.permission ? "Permission" : item.kind === "needs" ? "Needs you" : words(item.kind), "asking", "ask", "Answer"];
      }
      if (item.pr || ["review", "pr"].includes(item.kind)) return ["Review", "good", "pr", "Review"];
      return [words(item.kind), "info", "timing"];
    }
    if (type === "pr") {
      if (item.draft || item.state === "draft") return ["Draft", "info", "pr"];
      if (item.has_conflict) return ["Conflicts", "asking", "pr"];
      if (item.ci === "failing") return ["Checks failing", "asking", "pr"];
      if (item.review_decision === "CHANGES_REQUESTED") return ["Changes requested", "working", "pr"];
      if (item.ci === "pending") return ["Checks running", "working", "pr"];
      if (item.can_merge === true && item.state === "ready" && item.review_decision !== "REVIEW_REQUIRED") {
        return ["Ready to merge", "good", "pr"];
      }
      return ["In review", "info", "pr"];
    }
    const tone = ["live", "done"].includes(item.state) ? "good" : item.state === "waiting" ? "asking"
      : ["sent", "running", "building"].includes(item.state) ? "working" : "info";
    return [words(item.state), tone, { good: "done", asking: "ask", working: "progress" }[tone] || "todo"];
  }

  function action(name, label, main = false, mic = false) {
    const button = el("button", main ? "act main" : "act", mic ? icon("mic") : null, label);
    button.dataset.act = name;
    return button;
  }

  function mailActions(main, sheet = false) {
    return el("div", sheet ? "foot" : "acts", main ? action(main.toLowerCase(), main, true, sheet) : null,
      action("snooze", sheet ? "Snooze" : "Snooze 1 hour"), action("dismiss", "Dismiss"));
  }

  function card(type, item) {
    const [label, tone, glyph, main] = status(type, item);
    let row;
    if (type === "flight") {
      row = el("button", "flight", lanes(item), el("strong", "", ...md(displayTitle(item))),
        el("span", tone, ...md(item.doing || label)), age(item));
    } else {
      const meta = el("span", "meta", el("span", tone, label));
      for (const value of [type === "pr" && "#" + item.number, item.project, type === "work" && item.commit]) {
        if (value) meta.append(el("span", "", value));
      }
      const face = el("button", "face", icon(glyph, tone), el("span", "", el("strong", "", ...md(displayTitle(item))), meta), age(item));
      const slide = el("div", "slide", face);
      row = el("div", "row", slide);
      if (type === "mail") {
        row.dataset.swipe = "";
        const under = el("div", "under", el("b", "", icon("snooze"), "1 hour"), el("b", "", icon("dismiss"), "Dismiss"));
        under.setAttribute("aria-hidden", "true");
        under.firstChild.dataset.act = "snooze";
        under.lastChild.dataset.act = "dismiss";
        row.prepend(under);
        if (focused === "mailbox") slide.append(mailActions(main));
      }
    }
    row.dataset.type = type;
    row.dataset.id = type === "pr" ? item.repo + "#" + item.number : item.id;
    row.onclick = (e) => {
      const act = e.target.closest("[data-act]")?.dataset.act;
      if (act) actOn(type, item, act);
      else if (e.target.closest(".face, .flight")) openDetail(type, item, row.querySelector("strong"));
    };
    return row;
  }

  function workFilters(section) {
    const input = el("input");
    input.type = "search";
    input.placeholder = "Search work";
    input.setAttribute("aria-label", "Search work");
    input.oninput = () => { query = input.value.trim().toLowerCase(); draw("work"); };
    const chips = el("div", "filters");
    chips.setAttribute("role", "radiogroup");
    chips.setAttribute("aria-label", "Work scope");
    chips.dataset.pan = "";
    function select(value) {
      for (const chip of chips.children) {
        const checked = chip.dataset.scope === value;
        chip.setAttribute("aria-checked", checked);
        chip.tabIndex = checked ? 0 : -1;
      }
    }
    for (const value of ["open", "recent", "all"]) {
      const chip = el("button", "chip", words(value));
      chip.dataset.scope = value;
      chip.setAttribute("role", "radio");
      chip.onclick = () => {
        if (scope === value) return;
        scope = value;
        select(scope);
        refresh(["work"]);
      };
      chips.append(chip);
    }
    select(scope);
    chips.onkeydown = (e) => {
      const next = ["ArrowRight", "ArrowDown"].includes(e.key);
      if (!next && !["ArrowLeft", "ArrowUp"].includes(e.key)) return;
      e.preventDefault();
      const chip = next ? e.target.nextElementSibling || chips.firstChild : e.target.previousElementSibling || chips.lastChild;
      chip.focus();
      chip.click();
    };
    section.append(el("label", "find", icon("search"), input), chips);
  }

  function drawSection(name) {
    const s = sections[name];
    let section = root.querySelector(`[data-section="${name}"]`);
    if (!section) {
      section = el("section", "section", el("header"));
      section.dataset.section = name;
      if (name === "work" && focused && !s.missing) workFilters(section);
      section.append(el("div", "group"));
      shelf.append(section);
    }
    let rows = name === "mailbox" ? letters() : s.rows;
    if (name === "work" && query) {
      rows = rows.filter((w) => [title(w), w.project, w.state, preview(w)].join(" ").toLowerCase().includes(query));
    }
    const header = section.firstChild, list = section.lastChild;
    if (s.missing) section.querySelectorAll(".find, .filters").forEach((node) => node.remove());
    const n = name === "work" && query ? `${rows.length} of ${s.rows.length}` : rows.length;
    const first = focused || name !== "mailbox" ? null : lead(), listed = first?.[0] === "mail" ? rows.filter((m) => m !== first[1]) : rows;
    const most = name === "flights" ? 4 : 2;
    const loading = s.fresh === "loading" && !s.rows.length;
    header.replaceChildren(el("h2", "", s.title, el("span", "", loading || s.missing ? "" : n)));
    if (focused) {
      const back = el("button", "all is-back", icon("back"), "All");
      back.setAttribute("aria-label", "Back to all sections");
      back.dataset.focusAll = "true";
      back.onclick = () => focus(null);
      header.prepend(back);
    } else if (!s.missing && (name === "work" || n > most)) {
      const all = el("button", "all", "See all");
      all.dataset.focus = name;
      all.onclick = () => focus(name);
      header.append(all);
    }
    section.setAttribute("aria-busy", loading);
    if (loading) list.replaceChildren(el("div", "row skeleton"), el("div", "row skeleton"));
    else if (!listed.length) {
      const empty = s.missing ? `This Rook does not share ${name === "prs" ? "PRs" : name} yet.`
        : name === "work" && query ? "No work matches your search." : rows.length ? "Nothing else is waiting." : s.empty;
      const art = el("i", "art");
      art.dataset.art = name;
      art.setAttribute("aria-hidden", "true");
      art.onpointerdown = () => window.RookGlyphs.play(art);
      list.replaceChildren(el("p", "empty", art, el("span", "", empty)));
      window.RookGlyphs.mount(list);
    } else {
      const type = { flights: "flight", mailbox: "mail", prs: "pr", work: "work" }[name];
      list.replaceChildren(...(focused ? listed : listed.slice(0, most)).map((item) => card(type, item)));
    }
  }

  function draw(name) {
    const find = () => [...root.querySelectorAll(".section > header, [data-type]")];
    const key = (node) => node.dataset.type ? node.dataset.type + node.dataset.id : node.parentNode.dataset.section;
    const source = detail.shown ? detail.from : document.activeElement;
    const previous = source?.closest?.("[data-type]");
    const change = () => {
      const before = summary.dataset.lead;
      drawSummary();
      summary.dataset.lead = leadId() ?? "";
      if (!name) {
        root.dataset.focusOn = focused || "";
        summary.hidden = !!focused;
        shelf.replaceChildren();
        root.replaceChildren(summary, shelf);
        root.scrollTop = 0;
        (focused ? [focused] : names).forEach(drawSection);
      } else if (!focused || focused === name) {
        drawSection(name);
        if (!focused && name !== "mailbox" && before !== summary.dataset.lead) drawSection("mailbox");
      }
      if (previous && !previous.isConnected) {
        const row = root.querySelector(`[data-type="${previous.dataset.type}"][data-id="${CSS.escape(previous.dataset.id)}"]`);
        const button = row?.matches("button") ? row : row?.querySelector(".face");
        if (detail.shown) detail.from = button;
        else button?.focus({ preventScroll: true });
      }
    };
    if (motion.reduced() || !ctx.isOpen()) change();
    else motion.settleList(find, key, change);
  }

  function focus(name) {
    if (!ctx || (name && !names.includes(name))) return;
    focused = name === focused ? null : name || null;
    query = "";
    ctx.haptic("press");
    ctx.onFocusChange(focused);
    draw();
    if (focused !== "work" && scope !== "open") {
      scope = "open";
      refresh(["work"]);
    }
  }

  async function load(name) {
    if (!names.includes(name)) return;
    const s = sections[name];
    if (s.missing) return;
    clearTimeout(s.timer);
    s.last = Date.now();
    const request = s.request = Symbol();
    const params = name === "work" ? "?scope=" + scope : name === "mailbox" ? "?states=open,snoozed"
      : name === "prs" ? "?upstream=1" : "";
    const { status, data } = await ctx.api("/center/" + name + params).catch(() => ({}));
    if (s.request !== request) return;
    s.request = null;
    if (status === 404) {
      s.missing = true;
      s.fresh = "ok";
      s.rows = [];
    } else if (status === 200 && Array.isArray(data?.[s.field])) {
      s.fresh = data.fresh;
      const rows = data[s.field];
      if (rows.length || s.fresh === "ok") s.rows = rows;
      s.at = (data.at ?? now()) - (data.age_s || 0);
    } else {
      s.fresh = "stale";
    }
    draw(name);
  }

  function refresh(which = names) {
    if (ctx) return Promise.all([].concat(which).map(load));
  }

  function onEvent(kind, data) {
    if (!ctx) return;
    function update(name) {
      if (!names.includes(name) || sections[name].missing) return;
      const s = sections[name], delay = ctx.isOpen() ? 0 : s.last + 15000 - Date.now();
      clearTimeout(s.timer);
      if (delay > 0) s.timer = setTimeout(() => load(name), delay);
      else load(name);
    }
    if (kind === "presence") {
      clearTimeout(presenceTimer);
      presenceTimer = setTimeout(() => update("flights"), 600);
    } else if (kind === "center") update(data?.section);
    else if (kind === "lists" && ["mailbox", "work"].includes(data?.list)) update(data.list);
    else if (kind === "reconnect") refresh();
  }

  function prose(text) {
    const node = el("div", "prose");
    ctx.renderAnswer(String(text || ""), node, false, true);
    return node;
  }

  function about(name, item, rows) {
    const ambiguous = item.machine && sections[name].rows.some((other) => other.machine && item.machine !== other.machine &&
      item.project === other.project && ((title(item) && title(item) === title(other)) || (item.thread && item.thread === other.thread)));
    if (ambiguous) rows.push(["Computer", item.machine]);
    return el("dl", "about", ...rows.filter(([, value]) => value != null && value !== "").map(([key, value, tone]) =>
      el("div", "", el("dt", "", key), el("dd", tone, ...(rich.has(key) ? md(value) : [value])))));
  }

  async function loadBrief(item, body) {
    const { status, data } = await ctx.api("/center/work?id=" + encodeURIComponent(item.id)).catch(() => ({}));
    if (!body.isConnected || !detail.shown) return;
    const entry = data?.entry || data?.entries?.[0];
    const text = entry?.brief || entry?.detail || entry?.text;
    if (status !== 200 || !entry || (!text && item.has_brief)) body.append(el("p", "", "The brief did not load."));
    else if (text) body.replaceWith(prose(text));
  }

  const github = (item) => typeof item.url === "string" && item.url.startsWith("https://github.com/");
  function actOn(type, item, act) {
    if (act === "github") {
      if (github(item)) window.open(item.url, "_blank", "noopener");
      return;
    }
    detail.close();
    if (act === "snooze" || act === "dismiss") return clearLetter(item, act);
    const subject = title(item);
    let text = "";
    if (type === "mail") text = `About mailbox letter ${item.id} ("${subject}"): `;
    if (type === "flight") text = `Message the "${subject}" flight: `;
    if (type === "pr") {
      const pr = `pull request #${item.number} in ${item.repo} ("${subject}")`;
      text = item.can_merge === true ? `Merge ${pr}.` : `About ${pr}: `;
    }
    if (type === "work") text = `About work item ${item.id} ("${subject}"): `;
    ctx.compose({ subject, text });
  }

  function flyTitle(from, to) {
    if (!from || motion.reduced()) return;
    const start = from.getBoundingClientRect();
    if (!start.width) return;
    const end = to.getBoundingClientRect(), style = getComputedStyle(to);
    const hidden = new DOMMatrix(getComputedStyle(detail.el).transform).m42;
    const scale = parseFloat(getComputedStyle(from).fontSize) / parseFloat(style.fontSize);
    const flyer = el("p", "flyer", ...[...to.childNodes].map((node) => node.cloneNode(true)));
    flyer.setAttribute("aria-hidden", "true");
    flyer.style.inlineSize = `${end.width}px`;  // Wrap as the heading wraps, so a long title flies in on its final lines.
    detail.el.parentNode.append(flyer);
    const at = flyer.getBoundingClientRect();
    const finish = () => {
      flyer.remove();
      to.style.opacity = from.style.opacity = "";
    };
    from.style.opacity = to.style.opacity = "0";
    motion.animate(flyer, [
      { transform: `translate(${start.left - at.left}px,${start.top - at.top}px) scale(${scale})` },
      { transform: `translate(${end.left - at.left}px,${end.top - hidden + parseFloat(style.paddingTop) - at.top}px)` },
    ], "sheet").finished.then(finish, finish);
  }

  function openDetail(type, item, from) {
    const [label, tone, glyph, main] = status(type, item);
    const kind = el("p", "kind", type === "flight" ? lanes(item) : icon(glyph, tone),
      el("span", tone, label), age(item, type === "mail" || type === "pr"));
    const heading = el("h2", "", ...md(displayTitle(item))), body = el("div", "body", kind, heading);
    const foot = type === "mail" ? mailActions(main, true) : el("div", "foot");
    const project = ["Project", item.project], thread = ["Thread", item.thread];
    if (type === "flight") {
      const children = item.children || [];
      const stepIcon = (state) => state === "asking" ? icon("ask", "asking") : icon("running");
      const steps = children.map((child) => el("li", "", stepIcon(child.state),
        el("span", "", ...md([child.title, child.doing].filter(Boolean).join(": ")))));
      if (item.doing) steps.push(el("li", "", stepIcon(item.state), el("span", "", ...md(item.doing))));
      body.append(el("ul", "trail", ...steps), about("flights", item, [
        ["Agent", [words(item.agent), item.model].filter(Boolean).join(" · ")], ["Helpers", children.length],
        project, ["App", item.orchestrator === "t3" ? "T3" : item.orchestrator],
      ]));
      foot.append(action("answer", item.state === "asking" ? "Answer" : "Message this flight", true, true));
    } else if (type === "mail") {
      body.append(prose(item.detail), about("mailbox", item, [project, thread, ["Pull request", item.pr]]));
    } else if (type === "pr") {
      body.append(about("prs", item, [
        ["Pull request", "#" + item.number], ["Checks", words(item.ci) || "Unknown",
          item.ci === "passing" ? "good" : item.ci === "failing" ? "asking" : ""],
        ["Review", words(item.review_decision) || "None"], ["Conflicts", item.has_conflict ? "Yes" : "No"],
        ["Branch", item.branch], project, thread, ["Waiting on upstream", item.waiting_on_upstream ? "Yes" : null],
      ]));
      foot.append(action("answer", item.can_merge === true ? "Tell Rook to merge" : "Ask about this", true, true));
      if (github(item)) foot.append(action("github", "Open on GitHub"));
    } else {
      const brief = prose(preview(item));
      body.append(brief, about("work", item, [["Waiting on", item.waiting || item.waits_on],
        ["Next", item.next || item.try], project, ["Commit", item.commit]]));
      loadBrief(item, brief);
      foot.append(action("answer", "Ask about this", true, true));
    }
    foot.onclick = (e) => {
      const button = e.target.closest("[data-act]");
      if (button && detail.shown) actOn(type, item, button.dataset.act);
    };
    ctx.haptic("press");
    detail.el.setAttribute("aria-label", heading.textContent);
    detail.el.replaceChildren(el("div", "grab"), body, foot);
    detail.el.inert = false;
    detail.open();
    detail.from = from?.closest("button") || detail.from;
    flyTitle(from, heading);
  }

  async function openFlight(id, fromEl) {
    const find = () => sections.flights.rows.find((f) => f.id === id);
    if (!find()) await refresh(["flights"]);
    const flight = find();
    if (flight) openDetail("flight", flight, fromEl);
  }

  // Keep the server list intact while Undo is available. Live updates can still replace a letter.
  async function clearLetter(item, action) {
    if (pending.has(item.id)) return;
    const body = { id: ctx.newId(), item: item.id, revision: item.revision, action };
    if (action === "snooze") body.until = Math.floor(now()) + 3600;
    const job = { body };
    pending.set(item.id, job);
    ctx.haptic("dismiss");
    const row = root.querySelector(`[data-swipe][data-id="${CSS.escape(item.id)}"]`);
    if (row && !motion.reduced()) {
      const slide = row.querySelector(".slide");
      row.classList.add("pulled");
      row.inert = true;
      await motion.animate(slide, [{ transform: getComputedStyle(slide).transform }, { transform: "translateX(-100%)" }],
        "settle", { duration: 260, easing: "cubic-bezier(.3,0,.2,1)", fill: "forwards" }).finished.catch(() => {});
    }
    if (job.sent) return;
    draw("mailbox");
    job.timer = setTimeout(() => send(job), 5000);
    ctx.toast(action === "snooze" ? "Snoozed for 1 hour" : "Dismissed", () => {
      if (job.sent || pending.get(item.id) !== job) return;
      clearTimeout(job.timer);
      pending.delete(item.id);
      ctx.haptic("press");
      draw("mailbox");
    });
  }

  async function send(job, keepalive = false) {
    if (job.sent) return;
    job.sent = true;
    clearTimeout(job.timer);
    const { body } = job;
    const { status } = await ctx.api("/center/mailbox/action", body, { keepalive }).catch(() => ({}));
    pending.delete(body.item);
    if (status === 200 || status === 404) {
      // An older GET must not bring the cleared revision back.
      const s = sections.mailbox;
      s.rows = s.rows.filter((m) => m.id !== body.item || m.revision > body.revision);
      if (s.request) refresh(["mailbox"]);
    } else {
      ctx.haptic("error");
      ctx.toast(status === 409 ? "This letter changed. Take another look." : "That did not reach Rook. Try again.");
      if (status === 409) refresh(["mailbox"]);
    }
    draw("mailbox");
  }

  function flush() {
    for (const job of pending.values()) send(job, true);
  }

  function bindSwipes() {
    let pan, revealed, swiped;
    function slideTo(row, open) {
      const slide = row.querySelector(".slide");
      const start = getComputedStyle(slide).transform;
      slide.style.transform = open ? "translateX(-168px)" : "";
      revealed = open ? row : null;
      motion.animate(slide, [{ transform: start }, { transform: slide.style.transform || "none" }]).finished.then(() => {
        if (!open && revealed !== row && pan?.row !== row) row.classList.remove("pulled");
      });
    }
    root.addEventListener("click", (e) => {
      if (swiped && e.detail) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
    root.addEventListener("pointerdown", (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      swiped = false;
      const row = e.target.closest("[data-swipe]");
      if (revealed && revealed !== row) slideTo(revealed, false);
      if (!row || e.target.closest(".under")) return;
      pan = { row, id: e.pointerId, x: e.clientX, y: e.clientY, last: e.clientX, t: e.timeStamp, v: 0,
        start: row === revealed ? -168 : 0 };
    });
    root.addEventListener("pointermove", (e) => {
      if (pan?.id !== e.pointerId) return;
      const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
      if (!swiped) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { pan = null; return; }
        if (Math.abs(dx) < 10 || Math.abs(dx) < 1.3 * Math.abs(dy)) return;
        swiped = true;
        pan.row.classList.add("pulled");
        root.setPointerCapture(e.pointerId);
      }
      pan.v = motion.mix(pan.v, 1000 * (e.clientX - pan.last) / Math.max(1, e.timeStamp - pan.t), 0.6);
      pan.last = e.clientX;
      pan.t = e.timeStamp;
      const x = pan.start + dx;
      const at = x < -168 ? -168 - motion.rubber(-168 - x, 90) : Math.min(0, x);
      pan.row.querySelector(".slide").style.transform = `translateX(${at}px)`;
    });
    function release(e) {
      if (pan?.id !== e.pointerId) return;
      const p = pan;
      pan = null;
      if (!swiped || !p.row.isConnected) return;
      if (e.type === "pointercancel") return slideTo(p.row, p.start < 0);
      const end = p.start + e.clientX - p.x + motion.project(e.timeStamp - p.t > 100 ? 0 : p.v);
      if (end < -p.row.offsetWidth * 0.62) {
        revealed = null;
        p.row.querySelector(".under [data-act=dismiss]").click();
      } else slideTo(p.row, end < -84);
    }
    root.addEventListener("pointerup", release);
    root.addEventListener("pointercancel", release);
  }

  function back() {
    if (detail?.shown) detail.close();
    else if (focused) focus(null);
    else return false;
    return true;
  }

  function mount(context) {
    ctx = context;
    root = ctx.root;
    summary = el("div", "summary");
    shelf = el("div", "shelf");
    detail = new motion.Sheet(ctx.detailEl, { onmove: (v) => ctx.onSheet(v) });
    bindSwipes();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && detail.shown) {
        e.preventDefault();
        e.stopImmediatePropagation();
        detail.close();
      }
    }, true);
    draw();
    return refresh();
  }

  window.RookCommand = { mount, refresh, focus, focused: () => focused, onEvent, back, waiting, top, openFlight };
})();
