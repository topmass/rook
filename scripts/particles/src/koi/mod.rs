//! The Koi Pond theme: hero icons, one flowing transition between them, the agent pond and the skipping stones.
//! Runs strictly within MAX_GRAINS (16,384) and keeps Devs 100% untouched.

pub mod agents;
mod carp;
pub mod common;
mod dive;
mod drift;
mod flow;
pub mod handoff;
pub mod idle;
pub mod listen;
pub mod raindrops;
pub mod thinking;
pub mod voices;
pub mod waiting_error;

use std::collections::VecDeque;

use agents::{AgentPlacement, AgentPond, AgentSpec, PondBounds};
use common::*;
use dive::KoiDive;
use drift::Drift;
use flow::{Flow, Launch, Stance};
use handoff::{HandoffFlight, HandoffKind};
use idle::IdleState;
use listen::{CurrentState, ListenState, current_aft};
use raindrops::RaindropsState;
use thinking::{ThinkingState, twins_aft};
use voices::{Motif, Voices};
use waiting_error::WaitingErrorState;

use crate::presence::MAX_GRAINS;

const MAX_TRANSIENT_FLIGHTS: usize = 3;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum HeroMode {
    Idle,
    Listening,
    Transcribing,
    ActiveCurrent,
    Speaking,
    Result,
    Thinking(usize),
    Waiting,
    Error,
    Handoff,
    Passthrough,
}

/// What the hero grains do this tick.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Phase {
    /// The grains draw the icon of `mode`.
    Live,
    /// The listening drop falls and its crown rises. The spray lands in the next icon.
    Dive,
    /// The resting koi swirls and dives. The next icon rises from the ring it leaves.
    Plunge,
    /// The resting koi swims into the circuit of the working koi.
    Glide,
    /// The old icon melts into the current grain by grain, and the icon of `mode` rises out of it.
    Drift,
    /// The two koi wind into the whirl.
    Wind,
    /// The whirl spins off and its grains form the icon of `mode`.
    Form,
}

/// The next icon rises out of the pool where the koi dived.
const RISE: Launch =
    Launch { ticks: 40, pool: dive::POOL, around: true, size: 0.80, spin: 0.55, fling: 0.25, gravity: 620.0, ..Launch::WHIRL };
/// The crown of the listening drop falls into the next icon.
const SPLASH: Launch =
    Launch { ticks: 50, pool: 38.0, around: true, size: 0.92, spin: 0.42, fling: 0.20, gravity: 620.0, ..Launch::WHIRL };
/// The working koi melts along its own circuit and spreads over the pond.
const SPREAD: Launch = Launch { ticks: 62, tilt: 0.455, around: true, size: 0.86, spin: 0.62, fling: 0.10, swim: 2.2, ..Launch::WHIRL };

fn hears(mode: HeroMode) -> bool {
    matches!(mode, HeroMode::Listening | HeroMode::Transcribing)
}

fn stance(mode: HeroMode, motif: Motif) -> Stance {
    match mode {
        HeroMode::Speaking => motif.stance(),
        HeroMode::Idle => Stance::Swim { snout: V::new(-52.0, 0.0, 0.0), pitch: 0.045 },
        HeroMode::Thinking(0) => Stance::Ring(0.605),
        HeroMode::ActiveCurrent => Stance::Ring(SPREAD.tilt),
        HeroMode::Result => Stance::Ring(0.306),
        HeroMode::Error => Stance::Ring(0.574),
        _ => Stance::Upright,
    }
}

/// Landing turn of pose grain `i`: 0 lands first, 1 lands last.
fn landing(mode: HeroMode, i: usize, pose: &[KoiState; COUNT]) -> f64 {
    let p = pose[i];
    let up = (44.0 - p.y) / 100.0;
    match mode {
        HeroMode::Idle => sat((base_sculpture().fish[i].p.x + 52.0) / 114.0),
        HeroMode::Waiting => waiting_error::waiting_aft(i),
        HeroMode::Thinking(0) => twins_aft(i),
        HeroMode::ActiveCurrent => current_aft(i),
        // Water fills these from the middle outward.
        HeroMode::Result | HeroMode::Error | HeroMode::Speaking => sat(p.x.hypot(p.y) / 60.0),
        // Drops and lanterns rise from the water line.
        _ => sat(up),
    }
}

/// Turn of pose grain `i` to leave its icon: 0 goes first, 1 goes last.
fn leaving(mode: HeroMode, i: usize, pose: &[KoiState; COUNT]) -> f64 {
    let p = pose[i];
    match mode {
        // A koi lets go from the tail, and its head swims on the longest.
        HeroMode::Idle | HeroMode::Waiting | HeroMode::Thinking(0) | HeroMode::ActiveCurrent => 1.0 - landing(mode, i, pose),
        // Open water lets go at the rim.
        HeroMode::Result | HeroMode::Error | HeroMode::Speaking => 1.0 - sat(p.x.hypot(p.y) / 56.0),
        // A lantern melts from its top down to the water line.
        _ => sat((p.y + 50.0) / 94.0),
    }
}

fn mode_for_form(name: &str) -> HeroMode {
    match name {
        "loop" => HeroMode::Idle,
        "helix" | "ear" => HeroMode::Listening,
        "rows" => HeroMode::Transcribing,
        "sphere" => HeroMode::Speaking,
        "cloud" => HeroMode::Result,
        "question" => HeroMode::Waiting,
        "sink" => HeroMode::Error,
        "send_genesis" | "breath" | "send_turbine" | "send_array" => HeroMode::Handoff,
        "frame" | "render" => HeroMode::Passthrough,
        "rook" => HeroMode::Thinking(0),
        "lattice" => HeroMode::Thinking(1),
        "astrolabe" => HeroMode::Thinking(2),
        // Active work, search, find, open, write, timer, and tool activities swim in L3 Banked Pond Current.
        _ => HeroMode::ActiveCurrent,
    }
}

fn boxed_states() -> Box<[KoiState; COUNT]> {
    vec![KoiState::default(); COUNT]
        .into_boxed_slice()
        .try_into()
        .unwrap()
}

fn draw(pose: &[KoiState; COUNT], perm: &[usize; COUNT], out: &mut [KoiState; COUNT]) {
    for (r, &j) in out.iter_mut().zip(perm) {
        *r = pose[j];
        if r.salt_override < 0.0 {
            r.salt_override = salt(j as u32) as f32;
        }
    }
}

fn identity_perm() -> Box<[usize; COUNT]> {
    let v: Vec<usize> = (0..COUNT).collect();
    v.into_boxed_slice().try_into().unwrap()
}

pub struct KoiPond {
    mode: HeroMode,
    phase: Phase,
    flow: Flow,
    drift: Drift,
    /// Icon that the drift comes from, while some of its grains still hold on. The grain that each slot draws of it.
    leaving: Option<HeroMode>,
    leaving_perm: Box<[usize; COUNT]>,
    leaving_pose: Box<[KoiState; COUNT]>,
    idle: IdleState,
    listen: ListenState,
    current: CurrentState,
    speaking: Voices,
    /// Speaking icons of the theme, and how many times Rook has started to speak.
    motifs: Vec<Motif>,
    talks: usize,
    dive: KoiDive,
    raindrops: RaindropsState,
    thinking: ThinkingState,
    waiting: WaitingErrorState,
    error: WaitingErrorState,
    pub agents: AgentPond,
    hero_flight: Option<HandoffFlight>,
    transient_flights: Vec<HandoffFlight>,
    queued_flights: VecDeque<HandoffFlight>,
    pending_births: Vec<String>,
    handoff_form_triggered: bool,
    hero: Box<[KoiState; COUNT]>,
    target_pose: Box<[KoiState; COUNT]>,
    idle_base: Box<[KoiState; COUNT]>,
    listen_pose: Box<[KoiState; COUNT]>,
    current_pose: Box<[KoiState; COUNT]>,
    speaking_pose: Box<[KoiState; COUNT]>,
    handoff_peel_base: Box<[KoiState; COUNT]>,
    world_hero: Box<[KoiState; COUNT]>,
    scratch_pose: Box<[KoiState; COUNT]>,
    /// Pose grain that each GPU slot draws. It survives between changes so no grain ever jumps.
    perm: Box<[usize; COUNT]>,
    /// Hero positions one tick ago, for the true velocity of each grain.
    before: Vec<(f64, f64)>,
    hero_was_world: bool,
    agent_scratch: Vec<KoiState>,
    transient_scratch: Vec<KoiState>,
    gpu_rows: Vec<[f32; 12]>,
    anchor_y: f32,
    anchor_speed: f64,
    anchor_inited: bool,
    err_strength: f32,
    carry_offset: [f32; 2],
    last_bounds: Option<PondBounds>,
    last_placements: Vec<AgentPlacement>,
}

impl KoiPond {
    pub fn new() -> Self {
        let mut hero = boxed_states();
        let mut idle = IdleState::new();
        idle.step(false, false, &mut hero);
        let mut idle_base = boxed_states();
        idle_base.copy_from_slice(hero.as_slice());
        let mut target_pose = boxed_states();
        target_pose.copy_from_slice(hero.as_slice());
        let mut handoff_peel_base = boxed_states();
        handoff_peel_base.copy_from_slice(hero.as_slice());
        Self {
            mode: HeroMode::Idle,
            phase: Phase::Live,
            flow: Flow::new(),
            drift: Drift::new(),
            leaving: None,
            leaving_perm: identity_perm(),
            leaving_pose: boxed_states(),
            idle,
            listen: ListenState::new(),
            current: CurrentState::new(),
            speaking: Voices::new(),
            motifs: Vec::new(),
            talks: 0,
            dive: KoiDive::new(),
            raindrops: RaindropsState::new(),
            thinking: ThinkingState::new(),
            waiting: WaitingErrorState::new(),
            error: WaitingErrorState::new(),
            agents: AgentPond::new(),
            hero_flight: None,
            transient_flights: Vec::new(),
            queued_flights: VecDeque::new(),
            pending_births: Vec::new(),
            handoff_form_triggered: false,
            target_pose,
            idle_base,
            listen_pose: boxed_states(),
            current_pose: boxed_states(),
            speaking_pose: boxed_states(),
            handoff_peel_base,
            world_hero: boxed_states(),
            scratch_pose: boxed_states(),
            perm: identity_perm(),
            before: hero.iter().map(|r| (r.x, r.y)).collect(),
            hero_was_world: false,
            hero,
            agent_scratch: Vec::with_capacity(2048),
            transient_scratch: Vec::with_capacity(1024),
            gpu_rows: Vec::with_capacity(4096),
            anchor_y: 0.0,
            anchor_speed: 0.0,
            anchor_inited: false,
            err_strength: 0.0,
            carry_offset: [0.0; 2],
            last_bounds: None,
            last_placements: Vec::new(),
        }
    }

    pub fn sync_roster(&mut self, specs: &[AgentSpec], bounds: PondBounds) {
        self.agents.sync_roster(specs, &bounds);
        self.last_bounds = Some(bounds);
        self.pending_births
            .retain(|id| specs.iter().any(|s| &s.id == id));
    }

    fn push_transient(&mut self, flight: HandoffFlight) {
        if self.transient_flights.len() < MAX_TRANSIENT_FLIGHTS {
            self.transient_flights.push(flight);
        } else if self.queued_flights.len() < 12 {
            // Queue excess flights instead of evicting an active launch's wave prematurely.
            self.queued_flights.push_back(flight);
        }
    }

    fn bind_unbound_launch(&mut self, id: &str, pos: V) -> bool {
        if let Some(flight) = &mut self.hero_flight {
            if flight.kind() == HandoffKind::Launch && flight.target_id().is_none() {
                let impacted = flight.bind_target(id.to_owned(), pos);
                if impacted {
                    self.pending_births.retain(|b| b != id);
                    self.agents
                        .trigger_birth(id, flight.target_pos(), flight.impact_dir());
                } else if !self.pending_births.iter().any(|b| b == id) {
                    self.pending_births.push(id.to_owned());
                }
                return true;
            }
        }
        for flight in &mut self.transient_flights {
            if flight.kind() == HandoffKind::Launch && flight.target_id().is_none() {
                let impacted = flight.bind_target(id.to_owned(), pos);
                if impacted {
                    self.pending_births.retain(|b| b != id);
                    self.agents
                        .trigger_birth(id, flight.target_pos(), flight.impact_dir());
                } else if !self.pending_births.iter().any(|b| b == id) {
                    self.pending_births.push(id.to_owned());
                }
                return true;
            }
        }
        for flight in &mut self.queued_flights {
            if flight.kind() == HandoffKind::Launch && flight.target_id().is_none() {
                flight.bind_target(id.to_owned(), pos);
                if !self.pending_births.iter().any(|b| b == id) {
                    self.pending_births.push(id.to_owned());
                }
                return true;
            }
        }
        false
    }

    pub fn trigger_launch(&mut self, id: String, bounds: PondBounds) {
        self.handoff_form_triggered = true;
        // Never hide or re-birth an agent koi that is already visibly swimming in the pond.
        if self.agents.is_established(&id) {
            self.trigger_send(id, bounds);
            return;
        }
        let pos = self.agents.preview_birth_pos(&id, &bounds);
        // If a generic launch flight started moments before its thread ID arrived, bind it in place
        // without resetting its spin or trajectory.
        if self.bind_unbound_launch(&id, pos) {
            return;
        }
        let hero_y = if self.anchor_inited {
            f64::from(self.anchor_y)
        } else {
            bounds.hero_y
        };
        let hero_busy = !matches!(self.mode, HeroMode::Idle | HeroMode::Handoff)
            || self.hero_flight.is_some();
        let flight = HandoffFlight::new(HandoffKind::Launch, Some(id.clone()), pos, hero_y);
        if hero_busy {
            self.push_transient(flight);
        } else {
            self.hero_flight = Some(flight);
        }
        if !self.pending_births.contains(&id) {
            self.pending_births.push(id);
        }
    }

    pub fn trigger_send(&mut self, id: String, bounds: PondBounds) {
        self.handoff_form_triggered = true;
        let pos = self
            .agents
            .target_state(&id)
            .map(|(p, _)| p)
            .unwrap_or_else(|| self.agents.preview_birth_pos(&id, &bounds));
        let hero_y = if self.anchor_inited {
            f64::from(self.anchor_y)
        } else {
            bounds.hero_y
        };
        let hero_busy = !matches!(self.mode, HeroMode::Idle | HeroMode::Handoff)
            || self.hero_flight.is_some();
        let flight = HandoffFlight::new(HandoffKind::Send, Some(id), pos, hero_y);
        if hero_busy {
            self.push_transient(flight);
        } else {
            self.hero_flight = Some(flight);
        }
    }

    /// Fire an inbound golden update stone/pulse from an active agent koi back to Rook without
    /// disturbing or removing the agent koi from its lane.
    pub fn trigger_report(&mut self, id: String, bounds: PondBounds) {
        let Some((pos, _)) = self.agents.target_state(&id) else {
            return;
        };
        let hero_y = if self.anchor_inited {
            f64::from(self.anchor_y)
        } else {
            bounds.hero_y
        };
        // Avoid stacking duplicate inbound reports for the same thread on consecutive ticks.
        let dup = self
            .transient_flights
            .iter()
            .any(|f| f.kind() == HandoffKind::Report && f.target_id() == Some(id.as_str()));
        if dup {
            return;
        }
        self.agents.trigger_receive(&id);
        let flight = HandoffFlight::new(HandoffKind::Report, Some(id), pos, hero_y);
        self.push_transient(flight);
    }

    pub fn trigger_complete(&mut self, id: &str) {
        self.agents.trigger_return(id);
    }

    pub fn error_strength(&self) -> f32 {
        self.err_strength
    }

    /// Set the Speaking icons of the theme. Rook takes the next one each time it starts to speak.
    pub fn choose_motifs(&mut self, motifs: &[Motif]) {
        if self.motifs != motifs {
            self.motifs = motifs.to_vec();
            self.talks = 0;
        }
    }

    /// Each talk starts on the next Speaking icon of the theme.
    fn next_motif(&mut self) {
        if !self.motifs.is_empty() {
            self.speaking.choose(self.motifs[self.talks % self.motifs.len()]);
            self.talks += 1;
        }
    }

    pub fn has_flight(&self) -> bool {
        self.hero_flight.is_some()
            || !self.transient_flights.is_empty()
            || !self.queued_flights.is_empty()
    }

    pub fn last_count(&self) -> u32 {
        (self.gpu_rows.len().max(COUNT)) as u32
    }

    pub fn hit(&self, x: f32, y: f32) -> Option<usize> {
        self.agents
            .hit(f64::from(x), f64::from(y), &self.pending_births)
    }

    pub fn placements(&self) -> &[AgentPlacement] {
        &self.last_placements
    }

    pub fn layout(
        &self,
        out: &mut String,
        open: f32,
        offset: f32,
        hover_id: Option<&str>,
    ) {
        use std::fmt::Write;
        let Some(bounds) = self.last_bounds else {
            return;
        };
        let placements = self
            .agents
            .placements(&bounds, f64::from(open), f64::from(offset), hover_id);
        let mut comma = "";
        for p in &placements {
            if self.pending_births.contains(&p.id) {
                continue;
            }
            write!(
                out,
                r#"{comma}{{"id":{},"index":{},"x":{:.4},"y":{:.4},"depth":{:.4},"radius":{:.4},"label_left":{:.4},"label_right":{:.4},"label_top":{:.4},"label_alpha":{:.4},"behind":{},"moons":{}}}"#,
                crate::json::quote(&p.id),
                p.index,
                p.x,
                p.y,
                p.depth,
                p.radius,
                p.label_left,
                p.label_right,
                p.label_top,
                p.label_alpha,
                p.behind,
                p.moons,
            )
            .unwrap();
            comma = ",";
        }
    }

    /// Step a single non-handoff HeroMode simulation into `dst` without disturbing other modes.
    /// Returns the error strength of that mode.
    #[allow(clippy::too_many_arguments)]
    fn step_mode(
        &mut self,
        mode: HeroMode,
        quiet: bool,
        reduced_motion: bool,
        raw_level: Option<f32>,
        mic_level: f32,
        passthrough_goals: &[[f32; 4]],
        dst: &mut [KoiState; COUNT],
    ) -> f32 {
        match mode {
            HeroMode::Idle => {
                self.idle.step(quiet, reduced_motion, &mut self.idle_base);
                dst.copy_from_slice(self.idle_base.as_slice());
                0.0
            }
            HeroMode::Listening => {
                self.listen.step(
                    false,
                    f64::from(mic_level),
                    reduced_motion,
                    &mut self.listen_pose,
                );
                dst.copy_from_slice(self.listen_pose.as_slice());
                0.0
            }
            HeroMode::Transcribing => {
                self.listen.step(
                    true,
                    f64::from(mic_level),
                    reduced_motion,
                    &mut self.listen_pose,
                );
                dst.copy_from_slice(self.listen_pose.as_slice());
                0.0
            }
            HeroMode::ActiveCurrent => {
                self.current.step(reduced_motion, &mut self.current_pose);
                dst.copy_from_slice(self.current_pose.as_slice());
                0.0
            }
            HeroMode::Speaking => {
                self.speaking
                    .step(raw_level.map(f64::from), reduced_motion, &mut self.speaking_pose);
                dst.copy_from_slice(self.speaking_pose.as_slice());
                0.0
            }
            HeroMode::Result => {
                self.raindrops.step(reduced_motion, dst);
                0.0
            }
            HeroMode::Thinking(icon) => {
                self.thinking.step(icon, reduced_motion, dst);
                0.0
            }
            HeroMode::Waiting => {
                self.waiting.step_waiting(reduced_motion, dst);
                0.0
            }
            HeroMode::Error => {
                let err = self.error.step_error(reduced_motion, dst);
                err
            }
            HeroMode::Passthrough => {
                for (i, out) in dst.iter_mut().enumerate() {
                    if let Some(&[gx, gy, gd, gz]) = passthrough_goals.get(i) {
                        *out = KoiState::simple(
                            f64::from(gx),
                            f64::from(gy),
                            0.0,
                            0.0,
                            f64::from(gd),
                            f64::from(gz),
                            (i % 3) as u8,
                        );
                    } else {
                        *out = KoiState::simple(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1);
                    }
                }
                0.0
            }
            HeroMode::Handoff => 0.0,
        }
    }

    /// Bring the hero grains back to local coordinates after a stone flight.
    fn localize(&mut self) {
        if self.hero_was_world {
            let ay = f64::from(self.anchor_y);
            for (r, b) in self.hero.iter_mut().zip(&mut self.before) {
                r.y -= ay;
                b.1 -= ay;
            }
            self.hero_was_world = false;
        }
    }

    /// Each slot draws its grain of the pose, at the size of that grain.
    fn draw_pose(&mut self) {
        draw(&self.target_pose, &self.perm, &mut self.hero);
    }

    fn begin_wind(&mut self) {
        self.flow.wind(&self.hero, &self.before, stance(self.mode, self.speaking.motif()));
        self.phase = Phase::Wind;
    }

    /// Melt the icon on screen into the current and raise the icon of `to` from it.
    /// `loose` means that the grains already swim, so there is no icon left to melt.
    #[allow(clippy::too_many_arguments)]
    fn begin_drift(
        &mut self,
        to: HeroMode,
        loose: bool,
        quiet: bool,
        raw_level: Option<f32>,
        mic_level: f32,
        passthrough_goals: &[[f32; 4]],
    ) {
        let from = self.mode;
        let old = stance(from, self.speaking.motif());
        self.leaving = (!loose).then_some(from);
        self.leaving_perm.copy_from_slice(self.perm.as_slice());
        self.leaving_pose.copy_from_slice(self.target_pose.as_slice());
        self.open_icon(to, 24, quiet, raw_level, mic_level, passthrough_goals);
        let (pose, gone, slots) = (&self.target_pose, &self.leaving_pose, &self.leaving_perm);
        let leave = |i: usize| leaving(from, slots[i], gone);
        self.drift.start(
            &self.hero,
            &self.before,
            pose,
            (if loose { Stance::Upright } else { old }, stance(to, self.speaking.motif())),
            if loose { None } else { Some(&leave) },
            |j| landing(to, j, pose),
        );
        self.perm.copy_from_slice(self.drift.perm());
        self.mode = to;
        self.phase = Phase::Drift;
    }

    /// Keep the old icon alive while some of its grains still hold on to it. `scratch_pose` gets it by slot.
    fn step_leaving(&mut self, raw_level: Option<f32>, mic_level: f32, passthrough_goals: &[[f32; 4]]) {
        let Some(from) = self.leaving.filter(|_| self.drift.holds()) else {
            return;
        };
        let mut pose = std::mem::replace(&mut self.leaving_pose, boxed_states());
        self.step_mode(from, false, false, raw_level, mic_level, passthrough_goals, &mut pose);
        draw(&pose, &self.leaving_perm, &mut self.scratch_pose);
        self.leaving_pose = pose;
    }

    /// Start the icon of `to` and put its first picture in `target_pose`. A result drops its first drop after `wait` ticks.
    fn open_icon(&mut self, to: HeroMode, wait: i32, quiet: bool, raw_level: Option<f32>, mic_level: f32, passthrough_goals: &[[f32; 4]]) {
        if hears(to) {
            self.listen.enter_listening();
        }
        if to == HeroMode::Speaking {
            self.next_motif();
        }
        if to == HeroMode::Result {
            self.raindrops.reset(wait);
        }
        let mut pose = std::mem::replace(&mut self.target_pose, boxed_states());
        self.step_mode(to, quiet, false, raw_level, mic_level, passthrough_goals, &mut pose);
        self.target_pose = pose;
    }

    /// Form the icon of the newest request from the loose grains on screen.
    fn begin_form(
        &mut self,
        to: HeroMode,
        launch: Launch,
        quiet: bool,
        raw_level: Option<f32>,
        mic_level: f32,
        passthrough_goals: &[[f32; 4]],
    ) {
        // Each result opens with its first drop, once the pond is there.
        let wait = launch.ticks.saturating_sub(Launch::WHIRL.ticks) as i32;
        self.open_icon(to, wait, quiet, raw_level, mic_level, passthrough_goals);
        let pose = &self.target_pose;
        let motif = self.speaking.motif();
        self.flow.spin_off(
            &self.hero,
            &self.before,
            pose,
            stance(to, motif),
            |_| to == HeroMode::Idle,
            |i| landing(to, i, pose),
            launch,
        );
        self.perm.copy_from_slice(self.flow.perm());
        self.mode = to;
        self.phase = Phase::Form;
    }

    #[allow(clippy::too_many_arguments)]
    pub fn step(
        &mut self,
        form_name: &str,
        quiet: bool,
        reduced_motion: bool,
        raw_level: Option<f32>,
        mic_level: f32,
        rest_y: f32,
        form_y: f32,
        carry: [f32; 4],
        tether: [f32; 2],
        passthrough_goals: &[[f32; 4]],
        bounds: PondBounds,
        show_agents: bool,
        open: f32,
        closing: bool,
        hover_id: Option<&str>,
        family_colors: bool,
    ) -> &[[f32; 12]] {
        self.last_bounds = Some(bounds);
        if !self.anchor_inited {
            thinking::warm_lanterns();
        }
        let requested = mode_for_form(form_name);
        if requested != HeroMode::Handoff {
            self.handoff_form_triggered = false;
        }

        // Promote queued transient flights whenever a slot clears.
        while self.transient_flights.len() < MAX_TRANSIENT_FLIGHTS {
            let Some(next) = self.queued_flights.pop_front() else {
                break;
            };
            self.transient_flights.push(next);
        }

        // If a hero handoff flight is running and Rook has moved to an active non-idle state
        // (such as Speaking Lotus or Thinking), transfer the in-flight skipping stone to a transient
        // flight so it finishes skimming and birthing/impacting while Rook's hero smoothly morphs.
        if self.hero_flight.is_some()
            && !matches!(requested, HeroMode::Idle | HeroMode::Handoff)
        {
            if let Some(flight) = self.hero_flight.take() {
                self.push_transient(flight);
            }
        }

        // Start a generic hero launch flight only once on explicit send_genesis.
        if form_name == "send_genesis"
            && self.hero_flight.is_none()
            && self.transient_flights.is_empty()
            && self.queued_flights.is_empty()
            && !self.handoff_form_triggered
        {
            let default_target = V::new(
                (bounds.left + bounds.center_x) * 0.55,
                bounds.hero_y + 18.0,
                0.0,
            );
            let origin_y = if self.anchor_inited {
                f64::from(self.anchor_y)
            } else {
                f64::from(rest_y)
            };
            self.hero_flight = Some(HandoffFlight::new(
                HandoffKind::Launch,
                None,
                default_target,
                origin_y,
            ));
            self.handoff_form_triggered = true;
        }

        let effective = if self.hero_flight.is_some() {
            HeroMode::Handoff
        } else {
            requested
        };

        let target_anchor = if matches!(effective, HeroMode::Idle | HeroMode::Handoff) {
            rest_y
        } else {
            form_y
        };
        let prev_anchor_y = if self.anchor_inited {
            self.anchor_y
        } else {
            target_anchor
        };
        if !self.anchor_inited || reduced_motion {
            self.anchor_y = target_anchor;
            self.anchor_speed = 0.0;
            self.anchor_inited = true;
        } else {
            let mut y = f64::from(self.anchor_y);
            spring_step_1d(&mut y, &mut self.anchor_speed, f64::from(target_anchor), 11.0);
            self.anchor_y = y as f32;
        }

        if effective == HeroMode::Handoff {
            if self.mode != HeroMode::Handoff {
                self.phase = Phase::Live;
                self.handoff_peel_base.copy_from_slice(self.hero.as_slice());
                if !self.hero_was_world {
                    let ay = f64::from(prev_anchor_y);
                    for r in self.handoff_peel_base.iter_mut() {
                        r.y += ay;
                    }
                }
                self.mode = HeroMode::Handoff;
            }
        } else if reduced_motion {
            // Reduced motion swaps the icon at once.
            self.localize();
            self.phase = Phase::Live;
            self.perm = identity_perm();
            if effective == HeroMode::Speaking && self.mode != effective {
                self.next_motif();
            }
            self.mode = effective;
        } else if self.phase == Phase::Live && hears(self.mode) && hears(effective) {
            self.mode = effective;
        } else if self.phase == Phase::Live && self.mode != effective {
            self.localize();
            if hears(self.mode) {
                self.listen.start_dive();
                self.phase = Phase::Dive;
            } else if self.mode == HeroMode::Idle && hears(effective) {
                self.idle.calm(&mut self.idle_base);
                self.dive.start(&self.hero, &self.before, &self.idle_base, &self.perm);
                self.phase = Phase::Plunge;
            } else if self.mode == HeroMode::Idle && effective == HeroMode::ActiveCurrent {
                self.current.start_glide(&self.hero, &self.before, &mut self.perm);
                self.mode = effective;
                self.phase = Phase::Glide;
            } else if self.mode == HeroMode::ActiveCurrent && effective == HeroMode::Result {
                self.begin_form(effective, SPREAD, quiet, raw_level, mic_level, passthrough_goals);
            } else if self.mode == HeroMode::Thinking(0) && effective == HeroMode::Speaking {
                self.begin_wind();
            } else {
                let loose = self.mode == HeroMode::Handoff;
                self.begin_drift(effective, loose, quiet, raw_level, mic_level, passthrough_goals);
            }
        } else if matches!(self.phase, Phase::Form | Phase::Glide | Phase::Drift) && self.mode != effective {
            if hears(self.mode) && hears(effective) {
                self.mode = effective;
            } else {
                // The grains already swim, so the current turns them toward the newer request.
                self.begin_drift(effective, true, quiet, raw_level, mic_level, passthrough_goals);
            }
        }

        // Smooth carry lag (window drag feel) + tether offset.
        if carry[0] != 0.0 || carry[1] != 0.0 {
            self.carry_offset[0] = (self.carry_offset[0] + carry[0] * 0.35).clamp(-64.0, 64.0);
            self.carry_offset[1] = (self.carry_offset[1] + carry[1] * 0.35).clamp(-64.0, 64.0);
        } else {
            self.carry_offset[0] *= 0.84;
            self.carry_offset[1] *= 0.84;
            if self.carry_offset[0].abs() < 0.05 {
                self.carry_offset[0] = 0.0;
            }
            if self.carry_offset[1].abs() < 0.05 {
                self.carry_offset[1] = 0.0;
            }
        }

        // Advance the hero. The incoming icon runs live while its grains form it.
        let mut target_err = 0.0_f32;
        let mut hero_in_world = false;
        for (b, r) in self.before.iter_mut().zip(self.hero.iter()) {
            *b = (r.x, r.y);
        }
        if effective == HeroMode::Handoff {
            // Keep calm base idle ticking in world coordinates for the stone's return.
            self.idle.step(true, reduced_motion, &mut self.idle_base);
            self.scratch_pose.copy_from_slice(self.idle_base.as_slice());
            let ay = f64::from(self.anchor_y);
            for r in self.scratch_pose.iter_mut() {
                r.y += ay;
            }
            if let Some(flight) = &mut self.hero_flight {
                let live = flight
                    .target_id()
                    .and_then(|id| self.agents.target_state(id));
                let ev = flight.step_hero(
                    &self.handoff_peel_base,
                    &self.scratch_pose,
                    live,
                    &mut self.hero,
                );
                hero_in_world = true;
                if ev.impacted {
                    if let Some(tid) = flight.target_id().map(str::to_owned) {
                        match flight.kind() {
                            HandoffKind::Launch => {
                                self.pending_births.retain(|b| b != &tid);
                                self.agents
                                    .trigger_birth(&tid, ev.impact_pos, ev.impact_dir);
                            }
                            HandoffKind::Send => {
                                self.agents.trigger_receive(&tid);
                            }
                            HandoffKind::Report => {}
                        }
                    }
                }
                if ev.finished {
                    if flight.kind() == HandoffKind::Launch {
                        if let Some(tid) = flight.target_id() {
                            self.pending_births.retain(|b| b != tid);
                        }
                    }
                    self.hero_flight = None;
                    for (r, b) in self.hero.iter_mut().zip(&mut self.before) {
                        r.y -= ay;
                        b.1 -= ay;
                    }
                    hero_in_world = false;
                    self.perm = identity_perm();
                    self.mode = HeroMode::Idle;
                }
            } else {
                self.hero.copy_from_slice(self.idle_base.as_slice());
                self.perm = identity_perm();
            }
        } else {
            // Every change of request during the way out costs nothing. Only the last one forms.
            let launch = match self.phase {
                Phase::Dive => {
                    let crest = self.listen.step_dive(&mut self.target_pose);
                    self.draw_pose();
                    crest.then_some(SPLASH)
                }
                Phase::Plunge => {
                    self.idle.step(true, false, &mut self.idle_base);
                    self.dive.step(&self.idle_base, &self.perm, &mut self.hero).then_some(RISE)
                }
                Phase::Wind => self.flow.step_wind(&mut self.hero).then_some(Launch::WHIRL),
                _ => None,
            };
            if let Some(launch) = launch {
                self.begin_form(requested, launch, quiet, raw_level, mic_level, passthrough_goals);
            } else if matches!(self.phase, Phase::Live | Phase::Form | Phase::Glide | Phase::Drift) {
                let mut pose = std::mem::replace(&mut self.target_pose, boxed_states());
                let err = self.step_mode(
                    self.mode,
                    quiet,
                    reduced_motion,
                    raw_level,
                    mic_level,
                    passthrough_goals,
                    &mut pose,
                );
                if self.phase == Phase::Glide && self.current.step_glide(&mut pose) {
                    self.phase = Phase::Live;
                }
                self.target_pose = pose;
                if self.phase == Phase::Form {
                    target_err = err * ramp(self.flow.progress(), 0.15, 0.85) as f32;
                    if self.flow.step_form(&self.target_pose, &mut self.hero) {
                        self.phase = Phase::Live;
                    }
                } else if self.phase == Phase::Drift {
                    target_err = err * ramp(self.drift.progress(), 0.35, 0.95) as f32;
                    self.step_leaving(raw_level, mic_level, passthrough_goals);
                    if self.drift.step(&self.scratch_pose, &self.target_pose, &mut self.hero) {
                        self.phase = Phase::Live;
                    }
                } else {
                    target_err = err;
                    self.draw_pose();
                }
            }
        }
        self.hero_was_world = hero_in_world;

        // Smooth error ember tint envelope.
        let err_tau: f32 = if target_err > self.err_strength {
            0.18
        } else {
            0.35
        };
        self.err_strength +=
            (target_err - self.err_strength) * (1.0 - (-1.0_f32 / (60.0 * err_tau)).exp());
        if self.err_strength < 0.002 && target_err == 0.0 {
            self.err_strength = 0.0;
        }

        // Pack hero particles into GPU row buffer (slots 0..COUNT).
        self.gpu_rows.clear();
        let off_x = self.carry_offset[0] + tether[0];
        let off_y = if hero_in_world {
            self.carry_offset[1] + tether[1]
        } else {
            self.anchor_y + self.carry_offset[1] + tether[1]
        };
        for (i, r) in self.hero.iter().enumerate() {
            self.gpu_rows.push(r.to_gpu_row(i as u32, off_x, off_y));
            let mut wr = *r;
            wr.x += f64::from(off_x);
            wr.y += f64::from(off_y);
            self.world_hero[i] = wr;
        }

        // Step active agent pond (upright miniature koi + trailing micro-bubbles + R3 breach rings).
        self.agent_scratch.clear();
        self.last_placements.clear();
        if show_agents && open > 0.0 && self.agents.len() > 0 {
            self.agents.step(
                &bounds,
                f64::from(open),
                closing,
                hover_id,
                family_colors,
                reduced_motion,
                &self.world_hero,
                &mut self.agent_scratch,
            );
            // Hide any newly launched agent until its Skipping Stone impacts (preserving meniscus rings!).
            if !self.pending_births.is_empty() {
                self.agents
                    .mask_pending(&self.pending_births, &mut self.agent_scratch);
            }
            for row in &self.agent_scratch {
                if self.gpu_rows.len() >= MAX_GRAINS {
                    break;
                }
                let slot = self.gpu_rows.len() as u32;
                self.gpu_rows.push(row.to_gpu_row(slot, 0.0, 0.0));
            }
            self.last_placements = self.agents.placements(&bounds, f64::from(open), 0.0, hover_id);
            if !self.pending_births.is_empty() {
                self.last_placements
                    .retain(|p| !self.pending_births.contains(&p.id));
            }
        }

        // Step transient skipping stones (busy-hero sends + inbound update report stones).
        if !self.transient_flights.is_empty() {
            let mut impacts = Vec::new();
            let mut idx = 0;
            while idx < self.transient_flights.len() {
                self.transient_scratch.clear();
                let live = self.transient_flights[idx]
                    .target_id()
                    .and_then(|id| self.agents.target_state(id));
                let ev = self.transient_flights[idx].step_transient(
                    live,
                    Some(&self.world_hero),
                    &mut self.transient_scratch,
                );
                if ev.impacted {
                    if let Some(tid) = self.transient_flights[idx].target_id().map(str::to_owned) {
                        impacts.push((
                            self.transient_flights[idx].kind(),
                            tid,
                            ev.impact_pos,
                            ev.impact_dir,
                        ));
                    }
                }
                for row in &self.transient_scratch {
                    if self.gpu_rows.len() >= MAX_GRAINS {
                        break;
                    }
                    let slot = self.gpu_rows.len() as u32;
                    self.gpu_rows.push(row.to_gpu_row(
                        slot,
                        self.carry_offset[0] + tether[0],
                        self.carry_offset[1] + tether[1],
                    ));
                }
                if ev.finished {
                    let finished = self.transient_flights.remove(idx);
                    if finished.kind() == HandoffKind::Launch {
                        if let Some(tid) = finished.target_id() {
                            self.pending_births.retain(|b| b != tid);
                        }
                    }
                } else {
                    idx += 1;
                }
            }
            for (kind, tid, pos, dir) in impacts {
                match kind {
                    HandoffKind::Launch => {
                        self.pending_births.retain(|b| b != &tid);
                        self.agents.trigger_birth(&tid, pos, dir);
                    }
                    HandoffKind::Send => {
                        self.agents.trigger_receive(&tid);
                    }
                    HandoffKind::Report => {}
                }
            }
        }

        &self.gpu_rows
    }
}
