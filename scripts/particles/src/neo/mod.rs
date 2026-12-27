//! The Neo 3D particle theme: Devs-inspired flowing molten-gold sculptures paired with Rook's
//! live Orbit Ring (Orrery). In a state change the old sculpture spins up, unspools, and the same
//! lit grains wind onto the next one (`flow.rs`). The screen never goes dark.
mod cadence;
pub mod common;
mod core_forms;
mod flow;
mod system_game_forms;
pub mod voices;
mod work_forms;

use common::*;
use flow::Flow;
use voices::{Speaker, Voice};

pub use common::CAPABILITY;

/// Active 3-form thinking rotation (Exploration excluded by owner choice).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Movement {
    Octahedron,
    Synthesis,
    Rosette,
}

/// All active tool and game activity sculptures.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Activity {
    Read,
    Write,
    Edit,
    SearchFiles,
    Command,
    Web,
    Skill,
    Memory,
    Git,
    Threads,
    Messages,
    Interrupt,
    Settings,
    Build,
    Windows,
    Screenshot,
    Media,
    Shopping,
    FindNpc,
    FindQuest,
    FindItem,
    FindUpgrades,
    FindObject,
    Waypoint,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Rest,
    Result,
    Listening,
    Transcribing,
    Speaking,
    Send,
    Thinking(Movement),
    Activity(Activity),
    Timer,
    Waiting,
    Error,
    /// The floating answer card and diagram pass their own grain targets through.
    Passthrough,
}

impl Mode {
    /// Map every active key from `activities.txt` directly to its Neo sculpture.
    pub fn for_activity(key: &str) -> Option<Self> {
        use Activity::*;
        Some(match key {
            "Read" => Self::Activity(Read),
            "Write" => Self::Activity(Write),
            "Edit" | "NotebookEdit" => Self::Activity(Edit),
            "Glob" | "Grep" | "find" => Self::Activity(SearchFiles),
            "Bash" => Self::Activity(Command),
            "WebSearch" | "WebFetch" => Self::Activity(Web),
            "Skill" => Self::Activity(Skill),
            "recall" | "note" | "forget" => Self::Activity(Memory),
            "git" => Self::Activity(Git),
            "threads"
            | "remote"
            | "t3_thread_list"
            | "t3_thread_search"
            | "t3_thread_organize"
            | "t3_project_clone"
            | "t3_project_create"
            | "t3_project_list"
            | "t3_project_read"
            | "t3_environment_links"
            | "t3_environment_read"
            | "t3_mcp_servers_read"
            | "orchestrator_capabilities" => Self::Activity(Threads),
            "mailbox" | "work" | "clipboard" | "t3_thread_read" | "t3_queue" => {
                Self::Activity(Messages)
            }
            "t3_thread_interrupt" => Self::Activity(Interrupt),
            "settings" | "service" | "dark" => Self::Activity(Settings),
            "build" | "background" | "tool" => Self::Activity(Build),
            "windows" => Self::Activity(Windows),
            "screenshot" => Self::Activity(Screenshot),
            "media" | "present" | "draft_slide" | "show_slide" => Self::Activity(Media),
            "shopping" | "search_products" | "add_to_cart" | "view_cart" | "remove_from_cart"
            | "search_past_orders" | "get_product_details" | "find_price" => {
                Self::Activity(Shopping)
            }
            "timer" => Self::Timer,
            "handoff" | "t3_thread_send" | "t3_thread_launch" | "t3_pending_request" => Self::Send,
            "find_npc" => Self::Activity(FindNpc),
            "find_quest" => Self::Activity(FindQuest),
            "find_item" => Self::Activity(FindItem),
            "find_upgrades" => Self::Activity(FindUpgrades),
            "find_object" => Self::Activity(FindObject),
            "waypoint" => Self::Activity(Waypoint),
            _ => return None,
        })
    }

    /// Fallback mapping from a Devs form name when a host names the form directly.
    pub fn for_form(name: &str) -> Self {
        use Activity::*;
        match name {
            "loop" => Self::Rest,
            "cloud" => Self::Result,
            "helix" | "ear" => Self::Listening,
            "rows" => Self::Transcribing,
            "sphere" => Self::Speaking,
            "send_genesis" | "breath" | "send_turbine" | "send_array" => Self::Send,
            "question" => Self::Waiting,
            "sink" => Self::Error,
            "hourglass" => Self::Timer,
            "frame" | "render" => Self::Passthrough,
            "rook" => Self::Thinking(Movement::Octahedron),
            "lattice" => Self::Thinking(Movement::Synthesis),
            "astrolabe" | "tesseract" | "spinner2_a" => Self::Thinking(Movement::Rosette),
            "writing2_a" => Self::Activity(Write),
            "writing2_b" | "writing2_c" => Self::Activity(Edit),
            "prism2" | "prism3" => Self::Activity(SearchFiles),
            "prism" => Self::Activity(Waypoint),
            "globe" => Self::Activity(Web),
            "power" => Self::Activity(Interrupt),
            _ => {
                let stem = name.split('_').next().unwrap_or(name);
                match stem.trim_end_matches(|c: char| c.is_ascii_digit()) {
                    "read" => Self::Activity(Read),
                    "writing" => Self::Activity(Write),
                    "cog" => Self::Activity(Skill),
                    "book" => Self::Activity(Memory),
                    "prompt" => Self::Activity(Command),
                    "spinner" => Self::Activity(Build),
                    "git" => Self::Activity(Git),
                    "globe" => Self::Activity(Web),
                    "tiles" => Self::Activity(Windows),
                    "overlook" => Self::Activity(Threads),
                    "message" => Self::Activity(Messages),
                    "film" => Self::Activity(Media),
                    "power" => Self::Activity(Settings),
                    "eye" => Self::Activity(Screenshot),
                    "coins" => Self::Activity(Shopping),
                    "figure" => Self::Activity(FindNpc),
                    "exclaim" => Self::Activity(FindQuest),
                    "chest" => Self::Activity(FindItem),
                    "sword" => Self::Activity(FindUpgrades),
                    "pickaxe" => Self::Activity(FindObject),
                    _ => Self::Thinking(Movement::Octahedron),
                }
            }
        }
    }
}

pub struct Frame<'a> {
    pub mode: Mode,
    pub quiet: bool,
    pub still: bool,
    pub level: f32,
    pub rest_y: f32,
    pub form_y: f32,
    pub carry: [f32; 4],
    pub tether: [f32; 2],
    /// The Rest design: true is Option B. A change while Rook rests flows like any other change.
    pub rest_b: bool,
    /// The Speaking sculpture that the theme picked.
    pub speaking: Voice,
    /// Slack in the grains' hold on their seats, from the theme manifest.
    pub loose: f64,
    pub goals: &'a [[f32; 4]],
}

const MAX_SPEED: f64 = 160.0;
/// Seconds for the metal to heat to ember in an error, or to cool back to gold.
const HEAT_SECS: f64 = 0.5;

fn empty_pose() -> Box<Pose> {
    Box::new([Grain::default(); COUNT])
}

/// One form with its own clock and voice, so the old form stays alive while its grains leave.
struct Act {
    mode: Mode,
    clock: f64,
    voice: VoiceHistory,
    speaker: Option<Box<Speaker>>,
    rest_b: bool,
    anchor: f32,
    goal: Box<Pose>,
}

impl Act {
    fn new(mode: Mode, anchor: f32, speaking: Voice, rest_b: bool) -> Self {
        let speaker = (mode == Mode::Speaking).then(|| Box::new(Speaker::new(speaking)));
        Self { mode, clock: 0.0, voice: VoiceHistory::new(), speaker, rest_b, anchor, goal: empty_pose() }
    }

    /// Advance the form one tick. `level` is None once Rook left this state.
    fn step(&mut self, frame: &Frame, level: Option<f32>) {
        if self.mode == Mode::Passthrough {
            // A card that Rook left keeps its last shape.
            if level.is_some() {
                for (i, out) in self.goal.iter_mut().enumerate() {
                    *out = passed(frame.goals, i);
                }
            }
            return;
        }
        if !frame.still {
            self.clock = (self.clock + DT / LOOP_SECS).rem_euclid(1.0);
        }
        if self.mode == Mode::Listening {
            self.voice.push(f64::from(level.unwrap_or(0.0)));
        }
        let mut raw = match &mut self.speaker {
            // With reduced motion the sculpture holds one pose.
            Some(speaker) if frame.still => speaker.pose(),
            Some(speaker) => speaker.step(f64::from(level.unwrap_or(0.0))),
            None => sculpt(self.mode, self.clock, &self.voice, self.rest_b),
        };
        if frame.quiet && calm(self.mode) {
            for g in raw.iter_mut() {
                g.gain *= 0.52;
            }
        }
        light_pose(&raw, &mut self.goal);
    }
}

fn calm(mode: Mode) -> bool {
    matches!(mode, Mode::Rest | Mode::Result)
}

/// Takes the designs that the theme picked for a state in turn: the next one each time Rook enters the state.
/// A new list starts again from its first design at once.
struct Turns<T> {
    list: Vec<T>,
    entries: usize,
    inside: bool,
}

impl<T: Copy + PartialEq> Turns<T> {
    fn new() -> Self {
        Self { list: Vec::new(), entries: 0, inside: false }
    }

    fn take(&mut self, list: &[T], inside: bool) -> Option<T> {
        if self.list != list {
            self.list = list.to_vec();
            self.entries = usize::from(inside);
        } else if inside && !self.inside {
            self.entries += 1;
        }
        self.inside = inside;
        let n = self.list.len();
        (n > 0).then(|| self.list[self.entries.saturating_sub(1) % n])
    }
}

pub struct NeoTheme {
    act: Act,
    /// The form that the grains are leaving.
    old: Act,
    rests: Turns<bool>,
    voices: Turns<Voice>,
    flow: Flow,
    pose: Box<Pose>,
    rows: Vec<[f32; 12]>,
    fresh: bool,
    rest_y: f32,
    drag: [f32; 2],
    heat: f64,
}

impl NeoTheme {
    pub fn new() -> Self {
        Self {
            act: Act::new(Mode::Rest, 0.0, Voice::default(), false),
            old: Act::new(Mode::Rest, 0.0, Voice::default(), false),
            rests: Turns::new(),
            voices: Turns::new(),
            flow: Flow::new(),
            pose: empty_pose(),
            rows: Vec::with_capacity(COUNT),
            fresh: true,
            rest_y: 0.0,
            drag: [0.0; 2],
            heat: 0.0,
        }
    }

    pub fn ember(&self) -> f32 {
        smooth(0.0, 1.0, self.heat) as f32
    }

    /// The Rest design and the Speaking sculpture for this tick, from the lists that the theme picked.
    /// Each takes its next entry as Rook enters its state. Rest and Result count as one state.
    pub fn picks(&mut self, mode: Mode, rests: &[bool], voices: &[Voice]) -> (bool, Voice) {
        let rest_b = self.rests.take(rests, calm(mode)).unwrap_or(false);
        let voice = self.voices.take(voices, mode == Mode::Speaking).unwrap_or_default();
        (rest_b, voice)
    }

    #[cfg(test)]
    pub fn snapshot(&self) -> (&Pose, Mode, bool) {
        (&self.pose, self.act.mode, self.flow.changing())
    }

    #[cfg(test)]
    fn flow_seats(&self) -> Vec<usize> {
        self.flow.seats().to_vec()
    }

    pub fn step(&mut self, frame: &Frame) -> &[[f32; 12]] {
        let wanted = frame.mode;
        let anchor_for = |mode: Mode| if mode == Mode::Rest { frame.rest_y } else { frame.form_y };
        let moved = frame.rest_y - self.rest_y;
        self.rest_y = frame.rest_y;
        let snap = self.fresh || frame.still;
        if self.fresh {
            voices::warm();
            self.act = Act::new(wanted, anchor_for(wanted), frame.speaking, frame.rest_b);
        } else if self.act.mode == Mode::Rest {
            self.act.anchor += moved;
            self.flow.shift(f64::from(moved));
        }
        self.fresh = false;
        // A new choice of Speaking sculpture or Rest design flows in like any other change, even in the middle
        // of a sentence.
        let rest_changed = calm(wanted) && calm(self.act.mode) && self.act.rest_b != frame.rest_b;
        let changed = wanted != self.act.mode
            || rest_changed
            || self.act.speaker.as_ref().is_some_and(|s| s.voice != frame.speaking);

        if snap {
            if changed {
                self.act = Act::new(wanted, anchor_for(wanted), frame.speaking, frame.rest_b);
            }
            self.act.step(frame, Some(frame.level));
            self.flow.snap(&self.act.goal, f64::from(self.act.anchor));
        } else if changed && calm(wanted) && calm(self.act.mode) && !rest_changed {
            // Rest and Result share one form.
            self.act.mode = wanted;
            self.act.step(frame, Some(frame.level));
        } else if changed {
            let act = Act::new(wanted, anchor_for(wanted), frame.speaking, frame.rest_b);
            self.old = std::mem::replace(&mut self.act, act);
            self.old.step(frame, None);
            self.act.step(frame, Some(frame.level));
            let wide = [wanted, self.old.mode].contains(&Mode::Passthrough);
            let ahead = (!wide && self.act.speaker.is_none()).then(|| {
                let mut ahead = empty_pose();
                let u = self.act.clock + DT / LOOP_SECS;
                light_pose(&sculpt(wanted, u, &self.act.voice, frame.rest_b), &mut ahead);
                ahead
            });
            self.flow.begin(
                &self.act.goal,
                ahead.as_deref(),
                f64::from(self.old.anchor),
                f64::from(self.act.anchor),
                wide,
            );
        } else {
            self.act.step(frame, Some(frame.level));
            if self.flow.changing() {
                self.old.step(frame, None);
            }
        }
        self.act.anchor += (anchor_for(self.act.mode) - self.act.anchor) * 0.14;

        let heat = f64::from(u8::from(wanted == Mode::Error));
        self.heat = if snap { heat } else { self.heat + (heat - self.heat).clamp(-DT / HEAT_SECS, DT / HEAT_SECS) };

        let old = (&*self.old.goal, f64::from(self.old.anchor));
        let anchor = f64::from(self.act.anchor);
        let loose = (self.act.mode != Mode::Passthrough).then_some(frame.loose);
        if frame.still {
            for (out, g) in self.pose.iter_mut().zip(self.act.goal.iter()) {
                *out = Grain { y: g.y + anchor, ..*g };
            }
        } else {
            self.flow.step(&self.act.goal, anchor, self.flow.changing().then_some(old), loose, &mut self.pose);
        }
        for g in self.pose.iter_mut() {
            let k = (MAX_SPEED / g.vx.hypot(g.vy).max(1e-9)).min(1.0);
            (g.vx, g.vy) = (g.vx * k, g.vy * k);
        }

        for (axis, drag) in self.drag.iter_mut().enumerate() {
            if frame.carry[0] != 0.0 || frame.carry[1] != 0.0 {
                *drag = (*drag + 0.35 * frame.carry[axis]).clamp(-64.0, 64.0);
            } else {
                *drag *= 0.84;
            }
        }
        let dx = self.drag[0] + frame.tether[0];
        let dy = self.drag[1] + frame.tether[1];
        self.rows.clear();
        self.rows
            .extend(self.pose.iter().enumerate().map(|(i, g)| g.row(i as u32, dx, dy)));
        if self.act.mode == Mode::Passthrough {
            let dy = dy + self.act.anchor;
            self.rows.extend(
                (COUNT..frame.goals.len()).map(|i| passed(frame.goals, i).row(i as u32, dx, dy)),
            );
        }
        &self.rows
    }
}

/// Evaluate any Neo sculpture at phase `u` of its loop.
fn sculpt(mode: Mode, u: f64, voice: &VoiceHistory, rest_b: bool) -> RawPose {
    match mode {
        Mode::Rest | Mode::Result => {
            if rest_b {
                core_forms::rest_b(u)
            } else {
                core_forms::rest_a(u)
            }
        }
        Mode::Listening => core_forms::listening(u, voice),
        Mode::Transcribing => core_forms::transcribing(u),
        Mode::Send => core_forms::send(u),
        Mode::Thinking(Movement::Octahedron) => core_forms::thinking_1(u),
        Mode::Thinking(Movement::Synthesis) => core_forms::thinking_2(u),
        Mode::Thinking(Movement::Rosette) => core_forms::thinking_4(u),
        Mode::Timer => core_forms::timer(u),
        Mode::Waiting => core_forms::waiting(u),
        Mode::Error => core_forms::error(u),
        Mode::Activity(act) => match act {
            Activity::Read => work_forms::read(u),
            Activity::Write => work_forms::write(u),
            Activity::Edit => work_forms::edit(u),
            Activity::SearchFiles => work_forms::search_files(u),
            Activity::Command => work_forms::command(u),
            Activity::Web => work_forms::web(u),
            Activity::Skill => work_forms::skill(u),
            Activity::Memory => work_forms::memory(u),
            Activity::Git => work_forms::git(u),
            Activity::Threads => work_forms::threads(u),
            Activity::Messages => work_forms::messages(u),
            Activity::Interrupt => work_forms::interrupt(u),
            Activity::Settings => system_game_forms::settings(u),
            Activity::Build => system_game_forms::build(u),
            Activity::Windows => system_game_forms::windows(u),
            Activity::Screenshot => system_game_forms::screenshot(u),
            Activity::Media => system_game_forms::media(u),
            Activity::Shopping => system_game_forms::shopping(u),
            Activity::FindNpc => system_game_forms::find_npc(u),
            Activity::FindQuest => system_game_forms::find_quest(u),
            Activity::FindItem => system_game_forms::find_item(u),
            Activity::FindUpgrades => system_game_forms::find_upgrades(u),
            Activity::FindObject => system_game_forms::find_object(u),
            Activity::Waypoint => system_game_forms::waypoint(u),
        },
        // A `Speaker` draws Speaking, and a card brings its own grains.
        Mode::Speaking | Mode::Passthrough => [RawGrain::default(); COUNT],
    }
}

fn passed(goals: &[[f32; 4]], i: usize) -> Grain {
    let [x, y, d, z] = goals.get(i).copied().unwrap_or([0.0; 4]).map(f64::from);
    Grain {
        x,
        y,
        d,
        z,
        tone: (i % 3) as u8,
        rad_scale: 1.0,
        ..Grain::default()
    }
}

/// Evaluate any Neo icon directly at phase `u` for unit tests and verification.
#[cfg(test)]
pub fn eval_for_test(mode: Mode, u: f64, level: f64, rest_b: bool) -> Pose {
    let mut voice = VoiceHistory::new();
    for _ in 0..64 {
        voice.push(level);
    }
    let raw = sculpt(mode, u, &voice, rest_b);
    let mut out = [Grain::default(); COUNT];
    light_pose(&raw, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::Json;
    use crate::pack::Pack;

    fn all_active_modes() -> Vec<Mode> {
        use Activity::*;
        vec![
            Mode::Rest,
            Mode::Result,
            Mode::Listening,
            Mode::Transcribing,
            Mode::Speaking,
            Mode::Send,
            Mode::Thinking(Movement::Octahedron),
            Mode::Thinking(Movement::Synthesis),
            Mode::Thinking(Movement::Rosette),
            Mode::Timer,
            Mode::Waiting,
            Mode::Error,
            Mode::Activity(Read),
            Mode::Activity(Write),
            Mode::Activity(Edit),
            Mode::Activity(SearchFiles),
            Mode::Activity(Command),
            Mode::Activity(Web),
            Mode::Activity(Skill),
            Mode::Activity(Memory),
            Mode::Activity(Git),
            Mode::Activity(Threads),
            Mode::Activity(Messages),
            Mode::Activity(Interrupt),
            Mode::Activity(Settings),
            Mode::Activity(Build),
            Mode::Activity(Windows),
            Mode::Activity(Screenshot),
            Mode::Activity(Media),
            Mode::Activity(Shopping),
            Mode::Activity(FindNpc),
            Mode::Activity(FindQuest),
            Mode::Activity(FindItem),
            Mode::Activity(FindUpgrades),
            Mode::Activity(FindObject),
            Mode::Activity(Waypoint),
        ]
    }

    #[test]
    fn neo_all_forms_finite_and_bounded() {
        // The test of the Speaking sculptures covers Speaking.
        for mode in all_active_modes().into_iter().filter(|&m| m != Mode::Speaking) {
            for rest_b in if mode == Mode::Rest { vec![false, true] } else { vec![false] } {
                for step in 0..8 {
                    let u = step as f64 / 8.0;
                    let pose = eval_for_test(mode, u, 0.8, rest_b);
                    let mut peak = 0.0_f64;
                    let mut lit = 0usize;
                    for g in pose.iter() {
                        assert!(g.x.is_finite() && g.y.is_finite() && g.d.is_finite() && g.z.is_finite(),
                            "Non-finite grain in {mode:?} (rest_b={rest_b}) at u={u}");
                        peak = peak.max(g.x.abs()).max(g.y.abs());
                        if g.d > 0.02 {
                            lit += 1;
                        }
                    }
                    assert!(peak <= 58.0, "{mode:?} exceeded 58 px bound: {peak:.2}");
                    assert!(lit > 100, "{mode:?} had too few lit grains: {lit}");
                }
            }
        }
    }

    #[test]
    fn neo_voice_anti_scale_pumping() {
        for mode in [Mode::Listening] {
            let mut r95s = Vec::new();
            for step in 0..24 {
                let u = step as f64 / 24.0;
                let level = if step % 6 < 3 { 0.0 } else { 1.0 };
                let pose = eval_for_test(mode, u, level, false);
                let mut rs: Vec<f64> = pose.iter().map(|g| g.x.hypot(g.y)).collect();
                rs.sort_by(|a, b| a.total_cmp(b));
                r95s.push(rs[(COUNT as f64 * 0.95) as usize]);
            }
            let min_r = r95s.iter().copied().fold(f64::INFINITY, f64::min);
            let max_r = r95s.iter().copied().fold(0.0_f64, f64::max);
            let mean_r = r95s.iter().sum::<f64>() / r95s.len() as f64;
            let drift_pct = (max_r - min_r) / mean_r.max(1.0) * 100.0;
            assert!(drift_pct < 3.0, "{mode:?} outer radius drifted {drift_pct:.2}% (>= 3%)");
        }
    }

    #[test]
    fn neo_maps_every_activity_key_in_activities_txt() {
        for line in include_str!("../../activities.txt").lines() {
            if let Some((key, _)) = line.split_once(' ') {
                assert!(
                    Mode::for_activity(key).is_some(),
                    "activities.txt key '{key}' is unmapped in Neo"
                );
            }
        }
    }

    #[test]
    fn neo_manifest_and_three_form_thinking_rotation() {
        let manifest_bytes = include_bytes!("../../../../themes/neo/manifest.json");
        let pack = Pack::new(Json::parse(manifest_bytes).unwrap()).expect("valid neo manifest");
        assert!(pack.is_neo());
        assert!(!pack.is_koi());
        assert!(pack.neo_rest_b(), "Option B is the default rest");
        assert_eq!(pack.hero_grains(), COUNT);

        // Verify thinking rotation cycles through exactly 3 forms (no Exploration).
        let forms: Vec<&str> = (0..6).map(|i| pack.thinking(i * 360)).collect();
        assert_eq!(forms, vec!["rook", "lattice", "astrolabe", "rook", "lattice", "astrolabe"]);

        // Verify standby Option A rest switches cleanly when manifest sets rest_variant = "a".
        let alt_json = String::from_utf8_lossy(manifest_bytes)
            .replace("\"rest_variant\": \"b\"", "\"rest_variant\": \"a\"");
        let alt_pack = Pack::new(Json::parse(alt_json.as_bytes()).unwrap()).unwrap();
        assert!(!alt_pack.neo_rest_b());

        // Crown is the default Speaking sculpture. The manifest can name any of the three.
        assert_eq!((pack.speaking(), pack.looseness()), (Voice::Crown, 1.0));
        let speaking = |line: &str| {
            let text = String::from_utf8_lossy(manifest_bytes);
            assert!(text.contains("  \"speaking_form\": \"crown\",\n"));
            let text = text.replace("  \"speaking_form\": \"crown\",\n", line);
            Pack::new(Json::parse(text.as_bytes()).unwrap()).unwrap().speaking()
        };
        for (name, voice) in Voice::ALL {
            assert_eq!(speaking(&format!("\"speaking_form\": \"{name}\",")), voice);
        }
        assert_eq!(speaking("\"speaking_form\": \"gramophone\","), Voice::Crown);
        assert_eq!(speaking(""), Voice::Crown);
    }

    fn frame(mode: Mode, level: f32, speaking: Voice) -> Frame<'static> {
        Frame {
            mode,
            quiet: false,
            still: false,
            level,
            rest_y: -30.0,
            form_y: 0.0,
            carry: [0.0; 4],
            tether: [0.0; 2],
            rest_b: false,
            speaking,
            loose: 1.0,
            goals: &[],
        }
    }

    fn light(rows: &[[f32; 12]]) -> f32 {
        rows.iter().map(|r| r[2]).sum()
    }

    /// Every form flows into the next one. The gold stays lit and on stage, and it lands on the approved shape.
    #[test]
    fn neo_changes_never_go_dark_and_land_on_the_form() {
        let mut neo = NeoTheme::new();
        let modes = all_active_modes();
        for _ in 0..60 {
            neo.step(&frame(Mode::Rest, 0.0, Voice::Crown));
        }
        for (k, &mode) in modes.iter().enumerate().skip(2) {
            let before = light(&neo.rows);
            let lights: Vec<f32> = (0..75)
                .map(|t| {
                    let rows = neo.step(&frame(mode, 0.4, Voice::Crown));
                    assert!(rows.iter().flatten().all(|v| v.is_finite()));
                    // Rest stands 30 px higher, so the first change travels.
                    for r in rows.iter().filter(|r| r[2] > 0.05 && k > 2) {
                        let reach = r[0].abs().max(r[1].abs());
                        assert!(reach < 66.0, "{mode:?}, tick {t}: a lit grain left the stage: {reach:.0} px");
                    }
                    light(rows)
                })
                .collect();
            let low = lights.iter().copied().fold(f32::INFINITY, f32::min);
            assert!(low > 0.4 * before.min(lights[74]), "{:?} to {mode:?} went dark: {low}", modes[k - 1]);
            let (pose, now, changing) = neo.snapshot();
            assert_eq!((now, changing), (mode, false));
            let off = pose
                .iter()
                .zip(&neo.flow_seats())
                .filter(|(g, _)| g.d > 0.1)
                .map(|(g, &s)| (g.x - neo.act.goal[s].x).hypot(g.y - f64::from(neo.act.anchor) - neo.act.goal[s].y))
                .fold((0.0, 0), |(sum, n), d| (sum + d, n + 1));
            // The blades of Interrupt overshoot by 3 px here. Every other form is within 2 px.
            assert!(off.0 / f64::from(off.1) < 4.0, "{mode:?} is too loose: {:.1} px", off.0 / f64::from(off.1));
        }
    }

    /// Fast tool calls interrupt one change after another. The gold stays lit for as long as that lasts.
    #[test]
    fn neo_rapid_interrupts_never_dim_the_gold() {
        let modes = [
            Mode::Activity(Activity::Read),
            Mode::Activity(Activity::Command),
            Mode::Thinking(Movement::Synthesis),
            Mode::Activity(Activity::Git),
            Mode::Speaking,
            Mode::Activity(Activity::Web),
            Mode::Rest,
        ];
        let settled = |mode| {
            let mut neo = NeoTheme::new();
            (0..60).map(|_| light(neo.step(&frame(mode, 0.4, Voice::Crown)))).fold(f32::INFINITY, f32::min)
        };
        let dimmest = modes.map(settled).into_iter().fold(f32::INFINITY, f32::min);
        // Ten ticks are 167 ms.
        for ticks in [3, 5, 10, 16] {
            let mut neo = NeoTheme::new();
            for k in 0..40 {
                for _ in 0..ticks {
                    let lit = light(neo.step(&frame(modes[k % modes.len()], 0.4, Voice::Crown))) / dimmest;
                    assert!(lit > 0.5, "a change every {ticks} ticks: change {k} is at {:.0}%", 100.0 * lit);
                }
            }
        }
    }

    /// The owner can pick another Speaking sculpture while Rook talks. The gold flows into it and stays lit.
    #[test]
    fn neo_speaking_choice_switches_in_the_middle_of_a_sentence() {
        let mut neo = NeoTheme::new();
        let level = |t: usize| 0.5 + 0.45 * (t as f32 * 0.4).sin();
        for t in 0..90 {
            neo.step(&frame(Mode::Speaking, level(t), Voice::Crown));
        }
        for next in [Voice::Halos, Voice::StruckPlate, Voice::Crown] {
            let before = light(&neo.rows);
            let mut low = f32::INFINITY;
            for t in 0..75 {
                let rows = neo.step(&frame(Mode::Speaking, level(t), next));
                assert!(rows.iter().flatten().all(|v| v.is_finite()));
                low = low.min(light(rows));
                assert!(t > 0 || neo.flow.changing(), "{next:?} did not start at once");
            }
            assert!(low > 0.4 * before.min(light(&neo.rows)), "the change to {next:?} went dark: {low}");
            assert!(!neo.flow.changing());
            assert_eq!(neo.act.speaker.as_ref().map(|s| s.voice), Some(next));
        }
    }

    /// Picked Rest designs and Speaking sculptures take turns per entry of their state, and a new Rest design flows in.
    #[test]
    fn neo_picks_take_turns_per_entry() {
        let mut neo = NeoTheme::new();
        let (rests, voices) = ([true, false], [Voice::Halos, Voice::Crown]);
        let mut seen = Vec::new();
        for mode in [Mode::Rest, Mode::Rest, Mode::Result, Mode::Speaking, Mode::Speaking, Mode::Rest, Mode::Speaking] {
            seen.push(neo.picks(mode, &rests, &voices));
        }
        let (b, a) = (true, false);
        assert_eq!(seen, [(b, Voice::Halos), (b, Voice::Halos), (b, Voice::Halos), (b, Voice::Halos),
                          (b, Voice::Halos), (a, Voice::Halos), (a, Voice::Crown)]);
        // A new list starts from its first design at once, even in the middle of a sentence.
        assert_eq!(neo.picks(Mode::Speaking, &rests, &[Voice::StruckPlate, Voice::Halos]), (a, Voice::StruckPlate));
        for _ in 0..90 {
            neo.step(&frame(Mode::Rest, 0.0, Voice::Crown));
        }
        assert!(!neo.flow.changing());
        neo.step(&Frame { rest_b: true, ..frame(Mode::Rest, 0.0, Voice::Crown) });
        assert!(neo.flow.changing() && neo.act.rest_b, "a new Rest design did not flow in");
    }

    #[test]
    fn neo_ember_eases_and_reduced_motion_snaps() {
        let mut neo = NeoTheme::new();
        neo.step(&frame(Mode::Rest, 0.0, Voice::Crown));
        assert_eq!(neo.ember(), 0.0);
        let heat: Vec<f32> = (0..40)
            .map(|_| {
                neo.step(&frame(Mode::Error, 0.0, Voice::Crown));
                neo.ember()
            })
            .collect();
        assert!(heat.windows(2).all(|w| w[1] >= w[0] && w[1] - w[0] < 0.1));
        assert_eq!(heat[39], 1.0);

        neo.step(&Frame { still: true, ..frame(Mode::Waiting, 0.0, Voice::Crown) });
        assert_eq!((neo.snapshot().1, neo.snapshot().2, neo.ember()), (Mode::Waiting, false, 0.0));

        // With reduced motion each Speaking sculpture holds one pose.
        for (name, voice) in Voice::ALL {
            let held = neo.step(&Frame { still: true, ..frame(Mode::Speaking, 0.0, voice) }).to_vec();
            for _ in 0..30 {
                neo.step(&Frame { still: true, ..frame(Mode::Speaking, 0.9, voice) });
            }
            assert!(held == neo.rows, "{name} moves with reduced motion");
        }
    }

    /// Each Speaking sculpture stays on stage and lit, and the same voice shapes it much more than silence does.
    #[test]
    fn neo_speaking_sculptures_follow_the_voice() {
        assert_eq!(Voice::named("gramophone"), None);
        for (name, voice) in Voice::ALL {
            assert_eq!(Voice::named(name), Some(voice));
            let (mut spoken, mut silent) = (Speaker::new(voice), Speaker::new(voice));
            let mut apart = 0.0_f64;
            for tick in 0..600 {
                // Four syllables a second, with every third one stressed and a pause every two seconds.
                let (beat, t) = ((tick % 15) as f64 / 15.0, tick % 120);
                let strong = if tick / 15 % 3 == 0 { 0.95 } else { 0.6 };
                let level = if t < 90 { strong * (std::f64::consts::PI * beat).sin() } else { 0.0 };
                let (raw, quiet) = (spoken.step(level), silent.step(0.0));
                let mut pose = [Grain::default(); COUNT];
                light_pose(&raw, &mut pose);
                for g in &pose {
                    assert!(g.x.is_finite() && g.y.is_finite() && g.d.is_finite(), "{name}: broken grain");
                    assert!(g.d < 0.02 || g.x.abs().max(g.y.abs()) < 66.0, "{name}: {:.1} {:.1}", g.x, g.y);
                }
                assert!(pose.iter().filter(|g| g.d > 0.02).count() > 500, "{name} went dark");
                // The tenth of the grains that the voice moves most.
                let mut gap: Vec<f64> = raw.iter().zip(&quiet).map(|(a, b)| a.p.sub(b.p).len()).collect();
                gap.sort_by(|a, b| b.total_cmp(a));
                apart = apart.max(gap[..COUNT / 10].iter().sum::<f64>() / (COUNT / 10) as f64);
            }
            assert!(apart > 5.0, "{name} ignores the voice: {apart:.1} px");
        }
    }
}
