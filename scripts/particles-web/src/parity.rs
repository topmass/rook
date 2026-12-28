//! Particle-First Law measurements, built only with the `parity` feature (never into phone/dust-themes.wasm).
//! check.mjs runs the same requests natively (examples/parity.rs) and in WebAssembly, then compares the numbers and
//! applies the law's limits. The first two follow the desktop tests in scripts/particles/src/engine_tests.rs:
//! `koi_pond_listening_drop_particle_first_invariants` and
//! `koi_pond_speaking_motifs_are_moved_by_speech_without_jumps_or_scale_pumping`. The others run the full theme
//! as the phone does: a form command, speech levels every 50 ms, one step a tick.
use crate::json::Json;
use crate::koi::common::{COUNT, KoiState};
use crate::{HERO, INPUTS, Theme};

fn num(v: f64) -> String {
    if v.is_finite() { format!("{v:.6}") } else { "null".into() }
}

/// A syllable curve as Rook speaks: uneven strength and a pause every 3 seconds (engine_tests.rs).
fn syllable(t: f64, level: f64) -> f64 {
    let s = (0.5 - 0.5 * (26.0 * t).cos()) * (0.65 + 0.35 * (7.1 * t).sin());
    if t % 3.0 < 2.3 { level * s } else { 0.0 }
}

/// Mean radius of the 120 outermost lit grains about (cx, cy).
fn outline(points: impl Iterator<Item = (f64, f64, f64)>, cx: f64, cy: f64) -> f64 {
    let mut r: Vec<f64> = points.filter(|p| p.2 > 0.012).map(|p| (p.0 - cx).hypot(p.1 - cy)).collect();
    r.sort_by(|a, b| b.total_cmp(a));
    let n = r.len().min(120).max(1);
    r[..n.min(r.len())].iter().sum::<f64>() / n as f64
}

fn koi_listen() -> String {
    use crate::koi::listen::{DROP_BODY, ListenState};
    let mut sim = ListenState::new();
    let mut pose = [KoiState::default(); COUNT];
    let stats = |s: &[KoiState; COUNT]| {
        let cy = s[..DROP_BODY].iter().map(|p| p.y).sum::<f64>() / DROP_BODY as f64;
        let (mut r, mut e, mut up) = (0.0, 0.0, 0.0);
        for p in &s[..DROP_BODY] {
            r += p.x.hypot(p.y - cy);
            e += p.d;
            if p.y < cy {
                up += p.d;
            }
        }
        (cy, r / DROP_BODY as f64, e, up)
    };
    let outside = |s: &[KoiState; COUNT]| {
        s[DROP_BODY..].iter().filter(|p| (p.x / 32.0).hypot((p.y - 38.0) / 11.0) >= 1.0).count()
    };
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for _ in 0..180 {
        sim.step(false, 0.0, false, &mut pose);
        let cy = stats(&pose).0;
        lo = lo.min(cy);
        hi = hi.max(cy);
    }
    let (_, quiet_r, quiet_e, quiet_up) = stats(&pose);
    let quiet_outer = outline(pose.iter().map(|p| (p.x, p.y, p.d)), 0.0, 0.0);
    let shadow_quiet = outside(&pose);
    for _ in 0..32 {
        sim.step(false, 0.25, false, &mut pose);
    }
    let (_, loud_r, loud_e, loud_up) = stats(&pose);
    let loud_outer = outline(pose.iter().map(|p| (p.x, p.y, p.d)), 0.0, 0.0);
    format!(
        r#"{{"lev_span":{},"quiet_r":{},"loud_r":{},"drift":{},"quiet_energy":{},"loud_energy":{},"quiet_upper":{},"loud_upper":{},"outer_quiet":{},"outer_loud":{},"outer_drift":{},"shadow_outside":{}}}"#,
        num(hi - lo),
        num(quiet_r),
        num(loud_r),
        num(((loud_r - quiet_r) / quiet_r.max(1e-3)).abs()),
        num(quiet_e),
        num(loud_e),
        num(quiet_up),
        num(loud_up),
        num(quiet_outer),
        num(loud_outer),
        num(((loud_outer - quiet_outer) / quiet_outer.max(1e-3)).abs()),
        shadow_quiet + outside(&pose),
    )
}

fn koi_motif(name: &str, level: f64) -> String {
    use crate::koi::voices::{Motif, Voices};
    let Some(motif) = Motif::named(name) else { return "null".into() };
    let mut voices = Voices::new();
    voices.choose(motif);
    let mut pose = [KoiState::default(); COUNT];
    let mut last: Option<Box<[KoiState; COUNT]>> = None;
    let (mut size, mut travel, mut jump, mut bounded) = (0.0, 0.0, 0.0_f64, true);
    for tick in 0..720usize {
        let reading = syllable(tick as f64 / 60.0, level);
        voices.step((tick % 3 == 0).then_some(reading), false, &mut pose);
        bounded &= pose.iter().all(|p| p.x.is_finite() && p.y.is_finite() && p.x.abs() < 70.0 && p.y.abs() < 62.0);
        if let Some(old) = &last {
            let steps: Vec<f64> = old
                .iter()
                .zip(&pose)
                .filter(|(a, b)| a.d.min(b.d) > 0.05)
                .map(|(a, b)| (a.x - b.x).hypot(a.y - b.y))
                .collect();
            jump = steps.iter().copied().fold(jump, f64::max);
            if tick >= 180 && !steps.is_empty() {
                travel += steps.iter().sum::<f64>() / steps.len() as f64;
            }
        }
        last = Some(Box::new(pose));
        if tick >= 180 {
            size += outline(pose.iter().map(|p| (p.x, p.y, p.d)), 0.0, 0.0) / 540.0;
        }
    }
    format!(r#"{{"outline":{},"travel":{},"jump":{},"bounded":{bounded}}}"#, num(size), num(travel), num(jump))
}

fn manifest(name: &str, picks: &Json) -> Json {
    let bytes: &[u8] = match name {
        "neo" => include_bytes!("../../../themes/neo/manifest.json"),
        _ => include_bytes!("../../../themes/koi-pond/manifest.json"),
    };
    let mut m = Json::parse(bytes).unwrap();
    if *picks != Json::Null {
        if let Json::Object(entries) = &mut m {
            entries.push(("picks".into(), picks.clone()));
        }
    }
    m
}

fn input(steps: f32) -> [f32; INPUTS] {
    let mut v = [0.; INPUTS];
    v[5] = 1.;
    v[7] = steps;
    v
}

fn hero(theme: &Theme) -> Vec<[f32; 3]> {
    theme.rows().iter().take(HERO).map(|r| [r[0], r[1], r[2]]).collect()
}

/// Rook speaking through the full theme: "level" readings every 50 ms as the phone sends them. `held` holds one
/// level instead of syllables. Returns the outline of the outer 120 lit grains, travel and the largest jump.
fn speech(theme_name: &str, picks: &Json, level: f64, held: bool) -> String {
    let mut t = Theme::new();
    t.config(manifest(theme_name, picks));
    t.form("speaking");
    let mut last: Option<Vec<[f32; 3]>> = None;
    let (mut size, mut travel, mut jump, mut lit_min) = (0.0, 0.0, 0.0_f64, usize::MAX);
    for tick in 0..720usize {
        if tick % 3 == 0 {
            let v = if held { level } else { syllable(tick as f64 / 60.0, level) };
            t.form(&format!("level {v:.4}"));
        }
        t.step(&input(1.));
        let now = hero(&t);
        if tick >= 180 {
            if let Some(old) = &last {
                let steps: Vec<f64> = old
                    .iter()
                    .zip(&now)
                    .filter(|(a, b)| a[2].min(b[2]) > 0.05)
                    .map(|(a, b)| f64::from((a[0] - b[0]).hypot(a[1] - b[1])))
                    .collect();
                jump = steps.iter().copied().fold(jump, f64::max);
                if !steps.is_empty() {
                    travel += steps.iter().sum::<f64>() / steps.len() as f64;
                }
            }
            size += outline(now.iter().map(|p| (f64::from(p[0]), f64::from(p[1]), f64::from(p[2]))), 0.0, 0.0) / 540.0;
            lit_min = lit_min.min(now.iter().filter(|p| p[2] > 0.04).count());
        }
        last = Some(now);
    }
    format!(r#"{{"outline":{},"travel":{},"jump":{},"lit_min":{lit_min}}}"#, num(size), num(travel), num(jump))
}

/// The 50 ms motion audit: a day of states through the full theme, one step a tick. Reports the largest lit-grain
/// step per tick at steady state (80 ticks after each change) and during changes, the darkest tick, and a digest of
/// the rows so native and WebAssembly can be compared tick for tick.
fn audit(theme_name: &str, picks: &Json) -> String {
    let mut t = Theme::new();
    t.config(manifest(theme_name, picks));
    t.warm();
    let plan: &[(&str, usize)] = &[
        ("rest", 150),
        ("listening", 240),
        ("transcribing", 90),
        ("thinking", 900),
        ("speaking", 360),
        ("activity Read", 240),
        ("activity Bash", 240),
        ("activity WebSearch", 240),
        ("waiting", 180),
        ("error", 200),
        ("rest", 200),
        ("listening", 120),
        ("speaking", 120),
        ("rest", 200),
    ];
    let (mut steady, mut change, mut dark_lit) = (0.0_f64, 0.0_f64, usize::MAX);
    let (mut worst_state, mut digest) = (String::new(), 0.0_f64);
    // Per state: largest step, lit grain-steps over 9 px, all lit grain-steps.
    let mut per: Vec<(String, f64, usize, usize)> = Vec::new();
    let mut last: Option<Vec<[f32; 3]>> = None;
    let mut tick = 0usize;
    for &(state, ticks) in plan {
        t.form(state);
        for k in 0..ticks {
            if matches!(state, "listening" | "speaking") && tick % 3 == 0 {
                t.form(&format!("level {:.4}", syllable(tick as f64 / 60.0, 0.7)));
            }
            t.step(&input(1.));
            let now = hero(&t);
            if let Some(old) = &last {
                let steps: Vec<f64> = old
                    .iter()
                    .zip(&now)
                    .filter(|(a, b)| a[2].min(b[2]) > 0.05)
                    .map(|(a, b)| f64::from((a[0] - b[0]).hypot(a[1] - b[1])))
                    .collect();
                let step = steps.iter().copied().fold(0.0, f64::max);
                let key = format!("{}{}", state, if k < 80 { " (change)" } else { "" });
                let i = per.iter().position(|p| p.0 == key).unwrap_or_else(|| {
                    per.push((key, 0.0, 0, 0));
                    per.len() - 1
                });
                per[i].1 = per[i].1.max(step);
                per[i].2 += steps.iter().filter(|&&v| v > 9.0).count();
                per[i].3 += steps.len();
                if k >= 80 {
                    if step > steady {
                        steady = step;
                        worst_state = state.into();
                    }
                } else {
                    change = change.max(step);
                }
            }
            dark_lit = dark_lit.min(now.iter().filter(|p| p[2] > 0.04).count());
            for (i, p) in now.iter().enumerate().step_by(37) {
                digest += f64::from(p[0]) * (1.0 + i as f64 * 1e-3) + f64::from(p[1]) * 0.5 + f64::from(p[2]);
            }
            last = Some(now);
            tick += 1;
        }
    }
    let states: Vec<String> = per
        .iter()
        .map(|(k, max, over, all)| format!(r#"{}:[{},{over},{all}]"#, crate::json::quote(k), num(*max)))
        .collect();
    format!(
        r#"{{"ticks":{tick},"steady_jump":{},"steady_state":{},"change_jump":{},"lit_min":{dark_lit},"digest":{},"states":{{{}}}}}"#,
        num(steady),
        crate::json::quote(&worst_state),
        num(change),
        num(digest),
        states.join(",")
    )
}

/// One request as JSON: {"test": "koi_listen" | "koi_motif" | "speech" | "audit", ...}.
pub fn run(request: &str) -> String {
    let Some(r) = Json::parse(request.as_bytes()) else { return "null".into() };
    let level = f64::from(r["level"].number().unwrap_or(0.));
    let theme = r["theme"].text().unwrap_or("koi-pond");
    match r["test"].text() {
        Some("koi_listen") => koi_listen(),
        Some("koi_motif") => koi_motif(r["motif"].text().unwrap_or(""), level),
        Some("speech") => speech(theme, &r["picks"], level, r["held"] == Json::Bool(true)),
        Some("audit") => audit(theme, &r["picks"]),
        _ => "null".into(),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn rook_parity(ptr: *const u8, len: usize) -> *const u8 {
    static mut OUT: Vec<u8> = Vec::new();
    let answer = run(crate::text(ptr, len));
    let mut framed = (answer.len() as u32).to_le_bytes().to_vec();
    framed.extend_from_slice(answer.as_bytes());
    unsafe {
        OUT = framed;
        (*std::ptr::addr_of!(OUT)).as_ptr()
    }
}
