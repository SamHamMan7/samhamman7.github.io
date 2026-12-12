// openVGCengine (HibikiDev, MIT licence: https://github.com/HibikiDev/openVGCengine) for the browser: a line-for-line port
// of its Showdown protocol tracker, trainer/vgc_trainer/showdown/tracker.py (Tracker, MonState, observe()).
//
// The tracker follows one side's view of a battle (the per-player protocol plus its own requests) and encodes it as the
// policy's observation: field (46 floats), mon ids (12 x 10 ints), mon features (12 x 56 floats), history (16 x 5 ints).
// `ve` is the WebAssembly vgc_engine (./dex.js loadVgcEngine()); the Python module's functions keep their names.
//
// Python -> JS notes kept throughout: str.replace is replaceAll, str.split(sep, 1) is split1(), indexing past the end of a
// protocol line's fields throws (as Python's IndexError does: the battle layer skips a line the tracker cannot follow),
// round() is round-half-even, // is Math.floor.
import { MOVE_TYPE } from './dex-tables.js';

export class TrackerError extends Error {}

/** A protocol line's fields: reading past the end throws, like Python list indexing. */
export function strict(arr) {
  return new Proxy(arr, {
    get(t, p, r) {
      if (typeof p === 'string' && /^\d+$/.test(p) && Number(p) >= t.length) throw new TrackerError(`list index ${p} out of range`);
      return Reflect.get(t, p, r);
    },
  });
}

export const toId = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const to_id = toId;

/** Python str.split(sep, 1). */
export function split1(s, sep) {
  const i = s.indexOf(sep);
  return i < 0 ? [s] : [s.slice(0, i), s.slice(i + sep.length)];
}

/** s[i] that throws past the end, like Python. */
export function ch(s, i) {
  if (i >= s.length) throw new TrackerError(`string index ${i} out of range`);
  return s[i];
}

export function pyInt(s) {
  const t = String(s).trim();
  if (!/^[+-]?\d+$/.test(t)) throw new TrackerError(`invalid literal for int(): ${JSON.stringify(s)}`);
  return parseInt(t, 10);
}

/** Python round(): half to even. */
export function pyRound(x) {
  const f = Math.floor(x), d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

const isDigits = (s) => /^\d+$/.test(s);
const fromArg = (a, start) => a.slice(start).some((x) => x.startsWith('[from]'));
const ofArg = (xs) => { const x = xs.find((v) => v.startsWith('[of] ')); return x === undefined ? null : x.slice(5); };
const key = (side, idx) => `${side}:${idx}`;
const sameMon = (x, side, idx) => x != null && x[0] === side && x[1] === idx;
const pop = (o, k, d = undefined) => { if (k in o) { const v = o[k]; delete o[k]; return v; } return d; };
const get = (o, k, d = undefined) => (k in o ? o[k] : d);
const truthy = (v) => !(v === undefined || v === null || v === false || v === 0 || v === '' || (Array.isArray(v) && v.length === 0));
const num = (v) => (v === true ? 1 : v === false || v == null ? 0 : Number(v));

export const F_WEATHER = 0, F_WEATHER_TURNS = 5, F_TERRAIN = 6, F_TERRAIN_TURNS = 11, F_TR = 12, F_GRAVITY = 13, F_TURN = 14, F_MY_SIDE = 15,
  F_FOE_SIDE = 21, F_DECISION = 27;
export const F_FORMAT = 30;
export const F_MY_Z_USED = 34, F_FOE_Z_USED = 35;
export const F_FORMAT2 = 36;
export const F_MY_TERA_USED = 40, F_FOE_TERA_USED = 41;
export const F_MY_DYNAMAX_USED = 42, F_FOE_DYNAMAX_USED = 43, F_MY_GMAX_RESIDUAL = 44, F_FOE_GMAX_RESIDUAL = 45;

// formats.engine_format: Champions (and no format) -> None.
const CHAMPIONS_PREFIX = 'gen9champions';
const SUFFIXES = ['bo3buddy', 'buddy', 'bo3'];
export function baseId(fmt) {
  for (const s of SUFFIXES) if (fmt.endsWith(s)) return fmt.slice(0, -s.length);
  return fmt;
}
export const isChampions = (fmt) => fmt == null || baseId(fmt).startsWith(CHAMPIONS_PREFIX);
export const engineFormat = (fmt) => (isChampions(fmt) ? null : fmt);

export const FORMATS = new Map([[null, [0, true]], ['gen5vgc2013', [1, false]],
  ['gen6vgc2014', [2, false]], ['gen6vgc2015', [2, false]], ['gen6vgc2016', [2, false]],
  ['gen7vgc2017', [3, false]], ['gen7vgc2018', [3, false]], ['gen7vgc2019', [3, false]],
  ['gen9vgc2024regg', [4, true]], ['gen9vgc2025regi', [4, true]], ['gen9vgc2023regc', [5, true]], ['gen9vgc2023regd', [5, true]],
  ['gen8vgc2020', [6, false]], ['gen8vgc2021', [6, false]], ['gen8vgc2022', [6, false]]]);
const TERA_FORMATS = [4, 5];
const DYNAMAX_FORMATS = [6];
const PREVIEW_HIDES_ITEMS = [0, 4, 5, 6];
const GMAX_RESIDUALS = ['gmaxvinelash', 'gmaxwildfire', 'gmaxcannonade', 'gmaxvolcalith'];
export const UNKNOWN_ITEM = -1;

export const M_IS_MINE = 0, M_IN_BATTLE = 1, M_ACTIVE_A = 2, M_ACTIVE_B = 3, M_FAINTED = 4, M_HP = 5, M_STATUS = 6, M_TOXIC = 13, M_BOOSTS = 14,
  M_MEGA = 21, M_CAN_MEGA = 22, M_TURNS_ACTIVE = 23, M_CONFUSED = 24, M_TAUNTED = 25, M_ENCORED = 26, M_DISABLED = 27, M_SUB = 28, M_PROTECT = 29,
  M_PERISH = 30, M_YAWN = 31, M_TRAPPED = 32, M_CHARGING = 33, M_RECHARGE = 34, M_CHOICE = 35, M_THROAT_CHOP = 36, M_HEAL_BLOCK = 37,
  M_HOLDS_ITEM = 38, M_STATS = 39, M_PP = 45, M_STOCKPILE = 49;
export const M_TERASTALLIZED = 50, M_STELLAR_LEFT = 51, M_COMMANDING = 52;
export const M_DYNAMAX_TURNS = 53, M_GIGANTAMAX = 54, M_CHI_STRIKE = 55;
const I_TERA_TYPE = 9;

export const TYPE_ORDER = ['Bug', 'Dark', 'Dragon', 'Electric', 'Fairy', 'Fighting', 'Fire', 'Flying', 'Ghost', 'Grass', 'Ground', 'Ice', 'Normal',
  'Poison', 'Psychic', 'Rock', 'Steel', 'Stellar', 'Water'];
export const typeId = (name) => (TYPE_ORDER.includes(name) ? TYPE_ORDER.indexOf(name) + 1 : 0);
const STELLAR = typeId('Stellar');

const WEATHERS = { none: 0, SunnyDay: 1, DesolateLand: 1, RainDance: 2, PrimordialSea: 2, Sandstorm: 3, Snowscape: 4, Snow: 4, Hail: 4, DeltaStream: 0 };
const STRONG_WEATHERS = ['DesolateLand', 'PrimordialSea', 'DeltaStream'];
const WEATHER_ROCKS = { 1: 'heatrock', 2: 'damprock', 3: 'smoothrock', 4: 'icyrock' };
const TERRAINS = { 'Electric Terrain': 1, 'Grassy Terrain': 2, 'Misty Terrain': 3, 'Psychic Terrain': 4 };
export const STATUSES = { '': 0, brn: 1, frz: 2, par: 3, psn: 4, tox: 5, slp: 6 };
const BOOSTS = { atk: 0, def: 1, spa: 2, spd: 3, spe: 4, accuracy: 5, evasion: 6 };
const STALL_MOVES = new Set(['protect', 'detect', 'spikyshield', 'banefulbunker', 'kingsshield', 'silktrap', 'burningbulwark', 'obstruct', 'endure',
  'obstruct', 'wideguard', 'quickguard', 'maxguard']);
export const EV_MOVE = 1, EV_SWITCH = 2, EV_FAINT = 3;
const PREVIEW_MASKED = ['greninja', 'gourgeist', 'pumpkaboo', 'xerneas', 'silvally', 'urshifu', 'dudunsparce'];
const RAMPAGE_MOVES = new Set(['outrage', 'thrash', 'petaldance', 'ragingfury']);
const ROLLOUT_MOVES = new Set(['rollout', 'iceball']);
const ABSORBERS = new Set(['Lightning Rod', 'Storm Drain', 'Volt Absorb', 'Water Absorb', 'Flash Fire', 'Sap Sipper', 'Motor Drive', 'Dry Skin',
  'Earth Eater', 'Well-Baked Body', 'Wind Rider', 'Levitate', 'Good as Gold', 'Bulletproof', 'Soundproof', 'Telepathy']);
const HAZARD_INDEX = { stealthrock: 0, gmaxsteelsurge: 1, spikes: 2, stickyweb: 3, toxicspikes: 4 };
const SPLITS = { 'move: Power Split': [0, 2], 'move: Guard Split': [1, 3], 'move: Speed Swap': [4] };
const GEN7_CANT_SUPPRESS = ['Battle Bond', 'Comatose', 'Disguise', 'Multitype', 'Power Construct', 'RKS System', 'Schooling', 'Shields Down',
  'Stance Change', 'Zen Mode'];
const TRAP_MOVES = ['infestation', 'firespin', 'whirlpool', 'sandtomb', 'wrap', 'bind', 'magmastorm', 'snaptrap', 'thundercage', 'clamp',
  'gmaxcentiferno', 'gmaxsandblast'];

/** tracker.preview_species: the species a preview shows for formes it hides. */
export function previewSpecies(name) {
  const sid = toId(name);
  if (sid === 'zaciancrowned' || sid === 'zamazentacrowned') return sid.slice(0, -7);
  if (sid === 'rockruffdusk') return 'rockruff';
  const f = PREVIEW_MASKED.find((x) => sid.startsWith(x));
  return f === undefined ? name : f;
}

export function detailsGender(details) {
  const tags = new Set(details.split(',').slice(1).map((x) => x.trim()));
  return tags.has('M') ? 'M' : tags.has('F') ? 'F' : '';
}

/** Dex ids and sets the Python module computes at import, from the engine. */
let C = null;
export function trackerConstants(ve) {
  if (C && C.ve === ve) return C;
  const L = (k, n) => ve.lookup(k, n);
  const nonzero = (xs) => new Set(xs.filter((x) => x !== 0));
  const REQUIRED_TERA = new Map();
  for (const [n, t] of [['Ogerpon', 'Grass'], ['Ogerpon-Teal-Tera', 'Grass'], ['Ogerpon-Wellspring', 'Water'], ['Ogerpon-Wellspring-Tera', 'Water'],
    ['Ogerpon-Hearthflame', 'Fire'], ['Ogerpon-Hearthflame-Tera', 'Fire'], ['Ogerpon-Cornerstone', 'Rock'],
    ['Ogerpon-Cornerstone-Tera', 'Rock'], ['Terapagos', 'Stellar'], ['Terapagos-Terastal', 'Stellar'], ['Terapagos-Stellar', 'Stellar']]) {
    const sp = L('species', n);
    if (sp) REQUIRED_TERA.set(sp, typeId(t));
  }
  const CROWNED = new Map();
  for (const [a, i, c, sig] of [['Zacian', 'Rusted Sword', 'Zacian-Crowned', 'Behemoth Blade'], ['Zamazenta', 'Rusted Shield', 'Zamazenta-Crowned', 'Behemoth Bash']]) {
    CROWNED.set(`${L('species', a)},${L('item', i)}`, [L('species', c), L('move', sig)]);
  }
  C = {
    ve,
    CANNOT_DYNAMAX: nonzero(['Zacian', 'Zacian-Crowned', 'Zamazenta', 'Zamazenta-Crowned', 'Eternatus', 'Eternatus-Eternamax'].map((n) => L('species', n))),
    STRUGGLE: L('move', 'Struggle'),
    ULTRANECROZIUM: L('item', 'Ultranecrozium Z'),
    NECROZMA_FUSED: new Set([L('species', 'Necrozma-Dusk-Mane'), L('species', 'Necrozma-Dawn-Wings')]),
    REQUIRED_TERA,
    TERAPAGOS_STELLAR: L('species', 'Terapagos-Stellar'),
    NEUTRALIZING_GAS: L('ability', 'Neutralizing Gas'),
    SHEDINJA: L('species', 'Shedinja'),
    TRACE: L('ability', 'Trace'),
    REGENERATOR: L('ability', 'Regenerator'),
    AS_ONE: nonzero(['asoneglastrier', 'asonespectrier'].map((n) => L('ability', n))),
    TERA_BLAST: L('move', 'Tera Blast'),
    IRON_HEAD: L('move', 'Iron Head'),
    SKETCH: L('move', 'Sketch'),
    CROWNED,
    NO_STELLAR_SPEND: nonzero(['Super Fang', "Nature's Madness", 'Ruination', 'Guardian of Alola', 'Final Gambit', 'Night Shade', 'Seismic Toss', 'Endeavor',
      'Psywave', 'Counter', 'Mirror Coat', 'Metal Burst', 'Comeuppance', 'Fissure', 'Sheer Cold', 'Guillotine', 'Horn Drill'].map((n) => L('move', n))),
    STALL_IDS: new Set([...STALL_MOVES].map((n) => L('zmove', n))),
    METRONOME_ITEM: L('item', 'Metronome'),
    ZYGARDE_COMPLETE: L('species', 'zygardecomplete'),
    PRESSURE: L('ability', 'Pressure'),
    HEALING_WISH: L('move', 'Healing Wish'),
    GLAIVE_RUSH: L('move', 'Glaive Rush'),
    PERISH_SONG: L('move', 'Perish Song'),
    ILLUSION: L('ability', 'Illusion'),
    FLASH_FIRE: L('ability', 'Flash Fire'),
    FLAMETHROWER: L('move', 'Flamethrower'),
    SHADOW_TAG: L('ability', 'Shadow Tag'),
    ARENA_TRAP: L('ability', 'Arena Trap'),
    MAGNET_PULL: L('ability', 'Magnet Pull'),
    LEVITATE: L('ability', 'Levitate'),
    AIR_BALLOON: L('item', 'Air Balloon'),
    IRON_BALL: L('item', 'Iron Ball'),
    BINDING_BAND: L('item', 'Binding Band'),
    CHOICE_ITEMS: new Set(['Choice Scarf', 'Choice Band', 'Choice Specs'].map((n) => L('item', n)).filter((i) => i)),
    CANT_SUPPRESS: nonzero([...GEN7_CANT_SUPPRESS, 'As One (Glastrier)', 'As One (Spectrier)', 'Gulp Missile', 'Ice Face', 'Tera Shift', 'Zero to Hero'].map((n) => L('ability', n))),
    CANT_SUPPRESS_BY_FORMAT: new Map([[1, nonzero([L('ability', 'Multitype')])],
      [2, nonzero(['Multitype', 'Stance Change'].map((n) => L('ability', n)))],
      [3, nonzero(GEN7_CANT_SUPPRESS.map((n) => L('ability', n)))]]),
    MUST_PRESSURE: new Set(['Imprison', 'Spikes', 'Stealth Rock', 'Toxic Spikes'].map((n) => L('move', n))),
  };
  return C;
}

/** tracker.move_type: a move's type id (TYPE_ORDER index + 1), 0 for none. */
export function moveType(move) {
  return move > 0 && move < MOVE_TYPE.length ? MOVE_TYPE[move] : 0;
}

/** tracker.base_pp */
export function basePp(ve, move, fmt) {
  const mx = ve.max_pp(move, fmt);
  return fmt == null || fmt.startsWith('gen9champions') ? mx : Math.floor((mx * 5) / 8);
}

export class MonState {
  constructor(ve, sheet, init = {}) {
    this.ve = ve;
    this.sheet = sheet;
    this.species = 0;
    this.item = 0;
    this.ability = 0;
    this.base_ability = 0;
    this.pre_forme = 0;
    this.moved = false;
    this.revived = false;
    this.before_switch_in = null;
    this.moves = [0, 0, 0, 0];
    this.types = [0, 0];
    this.fmt = null;
    this.brought = false;
    this.slot = null;
    this.fainted = false;
    this.hp = 1.0;
    this.status = '';
    this.toxic_stage = 0;
    this.boosts = [0, 0, 0, 0, 0, 0, 0];
    this.mega = false;
    this.turns_active = 0;
    this.gender = null;
    this.vol = {};
    this.stats = null;
    this.pp = [0, 0, 0, 0];
    this.revealed = false;
    this.last_move = 0;
    this.last_move_target = 0;
    this.move_turn = -1;
    this.acted = false;
    this.result = null;
    this.result_turn = -1;
    this.times_attacked = 0;
    this.status_tries = 0;
    this.rest_sleep = false;
    this.protect_streak = 0;
    this.stall_turn = -9;
    this.metronome = null;
    this.metronome_prev = null;
    this.metronome_worked = false;
    this.syrup = false;
    this.bond = false;
    this.used = new Map();
    this.move_names = new Map();
    this.last_move_z = false;
    this.tera_type = 0;
    this.tera = false;
    this.tera_shown = 0;
    this.stellar_spent = 0;
    this.gmax = false;
    this.last_move_max = false;
    this.dynamax_fainted = false;
    Object.assign(this, init);
  }

  tera_types() {
    if (this.tera && this.tera_shown && this.tera_shown !== STELLAR) this.types = [this.tera_shown, 0];
  }

  live_types() {
    return this.ve.species_types(this.species, this.fmt, this.ability, Math.max(this.item, 0));
  }

  untransform() {
    if ('transform' in this.vol) {
      [this.species, this.moves, this.pp] = pop(this.vol, 'transform');
      this.types = this.live_types();
      pop(this.vol, 'raw');
      if (truthy(this.stats)) this.stats = [this.stats[0], ...this.ve.set_stats(this.sheet, this.species, this.fmt).slice(1)];
    }
  }

  clear_mimic() {
    if ('mimic' in this.vol) {
      const [k, mid, pp] = pop(this.vol, 'mimic');
      this.moves[k] = mid;
      this.pp[k] = pp;
    }
  }

  switch_out() {
    this.untransform();
    this.clear_mimic();
    this.slot = null;
    this.ability = this.base_ability;
    if (this.pre_forme) {
      [this.species, this.pre_forme] = [this.pre_forme, 0];
      if (truthy(this.stats)) this.stats = [this.stats[0], ...this.ve.set_stats(this.sheet, this.species, this.fmt).slice(1)];
    }
    this.boosts = [0, 0, 0, 0, 0, 0, 0];
    this.vol = {};
    this.types = this.live_types();
    this.tera_types();
    this.last_move = 0;
    this.last_move_max = false;
    this.result = null;
    this.protect_streak = 0;
    if (this.fmt == null || this.fmt.startsWith('gen9champions')) this.times_attacked = 0;
    this.metronome = null;
  }
}

const sideState = () => ({
  reflect: 0, lightscreen: 0, auroraveil: 0, tailwind: 0, mega_used: false, healing_wish: false,
  z_used: false, ultra_used: false, tera_used: false, dynamax_used: false,
  gmax_residual: [0, 0, 0, 0], steelsurge: false,
  stealthrock: false, spikes: 0, toxicspikes: 0, stickyweb: false, safeguard: 0,
  hazard_order: [0, 0, 0, 0, 0],
  healing_wish_slots: [false, false], revivals: 0, wish: [[-9, 0], [-9, 0]],
  future: [null, null],
});

/** tracker._request_move */
export function requestMove(ve, moveId) {
  return ve.lookup('move', toId(moveId).startsWith('hiddenpower') ? 'hiddenpower' : moveId);
}

export class Tracker {
  /**
   * me: 'p1' | 'p2'; mySheet / foeSheet: lists of set objects ({name, species, item, ability, moves, ...}); fmt: the
   * battle format (Champions and null -> the engine's default); closed: closed team sheets (bo1 without OTS).
   */
  constructor(ve, me, mySheet, foeSheet, fmt = null, closed = false) {
    this.ve = ve;
    this.K = trackerConstants(ve);
    this.me = me;
    fmt = engineFormat(fmt);
    if (!FORMATS.has(fmt)) throw new TrackerError(`no tracker support for format ${fmt}`);
    this.fmt = FORMATS.get(fmt)[0] === 0 ? null : fmt;
    [this.format_index, this.open_sheets] = FORMATS.get(fmt);
    this.sheets_declined = closed && this.open_sheets;
    this.open_sheets = this.open_sheets && !closed;
    this.foe = me === 'p1' ? 'p2' : 'p1';
    if (!this.open_sheets) {
      foeSheet = foeSheet.map((s) => ({ name: s.name || s.species, species: previewSpecies(s.species), item: '', ability: '', moves: [] }));
    }
    this.mons = { [this.me]: mySheet.map((s) => this._from_sheet(s, this.fmt)), [this.foe]: foeSheet.map((s) => this._from_sheet(s, this.fmt)) };
    for (const m of [...this.mons[this.me], ...this.mons[this.foe]]) {
      const crowned = this.K.CROWNED.get(`${m.species},${m.item}`);
      if (crowned) {
        let sig;
        [m.species, sig] = crowned;
        m.ability = m.base_ability = ve.species_ability(m.species);
        m.types = m.live_types();
        if (m.moves.includes(this.K.IRON_HEAD)) {
          const k = m.moves.indexOf(this.K.IRON_HEAD);
          m.moves[k] = sig;
          m.pp[k] = ve.max_pp(sig, m.fmt);
        }
      }
    }
    if (TERA_FORMATS.includes(this.format_index)) {
      for (const [sheet, mons] of [[mySheet, this.mons[this.me]], [foeSheet, this.mons[this.foe]]]) {
        for (let i = 0; i < Math.min(sheet.length, mons.length); i++) {
          mons[i].tera_type = typeId(sheet[i].teraType) || this.K.REQUIRED_TERA.get(mons[i].species) || mons[i].types[0];
        }
      }
    }
    if (DYNAMAX_FORMATS.includes(this.format_index)) {
      for (let i = 0; i < Math.min(mySheet.length, this.mons[this.me].length); i++) this.mons[this.me][i].gmax = !!mySheet[i].gigantamax;
    }
    if (PREVIEW_HIDES_ITEMS.includes(this.format_index) && !this.open_sheets) {
      for (const m of this.mons[this.foe]) m.item = UNKNOWN_ITEM;
    }
    this.names = { [this.me]: mySheet.map((s) => toId(s.name || s.species)), [this.foe]: foeSheet.map((s) => toId(s.name || s.species)) };
    this.shown = { [this.me]: [null, null], [this.foe]: [null, null] };
    this.leads = { [this.me]: [], [this.foe]: [] };
    this.weather = 0;
    this.weather_turns = 0;
    this.weather_source = null;
    this.terrain = 0;
    this.terrain_turns = 0;
    this.trick_room = 0;
    this.gravity = 0;
    this.magic_room = false;
    this.hazard_seq = 0;
    this.illusion_seen = false;
    this._reflector = null;
    this._dance = null;
    this._zpower = null;
    this._rampage = null;
    this.other_fields = new Set();
    this.fairy_lock_turn = -9;
    this._future_target = '';
    this._future_hit = null;
    this._future_move = 0;
    this.turn = 0;
    this._turn_counted = false;
    this._weather_upkeep = false;
    this._weather_fresh = false;
    this.side = { [this.me]: sideState(), [this.foe]: sideState() };
    this.request = null;
    this.over = false;
    this.history = [];
    this.started = false;
    this._spent = {};
    this._last_move = null;
    this._ff_pending = null;
    this.battle_last_move = 0;
    this.battle_last_move_z = false;
    this.fainted_at_turn = new Map();
    this._my_choice = [null, null];
    this._move_request = null;
    this._poke_seen = 0;
  }

  note_choice(choice) {
    if (this.request && this.request.forceSwitch) return;
    const parts = choice.split(',').map((p) => p.trim());
    for (let slot = 0; slot < 2; slot++) {
      const p = slot < parts.length ? parts[slot].split(/\s+/).filter(Boolean) : [];
      this._my_choice[slot] = p.length > 1 && p[0] === 'move' && isDigits(p[1]) ? parseInt(p[1], 10) - 1 : null;
    }
  }

  _from_sheet(s, fmt = null) {
    const ve = this.ve;
    const species = ve.lookup('species', s.species);
    const moves = [...s.moves.map((mv) => ve.lookup('move', mv)), ...new Array(Math.max(0, 4 - s.moves.length)).fill(0)];
    const m = new MonState(ve, s, {
      species, item: s.item ? ve.lookup('item', s.item || '') : 0, ability: s.ability ? ve.lookup('ability', s.ability || '') : 0, moves, fmt,
    });
    m.types = ve.species_types(species, fmt);
    m.base_ability = m.ability;
    m.pp = m.moves.map((mv) => (mv ? ve.max_pp(mv, fmt) : 0));
    return m;
  }

  _alias(side, name, details) {
    const species = this.mons[side].map((m) => toId(m.sheet.species));
    const want = details ? toId(details.split(',')[0]) : name;
    for (let i = 0; i < species.length; i++) {
      const sp = species[i];
      if (species.includes(this.names[side][i]) && (want.startsWith(sp) || sp.startsWith(want))) {
        this.names[side][i] = name;
        return;
      }
    }
    throw new TrackerError(`no ${side} sheet mon matches ${JSON.stringify(name)}`);
  }

  /** tracker._mon: [side, idx, mon] for an ident such as "p1a: Name". */
  _mon(ident, real = true, details = null) {
    const parts = split1(ident, ': ');
    if (parts.length < 2) throw new TrackerError(`not enough values to unpack: ${JSON.stringify(ident)}`);
    const [pos, name] = parts;
    const side = pos.slice(0, 2);
    if (!(side in this.names)) throw new TrackerError(`KeyError ${side}`);
    if (!this.names[side].includes(toId(name))) this._alias(side, toId(name), details);
    const idx = this.names[side].indexOf(toId(name));
    let m = this.mons[side][idx];
    if (real && pos.length === 3) {
      const occupant = this.mons[side].find((o) => o.slot === pos.charCodeAt(2) - 97);
      if (occupant !== undefined && occupant !== m && occupant.ability === this.K.ILLUSION) m = occupant;
    }
    return [side, idx, m];
  }

  static _slot(ident) {
    return ch(ident.split(':')[0], 2).charCodeAt(0) - 97;
  }

  _slot(ident) {
    return Tracker._slot(ident);
  }

  _hp(side, m, cond) {
    const hpPart = cond.split(' ')[0];
    if (hpPart.endsWith('fnt') || hpPart === '0') {
      m.hp = 0.0;
      m.fainted = true;
      return;
    }
    const fr = hpPart.replace(/[gyr]+$/, '').split('/');
    if (fr.length !== 2) throw new TrackerError(`bad hp ${hpPart}`);
    m.hp = pyInt(fr[0]) / pyInt(fr[1]);
    m.fainted = false;
    const status = cond.includes(' ') ? cond.split(' ')[1] : '';
    if (status !== m.status) {
      if (status !== 'tox') m.toxic_stage = 0;
      m.status = status;
    }
  }

  /** tracker.feed: protocol lines (requests excluded). */
  feed(lines) {
    for (const line of lines) {
      if (!line.startsWith('|')) continue;
      const parts = line.split('|').slice(1);
      if (['move', 'switch', 'drag', 'cant', 'upkeep', 'turn'].includes(parts[0])) this._spent = {};
      this._line(parts[0], strict(parts.slice(1)));
    }
  }

  set_request(request) {
    const ve = this.ve;
    this.request = request;
    if (!request) return;
    if (truthy(request.active)) {
      this._move_request = request;
      for (const side of [this.me, this.foe]) {
        for (const m of this.mons[side]) {
          if (truthy(pop(m.vol, 'choicelock_gone', null))) pop(m.vol, 'choicelock');
        }
      }
    }
    const party = request.side.pokemon;
    for (let k = 0; k < Math.min(2, party.length); k++) {
      const p = party[k];
      if (p.active) {
        const [side, , m] = this._mon(p.ident.replace(': ', 'a: '), false);
        if (m.slot !== k) {
          const shown = this.mons[side].find((o) => o.slot === k && o !== m) ?? null;
          Tracker._take_over(m, shown, k, this.K);
        }
      }
    }
    for (const p of party) {
      const [side, , m] = this._mon(ch(p.ident, 2) === ':' ? p.ident.replace(': ', 'a: ') : p.ident, false);
      if (!m.brought) m.types = m.live_types();
      m.brought = true;
      const st = p.stats;
      const cond = p.condition;
      if (cond.startsWith('0') && truthy(m.stats)) {
        this._hp(side, m, cond);
        continue;
      }
      let mx;
      if (!cond.startsWith('0')) mx = pyInt(cond.split(' ')[0].split('/')[1]);
      else mx = truthy(m.stats) ? m.stats[0] : 1;
      m.stats = [mx, st.atk, st.def, st.spa, st.spd, st.spe];
      if (!this.open_sheets) {
        m.item = p.item ? ve.lookup('item', p.item) : 0;
        if ('transform' in m.vol && truthy(p.moves)) {
          let nw = p.moves.map((x) => requestMove(ve, x)).slice(0, 4);
          nw = [...nw, ...new Array(4 - nw.length).fill(0)];
          m.pp = [0, 1, 2, 3].map((k) => (nw[k] && nw[k] === m.moves[k] ? m.pp[k] : nw[k] ? Math.min(5, ve.max_pp(nw[k], m.fmt)) : 0));
          m.moves = nw;
        }
      }
      if ('raw' in m.vol) m.stats.splice(1, 5, ...m.vol.raw);
      this._hp(side, m, cond);
    }
    const active = request.active || [];
    for (let k = 0; k < active.length; k++) {
      const act = active[k];
      if (k >= party.length) break;
      const [, , m] = this._mon(party[k].ident.replace(': ', 'a: '), false);
      for (const mv of act.moves || []) {
        const mid = requestMove(ve, mv.id ?? '');
        if (m.moves.includes(mid) && 'pp' in mv) m.pp[m.moves.indexOf(mid)] = mv.pp;
      }
      const moves = act.moves || [];
      const locked = moves.length === 1 && RAMPAGE_MOVES.has(toId(moves[0].id ?? ''));
      if (locked && !('lockedmove' in m.vol)) m.vol.lockedmove = [ve.lookup('move', moves[0].id), 1, this.turn];
      else if (!locked && 'lockedmove' in m.vol) pop(m.vol, 'lockedmove');
    }
  }

  _flash_fire_watch(side, idx, mid, a) {
    const ve = this.ve, K = this.K;
    this._ff_pending = null;
    if (!mid || moveType(mid) !== moveType(K.FLAMETHROWER) || a.slice(3).some((x) => ['[still]', '[notarget]', '[miss]'].includes(x))) return;
    const tgt = ve.move_target(mid).toLowerCase();
    let cands, lone;
    if (tgt === 'alladjacentfoes' || tgt === 'alladjacent') {
      const sides = tgt === 'alladjacent' ? [this.me, this.foe] : [side === this.me ? this.foe : this.me];
      cands = [];
      for (const s2 of sides) this.mons[s2].forEach((o, k) => { if (o.slot !== null && !o.fainted) cands.push([s2, k]); });
      lone = false;
    } else {
      if (a.length < 3 || split1(a[2], ': ')[0].length !== 3 || ![this.me, this.foe].includes(a[2].slice(0, 2))) return;
      cands = [this._mon(a[2]).slice(0, 2)];
      lone = true;
    }
    const keep = [];
    for (const [s2, k] of cands) {
      const o = this.mons[s2][k];
      const unknown = lone && !o.ability && !('gastroacid' in o.vol) && !('ngas' in o.vol) && !this.open_sheets;
      if (!(s2 === side && k === idx) && !('abilityflashfire' in o.vol) && (o.ability === K.FLASH_FIRE || unknown)) keep.push([s2, k]);
    }
    if (keep.length) this._ff_pending = [[side, idx], keep, lone, new Set()];
  }

  _flash_fire_settle(kind, a) {
    const [user, cands, , named] = this._ff_pending;
    if (kind.startsWith('-')) {
      if (kind === '-fail' || (kind === '-activate' && a.length > 1 && a[1] === 'move: Powder')) {
        this._ff_pending = null;
        return;
      }
      for (const x of ['-miss', '-activate', '-immune', '-block'].includes(kind) ? a.slice(0, 2) : a.slice(0, 1)) {
        if (split1(x, ': ')[0].length === 3 && [this.me, this.foe].includes(x.slice(0, 2))) named.add(key(...this._mon(x).slice(0, 2)));
      }
      return;
    }
    this._ff_pending = null;
    for (const [s2, k] of cands) {
      const o = this.mons[s2][k];
      if (named.has(key(s2, k)) || o.fainted || o.slot === null) continue;
      o.vol.abilityflashfire = true;
      if (!o.ability) this._set_ability(o, this.K.FLASH_FIRE);
      const res = this.mons[user[0]][user[1]].result;
      if (res !== null) res.miss = true;
    }
  }

  _lmUser() {
    return this.mons[this._last_move[0]][this._last_move[1]];
  }

  _line(kind, a) {
    const ve = this.ve, K = this.K;
    if (this._ff_pending !== null) this._flash_fire_settle(kind, a);
    if (this._last_move && kind.startsWith('-')) {
      const user = this._lmUser();
      if (user.result !== null) {
        user.result.still = false;
        if (kind === '-heal' && !a.slice(2).some((x) => x.startsWith('[from]') || x === '[silent]')) user.result.hit = true;
      }
    }
    if (this._last_move && ['-ability', '-start', '-heal', '-boost', '-immune', '-activate'].includes(kind)
      && a.slice(1).some((x) => {
        const v = x.replaceAll('[from] ', '').replaceAll('ability: ', '');
        return kind !== '-activate' ? ABSORBERS.has(v) : v === 'Telepathy';
      })) {
      const user = this._lmUser();
      if (user.result !== null && this._last_move[2] !== K.PERISH_SONG) user.result.miss = true;
    }
    if (this._last_move && kind === '-start' && a.length > 1 && a[1] === 'confusion' && !a.slice(2).some((x) => x.startsWith('['))) {
      const [s0, i0] = this._mon(a[0]);
      if (!(s0 === this._last_move[0] && i0 === this._last_move[1])) {
        const user = this._lmUser();
        if (user.result !== null) user.result.hit = true;
      }
    }
    if (kind === 'switch' || kind === 'drag') {
      let [side, idx, m] = this._mon(a[0], false, a[1]);
      m.gender = detailsGender(a[1]);
      const shownName = a[1].split(',')[0];
      if (side === this.foe && !this.open_sheets && toId(shownName) !== toId(m.sheet.species)
        && toId(previewSpecies(shownName)) === toId(m.sheet.species)) {
        const sp = ve.lookup('species', shownName);
        if (sp && sp !== m.species) {
          m.species = sp;
          m.types = m.live_types();
        }
      }
      let slot = this._slot(a[0]);
      if (side === this.foe && m.slot !== null && m.slot !== slot && !m.fainted) {
        const holder = this.mons[side].find((o) => o.ability === K.ILLUSION && o !== m) ?? null;
        if (holder === null) this.illusion_seen = true;
        if (holder !== null) {
          if (slot === 0 && this.mons[side].filter((o) => o.fainted).length >= 2) {
            m.before_switch_in = [m.hp, m.status, m.toxic_stage, m.fainted, m.item];
            m = holder;
          } else {
            Tracker._take_over(holder, m, m.slot, K);
          }
        }
      }
      m.before_switch_in = [m.hp, m.status, m.toxic_stage, m.fainted, m.item];
      m.moved = false;
      m.acted = false;
      m.revealed = true;
      slot = this._slot(a[0]);
      let out = this.mons[side].findIndex((o) => o.slot === slot);
      if (out < 0) out = null;
      let baton = null;
      if (out !== null && a.slice(3).includes('[from] Baton Pass')) {
        const o = this.mons[side][out];
        let keys = ['confusion', 'perish', 'taunt', 'healblock', 'substitute', 'trapped', 'trapped_by', 'gmax_trap', 'gastroacid'];
        if (o.fmt != null && o.fmt.startsWith('gen9champions')) keys = [...keys, 'abilityflashfire'];
        const carried = {};
        for (const k of keys) if (k in o.vol) carried[k] = o.vol[k];
        baton = [[...o.boosts], carried];
      } else if (out !== null && a.slice(3).includes('[from] Shed Tail')) {
        const o = this.mons[side][out];
        baton = [[0, 0, 0, 0, 0, 0, 0], 'substitute' in o.vol ? { substitute: true } : {}];
      }
      let holder = null;
      if (side === this.foe && out === idx && !m.revived) {
        const h = this.mons[side].findIndex((o) => o.ability === K.ILLUSION && o !== m && o.slot === null && !o.fainted);
        holder = h < 0 ? null : h;
      }
      if (out !== null) {
        const o = this.mons[side][out];
        if (o.ability === K.REGENERATOR && !o.fainted && o.hp > 0 && o.fmt != null && !o.fmt.startsWith('gen9champions')
          && (side === this.me || this.open_sheets)) {
          if (side === this.me && truthy(o.stats)) {
            const mx = o.stats[0];
            o.hp = Math.min(mx, pyRound(o.hp * mx) + Math.floor(mx / 3)) / mx;
          } else {
            o.hp = Math.min(100, Math.trunc(o.hp * 100 + 1e-6) + Math.floor(100 / 3)) / 100;
          }
        }
        o.switch_out();
      }
      if (holder !== null) m.vol.illusion_holder = holder;
      if (baton) {
        let carried;
        [m.boosts, carried] = baton;
        Object.assign(m.vol, carried);
        if ('gastroacid' in carried) {
          const cant = K.CANT_SUPPRESS_BY_FORMAT.get(this.format_index) ?? K.CANT_SUPPRESS;
          if (cant.has(m.ability)) pop(m.vol, 'gastroacid');
          else {
            m.vol.gastroacid = m.ability;
            m.ability = 0;
          }
        }
      }
      if (!m.brought) m.types = m.live_types();
      m.slot = slot;
      m.brought = true;
      m.fainted = false;
      m.turns_active = 0;
      if (m.status === 'tox') m.toxic_stage = 0;
      this._hp(side, m, a[2]);
      if (m.ability !== K.NEUTRALIZING_GAS && this._gas_holder([side, idx]) !== null) Tracker._suppress(m, K);
      const shownOut = this.shown[side][slot] !== null ? this.shown[side][slot] : out;
      this.shown[side][slot] = idx;
      if (this.turn === 0 && !this.leads[side].includes(idx) && this.leads[side].length < 2) this.leads[side].push(idx);
      const revived = out === idx && m.revived;
      m.revived = false;
      if (shownOut !== null && !revived) this._event(EV_SWITCH, [side, idx], [side, shownOut], slot);
      return;
    }
    if (kind === 'replace') {
      const [side, idx, m] = this._mon(a[0], false, a.length > 1 ? a[1] : null);
      const slot = this._slot(a[0]);
      const shown = this.mons[side].find((o) => o.slot === slot && o !== m) ?? null;
      Tracker._take_over(m, shown, slot, K);
      m.revealed = true;
      this.shown[side][slot] = idx;
      return;
    }
    if (kind === 'swap') {
      const [side, , m] = this._mon(a[0]);
      const to = pyInt(a[1]);
      [this.shown[side][to], this.shown[side][1 - to]] = [this.shown[side][1 - to], this.shown[side][to]];
      const other = this.mons[side].find((o) => o.slot === to && o !== m);
      if (other !== undefined) other.slot = m.slot;
      m.slot = to;
      return;
    }
    if (kind === 'turn') {
      this.started = true;
      if (a.length && isDigits(a[0])) {
        this.fainted_at_turn.set(parseInt(a[0], 10), Object.fromEntries([this.me, this.foe].map((s) => [s, this.mons[s].filter((m) => m.fainted).length])));
      }
      this._turn_counted = false;
      this._weather_upkeep = false;
      this._weather_fresh = false;
      for (const side of [this.me, this.foe]) {
        for (const m of this.mons[side]) {
          if (!K.CHOICE_ITEMS.has(m.item)) pop(m.vol, 'choicelock');
          pop(m.vol, 'shelltrap');
        }
      }
      for (const side of [this.me, this.foe]) for (const m of this.mons[side]) if (m.slot !== null && !m.fainted) m.turns_active += 1;
      return;
    }
    if (kind === 'upkeep') {
      this._future_hit = null;
      for (const side of [this.me, this.foe]) {
        for (const m of this.mons[side]) {
          if (m.status === 'tox' && m.slot !== null && !m.fainted && get(m.vol, 'tox_counted') !== this.turn) m.toxic_stage = Math.min(15, m.toxic_stage + 1);
        }
      }
      for (const side of [this.me, this.foe]) {
        for (const m of this.mons[side]) {
          if (truthy(get(m.vol, 'protect')) && m.stall_turn !== this.turn) {
            m.vol.protect = false;
            m.protect_streak = 0;
          }
        }
      }
      for (const side of [this.me, this.foe]) {
        for (const m of this.mons[side]) {
          const lock = get(m.vol, 'lockedmove');
          if (truthy(lock) && (lock[2] !== this.turn || m.status === 'slp')) pop(m.vol, 'lockedmove');
          if (get(m.vol, 'rollout') != null && m.vol.rollout !== this.turn) pop(m.vol, 'rollout');
          if (get(m.vol, 'lockon') != null && m.vol.lockon !== this.turn) pop(m.vol, 'lockon');
        }
      }
      for (const side of [this.me, this.foe]) for (const m of this.mons[side]) if ('dynamax' in m.vol) m.vol.dynamax += 1;
      this._rampage = null;
      this.turn += 1;
      this._turn_counted = true;
      for (const side of [this.me, this.foe]) for (const m of this.mons[side]) if ('roost' in m.vol) m.types = pop(m.vol, 'roost');
      this._tick();
      return;
    }
    if (kind === 'win' || kind === 'tie') {
      if (!this._turn_counted) {
        this.turn += 1;
        if (this._weather_upkeep && this.weather_turns > 0) {
          this.weather_turns -= 1;
          if (this.weather_turns === 0) this.weather = 0;
        }
      }
      this.over = true;
      return;
    }
    if (kind === 'faint') {
      const [side, idx, m] = this._mon(a[0]);
      if (this._last_move && this._last_move[0] === side && this._last_move[1] === idx && this._last_move[2] === K.HEALING_WISH && m.slot !== null) {
        this._set_healing_wish(side, m.slot, true);
      }
      m.hp = 0.0;
      m.fainted = true;
      m.untransform();
      m.clear_mimic();
      m.ability = m.base_ability;
      if (m.pre_forme) {
        [m.species, m.pre_forme] = [m.pre_forme, 0];
        m.types = m.live_types();
        if (truthy(m.stats)) m.stats = [m.stats[0], ...ve.set_stats(m.sheet, m.species, m.fmt).slice(1)];
      }
      if ('raw' in m.vol && truthy(m.stats)) m.stats = [m.stats[0], ...ve.set_stats(m.sheet, m.species, m.fmt).slice(1)];
      m.dynamax_fainted = 'dynamax' in m.vol;
      m.vol = {};
      m.boosts = [0, 0, 0, 0, 0, 0, 0];
      if (m.tera) {
        m.tera = false;
        m.types = m.live_types();
      }
      if (m.slot !== null) {
        const partner = this.mons[side].find((o) => o.slot === 1 - m.slot && !o.fainted);
        if (partner !== undefined) pop(partner.vol, 'commanding');
      }
      this._event(EV_FAINT, [side, idx], null, 0);
      return;
    }
    if (kind === '-damage' || kind === '-heal' || kind === '-sethp') {
      const [side, idx, m] = this._mon(a[0]);
      this._hp(side, m, a[1]);
      const frmX = a.slice(2).find((x) => x.startsWith('[from]'));
      const frm = frmX === undefined ? null : frmX;
      if (kind === '-damage' && frm === null) {
        this._hit(side, idx, a[0]);
        const src = this._last_move !== null ? this._last_move.slice(0, 3)
          : this._future_hit !== null ? [...this._future_hit, this._future_move] : null;
        if (src !== null && !K.NO_STELLAR_SPEND.has(src[2])) {
          let user = this.mons[src[0]][src[1]];
          if ('illusion_holder' in user.vol) user = this.mons[src[0]][user.vol.illusion_holder];
          if (user.tera && user.tera_shown === STELLAR && user.species !== K.TERAPAGOS_STELLAR) {
            const t = src[2] === K.TERA_BLAST ? STELLAR : moveType(src[2]);
            if (t) user.stellar_spent |= 1 << t;
          }
        }
      }
      if (kind === '-heal' && frm === '[from] move: Revival Blessing') {
        m.fainted = false;
        m.revived = true;
        this.side[side].revivals += 1;
      }
      if (kind === '-heal' && frm === '[from] move: Healing Wish' && m.slot !== null) this._set_healing_wish(side, m.slot, false);
      if (kind === '-damage' && frm === '[from] confusion') {
        this._event(EV_MOVE, [side, idx], null, 0, -1);
        this._last_move = null;
        pop(m.vol, 'charging');
        if (!sameMon(this._dance, side, idx)) m.acted = true;
        this._dance = null;
        pop(m.vol, 'glaiverush');
        pop(m.vol, 'destinybond');
        m.result = { fail: true, miss: false, hit: false, null: false, still: false };
        m.result_turn = this.turn;
      }
      if (frm === '[from] Leech Seed') {
        const of = ofArg(a.slice(2));
        if (of && 'ab'.includes(ch(of, 2))) {
          const sideNo = { p1: 0, p2: 1 }[of.slice(0, 2)];
          if (sideNo === undefined) throw new TrackerError(`KeyError ${of.slice(0, 2)}`);
          m.vol.leechseed = sideNo * 2 + 'ab'.indexOf(of[2]) + 1;
        }
      }
      if (m.status === 'tox' && frm && (frm.includes('psn') || (kind === '-heal' && frm === '[from] ability: Poison Heal'))) {
        m.toxic_stage = Math.min(15, m.toxic_stage + 1);
        m.vol.tox_counted = this.turn;
      }
      return;
    }
    if (kind === '-status') {
      const [, , m] = this._mon(a[0]);
      m.status = a[1];
      m.toxic_stage = 0;
      if (a[1] === 'tox' && a.slice(2).includes('[from] item: Toxic Orb')) m.vol.tox_counted = this.turn;
      m.status_tries = 0;
      m.rest_sleep = a.slice(2).includes('[from] move: Rest');
      if (a[1] === 'slp') pop(m.vol, 'yawn');
      return;
    }
    if (kind === '-curestatus') {
      const m = a[0].includes(': ') ? this._mon(a[0])[2] : null;
      if (m) {
        m.status = '';
        m.toxic_stage = 0;
      }
      return;
    }
    if (kind === '-boost' || kind === '-unboost') {
      const [, , m] = this._mon(a[0]);
      const d = pyInt(a[2]) * (kind === '-boost' ? 1 : -1);
      if (d) m.vol[d > 0 ? 'stats_raised' : 'stats_lowered'] = true;
      const i = BOOSTS[a[1]];
      if (i === undefined) throw new TrackerError(`KeyError ${a[1]}`);
      m.boosts[i] = Math.max(-6, Math.min(6, m.boosts[i] + d));
      return;
    }
    if (kind === '-setboost') {
      const [, , m] = this._mon(a[0]);
      const i = BOOSTS[a[1]];
      if (i === undefined) throw new TrackerError(`KeyError ${a[1]}`);
      m.boosts[i] = pyInt(a[2]);
      return;
    }
    if (kind === '-clearboost' || kind === '-clearallboost') {
      const targets = kind === '-clearboost' ? [this._mon(a[0])[2]] : Object.values(this.mons).flat();
      for (const m of targets) m.boosts = [0, 0, 0, 0, 0, 0, 0];
      return;
    }
    if (kind === '-clearnegativeboost') {
      const m = this._mon(a[0])[2];
      m.boosts = m.boosts.map((b) => Math.max(0, b));
      return;
    }
    if (kind === '-weather') {
      const w = WEATHERS[a[0]] ?? 0;
      if (a.slice(1).some((x) => x === '[upkeep]')) {
        this._weather_upkeep = true;
        return;
      }
      this.weather = w;
      this.weather_name = a[0];
      this.weather_source = null;
      if (STRONG_WEATHERS.includes(a[0])) {
        this.weather_turns = 0;
        const of = ofArg([...a]);
        if (of) {
          const [side, idx] = this._mon(of);
          this.weather_source = [side, idx];
        }
        return;
      }
      if (w === 0) {
        this.weather_turns = 0;
        return;
      }
      if (this.format_index === 1 && a.slice(1).some((x) => x.startsWith('[from] ability:'))) {
        this.weather_turns = 0;
        return;
      }
      const setter = this._setter(a);
      const rock = WEATHER_ROCKS[w];
      this.weather_turns = setter !== null && setter.item && ve.lookup('item', rock) === setter.item ? 8 : 5;
      this._weather_fresh = this._weather_upkeep;
      return;
    }
    if (kind === '-fieldstart') {
      const name = a[0].replaceAll('move: ', '');
      const setter = this._setter(a);
      if (name in TERRAINS) {
        this.terrain = TERRAINS[name];
        const ext = ve.lookup('item', 'Terrain Extender');
        this.terrain_turns = setter !== null && setter.item === ext && !this.magic_room ? 8 : 5;
      } else if (name === 'Trick Room') this.trick_room = 5;
      else if (name === 'Gravity') this.gravity = 5;
      else if (name === 'Magic Room') this.magic_room = true;
      else this.other_fields.add(name);
      return;
    }
    if (kind === '-fieldend') {
      const name = a[0].replaceAll('move: ', '');
      if (name in TERRAINS) {
        this.terrain = 0;
        this.terrain_turns = 0;
      } else if (name === 'Trick Room') this.trick_room = 0;
      else if (name === 'Gravity') this.gravity = 0;
      else if (name === 'Magic Room') this.magic_room = false;
      else this.other_fields.delete(name);
      return;
    }
    if (kind === '-swapsideconditions') {
      const keys = ['reflect', 'lightscreen', 'auroraveil', 'tailwind', 'safeguard', 'stealthrock', 'spikes', 'toxicspikes', 'stickyweb',
        'gmax_residual', 'steelsurge', 'hazard_order'];
      const mine = this.side[this.me], theirs = this.side[this.foe];
      for (const k of keys) [mine[k], theirs[k]] = [theirs[k], mine[k]];
      return;
    }
    if (kind === '-sidestart' || kind === '-sideend') {
      const side = a[0].slice(0, 2);
      const cond = toId(a[1].replaceAll('move: ', ''));
      const S = this.side[side];
      if (S === undefined) throw new TrackerError(`KeyError ${side}`);
      const k = HAZARD_INDEX[cond];
      if (kind === '-sidestart' && k !== undefined && !S[cond === 'gmaxsteelsurge' ? 'steelsurge' : cond]) {
        this.hazard_seq = Math.min(this.hazard_seq + 1, 0xFFFF);
        S.hazard_order[k] = this.hazard_seq;
      }
      if (GMAX_RESIDUALS.includes(cond)) S.gmax_residual[GMAX_RESIDUALS.indexOf(cond)] = kind === '-sidestart' ? 4 : 0;
      else if (cond === 'gmaxsteelsurge') S.steelsurge = kind === '-sidestart';
      if (cond === 'stealthrock' || cond === 'stickyweb') S[cond] = kind === '-sidestart';
      else if (cond === 'spikes' || cond === 'toxicspikes') {
        const cap = cond === 'spikes' ? 3 : 2;
        S[cond] = kind === '-sidestart' ? Math.min(cap, S[cond] + 1) : 0;
      } else if (cond === 'safeguard') S[cond] = kind === '-sidestart' ? 5 : 0;
      if (['reflect', 'lightscreen', 'auroraveil', 'tailwind'].includes(cond)) {
        if (kind === '-sideend') S[cond] = 0;
        else {
          const setter = this._last_move_mon();
          const clay = ve.lookup('item', 'Light Clay');
          S[cond] = cond === 'tailwind' ? 4 : setter !== null && setter.item === clay && !this.magic_room ? 8 : 5;
        }
      }
      return;
    }
    if (kind === '-mega') {
      const [side, , m] = this._mon(a[0]);
      m.mega = true;
      this.side[side].mega_used = true;
      return;
    }
    if (kind === '-burst') {
      const [side, , m] = this._mon(a[0]);
      m.mega = true;
      this.side[side].ultra_used = true;
      return;
    }
    if (kind === '-zpower') {
      const [side, idx] = this._mon(a[0]);
      this.side[side].z_used = true;
      this._zpower = [side, idx];
      return;
    }
    if (kind === '-invertboost') {
      const m = this._mon(a[0])[2];
      m.boosts = m.boosts.map((b) => -b);
      return;
    }
    if (kind === '-terastallize') {
      const [side, , m] = this._mon(a[0]);
      if ('illusion_holder' in m.vol) {
        const holder = this.mons[side][m.vol.illusion_holder];
        holder.tera = true;
        holder.tera_shown = typeId(a[1]);
        holder.tera_types();
        m.tera_shown = holder.tera_shown;
        if (m.tera_shown !== STELLAR) m.types = [m.tera_shown, 0];
      } else {
        m.tera = true;
        m.tera_shown = typeId(a[1]);
        m.tera_types();
        m.vol.tera_logged = true;
      }
      this.side[side].tera_used = true;
      return;
    }
    if (kind === '-primal') {
      this._mon(a[0])[2].mega = true;
      return;
    }
    if (kind === 'detailschange') {
      const [side, , m] = this._mon(a[0]);
      let sp = ve.lookup('species', a[1].split(',')[0]);
      if (sp && sp === ve.lookup('species', 'greninja') && m.species === ve.lookup('species', 'greninjaash') && (side === this.me || this.open_sheets)) {
        sp = ve.lookup('species', 'greninjabond');
      }
      if (sp) {
        const oldSpecies = m.species;
        m.species = sp;
        if (sp === K.ZYGARDE_COMPLETE && !m.fainted) m.mega = true;
        m.types = m.live_types();
        m.tera_types();
        if (m.fainted && m.sheet && m.sheet.ability) m.base_ability = ve.lookup('ability', m.sheet.ability);
        else m.base_ability = ve.species_ability(sp);
        this._set_ability(m, m.base_ability);
        pop(m.vol, 'raw');
        if (side === this.me) {
          const hp = truthy(m.stats) ? m.stats[0] : null;
          m.stats = [...ve.set_stats(m.sheet, sp, m.fmt)];
          if (hp !== null && ve.set_stats(m.sheet, oldSpecies, m.fmt)[0] === m.stats[0]) m.stats[0] = hp;
        }
      }
      return;
    }
    if (kind === '-ability' && a[1] === 'Neutralizing Gas' && a.length === 2) {
      const [side, idx, m] = this._mon(a[0]);
      this._set_ability(m, K.NEUTRALIZING_GAS);
      pop(m.vol, 'ngas_ended');
      for (const sd of [this.me, this.foe]) {
        for (const o of this.mons[sd]) if (o !== m && o.slot !== null && !o.fainted) Tracker._suppress(o, K);
      }
      void side; void idx;
      return;
    }
    if (kind === '-end' && a.length > 1 && a[1] === 'ability: Neutralizing Gas') {
      this._mon(a[0])[2].vol.ngas_ended = true;
      this._release_gas();
      return;
    }
    if (kind === '-activate' && a.length > 2 && a[1] === 'ability: Symbiosis') {
      const of = ofArg(a.slice(3));
      this._mon(a[0])[2].item = 0;
      if (of) this._mon(of)[2].item = ve.lookup('item', a[2]);
      return;
    }
    if (kind === '-singleturn' && a.length > 1 && a[1] === 'move: Shell Trap') this._mon(a[0])[2].vol.shelltrap = 1;
    if (kind === '-activate' && a.length > 1 && a[1] === 'ability: Battle Bond') this._mon(a[0])[2].bond = true;
    if (kind === '-activate' && a.length > 1 && a[1] === 'ability: Dancer') {
      this._dance = this._mon(a[0]).slice(0, 2);
      return;
    }
    if (kind === '-activate' && a.length > 1 && a[1] === 'ability: Commander') {
      this._mon(a[0])[2].vol.commanding = true;
      return;
    }
    if (kind === '-ability') {
      const [side, idx, m] = this._mon(a[0]);
      if (a[1] === 'Unnerve' && a.length === 2) m.vol.unnerved = true;
      else if (a[1] !== 'As One') pop(m.vol, 'unnerved');
      if (a[1] === 'Unnerve' && a.length === 2 && K.AS_ONE.has(Tracker._real_ability(m))) return;
      if ((a[1] === 'Chilling Neigh' || a[1] === 'Grim Neigh') && K.AS_ONE.has(Tracker._real_ability(m))) return;
      if (a[1] === 'As One') {
        if (!K.AS_ONE.has(Tracker._real_ability(m))) {
          const of = ofArg(a.slice(2));
          const src = of ? Tracker._real_ability(this._mon(of)[2]) : 0;
          if (K.AS_ONE.has(src)) this._set_ability(m, src);
        }
        return;
      }
      const ab = ve.lookup('ability', a[1]);
      if (ab && !a.slice(2).some((x) => x.startsWith('[from] ability:') && !['Trace', 'Receiver', 'Power of Alchemy'].some((k) => x.includes(k)))) {
        this._set_ability(m, ab);
        if (m.slot !== null && !m.fainted && this._gas_holder([side, idx]) !== null) Tracker._suppress(m, K);
      }
      if (a[1] === 'Perish Body' && this._last_move) {
        for (const mon of [this._lmUser(), m]) if (!mon.fainted && !truthy(get(mon.vol, 'perish'))) mon.vol.perish = 4;
      }
      if (a[1] === 'Supersweet Syrup') m.syrup = true;
      return;
    }
    if (kind === '-transform') {
      const [side, idx, m] = this._mon(a[0]);
      const [tside, , t] = this._mon(a[1]);
      if (m.ability === K.NEUTRALIZING_GAS && this._gas_holder([side, idx]) === null) this._release_gas();
      m.vol.transform = [m.species, [...m.moves], [...m.pp]];
      m.vol.raw = this._raw(tside, t);
      m.species = t.species;
      m.types = [...get(t.vol, 'roost', t.types)];
      m.tera_types();
      m.moves = [...t.moves];
      m.pp = m.moves.map((mv) => (mv ? 5 : 0));
      m.boosts = [...t.boosts];
      m.times_attacked = t.times_attacked;
      for (const k of ['focusenergy', 'dragoncheer', 'dragoncheer_dragon']) {
        pop(m.vol, k);
        if (k in t.vol) m.vol[k] = t.vol[k];
      }
      this._set_ability(m, Tracker._real_ability(t));
      if (m.ability === K.NEUTRALIZING_GAS && this._gas_holder([side, idx]) !== null) {
        m.vol.ngas = K.NEUTRALIZING_GAS;
        m.ability = 0;
      }
      const cl = get(m.vol, 'choicelock');
      if (!(cl === undefined || cl === null || cl === true) && !m.moves.includes(m.vol.choicelock)) m.vol.choicelock_gone = true;
      if (side === this.me && truthy(m.stats)) m.stats.splice(1, 5, ...m.vol.raw);
      return;
    }
    if (kind === '-endability') {
      const [, , m] = this._mon(a[0]);
      if (!('gastroacid' in m.vol)) {
        m.vol.gastroacid = pop(m.vol, 'ngas', m.ability);
        m.ability = 0;
      }
      return;
    }
    if (kind === 'poke' && !this.open_sheets && a.length > 2 && a[0] === this.foe) {
      const k = this._poke_seen = this._poke_seen + 1;
      if (k <= this.mons[this.foe].length && !PREVIEW_HIDES_ITEMS.includes(this.format_index)) {
        this.mons[this.foe][k - 1].item = a[2] === 'item' || a[2] === 'mail' ? UNKNOWN_ITEM : 0;
      }
      return;
    }
    if (kind === '-item' && !a[0]) return;
    if (kind === '-item') {
      const [, , m] = this._mon(a[0]);
      const trick = a.slice(2).some((x) => x === '[from] move: Trick' || x === '[from] move: Switcheroo');
      if (m.item && trick) m.vol.item_consumed = true;
      if (a.slice(2).includes('[from] ability: Pickpocket')) pop(m.vol, 'item_consumed');
      m.item = ve.lookup('item', a[1]);
      if (trick && get(this._spent, a[0]) === a[1]) m.item = 0;
      if (a.slice(2).includes('[from] ability: Magician')) {
        const of = ofArg(a.slice(2));
        if (of) this._mon(of)[2].item = 0;
      }
      if (K.CHOICE_ITEMS.has(m.item)) pop(m.vol, 'choicelock');
      return;
    }
    if (kind === '-enditem') {
      const [side, , m0] = this._mon(a[0]);
      let m = m0;
      if ('illusion_holder' in m.vol) m = this.mons[side][m.vol.illusion_holder];
      if (!a.slice(2).some((x) => x.startsWith('[from]'))) this._spent[a[0]] = a[1];
      m.item = 0;
      m.vol.item_consumed = true;
      if (toId(a[1]) === 'powerherb') pop(m.vol, 'charging');
      return;
    }
    if (kind === '-anim') {
      const [, , m] = this._mon(a[0]);
      pop(m.vol, 'charging');
      return;
    }
    if (kind === '-start' || kind === '-end') {
      this._start_end(kind, a);
      return;
    }
    if (kind === '-activate' && a.length > 3 && ['move: Spite', 'move: Eerie Spell', 'move: G-Max Depletion'].includes(a[1])) {
      const m = this._mon(a[0])[2], mid = ve.lookup('move', a[2]);
      if (m.moves.includes(mid) && isDigits(a[3])) {
        const k = m.moves.indexOf(mid);
        m.pp[k] = Math.max(0, m.pp[k] - parseInt(a[3], 10));
      }
      return;
    }
    if (kind === '-activate' && a.length > 1 && (a[1] === 'move: Lock-On' || a[1] === 'move: Mind Reader')) {
      this._mon(a[0])[2].vol.lockon = this.turn;
      return;
    }
    if (kind === '-activate' && a.length > 2 && a[1] === 'move: Sketch') {
      const m = this._mon(a[0])[2], nw = ve.lookup('move', a[2]);
      if (m.moves.includes(K.SKETCH) && nw) {
        const k = m.moves.indexOf(K.SKETCH);
        m.moves[k] = nw;
        m.pp[k] = basePp(ve, nw, m.fmt);
      }
      return;
    }
    if (kind === '-activate' && a.length > 2 && a[1] === 'ability: Mummy') {
      this._set_ability(this._mon(a[2])[2], ve.lookup('ability', 'Mummy'));
      return;
    }
    if (kind === '-activate' && a.length > 1 && (a[1] === 'Skill Swap' || a[1] === 'move: Skill Swap')) {
      const [, , m] = this._mon(a[0]);
      const of = ofArg(a.slice(2));
      if (of) {
        const o = this._mon(of)[2];
        Tracker._end_flash_fire(m);
        Tracker._end_flash_fire(o);
        const named = a.slice(2, 4).filter((x) => !x.startsWith('['));
        if (named.length === 2 && named.every(Boolean)) {
          this._set_ability(m, ve.lookup('ability', named[0]));
          this._set_ability(o, ve.lookup('ability', named[1]));
        } else {
          const mine = Tracker._real_ability(m), theirs = Tracker._real_ability(o);
          this._set_ability(m, theirs);
          this._set_ability(o, mine);
        }
      }
      return;
    }
    if (kind === '-activate' && a.length > 1 && a[1] in SPLITS) {
      const of = ofArg(a.slice(2));
      if (of) {
        const pair = [this._mon(a[0]), this._mon(of)];
        const raws = pair.map(([sd, , mm]) => this._raw(sd, mm));
        for (const k of SPLITS[a[1]]) {
          if (a[1] === 'move: Speed Swap') [raws[0][k], raws[1][k]] = [raws[1][k], raws[0][k]];
          else raws[0][k] = raws[1][k] = Math.floor((raws[0][k] + raws[1][k]) / 2);
        }
        pair.forEach(([, , mm], i) => {
          mm.vol.raw = raws[i];
          mm.vol.split = true;
        });
      }
      return;
    }
    if (kind === '-formechange') {
      const [side, , m] = this._mon(a[0]);
      const sp = ve.lookup('species', a[1].split(',')[0]);
      if (sp) {
        m.pre_forme = m.pre_forme || m.species;
        m.species = sp;
        m.types = m.live_types();
        m.tera_types();
        if (side === this.me && truthy(m.stats)) m.stats = [m.stats[0], ...ve.set_stats(m.sheet, sp, m.fmt).slice(1)];
        pop(m.vol, 'raw');
      }
      return;
    }
    if (kind === '-copyboost') {
      const m = this._mon(a[0])[2], t = this._mon(a[1])[2];
      m.boosts = [...t.boosts];
      if (this.format_index !== 1) {
        for (const k of ['focusenergy', 'dragoncheer', 'dragoncheer_dragon', 'chistrike']) {
          pop(m.vol, k);
          if (k in t.vol) m.vol[k] = t.vol[k];
        }
      }
      return;
    }
    if (kind === '-swapboost' && a.length > 1) {
      const u = this._mon(a[0])[2], t = this._mon(a[1])[2];
      const named = a.length > 2 && !a[2].startsWith('[') ? a[2] : '';
      const idx = named ? named.split(',').map((x) => x.trim()).filter((x) => x in BOOSTS).map((x) => BOOSTS[x]) : [0, 1, 2, 3, 4, 5, 6];
      for (const i of idx) [u.boosts[i], t.boosts[i]] = [t.boosts[i], u.boosts[i]];
      return;
    }
    if (kind === '-activate' && a.length > 2 && (a[1] === 'Substitute' || a[1] === 'move: Substitute') && a[2] === '[damage]') {
      const [s, i] = this._mon(a[0]);
      this._hit(s, i, a[0], true);
      return;
    }
    if (kind === '-activate' && a.length > 1 && (a[1] === 'move: Feint' || a.slice(2).includes('[broken]'))) {
      if (this.format_index !== 1) this._mon(a[0])[2].vol.protect = false;
      return;
    }
    if (kind === '-activate' && a.length > 2 && a[1] === 'item: Leppa Berry') {
      const [, , m] = this._mon(a[0]);
      const mid = ve.lookup('move', a[2]);
      if (m.moves.includes(mid)) {
        const k = m.moves.indexOf(mid);
        m.pp[k] = Math.min(ve.max_pp(mid, m.fmt), m.pp[k] + 10);
      }
      return;
    }
    if (kind === '-activate') {
      if (a.length > 1 && a[1].startsWith('move: ') && TRAP_MOVES.includes(toId(a[1].slice(6)))) {
        const [, , m] = this._mon(a[0]);
        m.vol.trapped = true;
        const of = ofArg(a.slice(2));
        if (of && toId(a[1].slice(6)).startsWith('gmax')) {
          pop(m.vol, 'trapped_by');
          m.vol.gmax_trap = this._mon(of)[2].item === K.BINDING_BAND ? 'band' : 'plain';
        } else if (of) {
          pop(m.vol, 'gmax_trap');
          m.vol.trapped_by = this._mon(of).slice(0, 2);
        }
      }
      if (a.length > 1 && ['move: Protect', 'move: Wide Guard', 'move: Quick Guard'].includes(a[1]) && this._last_move) {
        const user = this._lmUser();
        if (user.result !== null) user.result.null = true;
      }
      if (a.length > 1 && a[1] === 'move: Psychic Terrain' && this._last_move) {
        const user = this._lmUser();
        if (user.result !== null) user.result.miss = true;
      }
      return;
    }
    if (kind === '-singlemove') {
      if (a[1] === 'Destiny Bond') this._mon(a[0])[2].vol.destinybond = true;
      return;
    }
    if (kind === '-singleturn') {
      const [, , m] = this._mon(a[0]);
      const flying = typeId('Flying');
      if (a[1] === 'move: Roost' && !('roost' in m.vol) && m.types.includes(flying)) {
        m.vol.roost = m.types;
        m.types = m.types.map((t) => (t === flying ? 0 : t));
      }
      return;
    }
    if (kind === '-prepare') {
      const [side, , m] = this._mon(a[0]);
      if (a[1] !== 'Chilly Reception') {
        m.metronome = m.metronome_prev;
        m.vol.charging = true;
        m.vol.charge_move = toId(a[1]);
        if (side === this.me) {
          const foe = side === this.me ? this.foe : this.me;
          const cp = {};
          for (const o of this.mons[foe]) if (o.slot !== null) cp[o.slot] = !o.fainted && o.ability === K.PRESSURE;
          m.vol.charge_pressure = cp;
        }
        if (m.result !== null) m.result.still = false;
      }
      return;
    }
    if (kind === '-mustrecharge') {
      const [, , m] = this._mon(a[0]);
      m.vol.recharge = true;
      return;
    }
    if (kind === 'move') {
      this._move(a);
      return;
    }
    if (kind === 'cant' && a.length > 1 && a[1] === 'Shell Trap') {
      const m = this._mon(a[0])[2];
      if (m.result !== null) m.result.null = true;
      return;
    }
    if (kind === 'cant') {
      if (a.slice(2).some((x) => x.startsWith('[of]'))) return;
      const [side, idx, m] = this._mon(a[0]);
      const dance = sameMon(this._dance, side, idx);
      this._dance = null;
      if (!dance) m.acted = true;
      pop(m.vol, 'glaiverush');
      pop(m.vol, 'destinybond');
      if (a[1] === 'slp' || a[1] === 'frz') m.status_tries += 1;
      m.result = { fail: a[1] !== 'recharge', miss: false, hit: false, null: a[1] === 'recharge', still: false };
      m.result_turn = this.turn;
      if (a[1] === 'recharge') pop(m.vol, 'recharge');
      pop(m.vol, 'charging');
      this._event(EV_MOVE, [side, idx], null, 0, -1);
      this._last_move = null;
      return;
    }
    if (kind === '-block' && a.length > 1 && a[1] === 'item: Ability Shield' && this._mon(a[0])[2].ability === K.TRACE) {
      this._mon(a[0])[2].vol.trace_blocked = true;
    }
    if (kind === '-miss' || kind === '-immune' || kind === '-block') {
      const user = this._last_move ? this._lmUser() : null;
      if (user !== null && user.result !== null && this._last_move[2] !== K.PERISH_SONG) user.result.miss = true;
      return;
    }
    if (kind === '-fieldactivate' && a[0] === 'move: Fairy Lock') {
      this.fairy_lock_turn = this.turn;
      return;
    }
    if (kind === '-fail') {
      if (this._last_move) {
        const [side, idx] = this._last_move;
        const mm = this.mons[side][idx];
        if (K.STALL_IDS.has(this._last_move[2])) {
          mm.vol.protect = false;
          mm.protect_streak = 0;
        }
        const extra = a.slice(1).filter((x) => !x.startsWith('['));
        const one = extra.length === 1 ? extra[0] : null;
        if (mm.result !== null && (one === 'move: Double Shock' || one === 'move: Burn Up')) mm.result.null = true;
        else if (mm.result !== null && extra.every((x) => x.startsWith('move: ') || x in STATUSES || x === 'heal')) mm.result.fail = true;
      }
    }
  }

  /** The -start / -end branch of tracker._line. */
  _start_end(kind, a) {
    const ve = this.ve, K = this.K;
    const [side, idx, m] = this._mon(a[0]);
    if (kind === '-end' && a[1] === 'Substitute' && a.length === 2) this._hit(side, idx, a[0], true);
    if (kind === '-end' && a.slice(2).includes('[partiallytrapped]')) {
      pop(m.vol, 'trapped');
      pop(m.vol, 'gmax_trap');
      return;
    }
    const eff = toId(a[1].replaceAll('move: ', ''));
    const on = kind === '-start';
    if (eff === 'dynamax') {
      if (on) {
        m.vol.dynamax = 0;
        this.side[side].dynamax_used = true;
        if (a.slice(2).includes('Gmax')) m.gmax = true;
        if (truthy(m.stats) && m.species !== K.SHEDINJA) {
          const level = m.sheet && typeof m.sheet === 'object' ? (m.sheet.dynamaxLevel ?? 10) : 10;
          m.vol.dynamax_base_hp = m.stats[0];
          m.stats[0] = Math.trunc(m.stats[0] * (1.5 + level * 0.05));
        }
      } else {
        pop(m.vol, 'dynamax');
        if ('dynamax_base_hp' in m.vol && truthy(m.stats)) m.stats[0] = pop(m.vol, 'dynamax_base_hp');
      }
      return;
    }
    if (eff === 'gmaxchistrike' && on) {
      m.vol.chistrike = Math.min(3, get(m.vol, 'chistrike', 0) + 1);
      return;
    }
    if (eff === 'mimic' && on && a.length > 2) {
      const mimic = ve.lookup('move', 'Mimic'), nw = ve.lookup('move', a[2]);
      if (m.moves.includes(mimic) && nw) {
        const k = m.moves.indexOf(mimic);
        m.vol.mimic = [k, mimic, m.pp[k]];
        m.moves[k] = nw;
        m.pp[k] = basePp(ve, nw, m.fmt);
      } else if (nw && side === this.foe && !this.open_sheets && !m.moves.includes(nw) && m.moves.includes(0)) {
        const k = m.moves.indexOf(0);
        m.vol.mimic = [k, 0, 0];
        m.moves[k] = nw;
      }
      return;
    }
    if (eff === 'powertrick') {
      const raw = this._raw(side, m);
      [raw[0], raw[1]] = [raw[1], raw[0]];
      m.vol.raw = raw;
      m.vol.powertrick = on;
      if (truthy(m.stats)) m.stats.splice(1, 5, ...raw);
      return;
    }
    if (eff === 'confusion' && on && a.slice(2).includes('[fatigue]')) pop(m.vol, 'lockedmove');
    if (eff === 'attract') {
      if (on) {
        const of = ofArg(a.slice(2));
        const src = of ? this._mon(of).slice(0, 2) : this._last_move ? this._last_move.slice(0, 2) : null;
        if (src !== null) m.vol.attract = src;
      } else pop(m.vol, 'attract');
      return;
    }
    if (eff === 'futuresight' || eff === 'doomdesire') {
      if (on) {
        const tgt = this._future_target;
        const pos = tgt ? split1(tgt, ': ')[0] : '';
        let tside, tslot;
        if (pos.length === 3) {
          tside = pos.slice(0, 2);
          tslot = pos.charCodeAt(2) - 97;
        } else {
          tside = pos ? pos.slice(0, 2) : side === this.me ? this.foe : this.me;
          tslot = tside === side && m.slot !== null ? 1 - m.slot : 0;
        }
        const name = eff === 'doomdesire' ? 'Doom Desire' : 'Future Sight';
        const S = this.side[tside];
        if (S === undefined) throw new TrackerError(`KeyError ${tside}`);
        S.future[tslot] = [this.turn, [side, idx], ve.lookup('move', name)];
      } else if (split1(a[0], ': ')[0].length === 3) {
        const S = this.side[a[0].slice(0, 2)];
        if (S === undefined) throw new TrackerError(`KeyError ${a[0].slice(0, 2)}`);
        const sl = this._slot(a[0]);
        const f = S.future[sl];
        S.future[sl] = null;
        this._last_move = null;
        this._future_hit = f ? f[1] : null;
        this._future_move = f ? f[2] : 0;
      }
      return;
    }
    if (eff === 'dragoncheer' && on && m.types.includes(typeId('Dragon'))) m.vol.dragoncheer_dragon = true;
    if (eff === 'encore' && on) m.vol.encore_move = m.last_move;
    else if (eff === 'disable' && on && a.length > 2) m.vol.disable_move = ve.lookup('move', a[2].replaceAll('move: ', ''));
    if (eff === 'leechseed' && on && (this._reflector || this._last_move)) {
      const ref = this._reflector || this._last_move.slice(0, 2);
      const seeder = this.mons[ref[0]][ref[1]];
      if (seeder.slot !== null) m.vol.leechseed = { p1: 0, p2: 1 }[ref[0]] * 2 + seeder.slot + 1;
    } else if (eff === 'magnetrise') {
      if (on) m.vol.magnetrise = this.turn;
      else pop(m.vol, 'magnetrise');
    } else if (eff.startsWith('perish')) {
      m.vol.perish = on ? pyInt(eff.at(-1)) : 0;
    } else if (eff.startsWith('stockpile')) {
      m.vol.stockpile = on ? pyInt(eff.at(-1)) : 0;
    } else if (eff === 'typechange' && !on) {
      m.types = m.live_types();
      m.tera_types();
    } else if (eff === 'typechange' && on && m.hp <= 0 && a.slice(3).includes('[from] ability: Mimicry')) {
      // pass
    } else if (eff === 'typechange' && on) {
      if (a.slice(3).some((x) => x === '[from] ability: Protean' || x === '[from] ability: Libero')) m.vol.protean = true;
      if (a[2].startsWith('[from]')) {
        const of = ofArg(a.slice(2));
        if (of) m.types = [...this._mon(of)[2].types];
      } else {
        const ts = a[2].split('/');
        m.types = [...ts.map((t) => typeId(t)), ...new Array(Math.max(0, 2 - ts.length)).fill(0)];
      }
    } else if (on) m.vol[eff] = true;
    else pop(m.vol, eff);
  }

  /** The move branch of tracker._line. */
  _move(a0) {
    const ve = this.ve, K = this.K;
    let a = a0;
    const pursuitHit = toId(a[1]) === 'pursuit' && a.slice(3).includes('[from] move: Pursuit');
    if (pursuitHit) a = strict(a.filter((x) => x !== '[from] move: Pursuit'));
    let zName = null, wasZ = false;
    if (this._zpower !== null && (() => { const [s, i] = this._mon(a[0]); return sameMon(this._zpower, s, i); })() && !fromArg(a, 3)) {
      wasZ = true;
      this._zpower = null;
      if (a[1].startsWith('Z-')) a = strict([a[0], a[1].slice(2), ...a.slice(2)]);
      else zName = a[1];
    }
    if (a.slice(3).some((x) => x === '[from] ability: Magic Bounce' || x === '[from] move: Magic Coat')) {
      this._reflector = this._mon(a[0]).slice(0, 2);
      if (this._last_move && this._lmUser().result !== null) this._lmUser().result.miss = true;
      return;
    }
    this._reflector = null;
    const [side, idx, m] = this._mon(a[0]);
    const dance = sameMon(this._dance, side, idx);
    this._dance = null;
    const choiceFail = dance && a.slice(3).includes('[still]') && !(a.length > 2 && a[2]) && !a.slice(3).includes('[from] ability: Dancer');
    if (dance && !a.slice(3).includes('[from] ability: Dancer')) a = strict([...a, '[from] ability: Dancer']);
    const wasMax = a[1].startsWith('Max ') || a[1].startsWith('G-Max ');
    const mid = ve.lookup(zName !== null || wasMax ? 'zmove' : 'move', a[1]);
    const maxBase = wasMax ? this._max_base(side, m, a[1], mid) : 0;
    this.battle_last_move = wasMax ? maxBase : mid;
    this.battle_last_move_z = wasZ;
    const last = this.history.at(-1);
    if (this.history.length && last[0] === EV_MOVE && sameMon(last[1], side, idx) && last[2] === null && last[3] === 0 && last[4] === -1
      && m.status === 'slp' && !fromArg(a, 3)) {
      this.history.pop();
    }
    this._metronome(m, mid, a);
    const reveal = wasMax ? 0 : zName === null ? mid : ve.z_base_move(mid);
    if (!fromArg(a, 3)) {
      m.move_turn = this.turn;
      if (!this.open_sheets && side === this.foe && reveal && reveal !== K.STRUGGLE && !m.moves.includes(reveal) && m.moves.includes(0)) {
        const k = m.moves.indexOf(0);
        m.moves[k] = reveal;
        m.pp[k] = 'transform' in m.vol ? Math.min(5, ve.max_pp(reveal, m.fmt)) : ve.max_pp(reveal, m.fmt);
        if (zName === null) m.move_names.set(reveal, a[1]);
      }
    }
    if (!fromArg(a, 3) && a.length > 2 && split1(a[2], ': ')[0].length === 3 && [this.me, this.foe].includes(a[2].slice(0, 2))
      && mid && ve.move_choice_target(mid) !== 'none') {
      m.last_move_target = this._slot(a[2]) + (a[2].slice(0, 2) === side ? 2 : 0);
    }
    if (!dance) {
      m.moved = true;
      m.acted = true;
    }
    pop(m.vol, 'glaiverush');
    pop(m.vol, 'destinybond');
    if (toId(a[1]) === 'minimize') m.vol.minimize = true;
    if (toId(a[1]) === 'naturalgift' && this.format_index === 1 && !fromArg(a, 3)) {
      m.item = 0;
      m.vol.item_consumed = true;
    }
    if ((m.status === 'slp' || m.status === 'frz') && !fromArg(a, 3)) m.status_tries += 1;
    if (dance || !a.slice(3).some((x) => x.startsWith('[from]') && x !== '[from] lockedmove')) {
      m.result = { fail: a.slice(3).includes('[notarget]'), miss: false, hit: false, null: false,
        still: a.slice(3).includes('[still]') && !(a.length > 2 && a[2]) };
      m.result_turn = this.turn;
      if (!a.slice(3).includes('[from] lockedmove') && !dance) m.used.set(mid, (m.used.get(mid) ?? 0) + 1);
    }
    if (toId(a[1]) === 'wish' && m.slot !== null && this.side[side].wish[m.slot][0] !== this.turn - 1) {
      const mx = truthy(m.stats) ? m.stats[0] : ve.set_stats(m.sheet, m.species, m.fmt)[0];
      this.side[side].wish[m.slot] = [this.turn, Math.max(1, Math.floor(mx / 2))];
    }
    if (side === this.me && mid && m.moves.includes(mid) && !fromArg(a, 3) && !('charging' in m.vol)) {
      this._deduct_pp(side, m, mid, pursuitHit ? '' : a.length > 2 ? a[2] : '');
    } else if (side === this.me && wasMax && !fromArg(a, 3) && m.slot !== null) {
      const k = this._max_slot(m, a[1]);
      if (k !== null) {
        const tgt = a.length > 2 ? a[2] : '';
        const foe = side === this.me ? this.foe : this.me;
        let extra = 0;
        if (tgt.startsWith(foe) && toId(a[1]) !== 'maxguard') {
          const o = this._mon(tgt)[2];
          extra = Number(o.slot !== null && !o.fainted && o.ability === K.PRESSURE);
        }
        m.pp[k] = Math.max(0, m.pp[k] - 1 - extra);
      }
    } else if (side === this.me && zName !== null) {
      const gives = m.moves.filter((x) => x && ve.z_move_of(m.item, m.species, x, m.fmt) === mid);
      const chosen = m.slot !== null ? this._my_choice[m.slot] : null;
      const base = chosen !== null && chosen < 4 && gives.includes(m.moves[chosen]) ? m.moves[chosen] : gives.length ? gives[0] : 0;
      if (base) this._deduct_pp(side, m, base, a.length > 2 ? a[2] : '');
    }
    if ('charging' in m.vol && !a.slice(3).includes('[still]')) {
      pop(m.vol, 'charging');
      const cp = pop(m.vol, 'charge_pressure', null);
      const tgt = a.length > 2 ? a[2] : '';
      const foe = side === this.me ? this.foe : this.me;
      if (truthy(cp && Object.keys(cp).length) && m.moves.includes(mid) && ve.move_target(mid) === 'normal' && tgt.startsWith(foe)
        && split1(tgt, ': ')[0].length === 3) {
        if (cp[tgt.charCodeAt(2) - 97]) {
          const k = m.moves.indexOf(mid);
          m.pp[k] = Math.max(0, m.pp[k] - 1);
        }
      }
    }
    const mv = toId(a[1]);
    this._rampage = null;
    if ((RAMPAGE_MOVES.has(mv) || ROLLOUT_MOVES.has(mv)) && !dance) {
      const prev = RAMPAGE_MOVES.has(mv) ? pop(m.vol, 'lockedmove', null) : null;
      this._rampage = [side, idx, mid, a.slice(3).includes('[from] lockedmove'), mv, truthy(prev) ? prev[1] : 0, truthy(get(m.vol, 'confusion'))];
    }
    const called = a.slice(3).some((x) => x.startsWith('[from]') && x !== '[from] lockedmove');
    if (STALL_MOVES.has(mv) && !called) {
      m.protect_streak = truthy(get(m.vol, 'protect')) ? m.protect_streak + 1 : 1;
      m.vol.protect = true;
      m.stall_turn = this.turn;
    }
    if (K.CHOICE_ITEMS.has(m.item) && !this.magic_room) {
      if (!('choicelock' in m.vol)) m.vol.choicelock = mid;
      if ((wasMax || zName !== null) && m.vol.choicelock === mid) m.vol.choicelock_gone = true;
    }
    if (choiceFail) {
      this._event(EV_MOVE, [side, idx], null, 0, -1);
      this._last_move = null;
      return;
    }
    if (dance) {
      this._event(EV_MOVE, [side, idx], null, mid, 1);
      this._last_move = [side, idx, mid, this.history.length - 1, a[0].slice(0, 3)];
      return;
    }
    if (called) return;
    if (mv === 'futuresight' || mv === 'doomdesire') this._future_target = a.length > 2 ? a[2] : '';
    m.last_move = wasMax ? maxBase : mid;
    m.last_move_z = wasZ;
    m.last_move_max = wasMax;
    let first = null;
    let spread = '';
    if (mid && ve.move_category(mid) !== 'status') {
      const sx = a.slice(3).find((x) => x.startsWith('[spread] '));
      spread = sx === undefined ? '' : sx.slice(9);
    }
    const pos = spread ? spread.split(',')[0] : '';
    if (pos.length === 3 && (pos.slice(0, 2) === 'p1' || pos.slice(0, 2) === 'p2') && 'ab'.includes(pos[2])) {
      const at = [];
      this.mons[pos.slice(0, 2)].forEach((o, k) => { if (o.slot === 'ab'.indexOf(pos[2]) && !o.fainted) at.push(k); });
      if (at.length && pos !== a[0].slice(0, 3)) first = [pos.slice(0, 2), at[0]];
    }
    this._event(EV_MOVE, [side, idx], first, mid, 1);
    this._last_move = [side, idx, mid, this.history.length - 1, a[0].slice(0, 3)];
    this._flash_fire_watch(side, idx, mid, a);
  }

  _gas_holder(exclude = null) {
    for (const sd of [this.me, this.foe]) {
      for (let i = 0; i < this.mons[sd].length; i++) {
        const o = this.mons[sd][i];
        if (!sameMon(exclude, sd, i) && o.slot !== null && !o.fainted && o.ability === this.K.NEUTRALIZING_GAS
          && !('transform' in o.vol) && !('ngas_ended' in o.vol)) return [sd, i];
      }
    }
    return null;
  }

  static _suppress(m, K) {
    if (m.ability && m.ability !== K.NEUTRALIZING_GAS && !K.CANT_SUPPRESS.has(m.ability) && !('ngas' in m.vol) && !truthy(get(m.vol, 'commanding'))) {
      m.vol.ngas = m.ability;
      m.ability = 0;
    }
  }

  _release_gas() {
    for (const sd of [this.me, this.foe]) for (const o of this.mons[sd]) if ('ngas' in o.vol) o.ability = pop(o.vol, 'ngas');
  }

  _set_healing_wish(side, slot, on) {
    this.side[side].healing_wish_slots[slot] = on;
    this.side[side].healing_wish = this.side[side].healing_wish_slots.some(Boolean);
  }

  static _real_ability(m) {
    return 'gastroacid' in m.vol ? m.vol.gastroacid : 'ngas' in m.vol ? m.vol.ngas : m.ability;
  }

  static _end_flash_fire(m) {
    if (!(m.mega && m.fmt != null && m.fmt.startsWith('gen9champions'))) pop(m.vol, 'abilityflashfire');
  }

  _set_ability(m, ability) {
    const K = this.K;
    if ('gastroacid' in m.vol) m.vol.gastroacid = ability;
    else if ('ngas' in m.vol && !K.CANT_SUPPRESS.has(ability) && ability !== K.NEUTRALIZING_GAS) m.vol.ngas = ability;
    else {
      pop(m.vol, 'ngas');
      m.ability = ability;
    }
  }

  _raw(side, m) {
    if ('raw' in m.vol) return [...m.vol.raw];
    if (side === this.me && truthy(m.stats)) return m.stats.slice(1);
    return this.ve.set_stats(m.sheet, m.species, m.fmt).slice(1);
  }

  static _take_over(real, shown, slot, K) {
    real.slot = slot;
    real.brought = true;
    if (shown === null) return;
    real.hp = shown.hp;
    real.status = shown.status;
    real.toxic_stage = shown.toxic_stage;
    real.fainted = shown.fainted;
    real.boosts = shown.boosts;
    real.vol = shown.vol;
    real.turns_active = shown.turns_active;
    if (shown.tera && !real.tera && truthy(get(shown.vol, 'tera_logged'))) {
      real.tera = true;
      real.tera_shown = shown.tera_shown;
      real.stellar_spent = shown.stellar_spent;
      real.tera_types();
      shown.tera = false;
      shown.stellar_spent = 0;
    }
    if (shown.tera_shown && !shown.tera) {
      shown.tera_shown = 0;
      shown.types = shown.live_types();
    }
    if (shown.moved && K.CHOICE_ITEMS.has(real.item)) real.vol.choicelock = true;
    if (shown.before_switch_in !== null) {
      let item;
      [shown.hp, shown.status, shown.toxic_stage, shown.fainted, item] = shown.before_switch_in;
      if (shown.item !== item) [real.item, shown.item] = [shown.item, item];
    }
    shown.slot = null;
    shown.boosts = [0, 0, 0, 0, 0, 0, 0];
    shown.vol = {};
  }

  /** tracker.shadow_tagged: our mon in `slot` cannot switch out (Shadow Tag, Arena Trap, Magnet Pull). */
  shadow_tagged(slot) {
    const K = this.K;
    const m = this.mons[this.me].find((o) => o.slot === slot);
    if (m === undefined || m.fainted || m.types.includes(typeId('Ghost'))) return false;
    const grounded = this.gravity > 0 || m.item === K.IRON_BALL || 'smackdown' in m.vol
      || !(m.types.includes(typeId('Flying')) || m.ability === K.LEVITATE || m.item === K.AIR_BALLOON || 'magnetrise' in m.vol || 'telekinesis' in m.vol);
    const steel = m.types.includes(typeId('Steel'));
    return this.mons[this.foe].some((o) => o.slot !== null && !o.fainted && ((o.ability === K.SHADOW_TAG && m.ability !== K.SHADOW_TAG)
      || (o.ability === K.ARENA_TRAP && grounded) || (o.ability === K.MAGNET_PULL && steel)));
  }

  imprisoned() {
    const out = new Set();
    for (const o of this.mons[this.foe]) if (o.slot !== null && !o.fainted && truthy(get(o.vol, 'imprison'))) for (const mv of o.moves) if (mv) out.add(mv);
    return out;
  }

  _hit(side, idx, ident, intoSub = false) {
    const ve = this.ve, K = this.K;
    if (this._future_hit !== null && !this._last_move) {
      if (!sameMon(this._future_hit, side, idx) && !intoSub) this.mons[side][idx].times_attacked += 1;
      return;
    }
    if (this._last_move) {
      const user = this._lmUser();
      if (user.result !== null) user.result.hit = true;
      const tgt = this.mons[side][idx];
      if (get(tgt.vol, 'shelltrap') === 1 && side !== this._last_move[0] && !intoSub && this._last_move[2]
        && ve.move_category(this._last_move[2]) === 'physical') tgt.vol.shelltrap = 3;
      if (!sameMon(this._last_move, side, idx) && !intoSub) this.mons[side][idx].times_attacked += 1;
    }
    if (this._rampage !== null && !sameMon(this._rampage, side, idx)) {
      const [rs, ri, rmid, cont, rmv, prevTrue, confused] = this._rampage;
      if (ROLLOUT_MOVES.has(rmv)) this.mons[rs][ri].vol.rollout = this.turn;
      else if (!cont) this.mons[rs][ri].vol.lockedmove = [rmid, 0, this.turn];
      else if (prevTrue !== 1 && !confused) this.mons[rs][ri].vol.lockedmove = [rmid, 1, this.turn];
    }
    if (this._last_move && this._last_move[2] === K.GLAIVE_RUSH) this._lmUser().vol.glaiverush = true;
    if (this._last_move && this._last_move[3] !== null) {
      const ev = this.history.at(this._last_move[3]);
      if (ev[2] === null && ident.slice(0, 3) !== this._last_move[4]) this.history[this._last_move[3] < 0 ? this.history.length + this._last_move[3] : this._last_move[3]] = [ev[0], ev[1], [side, idx], ev[3], ev[4]];
    }
  }

  _max_slot(m, name) {
    if (m.slot === null) return null;
    const act = (this._move_request || {}).active || [];
    const maxes = m.slot < act.length ? ((act[m.slot].maxMoves || {}).maxMoves || []) : [];
    const hits = [];
    maxes.forEach((x, i) => { if (toId(x.move ?? '') === toId(name) && i < 4 && m.moves[i]) hits.push(i); });
    const chosen = this._my_choice[m.slot];
    return chosen !== null && hits.includes(chosen) ? chosen : hits.length ? hits[0] : null;
  }

  _max_base(side, m, name, mid) {
    const ve = this.ve;
    if (side === this.me) {
      const k = this._max_slot(m, name);
      return k !== null ? m.moves[k] : 0;
    }
    const status = toId(name) === 'maxguard';
    const cands = m.moves.filter((x) => x && (ve.move_category(x) === 'status') === status && (status || moveType(x) === moveType(mid)));
    return cands.length === 1 && !m.moves.includes(0) ? cands[0] : 0;
  }

  _deduct_pp(side, m, mid, target) {
    const ve = this.ve, K = this.K;
    const k = m.moves.indexOf(mid);
    if (k < 0) throw new TrackerError(`${mid} is not in list`);
    const foe = side === this.me ? this.foe : this.me;
    const pressure = (o) => o.slot !== null && !o.fainted && o.ability === K.PRESSURE;
    const tgt = ve.move_target(mid);
    let extra;
    if (tgt === 'all' || K.MUST_PRESSURE.has(mid)) extra = this.mons[foe].filter(pressure).length;
    else if (tgt === 'alladjacent' || tgt === 'alladjacentfoes') extra = this.mons[foe].filter(pressure).length;
    else if (tgt === 'normal' && target.startsWith(foe)) extra = Number(pressure(this._mon(target)[2]));
    else extra = 0;
    m.pp[k] = Math.max(0, m.pp[k] - 1 - extra);
  }

  _type_id(name) {
    return typeId(name);
  }

  _setter(a) {
    const of = ofArg([...a]);
    if (of) return this._mon(of)[2];
    return this._last_move_mon();
  }

  _last_move_mon() {
    return this._last_move ? this._lmUser() : null;
  }

  _metronome(m, mid, a) {
    m.metronome_prev = m.metronome;
    if (m.item !== this.K.METRONOME_ITEM || this.magic_room) {
      m.metronome = null;
      return;
    }
    if (!a.slice(3).some((x) => x.startsWith('[from]') && x !== '[from] lockedmove')) {
      const r = m.result;
      m.metronome_worked = r !== null && m.result_turn === this.turn - 1 && !((r.fail || r.miss || r.still) && !r.hit && !r.null);
    }
    let [lastMid, count] = m.metronome || [0, 0];
    if (lastMid === mid && m.metronome_worked) count = Math.min(count + 1, 15);
    else if ('charging' in m.vol && a.slice(3).includes('[from] lockedmove')) count = lastMid !== mid ? 1 : Math.min(count + 1, 15);
    else count = 0;
    m.metronome = [mid, count];
  }

  _event(kind, actor, target, subject, outcome = 0) {
    this.history.push([kind, actor, target, subject, outcome]);
  }

  _tick() {
    if (this.weather_turns > 0 && !this._weather_fresh) {
      this.weather_turns -= 1;
      if (this.weather_turns === 0) this.weather = 0;
    }
    this._weather_fresh = false;
    if (this.terrain_turns > 0) {
      this.terrain_turns -= 1;
      if (this.terrain_turns === 0) this.terrain = 0;
    }
    this.trick_room = Math.max(0, this.trick_room - 1);
    this.gravity = Math.max(0, this.gravity - 1);
    for (const s of Object.values(this.side)) {
      for (const k of ['reflect', 'lightscreen', 'auroraveil', 'tailwind', 'safeguard']) s[k] = Math.max(0, s[k] - 1);
      s.gmax_residual = s.gmax_residual.map((t) => Math.max(0, t - 1));
    }
  }

  /** tracker.observe: {field, monIds, monFeatures, history} as flat typed arrays. */
  observe() {
    const ve = this.ve, K = this.K;
    const FF = ve.FIELD_FEATURES, MI = ve.MON_IDS, MF = ve.MON_FEATURES, HL = ve.HISTORY_LEN, EF = ve.EVENT_FIELDS, NT = ve.MON_TOKENS;
    const f = new Float32Array(FF);
    const ids = new Int32Array(NT * MI);
    const feats = new Float32Array(NT * MF);
    const hist = new Int32Array(HL * EF);
    const suppressors = [ve.lookup('ability', 'Cloud Nine'), ve.lookup('ability', 'Air Lock')];
    const cloudNine = Object.values(this.mons).some((s) => s.some((m) => m.slot !== null && !m.fainted && suppressors.includes(m.ability)));
    const w = cloudNine ? 0 : this.weather;
    f[F_WEATHER + w] = 1;
    if (w) f[F_WEATHER_TURNS] = this.weather_turns / 8;
    f[F_TERRAIN + this.terrain] = 1;
    f[F_TERRAIN_TURNS] = this.terrain_turns / 8;
    f[F_TR] = this.trick_room / 5;
    f[F_GRAVITY] = this.gravity / 5;
    f[F_TURN] = Math.min(this.turn, 30) / 30;
    for (const [side, base] of [[this.me, F_MY_SIDE], [this.foe, F_FOE_SIDE]]) {
      const s = this.side[side];
      [s.reflect / 8, s.lightscreen / 8, s.auroraveil / 8, s.tailwind / 4, num(s.mega_used), num(s.healing_wish)].forEach((v, i) => { f[base + i] = v; });
    }
    if (FF > F_FOE_Z_USED) {
      f[F_MY_Z_USED] = num(this.side[this.me].z_used);
      f[F_FOE_Z_USED] = num(this.side[this.foe].z_used);
    }
    if (FF > F_FOE_TERA_USED) {
      f[F_MY_TERA_USED] = num(this.side[this.me].tera_used);
      f[F_FOE_TERA_USED] = num(this.side[this.foe].tera_used);
    }
    if (FF > F_FOE_GMAX_RESIDUAL) {
      f[F_MY_DYNAMAX_USED] = num(this.side[this.me].dynamax_used);
      f[F_FOE_DYNAMAX_USED] = num(this.side[this.foe].dynamax_used);
      f[F_MY_GMAX_RESIDUAL] = Math.max(...this.side[this.me].gmax_residual) / 4;
      f[F_FOE_GMAX_RESIDUAL] = Math.max(...this.side[this.foe].gmax_residual) / 4;
    }
    let decision = 0;
    if (!this.over) {
      if (this.request && truthy(this.request.forceSwitch)) decision = 1;
      else if (this.request === null || this.request === undefined) decision = 2;
    }
    f[F_DECISION + decision] = 1;
    if (this.format_index < 4 || FF <= F_FORMAT2) f[F_FORMAT + Math.min(this.format_index, 3)] = 1;
    else f[F_FORMAT2 + Math.min(this.format_index - 4, 3)] = 1;
    for (const [side, base] of [[this.me, 0], [this.foe, ve.ROSTER_SIZE]]) {
      this.mons[side].forEach((m, r) => this._encode_mon(side, m, ids.subarray((base + r) * MI, (base + r + 1) * MI), feats.subarray((base + r) * MF, (base + r + 1) * MF)));
    }
    const rows = this.history.slice(-HL);
    const start = HL - rows.length;
    rows.forEach(([kind, actor, target, subject, outcome], k) => {
      const row = [kind, this._token(actor), this._token(target), kind === EV_MOVE ? subject : 0, kind === EV_SWITCH ? subject : outcome];
      hist.set(row, (start + k) * EF);
    });
    void K;
    return { field: f, monIds: ids, monFeatures: feats, history: hist };
  }

  _can_gimmick(side, m, known) {
    const ve = this.ve, K = this.K;
    if (!known) return false;
    const s = this.side[side];
    const ownSpecies = 'transform' in m.vol ? m.vol.transform[0] : m.species;
    const ultra = m.item === K.ULTRANECROZIUM && K.NECROZMA_FUSED.has(ownSpecies);
    if (!s[ultra ? 'ultra_used' : 'mega_used'] && !m.mega && megaForme(ve, m) !== 0) return true;
    if (!s.z_used && m.item !== 0 && ve.z_capable(m.item, m.species, m.moves.filter((x) => x), m.fmt)) return true;
    if (TERA_FORMATS.includes(this.format_index) && !s.tera_used && !m.tera && m.tera_type !== 0
      && !('transform' in m.vol && K.REQUIRED_TERA.has(m.species)) && megaForme(ve, m) === 0) return true;
    const disguise = m.slot !== null && this.shown[side][m.slot] !== null ? this.mons[side][this.shown[side][m.slot]] : m;
    return DYNAMAX_FORMATS.includes(this.format_index) && !s.dynamax_used && !('dynamax' in m.vol)
      && !K.CANNOT_DYNAMAX.has(m.species) && !K.CANNOT_DYNAMAX.has(disguise.species);
  }

  _token(who) {
    if (who === null || who === undefined) return -1;
    const [side, idx] = who;
    return side === this.me ? idx : this.ve.ROSTER_SIZE + idx;
  }

  _encode_mon(side, m, ids, f) {
    const ve = this.ve, K = this.K;
    const mine = side === this.me;
    f[M_IS_MINE] = num(mine);
    const live = m.brought;
    const known = mine || this.open_sheets;
    let [item, ability] = known ? [m.item, m.ability] : [0, 0];
    const holds = m.item !== 0 && (known || !PREVIEW_HIDES_ITEMS.includes(this.format_index));
    if (!this.open_sheets && 'transform' in m.vol) ability = 0;
    const row = [m.species, item, ability, ...m.moves, ...m.types];
    if (ve.MON_IDS > I_TERA_TYPE) row.push(known && TERA_FORMATS.includes(this.format_index) ? m.tera_type : 0);
    ids.set(row);
    if (!live) {
      f[M_HP] = 1.0;
      f[M_STATUS] = 1.0;
      f[M_HOLDS_ITEM] = num(holds);
      f[M_CAN_MEGA] = num(this._can_gimmick(side, m, known));
      return;
    }
    f[M_IN_BATTLE] = 1;
    if (m.slot === 0) f[M_ACTIVE_A] = 1;
    if (m.slot === 1) f[M_ACTIVE_B] = 1;
    f[M_FAINTED] = num(m.fainted);
    f[M_HP] = m.fainted ? 0.0 : m.hp;
    f[M_STATUS + (STATUSES[m.status] ?? 0)] = 1;
    if (m.status === 'tox') f[M_TOXIC] = m.toxic_stage / 15;
    m.boosts.forEach((b, i) => { f[M_BOOSTS + i] = b / 6; });
    f[M_MEGA] = num(m.mega);
    f[M_CAN_MEGA] = num(this._can_gimmick(side, m, known));
    if (ve.MON_FEATURES > M_COMMANDING) {
      const src = 'illusion_holder' in m.vol ? this.mons[side][m.vol.illusion_holder] : m;
      f[M_TERASTALLIZED] = num(src.tera);
      if (src.tera && src.tera_shown === STELLAR) {
        let bits = src.stellar_spent & ~(1 << STELLAR), spent = 0;
        while (bits) { spent += bits & 1; bits >>>= 1; }
        f[M_STELLAR_LEFT] = src.species === K.TERAPAGOS_STELLAR ? 1.0 : (18 - spent) / 18;
      }
      f[M_COMMANDING] = num(truthy(get(m.vol, 'commanding')) && !m.fainted);
    }
    if (ve.MON_FEATURES > M_CHI_STRIKE && DYNAMAX_FORMATS.includes(this.format_index)) {
      const dynamaxed = 'dynamax' in m.vol && !m.fainted;
      if (dynamaxed) f[M_DYNAMAX_TURNS] = Math.max(0, 3 - m.vol.dynamax) / 3;
      f[M_GIGANTAMAX] = num(m.gmax && (known || dynamaxed));
      if (!m.fainted) f[M_CHI_STRIKE] = get(m.vol, 'chistrike', 0) / 3;
    }
    if (m.slot !== null && !m.fainted) {
      const v = m.vol;
      f[M_TURNS_ACTIVE] = Math.min(m.turns_active, 5) / 5;
      f[M_CONFUSED] = num(get(v, 'confusion', false));
      f[M_TAUNTED] = num(get(v, 'taunt', false));
      f[M_ENCORED] = num(get(v, 'encore', false));
      f[M_DISABLED] = num(get(v, 'disable', false));
      f[M_SUB] = num(get(v, 'substitute', false));
      f[M_PROTECT] = num(get(v, 'protect', false));
      f[M_PERISH] = num(get(v, 'perish', 0)) / 4;
      f[M_YAWN] = num(get(v, 'yawn', false));
      f[M_TRAPPED] = num(get(v, 'trapped', false));
      f[M_CHARGING] = num(get(v, 'charging', false));
      f[M_RECHARGE] = num(get(v, 'recharge', false));
      f[M_CHOICE] = num(known && truthy(get(v, 'choicelock', false)));
      f[M_THROAT_CHOP] = num(get(v, 'throatchop', false));
      f[M_HEAL_BLOCK] = num(get(v, 'healblock', false));
      f[M_STOCKPILE] = num(get(v, 'stockpile', 0)) / 3;
    }
    f[M_HOLDS_ITEM] = num(holds);
    if (mine && truthy(m.stats)) {
      f[M_STATS] = m.stats[0] / 300;
      if (this.open_sheets || !('transform' in m.vol)) for (let i = 1; i < 6; i++) f[M_STATS + i] = m.stats[i] / 250;
      m.moves.forEach((mv, k) => { if (mv) f[M_PP + k] = m.pp[k] / Math.max(1, ve.max_pp(mv, m.fmt)); });
    }
  }
}

/** tracker._mega_forme */
export function megaForme(ve, m) {
  const [species, moves0] = 'transform' in m.vol ? [m.vol.transform[0], m.vol.transform[1]] : [m.species, m.moves];
  const moves = moves0.filter((x) => x);
  return ve.mega_forme(Math.max(0, m.item), species, moves, m.fmt);
}
