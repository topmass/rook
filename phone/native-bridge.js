(() => {
  "use strict";

  const noop = () => {};
  const unsubscribe = () => noop;
  const rawFetch = window.fetch.bind(window);
  const bridge = window.RookNative = {
    isNative: false,
    platform: "web",
    ready: () => Promise.resolve(),
    profileId: () => "default",
    storageKey: (key) => String(key),
    rawFetch,
    fetch: rawFetch,
    EventSource: window.EventSource,
    mediaUrl: (path) => String(path),
    async loadSpeech(el, path, current = () => true) {
      // WebView takes focus when a new reply starts. Release the last reply's focus before it can interrupt this one.
      if (platform === "android" && audio && path.startsWith("/speech/turn/")) {
        await audio.endSpeaking({ immediate: true });
      }
      const res = await bridge.rawFetch(bridge.mediaUrl(path));
      if (!res.ok) throw new Error("speech");
      const blob = await res.blob();
      if (!current()) return;
      el.dataset.blob = URL.createObjectURL(blob);
      el.src = el.dataset.blob;
      el.load();
    },
    dropBlob(el) {
      if (el.dataset.blob) URL.revokeObjectURL(el.dataset.blob);
      delete el.dataset.blob;
    },
    haptic: noop,
    keepAwake: noop,
    audio: {
      beginRecording: async () => true,
      endRecording: noop,
      beginSpeaking: async () => true,
      endSpeaking: noop,
      onInterrupted: unsubscribe,
    },
    share: { onShare: unsubscribe, ack: noop },
    hosts: {
      list: async () => [],
      active: async () => null,
      discover: unsubscribe,
      add: async () => null,
      select: async () => null,
      forget: async () => false,
      onChange: unsubscribe,
    },
    background: { get: async () => false, set: async () => false },
    keyboard: { onChange: unsubscribe },
  };

  const cap = window.Capacitor;
  const platform = cap?.getPlatform?.();
  if (!cap?.isNativePlatform?.() || !["android", "ios"].includes(platform)) return;
  Object.assign(bridge, { isNative: true, platform });

  const plugins = cap.Plugins ?? {};
  const link = plugins.RookLink;
  const audio = plugins.RookAudio;
  const share = plugins.RookShare;
  const discovery = plugins.RookDiscovery;
  const background = plugins.RookBackground;

  function invoke(plugin, method, args) {
    return Promise.resolve().then(() => plugin?.[method]?.(args));
  }

  function listen(plugin, event, callback, subscribed = noop) {
    let closed = false;
    let handle;
    Promise.resolve().then(() => plugin?.addListener?.(event, (data) => {
      if (!closed) callback(data);
    })).then((listener) => {
      handle = listener;
      if (closed) return handle?.remove();
      subscribed();
    }).catch(noop);
    return () => {
      closed = true;
      Promise.resolve(handle?.remove()).catch(noop);
    };
  }

  const quiet = (plugin, method, args) => { invoke(plugin, method, args).catch(noop); };
  const abortError = () => new DOMException("The Rook request was cancelled.", "AbortError");
  const secureUrl = (value) => {
    const url = new URL(value, location.href);
    if (url.origin !== location.origin || url.username || url.password) {
      throw new TypeError("Rook can only request app routes.");
    }
    return url;
  };

  let profile = null;
  let revision = -1;
  const changed = new Set();
  const pairingLinks = new Map();
  const flights = new Set();
  const sources = new Set();
  let eventStream = null;

  function applyState(state) {
    if (!state || state.revision <= revision) return;
    const switching = revision >= 0;
    revision = state.revision;
    profile = state.profile ?? null;
    if (switching) {
      for (const request of flights) request.abort();
      for (const source of sources) source.close();
      quiet(audio, "reset");
      carryPairingCode(profile?.id);
      for (const callback of changed) callback(profile);
    }
  }

  function carryPairingCode(id) {
    const code = pairingLinks.get(id);
    if (!code) return;
    pairingLinks.delete(id);
    history.replaceState(history.state, "", "#code=" + encodeURIComponent(code));
  }

  const workers = navigator.serviceWorker;
  if (workers) {
    workers.register = async () => { throw new DOMException("Rook bundles its web assets.", "NotSupportedError"); };
  }
  const clearWorkers = workers ? workers.getRegistrations()
    .then((all) => Promise.all(all.map((registration) => registration.unregister())))
    .catch(noop) : Promise.resolve();
  const ready = Promise.all([invoke(link, "active").then(applyState), clearWorkers]).then(noop);
  ready.catch(noop);
  listen(link, "hostChange", applyState);
  bridge.ready = () => ready;

  function response(result) {
    if (!result || result.status < 200 || result.status > 599) throw new TypeError("Invalid Rook response.");
    const empty = [204, 205, 304].includes(result.status);
    return new Response(empty ? null : result.body, { status: result.status, headers: result.headers });
  }

  const apiRead = /^\/(?:snapshot|work|mailbox|center\/(?:flights|mailbox|prs|work)|themes\/[a-z0-9_-]+\/manifest\.json)$/;
  const apiWrite = /^\/(?:pair|command|audio|image|center\/mailbox\/action)$/;
  const speech = /^\/speech\/(?:turn\/)?[A-Za-z0-9_-]+$/;
  const asset = /^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(?:html|css|js|json|wasm|svg|webmanifest))?$/;
  const chunkBytes = 64 * 1024;

  function base64(bytes) {
    let text = "";
    for (let i = 0; i < bytes.byteLength; i += 4096) text += String.fromCharCode(...bytes.subarray(i, i + 4096));
    return btoa(text);
  }

  async function upload(request, args, check, signal) {
    if (request.headers.get("content-type")?.toLowerCase().startsWith("multipart/")) {
      throw new TypeError("Send the recording or image as raw bytes.");
    }
    await link.beginUpload(args);
    check();
    const reader = request.body?.getReader();
    const cancel = () => { void reader?.cancel().catch(noop); };
    signal.addEventListener("abort", cancel, { once: true });
    let offset = 0;
    try {
      while (reader) {
        const { value, done } = await reader.read();
        check();
        if (done) break;
        for (let start = 0; start < value.byteLength; start += chunkBytes) {
          const bytes = value.subarray(start, start + chunkBytes);
          const result = await link.appendUpload({ ...args, offset, data: base64(bytes) });
          check();
          offset += bytes.byteLength;
          if (result.bytes !== offset) throw new TypeError("Rook did not accept the full upload chunk.");
        }
      }
    } finally {
      signal.removeEventListener("abort", cancel);
      if (reader) {
        await reader.cancel().catch(noop);
        reader.releaseLock();
      }
    }
    return offset;
  }

  async function fetchNative(input, init) {
    const request = new Request(input, init);
    const url = secureUrl(request.url);
    const { pathname, search } = url;
    if (request.method === "GET" && (pathname.startsWith("/native-media/") || asset.test(pathname))
        && !apiRead.test(pathname) && pathname !== "/sw.js") return rawFetch(request);
    const probe = request.method === "GET" && pathname === "/health";
    const isRead = request.method === "GET" && apiRead.test(pathname);
    const isWrite = request.method === "POST" && apiWrite.test(pathname);
    if (!probe && !isRead && !isWrite) throw new TypeError("Unknown Rook route: " + pathname);
    await ready;
    request.signal.throwIfAborted();
    const binary = isWrite && ["/audio", "/image"].includes(pathname);
    if (!profile) return response({ status: 401, body: '{"ok":false,"error":"Select a Rook host first."}' });
    const args = {
      id: crypto.randomUUID(),
      revision,
      method: request.method,
      path: (probe ? "/snapshot" : pathname) + search,
      headers: Object.fromEntries(request.headers),
    };
    const controller = new AbortController();
    flights.add(controller);
    const cancel = () => controller.abort(request.signal.reason);
    request.signal.addEventListener("abort", cancel, { once: true });
    const check = () => {
      controller.signal.throwIfAborted();
      if (args.revision !== revision) throw abortError();
    };
    let abort;
    const cancelled = new Promise((_, reject) => {
      abort = () => {
        quiet(link, "cancel", { id: args.id });
        reject(controller.signal.reason ?? abortError());
      };
      controller.signal.addEventListener("abort", abort, { once: true });
    });
    try {
      const fetch = async () => {
        if (binary) args.bytes = await upload(request, args, check, controller.signal);
        else if (isWrite) args.body = await request.text();
        check();
        const result = await link.request(args);
        check();
        if (probe && result.status === 401) return new Response(null, { status: 204 });
        return response(result);
      };
      return await Promise.race([fetch(), cancelled]);
    } finally {
      request.signal.removeEventListener("abort", cancel);
      controller.signal.removeEventListener("abort", abort);
      flights.delete(controller);
      if (binary) quiet(link, "cancel", { id: args.id });
    }
  }

  class NativeEventSource extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 2;
    CONNECTING = 0;
    OPEN = 1;
    CLOSED = 2;
    readyState = 0;
    withCredentials = false;
    onopen = null;
    onerror = null;
    onmessage = null;

    constructor(path) {
      super();
      const url = secureUrl(path);
      if (url.pathname !== "/events" || url.hash) throw new TypeError("Unknown Rook event route.");
      this.url = url.href;
      sources.add(this);
      ready.then(async () => {
        if (this.readyState === 2) return;
        if (eventStream) {
          this.readyState = eventStream.state;
          if (this.readyState === 1) this.emit(new Event("open"));
          return;
        }
        const stream = eventStream = { id: crypto.randomUUID(), revision, state: 0 };
        try {
          await streamListener;
          if (eventStream !== stream) return;
          await link.openEvents({ ...stream, path: url.pathname + url.search });
        } catch {
          if (eventStream === stream) streamEvent({ id: stream.id, type: "error", terminal: true });
        }
      }).catch(() => {
        if (this.readyState !== 2) {
          this.close();
          this.emit(new Event("error"));
        }
      });
    }

    emit(event) {
      this.dispatchEvent(event);
      this["on" + event.type]?.call(this, event);
    }

    close() {
      this.readyState = 2;
      sources.delete(this);
      if (sources.size === 0 && eventStream) {
        quiet(link, "closeEvents", { id: eventStream.id });
        eventStream = null;
      }
    }
  }

  function streamEvent({ id, type, data, lastEventId, terminal }) {
    if (id !== eventStream?.id || eventStream.revision !== revision) return;
    const control = type === "open" || type === "error";
    if (control) eventStream.state = type === "open" ? 1 : terminal ? 2 : 0;
    for (const source of [...sources]) {
      if (source.readyState === 2) continue;
      if (control) source.readyState = eventStream.state;
      if (terminal) sources.delete(source);
      source.emit(control ? new Event(type) : new MessageEvent(type, {
        data, lastEventId, origin: profile?.url ?? "",
      }));
    }
    if (terminal && eventStream?.id === id) eventStream = null;
  }

  const streamListener = link ? Promise.resolve(link.addListener("stream", streamEvent)) : Promise.resolve();
  streamListener.catch(noop);

  if (link) {
    bridge.fetch = fetchNative;
    bridge.EventSource = NativeEventSource;
    bridge.profileId = () => profile?.id ?? "unpaired";
    bridge.storageKey = (key) => "rook.native." + bridge.profileId() + "." + String(key);
    bridge.mediaUrl = (path) => {
      const url = secureUrl(path);
      if (!speech.test(url.pathname) || url.hash) throw new TypeError("Unknown Rook speech route.");
      return "/native-media" + url.pathname + (url.search ? url.search + "&" : "?") + "__rook_revision=" + revision;
    };

    bridge.hosts.list = async () => (await link.hosts()).hosts;
    bridge.hosts.active = async () => { await ready; return profile; };
    bridge.hosts.add = async (value, trust) => {
      const input = String(value).trim();
      const url = new URL(/^[a-z]+:\/\//i.test(input) ? input : "https://" + input);
      if (url.username || url.password || url.pathname !== "/" || url.search) {
        throw new TypeError("Enter a Rook server origin.");
      }
      const fields = new URLSearchParams(url.hash.slice(1));
      if (!trust && fields.has("ca")) {
        trust = { source: fields.get("ca"), fingerprint: fields.get("sha256") ?? "" };
      }
      const host = await link.addHost({ url: url.origin, trust });
      const code = fields.get("code");
      if (code) pairingLinks.set(host.id, code);
      return code ? { ...host, code } : host;
    };
    bridge.hosts.select = async (id) => {
      const state = await link.selectHost({ id });
      if (state.revision === revision && pairingLinks.has(id)) {
        carryPairingCode(id);
        for (const callback of changed) callback(state.profile);
      }
      applyState(state);
      return state.profile;
    };
    bridge.hosts.forget = async (id) => {
      const state = await link.forgetHost({ id });
      applyState(state);
      return state.removed;
    };
    bridge.hosts.onChange = (callback) => {
      changed.add(callback);
      return () => changed.delete(callback);
    };

    const wake = () => quiet(link, "wakeEvents");
    window.addEventListener("online", wake);
    listen(plugins.App, "appStateChange", ({ isActive }) => { if (isActive) wake(); });
    listen(plugins.Network, "networkStatusChange", ({ connected }) => { if (connected) wake(); });
  }

  if (discovery) {
    const listeners = new Set();
    const hosts = new Map();
    const pending = new Map();
    const sorted = (items) => [...items].sort((a, b) => Number(b.secure) - Number(a.secure)
      || a.name.localeCompare(b.name));
    let remove;
    let flush;
    bridge.hosts.discover = (callback) => {
      listeners.add(callback);
      if (listeners.size === 1) {
        remove = listen(discovery, "service", (host) => {
          if (host.lost) {
            hosts.delete(host.id);
            pending.delete(host.id);
            return;
          }
          pending.set(host.id, host);
          flush ??= setTimeout(() => {
            flush = null;
            for (const entry of sorted(pending.values())) {
              hosts.set(entry.id, entry);
              for (const listener of listeners) listener(entry);
            }
            pending.clear();
          }, 200);
        }, () => quiet(discovery, "start"));
      } else {
        for (const entry of sorted(hosts.values())) callback(entry);
      }
      return () => {
        listeners.delete(callback);
        if (!listeners.size) {
          remove?.();
          clearTimeout(flush);
          flush = null;
          pending.clear();
          hosts.clear();
          quiet(discovery, "stop");
        }
      };
    };
  }

  if (audio) {
    bridge.audio = {
      beginRecording: async () => Boolean((await audio.beginRecording()).granted),
      endRecording: () => quiet(audio, "endRecording"),
      beginSpeaking: async () => Boolean((await audio.beginSpeaking()).granted),
      endSpeaking: () => quiet(audio, "endSpeaking"),
      // WebView takes focus each time a clip starts. Release Rook's focus first, or the next clip reads as a call.
      releaseSpeaking: () => platform === "android" && invoke(audio, "endSpeaking", { immediate: true }).catch(noop),
      onInterrupted: (callback) => listen(audio, "interrupted", callback),
    };
  }
  bridge.haptic = (kind) => {
    if (kind === "error") quiet(plugins.Haptics, "notification", { type: "ERROR" });
    else if (["state", "expand", "dismiss"].includes(kind)) quiet(plugins.Haptics, "selectionChanged");
    else if (["press", "send", "theme"].includes(kind)) {
      quiet(plugins.Haptics, "impact", { style: kind === "press" ? "MEDIUM" : "LIGHT" });
    }
  };
  bridge.keepAwake = (on) => quiet(plugins.KeepAwake, on ? "keepAwake" : "allowSleep");
  if (share) {
    bridge.share.onShare = (callback) => {
      const delivered = new Set();
      let closed = false;
      let draining = false;
      let queued = false;
      async function drain() {
        if (closed) return;
        if (draining) { queued = true; return; }
        draining = true;
        try {
          await ready;
          const start = revision;
          for (const { id, text, url, files } of (await share.pending()).items) {
            if (closed || start !== revision) break;
            if (delivered.has(id)) continue;
            const attachments = await Promise.all(files.map(async ({ path, name, type }) => {
              const response = await rawFetch(cap.convertFileSrc(path));
              if (!response.ok) throw new Error("Could not read a Rook share.");
              return new File([await response.blob()], name, { type });
            }));
            if (closed || start !== revision) break;
            await callback({ id, text, url, files: attachments });
            delivered.add(id);
          }
        } catch {
          window.dispatchEvent(new Event("rookNativeShareError"));
        } finally {
          draining = false;
          if (queued) { queued = false; void drain(); }
        }
      }
      changed.add(drain);
      const remove = listen(share, "queued", drain, drain);
      const removeError = listen(share, "shareError", () => window.dispatchEvent(new Event("rookNativeShareError")));
      return () => { closed = true; changed.delete(drain); remove(); removeError(); };
    };
    bridge.share.ack = (id) => quiet(share, "ack", { id });
  }
  if (background) {
    bridge.background.get = async () => (await background.get()).enabled;
    bridge.background.set = async (enabled) => (await background.set({ enabled: Boolean(enabled) })).enabled;
  }
  bridge.keyboard.onChange = (callback) => {
    const show = listen(plugins.Keyboard, "keyboardDidShow", ({ keyboardHeight }) =>
      callback({ visible: true, height: keyboardHeight }));
    const hide = listen(plugins.Keyboard, "keyboardDidHide", () => callback({ visible: false, height: 0 }));
    return () => { show(); hide(); };
  };
})();
