use crate::json::Json;
use std::sync::OnceLock;

fn devs() -> &'static Json {
    static DEVS: OnceLock<Json> = OnceLock::new();
    DEVS.get_or_init(|| Json::parse(include_bytes!("../../../themes/devs/manifest.json")).unwrap())
}

// Matches Look in dust.wgsl. Each RGB triplet occupies one uniform row.
pub type Look = [[f32; 4]; 51];
pub struct Pack {
    pub look: Look,
    custom: Json,
    koi: bool,
    motifs: Vec<crate::koi::voices::Motif>,
    neo: bool,
    neo_rests: Vec<bool>,
    voices: Vec<crate::neo::voices::Voice>,
    /// The thinking forms in turn order. Devs and Koi Pond put their anchor between them; Neo has none.
    thinking: Vec<&'static str>,
    looseness: f64,
}

/// The names that the manifest's `picks` gives one icon category: one name, or a list taken in turn.
fn picks<'a>(custom: &'a Json, category: &str) -> Vec<&'a str> {
    let v = &custom["picks"][category];
    v.list().unwrap_or(std::slice::from_ref(v)).iter().filter_map(Json::text).collect()
}

/// The picked variants of one category that `named` knows, in order. With none, the theme as shipped.
fn picked<T>(custom: &Json, category: &str, named: impl Fn(&str) -> Option<T>, shipped: Vec<T>) -> Vec<T> {
    let list: Vec<T> = picks(custom, category).into_iter().filter_map(named).collect();
    if list.is_empty() {
        shipped
    } else {
        list
    }
}

/// The thinking form that a picked name draws in each theme.
fn thinking_form(koi: bool, neo: bool, name: &str) -> Option<&'static str> {
    Some(match (koi, neo, name) {
        (true, _, "pagoda-lantern") => "lattice",
        (true, _, "paper-orb") => "astrolabe",
        (_, true, "octahedron") => "rook",
        (_, true, "synthesis") => "lattice",
        (_, true, "rosette") => "astrolabe",
        (false, false, "lattice") => "lattice",
        (false, false, "astrolabe") => "astrolabe",
        (false, false, "spinner") => "spinner2_a",
        _ => return None,
    })
}

#[derive(Default, Clone, Copy)]
pub struct Form {
    pub spin: Option<f32>,
    pub tilt: Option<f32>,
    pub persp: Option<f32>,
}

fn color(row: &mut [f32; 4], value: &Json) {
    if let Some([r, g, b]) = value.list() {
        if let (Some(r), Some(g), Some(b)) = (r.number(), g.number(), b.number()) {
            row[..3].copy_from_slice(&[r, g, b]);
        }
    }
}
fn tones(rows: &mut [[f32; 4]], value: &Json) {
    for (row, v) in rows
        .iter_mut()
        .take(3)
        .zip(value.list().unwrap_or_default())
    {
        color(row, v);
    }
}

fn apply(rows: &mut Look, look: &Json) {
    let dark = &look["dark"];
    let light = &look["light"];
    tones(rows, &dark["tones_lin"]);
    for (i, key) in ["accent_lin", "ember_lin", "spark_lin"].iter().enumerate() {
        color(&mut rows[3 + i], &dark[key]);
    }
    for (i, key) in [
        "amber_far",
        "amber_mid",
        "amber_near",
        "sparkle_core",
        "accent_rgb",
        "shadow_rgb",
    ]
    .iter()
    .enumerate()
    {
        color(&mut rows[6 + i], &light[key]);
    }
    for hue in look["hues"].list().unwrap_or_default() {
        let Some(i) = ["codex", "antigravity", "claude"]
            .iter()
            .position(|k| Some(*k) == hue["agent"].text())
        else {
            continue;
        };
        tones(&mut rows[12 + 3 * i..], &hue["tones_lin"]);
        tones(&mut rows[21 + 3 * i..], &hue["light"]);
        for (j, key) in ["spark_lin", "light_spark", "bridge_lin", "light_bridge"]
            .iter()
            .enumerate()
        {
            color(&mut rows[30 + j * 3 + i], &hue[key]);
        }
    }
    color(&mut rows[42], &look["bloom_tint"]);
    color(&mut rows[43], &look["highlight_target"]);
    for (i, keys) in [
        [
            "sprite_base_px",
            "sprite_span_px",
            "sprite_floor_px",
            "sprite_far_floor_px",
        ],
        ["gaussian_k", "spark_k", "sparkle_fraction", "sparkle_boost"],
        [
            "twinkle_rate",
            "energy_gain",
            "depth_size_gain",
            "spark_radius_px",
        ],
        [
            "bloom_strength",
            "bloom_threshold",
            "bloom_knee",
            "tonemap_exposure",
        ],
        [
            "highlight_knee",
            "highlight_cap",
            "blue_max_share",
            "rest_every",
        ],
        ["glint_strength", "streak_strength", "dither_strength", ""],
    ]
    .iter()
    .enumerate()
    {
        for (j, key) in keys.iter().enumerate() {
            if let Some(v) = look[key].number() {
                rows[44 + i][j] = v.max(0.);
            }
        }
    }
    for (i, k) in ["size_gain", "shadow_scale", "shadow_alpha"]
        .iter()
        .enumerate()
    {
        if let Some(v) = light[k].number() {
            rows[50][i] = v.max(0.);
        }
    }
    if let Some([x, y]) = light["shadow_offset_px"].list() {
        if let (Some(x), Some(y)) = (x.number(), y.number()) {
            rows[42][3] = x;
            rows[43][3] = y;
        }
    }
}

impl Pack {
    pub fn new(custom: Json) -> Option<Self> {
        if custom != Json::Null && custom["kind"].text() != Some("points") {
            return None;
        }
        let koi = custom["choreography"].text() == Some("koi_pond");
        let neo = custom["choreography"].text() == Some("neo");
        let forced_b = std::env::var("ROOK_NEO_REST")
            .ok()
            .is_some_and(|v| v.eq_ignore_ascii_case("b"));
        let rest_b = custom["rest_variant"]
            .text()
            .is_some_and(|v| v.eq_ignore_ascii_case("b"));
        // Option B, the Horizon Halo, or Option A, the Mobius crescent.
        let rest_named = |name: &str| match name {
            "horizon-halo" | "b" => Some(true),
            "mobius-crescent" | "a" => Some(false),
            _ => None,
        };
        let neo_rests = if !neo {
            vec![false]
        } else if forced_b {
            vec![true]
        } else {
            picked(&custom, "rest", rest_named, vec![rest_b])
        };
        let speaking = custom["speaking_form"].text().and_then(crate::neo::voices::Voice::named).unwrap_or_default();
        let voices = if neo {
            picked(&custom, "speaking", crate::neo::voices::Voice::named, vec![speaking])
        } else {
            vec![speaking]
        };
        let looseness = f64::from(custom["looseness"].number().unwrap_or(1.).clamp(0., 3.));
        // One name, or a list that takes turns. An empty list keeps the default icon.
        let motif = &custom["states"]["speaking"]["motif"];
        let shipped: Vec<_> = motif
            .list()
            .unwrap_or(std::slice::from_ref(motif))
            .iter()
            .filter_map(|name| crate::koi::voices::Motif::named(name.text()?))
            .collect();
        let motifs = if koi {
            let named = |name: &str| crate::koi::voices::Motif::named(&name.replace('-', "_"));
            picked(&custom, "speaking", named, shipped)
        } else {
            shipped
        };
        let shipped = if koi {
            vec!["lattice"]
        } else if neo {
            vec!["rook", "lattice", "astrolabe"]
        } else {
            crate::thinking::THINK[1..].to_vec()
        };
        let thinking = picked(&custom, "thinking", |name| thinking_form(koi, neo, name), shipped);
        let mut look = [[0.; 4]; 51];
        apply(&mut look, &devs()["look"]);
        apply(&mut look, &custom["look"]);
        look[49][3] = if koi {
            8.
        } else if neo {
            NEO_STYLE
        } else {
            std::env::var("ROOK_LOOP_STYLE")
                .ok()
                .and_then(|v| loop_style(&v))
                .unwrap_or(6.)
        };
        Some(Self {
            look,
            custom,
            koi,
            motifs,
            neo,
            neo_rests,
            voices,
            thinking,
            looseness,
        })
    }
    pub fn is_koi(&self) -> bool {
        self.koi
    }
    /// The Koi Pond Speaking icons that the theme names, in turn order.
    pub fn motifs(&self) -> &[crate::koi::voices::Motif] {
        &self.motifs
    }
    pub fn is_neo(&self) -> bool {
        self.neo
    }
    #[cfg(test)]
    pub fn neo_rest_b(&self) -> bool {
        self.neo_rests[0]
    }
    /// The Neo Rest designs that the theme picked, in turn order: true is Option B.
    pub fn neo_rests(&self) -> &[bool] {
        &self.neo_rests
    }
    /// The first Neo Speaking sculpture that the theme picked. No name, or an unknown one, gives the Crown.
    #[cfg(test)]
    pub fn speaking(&self) -> crate::neo::voices::Voice {
        self.voices[0]
    }
    /// The Neo Speaking sculptures that the theme picked, in turn order.
    pub fn voices(&self) -> &[crate::neo::voices::Voice] {
        &self.voices
    }
    /// Slack in the hold that Neo's grains have on their seats: 0 is rigid, 1 is the default.
    pub fn looseness(&self) -> f64 {
        self.looseness
    }
    /// Grains in Rook's own hero form before the orbit trails begin.
    pub fn hero_grains(&self) -> usize {
        if self.neo {
            crate::neo::common::COUNT
        } else {
            640
        }
    }
    pub fn form(&self, name: &str) -> Form {
        let f = self.entry("forms", name);
        Form {
            spin: f["spin"].number(),
            tilt: f["tilt"].number().or(f["pitch"].number()),
            persp: f["persp"].number().filter(|v| *v > 0.),
        }
    }
    fn entry(&self, group: &str, key: &str) -> &Json {
        let v = &self.custom[group][key];
        if *v == Json::Null {
            &devs()[group][key]
        } else {
            v
        }
    }
    pub fn maps_activity(&self, key: &str) -> bool {
        self.custom["states"][key] != Json::Null || self.custom["icons"][key] != Json::Null
    }
    pub fn state<'a>(&'a self, key: &'a str, turn: usize) -> &'a str {
        let state = self.entry("states", key);
        let icon = choice(state, turn).unwrap_or(key);
        choice(self.entry("icons", icon), turn).unwrap_or(icon)
    }
    pub fn thinking(&self, ticks: u64) -> &str {
        let state = self.entry("states", "thinking");
        let period = (state["turn"].number().unwrap_or(if self.koi || self.neo { 6. } else { 4. }) * 60.)
            .round()
            .max(1.) as u64;
        let turn = (ticks / period) as usize;
        let other = self.thinking[(turn / 2) % self.thinking.len()];
        if self.koi {
            // Every thinking turn starts with Dual Koi Current ("rook") and takes turns with one lantern:
            // N3 Pagoda Lantern ("lattice") as shipped, or N1 Paper Orb ("astrolabe") when picked.
            // Picking both puts the koi between them, so two lanterns never transition into each other.
            return if turn % 2 == 0 { "rook" } else { other };
        }
        if self.neo {
            // Neo rotates its thinking forms: as shipped Octahedron ("rook"),
            // Synthesis ("lattice"), and Wave-Ring Rosette ("astrolabe").
            return self.thinking[turn % self.thinking.len()];
        }
        let key = if turn % 2 == 0 {
            state["rook"].text().unwrap_or(crate::thinking::THINK[0])
        } else {
            other
        };
        choice(self.entry("icons", key), turn).unwrap_or(key)
    }
}
/// The style number that routes Rook's hero grains through Neo's 1,792-grain path in dust.wgsl.
pub const NEO_STYLE: f32 = 9.;
/// Resting-loop styles. Look row 49, w. Style 6, classic lit, is the default.
/// Style 0, classic, is the loop that shipped before it.
pub fn loop_style(name: &str) -> Option<f32> {
    Some(match name {
        "classic" | "0" | "today" => 0.,
        "" | "e" | "lit" => 6.,
        _ => return None,
    })
}
fn choice(v: &Json, turn: usize) -> Option<&str> {
    v.text()
        .or(v["form"].text())
        .or(v["icon"].text())
        .or_else(|| {
            let items = v["cycle"].list()?;
            items.get(turn % items.len().max(1))?.text()
        })
}
