// Plays a turn out in the pinned Showdown simulator and lets the network judge what it leaves. Used by the review
// (analysis.js) and by the practice bot, which looks one turn ahead before it picks (Thinker).
import {OpenVGCPlayer} from './player.js';
import {Tracker, toId} from './tracker.js';
import {RequestMasks} from './requests.js';
import {asCommand} from './practice.js';
import {clicks} from './skill.js';
import {batchNet} from '../evolve-games.js';
import {readReveals} from '../predict-sets.js';
import {valueProbs, OUTCOME_SEQ, VALUE_BRING_TEMP} from './preview.js';
import {sheetTokens} from './sheets.js';
import {actionsToEngine, bitsOf, canonicalTargets, gimmickAt, gimmickCodes, maskedSoftmax, relabelMasks, slotAMask, slotBMask, PASS_ACTION} from './policy-glue.js';

export const sigmoid = x => 1 / (1 + Math.exp(-x));
export const other = side => side === 'p1' ? 'p2' : 'p1';

/** A deep copy that keeps classes, and shares whatever is in `share` (the engine, the networks, fixed tables). */
export function clone(value, share, seen = new Map()) {
  if (value === null || typeof value !== 'object' || share.has(value)) return value;
  if (seen.has(value)) return seen.get(value);
  if (ArrayBuffer.isView(value)) return value.slice();
  if (value.effectType && value.constructor !== Object) return value; // the simulator's fixed dex entries
  let out;
  if (Array.isArray(value)) { out = []; seen.set(value, out); for (const x of value) out.push(clone(x, share, seen)); return out; }
  if (value instanceof Map) { out = new Map(); seen.set(value, out); for (const [k, x] of value) out.set(clone(k, share, seen), clone(x, share, seen)); return out; }
  if (value instanceof Set) { out = new Set(); seen.set(value, out); for (const x of value) out.add(clone(x, share, seen)); return out; }
  out = Object.create(Object.getPrototypeOf(value)); seen.set(value, out);
  for (const k of Object.keys(value)) out[k] = clone(value[k], share, seen);
  if (typeof value.getHealth === 'function' && Object.hasOwn(value, 'getHealth')) health(out);
  return out;
}
// A simulator Pokemon makes these two functions in its constructor, tied to itself. A copy needs its own, or it would
// go on reporting the HP of the Pokemon it was copied from. Same output as sim/pokemon.ts for Champions battles.
function health(mon) {
  mon.getHealth = () => {
    const side = mon.side.id; if (!mon.hp) return {side, secret: '0 fnt', shared: '0 fnt'};
    const percent = Math.floor(100 * mon.hp / mon.maxhp) || 1, exact = `${mon.hp}/${mon.maxhp}`, end = mon.status ? ' ' + mon.status : '';
    const edge = percent === 20 ? mon.hp * 5 > mon.maxhp ? 'y' : 'r' : percent === 50 ? mon.hp * 2 > mon.maxhp ? 'g' : 'y' : '';
    return {side, secret: exact + end, shared: (mon.battle.reportExactHP ? exact : `${percent}/100${edge}`) + end};
  };
  mon.getFullDetails = () => {
    const h = mon.getHealth(), details = mon.illusion ? mon.illusion.getUpdatedDetails(mon.battle.ruleTable.has('illusionlevelmod') ? mon.illusion.level : mon.level) : mon.details;
    return {side: h.side, secret: `${details}|${h.secret}`, shared: `${details}|${h.shared}`};
  };
}
// Positions judged together go through the network as one batch: faster, and many separate calls at once can stall the
// browser's ONNX runtime.
const nets = new WeakMap();
export function together(models) { let m = nets.get(models); if (models.raw) return models; if (!m) nets.set(models, m = {...models, raw: models.net, net: models.net.sessions ? batchNet(models.ort, models.net.sessions) : models.net}); return m; }
export const shared = (models, battle) => new Set([models.ve, models.net, models.raw, models.bringNet, models.ort, battle.dex, battle.ruleTable].filter(Boolean));
/** A copy of the battle that can't send anything to the players of the real one. */
export function branch(battle, share) { const b = clone(battle, share); b.send = () => {}; b.sentLogPos = b.log.length; return b; }

export function seat(models, dex, side) { return new OpenVGCPlayer({...models, side, baseStats: s => dex.species.get(s).baseStats, rng: Math.random}); }
export const pending = (battle, side) => { const r = battle[side].activeRequest; return r && !r.wait ? JSON.parse(JSON.stringify(r)) : null; };
/** The lines of the full log that `side` is shown. */
export const channel = (log, side) => { const out = []; for (let i = 0; i < log.length; i++) { const l = log[i]; if (l.startsWith('|split|')) { const line = log[i + (l === '|split|' + side ? 1 : 2)]; i += 2; if (line) out.push(line); } else out.push(l); } return out; };

/** Catches the tracker up and returns the network's inputs for this side now (request may be null while it waits). */
export function read(player, request) {
  const {ve} = player;
  let names = player.bring.map(i => toId(player.my_sheet[i].name || player.my_sheet[i].species));
  if (request) {
    const actual = player._bring_from_request(request, names);
    if (actual) { player.bring = actual; player.tracker = null; names = actual.map(i => toId(player.my_sheet[i].name || player.my_sheet[i].species)); }
  }
  if (!player.tracker) player.tracker = new Tracker(ve, player.me, player.my_sheet, player.foe_sheet, player.engine_fmt, player.closed);
  for (const line of player.lines) try { player.tracker.feed([line]); } catch {}
  player.lines = []; player.tracker.set_request(request);
  const masks = request ? new RequestMasks(ve, request, names, player.tracker) : null;
  return {obs: {...player._known_abilities(player.tracker.observe()), bring: [...player.bring]}, masks};
}

/** Every joint action worth looking at with its probability: [{command, p}], most likely first, and the win estimate. */
export async function policy(net, player, request, legal, least = .0005, skill = null, dex = null) {
  const {obs, masks} = read(player, request), enc = await net.encode(obs), own = !!enc.flipOwn, foe = !!enc.flipFoe;
  const bits = relabelMasks(masks.actions.map(bitsOf), own, foe), codes = relabelMasks(gimmickCodes(masks.gimmick_codes()), own, foe);
  let empty = player._play_context(request)?.foeEmpty ?? [false, false]; if (foe) empty = [...empty].reverse();
  // A bot below full strength mixes in what a player of its rating clicks (skill.js), slot by slot.
  const habit = skill?.slips ? relabelMasks(clicks({request, masks, tracker: player.tracker, dex, rating: skill.rating, loose: skill.loose}).map(r => r ?? new Array(21).fill(0)), own, foe) : null;
  const known = new Set(legal.map(j => j.command)), found = new Map();
  const options = (logits, gimmick, mask, slot, same) => {
    if (!mask.some(Boolean)) return [[PASS_ACTION, false, 1]];
    let p = canonicalTargets(maskedSoftmax(logits, mask), mask, empty); const out = [];
    if (habit) { const q = habit[slot].map((x, i) => mask[i] ? x : 0), sum = q.reduce((s, x) => s + x, 0); if (sum) p = p.map((x, i) => (1 - skill.slips) * x + skill.slips * q[i] / sum); }
    p.forEach((q, a) => { if (q < least) return; const g = gimmickAt(codes, slot, a, same), m = g.forced ? 1 : g.ok ? sigmoid(gimmick[a]) : 0; if (m < 1) out.push([a, false, q * (1 - m)]); if (m > 0) out.push([a, true, q * m]); });
    return out.filter(x => x[2] >= least);
  };
  for (const [a0, m0, p0] of options(enc.logits0, enc.gimmick0, slotAMask(bits[0], codes), 0, false)) {
    const [mask, same] = slotBMask(bits[1], codes, a0, m0, masks.min_switches);
    const s1 = mask.some(Boolean) ? await net.slot1(enc.state, a0, m0 ? 1 : 0) : {logits1: [], gimmick1: []};
    for (const [a1, m1, p1] of options(s1.logits1, s1.gimmick1, mask, 1, same)) {
      const p = p0 * p1; if (p < least) continue;
      let command; try { command = asCommand(masks.choice(actionsToEngine([[a0, m0], [a1, m1]], own, foe)), request); } catch { continue; }
      if (known.has(command)) found.set(command, (found.get(command) || 0) + p);
    }
  }
  const total = [...found.values()].reduce((s, x) => s + x, 0) || 1;
  return {value: enc.value, rows: [...found].map(([command, p]) => ({command, p: p / total})).sort((x, y) => y.p - x.p)};
}

/** How `mine` fares for `side` against `theirs`. at: {battle, seats, share, models, legal}. 0-1, or null if refused. */
export async function playOut(at, side, mine, theirs, seed) {
  const {models, share, legal} = at, foe = other(side), b = branch(at.battle, share), from = b.log.length, seen = s => channel(b.log.slice(from), s);
  b.resetRNG(seed); if (mine && !b.choose(side, mine)) return null; if (theirs && !b.choose(foe, theirs)) return null;
  // A replacement only the other side owes is filled with its favourite so that the position can be judged from yours.
  for (let guard = 0; guard < 4 && !b.ended && !pending(b, side) && pending(b, foe); guard++) {
    const p = clone(at.seats[foe], share), req = pending(b, foe), options = legal(req); p.receive(seen(foe)); let pick = options[0]?.command;
    if (options.length > 1) try { pick = (await policy(models.net, p, req, options)).rows[0]?.command ?? pick; } catch {}
    if (!pick || !b.choose(foe, pick)) return null;
  }
  if (b.ended) return b.winner === b[side].name ? 1 : b.winner ? 0 : .5;
  // Both seats judge the position, each from what it would know, and the two views are averaged.
  const view = async (s, choice) => { const p = clone(at.seats[s], share); if (choice) p.tracker?.note_choice(choice); p.receive(seen(s)); return (await models.net.encode(read(p, pending(b, s)).obs)).value; };
  const [v1, v2] = await Promise.all([view(side, mine), view(foe, theirs)]);
  return Math.min(1, Math.max(0, ((v1 - v2) / 2 + 1) / 2));
}
/** Every option against every reply. Returns grid[option][reply] (mean over the seeds, null where nothing worked). */
export async function matrix(at, side, options, replies, seeds, onFault = () => {}) {
  const jobs = options.flatMap((a, i) => replies.flatMap((b, j) => seeds.map(seed => ({i, j, seed, a, b})))), cells = options.map(() => replies.map(() => []));
  for (let k = 0; k < jobs.length; k += 16) await Promise.all(jobs.slice(k, k + 16).map(async x => { try { const v = await playOut(at, side, x.a.command, x.b.command, x.seed); if (v !== null) cells[x.i][x.j].push(v); } catch (e) { onFault(e); } }));
  return cells.map(row => row.map(v => v.length ? v.reduce((s, x) => s + x, 0) / v.length : null));
}
export function weigh(cells, replies) { let sum = 0, w = 0; cells.forEach((v, j) => { if (v !== null) { sum += v * replies[j].p; w += replies[j].p; } }); return w ? sum / w : null; }
/** The pick rule: how natural a move is to the network, plus how well it did when played out. */
export const rating = row => Math.log(Math.max(row.p, 1e-4)) + 20 * Math.min(row.win, .96);

const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
/**
 * The practice bot's look-ahead. It gets a copy of the battle, and before anything is played out it replaces all the
 * other side has not shown (the two in the back, spreads, and on closed sheets items, abilities, moves and natures)
 * with guesses from public tournament usage. Your current choice is cleared too. So it never uses what you hide.
 */
export class Thinker {
  constructor({battle, player, side = 'p2', models, dex, legal, predictor, open, rng = Math.random, settings = {}}) {
    models = together(models);
    Object.assign(this, {battle, player, side, foe: other(side), models, dex, legal, predictor, open, rng, o: {worlds: 2, own: 5, foe: 3, ms: 2500, combos: 2, ...settings}});
    this.share = shared(models, battle); this.lines = [];
  }
  note(chunk) { for (const l of String(chunk).split('\n')) if (l.startsWith('|') && !l.startsWith('|request|')) this.lines.push(l); }
  /** Six sets for the other side: what is known, the rest drawn from usage. */
  sheet(shown) {
    const taken = new Set(shown.roster.map(r => toId(r.seen.item)).filter(Boolean));
    return shown.roster.map((r, i) => {
      const real = this.open ? this.player.foe_sheet?.find(s => toId(s.species) === toId(r.species)) ?? this.player.foe_sheet?.[i] : null;
      const known = real ? {item: real.item, noItem: false, ability: real.ability, moves: real.moves} : r.seen.noItem ? {...r.seen, noItem: false} : r.seen;
      const guess = this.predictor.set(real?.species || r.species, known, known.item ? new Set() : taken, this.rng, real?.nature || '');
      if (!guess) return null; if (!real) taken.add(toId(guess.item));
      return {...guess, ...(real ? {species: real.species, item: real.item, ability: real.ability, moves: [...real.moves], nature: real.nature || guess.nature} : {species: r.species})};
    });
  }
  /** Which of the unseen Pokemon came along: drawn from the network's own bring estimate, given the ones already seen. */
  async back(shown, sheet, count) {
    const seen = shown.roster.map((r, i) => r.brought ? i : -1).filter(i => i >= 0); if (seen.length >= count) return [];
    const {ve, bringNet} = this.models, x = new Int32Array(12 * ve.MON_IDS); x.set(sheetTokens(ve, sheet), 0); x.set(sheetTokens(ve, this.player.my_sheet), 6 * ve.MON_IDS);
    this.brings ??= valueProbs(await bringNet.allOptions(x), VALUE_BRING_TEMP * 2);
    const first = seen.slice(0, 2), fits = OUTCOME_SEQ.map((four, i) => ({four, p: seen.every(s => four.includes(s)) ? this.brings[i] * (first.every(s => four.slice(0, 2).includes(s)) ? 1 : .001) : 0}));
    let r = this.rng() * fits.reduce((s, f) => s + f.p, 0); for (const f of fits) { r -= f.p; if (f.p && r <= 0) return f.four.filter(i => !seen.includes(i)); }
    return shown.roster.map((_, i) => i).filter(i => !seen.includes(i)).slice(0, count - seen.length);
  }
  async world() {
    const b = branch(this.battle, this.share), theirs = b[this.foe], shown = readReveals(this.lines, this.foe), sheet = this.sheet(shown);
    if (sheet.some(s => !s) || sheet.length !== 6) return null;
    b.sides.forEach(s => s.clearChoice());
    const hidden = await this.back(shown, sheet, theirs.pokemon.length), index = p => shown.roster.findIndex(r => toId(r.species) === toId(p.set.species || p.baseSpecies.name) || toId(p.baseSpecies.baseSpecies) === toId(r.species.split('-')[0]));
    const fix = set => ({...set, name: set.species, evs: {...set.evs}, ivs: Object.fromEntries(STATS.map(k => [k, 31]))}), four = [], names = sheet.map(x => this.dex.species.get(x.species).baseSpecies);
    theirs.pokemon = theirs.pokemon.map((p, at) => {
      const i = index(p), was = p.previouslySwitchedIn > 0 || p.isActive || p.fainted;
      if (!was) {
        const j = hidden.shift(); if (j === undefined) return p; four.push(j);
        const q = new p.constructor(fix(sheet[j]), theirs); q.position = at; if (shown.megaUsed) q.canMegaEvo = q.canMegaEvoX = q.canMegaEvoY = false; return q;
      }
      four.push(i); names[i] = p.name; const set = fix(sheet[i]), r = shown.roster[i].seen, transformed = p.transformed; p.set = {...set, name: p.set.name};
      const stats = b.spreadModify(p.species.baseStats, p.set), share = p.hp ? Math.max(1, Math.floor(100 * p.hp / p.maxhp)) / 100 : 0;
      if (!transformed) { p.baseStoredStats = stats; for (const k of STATS.slice(1)) p.storedStats[k] = stats[k]; p.speed = stats.spe; }
      p.baseMaxhp = p.maxhp = stats.hp; p.hp = Math.min(stats.hp, Math.ceil(share * stats.hp));
      if (!this.open && !transformed) {
        const slots = set.moves.map(name => { const m = this.dex.moves.get(name), old = p.baseMoveSlots.find(s => s.id === m.id && r.moves.some(x => toId(x) === s.id)); if (old) return old; const pp = b.calculatePP(m, m.noPPBoosts ? 0 : 3); return {move: m.name, id: m.id, pp, maxpp: pp, target: m.target, disabled: false, disabledSource: '', used: false}; });
        p.baseMoveSlots = slots; p.moveSlots = [...slots];
        if (!r.item && !r.noItem) { p.item = toId(set.item); p.itemState = b.initEffectState({id: p.item, target: p}); if (!/^choice/.test(p.item)) delete p.volatiles.choicelock; }
        if (!r.ability && !p.species.isMega) { p.baseAbility = p.ability = toId(set.ability); p.abilityState = b.initEffectState({id: p.ability, target: p}); }
        p.canMegaEvo = shown.megaUsed ? false : b.actions.canMegaEvo(p); p.canMegaEvoX = shown.megaUsed ? false : b.actions.canMegaEvoX?.(p); p.canMegaEvoY = shown.megaUsed ? false : b.actions.canMegaEvoY?.(p);
      }
      return p;
    });
    if (this.battle[this.foe].activeRequest && !this.battle[this.foe].activeRequest.wait) theirs.activeRequest = b.getRequests(b.requestState)[theirs.n];
    // The other side's seat in this world: the same public log, with the guessed team as its own sheet.
    const s = seat(this.models, this.dex, this.foe); s.my_sheet = sheet.map((x, i) => ({...x, name: names[i]})); s.foe_sheet = this.open ? this.player.my_sheet : this.player.my_sheet.map(x => ({name: x.name, species: x.species, item: '', ability: '', moves: []}));
    s.ots = this.open; s.bring = four; s.receive(this.lines.filter(l => !l.startsWith('|showteam|') && !l.startsWith('|poke|')));
    return {battle: b, seats: {[this.side]: this.player, [this.foe]: s}, share: this.share, models: this.models, legal: this.legal};
  }
  /**
   * Plays the network rarely thinks of, so that they get played out too. (1) Setting off your own partner: a hit it is weak
   * to for Weakness Policy, a Dark move for Justified, Beat Up for Rage Fist and so on. (2) Where it wants a move that costs
   * the next turn (Hydro Cannon, Hyper Beam) on a target at half HP or less: the same turn with an ordinary attack.
   */
  extras(request, rows, options, legal) {
    if (!request.active || request.forceSwitch) return [];
    const mine = this.battle[this.side].active, known = new Map(rows.map(r => [r.command, r.p])), playable = new Set(legal.map(j => j.command)), dexMove = (slot, text) => { const m = /^move (\d)(?: (-?\d))?/.exec(text), id = m && request.active[slot]?.moves[m[1] - 1]?.id; return id ? {...m, move: this.dex.moves.get(id), target: +(m[2] || 0)} : null; };
    const parts = c => c.split(', '), out = new Map(), add = (command, p) => { if (playable.has(command) && !options.some(o => o.command === command)) out.set(command, Math.max(p, known.get(command) ?? 0, out.get(command) ?? 0)); };
    const likes = [new Map(), new Map()]; for (const r of rows) parts(r.command).forEach((c, i) => likes[i]?.set(c, (likes[i].get(c) || 0) + r.p));
    const helps = (move, mate) => {
      const weak = mate.item === 'weaknesspolicy' && this.dex.getImmunity(move.type, mate) && this.dex.getEffectiveness(move.type, mate) > 0, a = mate.ability;
      return weak || a === 'justified' && move.type === 'Dark' || a === 'watercompaction' && move.type === 'Water' || a === 'steamengine' && ['Water', 'Fire'].includes(move.type) || a === 'thermalexchange' && move.type === 'Fire' || move.id === 'beatup' && mate.moveSlots.some(m => m.id === 'ragefist');
    };
    const combos = [];
    for (const {command} of legal) {
      const c = parts(command); if (c.length !== 2) continue;
      for (const i of [0, 1]) { const x = dexMove(i, c[i]), mate = mine[1 - i]; if (x && mate?.hp && x.move.category !== 'Status' && (x.target === -(2 - i) || x.move.target === 'allAdjacent') && helps(x.move, mate)) combos.push({command, p: likes[1 - i].get(c[1 - i]) || 0}); }
    }
    for (const x of combos.sort((a, b) => b.p - a.p).slice(0, this.o.combos)) add(x.command, .1);
    for (const o of options) {
      const c = parts(o.command); for (const i of [0, 1]) {
        const x = dexMove(i, c[i] || ''); if (!x?.move.flags.recharge || x.target < 1) continue; const foe = this.battle[this.foe].active[x.target - 1]; if (!foe?.hp || foe.hp * 2 > foe.maxhp) continue;
        for (const command of playable) { const d = parts(command), y = d[1 - i] === c[1 - i] && dexMove(i, d[i]); if (y && y.move.category !== 'Status' && !y.move.flags.recharge && (y.target === x.target || y.move.target === 'allAdjacentFoes')) add(command, o.p); }
      }
    }
    return [...out].map(([command, p]) => ({command, p, extra: true})).sort((a, b) => b.p - a.p).slice(0, 4);
  }
  /** The command to play, or null when it could not look ahead (the caller then plays the network's own move). */
  async choose(request) {
    const legal = this.legal(request), own = await policy(this.models.net, clone(this.player, this.share), request, legal), options = own.rows.slice(0, this.o.own);
    if (this.o.combos) try { options.push(...this.extras(request, own.rows, options, legal)); } catch (e) { this.fault ??= e; }
    this.last = {rows: options, value: own.value}; if (options.length < 2) return options[0]?.command ?? null;
    const totals = options.map(() => [0, 0]), started = performance.now();
    for (let w = 0; w < this.o.worlds; w++) {
      if (w && performance.now() - started > this.o.ms) break; // a slow phone gets one guess at your team instead of two
      let at = null, replies = [{command: '', p: 1}];
      try {
        at = await this.world(); if (!at) continue; const theirs = pending(at.battle, this.foe);
        if (theirs) { const rows = (await policy(this.models.net, clone(at.seats[this.foe], this.share), theirs, this.legal(theirs))).rows; replies = rows.filter((x, i) => !i || x.p >= .08).slice(0, this.o.foe); }
      } catch (e) { this.fault ??= e; continue; }
      const grid = await matrix(at, this.side, options, replies, [[11 + w * 97, 2, 3, 4 + this.battle.turn].join(',')], e => { this.fault ??= e; });
      grid.forEach((row, i) => { const v = weigh(row, replies); if (v !== null) { totals[i][0] += v; totals[i][1]++; } });
    }
    const rows = options.map((x, i) => ({...x, win: totals[i][1] ? totals[i][0] / totals[i][1] : null})).filter(x => x.win !== null); if (!rows.length) return null;
    this.last.rows = rows; return rows.sort((a, b) => rating(b) - rating(a))[0].command;
  }
}
