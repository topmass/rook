"""Rook's settings rules, defaults, validation, and catalogues.

Shared by desktop/rook.py and desktop/relay.py so the daemon does not depend on CLI code for
settings logic.
"""
from contextlib import contextmanager
import difflib
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import unicodedata
from urllib.parse import urlparse

import desk

# The settings Rook may change itself, with the range each number must stay in. Everything else is a
# change to Rook, and goes to the build thread. Pace works from about -0.5 to 0.5: negative is faster.
# Temperature is how freely the voice varies: lower is steadier, higher more varied. Above 1 words start to slip.
CONFIG = desk.LazyPath(lambda: desk.config_dir() / "rook/settings.json")
DEFAULT_VOICE_PACE = -0.2
RANGES = {
    "voice_pace": (-0.5, 0.5),
    "voice_volume": (0.0, 1.5),
    "voice_temperature": (0.0, 1.0),
    "smart_turn_threshold": (0.1, 0.95),
}
# User-facing 1 to 100 point scales for the three numeric voice settings (volume also accepts 0 for silent).
# settings.json keeps engine values; relay.py converts at the boundary.
POINT_SETTINGS = {
    "voice_pace": ("speed", 1, "higher is faster"),
    "voice_volume": ("volume", 0, "0 is silent"),
    "voice_temperature": ("expressiveness", 1, "higher is more varied"),
}
POINT_ALIASES = {info[0]: key for key, info in POINT_SETTINGS.items()}
# The main agent Rook runs on, each with the start of its model ids. A change takes effect at Rook's next start.
# Pi runs models of many providers, so its ids have no fixed start, and may name the provider, as provider/id.
AGENTS = {"claude": "claude-", "antigravity": "gemini-", "codex": "gpt-", "pi": ""}
EFFORTS = ("low", "medium", "high", "xhigh", "max")
# How Rook's own agent asks before it acts. full, the default (the owner, 2026-11-25), never asks. inherit starts the agent
# with no mode of Rook's, so the person's own agent settings rule. careful, automatic and full are the onboarding's three plain modes, mapped to each agent's own
# modes in harness.py and agy_harness.py. rook is what Rook forced before it had this setting: Claude Code's auto mode,
# and for Antigravity its default mode with Rook's own allow policy. Only a person who sets it gets it.
PERMISSION_MODES = ("inherit", "careful", "automatic", "full", "rook")
PERMISSION_MODE = "full"
AGENT_SETTINGS = ("agent", "agent_model", "agent_effort", "permission_mode")
AGENT_MODEL_RULE = r"[a-z0-9][a-z0-9./-]*"
# The agents Rook may take, in order, when its main agent cannot answer at all (D13): a quota refusal, a failed start,
# a crash or a second stall. Empty, the default, keeps Claude Code as the only fallback.
AGENT_FALLBACKS = "agent_fallbacks"
FALLBACK_FIELDS = frozenset(("agent", "model", "effort"))


def valid_agent_model(agent, model):
    """Return whether model is a syntactically valid model id for agent."""
    return (isinstance(agent, str) and agent in AGENTS and isinstance(model, str)
            and bool(re.fullmatch(AGENT_MODEL_RULE, model)) and model.startswith(AGENTS[agent]))


def parse_fallback_entry(entry):
    """Parse one agent_fallbacks entry (string 'agent[:model][:effort]' or dict) into (normalized, error).
    A bare agent normalizes to its name string; one with model or effort normalizes to a compact dict."""
    if isinstance(entry, str):
        raw = entry.strip()
        if not raw:
            return None, "Each backup entry must name an agent."
        parts = [part.strip().lower() for part in raw.split(":")]
        if len(parts) > 3:
            return None, f"Each backup entry must be agent, agent:model, agent:effort, or agent:model:effort, not {raw}."
        agent = parts[0]
        if agent not in AGENTS:
            return None, f"{agent} is not an agent Rook knows. Choose from {', '.join(AGENTS)}, or none."
        model = effort = None
        if len(parts) == 2:
            second = parts[1]
            if second in ("", "default"):
                pass
            elif second in EFFORTS:
                effort = second
            elif valid_agent_model(agent, second):
                model = second
            else:
                prefix = f"model ids start with {AGENTS[agent]}" if AGENTS[agent] else "a model id"
                return None, (f"{second} is not a model id for {agent} ({prefix}) or an effort "
                              f"({', '.join(EFFORTS)}, default).")
        elif len(parts) == 3:
            raw_model, raw_effort = parts[1], parts[2]
            if raw_model not in ("", "default"):
                if not valid_agent_model(agent, raw_model):
                    hint = f" Its model ids start with {AGENTS[agent]}." if AGENTS[agent] else ""
                    return None, f"{raw_model} is not a model id for {agent}.{hint}"
                model = raw_model
            if raw_effort not in ("", "default"):
                if raw_effort not in EFFORTS:
                    return None, f"Effort for {agent} must be {', '.join(EFFORTS)}, or default. {raw_effort} is not one of them."
                effort = raw_effort
    elif isinstance(entry, dict):
        if not set(entry) <= FALLBACK_FIELDS:
            return None, f"Backup entry has unknown fields: {', '.join(sorted(set(entry) - FALLBACK_FIELDS))}."
        agent = entry.get("agent")
        if not isinstance(agent, str) or agent not in AGENTS:
            return None, f"{agent!r} is not an agent Rook knows. Choose from {', '.join(AGENTS)}, or none."
        model = entry.get("model")
        if model is not None:
            if not valid_agent_model(agent, model):
                hint = f" Its model ids start with {AGENTS[agent]}." if AGENTS[agent] else ""
                return None, f"{model!r} is not a model id for {agent}.{hint}"
        effort = entry.get("effort")
        if effort is not None:
            if not isinstance(effort, str) or effort not in EFFORTS:
                return None, f"Effort for {agent} must be {', '.join(EFFORTS)}. {effort!r} is not one of them."
    else:
        return None, "Each backup entry must be an agent name or an object with agent, model, and effort."
    if not model and not effort:
        return agent, None
    out = {"agent": agent}
    if model:
        out["model"] = model
    if effort:
        out["effort"] = effort
    return out, None


def fallback_spec(entry):
    """Return (agent, model, effort) for one normalized agent_fallbacks entry."""
    if isinstance(entry, dict):
        return entry["agent"], entry.get("model"), entry.get("effort")
    return entry, None, None


def format_fallback(entry):
    """Format one agent_fallbacks entry as agent[:model][:effort]."""
    agent, model, effort = fallback_spec(entry)
    if model and effort:
        return f"{agent}:{model}:{effort}"
    if model:
        return f"{agent}:{model}"
    if effort:
        return f"{agent}:{effort}"
    return agent


def format_fallbacks(entries):
    """Format an agent_fallbacks list as a comma list, or 'none' when empty."""
    if not entries:
        return "none"
    return ", ".join(format_fallback(entry) for entry in entries)


def valid_agent_fallbacks(value):
    """Validate and deduplicate (by agent name, first wins) an agent_fallbacks list, or return None if invalid."""
    if not isinstance(value, list):
        return None
    out, seen = [], set()
    for item in value:
        parsed, error = parse_fallback_entry(item)
        if error:
            return None
        agent = fallback_spec(parsed)[0]
        if agent not in seen:
            seen.add(agent)
            out.append(parsed)
    return out
# The person Rook works for, by the name Rook calls them, and the pronouns Rook uses for them. Both take effect at
# Rook's next start. Without a name, Rook says PERSON.
OWNER_NAME_RULE = r"[^\W\d_][\w .'-]{0,39}"
OWNER_PRONOUNS = ("he", "she", "they")
OWNER_PRONOUN = "they"
PERSON = "the person"
# The name Rook calls itself, when the person picks another in onboarding. It takes effect at Rook's next start.
ASSISTANT = "Rook"
# The keys that start Rook listening while held, by their input-layer names (evdev's KEY_ names without KEY_). The
# default is the --hold-key flag's. CHORD_KEYS also type, as AltGr does on many layouts: Rook waits a moment before it
# listens, and another key pressed meanwhile means typing, so it does not listen.
TALK_KEY_NAMES = ("RightAlt", "RightCtrl", "RightShift", "RightMeta", "CapsLock", "ScrollLock", "Pause", "Insert",
                  *(f"F{n}" for n in range(13, 25)))
CHORD_KEYS = ("RightAlt",)
MAC_TALK_KEY = "RightAlt"  # The Mac default, Right Option, and the key a Mac falls back to: never none.
WINDOWS_TALK_KEY = "RightCtrl"
WINDOWS_TALK_KEY_NAMES = ("RightCtrl", "RightAlt", "RightShift", "RightMeta", *(f"F{n}" for n in range(13, 25)))
if desk.IS_WINDOWS:
    TALK_KEY_NAMES = WINDOWS_TALK_KEY_NAMES
HOLD_KEYS = MAC_TALK_KEY if desk.IS_MAC else WINDOWS_TALK_KEY if desk.IS_WINDOWS else "RightCtrl,F15,F14"
# The talk keys RookHelper hears on a Mac.
MAC_TALK_KEY_NAMES = ("RightAlt", "RightMeta", "RightCtrl", "RightShift", *(f"F{n}" for n in range(13, 21)))
# Where Rook hands coding work: T3 Code (the default), Herdr, Pi, or none yet.
ORCHESTRATORS = ("t3", "herdr", "pi", "none")
ORCHESTRATOR = "t3"
# How the herdr plugin's prompt line names each, for a hand-off that names neither T3 Code nor Herdr.
ORCHESTRATOR_WORDS = {"t3": "T3 Code", "herdr": "Herdr", "pi": "a Pi agent in Herdr",
                      "none": "neither, because no coding tool is chosen, so ask ⟦owner⟧ which one to use"}
# Whether each request carries a screenshot of the focused window. On by default; read at each capture.
SCREENSHOTS = ("on", "off")
# Where diagrams and the answer panel show: "off" draws them in the overlay, "on" in the stage host (stage/host.py),
# which the overlay starts when one shows and falls back from if it cannot.
# Shelved on the desktop (the owner, 2026-11-25: diagrams come from Rook's own particles, no web-style cards), so "on" is
# refused when set and ignored when saved. The stage code stays until they decide its fate.
STAGES = ("off",)
STAGE = "off"
# The monitor Rook lives on alone, on a centred stage, whatever has focus: "off" (Rook follows the focused monitor),
# or a Hyprland connector name, such as DP-2, or text in that monitor's description. Rook follows focus again while
# no connected monitor matches.
COMPANION_SCREEN = "off"
PRESENCE_MODES = ("overlay", "peek")
PRESENCE_MODE = "overlay"
DEFAULT_QUICK_KEY = "Meta+Space" if desk.IS_MAC else "Alt+Space"
MODIFIERS = ("Ctrl", "Alt", "Shift", "Meta")
MODIFIER_NAMES = {**{name.lower(): name for name in MODIFIERS}, "control": "Ctrl", "option": "Alt", "opt": "Alt",
                  "cmd": "Meta", "command": "Meta", "super": "Meta", "win": "Meta"}
QUICK_KEYS = {name.lower(): name for name in ("Space", "Return", "Tab", "BackSpace", "Escape",
                                              *"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-=[];',./`", *(f"F{n}" for n in range(1, 21)))}
QUICK_KEYS["enter"] = "Return"
# When Rook keeps listening for 5 seconds after it speaks: never, after news the owner did not ask for, after a
# question to the owner, or after both. A change applies to the next answer.
LISTEN_AFTERS = ("off", "passive", "questions", "both")
LISTEN_AFTER = "off"
# Smart Turn v3.2 end-of-turn detection during listen_after(): off by default so zero extra RAM/CPU until enabled.
SMART_TURNS = ("off", "on")
SMART_TURN = "off"
CALL_HOLD_MODES = ("on", "off")
CALL_HOLD = "on"
VOICE_MUTED_MODES = ("on", "off")
VOICE_MUTED = "off"
# On macOS Rook simulates the play/pause key for browsers and video players. Turn it off to keep macOS from
# opening Apple Music when a browser holds an audio stream without being the Now Playing app. Rook still ducks
# and pauses Spotify and Music directly.
MEDIA_KEY_MODES = ("on", "off")
MEDIA_KEY = "on"
# Whether a local browser on this computer may pair with the phone app at http://127.0.0.1:<port>/. Off by default so
# only Tailscale or LAN pairs unless the owner opts in.
PAIR_ON_LOOPBACK_MODES = ("off", "on")
PAIR_ON_LOOPBACK = "off"
# Whether a watched thread that still waits on its subagents may report its new "For Rook:" milestones before it
# finishes. Off by default, so Rook stays quiet until a thread finishes. The watcher reads it at each look.
THREAD_MILESTONES_MODES = ("off", "on")
THREAD_MILESTONES = "off"
# Whether a talk key plays a short cue as a recording starts and another as it ends. Off by default. Rook reads it at
# each press.
TALK_SOUND_MODES = ("off", "on")
TALK_SOUND = "off"
# The cues talk_sound plays, by name: assets/sounds/start/<name>.wav as a recording starts and end/<name>.wav as it
# ends. assets/sounds/chooser.html plays them all. The first of each is the default.
TALK_SOUNDS = {
    "start": {"velvet-double": "Two soft, padded notes that rise.", "snug-double-tap": "Two low, warm taps, close together.",
              "double-bubble": "Two round pops, the second a little higher.", "velvet-note": "One soft, padded note.",
              "high-note": "One padded note, a little higher.", "bright-block": "One crisp, soft block, higher again."},
    "end": {"block-double": "Two level, dry block notes.", "reversed-double": "Two soft notes, high then low.",
            "low-reversed-double": "Two soft notes, high then low, a step lower.",
            "velvet-block": "One dry, padded block note.", "settling-note": "One padded note that settles down in pitch.",
            "soft-low-block": "One gentle, low block."},
}
# Whether the daily restart runs the nightly reflection, one agent pass over Rook's own turns. On by default. Off saves
# that agent usage. relay.py reflect still runs a pass by hand.
NIGHTLY_REFLECTION_MODES = ("on", "off")
NIGHTLY_REFLECTION = "on"
# Whether Rook has memory: its memory lines and index in the prompt, remember, search and its own dream. On by default.
# Off keeps the notes and the journal as they are. The prompt reads it at Rook's next start.
MEMORY_MODES = ("on", "off")
MEMORY = "on"
# Item 6. Whether a side question asked while a turn runs goes to a one-shot fork of the agent's session, so the running
# turn is not steered. Off until the owner tries it. Rook reads the file at each side question.
SIDE_CHAT_MODES = ("off", "on")
SIDE_CHAT = "off"
# How much of an agent's words Rook reads back, from a T3 thread, a Herdr pane or a Pi session: one limit for all,
# about 1,000 words, so a fix to one is a fix to all.
READBACK_LIMIT = 6000
# The owner can replay the visuals with Shift or prepare live actions with Alt.
DEBUG_REPLAY_MODES = ("off", "on", "live")
DEBUG_REPLAY = "off"
# How the overlay shows the threads and subagents in flight around Rook: on hover over the loop, always in Peek Mode,
# always everywhere, or never. The first is the default. Off also stops the daemon's reads of them.
FLIGHTS_VIEW_MODES = ("hover", "peek", "always", "off")
FLIGHTS_VIEW = "hover"
# Whether agent titles stay visible on active flights or show only while hovering an individual fish or planet.
FLIGHT_TITLES_MODES = ("hover", "always")
FLIGHT_TITLES = "always"
ROAM_BUSY_MODES = ("steer", "queue")
ROAM_BUSY_MODE = "steer"
# Opt-in Bluetooth headset button click-to-talk settings (used when the headset plugin is enabled on Linux).
HEADSET_CLAIM_MODES = ("reply", "always")
HEADSET_CLAIM = "reply"
HEADSET_REPLY_SECONDS_RANGE = (15, 600)
HEADSET_REPLY_SECONDS = 120
HEADSET_DEVICE = "auto"
# All planets start gold. Agent colours apply to the planets, moons, pulses and names together.
PLANET_COLORS_MODES = ("on", "off")
PLANET_COLORS = "off"
# The Neo theme's Speaking design. The overlay hands it to the engine as the manifest's speaking_form.
NEO_SPEAKING_FORMS = ("crown", "halos", "struck-plate")
NEO_SPEAKING = "crown"
# Koi Pond's Speaking icon: one of its two, both taking turns as the theme ships, or a random one each time.
KOI_SPEAKING_CHOICES = ("rotate", "random", "floating-ink", "breath-pearls")
KOI_SPEAKING = "rotate"
# The icon picker. Each theme manifest lists its icon categories and their variants under "choices". The icons setting
# holds {theme: {category: choice}}: rotate takes the variants in turn, random takes a random one each time, and a
# variant's name holds that one. A category with no entry shows as the theme ships it.
ICON_MODES = ("rotate", "random")
# neo_speaking and koi_speaking are shortcuts into icons: the theme and category each one sets. A saved one still
# counts while icons has no entry for its category.
ICON_SHORTCUTS = {"neo_speaking": ("neo", "speaking"), "koi_speaking": ("koi-pond", "speaking")}
# Spoken words for a choice that no variant name holds.
ICON_ALIASES = {"bubbles": "breath-pearls", "rotating": "rotate", "alternate": "rotate", "in-turn": "rotate",
                "randomized": "random", "shuffle": "random", "shipped": "default"}
# Opt-in live thought and between-tool narration: off by default.
# beats: prompt allows brief plain-English beats between later tool calls.
# thoughts: narrates cleaned English agent_thought_chunk updates in real time.
# both: enables both brief between-tool beats and live thought narration.
SPEAK_THOUGHTS_MODES = ("off", "beats", "thoughts", "both")
SPEAK_THOUGHTS = "off"
# Whether Rook speaks brief check-ins before tool calls and full summaries before handoffs by default.
# Single-turn overrides stay pure prompt behavior with no config write.
TOOL_CHECKINS_MODES = ("on", "off")
TOOL_CHECKINS = "on"
# Optional custom spoken acknowledgment phrase for quiet/background handoffs ("default" lets Rook pick naturally).
BACKGROUND_ACK = "default"
# How Rook handles agent threads over their life. thread_reuse is how Rook picks a thread or Herdr agent for new work.
# reopen_settled is whether Rook may send new work to a settled T3 thread on its own. auto_settle is when Rook closes
# out a finished thread or agent without being asked. The first value of each is its default. Rook reads them from the
# file at each turn, so a change applies from the next turn.
LIFECYCLE_SETTINGS = {"thread_reuse": ("topic", "always_new", "standing"),
                      "reopen_settled": ("off", "on"),
                      "auto_settle": ("off", "done", "merge", "both")}
# 0.75 avoids coin-flip mid-clause cutoffs while keeping finished turns fast.
SMART_TURN_THRESHOLD = 0.75
# Longest single recording in minutes before Rook stops and sends it. Applies to the next recording.
RECORDING_MINUTES_RANGE = (1, 30)
RECORDING_MINUTES = 10
# The context size, in tokens, past which Rook queues itself one note with the fact, once until it drops below. It is
# a whole number the owner sets, or off. Off by default: Rook sets no size of its own.
CONTEXT_TRIGGER = "off"
# Rook's voice engines: small is Phonon on this computer, medium is a local/remote Qwen3-TTS server,
# and cloud is an OpenAI-compatible /audio/speech endpoint (OPENAI_API_KEY + optional OPENAI_BASE_URL).
# No default medium server address is shipped in code: configure medium_voice_url in settings.json or ROOK_MEDIUM_VOICE_URL.
VOICE_ENGINES = ("small", "medium", "cloud")
MEDIUM_VOICE_URL = os.environ.get("ROOK_MEDIUM_VOICE_URL", "").strip().rstrip("/")
DEFAULT_CLOUD_VOICE_URL = "https://api.openai.com/v1"
DEFAULT_CLOUD_VOICE_MODEL = "tts-1"
DEFAULT_CLOUD_VOICE = "ash"
CLOUD_VOICE_URL = os.environ.get("OPENAI_BASE_URL", "").strip().rstrip("/") or DEFAULT_CLOUD_VOICE_URL
# The two speech-to-text models a public install offers, by AirType model name. Unset keeps AirType's own choice.
RECOGNISER_MODELS = {"en": "parakeet-unified-en-0.6b-int8", "multi": "parakeet-tdt-0.6b-v3-int8"}
MEDIUM_VOICES = ("sound-engineer", "late-night-architect", "pocket-watch",
                 "concert-hall", "front-page", "copper-kettle", "paper-lantern", "caramel",
                 "lone-star", "soft-synth", "coffee-desk", "sunday-drive")  # The first is the default. The server's /health lists its own.
# Each medium voice's name and a few words on how it sounds. Each turn names the voice in use with these words.
MEDIUM_VOICE_LOOKS = {"late-night-architect": "Late Night Architect - a midnight desk friend a step ahead",
                      "pocket-watch": "Pocket Watch - a kind old professor with all the time in the world",
                      "concert-hall": "Concert Hall - a deep, stately voice that has seen it all",
                      "front-page": "Front Page - a sharp editor who gives you the headline first",
                      "copper-kettle": "Copper Kettle - a raspy, wisecracking friend who tells it straight",
                      "paper-lantern": "Paper Lantern - a light, hushed voice at the end of a long day",
                      "caramel": "Caramel - a warm, easygoing voice, smooth as the name",
                      "lone-star": "Lone Star - a dry, laconic rancher",
                      "soft-synth": "Soft Synth - warm, with the odd systems-check aside",
                      "coffee-desk": "Coffee Desk - an easy, friendly smile across the desk",
                      "sunday-drive": "Sunday Drive - relaxed and conversational, a little lighter",
                      "sound-engineer": "Sound Engineer - smooth and close to the mic"}
# An old medium voice name, and the name the voice goes by now. A saved old name reads as the new one. A retired
# voice reads as the new voice closest to it.
MEDIUM_VOICE_RENAMES = {"southern-ember": "copper-kettle", "velvet-test": "sound-engineer",
                        "quiet-pilot": "pocket-watch", "fireside-alto": "concert-hall", "ember": "copper-kettle",
                        "coastal-calm": "paper-lantern", "wild-card": "concert-hall"}
MACHINES_CONFIG = desk.LazyPath(lambda: CONFIG.with_name("machines.json"))
DEFAULT_THEME_PACK = "devs"
THEMES_DIR = Path(__file__).resolve().parent.parent / "themes"
SETTINGS = ("voice", "voice_engine", "voice_medium", "font", "light_dust", "theme", "stage", "companion_screen", "companion_home", "listen_after", "smart_turn",
            "thread_milestones", "talk_sound", "talk_start_sound", "talk_end_sound", "debug_replay", "flights_view", "flight_titles", "roam_busy_mode", "planet_colors", "icons", "neo_speaking", "koi_speaking", "update_check", "nightly_reflection", "memory", "speak_thoughts",
            "call_hold", "voice_muted", "pair_on_loopback", "tool_checkins", "background_ack", *LIFECYCLE_SETTINGS, "recording_minutes", "context_trigger_tokens", *RANGES, *AGENT_SETTINGS, AGENT_FALLBACKS,
            "owner_name", "owner_pronouns", "talk_keys", "side_chat", "side_keys", "orchestrator", "projects_folder", "screenshots", "assistant_name",
            "recogniser_model", "presence_mode", "quick_key", "media_key",
            "headset_claim", "headset_reply_seconds", "headset_device")
CONFIG_SETTINGS = ("medium_voice_url", "cloud_voice_url", "cloud_voice_model", "cloud_voice", "github_user", "build_threads", "plugins",
                   "realtime_front", "realtime_front_url", "realtime_front_model", "realtime_vision_url",
                   "realtime_audio_input", "realtime_t3_mode",
                   "realtime_compact_tokens", "realtime_first_token_timeout", "realtime_reasoning_budget")
# The text fields a build thread entry may hold when it is an object: its id, and what started it.
BUILD_THREAD_FIELDS = ("thread", "machine", "provider", "model", "effort", "subagents")
KNOWN_SETTINGS_KEYS = frozenset((*SETTINGS, *CONFIG_SETTINGS, "previous"))
DISPLAY_SETTINGS = tuple(POINT_SETTINGS[k][0] if k in POINT_SETTINGS else k for k in SETTINGS)
# The fonts the overlay can show Rook's text in. The overlay owns the file. The first entry is the default.
FONTS = Path(__file__).resolve().with_name("fonts.json")
LIGHT_LOOKS = Path(__file__).resolve().with_name("light_looks.json")
DATA = desk.LazyPath(desk.data_dir)

# Process cache for light_dusts(), keyed by (path, mtime_ns).
_LIGHT_DUSTS_CACHE = None


def is_loopback_host(host):
    """Return True when host is localhost or a loopback IP address."""
    if not isinstance(host, str) or not host.strip():
        return False
    name = host.strip().lower().rstrip(".")
    if name == "localhost" or name.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(name).is_loopback
    except ValueError:
        return False


def valid_medium_voice_url(value):
    """Return normalized http(s) URL with no embedded credentials, '' if empty, or None if invalid."""
    if not isinstance(value, str):
        return None
    url = value.strip().rstrip("/")
    if not url:
        return ""
    if not url.startswith(("http://", "https://")):
        return None
    parsed = urlparse(url)
    try:
        _ = parsed.port
    except ValueError:
        return None
    if not parsed.hostname or parsed.username is not None or parsed.password is not None:
        return None
    return url


def valid_cloud_voice_url(value):
    """Return normalized https:// (or loopback http://) URL with no credentials, '' if empty, or None if invalid."""
    url = valid_medium_voice_url(value)
    if not url:
        return url
    parsed = urlparse(url)
    if parsed.scheme == "http" and not is_loopback_host(parsed.hostname):
        return None
    return url


def parse_chord(raw) -> str | None:
    """Accept only printable ASCII names. The renderer receives one canonical spelling per key."""
    if not isinstance(raw, str) or not raw.isascii() or not raw.isprintable():
        return None
    *prefix, key = (part.strip().lower() for part in raw.split("+"))
    if not prefix and key in ("off", "none"):
        return "off"
    mods = {MODIFIER_NAMES.get(part) for part in prefix}
    if None in mods or len(mods) != len(prefix) or not 1 <= len(mods) <= 3 or mods == {"Shift"} or key not in QUICK_KEYS:
        return None
    return "+".join([name for name in MODIFIERS if name in mods] + [QUICK_KEYS[key]])


def chord_words(chord) -> str:
    if desk.IS_MAC:
        return chord.replace("Meta", "Command").replace("Alt", "Option").replace("Ctrl", "Control")
    return chord.replace("Meta", "Windows" if desk.IS_WINDOWS else "Super")


_TALK_KEYS = {k.casefold(): k for k in TALK_KEY_NAMES}
_TALK_KEYS.update(rightcmd="RightMeta", rightcommand="RightMeta", rightopt="RightAlt",
                  rightoption="RightAlt", rightcontrol="RightCtrl")


def talk_key_name(name):
    """Match a spoken or CLI key name to the key Rook stores."""
    return _TALK_KEYS.get("".join(fold(name).split()))


def valid(data):
    """The allowed settings in data with values Rook can use. Anything else is ignored."""
    found = {}
    for key, value in (data.items() if isinstance(data, dict) else ()):
        if key in ("voice", "voice_medium", "font", "light_dust", "theme") and isinstance(value, str) and value.strip():
            found[key] = MEDIUM_VOICE_RENAMES.get(value.strip(), value.strip()) if key == "voice_medium" else value.strip()
        elif key == "voice_engine" and value in VOICE_ENGINES:
            found[key] = value
        elif key == "stage" and isinstance(value, str) and value.strip().lower() in STAGES:
            found[key] = value.strip().lower()
        elif key == "presence_mode" and isinstance(value, str) and value.strip().lower() in PRESENCE_MODES:
            found[key] = value.strip().lower()
        elif key == "quick_key" and (chord := parse_chord(value)):
            found[key] = chord
        elif key in ("companion_screen", "companion_home") and isinstance(value, str) and value.strip():
            found[key] = "off" if value.strip().lower() == "off" else " ".join(value.split())
        elif key == "listen_after" and isinstance(value, str) and value.strip().lower() in LISTEN_AFTERS:
            found[key] = value.strip().lower()
        elif key == "smart_turn" and isinstance(value, str) and value.strip().lower() in SMART_TURNS:
            found[key] = value.strip().lower()
        elif key == "call_hold" and isinstance(value, str) and value.strip().lower() in CALL_HOLD_MODES:
            found[key] = value.strip().lower()
        elif key == "voice_muted" and isinstance(value, str) and value.strip().lower() in VOICE_MUTED_MODES:
            found[key] = value.strip().lower()
        elif key == "media_key" and isinstance(value, str) and value.strip().lower() in MEDIA_KEY_MODES:
            found[key] = value.strip().lower()
        elif key == "pair_on_loopback" and isinstance(value, str) and value.strip().lower() in PAIR_ON_LOOPBACK_MODES:
            found[key] = value.strip().lower()
        elif key == "thread_milestones" and isinstance(value, str) and value.strip().lower() in THREAD_MILESTONES_MODES:
            found[key] = value.strip().lower()
        elif key == "talk_sound" and isinstance(value, str) and value.strip().lower() in TALK_SOUND_MODES:
            found[key] = value.strip().lower()
        elif key in ("talk_start_sound", "talk_end_sound") and isinstance(value, str) \
                and value.strip().lower() in TALK_SOUNDS[key.split("_")[1]]:
            found[key] = value.strip().lower()
        elif key == "debug_replay" and isinstance(value, str) and value.strip().lower() in DEBUG_REPLAY_MODES:
            found[key] = value.strip().lower()
        elif key == "flights_view" and isinstance(value, str) and value.strip().lower() in FLIGHTS_VIEW_MODES:
            found[key] = value.strip().lower()
        elif key == "flight_titles" and isinstance(value, str) and value.strip().lower() in FLIGHT_TITLES_MODES:
            found[key] = value.strip().lower()
        elif key == "roam_busy_mode" and isinstance(value, str) and value.strip().lower() in ROAM_BUSY_MODES:
            found[key] = value.strip().lower()
        elif key == "headset_claim" and isinstance(value, str) and value.strip().lower() in HEADSET_CLAIM_MODES:
            found[key] = value.strip().lower()
        elif (key == "headset_reply_seconds" and isinstance(value, int) and not isinstance(value, bool)
              and HEADSET_REPLY_SECONDS_RANGE[0] <= value <= HEADSET_REPLY_SECONDS_RANGE[1]):
            found[key] = value
        elif key == "headset_device" and isinstance(value, str) and "\n" not in value and "\r" not in value:
            cleaned = value.strip()
            if len(cleaned) <= 120:
                found[key] = HEADSET_DEVICE if (not cleaned or cleaned.casefold() == HEADSET_DEVICE) else cleaned
        elif key == "planet_colors" and isinstance(value, str) and value.strip().lower() in PLANET_COLORS_MODES:
            found[key] = value.strip().lower()
        elif key == "neo_speaking" and isinstance(value, str) and value.strip().lower() in (*ICON_MODES,
                                                                                            *NEO_SPEAKING_FORMS):
            found[key] = value.strip().lower()
        elif key == "koi_speaking" and isinstance(value, str) and value.strip().lower() in KOI_SPEAKING_CHOICES:
            found[key] = value.strip().lower()
        elif key == "icons" and isinstance(value, dict):
            offered = icon_choices()
            found[key] = {theme: kept for theme, picks in value.items() if isinstance(picks, dict) and (kept := {
                category: choice.strip().lower() for category, choice in picks.items() if isinstance(choice, str)
                and category in offered.get(theme, {})
                and choice.strip().lower() in (*ICON_MODES, *offered[theme][category])})}
        elif key == "update_check" and isinstance(value, str) and value.strip().lower() in ("on", "off"):
            found[key] = value.strip().lower()
        elif key == "nightly_reflection" and isinstance(value, str) and value.strip().lower() in NIGHTLY_REFLECTION_MODES:
            found[key] = value.strip().lower()
        elif key == "memory" and isinstance(value, str) and value.strip().lower() in MEMORY_MODES:
            found[key] = value.strip().lower()
        elif key == "speak_thoughts" and isinstance(value, str) and value.strip().lower() in SPEAK_THOUGHTS_MODES:
            found[key] = value.strip().lower()
        elif key == "tool_checkins" and isinstance(value, str) and value.strip().lower() in TOOL_CHECKINS_MODES:
            found[key] = value.strip().lower()
        elif key == "background_ack" and isinstance(value, str) and (cleaned := " ".join(value.split())):
            found[key] = BACKGROUND_ACK if cleaned.lower() == BACKGROUND_ACK else cleaned
        elif key in LIFECYCLE_SETTINGS and isinstance(value, str) and value.strip().lower() in LIFECYCLE_SETTINGS[key]:
            found[key] = value.strip().lower()
        elif (key == "recording_minutes" and isinstance(value, int) and not isinstance(value, bool)
              and RECORDING_MINUTES_RANGE[0] <= value <= RECORDING_MINUTES_RANGE[1]):
            found[key] = value
        elif key == "context_trigger_tokens" and (value == "off" or isinstance(value, int)
                                                  and not isinstance(value, bool) and value > 0):
            found[key] = value
        elif (key in RANGES and isinstance(value, (int, float)) and not isinstance(value, bool)
              and RANGES[key][0] <= value <= RANGES[key][1]):
            found[key] = float(value)
        elif isinstance(value, str) and (key == "agent" and value in AGENTS or key == "agent_effort" and value in EFFORTS
                                         or key == "permission_mode" and value in PERMISSION_MODES
                                         or key == "owner_pronouns" and value in OWNER_PRONOUNS):
            found[key] = value
        elif key in ("owner_name", "assistant_name") and isinstance(value, str) and re.fullmatch(OWNER_NAME_RULE, value.strip()):
            found[key] = value.strip()
        elif key == AGENT_FALLBACKS:
            fallbacks = valid_agent_fallbacks(value)
            if fallbacks is not None:
                found[key] = fallbacks
        elif key in ("talk_keys", "side_keys") and isinstance(value, list) and all(isinstance(k, str) for k in value):
            keys = [talk_key_name(k) for k in value]
            if None not in keys:
                found[key] = list(dict.fromkeys(keys))
        elif key == "side_chat" and isinstance(value, str) and value.strip().lower() in SIDE_CHAT_MODES:
            found[key] = value.strip().lower()
        elif (key == "orchestrator" and value in ORCHESTRATORS or key == "screenshots" and value in SCREENSHOTS
              or key == "recogniser_model" and value in RECOGNISER_MODELS):
            found[key] = value
        elif key == "projects_folder" and isinstance(value, str) and os.path.isabs(value) and "\n" not in value:
            found[key] = os.path.normpath(value)
        elif key == "agent_model" and valid_agent_model(
                data.get("agent") if isinstance(data.get("agent"), str) and data.get("agent") in AGENTS else "claude",
                value):
            found[key] = value  # A model of the chosen agent only.
        elif key == "medium_voice_url" and isinstance(value, str):
            url = valid_medium_voice_url(value)
            if url is not None:
                found[key] = url
        elif key == "cloud_voice_url" and isinstance(value, str):
            url = valid_cloud_voice_url(value)
            if url is not None:
                found[key] = url
        elif key in ("realtime_front", "realtime_audio_input") and isinstance(value, str) and value.strip().lower() in ("on", "off"):
            found[key] = value.strip().lower()
        elif key == "realtime_compact_tokens" and type(value) is int and 16000 <= value <= 240000:
            found[key] = value
        elif key == "realtime_first_token_timeout" and type(value) in (int, float) and 0.5 <= value <= 30:
            found[key] = value
        elif key == "realtime_reasoning_budget" and type(value) is int and (value in (-1, 0) or 64 <= value <= 4096):
            found[key] = value
        elif key == "realtime_t3_mode" and isinstance(value, str) and value.strip().lower() in ("single_thread", "full"):
            found[key] = value.strip().lower()
        elif key in ("cloud_voice_model", "cloud_voice", "realtime_front_url", "realtime_front_model", "realtime_vision_url") and isinstance(value, str):
            cleaned = value.strip()
            if "\n" not in cleaned and "\r" not in cleaned:
                found[key] = cleaned
        elif key == "build_threads" and isinstance(value, dict):
            # Each name maps to a thread id, or to an object that holds the id as "thread", with what started it.
            threads = {}
            for k, v in value.items():
                if not (isinstance(k, str) and re.fullmatch(r"[a-z0-9_-]+", k.strip().lower())):
                    continue
                if isinstance(v, str) and v.strip():
                    threads[k.strip().lower()] = v.strip()
                elif isinstance(v, dict) and isinstance(v.get("thread"), str) and v["thread"].strip():
                    threads[k.strip().lower()] = {f: v[f].strip() for f in BUILD_THREAD_FIELDS
                                                  if isinstance(v.get(f), str) and v[f].strip()}
            found[key] = threads
        elif key == "plugins" and isinstance(value, dict):
            import plugin_loader  # Here: native relay commands never load it unless the file holds plugins.
            found[key] = plugin_loader.valid_settings(value)  # {plugin id: true or false}.
        elif key == "github_user" and isinstance(value, str):
            login = value.strip()
            if not login or re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})", login):
                found[key] = login
    return found


def points_to_engine(key, points):
    """Convert integer points on the 0 to 100 scale to the engine value stored in settings.json."""
    if key == "voice_pace":
        return round((50 - points) / 100, 2)
    if key == "voice_volume":
        return round(points * 0.015, 3)
    if key == "voice_temperature":
        return round(points / 100, 2)
    raise KeyError(key)


def engine_to_points(key, value):
    """Convert an engine value from settings.json or a running Rook to integer points."""
    if key == "voice_pace":
        return round(50 - 100 * value)
    if key == "voice_volume":
        return round(value / 0.015)
    if key == "voice_temperature":
        return round(value * 100)
    raise KeyError(key)


def invalid_keys(data):
    """Return sorted names of known settings keys in data whose values are invalid."""
    if not isinstance(data, dict):
        return []
    good = valid(data)
    bad = []
    for key, value in data.items():
        if key == "previous":
            if not isinstance(value, dict):
                bad.append("previous")
            else:
                prev_good = valid(value)
                for pk, pv in value.items():
                    if pk in KNOWN_SETTINGS_KEYS and pk != "previous":
                        if pk not in prev_good or (pk in ("build_threads", "plugins") and isinstance(pv, dict) and len(prev_good[pk]) != len(pv)):
                            bad.append(f"previous.{pk}")
                        elif pk == "icons" and prev_good[pk] != pv:
                            bad.append(f"previous.{pk}")
        elif key in KNOWN_SETTINGS_KEYS:
            if key not in good:
                bad.append(key)
            elif key in ("build_threads", "plugins") and isinstance(value, dict) and len(good[key]) != len(value):
                bad.append(key)
            elif key == "icons" and good[key] != value:
                bad.append(key)
    return sorted(set(bad))


def _read_settings_raw():
    """Return (raw dict, file mode or None) from CONFIG. Missing file gives ({}, None).
    An unreadable file, invalid JSON, or non-object raises OSError or ValueError."""
    try:
        st = CONFIG.stat()
        text = CONFIG.read_text(encoding="utf-8")  # As recall.py and plugin_loader.py read it.
    except FileNotFoundError:
        return {}, None
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError(f"{CONFIG} must contain a JSON object.")
    return data, stat.S_IMODE(st.st_mode)


def read_settings(strict=False):
    """Return (settings, previous values) from the settings file.
    With strict=False, a missing or broken file gives ({}, {}).
    With strict=True, a missing file gives ({}, {}), while an unreadable file, invalid JSON, or non-object raises.
    Invalid values for individual known keys are omitted from the returned dicts rather than blocking reads."""
    try:
        data, _ = _read_settings_raw()
    except (OSError, ValueError):
        if strict:
            raise
        return {}, {}
    return valid(data), valid(data.get("previous"))


def atomic_write_text(path, text, mode=0o600):
    """Atomically write text to path via a unique sibling temp file, preserving mode.
    When path is a symlink, writes through to its target so the symlink stays intact.
    Refuses to replace an existing target that is not writable (for example mode 0444)."""
    if desk.IS_WINDOWS:
        desk.reject_reparse(path)
    target = path.resolve() if path.is_symlink() else path
    if target.exists():
        st = target.stat()
        if not (st.st_mode & 0o222):
            raise PermissionError(f"{path} is read-only (mode {oct(stat.S_IMODE(st.st_mode))}); refusing to overwrite it.")
        if not os.access(target, os.W_OK):
            raise PermissionError(f"{path} is not writable by this user; refusing to overwrite it.")
    existed = target.parent.exists()
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not existed:
        target.parent.chmod(0o700)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=target.parent)
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w") as out:
            desk.fchmod(out.fileno(), mode)
            out.write(text)
            out.flush()
            os.fsync(out.fileno())
        os.replace(tmp, target)
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise


@contextmanager
def _settings_lock():
    target = CONFIG.resolve()
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = desk.open_file(target.with_name(f"{target.name}.lock"), os.O_CREAT | os.O_RDWR, 0o600)
    with os.fdopen(fd, "r+b") as lock:
        desk.lock_file(lock)
        try:
            yield
        finally:
            desk.unlock_file(lock)


def update_settings(change, *, updated):
    """Apply a settings edit to the latest values under the same lock as other writers."""
    with _settings_lock():
        existing, mode = _read_settings_raw()
        saved, previous = change(valid(existing), valid(existing.get("previous")))
        return _write_settings(saved, previous, existing, mode, updated=updated)


def write_settings(settings, previous, *, updated=None, removed=(), updated_build_threads=None):
    """Replace the settings file atomically, keeping symlink, file mode, unknown keys, and any
    pre-existing invalid values for keys not being updated.
    Refuses to overwrite when the existing file cannot be read/parsed, when the target is not writable,
    or when any key being written carries an invalid value.
    Return a sorted list of pre-existing invalid key names that were left alone."""
    with _settings_lock():
        existing, mode = _read_settings_raw()
        return _write_settings(settings, previous, existing, mode, updated=updated, removed=removed,
                               updated_build_threads=updated_build_threads)


def _write_settings(settings, previous, existing, existing_mode, *, updated=None, removed=(), updated_build_threads=None):
    bad_out = invalid_keys({**settings, "previous": previous})
    if bad_out:
        raise ValueError(f"Invalid value for {', '.join(bad_out)}.")
    existing_bad = set(invalid_keys(existing))
    removed_set = set(removed)
    if updated is None:
        prev_valid = valid(existing)
        updated_set = {k for k, v in settings.items() if k not in prev_valid or prev_valid[k] != v}
    else:
        updated_set = set(updated)
        changed = updated_set | removed_set
        settings = {**{k: v for k, v in valid(existing).items() if k not in changed},
                    **{k: v for k, v in settings.items() if k in updated_set}}
        previous = {**valid(existing.get("previous")), **{k: v for k, v in previous.items() if k in changed}}
    mode = existing_mode if existing_mode is not None else 0o600
    unknown = {k: v for k, v in existing.items() if k not in KNOWN_SETTINGS_KEYS}
    payload = {**unknown, **settings}
    left_alone = []
    for key in sorted(existing_bad):
        if key == "previous" or key.startswith("previous."):
            continue
        if key == "build_threads" and updated_build_threads is not None and isinstance(existing.get("build_threads"), dict):
            # Preserve any other invalid entries in build_threads while updating/repairing the named key(s).
            merged_bt = dict(payload.get("build_threads") or {})
            valid_bt = valid({"build_threads": existing["build_threads"]}).get("build_threads", {})
            for bk, bv in existing["build_threads"].items():
                bk_norm = bk.strip().lower() if isinstance(bk, str) else None
                if bk_norm in updated_build_threads:
                    continue
                if bk_norm not in valid_bt or valid_bt.get(bk_norm) != (bv.strip() if isinstance(bv, str) else None):
                    merged_bt[bk] = bv
                    left_alone.append(f"build_threads.{bk}")
            if merged_bt:
                payload["build_threads"] = merged_bt
            continue
        if key not in updated_set and key not in removed_set and key in existing:
            payload[key] = existing[key]
            left_alone.append(key)
    if "previous" in existing and not isinstance(existing["previous"], dict):
        payload["previous"] = existing["previous"]
        left_alone.append("previous")
    else:
        merged_prev = dict(previous)
        existing_prev = existing.get("previous") if isinstance(existing.get("previous"), dict) else {}
        for pk, pv in existing_prev.items():
            if pk not in KNOWN_SETTINGS_KEYS:
                merged_prev.setdefault(pk, pv)
            elif f"previous.{pk}" in existing_bad and pk not in merged_prev:
                merged_prev[pk] = pv
                left_alone.append(f"previous.{pk}")
        payload["previous"] = merged_prev
    atomic_write_text(CONFIG, json.dumps(payload, indent=2) + "\n", mode=mode)
    return sorted(set(left_alone))


def voice_python(data_dir=None):
    """Return the small-voice (Phonon) Python executable: Rook's data folder first, WoWFriend's second, or None."""
    base = DATA if data_dir is None else Path(data_dir)
    # Keep the legacy wowfriend fallback: the owner's machine still holds its Phonon runtime there.
    for rel in ("rook/voice-phonon", "wowfriend/voice-phonon"):
        candidate = desk.venv_python(base / rel)
        if candidate.exists():
            return candidate
    return None


def voices():
    """Return the English voices of the installed Phonon catalogue, or an error. Rook's speech model is
    English, so the other languages' voices are left out."""
    python = voice_python()
    if python is None:
        return None, f"Could not read the voice catalogue: no local Phonon voice runtime under {DATA / 'rook/voice-phonon'}."
    try:
        listed = subprocess.run([str(python), "-c", "import json, ptts; print(json.dumps(ptts.catalog_voices()))"],
                                capture_output=True, text=True, timeout=120, **desk.subprocess_kwargs())
        catalogue = json.loads(listed.stdout)
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        return None, f"Could not read the voice catalogue: {error}"
    return [voice for voice in catalogue if voice.get("language") == "en"], None


def fonts():
    """Return the overlay's fonts from fonts.json, each with a name and a description. A missing or broken
    file gives none, and then Rook keeps its usual look."""
    try:
        data = json.loads(FONTS.read_text())
    except (OSError, ValueError):
        return []
    return [entry for entry in data if isinstance(entry, dict) and isinstance(entry.get("name"), str)
            and entry["name"].strip()] if isinstance(data, list) else []


def font_in_force(saved):
    """Return (font name, source): the saved font while fonts.json still has it, else the default, the first
    entry. With no fonts.json, the name is None and the overlay keeps its usual look."""
    names = [entry["name"] for entry in fonts()]
    if saved.get("font") in names:
        return saved["font"], "settings file"
    return (names[0] if names else None), "default"


def light_dusts():
    """Return the overlay's light dust names, descriptions and default without loading GTK."""
    global _LIGHT_DUSTS_CACHE
    try:
        cache_key = (LIGHT_LOOKS, LIGHT_LOOKS.stat().st_mtime_ns)
    except OSError:
        return [], None
    if _LIGHT_DUSTS_CACHE is not None and _LIGHT_DUSTS_CACHE[0] == cache_key:
        looks, default = _LIGHT_DUSTS_CACHE[1]
        return [dict(look) for look in looks], default
    try:
        with LIGHT_LOOKS.open() as source:
            data = json.load(source)
        looks = [{"name": name, "description": text} for name, text in data["looks"].items()]
        default = data["default"]
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return [], None
    _LIGHT_DUSTS_CACHE = (cache_key, (looks, default))
    return [dict(look) for look in looks], default


def light_dust_in_force(saved):
    """Return (look name, source): the saved look while the overlay still has it, else the overlay's default."""
    looks, default = light_dusts()
    names = [look["name"] for look in looks]
    if saved.get("light_dust") in names:
        return saved["light_dust"], "settings file"
    return (default if default in names else None), "default"


def user_themes_dir():
    """Return the owner's own themes folder ($XDG_CONFIG_HOME/rook/themes, default ~/.config/rook/themes)."""
    cfg = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    return cfg / "rook" / "themes"


def theme_packs():
    """Return installed presence theme packs from themes/ and ~/.config/rook/themes/ without importing GTK."""
    seen = {}
    for root in (THEMES_DIR, user_themes_dir()):
        if not root.is_dir():
            continue
        for entry in sorted(root.iterdir()):
            if entry.name in seen:
                continue
            manifest = entry / "manifest.json"
            if not manifest.is_file():
                continue
            try:
                data = json.loads(manifest.read_text())
            except (OSError, ValueError):
                continue
            if isinstance(data, dict) and data.get("kind", "points") == "points":
                choices = data.get("choices")
                valid_choices = isinstance(choices, dict) and all(
                    isinstance(names, list) and len(names) > 1
                    and all(isinstance(name, str) and name and name not in ("default", *ICON_MODES) for name in names)
                    and len(set(names)) == len(names) for names in choices.values())
                seen[entry.name] = {
                    "name": entry.name,
                    "title": str(data.get("title") or entry.name),
                    "description": str(data.get("description") or f"{data.get('kind', 'points')} theme pack"),
                    "kind": str(data.get("kind") or "points"),
                    "choices": choices if valid_choices else {},
                }
    return [seen[k] for k in sorted(seen)]


def icon_choices():
    """Return {theme: {category: [variants]}} for each installed theme whose manifest offers icon choices."""
    return {pack["name"]: pack["choices"] for pack in theme_packs() if pack["choices"]}


def icon_name(said, names):
    """Return the one name in names that said means, else None. said may be the name, a spoken alias, one of its
    words, or its start, such as "ink" for floating-ink or "halo" for halos."""
    said = fold(said).replace(" ", "-").replace("_", "-")
    said = ICON_ALIASES.get(said, said)
    if said in names:
        return said
    near = [name for name in names if name.startswith(said) or said in name.split("-")]
    return near[0] if said and len(near) == 1 else None


def icons_in_force(saved):
    """Return ({theme: {category: choice}}, source). An icons entry wins over a saved neo_speaking or koi_speaking."""
    merged = {}
    for key, (theme, category) in ICON_SHORTCUTS.items():
        if saved.get(key):
            merged.setdefault(theme, {})[category] = saved[key]
    for theme, picks in (saved.get("icons") or {}).items():
        merged.setdefault(theme, {}).update(picks)
    return merged, ("settings file" if merged else "default")


def theme_pack_in_force(saved, packs=None):
    """Return (pack name, source): the saved theme pack while installed, else DEFAULT_THEME_PACK."""
    names = [pack["name"] for pack in (theme_packs() if packs is None else packs)]
    if saved.get("theme") in names:
        return saved["theme"], "settings file"
    return (DEFAULT_THEME_PACK if DEFAULT_THEME_PACK in names else (names[0] if names else DEFAULT_THEME_PACK)), "default"


def save_theme(theme, packs=None):
    def change(saved, previous):
        old = theme_pack_in_force(saved, packs)[0]
        if old != theme:
            previous["theme"] = old
        return {**saved, "theme": theme}, previous

    return update_settings(change, updated={"theme"})


def save_planet_colors(enabled):
    mode = "on" if enabled else "off"

    def change(saved, previous):
        old = planet_colors_in_force(saved)[0]
        if old != mode:
            previous["planet_colors"] = old
        return {**saved, "planet_colors": mode}, previous

    return update_settings(change, updated={"planet_colors"})


def restore_setting(key, value, old_text, old_mode):
    """Undo a refused change if the file still holds that value, preserving other edits."""
    with _settings_lock():
        current, mode = _read_settings_raw()
        if current.get(key) != value:
            return
        old = json.loads(old_text) if old_text is not None else {}
        if key in old:
            current[key] = old[key]
        else:
            current.pop(key, None)
        if isinstance(current.get("previous"), dict):
            prior = old.get("previous")
            if isinstance(prior, dict) and key in prior:
                current["previous"][key] = prior[key]
            else:
                current["previous"].pop(key, None)
            if not current["previous"] and "previous" not in old:
                current.pop("previous")
        if current == old and old_text is None:
            CONFIG.unlink(missing_ok=True)
        else:
            atomic_write_text(CONFIG, old_text if current == old else json.dumps(current, indent=2) + "\n",
                              mode=old_mode if current == old else mode)


def save_icon(theme, category, choice, *, remember_shortcut=False):
    """Save one choice and remove its legacy shortcut. Default restores the theme's own icon."""
    shortcut = next((key for key, pair in ICON_SHORTCUTS.items() if pair == (theme, category)), None)

    def change(saved, previous):
        icons = {name: dict(picks) for name, picks in (saved.get("icons") or {}).items()}
        current = icons_in_force(saved)[0].get(theme, {}).get(category, "default")
        if current == choice and shortcut not in saved and not remember_shortcut:
            return saved, previous
        previous["icons"] = saved.get("icons") or {}
        if shortcut and (remember_shortcut or shortcut in saved):
            reader = neo_speaking_in_force if shortcut == "neo_speaking" else koi_speaking_in_force
            previous[shortcut] = reader(saved)[0]
        if choice == "default":
            icons.get(theme, {}).pop(category, None)
        else:
            icons.setdefault(theme, {})[category] = choice
        saved.pop(shortcut, None)
        saved.pop("icons", None)
        if icons := {name: picks for name, picks in icons.items() if picks}:
            saved["icons"] = icons
        return saved, previous

    return update_settings(change, updated={"icons", shortcut} - {None})


def stage_in_force(saved):
    """Return (stage, source): "on" or "off" while saved, else the default."""
    if saved.get("stage") in STAGES:
        return saved["stage"], "settings file"
    return STAGE, "default"


def presence_mode_in_force(saved) -> tuple[str, str]:
    if mode := valid({"presence_mode": saved.get("presence_mode")}).get("presence_mode"):
        return mode, "settings file"
    return PRESENCE_MODE, "default"


def quick_key_in_force(saved) -> tuple[str, str]:
    if chord := parse_chord(saved.get("quick_key")):
        return chord, "settings file"
    return DEFAULT_QUICK_KEY, "default"


def companion_screen_in_force(saved):
    """Return (companion_screen, source): the saved monitor, or "off", while valid, else the default, off."""
    if "companion_screen" in (found := valid({"companion_screen": saved.get("companion_screen")})):
        return found["companion_screen"], "settings file"
    return COMPANION_SCREEN, "default"


def companion_home_in_force(saved):
    """Return (companion_home, source): the remembered drag-to-companion monitor, or "off", else the default, off."""
    if "companion_home" in (found := valid({"companion_home": saved.get("companion_home")})):
        return found["companion_home"], "settings file"
    return COMPANION_SCREEN, "default"


def medium_voice_url(saved=None):
    """Return the configured medium voice server URL, or '' when none is configured."""
    env_url = os.environ.get("ROOK_MEDIUM_VOICE_URL")
    if env_url is not None:
        return env_url.strip().rstrip("/")
    if MEDIUM_VOICE_URL:
        return MEDIUM_VOICE_URL
    if saved is None:
        saved, _ = read_settings()
    return (saved.get("medium_voice_url") or "").strip().rstrip("/")


def cloud_voice_url(saved=None):
    """Return the configured cloud voice base URL (settings.json, OPENAI_BASE_URL, or OpenAI default)."""
    if saved is None:
        saved, _ = read_settings()
    saved_url = (saved.get("cloud_voice_url") or "").strip().rstrip("/")
    if saved_url:
        return saved_url
    env_url = (os.environ.get("OPENAI_BASE_URL") or "").strip().rstrip("/")
    if env_url:
        return env_url
    return DEFAULT_CLOUD_VOICE_URL


def build_threads(saved=None):
    """Return configured build thread IDs by short name from settings.json, or {} when none are configured. An entry
    stored as an object (from onboarding) gives its "thread"; build_thread_details() gives the whole object."""
    threads = build_thread_details(saved)
    return {name: entry["thread"] if isinstance(entry, dict) else entry for name, entry in threads.items()}


def build_thread_details(saved=None):
    """Return each configured build thread by short name: a thread id, or an object with "thread" and BUILD_THREAD_FIELDS."""
    if saved is None:
        saved, _ = read_settings()
    threads = saved.get("build_threads")
    return dict(threads) if isinstance(threads, dict) else {}


def medium_voice(path, timeout=3):
    """GET /health, or POST /load or /unload, on the medium voice server. Return its JSON, or None when it fails."""
    base = medium_voice_url()
    if not base:
        return None
    import urllib.request  # Here, not at the top: it costs every process that imports settings about 10 ms.
    request = urllib.request.Request(base + path, data=None if path == "/health" else b"")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as answer:
            data = json.loads(answer.read() or b"{}")
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def listen_after_in_force(saved):
    """Return (listen_after mode, source): the saved mode while valid, else the default."""
    if saved.get("listen_after") in LISTEN_AFTERS:
        return saved["listen_after"], "settings file"
    return LISTEN_AFTER, "default"


def smart_turn_in_force(saved):
    """Return (smart_turn mode, source): the saved mode while valid, else the default."""
    if saved.get("smart_turn") in SMART_TURNS:
        return saved["smart_turn"], "settings file"
    return SMART_TURN, "default"


def call_hold_in_force(saved) -> tuple[str, str]:
    if saved.get("call_hold") in CALL_HOLD_MODES:
        return saved["call_hold"], "settings file"
    return CALL_HOLD, "default"


def voice_muted_in_force(saved) -> tuple[str, str]:
    if saved.get("voice_muted") in VOICE_MUTED_MODES:
        return saved["voice_muted"], "settings file"
    return VOICE_MUTED, "default"


def media_key_in_force(saved) -> tuple[str, str]:
    if saved.get("media_key") in MEDIA_KEY_MODES:
        return saved["media_key"], "settings file"
    return MEDIA_KEY, "default"


def debug_replay_in_force(saved):
    """Return (debug_replay mode, source): the saved mode while valid, else the default (off)."""
    if saved.get("debug_replay") in DEBUG_REPLAY_MODES:
        return saved["debug_replay"], "settings file"
    return DEBUG_REPLAY, "default"


def flights_view_in_force(saved):
    """Return (flights_view mode, source): the saved mode while valid, else the default (hover)."""
    if saved.get("flights_view") in FLIGHTS_VIEW_MODES:
        return saved["flights_view"], "settings file"
    return FLIGHTS_VIEW, "default"


def flight_titles_in_force(saved):
    """Return (flight_titles mode, source): the saved mode while valid, else the default (always)."""
    if saved.get("flight_titles") in FLIGHT_TITLES_MODES:
        return saved["flight_titles"], "settings file"
    return FLIGHT_TITLES, "default"


def roam_busy_mode_in_force(saved):
    if saved.get("roam_busy_mode") in ROAM_BUSY_MODES:
        return saved["roam_busy_mode"], "settings file"
    return ROAM_BUSY_MODE, "default"


def headset_claim_in_force(saved):
    """Return (headset_claim mode, source): the saved mode while valid, else the default (reply)."""
    if saved.get("headset_claim") in HEADSET_CLAIM_MODES:
        return saved["headset_claim"], "settings file"
    return HEADSET_CLAIM, "default"


def headset_reply_seconds_in_force(saved):
    """Return (headset_reply_seconds, source): the saved integer while valid, else the default (120)."""
    value = saved.get("headset_reply_seconds")
    if (isinstance(value, int) and not isinstance(value, bool)
            and HEADSET_REPLY_SECONDS_RANGE[0] <= value <= HEADSET_REPLY_SECONDS_RANGE[1]):
        return value, "settings file"
    return HEADSET_REPLY_SECONDS, "default"


def headset_device_in_force(saved):
    """Return (headset_device, source): the saved device preference while valid, else the default (auto)."""
    if "headset_device" in (found := valid({"headset_device": saved.get("headset_device")})):
        return found["headset_device"], "settings file"
    return HEADSET_DEVICE, "default"


def planet_colors_in_force(saved):
    """Return the saved planet colours mode and its source. The default is off."""
    if saved.get("planet_colors") in PLANET_COLORS_MODES:
        return saved["planet_colors"], "settings file"
    return PLANET_COLORS, "default"


def neo_speaking_in_force(saved):
    """Return Neo's Speaking choice in icons and its source. The default is crown."""
    if choice := icons_in_force(saved)[0].get("neo", {}).get("speaking"):
        return choice, "settings file"
    return NEO_SPEAKING, "default"


def koi_speaking_in_force(saved):
    """Return Koi Pond's Speaking choice in icons and its source. The default is rotate."""
    if choice := icons_in_force(saved)[0].get("koi-pond", {}).get("speaking"):
        return choice, "settings file"
    return KOI_SPEAKING, "default"


def thread_milestones_in_force(saved):
    """Return (thread_milestones mode, source): the saved mode while valid, else the default (off)."""
    if saved.get("thread_milestones") in THREAD_MILESTONES_MODES:
        return saved["thread_milestones"], "settings file"
    return THREAD_MILESTONES, "default"


def talk_sound_in_force(saved):
    """Return (talk_sound mode, source): the saved mode while valid, else the default (off)."""
    if saved.get("talk_sound") in TALK_SOUND_MODES:
        return saved["talk_sound"], "settings file"
    return TALK_SOUND, "default"


def talk_cue_in_force(saved, kind):
    """Return (the talk_<kind>_sound name, source) for kind start or end: the saved name while valid, else the default,
    the first in TALK_SOUNDS."""
    if saved.get(f"talk_{kind}_sound") in TALK_SOUNDS[kind]:
        return saved[f"talk_{kind}_sound"], "settings file"
    return next(iter(TALK_SOUNDS[kind])), "default"


def nightly_reflection_in_force(saved):
    """Return (nightly_reflection mode, source): the saved mode while valid, else the default (on)."""
    if saved.get("nightly_reflection") in NIGHTLY_REFLECTION_MODES:
        return saved["nightly_reflection"], "settings file"
    return NIGHTLY_REFLECTION, "default"


def memory_in_force(saved):
    """Return (memory mode, source): the saved mode while valid, else the default (on)."""
    if saved.get("memory") in MEMORY_MODES:
        return saved["memory"], "settings file"
    return MEMORY, "default"


def side_chat_in_force(saved):
    """Return (side_chat mode, source): the saved mode while valid, else the default (off)."""
    if saved.get("side_chat") in SIDE_CHAT_MODES:
        return saved["side_chat"], "settings file"
    return SIDE_CHAT, "default"


def pair_on_loopback_in_force(saved):
    """Return (pair_on_loopback mode, source): the saved mode while valid, else the default (off)."""
    if saved.get("pair_on_loopback") in PAIR_ON_LOOPBACK_MODES:
        return saved["pair_on_loopback"], "settings file"
    return PAIR_ON_LOOPBACK, "default"


def side_keys_in_force(saved):
    """Return (side key names, source): the saved list while valid, else none. A side key works as a talk key, and
    its words go to a side question while a turn runs. A key that is also a talk key stays a talk key."""
    if "side_keys" in (found := valid({"side_keys": saved.get("side_keys")})):
        return found["side_keys"], "settings file"
    return [], "default"


def speak_thoughts_in_force(saved):
    """Return (speak_thoughts mode, source): the saved mode while valid, else the default (off)."""
    if saved.get("speak_thoughts") in SPEAK_THOUGHTS_MODES:
        return saved["speak_thoughts"], "settings file"
    return SPEAK_THOUGHTS, "default"


def tool_checkins_in_force(saved):
    """Return (tool_checkins mode, source): the saved mode while valid, else the default (on)."""
    if saved.get("tool_checkins") in TOOL_CHECKINS_MODES:
        return saved["tool_checkins"], "settings file"
    return TOOL_CHECKINS, "default"


def background_ack_in_force(saved):
    """Return (value, source): the saved custom quiet/background acknowledgment phrase or style rule, else default."""
    raw = saved.get("background_ack")
    if isinstance(raw, str) and (cleaned := " ".join(raw.split())) and cleaned.lower() != BACKGROUND_ACK:
        return cleaned, "settings file"
    return BACKGROUND_ACK, "default"


def lifecycle_in_force(saved, key):
    """Return (mode, source) for a LIFECYCLE_SETTINGS key: the saved mode while valid, else its default."""
    if saved.get(key) in LIFECYCLE_SETTINGS[key]:
        return saved[key], "settings file"
    return LIFECYCLE_SETTINGS[key][0], "default"


def smart_turn_threshold_in_force(saved):
    """Return (smart_turn_threshold, source): the saved threshold while valid, else the default."""
    value = saved.get("smart_turn_threshold")
    low, high = RANGES["smart_turn_threshold"]
    if isinstance(value, (int, float)) and not isinstance(value, bool) and low <= value <= high:
        return float(value), "settings file"
    return SMART_TURN_THRESHOLD, "default"


def recording_minutes_in_force(saved):
    """Return (recording_minutes, source): the saved whole number while valid, else the default."""
    value = saved.get("recording_minutes")
    if isinstance(value, int) and not isinstance(value, bool) and RECORDING_MINUTES_RANGE[0] <= value <= RECORDING_MINUTES_RANGE[1]:
        return value, "settings file"
    return RECORDING_MINUTES, "default"


def context_trigger_in_force(saved):
    """The context size the owner set as a trigger, in tokens, or None when none is set."""
    value = valid({"context_trigger_tokens": saved.get("context_trigger_tokens")}).get("context_trigger_tokens")
    return value if isinstance(value, int) else None


def permission_mode_in_force(saved):
    """Return (permission_mode, source): the saved mode while valid, else the default, full."""
    if saved.get("permission_mode") in PERMISSION_MODES:
        return saved["permission_mode"], "settings file"
    return PERMISSION_MODE, "default"


def owner_name(saved=None):
    """The word Rook calls its owner by: the saved owner_name, else PERSON."""
    if saved is None:
        return owner_values()[0]
    return valid({"owner_name": saved.get("owner_name")}).get("owner_name", PERSON)


def owner_pronouns(saved=None):
    """The pronouns Rook uses for its owner: the saved owner_pronouns, else OWNER_PRONOUN."""
    if saved is None:
        return owner_values()[1]
    return valid({"owner_pronouns": saved.get("owner_pronouns")}).get("owner_pronouns", OWNER_PRONOUN)


_OWNER = []  # (name, pronouns), read once per process, when text is first rendered.


def owner_values():
    """(name, pronouns) from one plain read of the settings file: the two keys only, so nothing else is validated or
    imported. Read once per process; a change takes effect at Rook's next start."""
    if not _OWNER:
        try:
            data = json.loads(CONFIG.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
        data = data if isinstance(data, dict) else {}
        name = data.get("owner_name")
        name = name.strip() if isinstance(name, str) and re.fullmatch(OWNER_NAME_RULE, name.strip()) else PERSON
        pronouns = data.get("owner_pronouns")
        _OWNER.append((name, pronouns if pronouns in OWNER_PRONOUNS else OWNER_PRONOUN))
    return _OWNER[0]


def start(word):
    """word as the first word of a sentence."""
    return word[:1].upper() + word[1:]


# Owner tokens. Text that names the owner carries them; render() fills them when the text leaves Rook, and leaves
# all other text alone. A two-form phrase holds the he form, then the they form: ⟦verb:he asks|they ask⟧. The he
# form may map only its subject pronoun, for she.
TOKEN = re.compile(r"⟦([^⟦⟧]*)⟧")
OWNER_TOKEN, OWNER_START_TOKEN = "⟦owner⟧", "⟦Owner⟧"
WORDS = {"he": ("he", "she", "they"), "He": ("He", "She", "They"), "him": ("him", "her", "them"),
         "his": ("his", "her", "their"), "His": ("His", "Her", "Their"), "hers": ("his", "hers", "theirs"),
         "himself": ("himself", "herself", "themselves")}
VERB = re.compile(r"verb:([Hh]e) ([^|]+)\|([^|]+)")


def token(phrase, they=None):
    """The token for a phrase written with he: a pronoun alone, such as "his", or a verb phrase with its they form."""
    if they is None:
        if phrase not in WORDS:
            raise ValueError(f"{phrase!r} is not an owner pronoun.")
        return f"⟦{phrase}⟧"
    return f"⟦verb:{phrase}|{they}⟧"


def unknown_tokens(text):
    """The tokens in text that render() does not know."""
    return [m.group(0) for m in TOKEN.finditer(text) if m.group(1) not in WORDS
            and m.group(1) not in ("owner", "Owner", "python") and not VERB.fullmatch(m.group(1))]


def render(text, owner=None, pronouns=None):
    """text with its owner tokens filled, in one pass, so an inserted name is never read again. owner and pronouns
    are the saved ones when None. Text without tokens comes back as it is."""
    if "⟦" not in text:
        return text
    if owner is None or pronouns is None:
        saved_name, saved_pronouns = owner_values()
        owner, pronouns = owner or saved_name, pronouns or saved_pronouns
    case = OWNER_PRONOUNS.index(pronouns)

    def fill(m):
        body = m.group(1)
        if body in ("owner", "Owner"):
            return owner if body == "owner" else start(owner)
        if body == "python":  # Rook's own interpreter, for a skill's commands: /usr/bin/python does not exist on a Mac.
            return desk.python_exe()
        if body in WORDS:
            return WORDS[body][case]
        verb = VERB.fullmatch(body)
        if not verb:
            return m.group(0)
        he, rest, they = verb.groups()
        return (f"{he} {rest}" if pronouns == "he" else f"{WORDS[he][1]} {rest}" if pronouns == "she" else they)
    return TOKEN.sub(fill, text)


def talk_keys_in_force(saved, flag):
    """Return (talk key names, source): the saved list while valid, else the --hold-key flag's comma list."""
    if "talk_keys" in (found := valid({"talk_keys": saved.get("talk_keys")})):
        return found["talk_keys"], "settings file"
    return [talk_key_name(k) or k.strip() for k in (flag or "").split(",") if k.strip()], "--hold-key"


def helper_talk_keys(names):
    allowed = WINDOWS_TALK_KEY_NAMES if desk.IS_WINDOWS else MAC_TALK_KEY_NAMES
    return [name for name in names if name in allowed] or [WINDOWS_TALK_KEY if desk.IS_WINDOWS else MAC_TALK_KEY]


def key_words(name):
    """A talk key name as a person says it, such as Right Control, or on a Mac Right Option and Right Command."""
    words = re.sub(r"(?<=[a-z])(?=[A-Z0-9])", " ", name).replace("Ctrl", "Control")
    if desk.IS_WINDOWS:
        return words.replace("Meta", "Windows")
    return words.replace("Alt", "Option").replace("Meta", "Command") if desk.IS_MAC else words


def mac_key_refusal(name):
    """The sentence that says why a Mac cannot use a talk key, or None when it can."""
    if name in MAC_TALK_KEY_NAMES:
        return None
    if name == "CapsLock":
        return "Caps Lock cannot be a talk key on a Mac, because macOS reports only that it locks or unlocks."
    return f"{key_words(name)} cannot be a talk key on a Mac, because a Mac keyboard has no such key."


def fold(text):
    return "".join(c for c in unicodedata.normalize("NFKD", text.casefold()) if not unicodedata.combining(c)).strip()


def renamed_voice(name):
    """The new name of the old medium voice that name holds every word of, such as copper-kettle for "the southern ember"."""
    said = set(fold(name).replace("-", " ").split())
    return next((new for old, new in MEDIUM_VOICE_RENAMES.items() if set(old.split("-")) <= said), None)


def match_voice(name, catalogue, kind="voice"):
    """Return (name, error) from a catalogue of voices, or of fonts with kind="font". A near miss counts only
    when exactly one entry fits it."""
    names = [voice["name"] for voice in catalogue]
    wanted = fold(name)
    if exact := [n for n in names if fold(n) == wanted]:
        return exact[0], None
    # A word of the name, such as Aldric for Master Aldric, or a close spelling of the name or a word.
    keys = {}
    for n in names:
        for key in (fold(n), *fold(n).replace("-", " ").split()):
            keys.setdefault(key, set()).add(n)
    fits = set().union(*(keys[key] for key in difflib.get_close_matches(wanted, keys, n=5, cutoff=0.8)), keys.get(wanted, set()))
    if not fits:  # A request that holds a whole name of two words or more, such as "the soft synth robot" for soft-synth.
        said = set(wanted.replace("-", " ").split())  # One-word names stay out: "sans serif" is not serif.
        fits = {n for n in names if len(words := set(fold(n).replace("-", " ").split())) > 1 and words <= said}
    if len(fits) == 1:
        return fits.pop(), None
    if fits:
        return None, f"{name!r} could be {', '.join(sorted(fits))}. Say which one."
    return None, f"There is no {kind} named {name!r}. Run relay.py {kind}s for the list."
