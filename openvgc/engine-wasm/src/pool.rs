//! engine-py's `BattlePool` (crates/engine-py/src/lib.rs) for the browser: the same methods, names and semantics.
//!
//! Differences from the Python class, all at the boundary:
//! - dict/list arguments arrive as JSON strings (the same shapes the Python glue passes);
//! - numpy out-arrays are typed arrays (`&mut [T]`: wasm-bindgen copies them in and back out); bool arrays are Uint8Array;
//! - lists of tuples are flat typed arrays or JSON (documented per method); u64 seeds are BigInt;
//! - no rayon (battles run one after another);
//! - an engine panic cannot be caught on wasm32 (panic = abort): it traps (a JS `RuntimeError`), the pool object is
//!   left unusable and `last_panic()` returns the message. Python would mark that one battle failed and go on.
use crate::{err, parse_set};
use engine_core::action::JointAction;
use engine_core::battle::Battle;
use engine_core::legal::{self, SideMask, SLOT_ACTIONS};
use engine_core::pending::Pending;
use engine_core::stats::Nature;
use engine_core::team::{self, MonSet, SetGender};
use engine_data::lookup;
use engine_obs::{ObsContext, SheetMon, TeamSheet, BROUGHT_SIZE, ROSTER_SIZE};
use serde_json::{json, Value};
use std::cell::RefCell;
use wasm_bindgen::prelude::*;

type R<T> = Result<T, JsError>;

thread_local! {
    static LAST_PANIC: RefCell<String> = const { RefCell::new(String::new()) };
}

/// Install a panic hook that keeps the message (read it with `last_panic()` after a trap).
#[wasm_bindgen(start)]
pub fn start() {
    std::panic::set_hook(Box::new(|info| {
        let msg = info.to_string();
        LAST_PANIC.with(|p| *p.borrow_mut() = msg);
    }));
}

/// The message of the last engine panic (a trapped call), or "".
#[wasm_bindgen]
pub fn last_panic() -> String {
    LAST_PANIC.with(|p| p.borrow().clone())
}

// ---------------------------------------------------------------------------------------------------------------
// JSON extraction with pyo3's rules: ints accept bools (Python bool is an int), floats accept ints, None is absent.

pub(crate) trait FromJson: Sized {
    fn from_json(v: &Value) -> Option<Self>;
}

macro_rules! int_from_json {
    ($($t:ty),*) => {$(
        impl FromJson for $t {
            fn from_json(v: &Value) -> Option<Self> {
                match v {
                    Value::Bool(b) => Some(*b as u8 as $t),
                    Value::Number(n) => {
                        if let Some(x) = n.as_i64() { <$t>::try_from(x).ok() } else if let Some(x) = n.as_u64() { <$t>::try_from(x).ok() } else { None }
                    }
                    _ => None,
                }
            }
        }
    )*};
}
int_from_json!(u8, u16, u32, u64, i8, i16, i32, i64, usize);

impl FromJson for bool {
    fn from_json(v: &Value) -> Option<Self> {
        v.as_bool()
    }
}
impl FromJson for f64 {
    fn from_json(v: &Value) -> Option<Self> {
        match v {
            Value::Bool(b) => Some(*b as u8 as f64),
            _ => v.as_f64(),
        }
    }
}
impl FromJson for String {
    fn from_json(v: &Value) -> Option<Self> {
        v.as_str().map(str::to_string)
    }
}
impl<T: FromJson> FromJson for Option<T> {
    fn from_json(v: &Value) -> Option<Self> {
        if v.is_null() { Some(None) } else { T::from_json(v).map(Some) }
    }
}
impl<T: FromJson> FromJson for Vec<T> {
    fn from_json(v: &Value) -> Option<Self> {
        v.as_array()?.iter().map(T::from_json).collect()
    }
}
impl<T: FromJson + Copy + Default, const N: usize> FromJson for [T; N] {
    fn from_json(v: &Value) -> Option<Self> {
        let a = v.as_array()?;
        if a.len() != N {
            return None;
        }
        let mut out = [T::default(); N];
        for (o, x) in out.iter_mut().zip(a) {
            *o = T::from_json(x)?;
        }
        Some(out)
    }
}
macro_rules! tuple_from_json {
    ($n:literal; $($t:ident $i:tt),*) => {
        impl<$($t: FromJson),*> FromJson for ($($t,)*) {
            fn from_json(v: &Value) -> Option<Self> {
                let a = v.as_array()?;
                if a.len() != $n { return None; }
                Some(($($t::from_json(&a[$i])?,)*))
            }
        }
    };
}
tuple_from_json!(2; A 0, B 1);
tuple_from_json!(3; A 0, B 1, C 2);
tuple_from_json!(5; A 0, B 1, C 2, D 3, E 4);
tuple_from_json!(6; A 0, B 1, C 2, D 3, E 4, F 5);

fn present<'a>(d: &'a Value, key: &str) -> Option<&'a Value> {
    d.get(key).filter(|v| !v.is_null())
}

fn req<T: FromJson>(d: &Value, key: &str) -> R<T> {
    let v = d.get(key).ok_or_else(|| err(format!("load_state: missing `{key}`")))?;
    T::from_json(v).ok_or_else(|| err(format!("load_state: `{key}` has the wrong type: {v}")))
}

fn opt<T: FromJson>(d: &Value, key: &str) -> R<Option<T>> {
    match present(d, key) {
        Some(v) => Ok(Some(T::from_json(v).ok_or_else(|| err(format!("load_state: `{key}` has the wrong type: {v}")))?)),
        None => Ok(None),
    }
}

fn set_opt<T: FromJson>(d: &Value, key: &str, field: &mut T) -> R<()> {
    if let Some(v) = opt::<T>(d, key)? {
        *field = v;
    }
    Ok(())
}

fn parse_json(s: &str, what: &str) -> R<Value> {
    serde_json::from_str(s).map_err(|e| err(format!("{what}: bad JSON: {e}")))
}

fn arg<T: FromJson>(s: &str, what: &str) -> R<T> {
    let v = parse_json(s, what)?;
    T::from_json(&v).ok_or_else(|| err(format!("{what}: wrong shape: {v}")))
}

fn check_len<T>(s: &[T], len: usize, name: &str) -> R<()> {
    if s.len() != len {
        return Err(err(format!("{name} has {} elements, expected {len}", s.len())));
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Team {
    sets: [MonSet; ROSTER_SIZE],
    sheet: TeamSheet,
    format: engine_core::rules::Format,
}

#[derive(Clone, Copy)]
struct Slot {
    battle: Battle,
    ctx: ObsContext,
    failed: bool,
    guesses: [Option<[engine_obs::FoeGuess; 4]>; 2],
}

#[wasm_bindgen]
pub struct BattlePool {
    slots: Vec<Option<Slot>>,
    teams: Vec<Team>,
    errors: Vec<String>,
}

fn moot_z(mask: &SideMask, k: usize, (index, g): (usize, bool)) -> (usize, bool) {
    let m = &mask.slots[k];
    (index, g && !(!m.mega && m.z_moves != 0 && !m.allows_gimmick(index)))
}

#[wasm_bindgen]
impl BattlePool {
    #[wasm_bindgen(constructor)]
    pub fn new(n: usize) -> BattlePool {
        BattlePool { slots: vec![None; n], teams: Vec::new(), errors: Vec::new() }
    }

    /// Python `len(pool)`.
    pub fn len(&self) -> usize {
        self.slots.len()
    }

    pub fn is_empty(&self) -> bool {
        self.slots.is_empty()
    }

    /// `sets_json`: a JSON list of 6 set objects (engine-py's set dicts). Returns the team id.
    pub fn register_team(&mut self, sets_json: &str, format: Option<String>) -> R<usize> {
        let format = match format.as_deref() {
            None | Some("") => engine_core::rules::Format::ChampionsMC,
            Some(id) => engine_core::rules::Format::from_id(id).ok_or_else(|| err(format!("unknown format {id:?}")))?,
        };
        let rules = engine_core::rules::Rules::of(format);
        let sets = parse_json(sets_json, "register_team")?;
        let sets = sets.as_array().ok_or_else(|| err("register_team: a list of sets"))?;
        if sets.len() != ROSTER_SIZE {
            return Err(err(format!("a team has {ROSTER_SIZE} sets, got {}", sets.len())));
        }
        let mut parsed = [MonSet { species: 0, ability: 0, item: 0, moves: [0; 4], nature: Nature::neutral(), stat_points: [0; 6], ivs: [31; 6],
                                   gender: SetGender::Unspecified, happiness: 255, tera_type: None, dynamax_level: 10, gigantamax: false }; ROSTER_SIZE];
        let mut sheet = TeamSheet::default();
        for (i, s) in sets.iter().enumerate() {
            if !s.is_object() {
                return Err(err(format!("set {i}: not an object")));
            }
            let set = parse_set(s, rules)?;
            if let Some(what) = team::unsupported(&set) {
                return Err(err(format!("set {i}: {what}")));
            }
            let ability = if set.ability == 0 { rules.species_data(set.species).abilities[0] } else { set.ability };
            let tera_type = if rules.terastallization {
                set.tera_type.or(rules.species_data(set.species).types[0]).map_or(0, |t| t as u8 + 1)
            } else {
                0
            };
            sheet.mons[i] = SheetMon { species: set.species, item: set.item, ability, moves: set.moves, tera_type };
            parsed[i] = set;
        }
        self.teams.push(Team { sets: parsed, sheet, format });
        Ok(self.teams.len() - 1)
    }

    /// `out`: Int32Array of ROSTER_SIZE * MON_IDS.
    pub fn sheet_ids(&self, team: usize, out: &mut [i32], as_opponent: bool, open: bool, closed: bool) -> R<()> {
        let t = self.teams.get(team).ok_or_else(|| err(format!("unknown team id {team}")))?;
        let rules = engine_core::rules::Rules::of(t.format);
        let known = !as_opponent || (!closed && (rules.open_team_sheets || open));
        check_len(out, ROSTER_SIZE * engine_obs::MON_IDS, "out")?;
        out.fill(0);
        for (r, m) in t.sheet.mons.iter().enumerate() {
            let row = &mut out[r * engine_obs::MON_IDS..(r + 1) * engine_obs::MON_IDS];
            row[engine_obs::mon_id::SPECIES] = m.species as i32;
            if known {
                row[engine_obs::mon_id::ITEM] = m.item as i32;
                row[engine_obs::mon_id::ABILITY] = engine_obs::obs_ability(m.ability);
                for k in 0..4 {
                    row[engine_obs::mon_id::MOVES + k] = m.moves[k] as i32;
                }
            }
            let types = rules.species_data(m.species).types;
            for k in 0..2 {
                row[engine_obs::mon_id::TYPES + k] = types[k].map_or(0, |t| t as i32 + 1);
            }
            if known {
                row[engine_obs::mon_id::TERA_TYPE] = m.tera_type as i32;
            }
        }
        Ok(())
    }

    /// `teams`: flat [team0, team1] per battle; `bring`: flat 2*BROUGHT_SIZE sheet indices per battle; `seeds`: BigUint64Array.
    pub fn reset(&mut self, indices: Vec<u32>, teams: Vec<u32>, bring: Vec<u8>, seeds: Vec<u64>) -> R<()> {
        let n = indices.len();
        if teams.len() != 2 * n || bring.len() != 2 * BROUGHT_SIZE * n || seeds.len() != n {
            return Err(err("reset: indices, teams, bring and seeds must have the same length"));
        }
        for k in 0..n {
            let i = indices[k] as usize;
            if i >= self.slots.len() {
                return Err(err(format!("pool index {i} out of range")));
            }
            let pair = [teams[2 * k] as usize, teams[2 * k + 1] as usize];
            let format = self.teams.get(pair[0]).ok_or_else(|| err(format!("unknown team id {}", pair[0])))?.format;
            if self.teams.get(pair[1]).map(|t| t.format) != Some(format) {
                return Err(err(format!("teams {} and {} are not of one format", pair[0], pair[1])));
            }
            let rules = engine_core::rules::Rules::of(format);
            let mut sides = Vec::with_capacity(2);
            let mut ctx = ObsContext::default();
            for side in 0..2 {
                let t = self.teams.get(pair[side]).ok_or_else(|| err(format!("unknown team id {}", pair[side])))?;
                let mut b = [0u8; BROUGHT_SIZE];
                b.copy_from_slice(&bring[(2 * k + side) * BROUGHT_SIZE..(2 * k + side + 1) * BROUGHT_SIZE]);
                let mut seen = [false; ROSTER_SIZE];
                for &r in &b {
                    if r as usize >= ROSTER_SIZE || seen[r as usize] {
                        return Err(err(format!("bring must be 4 distinct sheet indices 0-5, got {b:?}")));
                    }
                    seen[r as usize] = true;
                }
                sides.push(team::build_side(b.map(|r| team::build_mon_in(rules, &t.sets[r as usize]))));
                ctx.sheets[side] = t.sheet;
                ctx.brought[side] = b;
            }
            self.slots[i] = Some(Slot { battle: team::new_battle_in(format, [sides[0], sides[1]], seeds[k]), ctx, failed: false, guesses: [None; 2] });
        }
        Ok(())
    }

    /// Out-arrays for every battle of the pool: field n*FIELD_FEATURES, mon_ids n*MON_TOKENS*MON_IDS,
    /// mon_features n*MON_TOKENS*MON_FEATURES, history n*HISTORY_LEN*EVENT_FIELDS.
    pub fn observe(&self, side: u8, field: &mut [f32], mon_ids: &mut [i32], mon_features: &mut [f32], history: &mut [i32]) -> R<()> {
        if side > 1 {
            return Err(err("side is 0 or 1"));
        }
        let n = self.slots.len();
        let [fs, is, ms, hs] = engine_obs::BUFFER_SIZES;
        check_len(field, n * fs, "field")?;
        check_len(mon_ids, n * is, "mon_ids")?;
        check_len(mon_features, n * ms, "mon_features")?;
        check_len(history, n * hs, "history")?;
        for (i, slot) in self.slots.iter().enumerate() {
            let (f, ids, feats, hist) = (&mut field[i * fs..(i + 1) * fs], &mut mon_ids[i * is..(i + 1) * is],
                                         &mut mon_features[i * ms..(i + 1) * ms], &mut history[i * hs..(i + 1) * hs]);
            match slot {
                Some(s) => engine_obs::encode(&s.battle, &s.ctx, side, engine_obs::ObsBuffers { field: f, mon_ids: ids, mon_features: feats, history: hist }),
                None => {
                    f.fill(0.0);
                    ids.fill(0);
                    feats.fill(0.0);
                    hist.fill(0);
                }
            }
        }
        Ok(())
    }

    /// `guesses_json`: per index, a list of up to 4 [nature, [6 stat points], ability].
    pub fn set_guesses(&mut self, indices: Vec<u32>, side: u8, guesses_json: &str) -> R<()> {
        let guesses: Vec<Vec<(String, [u8; 6], String)>> = arg(guesses_json, "set_guesses")?;
        if indices.len() != guesses.len() || side > 1 {
            return Err(err("set_guesses: indices and guesses must have the same length, side 0 or 1"));
        }
        for (&i, mons) in indices.iter().zip(&guesses) {
            let i = i as usize;
            let Some(slot) = self.slots.get_mut(i).ok_or_else(|| err(format!("pool index {i} out of range")))?.as_mut() else { continue };
            if mons.len() > 4 {
                return Err(err("set_guesses: at most four mons a battle"));
            }
            let rules = slot.battle.rules();
            let mut out = [engine_obs::FoeGuess::default(); 4];
            for (k, (nature, points, ability)) in mons.iter().enumerate() {
                let mut mon = slot.battle.sides[1 - side as usize].mons[k];
                let nature_id = if nature.is_empty() { "hardy".to_string() } else { lookup::to_id(nature) };
                mon.nature = Nature::from_id(&nature_id).ok_or_else(|| err(format!("unknown nature {nature:?}")))?;
                mon.stat_points = *points;
                mon.recalc_stats(rules, rules.species_data(mon.species).base_stats);
                let ability = if ability.is_empty() { 0 } else { lookup::ability(ability).ok_or_else(|| err(format!("unknown ability {ability:?}")))? };
                out[k] = engine_obs::FoeGuess { max_hp: mon.max_hp, stats: mon.stats, ability };
            }
            slot.guesses[side as usize] = Some(out);
        }
        Ok(())
    }

    /// `out`: Float32Array of n * CALC_FEATURES.
    pub fn calc(&self, side: u8, out: &mut [f32]) -> R<()> {
        if side > 1 {
            return Err(err("side is 0 or 1"));
        }
        const C: usize = engine_core::calc::CALC_FEATURES;
        let n = self.slots.len();
        if let Some(i) = self.slots.iter().position(|s| s.as_ref().is_some_and(|s| s.guesses[side as usize].is_none())) {
            return Err(err(format!("calc: battle {i} has no guesses for side {side} (set_guesses after every reset)")));
        }
        check_len(out, n * C, "out")?;
        for (o, slot) in out.chunks_mut(C).zip(&self.slots) {
            match slot {
                Some(s) => {
                    let o: &mut [f32; C] = o.try_into().expect("chunk of CALC_FEATURES");
                    engine_obs::encode_calc(&s.battle, side, s.guesses[side as usize].as_ref().expect("checked above"), o);
                }
                None => o.fill(0.0),
            }
        }
        Ok(())
    }

    /// Out-arrays (n battles): actions Uint32Array n*4, mega Uint8Array n*4, to_move Uint8Array n*2,
    /// min_switches Uint8Array n*2, gimmick Uint32Array n*4, forced Uint32Array n*4, kind Uint8Array n*4
    /// (index side*2 + slot). Python's optional gimmick/forced/kind are always filled here.
    #[allow(clippy::too_many_arguments)]
    pub fn masks(&self, actions: &mut [u32], mega: &mut [u8], to_move: &mut [u8], min_switches: &mut [u8], gimmick: &mut [u32],
                 forced: &mut [u32], kind: &mut [u8]) -> R<()> {
        let n = self.slots.len();
        check_len(actions, n * 4, "actions")?;
        check_len(mega, n * 4, "mega")?;
        check_len(to_move, n * 2, "to_move")?;
        check_len(min_switches, n * 2, "min_switches")?;
        check_len(gimmick, n * 4, "gimmick")?;
        check_len(forced, n * 4, "forced")?;
        check_len(kind, n * 4, "kind")?;
        for (i, slot) in self.slots.iter().enumerate() {
            for side in 0..2 {
                let mask = slot.as_ref().map_or(SideMask::default(), |s| legal::side_mask(&s.battle, side as u8));
                to_move[i * 2 + side] = mask.to_move as u8;
                min_switches[i * 2 + side] = mask.min_switches;
                for k in 0..2 {
                    let sm = &mask.slots[k];
                    let j = i * 4 + side * 2 + k;
                    actions[j] = sm.plain_actions();
                    mega[j] = (sm.mega || sm.z_moves != 0) as u8;
                    (gimmick[j], forced[j], kind[j]) = sm.gimmick_masks();
                }
            }
        }
        Ok(())
    }

    /// `actions`: Int32Array n*8 ([battle][side][slot][action, gimmick]); `only`: battle indices to step (all if absent).
    pub fn step(&mut self, actions: &[i32], only: Option<Vec<u32>>) -> R<()> {
        let n = self.slots.len();
        let selected: Option<Vec<bool>> = only.map(|v| {
            let mut m = vec![false; n];
            for i in v {
                if (i as usize) < n {
                    m[i as usize] = true;
                }
            }
            m
        });
        let skip = |i: usize| selected.as_ref().is_some_and(|m| !m[i]);
        let a = actions;
        if a.len() != n * 8 {
            return Err(err(format!("actions has {} elements, expected {}", a.len(), n * 8)));
        }
        let choice = |i: usize, side: usize, slot: usize| -> (usize, bool) {
            let base = i * 8 + side * 4 + slot * 2;
            (a[base].clamp(0, SLOT_ACTIONS as i32 - 1) as usize, a[base + 1] != 0)
        };
        for (i, slot) in self.slots.iter().enumerate() {
            let Some(s) = slot else { continue };
            if s.failed || matches!(s.battle.pending, Pending::Over { .. }) || skip(i) {
                continue;
            }
            for side in 0..2 {
                let mask = legal::side_mask(&s.battle, side as u8);
                if !mask.to_move {
                    continue;
                }
                let joint = [moot_z(&mask, 0, choice(i, side, 0)), moot_z(&mask, 1, choice(i, side, 1))];
                let raw = (a[i * 8 + side * 4], a[i * 8 + side * 4 + 2]);
                if raw.0 < 0 || raw.0 >= SLOT_ACTIONS as i32 || raw.1 < 0 || raw.1 >= SLOT_ACTIONS as i32 || !legal::joint_is_legal(&mask, joint) {
                    return Err(err(format!("battle {i} side {side}: illegal choice {joint:?} (mask {mask:?})")));
                }
            }
        }
        for (i, slot) in self.slots.iter_mut().enumerate() {
            let Some(s) = slot else { continue };
            if s.failed || matches!(s.battle.pending, Pending::Over { .. }) || skip(i) {
                continue;
            }
            let mut joint: [JointAction; 2] = [[engine_core::action::Action::Pass; 2]; 2];
            for side in 0..2 {
                let mask = legal::side_mask(&s.battle, side as u8);
                if !mask.to_move {
                    continue;
                }
                for k in 0..2 {
                    let (index, mega) = moot_z(&mask, k, choice(i, side, k));
                    joint[side][k] = legal::decode(&s.battle, side as u8, k as u8, index, mega);
                }
            }
            let mut next = s.battle;
            // A panic traps on wasm32 (see the module doc); in Python this battle would be marked failed.
            engine_core::turn::step(&mut next, joint);
            s.battle = next;
        }
        Ok(())
    }

    /// `actions`: Int32Array of 8 ([side][slot][action, gimmick]); `overrides`: flat Uint32Array, 6 per override
    /// (site, actor, move_id, target, k, value). Returns JSON {"draws": [[site, actor, move_id, move name, target, k,
    /// bound, numerator|null, rolled, result, forced], ...], "unused": [[site, actor, move_id, target, k, value], ...]}.
    pub fn step_scripted(&mut self, index: usize, actions: &[i32], overrides: Vec<u32>) -> R<String> {
        use engine_core::rng::{script, Site};
        check_len(actions, 8, "actions")?;
        if overrides.len() % 6 != 0 {
            return Err(err("step_scripted: overrides are 6 numbers each"));
        }
        let slot = self.slots.get_mut(index).and_then(|s| s.as_mut()).ok_or_else(|| err(format!("no battle in slot {index}")))?;
        if slot.failed || matches!(slot.battle.pending, Pending::Over { .. }) {
            return Err(err("step_scripted: the battle is over or failed"));
        }
        let site = |v: u32| -> R<Site> {
            Ok(match v { 1 => Site::Accuracy, 2 => Site::Crit, 3 => Site::DamageRoll, 4 => Site::Secondary, 5 => Site::Flinch,
                         6 => Site::Confusion, 7 => Site::FullParalysis, 8 => Site::ConfusionSelfHit, 9 => Site::SleepTurns,
                         10 => Site::Thaw, 11 => Site::QuickClaw, _ => return Err(err(format!("unknown draw site {v}"))) })
        };
        let ovr = overrides
            .chunks(6)
            .map(|o| Ok(script::Override { site: site(o[0])?, actor: o[1] as u8, move_id: o[2] as u16, target: o[3] as u8, k: o[4] as u8, value: o[5] }))
            .collect::<R<Vec<_>>>()?;
        let mut joint: [JointAction; 2] = [[engine_core::action::Action::Pass; 2]; 2];
        for side in 0..2 {
            let mask = legal::side_mask(&slot.battle, side as u8);
            if !mask.to_move {
                continue;
            }
            let raw = [[actions[side * 4], actions[side * 4 + 1]], [actions[side * 4 + 2], actions[side * 4 + 3]]];
            if raw.iter().any(|a| a[0] < 0 || a[0] >= SLOT_ACTIONS as i32) {
                return Err(err(format!("side {side}: action out of range {raw:?}")));
            }
            let pick = [moot_z(&mask, 0, (raw[0][0] as usize, raw[0][1] != 0)), moot_z(&mask, 1, (raw[1][0] as usize, raw[1][1] != 0))];
            if !legal::joint_is_legal(&mask, pick) {
                return Err(err(format!("side {side}: illegal choice {pick:?} (mask {mask:?})")));
            }
            for k in 0..2 {
                joint[side][k] = legal::decode(&slot.battle, side as u8, k as u8, pick[k].0, pick[k].1);
            }
        }
        let mut next = slot.battle;
        script::begin(&ovr);
        engine_core::turn::step(&mut next, joint);
        let (draws, unused) = script::end();
        slot.battle = next;
        let mv = |id: u16| if id == 0 || id as usize > engine_data::moves_table::MOVE_COUNT { "" } else { engine_data::moves_table::name(id) };
        let draws: Vec<Value> = draws
            .iter()
            .map(|d| json!([d.site as u8, d.actor, d.move_id, mv(d.move_id), d.target, d.k, d.bound, d.numerator, d.rolled, d.result, d.forced]))
            .collect();
        let unused: Vec<Value> = unused.iter().map(|o| json!([o.site as u8, o.actor, o.move_id, o.target, o.k, o.value])).collect();
        Ok(json!({"draws": draws, "unused": unused}).to_string())
    }

    /// The engine errors since the last call (Python: battles that panicked; here always empty, see the module doc).
    pub fn errors(&mut self) -> Vec<String> {
        std::mem::take(&mut self.errors)
    }

    /// `out`: Int32Array n*4 ([slot][action, gimmick]); `only`: battle indices (all if absent).
    pub fn greedy_actions(&self, side: u8, seed: u64, out: &mut [i32], only: Option<Vec<u32>>) -> R<()> {
        if side > 1 {
            return Err(err("side is 0 or 1"));
        }
        let n = self.slots.len();
        let pick = match only {
            None => None,
            Some(a) => {
                let mut m = vec![false; n];
                for i in a {
                    if i as usize >= n {
                        return Err(err("only: battle index out of range"));
                    }
                    m[i as usize] = true;
                }
                Some(m)
            }
        };
        check_len(out, n * 4, "out")?;
        for (i, (o, slot)) in out.chunks_mut(4).zip(&self.slots).enumerate() {
            let mut pairs = [(legal::PASS_ACTION, false); 2];
            let wanted = pick.as_ref().is_none_or(|m| m[i]);
            if let (true, Some(s)) = (wanted, slot) {
                if !s.failed && !matches!(s.battle.pending, Pending::Over { .. }) {
                    let joint = engine_core::bots::greedy_damage(&s.battle, side, seed ^ (i as u64).wrapping_mul(0x9E37_79B9));
                    for k in 0..2 {
                        pairs[k] = legal::encode(&s.battle, side, k as u8, joint[k]);
                    }
                }
            }
            for k in 0..2 {
                o[k * 2] = pairs[k].0 as i32;
                o[k * 2 + 1] = pairs[k].1 as i32;
            }
        }
        Ok(())
    }

    /// `out`: Int8Array n: -2 empty, -3 failed, -1 running, 0/1 winner, 2 draw.
    pub fn status(&self, out: &mut [i8]) -> R<()> {
        check_len(out, self.slots.len(), "out")?;
        for (o, slot) in out.iter_mut().zip(&self.slots) {
            *o = match slot {
                None => -2,
                Some(s) if s.failed => -3,
                Some(s) => match s.battle.pending {
                    Pending::Over { winner: Some(w) } => w as i8,
                    Pending::Over { winner: None } => 2,
                    _ => -1,
                },
            };
        }
        Ok(())
    }

    pub fn turns(&self) -> Vec<u16> {
        self.slots.iter().map(|s| s.map_or(0, |s| s.battle.turn)).collect()
    }

    /// Copy battles from `source` (another pool; for the same pool use copy_within) into this one, reseeding each copy.
    pub fn copy_from(&mut self, source: &BattlePool, src: Vec<u32>, dst: Vec<u32>, seeds: Vec<u64>) -> R<()> {
        let copies = Self::copies(&source.slots, &src, &dst, &seeds)?;
        self.put(&dst, copies)
    }

    /// copy_from with this pool as the source.
    pub fn copy_within(&mut self, src: Vec<u32>, dst: Vec<u32>, seeds: Vec<u64>) -> R<()> {
        let copies = Self::copies(&self.slots, &src, &dst, &seeds)?;
        self.put(&dst, copies)
    }

    /// JSON: per index, the battle indices of `side`'s bench mons the opponent has not seen ([] with Illusion about).
    pub fn hidden_bench(&self, indices: Vec<u32>, side: u8) -> R<String> {
        use engine_core::mon::mon_flags;
        let mut out: Vec<Vec<u8>> = Vec::with_capacity(indices.len());
        for &i in &indices {
            let i = i as usize;
            let Some(slot) = self.slots.get(i).ok_or_else(|| err(format!("pool index {i} out of range")))?.as_ref() else {
                out.push(Vec::new());
                continue;
            };
            let s = &slot.battle.sides[side as usize & 1];
            if s.mons.iter().any(|m| m.illusion.is_some() || m.ability == engine_data::abilities_table::ability_ids::ILLUSION) {
                out.push(Vec::new());
                continue;
            }
            out.push(
                (0..s.mons.len() as u8)
                    .filter(|&k| {
                        let m = &s.mons[k as usize];
                        !s.active[..2].contains(&k) && !m.is_fainted() && !m.flags.has(mon_flags::REVEALED)
                    })
                    .collect(),
            );
        }
        Ok(serde_json::to_string(&out).expect("json"))
    }

    /// `bench_json`: per index, a list of [battle mon k, sheet index r] swaps. Teams are `source`'s team ids.
    pub fn mask_hidden(&mut self, source: &BattlePool, indices: Vec<u32>, side: u8, teams: Vec<u32>, bench_json: &str, hp_round: bool) -> R<()> {
        let teams_src = source.teams.clone();
        self.mask_hidden_with(&teams_src, indices, side, teams, bench_json, hp_round)
    }

    /// mask_hidden with this pool's own teams.
    pub fn mask_hidden_within(&mut self, indices: Vec<u32>, side: u8, teams: Vec<u32>, bench_json: &str, hp_round: bool) -> R<()> {
        let teams_src = self.teams.clone();
        self.mask_hidden_with(&teams_src, indices, side, teams, bench_json, hp_round)
    }

    /// `spreads_json`: per index, a list of [nature, [6 stat points]] for side's battle mons.
    pub fn set_spreads(&mut self, indices: Vec<u32>, side: u8, spreads_json: &str) -> R<()> {
        let spreads: Vec<Vec<(String, [u8; 6])>> = arg(spreads_json, "set_spreads")?;
        if indices.len() != spreads.len() || side > 1 {
            return Err(err("set_spreads: indices and spreads must have the same length, side 0 or 1"));
        }
        for (&i, mons) in indices.iter().zip(&spreads) {
            let i = i as usize;
            let Some(slot) = self.slots.get_mut(i).ok_or_else(|| err(format!("pool index {i} out of range")))?.as_mut() else { continue };
            let rules = slot.battle.rules();
            for (mon, (nature, points)) in slot.battle.sides[side as usize].mons.iter_mut().zip(mons) {
                let nature_id = if nature.is_empty() { "hardy".to_string() } else { lookup::to_id(nature) };
                mon.nature = Nature::from_id(&nature_id).ok_or_else(|| err(format!("unknown nature {nature:?}")))?;
                mon.stat_points = *points;
                let (hp, old_max) = (mon.hp, mon.max_hp.max(1));
                mon.recalc_stats(rules, rules.species_data(mon.species).base_stats);
                if hp > 0 {
                    mon.hp = ((hp as u32 * mon.max_hp as u32 + old_max as u32 / 2) / old_max as u32).clamp(1, mon.max_hp as u32) as u16;
                }
            }
        }
        Ok(())
    }

    pub fn set_open_sheets(&mut self, indices: Vec<u32>, open: bool) -> R<()> {
        for &i in &indices {
            let i = i as usize;
            if let Some(slot) = self.slots.get_mut(i).ok_or_else(|| err(format!("pool index {i} out of range")))?.as_mut() {
                slot.ctx.open_sheets = open;
            }
        }
        Ok(())
    }

    pub fn set_closed_sheets(&mut self, indices: Vec<u32>, closed: bool) -> R<()> {
        for &i in &indices {
            let i = i as usize;
            if let Some(slot) = self.slots.get_mut(i).ok_or_else(|| err(format!("pool index {i} out of range")))?.as_mut() {
                slot.ctx.closed_sheets = closed;
            }
        }
        Ok(())
    }

    /// JSON list, per sheet mon: [species, [moves], item, gone, holds (bool|null), ability].
    pub fn shown_sets(&self, index: usize, side: u8) -> R<String> {
        use engine_core::mon::mon_flags;
        use engine_data::{abilities_table, items_table, moves_table, species_table};
        let slot = self.slots.get(index).and_then(|s| s.as_ref()).ok_or_else(|| err(format!("no battle in slot {index}")))?;
        if side > 1 {
            return Err(err("shown_sets: side 0 or 1"));
        }
        let rules = slot.battle.rules();
        let (sheet, brought) = (&slot.ctx.sheets[side as usize], &slot.ctx.brought[side as usize]);
        let s = &slot.battle.sides[side as usize];
        let open = slot.ctx.open(rules);
        let mut out: Vec<Value> = Vec::with_capacity(ROSTER_SIZE);
        for (r, sm) in sheet.mons.iter().enumerate() {
            if sm.species == 0 {
                continue;
            }
            let holds = rules.preview_shows_items.then_some(sm.item != 0);
            let species = species_table::get(sm.species).name.to_string();
            if open {
                let ability = if sm.ability == 0 { rules.species_data(sm.species).abilities[0] } else { sm.ability };
                let moves: Vec<String> = sm.moves.iter().filter(|&&m| m != 0).map(|&m| moves_table::name(m).to_string()).collect();
                let item = if sm.item == 0 { String::new() } else { items_table::name(sm.item).to_string() };
                out.push(json!([species, moves, item, false, Some(sm.item != 0), abilities_table::name(ability)]));
                continue;
            }
            let live = brought.iter().position(|&b| b as usize == r).map(|k| &s.mons[k]).filter(|m| m.flags.has(mon_flags::REVEALED));
            let Some(m) = live else {
                out.push(json!([species, Vec::<String>::new(), "", false, holds, ""]));
                continue;
            };
            let own = if m.flags.has(mon_flags::TRANSFORMED) { m.base_moves } else { m.moves };
            let moves: Vec<String> = (0..4)
                .filter(|&k| m.moves_revealed & (1 << k) != 0 && own[k] != 0)
                .map(|k| moves_table::name(own[k]).to_string())
                .collect();
            let gone = sm.item != 0 && m.item == 0;
            let shown = if item_shows(rules, m) { m.item } else if gone { m.last_item } else { 0 };
            out.push(json!([species, moves, if shown == 0 { "" } else { items_table::name(shown) }, gone, holds, ""]));
        }
        Ok(Value::Array(out).to_string())
    }

    /// Give `side`'s mons in each battle the sets of this pool's team `teams[k]` where the opponent has not seen them.
    pub fn set_sets(&mut self, indices: Vec<u32>, side: u8, teams: Vec<u32>) -> R<()> {
        use engine_core::mon::{mon_flags, volatile_flags};
        const NO_ABILITY: u16 = engine_core::ids::NONE_ID;
        if indices.len() != teams.len() || side > 1 {
            return Err(err("set_sets: indices and teams must have the same length, side 0 or 1"));
        }
        const KEEP_ABILITY: u64 = mon_flags::NGAS_SUPPRESSED
            | mon_flags::NGAS_LIVE
            | mon_flags::NGAS_ENDING
            | mon_flags::UNNERVED
            | mon_flags::TRACE_SEEK
            | mon_flags::SWORD_BOOST
            | mon_flags::SHIELD_BOOST
            | mon_flags::TRANSFORMED;
        for (&i, &tid) in indices.iter().zip(&teams) {
            let (i, tid) = (i as usize, tid as usize);
            let team = *self.teams.get(tid).ok_or_else(|| err(format!("unknown team id {tid}")))?;
            let Some(slot) = self.slots.get_mut(i).ok_or_else(|| err(format!("pool index {i} out of range")))?.as_mut() else { continue };
            let rules = slot.battle.rules();
            let open = slot.ctx.open(rules);
            let (sheet, brought) = (slot.ctx.sheets[side as usize], slot.ctx.brought[side as usize]);
            if (0..ROSTER_SIZE).any(|r| sheet.mons[r].species != team.sheet.mons[r].species) {
                return Err(err(format!("set_sets: team {tid}'s species differ from battle {i}'s sheet")));
            }
            for (k, m) in slot.battle.sides[side as usize].mons.iter_mut().enumerate() {
                let r = brought[k] as usize;
                let (g, sm) = (&team.sets[r], &sheet.mons[r]);
                let transformed = m.flags.has(mon_flags::TRANSFORMED);
                let revealed = if open { 0b1111 } else { m.moves_revealed };
                let (moves, pp) = if transformed { (&mut m.base_moves, &mut m.base_pp) } else { (&mut m.moves, &mut m.pp) };
                let kept: Vec<u16> = (0..4).filter(|&s| revealed & (1 << s) != 0).map(|s| moves[s]).collect();
                let hp_shown = kept.contains(&engine_data::moves_table::move_ids::HIDDENPOWER);
                let mut fill = g.moves.iter().copied().filter(|&x| x != 0 && !kept.contains(&x));
                for s in 0..4 {
                    if revealed & (1 << s) == 0 {
                        let x = fill.next().unwrap_or(0);
                        moves[s] = x;
                        pp[s] = if x == 0 { 0 } else { rules.max_pp(x) };
                    }
                }
                if !open && m.item == sm.item && !item_shows(rules, m) {
                    m.item = g.item;
                }
                let gastro = m.volatiles.has(volatile_flags::GASTRO_ACID);
                let real = if gastro { m.suppressed_ability } else { m.ability };
                let sheet_ability = if sm.ability == 0 { rules.species_data(sm.species).abilities[0] } else { sm.ability };
                let changed = real != sheet_ability || (m.base_ability != NO_ABILITY && m.base_ability != sheet_ability);
                if !open && !changed && !m.mega.active && m.illusion.is_none() && m.flags.0 & KEEP_ABILITY == 0 {
                    let new = if g.ability == 0 { rules.species_data(g.species).abilities[0] } else { g.ability };
                    if gastro {
                        m.suppressed_ability = new;
                    } else {
                        m.ability = new;
                    }
                    if m.base_ability != NO_ABILITY {
                        m.base_ability = new;
                    }
                }
                if !transformed && !m.flags.has(mon_flags::POWER_TRICK) && !m.flags.has(mon_flags::STATS_SPLIT) {
                    m.nature = g.nature;
                    m.stat_points = g.stat_points;
                    if !hp_shown {
                        m.ivs = g.ivs;
                    }
                    let (hp, old_max, regen) = (m.hp, m.max_hp.max(1), m.regen_hidden);
                    m.recalc_stats(rules, rules.species_data(m.species).base_stats);
                    keep_shown_hp(rules, m, hp, old_max, regen);
                }
                if !open && !m.flags.has(mon_flags::DYNAMAXED) {
                    m.flags.0 = (m.flags.0 & !mon_flags::GIGANTAMAX) | if g.gigantamax { mon_flags::GIGANTAMAX } else { 0 };
                }
            }
            if !open {
                slot.ctx.sheets[side as usize] = team.sheet;
            }
        }
        Ok(())
    }

    /// `snapshot_json`: the dict openVGCengine's snapshot.py builds (teams, bring, field, sides, history, ...).
    pub fn load_state(&mut self, index: usize, snapshot_json: &str, seed: u64) -> R<()> {
        if index >= self.slots.len() {
            return Err(err(format!("pool index {index} out of range")));
        }
        let snapshot = parse_json(snapshot_json, "load_state")?;
        let snapshot = &snapshot;
        let pair: [usize; 2] = req(snapshot, "teams")?;
        let bring: [[u8; BROUGHT_SIZE]; 2] = req(snapshot, "bring")?;
        let format = self.teams.get(pair[0]).ok_or_else(|| err(format!("unknown team id {}", pair[0])))?.format;
        if self.teams.get(pair[1]).map(|t| t.format) != Some(format) {
            return Err(err(format!("teams {} and {} are not of one format", pair[0], pair[1])));
        }
        let format_rules = engine_core::rules::Rules::of(format);
        let mut sides = Vec::with_capacity(2);
        let mut ctx = ObsContext::default();
        for side in 0..2 {
            let t = self.teams.get(pair[side]).ok_or_else(|| err(format!("unknown team id {}", pair[side])))?;
            let b = bring[side];
            if b.iter().any(|&r| r as usize >= ROSTER_SIZE) || (0..4).any(|i| (i + 1..4).any(|j| b[i] == b[j])) {
                return Err(err(format!("bring must be 4 distinct sheet indices 0-5, got {b:?}")));
            }
            sides.push(team::build_side(b.map(|r| team::build_mon_in(format_rules, &t.sets[r as usize]))));
            ctx.sheets[side] = t.sheet;
            ctx.brought[side] = b;
        }
        ctx.open_sheets = opt::<bool>(snapshot, "open_sheets")?.unwrap_or(false);
        ctx.closed_sheets = opt::<bool>(snapshot, "closed_sheets")?.unwrap_or(false);
        let mut battle = Battle {
            sides: [sides[0], sides[1]],
            field: engine_core::field::Field::default(),
            turn: opt::<u16>(snapshot, "turn")?.unwrap_or(1),
            rng: engine_core::rng::Rng::new(seed),
            pending: Pending::Turn,
            history: engine_core::event::EventRing::default(),
            resume: None,
            end_turn_pending: false,
            started: true,
            opportunist: [[0; 7]; 4],
            opportunist_bank: 0,
            format,
            speed_order: [0, 1, 2, 3],
            ability_seq: 0,
            dance_move: 0,
            active_target: 0,
        };
        if let Some(f) = present(snapshot, "field") {
            use engine_core::field::{Terrain, Weather};
            let fl = &mut battle.field;
            if let Some(w) = opt::<u8>(f, "weather")? {
                fl.weather = match w { 0 => Weather::None, 1 => Weather::Sun, 2 => Weather::Rain, 3 => Weather::Sand, 4 => Weather::Snow, 5 => Weather::Hail, 6 => Weather::DesolateLand, 7 => Weather::PrimordialSea, 8 => Weather::DeltaStream, _ => return Err(err(format!("weather {w}"))) };
            }
            if let Some(t) = opt::<u8>(f, "terrain")? {
                fl.terrain = match t { 0 => Terrain::None, 1 => Terrain::Electric, 2 => Terrain::Grassy, 3 => Terrain::Misty, 4 => Terrain::Psychic, _ => return Err(err(format!("terrain {t}"))) };
            }
            set_opt(f, "weather_turns", &mut fl.weather_turns)?;
            set_opt(f, "weather_source", &mut fl.weather_source)?;
            set_opt(f, "terrain_turns", &mut fl.terrain_turns)?;
            set_opt(f, "trick_room", &mut fl.trick_room_turns)?;
            set_opt(f, "gravity", &mut fl.gravity_turns)?;
            set_opt(f, "hazard_seq", &mut fl.hazard_seq)?;
            set_opt(f, "last_move", &mut fl.last_move)?;
            set_opt(f, "last_move_z", &mut fl.last_move_z)?;
        }
        let side_dicts = snapshot.get("sides").and_then(|v| v.as_array()).ok_or_else(|| err("load_state: missing `sides`"))?;
        if side_dicts.len() != 2 {
            return Err(err("load_state: `sides` needs two entries"));
        }
        for (side, sd) in side_dicts.iter().enumerate() {
            let rules = battle.rules();
            let s = &mut battle.sides[side];
            if let Some(spreads) = opt::<Vec<(String, [u8; 6])>>(sd, "spreads")? {
                for (mon, (nature, points)) in s.mons.iter_mut().zip(spreads) {
                    let nature_id = if nature.is_empty() { "hardy".to_string() } else { lookup::to_id(&nature) };
                    mon.nature = Nature::from_id(&nature_id).ok_or_else(|| err(format!("unknown nature {nature:?}")))?;
                    mon.stat_points = points;
                    mon.recalc_stats(rules, rules.species_data(mon.species).base_stats);
                    mon.hp = mon.max_hp;
                }
            }
            if let Some(active) = opt::<[u8; 2]>(sd, "active")? {
                s.active[..2].copy_from_slice(&active);
            }
            set_opt(sd, "order", &mut s.order)?;
            set_opt(sd, "mega_used", &mut s.mega_used)?;
            set_opt(sd, "z_used", &mut s.z_used)?;
            set_opt(sd, "ultra_used", &mut s.ultra_used)?;
            set_opt(sd, "tera_used", &mut s.tera_used)?;
            set_opt(sd, "dynamax_used", &mut s.dynamax_used)?;
            set_opt(sd, "revivals", &mut s.revivals)?;
            if let Some(c) = present(sd, "conds") {
                let sc = &mut s.side_conditions;
                set_opt(c, "reflect", &mut sc.reflect_turns)?;
                set_opt(c, "light_screen", &mut sc.light_screen_turns)?;
                set_opt(c, "aurora_veil", &mut sc.aurora_veil_turns)?;
                set_opt(c, "tailwind", &mut sc.tailwind_turns)?;
                set_opt(c, "safeguard", &mut sc.safeguard_turns)?;
                set_opt(c, "stealth_rock", &mut sc.stealth_rock)?;
                set_opt(c, "spikes", &mut sc.spikes)?;
                set_opt(c, "toxic_spikes", &mut sc.toxic_spikes)?;
                set_opt(c, "sticky_web", &mut sc.sticky_web)?;
                set_opt(c, "steelsurge", &mut sc.steelsurge)?;
                set_opt(c, "gmax_residual", &mut sc.gmax_residual_turns)?;
                set_opt(c, "hazard_order", &mut sc.hazard_order)?;
                set_opt(c, "healing_wish", &mut sc.healing_wish)?;
                set_opt(c, "wish_turns", &mut sc.wish_turns)?;
                set_opt(c, "wish_hp", &mut sc.wish_hp)?;
                set_opt(c, "fainted_count", &mut sc.fainted_count)?;
                set_opt(c, "fainted_last_turn", &mut sc.fainted_last_turn)?;
                set_opt(c, "future_turns", &mut sc.future_turns)?;
                set_opt(c, "future_source", &mut sc.future_source)?;
                set_opt(c, "future_move", &mut sc.future_move)?;
            }
            if let Some(mons) = present(sd, "mons") {
                let mons = mons.as_array().ok_or_else(|| err("load_state: `mons` is a list"))?;
                if mons.len() != 4 {
                    return Err(err("load_state: each side's `mons` needs four entries"));
                }
                for (k, md) in mons.iter().enumerate() {
                    apply_mon(rules, &mut s.mons[k], md)?;
                }
            }
        }
        if let Some(rows) = opt::<Vec<(u8, u8, u8, u16, i16)>>(snapshot, "history")? {
            use engine_core::event::{Event, EventKind};
            for (kind, actor, target, subject, outcome) in rows {
                let kind = match kind {
                    1 => EventKind::Move, 2 => EventKind::Switch, 3 => EventKind::Faint, 4 => EventKind::StatusApplied,
                    5 => EventKind::BoostApplied, 6 => EventKind::Damage, 7 => EventKind::Heal,
                    _ => return Err(err(format!("history: event kind {kind}"))),
                };
                battle.history.push(Event { actor, kind, target, subject, outcome });
            }
        }
        battle.pending = engine_core::turn::check_pending(&battle);
        if battle.pending != Pending::Turn {
            return Err(err(format!("load_state: the snapshot isn't at a turn decision ({:?})", battle.pending)));
        }
        self.slots[index] = Some(Slot { battle, ctx, failed: false, guesses: [None; 2] });
        Ok(())
    }

    pub fn dump(&self, index: usize) -> R<String> {
        let slot = self.slots.get(index).and_then(|s| s.as_ref()).ok_or_else(|| err(format!("no battle in slot {index}")))?;
        let b = &slot.battle;
        Ok(format!("{:#?}", (&b.sides, &b.field, b.turn, &b.pending)))
    }

    /// JSON object, as engine-py's inspect dict (events: [kind, actor, target, subject, outcome, move name]).
    pub fn inspect(&self, index: usize) -> R<String> {
        use engine_data::{abilities_table, items_table, moves_table, species_table};
        let slot = self.slots.get(index).and_then(|s| s.as_ref()).ok_or_else(|| err(format!("no battle in slot {index}")))?;
        let b = &slot.battle;
        let item = |id: u16| if id == 0 || id as usize > items_table::ITEM_COUNT { "" } else { items_table::name(id) };
        let ability = |id: u16| if id == 0 || id as usize > abilities_table::ABILITY_COUNT { "" } else { abilities_table::name(id) };
        let mv = |id: u16| if id == 0 || id as usize > moves_table::MOVE_COUNT { "" } else { moves_table::name(id) };
        let (pending, forced, winner): (&str, [bool; 2], Option<u8>) = match b.pending {
            Pending::Turn => ("turn", [false, false], None),
            Pending::ForcedSwitch { side0, side1 } => ("forced", [side0, side1], None),
            Pending::Over { winner } => ("over", [false, false], winner),
        };
        let field = json!({
            "weather": format!("{:?}", b.field.weather), "weather_turns": b.field.weather_turns,
            "terrain": format!("{:?}", b.field.terrain), "terrain_turns": b.field.terrain_turns,
            "trick_room": b.field.trick_room_turns, "gravity": b.field.gravity_turns,
        });
        let sides: Vec<Value> = b
            .sides
            .iter()
            .map(|s| {
                let sc = &s.side_conditions;
                let mons: Vec<Value> = s
                    .mons
                    .iter()
                    .map(|m| {
                        json!({
                            "species": species_table::get(m.species).name, "item": item(m.item), "ability": ability(m.ability),
                            "hp": m.hp, "max_hp": m.max_hp, "status": m.status as u8, "boosts": m.boosts.to_vec(),
                            "moves": m.moves.iter().map(|&id| mv(id)).collect::<Vec<_>>(), "pp": m.pp.to_vec(),
                        })
                    })
                    .collect();
                json!({
                    "active": s.active.to_vec(), "mega_used": s.mega_used, "z_used": s.z_used, "ultra_used": s.ultra_used,
                    "conds": {"tailwind": sc.tailwind_turns, "reflect": sc.reflect_turns, "light_screen": sc.light_screen_turns,
                              "aurora_veil": sc.aurora_veil_turns, "safeguard": sc.safeguard_turns},
                    "mons": mons,
                })
            })
            .collect();
        let events: Vec<Value> = b
            .history
            .iter()
            .map(|e| {
                let name = if e.kind == engine_core::event::EventKind::Move { mv(e.subject) } else { "" };
                json!([e.kind as u8, e.actor, e.target, e.subject, e.outcome, name])
            })
            .collect();
        Ok(json!({"turn": b.turn, "pending": pending, "forced": forced.to_vec(), "winner": winner, "field": field,
                  "sides": sides, "events": events, "cursor": b.history.cursor()})
        .to_string())
    }

    pub fn drop_battles(&mut self, indices: Vec<u32>) -> R<()> {
        for &i in &indices {
            let i = i as usize;
            *self.slots.get_mut(i).ok_or_else(|| err(format!("pool index {i} out of range")))? = None;
        }
        Ok(())
    }
}

impl BattlePool {
    fn copies(source: &[Option<Slot>], src: &[u32], dst: &[u32], seeds: &[u64]) -> R<Vec<Option<Slot>>> {
        if src.len() != dst.len() || seeds.len() != dst.len() {
            return Err(err("copy_from: src, dst and seeds must have the same length"));
        }
        let mut copies = Vec::with_capacity(src.len());
        for (&i, &seed) in src.iter().zip(seeds) {
            let mut s = source.get(i as usize).copied().ok_or_else(|| err(format!("source index {i} out of range")))?;
            if let Some(s) = s.as_mut() {
                s.battle.rng = engine_core::rng::Rng::new(seed);
            }
            copies.push(s);
        }
        Ok(copies)
    }

    fn put(&mut self, dst: &[u32], copies: Vec<Option<Slot>>) -> R<()> {
        for (&j, s) in dst.iter().zip(copies) {
            *self.slots.get_mut(j as usize).ok_or_else(|| err(format!("pool index {j} out of range")))? = s;
        }
        Ok(())
    }

    fn mask_hidden_with(&mut self, teams_src: &[Team], indices: Vec<u32>, side: u8, teams: Vec<u32>, bench_json: &str, hp_round: bool) -> R<()> {
        use engine_core::mon::mon_flags;
        let bench: Vec<Vec<(u8, u8)>> = arg(bench_json, "mask_hidden")?;
        if indices.len() != teams.len() || indices.len() != bench.len() || side > 1 {
            return Err(err("mask_hidden: indices, teams and bench must have the same length, side 0 or 1"));
        }
        for ((&i, &tid), swaps) in indices.iter().zip(&teams).zip(&bench) {
            let team = teams_src.get(tid as usize).ok_or_else(|| err(format!("unknown team id {tid}")))?;
            let Some(slot) = self.slots.get_mut(i as usize).ok_or_else(|| err(format!("pool index {i} out of range")))?.as_mut() else { continue };
            for &(k, r) in swaps {
                let s = &mut slot.battle.sides[side as usize];
                let m = s.mons.get(k as usize).ok_or_else(|| err(format!("battle index {k}")))?;
                if s.active[..2].contains(&k) || m.is_fainted() || m.flags.has(mon_flags::REVEALED) {
                    return Err(err(format!("mask_hidden: battle mon {k} isn't hidden")));
                }
                let set = team.sets.get(r as usize).ok_or_else(|| err(format!("sheet index {r}")))?;
                s.mons[k as usize] = team::build_mon_in(engine_core::rules::Rules::of(team.format), set);
                slot.ctx.brought[side as usize][k as usize] = r;
            }
            if hp_round {
                for m in slot.battle.sides[side as usize].mons.iter_mut() {
                    if m.hp == 0 || m.hp >= m.max_hp {
                        continue;
                    }
                    let max = m.max_hp as u32;
                    let pct = ((m.hp as u32 * 100 + max - 1) / max).min(99);
                    m.hp = (((2 * pct - 1) * max + 100) / 200).clamp(1, max - 1) as u16;
                }
            }
        }
        Ok(())
    }
}

fn keep_shown_hp(rules: &engine_core::rules::Rules, m: &mut engine_core::mon::Mon, old_hp: u16, old_max: u16, old_regen: u16) {
    if old_hp == 0 {
        return;
    }
    let (scale, up) = (rules.shown_hp_scale as u32, rules.shown_hp_rounds_up);
    let shown = |hp: u16, max: u16, regen: u16| -> u32 {
        let h = (hp - regen.min(hp.saturating_sub(1))) as u32;
        let (x, mx) = (h * scale, max.max(1) as u32);
        if up {
            let s = x.div_ceil(mx);
            if s == scale && h < max as u32 { s - 1 } else { s }
        } else {
            (x / mx).max(1)
        }
    };
    let target = shown(old_hp, old_max, old_regen);
    let new_max = m.max_hp.max(1) as u32;
    let regen = (old_regen as u32 * new_max / old_max as u32) as u16;
    let guess = ((old_hp as u32 * new_max + old_max as u32 / 2) / old_max as u32).clamp(1, new_max);
    m.regen_hidden = regen;
    if old_hp >= old_max {
        m.hp = new_max as u16;
        for d in 0..new_max {
            for r in [(regen as u32).checked_sub(d), Some(regen as u32 + d)].into_iter().flatten() {
                if r < new_max && shown(new_max as u16, new_max as u16, r as u16) == target {
                    m.regen_hidden = r as u16;
                    return;
                }
            }
        }
        return;
    }
    for d in 0..new_max {
        for h in [guess.checked_sub(d), Some(guess + d)].into_iter().flatten() {
            if (1..new_max).contains(&h) && shown(h as u16, new_max as u16, regen) == target {
                m.hp = h as u16;
                return;
            }
        }
    }
    m.hp = guess.min(new_max - 1).max(1) as u16;
}

fn item_shows(rules: &engine_core::rules::Rules, m: &engine_core::mon::Mon) -> bool {
    use engine_data::species_table::species_ids::{ZACIANCROWNED, ZAMAZENTACROWNED};
    m.item != 0
        && (m.mega.active
            || matches!(m.species, ZACIANCROWNED | ZAMAZENTACROWNED)
            || engine_core::mon::species_types_for(rules, m.species, m.ability, m.item)
                != engine_core::mon::species_types_for(rules, m.species, m.ability, 0))
}

fn apply_mon(rules: &engine_core::rules::Rules, m: &mut engine_core::mon::Mon, d: &Value) -> R<()> {
    use engine_core::mon::{mon_flags, volatile_flags};
    use engine_core::status::Status;
    if let Some(g) = opt::<String>(d, "gender")? {
        m.set_gender(match g.as_str() {
            "M" => engine_core::mon::Gender::Male,
            "F" => engine_core::mon::Gender::Female,
            "" | "N" => engine_core::mon::Gender::Genderless,
            _ => return Err(err(format!("load_state: gender {g:?}"))),
        });
    }
    if let Some(sp) = opt::<u16>(d, "transform")? {
        (m.pre_transform_species, m.base_moves, m.base_pp) = (m.species, m.moves, m.pp);
        m.flags.set(mon_flags::TRANSFORMED);
        m.species = sp;
        set_opt(d, "base_moves", &mut m.base_moves)?;
        set_opt(d, "base_pp", &mut m.base_pp)?;
    }
    if let Some(sp) = opt::<u16>(d, "species")? {
        if sp != m.species {
            if opt::<bool>(d, "mega")?.unwrap_or(false) {
                m.mega.active = true;
                m.mega.base_species = m.species;
                m.mega.base_ability = if m.base_ability != engine_core::ids::NONE_ID { m.base_ability } else { m.ability };
            }
            m.species = sp;
            let max_before = m.max_hp;
            m.recalc_stats(rules, rules.species_data(sp).base_stats);
            m.hp = m.hp.min(m.max_hp.max(max_before));
        }
    }
    if let Some(t) = opt::<[u8; 3]>(d, "types")? {
        m.types = t.map(|i| (i > 0).then(|| engine_data::type_chart::Type::from_index(i - 1)));
    }
    set_opt(d, "ability", &mut m.ability)?;
    set_opt(d, "base_ability", &mut m.base_ability)?;
    set_opt(d, "suppressed_ability", &mut m.suppressed_ability)?;
    set_opt(d, "item", &mut m.item)?;
    set_opt(d, "moves", &mut m.moves)?;
    set_opt(d, "pp", &mut m.pp)?;
    set_opt(d, "moves_revealed", &mut m.moves_revealed)?;
    set_opt(d, "transform_known", &mut m.transform_known)?;
    set_opt(d, "dynamax_level", &mut m.dynamax_level)?;
    if opt::<bool>(d, "gigantamax")?.unwrap_or(false) {
        m.flags.set(mon_flags::GIGANTAMAX);
    }
    if opt::<bool>(d, "dynamaxed")?.unwrap_or(false) {
        m.flags.set(mon_flags::DYNAMAXED);
        set_opt(d, "dynamax_turns", &mut m.dynamax_turns)?;
        m.base_max_hp = m.max_hp;
        if engine_core::items::pre_transform_species(m) != engine_data::species_table::species_ids::SHEDINJA {
            m.max_hp = (m.base_max_hp as f64 * (1.5 + m.dynamax_level as f64 * 0.05)).floor() as u16;
        }
    }
    if opt::<bool>(d, "dynamax_max_hp")?.unwrap_or(false)
        && engine_core::items::pre_transform_species(m) != engine_data::species_table::species_ids::SHEDINJA
    {
        m.base_max_hp = m.max_hp;
        m.max_hp = (m.base_max_hp as f64 * (1.5 + m.dynamax_level as f64 * 0.05)).floor() as u16;
    }
    if opt::<bool>(d, "last_move_max")?.unwrap_or(false) {
        m.flags.set(mon_flags::LAST_MOVE_MAX);
    }
    set_opt(d, "hp", &mut m.hp)?;
    if let Some(f) = opt::<f64>(d, "hp_frac")? {
        m.hp = if f <= 0.0 { 0 } else { ((f * m.max_hp as f64).round() as u16).clamp(1, m.max_hp) };
    }
    if opt::<bool>(d, "fainted")?.unwrap_or(m.hp == 0) {
        m.hp = 0;
        m.flags.set(mon_flags::FAINTED | mon_flags::FAINT_MESSAGED);
    }
    if opt::<bool>(d, "revealed")?.unwrap_or(false) {
        m.flags.set(mon_flags::REVEALED);
    }
    if let Some(st) = opt::<u8>(d, "status")? {
        m.status = match st {
            0 => Status::None, 1 => Status::Burn, 2 => Status::Freeze, 3 => Status::Paralysis, 4 => Status::Poison, 5 => Status::Toxic,
            6 => Status::Sleep, _ => return Err(err(format!("status {st}"))),
        };
    }
    set_opt(d, "status_counter", &mut m.status_counter)?;
    set_opt(d, "boosts", &mut m.boosts)?;
    set_opt(d, "turns_active", &mut m.turns_active)?;
    set_opt(d, "move_actions", &mut m.move_actions_since_switch_in)?;
    set_opt(d, "protect_counter", &mut m.protect_counter)?;
    set_opt(d, "sub_hp", &mut m.sub_hp)?;
    set_opt(d, "confusion", &mut m.confusion_turns)?;
    set_opt(d, "taunt", &mut m.taunt_turns)?;
    set_opt(d, "encore", &mut m.encore_turns)?;
    set_opt(d, "encore_move", &mut m.encore_move)?;
    set_opt(d, "disable", &mut m.disable_turns)?;
    set_opt(d, "disable_move", &mut m.disable_move)?;
    set_opt(d, "heal_block", &mut m.heal_block_turns)?;
    set_opt(d, "throat_chop", &mut m.throat_chop_turns)?;
    set_opt(d, "perish", &mut m.perish_turns)?;
    set_opt(d, "yawn", &mut m.yawn_turns)?;
    set_opt(d, "trap_turns", &mut m.trap_turns)?;
    set_opt(d, "trapped_by", &mut m.trapped_by)?;
    set_opt(d, "leech_seeder", &mut m.leech_seeder)?;
    set_opt(d, "charge_target", &mut m.charge_target)?;
    set_opt(d, "lock_move", &mut m.lock_move)?;
    set_opt(d, "lock_turns", &mut m.lock_turns)?;
    set_opt(d, "lock_true", &mut m.lock_true)?;
    set_opt(d, "choice_move", &mut m.choice_move)?;
    set_opt(d, "last_move", &mut m.last_move)?;
    m.charge_move = m.last_move;
    set_opt(d, "charge_move", &mut m.charge_move)?;
    set_opt(d, "last_move_target", &mut m.last_move_target)?;
    if let Some(conds) = opt::<Vec<(u8, u8)>>(d, "conds")? {
        for (id, turns) in conds {
            if id == 0 {
                return Err(err("load_state: condition id 0"));
            }
            m.volatiles.conds.set(id, turns);
        }
    }
    set_opt(d, "stockpile", &mut m.stockpile_layers)?;
    if let Some(t) = opt::<u8>(d, "tera_type")? {
        m.tera.tera_type = (t > 0).then(|| engine_data::type_chart::Type::from_index(t - 1));
    }
    if opt::<bool>(d, "tera")?.unwrap_or(false) {
        m.tera.active = true;
        if m.tera.typed() {
            let own = rules.species_data(m.species).types;
            m.tera.base_types = [own[0], own[1]];
        }
    }
    if let Some([sp, ab]) = opt::<[u16; 2]>(d, "forme_base")? {
        (m.mega.base_species, m.mega.base_ability) = (sp, ab);
    }
    set_opt(d, "stellar_boosted", &mut m.tera.stellar_boosted)?;
    set_opt(d, "times_attacked", &mut m.times_attacked)?;
    set_opt(d, "move_result", &mut m.move_result_this_turn)?;
    set_opt(d, "magnet_rise", &mut m.magnet_rise_turns)?;
    set_opt(d, "raw_stats", &mut m.stats)?;
    let split = match opt::<bool>(d, "stats_split")? {
        Some(v) => v,
        None => present(d, "raw_stats").is_some() && !m.flags.has(mon_flags::TRANSFORMED),
    };
    if split {
        m.flags.set(mon_flags::STATS_SPLIT);
    }
    if opt::<bool>(d, "power_trick")?.unwrap_or(false) {
        m.flags.set(mon_flags::POWER_TRICK);
    }
    if opt::<bool>(d, "last_move_z")?.unwrap_or(false) {
        m.flags.set(mon_flags::LAST_MOVE_Z);
    }
    if let Some(flags) = opt::<Vec<String>>(d, "flags")? {
        for f in flags {
            let mon_flag = match f.as_str() {
                "syrup_triggered" => Some(mon_flags::SYRUP_TRIGGERED),
                "commanding" => Some(mon_flags::COMMANDING),
                "trace_seek" => Some(mon_flags::TRACE_SEEK),
                "commanded" => Some(mon_flags::COMMANDED),
                "commanded_droopy" => Some(mon_flags::COMMANDED_DROOPY),
                "commanded_stretchy" => Some(mon_flags::COMMANDED_STRETCHY),
                "ngas_suppressed" => Some(mon_flags::NGAS_SUPPRESSED),
                "ngas_live" => Some(mon_flags::NGAS_LIVE),
                "booster_started" => Some(mon_flags::BOOSTER_STARTED),
                "bond_triggered" => Some(mon_flags::BOND_TRIGGERED),
                "unnerved" => Some(mon_flags::UNNERVED),
                _ => None,
            };
            if let Some(bit) = mon_flag {
                m.flags.set(bit);
                continue;
            }
            let bit = match f.as_str() {
                "charging" => volatile_flags::CHARGING,
                "mustrecharge" => volatile_flags::MUSTRECHARGE,
                "choice_locked" => volatile_flags::CHOICE_LOCKED,
                "imprison" => volatile_flags::IMPRISON,
                "gastro_acid" => volatile_flags::GASTRO_ACID,
                "item_consumed" => volatile_flags::ITEM_CONSUMED,
                "torment" => volatile_flags::TORMENT,
                "flashfire" => volatile_flags::FLASHFIRE,
                "glaiverush" => volatile_flags::GLAIVERUSH,
                "minimized" => volatile_flags::MINIMIZED,
                "charge" => volatile_flags::CHARGE,
                "invulnerable" => volatile_flags::INVULNERABLE,
                "protean" => volatile_flags::PROTEAN,
                "focusenergy" => volatile_flags::FOCUSENERGY,
                "dragoncheer" => volatile_flags::DRAGONCHEER,
                "dragoncheer_dragon" => volatile_flags::DRAGONCHEER_DRAGON,
                "smacked_down" => volatile_flags::SMACKED_DOWN,
                "aqua_ring" => volatile_flags::AQUA_RING,
                "ingrain" => volatile_flags::INGRAIN,
                "salt_cure" => volatile_flags::SALT_CURE,
                "cursed" => volatile_flags::CURSED,
                "destiny_bond" => volatile_flags::DESTINY_BOND,
                "no_retreat" => volatile_flags::NO_RETREAT,
                "gravity" => volatile_flags::GRAVITY,
                "stats_raised" => volatile_flags::STATS_RAISED,
                "stats_lowered" => volatile_flags::STATS_LOWERED,
                _ => return Err(err(format!("load_state: unknown mon flag {f:?}"))),
            };
            m.volatiles.set(bit);
        }
    }
    Ok(())
}
