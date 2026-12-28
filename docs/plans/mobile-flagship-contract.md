# Rook Flagship Mobile App and Android APK Contract

Frozen interface contract for preview branch `feat/rook-mobile-flagship` (branched off `origin/dev`).
All four parallel builder tracks code strictly against this contract so independent worktrees merge cleanly with zero drift.

## 1. Limits and Public Repo Rules

- Never add, lower, or change token allowances, character limits, handoff caps, context or turn truncation, or token-saving techniques without the owner's explicit approval. Preserve prompts, memory, loaded documents, and history.
- Keep all code, comments, commit messages, and generated assets free of personal names, machine names, and home directory paths. Write "the owner" in public code and comments.
- Run `python3 mobile/check.py --privacy --staged` before every commit and `python3 mobile/check.py --privacy --range origin/dev..HEAD` before handoff.

## 2. Four-Track File Ownership Matrix

Each track works in its own isolated worktree branched from this seed commit. Never edit files owned by another track.

| Track | Exclusive File Ownership |
|---|---|
| **Track 1: Backend API, Theme Sync, and PR Cache** | `desktop/server.py`, `desktop/session.py`, `desktop/rook.py`, `desktop/settings.py`, `desktop/relay.py`, `desktop/mailbox.py`, `desktop/agent_inbox.py`, `desktop/rook_checks.py`, `phone/standin.py`, `docs/thin-clients.md` |
| **Track 2: WASM Choreography, WebGL2 `hero12`, and Mobile Orrery** | `scripts/particles/src/koi/thinking.rs`, `scripts/particles-web/**`, `phone/dust-themes.wasm`, `phone/dust-themes.json`, `phone/dust-themes.js`, `phone/dust-worker.js`, `phone/presence.js`, `phone/flights.js`, `phone/orrery.js`, `phone/theme.js` |
| **Track 3: Flagship Mobile UI, iOS Parity, and Command Center View** | `phone/index.html`, `phone/tokens.css`, `phone/motion.js`, `phone/app.css`, `phone/app.js`, `phone/pwa.js`, `phone/command.js`, `phone/icon.svg`, `phone/manifest.webmanifest` |
| **Track 4: Capacitor 8.7.2 Android Shell, Native Plugins, Toolchain, and Gate** | `mobile/**`, `scripts/android-setup.sh`, `phone/native-bridge.js`, root `.gitignore`, `phone/check.py`, `scripts/release-checks` (one line for `mobile-static`) |

Integration order: **Track 1 -> Track 2 -> Track 3 -> Track 4**.
Keep desktop `desktop/overlay.py`, `phone/peek.js`, `phone/presence-host.js`, and `phone/presence.css` unchanged.
Register static files in `desktop/server.py` and `phone/standin.py` only when those files exist on disk.

## 3. Native Bridge Contract (`window.RookNative`)

Loaded first via `<script src="/native-bridge.js" defer></script>` before `motion.js`, `presence.js`, `pwa.js`, and `app.js`.
In plain browsers, `isNative` is `false`, `platform` is `"web"`, and every method is a no-op or native browser passthrough.

```js
window.RookNative = {
  isNative: false,
  platform: "web",               // "android" | "ios" | "web"
  ready: () => Promise.resolve(),
  profileId: () => "default",
  storageKey: (key) => String(key),
  rawFetch: window.fetch.bind(window),
  fetch: window.fetch.bind(window),
  EventSource: window.EventSource,
  mediaUrl: (path) => String(path),
  haptic: (kind) => {},          // "press" | "send" | "state" | "theme" | "expand" | "dismiss" | "error"
  keepAwake: (on) => {},
  audio: {
    beginRecording: async () => true,
    endRecording: () => {},
    beginSpeaking: async () => true,
    endSpeaking: () => {},
    onInterrupted: (cb) => () => {},
  },
  share: {
    onShare: (cb) => () => {},   // cb({ id, text, url, files: File[] })
    ack: (id) => {},
  },
  hosts: {
    list: async () => [],
    active: async () => null,
    discover: (cb) => () => {},
    add: async (url) => null,
    select: async (id) => null,
    forget: async (id) => false,
    onChange: (cb) => () => {},
  },
  background: {
    get: async () => false,
    set: async (on) => false,
  },
  keyboard: {
    onChange: (cb) => () => {},
  },
};
```

### Mandatory Native Transport and Safety Rules

1. **Zero server auth changes:** Bundled app runs at `https://localhost` inside Capacitor `8.7.2`. Native Java client `RookLink` sends `Host`, computed `Origin`, and Android Keystore-encrypted `Cookie: rook_device=<token>` (never exposed to JavaScript). Zero CORS headers added to `desktop/server.py`.
2. **Explicit route allowlist:** Bundled assets (`index.html`, CSS, JS, icons, `forms.json`, `dust-themes.wasm`, `dust-themes.json`, `dust-worker.js`, `manifest.webmanifest`) load from `https://localhost`. Authenticated native `RookLink` handles `/snapshot`, `/events`, `/work`, `/mailbox`, `/center/*`, `/pair`, `/command`, `/audio`, `/image`, `/themes/<name>/manifest.json`, and explicit reachability probes. Unknown paths fail visibly and never return `index.html`.
3. **Chunked raw-Blob uploads:** `POST /audio` (raw recording Blob + `Content-Type`, `X-Rook-Command`, optional `X-Rook-Images`) and `POST /image` (raw image Blob + `Content-Type`, `X-Rook-Command`, `X-Rook-Image-Label`) transfer bytes in acknowledged chunks to an app-private temp file, preserve typed-array offsets and lengths, reject multipart on these two routes, send exact `Content-Length`, propagate `AbortSignal` to native cancellation, delete temp files on completion/cancel/error, and never auto-replay an uncertain mutation on failover.
4. **Full-clip speech media playback:** `RookWebViewClient` serves `/native-media/speech/...` by running an authenticated full-clip `GET` to `/speech/<id>` or `/speech/turn/<id>` (preserving query params) with exact MIME type and length (no forwarded `206` double-seeking). The web core fetches via `RookNative.rawFetch(RookNative.mediaUrl(path))`, assigns a `Blob` URL to `<audio>`, and revokes it cleanly on finish, stop, or unload.
5. **Profile isolation:** `app.js` awaits `RookNative.ready()` before startup and namespaces all persisted keys (`localStorage` device identity, outbox, SSE cursor, pending attachments) through `RookNative.storageKey(key)`. Profile switches cancel in-flight requests, recordings, speech, timers, and SSE streams, ignoring callbacks from the previous profile while preserving its outbox.
6. **Single SSE reconnect owner:** `RookLink` owns one shared SSE stream per process (honoring `Last-Event-ID`, `retry: 1000`, and 45 s dead-socket timeout). On reconnect, the web core refreshes `/snapshot` and active Command Center views. Disable `pwa.js`'s full-page reload on native resume.
7. **Authenticated LAN CA trust:** Obtain `/cert/rook-ca.crt` only over verified HTTPS (Tailscale) or desktop-verified fingerprint. Pin per profile and host with normal hostname checks. Public HTTPS always uses the system trust store. Restrict cleartext test access to debug emulator builds only.
8. **Single audio-route owner:** WebView `getUserMedia` + `MediaRecorder` owns capture routing. `RookAudio` owns audio focus (transient exclusive for recording, transient may-duck for speaking released after 700 ms settle) and interruption events.
9. **Retained Share queue:** `RookShare` uses one retained queue with stable delivery IDs and `ack(id)` across cold start and `onNewIntent`, copies `content://` grants immediately via `ContentResolver`, reconstructs `File` objects via Capacitor local file URLs + `rawFetch`, and hands off to `app.js`'s existing attachment path without new image size clamps.
10. **Single keyboard layout owner:** Android `windowSoftInputMode="adjustResize"`, Capacitor 8 `SystemBars` CSS insets with `env(safe-area-inset-*)` fallbacks, and `app.js` `fitViewport` as single height owner.
11. **Service worker safety:** Exclude `sw.js` from `mobile/www/`, guard registration with `!window.RookNative.isNative`, unregister stale registrations on native start, and set `resolveServiceWorkerRequests: false`.

## 4. Backend Command Center and Presence Sync Contract

### Five Frozen Command Center Routes (`desktop/server.py`)

Authenticated by paired `rook_device` cookie (401 unpaired, 403 local presence, 405 wrong method, 403 wrong Origin on POST, 404 unsupported session or missing item, 409 stale revision). Every response carries `at` (server Unix seconds) and `fresh` (`"ok" | "stale" | "loading"`). `server.py` dispatches to optional session methods `center(section, params)` and `center_action(device_id, body)` via `getattr`.

1. **`GET /center/flights`**
   ```json
   {
     "at": 1798400000.0,
     "fresh": "ok",
     "flights": [
       {
         "id": "desk/thr_1",
         "orchestrator": "t3",
         "machine": "desk",
         "project": "rook",
         "title": "Phone flagship",
         "doing": "Wiring theme sheet",
         "agent": "claude",
         "model": "claude-opus-5-5",
         "state": "working",
         "since": 1798399200,
         "finished": null,
         "children": [
           {
             "id": "sub_1",
             "title": "Run checks",
             "agent": "codex",
             "model": "gpt-6.2-sol",
             "state": "working",
             "since": 1798399900,
             "doing": "phone/check.py"
           }
         ]
       }
     ]
   }
   ```
   Zero request-time I/O. Built by an explicit DTO adapter over `Companion.flights_current` + roster join (`state`: `"working" | "asking" | "landed"`).

2. **`GET /center/mailbox?states=open,snoozed`**
   ```json
   {
     "at": 1798400000.0,
     "fresh": "ok",
     "mark": "17:1798399990.2",
     "counts": {"needs": 1, "update": 3},
     "items": [
       {
         "id": "mb-1a2b",
         "kind": "needs",
         "state": "open",
         "summary": "...",
         "detail": "...",
         "machine": "desk",
         "project": "rook",
         "thread": "thr_1",
         "pr": null,
         "work_id": 41,
         "created": 1798390000.0,
         "updated": 1798399990.2,
         "snoozed_until": null,
         "kept": false,
         "revision": 3,
         "permission": true
       }
     ]
   }
   ```

3. **`POST /center/mailbox/action`**
   Request: `{"id": "c9", "item": "mb-1a2b", "revision": 3, "action": "done|dismiss|snooze|keep", "until": 1798486400}`.
   Requires positive integer `revision` (reject missing, null, or boolean with 400). `done` and `keep` enforce `expected_revision` inside the same transaction (`404` missing, `409` `{"ok": false, "error": "stale"}`). Returns `200 {"ok": true, "item": {...}}`.

4. **`GET /center/prs?upstream=1`**
   ```json
   {
     "at": 1798400000.0,
     "fresh": "ok",
     "age_s": 12,
     "hidden_upstream": 2,
     "prs": [
       {
         "repo": "owner/repo",
         "number": 48,
         "title": "...",
         "url": "https://github.com/owner/repo/pull/48",
         "branch": "feat/x",
         "state": "ready",
         "draft": false,
         "ci": "passing",
         "review_decision": "APPROVED",
         "mergeable": "MERGEABLE",
         "has_conflict": false,
         "can_merge": true,
         "waiting_on_upstream": false,
         "created_at": "...",
         "updated_at": "...",
         "age": "2h",
         "thread": "Phone flagship",
         "thread_id": "thr_1",
         "project": "rook",
         "machine": "desk",
         "orchestrator": "t3",
         "work_id": 41
       }
     ]
   }
   ```
   Never blocks the event loop (`< 100 ms` response with `fresh: "loading"` while background `gh` runs). Uses one shared background PR cache with separate `last_attempt_at` and `last_success_at` timestamps, retains last good rows on failure, preserves Roam's existing PR response shape unchanged, and emits `event: center` (`{"live": true, "section": "prs"}`) when freshness or rows change.

5. **`GET /center/work?scope=open|recent|all&state=&project=&machine=&q=&id=`**
   Reads `work.load()["entries"]` via `asyncio.to_thread`, using `work.is_open()`. Resolves exact `?id=` before list filters and returns full brief on demand (list rows include `has_brief`). Returns `{"at", "fresh", "projects", "machines", "entries": [...]}`.

### Snapshot, Theme Sync, and Flight Events

- **`GET /snapshot`** adds optional `presence` key (`PROTOCOL` stays `4`):
  ```json
  "presence": {
    "theme": "koi-pond",
    "themes": [
      {
        "name": "koi-pond",
        "title": "Koi Pond",
        "description": "...",
        "web": true,
        "choices": {
          "speaking": ["floating-ink", "breath-pearls"],
          "thinking": ["pagoda-lantern", "paper-orb"]
        }
      }
    ],
    "icons": {"koi-pond": {"speaking": "rotate"}},
    "flights_view": "hover",
    "flight_titles": "always",
    "planet_colors": true,
    "flights": []
  }
  ```
- **`POST /command` (`kind: "presence"`)**:
  `{"id": "c1", "kind": "presence", "theme": "neo"}` or `{"id": "c2", "kind": "presence", "icon": {"theme": "neo", "category": "speaking", "choice": "halos"}}`.
  Writes via one cross-process file-locked read-modify-write helper in `desktop/settings.py` (shared with `desktop/relay.py`) inside `asyncio.to_thread`, publishes via `send_font()`, and returns `200 {"ok": true, "presence": {...}}`.
- **Live SSE `event: presence`**: carries `{"live": true, "overlay": {...}}` for theme/icon changes, `flights`, `send`, `activity`, and `flight_pulse`.
- **Phone-only flight delivery**: `session.py` tracks paired SSE subscribers explicitly (distinct from local presence) and wakes `keep_flights`. `rook.py` publishes launches, late thread IDs, sends, replies, completions, and pulses to paired phones independently of desktop overlay availability.
- **Theme manifests**: `GET /themes/<name>/manifest.json` serves paired devices after device auth without weakening local-token routes.

## 5. Particle Engine, WASM Worker ABI, and Mobile Orrery Contract

- **CSP updates** (`phone/index.html`, `desktop/server.py`, `phone/standin.py`): add `'wasm-unsafe-eval'` to `script-src`, `worker-src 'self'`, and `blob:` to `media-src`. Serve `.wasm` as `application/wasm` with `WebAssembly.instantiate(arrayBuffer)` fallback.
- **WebGL2 bloom (`phone/presence.js`)**: accept `EXT_color_buffer_half_float` or `EXT_color_buffer_float` for `RGBA16F`, verify framebuffer completeness and additive blending on the actual targets (and after context restoration), and expose `setHero(rows, count, look)` + `RookDust.setTheme(name, {transition: "disperse"})` + `RookDust.stats()`.
- **Persistent WASM Web Worker (`phone/dust-worker.js` + `scripts/particles-web/` -> `phone/dust-themes.wasm` + `phone/dust-themes.json`)**:
  - 1-line `#[cfg(not(target_arch = "wasm32"))]` guard in `scripts/particles/src/koi/thinking.rs`.
  - Versioned ABI (`rook_abi_version`, `rook_alloc`, `rook_free`, `rook_theme_new`, `rook_theme_config`, `rook_theme_warm`, `rook_theme_form`, `rook_theme_roster`, `rook_theme_effect`, `rook_theme_step`, `rook_theme_rows`, `rook_theme_layout`).
  - 48-byte stride (`[f32; 12]`), hero rows separated from agent rows, memory-growth buffer re-binding, off-thread warmup on the same live WASM instance.
  - `koi_dust` ported faithfully to GLSL `hero12`.
- **Mobile Orrery (`phone/flights.js` + `phone/orrery.js`)**: decouple `flights.js` from global `RookPeek`, add optional mobile projection fitting 360/390/412 px portrait canvases with zero `NaN` or off-canvas clipping, and serve a phone-safe static asset without exposing desktop `peek.js`.

## 6. UI, DOM, and Motion Contract (Track 3 + Visual Design Spec)

- `#shell` state attributes: `data-mood`, `data-link`, `data-theme`, `data-view="chat|center"`.
- Turn markup:
  - `.turn[data-turn][data-source="spoken|typed|system"][data-state]`
  - Spoken user asks fold by default (`ASK_FOLD = {spoken: true, typed: false}`, keyed on `source`, never `voice`) behind `.ask-pill[aria-expanded][aria-controls]` + `.fold[data-open] > .fold-inner > p.ask` (full text always preserved in DOM, expansion state preserved across redraws).
  - Reply details use `.fold.answer-details[data-open]` (CSS Grid `0fr -> 1fr`, `min-block-size: 0`, `overflow: hidden`, `inert` when closed).
- Chat order stays newest-first (`app.js:466`).
- Command Center view (`phone/command.js`) presents four organized tabs: **Flights**, **Mailbox**, **PRs**, and **Work** (no duplicate Chat).

## 7. Android Stack Pin and Overnight QA Gate (Track 4)

- **Pinned stack:** Node `22.22.0`, `pnpm 10.33.0`, user-local Temurin JDK 21, Capacitor `8.7.2` (`@capacitor/core`, `cli`, `android`, `ios`), compile/target SDK `36`, min SDK `24`, AGP `8.13.0`, Gradle `8.14.3`, Build Tools `35.0.0`, `@capacitor/haptics@8.0.3`, `@capacitor/keyboard@8.0.7`, `@capacitor/app@8.1.3`, `@capacitor/network@8.0.2`, `@capacitor-community/keep-awake@8.0.1`.
- **App ID:** `com.rook.companion`.
- **Build types:** `debug` (WebView debuggable for emulator smoke) and release-derived non-debuggable `preview` (failing closed if `ROOK_ANDROID_KEYSTORE_PROPS` is missing). Stage signed preview APK outside the repo.
- **Gradle settings:** `org.gradle.jvmargs=-Xmx2g`, `org.gradle.workers.max=2`, disk-backed build storage (never `/tmp`), run outside `scripts/release-checks`.
- **Gate layers:** (1) `scripts/release-checks` < 120 s total including `mobile-static`, (2) Particle-First Law numeric assertions (Koi `< 3%` + Neo Crown native-vs-WASM parity), (3) `phone/check.py` headless Chromium suite across `390x844`, `412x915`, `360x740` (plain + simulated native, exposing Chromium on `PATH` before scratch `HOME` isolation), (4) visual art-director screenshot review, (5) `aapt2` + `apksigner` + privacy scan on unpacked APK + headless API 36 emulator smoke against a matching scratch backend, (6) final 4-pass Neon Reviewer gate on `origin/dev..feat/rook-mobile-flagship`.
