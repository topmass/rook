//! The Neo 3D particle theme: Devs-inspired flowing molten-gold sculptures paired with Rook's
//! live Orbit Ring (Orrery). Every real state transition runs a 32-tick collapse into a small
//! gold pearl, one dark tick, and a 40-tick golden-angle dust bloom.
pub mod common;
mod core_forms;
mod system_game_forms;
mod work_forms;

use common::*;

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

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Phase {
    Live,
    Exit(u32),
    Disperse(u32),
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
    pub rest_b: bool,
    pub goals: &'a [[f32; 4]],
}

const EXIT_TICKS: u32 = 32;
const DISPERSE_TICKS: u32 = 40;
const DISPERSE_LEAD: u32 = 3;
const MAX_SPEED: f64 = 160.0;
const RESEED: f64 = 12.0;

fn empty_pose() -> Box<Pose> {
    Box::new([Grain::default(); COUNT])
}

#[inline]
fn pearl_seat(i: u32, r: f64) -> (f64, f64) {
    let a = f64::from(i) * 2.399_963_229_728_653;
    let rad = r * ((f64::from(i) + 0.5) / COUNT as f64).sqrt();
    (rad * a.cos(), rad * a.sin())
}

fn exit_grain(from: &Grain, i: u32, tick: u32) -> Grain {
    let h = hash01(i.wrapping_add(7919));
    let t = f64::from(tick) / f64::from(EXIT_TICKS);
    // Final tick is dark so the incoming form swaps invisibly.
    if tick >= EXIT_TICKS {
        let (px, py) = pearl_seat(i, 4.0);
        return Grain {
            x: px,
            y: py,
            d: 0.0,
            z: 0.0,
            tone: from.tone,
            rad_scale: 0.72,
            shade: from.shade,
            ..Grain::default()
        };
    }
    let k = smoother(0.06 * h, 0.72 + 0.14 * h, t);
    let swirl = 1.45 * k * (0.65 + 0.7 * h);
    let (s, c) = swirl.sin_cos();
    let (px, py) = pearl_seat(i, 4.2);
    let rx = from.x * c - from.y * s;
    let ry = from.x * s + from.y * c;
    let x = mix(rx, px, k);
    let y = mix(ry, py, k);
    let pack_dim = 1.0 - 0.72 * k * k;
    let fade_out = 1.0 - smoother(0.76, 0.99, t);
    Grain {
        x,
        y,
        d: from.d * pack_dim * fade_out,
        z: mix(from.z, 0.0, k),
        tone: from.tone,
        rad_scale: mix(from.rad_scale, 0.78, k),
        shade: from.shade,
        ..Grain::default()
    }
}

fn disperse_grain(from: &Grain, to: &Grain, i: u32, tick: u32) -> Grain {
    let h = hash01(i.wrapping_add(14_713));
    let t = f64::from(tick) / f64::from(DISPERSE_TICKS);
    let k = smoother(0.14 * h, 0.74 + 0.24 * h, t);
    let a = f64::from(i) * 2.399_963_229_728_653;
    let arc = (1.0 - k) * k * (14.0 + 18.0 * h);
    let x = mix(from.x, to.x, k) + arc * a.cos();
    let y = mix(from.y, to.y, k) + arc * a.sin();
    let glow = smoother(0.0, 0.32, k);
    Grain {
        x,
        y,
        d: to.d * glow,
        z: mix(from.z, to.z, k),
        tone: to.tone,
        rad_scale: mix(0.76, to.rad_scale, k),
        shade: to.shade,
        ..Grain::default()
    }
}

pub struct NeoTheme {
    mode: Mode,
    phase: Phase,
    clock: f64,
    voice: VoiceHistory,
    pose: Box<Pose>,
    goal: Box<Pose>,
    from: Box<Pose>,
    rows: Vec<[f32; 12]>,
    anchor: Option<f32>,
    rest_y: f32,
    drag: [f32; 2],
    ember: f32,
}

impl NeoTheme {
    pub fn new() -> Self {
        Self {
            mode: Mode::Rest,
            phase: Phase::Live,
            clock: 0.0,
            voice: VoiceHistory::new(),
            pose: empty_pose(),
            goal: empty_pose(),
            from: empty_pose(),
            rows: Vec::with_capacity(COUNT),
            anchor: None,
            rest_y: 0.0,
            drag: [0.0; 2],
            ember: 0.0,
        }
    }

    pub fn ember(&self) -> f32 {
        self.ember
    }

    #[cfg(test)]
    pub fn snapshot(&self) -> (&Pose, Mode, Phase) {
        (&self.pose, self.mode, self.phase)
    }

    fn enter(&mut self, mode: Mode) {
        if !matches!(
            (self.mode, mode),
            (Mode::Rest, Mode::Result) | (Mode::Result, Mode::Rest)
        ) {
            self.clock = 0.0;
        }
        if matches!(mode, Mode::Listening | Mode::Speaking) {
            self.voice.reset();
        }
        self.mode = mode;
        self.ember = f32::from(u8::from(mode == Mode::Error));
    }

    fn evaluate_raw(&mut self, frame: &Frame) -> RawPose {
        if !frame.still {
            self.clock = (self.clock + DT / LOOP_SECS).rem_euclid(1.0);
        }
        let u = self.clock;
        if matches!(self.mode, Mode::Listening | Mode::Speaking) {
            self.voice.push(f64::from(frame.level));
        }
        let mut raw = match self.mode {
            Mode::Rest | Mode::Result => {
                if frame.rest_b {
                    core_forms::rest_b(u)
                } else {
                    core_forms::rest_a(u)
                }
            }
            Mode::Listening => core_forms::listening(u, &self.voice),
            Mode::Transcribing => core_forms::transcribing(u),
            Mode::Speaking => core_forms::speaking(u, &self.voice),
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
            Mode::Passthrough => [RawGrain::default(); COUNT],
        };
        if frame.quiet && matches!(self.mode, Mode::Rest | Mode::Result) {
            for g in raw.iter_mut() {
                g.gain *= 0.52;
            }
        }
        raw
    }

    fn step_goal(&mut self, frame: &Frame) {
        if self.mode == Mode::Passthrough {
            for (i, out) in self.goal.iter_mut().enumerate() {
                *out = passed(frame.goals, i);
            }
            return;
        }
        let raw = self.evaluate_raw(frame);
        light_pose(&raw, &mut self.goal);
    }

    pub fn step(&mut self, frame: &Frame) -> &[[f32; 12]] {
        let wanted = frame.mode;
        let anchor_for = |mode: Mode| if mode == Mode::Rest { frame.rest_y } else { frame.form_y };
        let mut anchor = self.anchor.unwrap_or_else(|| {
            self.enter(wanted);
            self.rest_y = frame.rest_y;
            anchor_for(wanted)
        });
        if self.mode == Mode::Rest {
            anchor += frame.rest_y - self.rest_y;
        }
        self.rest_y = frame.rest_y;

        let calm = |mode: Mode| matches!(mode, Mode::Rest | Mode::Result);
        if frame.still && (wanted != self.mode || self.phase != Phase::Live) {
            self.enter(wanted);
            self.phase = Phase::Live;
            anchor = anchor_for(wanted);
        } else if wanted != self.mode && !matches!(self.phase, Phase::Exit(_)) {
            if calm(self.mode) && calm(wanted) {
                self.enter(wanted);
            } else {
                self.from.copy_from_slice(&*self.pose);
                if wanted == Mode::Passthrough {
                    let to = anchor_for(wanted);
                    for g in self.from.iter_mut() {
                        g.y += f64::from(anchor - to);
                    }
                    anchor = to;
                    self.enter(wanted);
                    self.phase = Phase::Disperse(DISPERSE_LEAD);
                } else {
                    self.phase = Phase::Exit(0);
                }
            }
        }

        std::mem::swap(&mut self.pose, &mut self.goal);
        let last: Vec<[f64; 3]> = self.goal.iter().map(|g| [g.x, g.y, g.d]).collect();
        match self.phase {
            Phase::Exit(tick) => {
                let tick = tick + 1;
                for (i, (out, from)) in self.pose.iter_mut().zip(self.from.iter()).enumerate() {
                    *out = exit_grain(from, i as u32, tick);
                }
                self.phase = Phase::Exit(tick);
                if tick >= EXIT_TICKS {
                    self.from.copy_from_slice(&*self.pose);
                    anchor = anchor_for(wanted);
                    self.enter(wanted);
                    self.phase = Phase::Disperse(DISPERSE_LEAD);
                }
            }
            Phase::Live | Phase::Disperse(_) => {
                self.step_goal(frame);
                if let Phase::Disperse(tick) = self.phase {
                    for i in 0..COUNT {
                        self.pose[i] = disperse_grain(&self.from[i], &self.goal[i], i as u32, tick);
                    }
                    self.phase = if tick >= DISPERSE_TICKS {
                        Phase::Live
                    } else {
                        Phase::Disperse(tick + 1)
                    };
                } else {
                    self.pose.copy_from_slice(&*self.goal);
                }
                anchor += (anchor_for(self.mode) - anchor) * 0.14;
            }
        }
        self.anchor = Some(anchor);

        for (g, [x, y, d]) in self.pose.iter_mut().zip(last) {
            let (dx, dy) = (g.x - x, g.y - y);
            let step = dx.hypot(dy);
            (g.vx, g.vy) = if step > RESEED || d <= 0.0 || g.d <= 0.0 || frame.still {
                (0.0, 0.0)
            } else {
                let k = (MAX_SPEED * DT / step.max(1e-9)).min(1.0) / DT;
                (dx * k, dy * k)
            };
        }

        for (axis, drag) in self.drag.iter_mut().enumerate() {
            if frame.carry[0] != 0.0 || frame.carry[1] != 0.0 {
                *drag = (*drag + 0.35 * frame.carry[axis]).clamp(-64.0, 64.0);
            } else {
                *drag *= 0.84;
            }
        }
        let dx = self.drag[0] + frame.tether[0];
        let dy = anchor + self.drag[1] + frame.tether[1];
        self.rows.clear();
        self.rows
            .extend(self.pose.iter().enumerate().map(|(i, g)| g.row(i as u32, dx, dy)));
        if self.mode == Mode::Passthrough {
            self.rows.extend(
                (COUNT..frame.goals.len()).map(|i| passed(frame.goals, i).row(i as u32, dx, dy)),
            );
        }
        &self.rows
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
    let raw = match mode {
        Mode::Rest | Mode::Result => {
            if rest_b {
                core_forms::rest_b(u)
            } else {
                core_forms::rest_a(u)
            }
        }
        Mode::Listening => core_forms::listening(u, &voice),
        Mode::Transcribing => core_forms::transcribing(u),
        Mode::Speaking => core_forms::speaking(u, &voice),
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
        Mode::Passthrough => [RawGrain::default(); COUNT],
    };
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
        for mode in all_active_modes() {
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
        for mode in [Mode::Listening, Mode::Speaking] {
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
        assert!(!pack.neo_rest_b(), "Option A must be default rest");
        assert_eq!(pack.hero_grains(), COUNT);

        // Verify thinking rotation cycles through exactly 3 forms (no Exploration).
        let forms: Vec<&str> = (0..6).map(|i| pack.thinking(i * 360)).collect();
        assert_eq!(forms, vec!["rook", "lattice", "astrolabe", "rook", "lattice", "astrolabe"]);

        // Verify standby Option B rest switches cleanly when manifest sets rest_variant = "b".
        let alt_json = String::from_utf8_lossy(manifest_bytes)
            .replace("\"rest_variant\": \"a\"", "\"rest_variant\": \"b\"");
        let alt_pack = Pack::new(Json::parse(alt_json.as_bytes()).unwrap()).unwrap();
        assert!(alt_pack.neo_rest_b());
    }

    #[test]
    fn neo_transitions_and_ember_state() {
        let mut neo = NeoTheme::new();
        let make = |mode: Mode| Frame {
            mode,
            quiet: false,
            still: false,
            level: 0.4,
            rest_y: -30.0,
            form_y: 0.0,
            carry: [0.0; 4],
            tether: [0.0; 2],
            rest_b: false,
            goals: &[],
        };
        let rows = neo.step(&make(Mode::Rest));
        assert_eq!(rows.len(), COUNT);
        assert_eq!(neo.ember(), 0.0);

        // Rest -> Error triggers 32-tick pearl exit -> dark tick -> 40-tick bloom.
        for _ in 0..EXIT_TICKS {
            neo.step(&make(Mode::Error));
        }
        assert_eq!(neo.snapshot().1, Mode::Error);
        assert_eq!(neo.ember(), 1.0);
        for _ in 0..=DISPERSE_TICKS {
            let r = neo.step(&make(Mode::Error));
            assert!(r.iter().flatten().all(|v| v.is_finite()));
        }
        assert_eq!(neo.snapshot().2, Phase::Live);
    }
}
