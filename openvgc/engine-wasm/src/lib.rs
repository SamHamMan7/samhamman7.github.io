//! openVGCengine (HibikiDev, MIT licence) for the browser.
//!
//! The functions the Python `vgc_engine` module (crates/engine-py) gives openVGCengine's glue, with the same names and
//! the same results, over wasm-bindgen. Sets arrive as JSON (the dicts engine-py takes). Built by
//! openvgc/build-engine-wasm.sh against the parity-patched engine (Champions Dec 2026 patch).

use engine_core::stats::Nature;
use engine_core::team::{self, MonSet, SetGender};
use engine_data::lookup;
use serde_json::Value;
use wasm_bindgen::prelude::*;

pub mod pool;

pub(crate) fn err(msg: impl Into<String>) -> JsError {
    JsError::new(&msg.into())
}

pub(crate) fn rules_of(format: Option<String>) -> Result<&'static engine_core::rules::Rules, JsError> {
    let f = match format.as_deref() {
        None | Some("") => engine_core::rules::Format::ChampionsMC,
        Some(id) => engine_core::rules::Format::from_id(id).ok_or_else(|| err(format!("unknown format {id:?}")))?,
    };
    Ok(engine_core::rules::Rules::of(f))
}

fn get_str(set: &Value, key: &str) -> String {
    match set.get(key) {
        Some(Value::String(s)) => s.clone(),
        _ => String::new(),
    }
}

/// engine-py parse_set, over a JSON object.
pub(crate) fn parse_set(set: &Value, rules: &engine_core::rules::Rules) -> Result<MonSet, JsError> {
    let species_name = get_str(set, "species");
    let species = lookup::species(&species_name).ok_or_else(|| err(format!("unknown species {species_name:?}")))?;
    let ability_name = get_str(set, "ability");
    let ability = if ability_name.is_empty() { 0 } else { lookup::ability(&ability_name).ok_or_else(|| err(format!("unknown ability {ability_name:?}")))? };
    let item_name = get_str(set, "item");
    let item = if item_name.is_empty() { 0 } else { lookup::item(&item_name).ok_or_else(|| err(format!("unknown item {item_name:?}")))? };
    let mut moves = [0u16; 4];
    let list: Vec<String> = match set.get("moves") {
        Some(Value::Array(a)) => a.iter().map(|v| v.as_str().unwrap_or("").to_string()).collect(),
        _ => Vec::new(),
    };
    if list.len() > 4 {
        return Err(err("a set has at most 4 moves"));
    }
    for (i, name) in list.iter().enumerate() {
        moves[i] = lookup::move_id(name).ok_or_else(|| err(format!("unknown move {name:?}")))?;
    }
    let mut ivs = [31u8; 6];
    if let Some(Value::Object(v)) = set.get("ivs") {
        for (i, key) in ["hp", "atk", "def", "spa", "spd", "spe"].iter().enumerate() {
            if let Some(x) = v.get(*key).and_then(|x| x.as_u64()) {
                if x > 31 {
                    return Err(err(format!("IVs are 0-31, got {key}={x}")));
                }
                ivs[i] = x as u8;
            }
        }
    }
    for name in &list {
        if let Some(Some(t)) = lookup::hidden_power_named_type(name) {
            let from_ivs = team::hidden_power(ivs).0;
            if from_ivs != t {
                return Err(err(format!("{name:?} with IVs {ivs:?}: those IVs give Hidden Power {from_ivs:?}")));
            }
        }
    }
    let nature_name = get_str(set, "nature");
    let nature_name = if nature_name.is_empty() { "hardy".to_string() } else { lookup::to_id(&nature_name) };
    let nature = Nature::from_id(&nature_name).ok_or_else(|| err(format!("unknown nature {nature_name:?}")))?;
    let mut stat_points = [0u8; 6];
    let max_invest = if rules.stat_formula == engine_core::rules::StatFormula::ChampionsPoints { 32 } else { 255 };
    if let Some(Value::Object(evs)) = set.get("evs") {
        for (i, key) in ["hp", "atk", "def", "spa", "spd", "spe"].iter().enumerate() {
            if let Some(p) = evs.get(*key).and_then(|x| x.as_u64()) {
                if p > max_invest {
                    return Err(err(format!("evs are 0-{max_invest} in this format, got {key}={p}")));
                }
                stat_points[i] = p as u8;
            }
        }
    }
    let gender = match get_str(set, "gender").as_str() {
        "M" => SetGender::Male,
        "F" => SetGender::Female,
        "N" => SetGender::Genderless,
        "" => SetGender::Unspecified,
        g => return Err(err(format!("unknown gender {g:?} (M, F, N or empty)"))),
    };
    let happiness = set.get("happiness").and_then(|v| v.as_u64()).map_or(255, |h| h.min(255) as u8);
    let tera_type = match set.get("teraType") {
        Some(Value::String(name)) if !name.is_empty() => {
            Some(engine_data::type_chart::Type::from_name(name).ok_or_else(|| err(format!("unknown teraType {name:?}")))?)
        }
        _ => required_tera_type(species),
    };
    let dynamax_level = set.get("dynamaxLevel").and_then(|v| v.as_u64()).map_or(10, |x| x.min(10) as u8);
    let gigantamax = set.get("gigantamax").and_then(|v| v.as_bool()).unwrap_or(false);
    Ok(MonSet { species, ability, item, moves, nature, stat_points, ivs, gender, happiness, tera_type, dynamax_level, gigantamax })
}

pub(crate) fn required_tera_type(species: u16) -> Option<engine_data::type_chart::Type> {
    use engine_data::species_table::species_ids::*;
    use engine_data::type_chart::Type;
    match species {
        OGERPON | OGERPONTEALTERA => Some(Type::Grass),
        OGERPONWELLSPRING | OGERPONWELLSPRINGTERA => Some(Type::Water),
        OGERPONHEARTHFLAME | OGERPONHEARTHFLAMETERA => Some(Type::Fire),
        OGERPONCORNERSTONE | OGERPONCORNERSTONETERA => Some(Type::Rock),
        TERAPAGOS | TERAPAGOSTERASTAL | TERAPAGOSSTELLAR => Some(Type::Stellar),
        _ => None,
    }
}

#[wasm_bindgen]
pub fn lookup(kind: &str, name: &str) -> Result<u16, JsError> {
    Ok(match kind {
        "species" => lookup::species(name),
        "move" => lookup::move_id(name).filter(|&m| engine_data::moves_table::ported(m)),
        "zmove" => lookup::move_id(name),
        "item" => lookup::item(name),
        "ability" => lookup::ability(name),
        _ => return Err(err(format!("unknown lookup kind {kind:?}"))),
    }
    .unwrap_or(0))
}

/// [type1, type2] (0 = none, else type index + 1), as engine-py species_types. `ability` < 0: the species' own types.
#[wasm_bindgen]
pub fn species_types(species: u16, format: Option<String>, ability: i32, item: u16) -> Result<Vec<i32>, JsError> {
    let rules = rules_of(format)?;
    let t = if ability >= 0 {
        let t = engine_core::mon::species_types_for(rules, species, ability as u16, item);
        [t[0], t[1]]
    } else {
        rules.species_data(species).types
    };
    Ok(vec![t[0].map_or(0, |t| t as i32 + 1), t[1].map_or(0, |t| t as i32 + 1)])
}

/// [max HP, Atk, Def, SpA, SpD, Spe] of a set (JSON, as engine-py's dict) built as `species`.
#[wasm_bindgen]
pub fn set_stats(set_json: &str, species: u16, format: Option<String>) -> Result<Vec<u16>, JsError> {
    let rules = rules_of(format)?;
    let v: Value = serde_json::from_str(set_json).map_err(|e| err(e.to_string()))?;
    let mut parsed = parse_set(&v, rules)?;
    parsed.species = species;
    let mon = engine_core::team::build_mon_in(rules, &parsed);
    Ok(vec![mon.max_hp, mon.stats[0], mon.stats[1], mon.stats[2], mon.stats[3], mon.stats[4]])
}

#[wasm_bindgen]
pub fn species_ability(species: u16) -> u16 {
    engine_data::species_table::get(species).abilities[0]
}

#[wasm_bindgen]
pub fn move_target(move_id: u16) -> String {
    format!("{:?}", engine_data::moves_table::get(move_id).target).to_lowercase()
}

#[wasm_bindgen]
pub fn move_category(move_id: u16) -> String {
    format!("{:?}", engine_data::moves_table::get(move_id).category).to_lowercase()
}

#[wasm_bindgen]
pub fn move_choice_target(move_id: u16) -> String {
    format!("{:?}", engine_data::moves_table::get(move_id).choice_target).to_lowercase()
}

#[wasm_bindgen]
pub fn max_pp(move_id: u16, format: Option<String>) -> Result<u8, JsError> {
    Ok(rules_of(format)?.max_pp(move_id))
}

#[wasm_bindgen]
pub fn mega_forme(item: u16, species: u16, moves: Vec<u16>, format: Option<String>) -> Result<u16, JsError> {
    Ok(engine_core::items::mega_forme(item, species, &moves, rules_of(format)?.dragon_ascent_mega).unwrap_or(0))
}

#[wasm_bindgen]
pub fn z_capable(item: u16, species: u16, moves: Vec<u16>, format: Option<String>) -> Result<bool, JsError> {
    Ok(engine_obs::z_capable_sheet(rules_of(format)?, item, species, &moves))
}

#[wasm_bindgen]
pub fn z_move_of(item: u16, species: u16, base_move: u16, format: Option<String>) -> Result<u16, JsError> {
    Ok(engine_obs::z_move_of_sheet(rules_of(format)?, item, species, base_move).unwrap_or(0))
}

#[wasm_bindgen]
pub fn z_base_move(z_move: u16) -> u16 {
    use engine_data::z_table::{Crystal, Z_CRYSTALS};
    Z_CRYSTALS
        .iter()
        .find_map(|&(_, c)| match c {
            Crystal::Signature { base_move, z_move: z, .. } if z == z_move && z != 0 => Some(base_move),
            _ => None,
        })
        .unwrap_or(0)
}

/// engine-py's module constants, as a JSON object.
#[wasm_bindgen]
pub fn constants() -> String {
    use engine_core::legal;
    serde_json::json!({
        "OBS_VERSION": engine_obs::OBS_VERSION,
        "CALC_FEATURES": engine_core::calc::CALC_FEATURES,
        "ENGINE_BUILD": option_env!("VGC_ENGINE_BUILD"),
        "FIELD_FEATURES": engine_obs::FIELD_FEATURES,
        "MON_TOKENS": engine_obs::MON_TOKENS,
        "MON_IDS": engine_obs::MON_IDS,
        "MON_FEATURES": engine_obs::MON_FEATURES,
        "HISTORY_LEN": engine_obs::HISTORY_LEN,
        "EVENT_FIELDS": engine_obs::EVENT_FIELDS,
        "SPECIES_VOCAB": engine_obs::SPECIES_VOCAB,
        "ITEM_VOCAB": engine_obs::ITEM_VOCAB,
        "ABILITY_VOCAB": engine_obs::ABILITY_VOCAB,
        "MOVE_VOCAB": engine_obs::MOVE_VOCAB,
        "TYPE_VOCAB": engine_obs::TYPE_VOCAB,
        "SLOT_ACTIONS": legal::SLOT_ACTIONS,
        "SWITCH_BASE": legal::SWITCH_BASE,
        "PASS_ACTION": legal::PASS_ACTION,
        "ROSTER_SIZE": engine_obs::ROSTER_SIZE,
        "BROUGHT_SIZE": engine_obs::BROUGHT_SIZE,
    })
    .to_string()
}
