//! The phone runs Devs targets on the page and Koi Pond and Neo in a Web Worker (phone/dust-worker.js).
//! The wasm has no imports. The theme modules below are the desktop sources, included
//! by path, so the desktop stays the single source of truth. Only the glue that the desktop keeps in files with GPU
//! code (the voice levels of `Timeline` in lib.rs, the form choice of `Presence` in presence.rs, the pond bounds of
//! `Orbit` in orbit.rs, and the calls of `gpu.rs`) is ported here, and build.py hashes those files too, so a change
//! there flags this port as stale.
//!
//! ABI (version `ABI`): every theme is a handle. Strings and JSON go in through memory from `rook_alloc`.
//! Rows are `[f32; 12]` (48 bytes): the first `HERO` rows are Rook's own form, the rest are agent koi and stones.
#![allow(dead_code, unused_imports, clippy::all)]

#[path = "../../particles/src/json.rs"]
mod json;
#[path = "../../particles/src/koi/mod.rs"]
mod koi;
#[path = "../../particles/src/neo/mod.rs"]
mod neo;
#[path = "../../particles/src/pack.rs"]
mod pack;
#[path = "../../particles/src/sketch.rs"]
mod sketch;
#[path = "../../particles/src/thinking.rs"]
mod thinking;
#[path = "../../particles/src/voice.rs"]
mod voice;

/// presence.rs holds GPU-side code, so its one constant that the themes read lives here. build.py checks it.
mod presence {
    pub const MAX_GRAINS: usize = 16384;
}

#[cfg(feature = "parity")]
pub mod parity;

use json::Json;
use koi::agents::{AgentSpec, PondBounds};
use std::collections::HashMap;

pub const ABI: u32 = 1;
pub const HERO: usize = 1792;
pub const STRIDE: usize = 48;
const DT: f32 = 1.0 / 60.0;
/// Inputs that `rook_theme_step` reads, as f32 values.
pub const INPUTS: usize = 16;

/// The voice levels of `Timeline` (scripts/particles/src/lib.rs): Rook's speech level and the microphone.
struct Ears {
    tick: u64,
    voice: f32,
    voice_end: u64,
    floor: f32,
    peak: f32,
    koi_rms: f32,
    koi_rms_end: u64,
    koi_floor: f32,
    koi_peak: f32,
}

impl Ears {
    fn new() -> Self {
        Self {
            tick: 0,
            voice: 0.,
            voice_end: 0,
            floor: 1.,
            peak: 0.,
            koi_rms: 0.,
            koi_rms_end: 0,
            koi_floor: 0.004,
            koi_peak: 0.04,
        }
    }
    fn raw_level(&self) -> Option<f32> {
        (self.tick + 17 == self.voice_end).then_some(self.voice)
    }
    fn live_mic_level(&self) -> f32 {
        let std_lvl = if self.tick < self.voice_end { self.voice } else { 0.0 };
        let rms_lvl = if self.tick < self.koi_rms_end {
            let rms = self.koi_rms;
            if rms < 0.005 {
                0.0
            } else {
                let norm = (rms - self.koi_floor).max(0.0) / (self.koi_peak - self.koi_floor).max(0.012);
                norm.clamp(0.0, 1.0).powf(0.55)
            }
        } else {
            0.0
        };
        std_lvl.max(rms_lvl)
    }
    fn mic(&mut self, rms: f32) {
        self.koi_rms = rms;
        self.koi_rms_end = self.tick + 18;
        if rms < 0.012 {
            self.koi_floor = self.koi_floor + (rms - self.koi_floor) * 0.08;
        }
        self.koi_peak = rms
            .max(self.koi_floor + 0.018)
            .max(self.koi_floor + (self.koi_peak - self.koi_floor) * 0.992);
        self.floor = self.floor.min(rms);
        self.peak = rms.max(self.floor + (self.peak - self.floor) * 0.994);
        let normalized = (rms - self.floor) / (self.peak - self.floor).max(0.003);
        self.level(if rms < 0.015 { 0. } else { normalized.clamp(0., 1.).powf(0.55) });
    }
    fn level(&mut self, level: f32) {
        self.voice = level.clamp(0., 1.);
        self.voice_end = self.tick + 18;
    }
}

/// The form choice of `Presence` (scripts/particles/src/presence.rs) that Koi Pond and Neo read: the form name, the
/// activity's Neo sculpture, the thinking turns, and Rook's voice level.
struct Choice {
    name: &'static str,
    since: u64,
    neo_activity: Option<neo::Mode>,
    thinking: Option<u64>,
    upgrades: Option<u64>,
    turns: HashMap<&'static str, usize>,
    quiet: bool,
    voice: voice::Voice,
}

const ACTIVITIES: &str = include_str!("../../particles/activities.txt");

fn form_name(command: &str) -> Option<&'static str> {
    Some(match command {
        "listening" | "helix" => "helix",
        "orb" | "ear" => "ear",
        "transcribing" | "rows" => "rows",
        "speaking" | "sphere" => "sphere",
        "permission" | "question" => "question",
        "error" | "sink" => "sink",
        "diagram" | "render" => "render",
        "frame" => "frame",
        "rest" | "loop" | "quiet" | "ready" | "result" => "loop",
        "genesis" | "send_genesis" => "send_genesis",
        "breath" => "breath",
        "thinking" => thinking::THINK[0],
        "send_turbine" => "send_turbine",
        "send_array" => "send_array",
        "waiting" => "question",
        "card" => "frame",
        // The desktop also accepts any sketch form by name. The phone names forms only through activities.
        other => thinking::FORMS
            .iter()
            .copied()
            .chain(ACTIVITIES.lines().flat_map(|l| l.split_whitespace().skip(1)))
            .find(|&n| n == other)?,
    })
}

impl Choice {
    fn new() -> Self {
        Self {
            name: "loop",
            since: 0,
            neo_activity: None,
            thinking: None,
            upgrades: None,
            turns: HashMap::new(),
            quiet: false,
            voice: voice::Voice::new(),
        }
    }
    fn age(&self, tick: u64) -> f32 {
        tick.saturating_sub(self.since) as f32 * DT
    }
    fn change(&mut self, name: &'static str, tick: u64) {
        if self.name == name {
            if matches!(name, "send_turbine" | "send_array" | "breath" | "render") {
                self.since = tick;
            }
            return;
        }
        self.name = name;
        self.since = tick;
    }
    fn activity(&mut self, key: &str, tick: u64) {
        let Some((_, names)) = ACTIVITIES.lines().filter_map(|line| line.split_once(' ')).find(|(a, _)| *a == key)
        else {
            self.thinking = Some(tick);
            return;
        };
        if names.split_whitespace().any(|n| n == self.name) {
            return;
        }
        let turn = self.turns.entry(names).or_default();
        let name = names.split_whitespace().nth(*turn % names.split_whitespace().count()).unwrap();
        *turn += 1;
        self.change(name, tick);
    }
    fn select(&mut self, command: &str, tick: u64) {
        self.thinking = None;
        self.upgrades = None;
        self.quiet = command == "quiet";
        self.neo_activity = None;
        if let Some(key) = command.strip_prefix("activity ") {
            self.neo_activity = neo::Mode::for_activity(key);
            self.upgrades = (key == "find_upgrades").then_some(tick);
            self.activity(key, tick);
            return;
        }
        if let Some(name) = form_name(command) {
            if command == "thinking" {
                self.thinking = Some(tick);
            }
            self.change(name, tick);
        }
    }
    fn neo_mode(&self) -> neo::Mode {
        self.neo_activity.unwrap_or_else(|| neo::Mode::for_form(self.name))
    }
    fn update(&mut self, pack: &pack::Pack, ears: &Ears) {
        let tick = ears.tick;
        let now = 6. + tick as f32 * DT;
        if let Some(at) = self.thinking {
            if let Some(name) = form_name(pack.thinking(tick.saturating_sub(at))) {
                self.change(name, tick)
            }
        }
        if let Some(at) = self.upgrades {
            self.activity(if tick.saturating_sub(at) / 132 % 2 == 0 { "find_upgrades" } else { "find_price" }, tick)
        }
        if self.name == "sink" && self.age(tick) >= 5. {
            self.change("loop", tick)
        }
        match ears.raw_level() {
            Some(level) => self.voice.step(now, level, self.name == "sphere"),
            None => self.voice.step_without_level(now, self.name == "sphere"),
        }
    }
}

/// `Orbit::pond_bounds` (scripts/particles/src/orbit.rs) for a round fit: the phone sends its ring's scale, the
/// orbit's height, the form's offset and the screen edges.
fn pond_bounds(v: &Json, hero_y: f64) -> PondBounds {
    let n = |key: &str, default: f64| v[key].number().map(f64::from).filter(|x| x.is_finite()).unwrap_or(default);
    let scale = n("scale", 1.).clamp(0.2, 2.);
    let fy = n("fy", 0.);
    let span = n("span", std::f64::consts::TAU).clamp(0.1, std::f64::consts::TAU);
    let side = (86. + 66. * scale) / (250. * scale);
    let rx = n("rx", 250. * scale);
    let ry = n("ry", (48. + 66. * scale + fy.abs()) / (1. - side * side).max(0.05).sqrt());
    let cy = n("y", 0.);
    PondBounds {
        left: n("left", -346. * scale).min(0.),
        right: n("right", 346. * scale).max(0.),
        top: cy - ry,
        bottom: cy + ry,
        center_x: n("x", 0.),
        center_y: cy,
        rx,
        ry,
        scale,
        peek: v["peek"] == Json::Bool(true),
        sign: if n("sign", 1.) < 0. { -1. } else { 1. },
        arc: n("arc", 0.),
        span,
        hero_y,
    }
}

pub struct Theme {
    pack: pack::Pack,
    ears: Ears,
    choice: Choice,
    koi: Option<Box<koi::KoiPond>>,
    neo: Option<Box<neo::NeoTheme>>,
    rows: Vec<[f32; 12]>,
    agents: Vec<AgentSpec>,
    fit: Json,
    bounds: PondBounds,
    hover: Option<String>,
    out: Vec<u8>,
}

impl Theme {
    fn new() -> Self {
        let fit = Json::Null;
        Self {
            pack: pack::Pack::new(Json::Null).unwrap(),
            ears: Ears::new(),
            choice: Choice::new(),
            koi: None,
            neo: None,
            rows: Vec::with_capacity(4096),
            agents: Vec::new(),
            bounds: pond_bounds(&fit, 0.),
            fit,
            hover: None,
            out: Vec::new(),
        }
    }

    /// gpu.rs `pack`: Koi Pond keeps its pond across a new manifest. Neo starts fresh when the theme changes.
    pub fn config(&mut self, manifest: Json) -> bool {
        let Some(pack) = pack::Pack::new(manifest) else { return false };
        if !pack.is_koi() && !pack.is_neo() {
            return false;
        }
        if pack.is_neo() && self.neo.is_none() {
            self.neo = Some(Box::new(neo::NeoTheme::new()));
        }
        if !pack.is_neo() {
            self.neo = None;
        }
        if pack.is_koi() {
            let k = self.koi.get_or_insert_with(|| Box::new(koi::KoiPond::new()));
            k.sync_roster(&self.agents, self.bounds);
        } else {
            self.koi = None;
        }
        self.pack = pack;
        true
    }

    /// Work out the heavy figures now, off the screen's thread, so the first lantern or struck plate never stalls.
    pub fn warm(&mut self) {
        if self.pack.is_koi() {
            let mut out: Box<[koi::common::KoiState; koi::common::COUNT]> =
                vec![koi::common::KoiState::default(); koi::common::COUNT].into_boxed_slice().try_into().unwrap();
            let mut lanterns = koi::thinking::ThinkingState::new();
            lanterns.step(1, true, &mut out);
            lanterns.step(2, true, &mut out);
        }
        if self.pack.is_neo() {
            for voice in [neo::voices::Voice::StruckPlate, neo::voices::Voice::Halos] {
                drop(neo::voices::Speaker::new(voice));
            }
        }
    }

    pub fn form(&mut self, command: &str) {
        let (key, value) = command.split_once(' ').unwrap_or((command, ""));
        let number = value.parse::<f32>().ok().filter(|v| v.is_finite());
        match (key, number) {
            ("level", Some(v)) => self.ears.level(v),
            ("mic", Some(v)) if v >= 0. => self.ears.mic(v),
            ("level" | "mic", _) => (),
            _ => self.choice.select(command, self.ears.tick + 1),
        }
    }

    pub fn roster(&mut self, v: &Json) {
        let agents = v["agents"].list().unwrap_or_default();
        self.agents = agents
            .iter()
            .filter_map(|a| {
                let id = a["id"].text()?.to_owned();
                let n = |key: &str| a[key].number().map(f64::from).filter(|x| x.is_finite() && *x >= 0.);
                Some(AgentSpec {
                    id,
                    family: n("family").unwrap_or(0.).min(3.) as u32,
                    seed: n("seed").unwrap_or(0.) as u32,
                    children: n("children").unwrap_or(0.).min(6.) as usize,
                    name_half: n("name_half").unwrap_or(0.),
                    landed: a["landed"] == Json::Bool(true),
                })
            })
            .take(16)
            .collect();
        if v["fit"] != Json::Null {
            self.fit = v["fit"].clone();
        }
        let hero_y = v["hero_y"].number().map(f64::from).filter(|x| x.is_finite()).unwrap_or(self.bounds.hero_y);
        self.bounds = pond_bounds(&self.fit, hero_y);
        if let Some(k) = &mut self.koi {
            k.sync_roster(&self.agents, self.bounds);
        }
    }

    /// gpu.rs `planet_event`, `send` and `report` for Koi Pond. Neo's orbit is the phone's own (phone/flights.js).
    pub fn effect(&mut self, v: &Json) -> bool {
        let id = v["id"].text().unwrap_or("").to_owned();
        if v["kind"].text() == Some("hover") {
            self.hover = (!id.is_empty()).then_some(id);
            return true;
        }
        let Some(k) = &mut self.koi else { return false };
        if id.is_empty() {
            return false;
        }
        match v["kind"].text() {
            Some("launch") => k.trigger_launch(id, self.bounds),
            Some("send") => k.trigger_send(id, self.bounds),
            Some("report") => k.trigger_report(id, self.bounds),
            Some("complete") => k.trigger_complete(&id),
            _ => return false,
        }
        true
    }

    /// Advance `steps` ticks of 1/60 s and keep the last tick's rows. Inputs: rest_y, form_y, open, closing,
    /// show_agents, family colours, reduced motion, steps, carry (4), tether (2), spare (2).
    pub fn step(&mut self, input: &[f32; INPUTS]) -> usize {
        let f = |i: usize| if input[i].is_finite() { input[i] } else { 0. };
        let (rest_y, form_y) = (f(0), f(1));
        let open = f(2).clamp(0., 1.);
        let (closing, show_agents, family, reduced) = (f(3) > 0.5, f(4) > 0.5, f(5) > 0.5, f(6) > 0.5);
        let steps = (f(7) as u32).min(8);
        let carry = [f(8), f(9), f(10), f(11)];
        let tether = [f(12), f(13)];
        if (f64::from(rest_y) - self.bounds.hero_y).abs() > 1e-3 {
            self.bounds.hero_y = f64::from(rest_y);
        }
        for _ in 0..steps {
            self.ears.tick += 1;
            self.choice.update(&self.pack, &self.ears);
            let level = self.choice.voice.level().max(self.ears.live_mic_level());
            if let Some(n) = &mut self.neo {
                let (rest_b, speaking) =
                    n.picks(self.choice.neo_mode(), self.pack.neo_rests(), self.pack.voices());
                let rows = n.step(&neo::Frame {
                    mode: self.choice.neo_mode(),
                    quiet: self.choice.quiet,
                    still: reduced,
                    level,
                    rest_y,
                    form_y,
                    carry,
                    tether,
                    rest_b,
                    speaking,
                    loose: self.pack.looseness(),
                    goals: &[],
                });
                self.rows.clear();
                self.rows.extend_from_slice(rows);
            } else if let Some(k) = &mut self.koi {
                k.choose_motifs(self.pack.motifs());
                let rows = k.step(
                    self.choice.name,
                    self.choice.quiet,
                    reduced,
                    self.ears.raw_level(),
                    level,
                    rest_y,
                    form_y,
                    carry,
                    tether,
                    &[],
                    self.bounds,
                    show_agents,
                    open,
                    closing,
                    self.hover.as_deref(),
                    family,
                );
                self.rows.clear();
                self.rows.extend_from_slice(rows);
            }
        }
        self.rows.len()
    }

    /// The error glow (icon.mode.w in dust.wgsl): Koi Pond's ember or Neo's heat.
    pub fn ember(&self) -> f32 {
        if let Some(n) = &self.neo {
            n.ember()
        } else if let Some(k) = &self.koi {
            k.error_strength()
        } else {
            0.
        }
    }

    /// Koi Pond's agent placements for labels and taps, as JSON.
    pub fn layout(&mut self, open: f32, offset: f32) -> &str {
        let mut s = String::from("{\"ember\":");
        s.push_str(&format!("{:.4},\"form\":{},\"placements\":[", self.ember(), json::quote(self.choice.name)));
        if let Some(k) = &self.koi {
            k.layout(&mut s, open, offset, self.hover.as_deref());
        }
        s.push_str("]}");
        self.out = s.into_bytes();
        std::str::from_utf8(&self.out).unwrap()
    }

    pub fn rows(&self) -> &[[f32; 12]] {
        &self.rows
    }
    pub fn look(&self) -> &pack::Look {
        &self.pack.look
    }
}

// The exported ABI. Handles are pointers to boxed themes. Every function tolerates a null handle.

fn text<'a>(ptr: *const u8, len: usize) -> &'a str {
    if ptr.is_null() || len == 0 {
        return "";
    }
    std::str::from_utf8(unsafe { std::slice::from_raw_parts(ptr, len) }).unwrap_or("")
}

fn theme<'a>(h: *mut Theme) -> Option<&'a mut Theme> {
    unsafe { h.as_mut() }
}

#[unsafe(no_mangle)]
pub extern "C" fn rook_abi_version() -> u32 {
    ABI
}

#[unsafe(no_mangle)]
pub extern "C" fn rook_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

#[unsafe(no_mangle)]
pub extern "C" fn rook_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        drop(unsafe { Vec::from_raw_parts(ptr, 0, len.max(1)) });
    }
}

/// The page reads these 640 [x, y, brightness, z] rows before the next call.
#[unsafe(no_mangle)]
pub extern "C" fn rook_devs_targets(ptr: *const u8, len: usize, now: f32, age: f32) -> *const f32 {
    static PACK: std::sync::OnceLock<pack::Pack> = std::sync::OnceLock::new();
    thread_local! {
        static ROWS: std::cell::RefCell<[[f32; 4]; 640]> = const { std::cell::RefCell::new([[0.; 4]; 640]) };
    }
    let pack = PACK.get_or_init(|| {
        let manifest = include_str!("../../../themes/devs/manifest.json");
        pack::Pack::new(Json::parse(manifest.as_bytes()).unwrap()).unwrap()
    });
    let name = text(ptr, len);
    let form = pack.form(name);
    ROWS.with_borrow_mut(|out| {
        if thinking::targets(form, name, now, age, out)
            || sketch::targets(form.persp, name, now, age, None, &mut [0.; 640], out)
        {
            out.as_ptr().cast()
        } else {
            std::ptr::null()
        }
    })
}

/// A new theme with no manifest yet. Free it with `rook_free(handle, 0)` never: themes live for the worker's life.
#[unsafe(no_mangle)]
pub extern "C" fn rook_theme_new() -> *mut Theme {
    Box::into_raw(Box::new(Theme::new()))
}

/// Load a theme manifest (JSON, with `picks` merged in). Returns a pointer to the theme's look, 51 rows of 4 f32
/// (the Look uniform of dust.wgsl), or null when the manifest is not Koi Pond or Neo.
#[unsafe(no_mangle)]
pub extern "C" fn rook_theme_config(h: *mut Theme, ptr: *const u8, len: usize) -> *const f32 {
    let Some(t) = theme(h) else { return std::ptr::null() };
    let Some(json) = Json::parse(text(ptr, len).as_bytes()) else { return std::ptr::null() };
    if t.config(json) { t.look().as_ptr().cast() } else { std::ptr::null() }
}

#[unsafe(no_mangle)]
pub extern "C" fn rook_theme_warm(h: *mut Theme) {
    if let Some(t) = theme(h) {
        t.warm();
    }
}

/// A state command as the desktop engine takes it: "listening", "speaking", "thinking", "activity Read", "rest",
/// "quiet", "error", "waiting", "genesis", "level 0.4" (speech or voice level, 0 to 1) or "mic 0.02" (raw RMS).
#[unsafe(no_mangle)]
pub extern "C" fn rook_theme_form(h: *mut Theme, ptr: *const u8, len: usize) {
    if let Some(t) = theme(h) {
        t.form(text(ptr, len));
    }
}

/// `{"agents": [{id, family, seed, children, name_half, landed}], "fit": {scale, fy, y, x, left, right, span},
/// "hero_y": rest_y}`.
#[unsafe(no_mangle)]
pub extern "C" fn rook_theme_roster(h: *mut Theme, ptr: *const u8, len: usize) {
    if let (Some(t), Some(json)) = (theme(h), Json::parse(text(ptr, len).as_bytes())) {
        t.roster(&json);
    }
}

/// `{"kind": "launch" | "send" | "report" | "complete" | "hover", "id": thread id}`. Returns 1 when taken.
#[unsafe(no_mangle)]
pub extern "C" fn rook_theme_effect(h: *mut Theme, ptr: *const u8, len: usize) -> u32 {
    match (theme(h), Json::parse(text(ptr, len).as_bytes())) {
        (Some(t), Some(json)) => t.effect(&json) as u32,
        _ => 0,
    }
}

/// Step with `INPUTS` f32 values at `input`. Returns the row count.
#[unsafe(no_mangle)]
pub extern "C" fn rook_theme_step(h: *mut Theme, input: *const f32) -> u32 {
    let Some(t) = theme(h) else { return 0 };
    if input.is_null() {
        return 0;
    }
    let input: &[f32; INPUTS] = unsafe { &*input.cast() };
    t.step(input) as u32
}

/// The rows of the last step: `count * 12` f32 values. Read them before the next call that can grow memory.
#[unsafe(no_mangle)]
pub extern "C" fn rook_theme_rows(h: *mut Theme) -> *const f32 {
    theme(h).map_or(std::ptr::null(), |t| t.rows().as_ptr().cast())
}

/// The layout JSON (ember, form, Koi Pond placements): a u32 byte length, then UTF-8 bytes.
#[unsafe(no_mangle)]
pub extern "C" fn rook_theme_layout(h: *mut Theme, open: f32, offset: f32) -> *const u8 {
    let Some(t) = theme(h) else { return std::ptr::null() };
    let len = t.layout(open, offset).len() as u32;
    let mut framed = len.to_le_bytes().to_vec();
    framed.extend_from_slice(&t.out);
    t.out = framed;
    t.out.as_ptr()
}
