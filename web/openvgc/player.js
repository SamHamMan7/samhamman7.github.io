// openVGCengine (HibikiDev, MIT licence: https://github.com/HibikiDev/openVGCengine) as a browser opponent: the decision
// layer of its Showdown battle client (trainer/vgc_trainer/showdown/battle.py Battle.on_message / decide / _play_context /
// _bring_from_request) and Agent.act, policy only (no search), configured as our bridge runs it on the ladder
// (scripts/openvgc/openvgc_bridge.py: policy temperature 1, min_p 0.05, closer 0.9; brings drawn from the bring-value
// model at temperature 0.25; open sheets when |showteam| arrives, else closed sheets).
//
//   const ve = await loadVgcEngine();                                  // ./dex.js
//   const net = await createNet(ort, {encode, slot1});                 // ./onnx-net.js
//   const bringNet = await createBringNet(ort, bringModel);            // ./preview.js
//   const player = new OpenVGCPlayer({ve, net, bringNet, side: 'p2', baseStats});
//   player.receive(chunk);                                             // this side's protocol, |request| lines included
//   const d = await player.choose();                                   // {choice: 'team 1243' | 'move 1 2, switch 3', ...} or null
//
// baseStats(species) -> {hp, atk, def, spa, spd, spe} (Champions base stats) rebuilds our own sheet from the team-preview
// request, as the bridge does; or pass ownSheet (the team's sets, in request order) instead.
import { Tracker, toId, engineFormat, split1 } from './tracker.js';
import { RequestMasks, PASS_ACTION, SLOT_ACTIONS, teamChoice } from './requests.js';
import { handedSheet, playableSheet, unpackTeam, sheetSignature, requestSignature } from './sheets.js';
import { chooseBring, VALUE_BRING_TEMP } from './preview.js';
import { selectActions, bitsOf, gimmickCodes, slotAMask, slotBMask, gimmickAt } from './policy-glue.js';
import { clicks } from './skill.js';
import { MOVE_IS_STATUS } from './dex-tables.js';

export const BRIDGE_SETTINGS = Object.freeze({ temperature: 1.0, minP: 0.05, closer: 0.9, valueBringTemp: VALUE_BRING_TEMP });
export const DEFAULT_FORMAT = 'gen9championsvgc2026regmd';
const CLOSED_SHEET_FORMATS = new Set(['gen5vgc2013', 'gen6vgc2014', 'gen6vgc2015', 'gen6vgc2016', 'gen7vgc2017', 'gen7vgc2018', 'gen7vgc2019',
  'gen8vgc2020', 'gen8vgc2021', 'gen8vgc2022']);
const SV_FORMATS = new Set(['gen9vgc2023regc', 'gen9vgc2023regd', 'gen9vgc2024regg', 'gen9vgc2025regi']);
const baseFormat = (fmt) => (fmt.endsWith('buddy') ? fmt.slice(0, -5) : fmt);

/** The bridge's slot_tokens: each slot's legal actions as [action, the command token openVGCengine sends for it]. */
export function slotTokens(masks) {
  const out = [];
  for (const s of [0, 1]) {
    const toks = [];
    for (let act = 0; act < SLOT_ACTIONS; act++) {
      if (!((masks.actions[s] >>> act) & 1)) continue;
      const pair = s === 0 ? [[act, false], [PASS_ACTION, false]] : [[PASS_ACTION, false], [act, false]];
      try {
        const parts = masks.choice(pair).split(',');
        toks.push([act, (parts.length > s ? parts[s] : parts.at(-1)).trim()]);
      } catch { /* the bridge skips it too */ }
    }
    out.push(toks);
  }
  return out;
}

/** agent.random_actions (model.sample_independent with zero logits): the tracker-failure fallback. */
export function randomActions(maskBits, codesIn, minSwitches, rng = Math.random) {
  const codes = gimmickCodes(codesIn);
  const draw = (mask) => {
    const legal = mask.map((b, i) => (b ? i : -1)).filter((i) => i >= 0);
    return legal.length ? legal[Math.floor(rng() * legal.length)] : PASS_ACTION;
  };
  const bits = maskBits.map(bitsOf);
  const a0 = draw(slotAMask(bits[0], codes));
  const g0 = gimmickAt(codes, 0, a0);
  const [mask1] = slotBMask(bits[1], codes, a0, g0.ok || g0.forced, minSwitches);
  const a1 = draw(mask1);
  const mega0 = (rng() < 0.5 && g0.ok) || g0.forced;
  const k0 = codes[0][a0] >> 2;
  const same = mega0 && k0 === Math.max(...codes[1].map((c) => c >> 2)) && k0 > 0;
  const g1 = gimmickAt(codes, 1, a1, same);
  const mega1 = (rng() < 0.5 && g1.ok) || g1.forced;
  return [[a0, mega0], [a1, mega1]];
}

export class OpenVGCPlayer {
  constructor({ ve, net, bringNet = null, side, format = DEFAULT_FORMAT, room = null, baseStats = null, ownSheet = null, rng = Math.random,
    temperature = BRIDGE_SETTINGS.temperature, minP = BRIDGE_SETTINGS.minP, closer = BRIDGE_SETTINGS.closer,
    valueBringTemp = BRIDGE_SETTINGS.valueBringTemp, skill = null, dex = null, forceBring = null, log = () => {} }) {
    this.ve = ve;
    this.net = net;
    this.bringNet = bringNet;
    this.me = side;
    this.room = room || `battle-${format}-0`;
    const fmt = baseFormat(format);
    this.fmt = CLOSED_SHEET_FORMATS.has(fmt) ? fmt : null;
    this.engine_fmt = CLOSED_SHEET_FORMATS.has(fmt) || SV_FORMATS.has(fmt) ? fmt : null;
    this.baseStats = baseStats;
    this.rng = rng;
    this.skill = skill;
    this.dex = dex;
    this.opts = { temperature, minP, closer, rng };
    this.valueBringTemp = valueBringTemp;
    this.forceBring = forceBring;
    this.log = log;
    this.my_sheet = ownSheet;
    this.teams = ownSheet ? [ownSheet] : [];
    this.foe_sheet = null;
    this.my_showteam = null;
    this.foe_species = [];
    this.bring = null;
    this.tracker = null;
    this.lines = [];
    this.request = null;
    this.decided = null;
    this.ots = null;
    this.turn = 0;
    this.errors = [];
    this.done = false;
    this.winner = undefined;
    this.speciesKnownAbility = ve.lookup('ability', 'Special Order');
    this.commander = ve.lookup('ability', 'Commander');
    this.last = null;
  }

  get closed() {
    return this.fmt !== null || this.ots === false;
  }

  /** Battle.on_message (plus the bridge's own-sheet rebuild on the first request): protocol lines, |request| included. */
  receive(chunk) {
    const lines = Array.isArray(chunk) ? chunk : String(chunk).split('\n');
    for (const line of lines) {
      if (!line.startsWith('|')) continue;
      const parts = line.split('|');
      const kind = parts.length > 1 ? parts[1] : '';
      if (kind === 'request') {
        if (parts[2]) {
          const req = JSON.parse(parts.slice(2).join('|'));
          this.request = req;
          if (!this.my_sheet && !req.wait && this.baseStats) {
            this.my_sheet = playableSheet(this.ve, handedSheet(this.baseStats, req.side.pokemon, null), '', null, this.log);
          }
          if (req.teamPreview && this.my_sheet && !this.teams.includes(this.my_sheet)) this.teams = [this.my_sheet];
        }
        continue;
      }
      if (kind === 'poke' && this.me && parts[2] !== this.me) this.foe_species.push(parts[3].split(',')[0]);
      else if (kind === 'showteam' && this.me && parts[2] === this.me) this.my_showteam = unpackTeam(parts.slice(3).join('|'));
      else if (kind === 'showteam' && this.me && parts[2] !== this.me) {
        this.foe_sheet = playableSheet(this.ve, unpackTeam(parts.slice(3).join('|')), this.room, this.engine_fmt, this.log);
        this.ots = true;
      } else if (kind === 'turn') this.turn = parseInt(parts[2], 10);
      else if (kind === 'error') {
        this.errors.push(line);
        continue;
      } else if (kind === 'win' || kind === 'tie') {
        this.done = true;
        this.winner = kind === 'win' ? parts[2] : null;
      }
      this.lines.push(line);
    }
  }

  _rqKey(req) {
    return req.rqid ?? req;
  }

  /** Battle._bring_from_request */
  _bring_from_request(req, names) {
    const party = (req.side || {}).pokemon || [];
    const idents = party.map((p) => toId(split1(p.ident, ': ')[1]));
    if (!party.length || idents.every((n) => names.includes(n))) return null;
    const sheetNames = this.my_sheet.map((s) => toId(s.name || s.species));
    const out = [];
    for (let j = 0; j < party.length; j++) {
      const p = party[j], n = idents[j];
      const sp = toId((p.details ?? '').split(',')[0]);
      let k = sheetNames.findIndex((x, i) => x === n && !out.includes(i));
      if (k < 0) {
        k = this.my_sheet.findIndex((s, i) => !out.includes(i) && (toId(s.species) === sp || sp.startsWith(toId(s.species)) || toId(s.species).startsWith(sp)));
      }
      if (k < 0) return null;
      out.push(k);
    }
    const same = new Set(out).size === new Set(this.bring).size && out.every((i) => this.bring.includes(i));
    if (out.length !== party.length || same) return null;
    return out;
  }

  /** Battle._play_context */
  _play_context(req) {
    try {
      const t = this.tracker, foe = t.foe;
      const empty = t.shown[foe].map((i) => i === null || t.mons[foe][i].fainted);
      const active = req.active || [];
      const damaging = [0, 1].map((slot) => (slot < active.length
        ? [...active[slot].moves.map((mv) => MOVE_IS_STATUS[this.ve.lookup('move', mv.id)] === 0), false, false, false, false]
        : [true, true, true, true]).slice(0, 4));
      return { foeEmpty: empty, damaging, turn: this.turn };
    } catch (e) {
      this.errors.push(`play context: ${e.message}`);
      return null;
    }
  }

  /** The bridge's obs_known_abilities: abilities the networks never saw are shown as the one they know (Special Order -> Commander). */
  _known_abilities(obs) {
    if (!this.speciesKnownAbility) return obs;
    const ids = obs.monIds, MI = this.ve.MON_IDS;
    let hit = false;
    for (let r = 0; r < ids.length / MI; r++) if (ids[r * MI + 2] === this.speciesKnownAbility) hit = true;
    if (!hit) return obs;
    const copy = Int32Array.from(ids);
    for (let r = 0; r < copy.length / MI; r++) if (copy[r * MI + 2] === this.speciesKnownAbility) copy[r * MI + 2] = this.commander;
    return { ...obs, monIds: copy };
  }

  /** Battle.decide for the current request: {choice, phase, ...} or null when there is nothing to choose. */
  async choose() {
    const ve = this.ve;
    const req = this.request;
    if (!req || req.wait || this.decided === this._rqKey(req)) return null;
    if (req.teamPreview) {
      const seen = req.side.pokemon.map(requestSignature).sort().join('\n');
      const match = this.teams.find((sheet) => sheet.map(sheetSignature).sort().join('\n') === seen);
      if (match) this.my_sheet = match;
      if (!this.my_sheet) throw new Error('openVGC player: no own sheet (pass baseStats or ownSheet)');
      this.my_sheet = this.my_sheet.map((s, i) => ({ ...s, name: split1(req.side.pokemon[i].ident, ': ')[1] }));
      if (this.foe_sheet === null) {
        this.foe_sheet = playableSheet(ve, this.foe_species.map((s) => ({ name: s, species: s, item: '', ability: '', moves: [] })), this.room, this.engine_fmt, this.log);
        this.ots = false;
      }
      const { bring, preview } = await chooseBring(ve, this.bringNet, this.my_sheet, this.foe_sheet,
        { fmt: this.engine_fmt, closed: this.closed, temp: this.valueBringTemp, rng: this.rng });
      this.bring = this.forceBring ? [...this.forceBring] : bring;
      this.preview = preview;
      this.decided = this._rqKey(req);
      const choice = teamChoice(this.bring);
      this.last = { phase: 'preview', choice, preview };
      return { choice, phase: 'preview', preview };
    }
    const late = this.bring === null;
    if (late) this.bring = [0, 1, 2, 3];
    if (this.foe_sheet === null && this.me) {
      this.foe_sheet = playableSheet(ve, this.foe_species.map((s) => ({ name: s, species: s, item: '', ability: '', moves: [] })), this.room, this.engine_fmt, this.log);
      this.ots = false;
    }
    let names = this.bring.map((i) => toId(this.my_sheet[i].name || this.my_sheet[i].species));
    const actual = this._bring_from_request(req, names);
    if (actual !== null) {
      if (!late) this.errors.push(`bring mismatch: chose ${this.bring}, the server has ${actual}`);
      this.bring = actual;
      names = this.bring.map((i) => toId(this.my_sheet[i].name || this.my_sheet[i].species));
      this.tracker = null;
    }
    let masks, obs = null, randomFallback = false;
    try {
      if (this.tracker === null) this.tracker = new Tracker(ve, this.me, this.my_sheet, this.foe_sheet, this.engine_fmt, this.closed);
      const lines = this.lines;
      this.lines = [];
      for (const line of lines) {
        try {
          this.tracker.feed([line]);
        } catch (e) {
          this.errors.push(`tracker skipped ${line.slice(0, 120)}: ${e.message}`);
        }
      }
      this.tracker.set_request(req);
      masks = new RequestMasks(ve, req, names, this.tracker);
      obs = this.tracker.observe();
    } catch (e) {
      this.errors.push(`tracker: ${e.message}`);
      obs = null;
      randomFallback = true;
      try {
        masks = new RequestMasks(ve, req, names);
      } catch (e2) {
        this.errors.push(`masks: ${e2.message}`);
        this.decided = this._rqKey(req);
        return { choice: 'default', phase: req.forceSwitch ? 'force' : 'turn', random: true };
      }
    }
    if (!masks.to_move) return null;
    let actions, explain = null, inputs = null;
    const t0 = (globalThis.performance ?? Date).now();
    if (randomFallback || obs === null) {
      actions = randomActions(masks.actions, masks.gimmick_codes(), masks.min_switches, this.rng);
    } else {
      const ctx = this._play_context(req) || {};
      inputs = { ...this._known_abilities(obs), bring: [...this.bring] };
      const r = await selectActions(this.net, inputs, masks.actions, masks.gimmick_codes(), masks.min_switches, ctx, this.skill?.slips ? { ...this.opts, closer: null, minP: 0, slips: this.skill.slips, habits: clicks({ request: req, masks, tracker: this.tracker, dex: this.dex, rating: this.skill.rating, loose: this.skill.loose ?? 0 }) } : this.opts);
      actions = r.actions;
      explain = r.explain;
    }
    const ms = (globalThis.performance ?? Date).now() - t0;
    this.decided = this._rqKey(req);
    const choice = masks.choice(actions);
    this.tracker?.note_choice(choice);
    this.last = { phase: req.forceSwitch ? 'force' : 'turn', choice, actions, explain, inputs, masks, random: randomFallback, ms };
    return { choice, phase: this.last.phase, actions, explain, random: randomFallback, ms };
  }
}
