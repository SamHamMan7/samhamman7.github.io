// After-the-game analysis with the same network the practice bot plays with. It replays a finished game from its
// record, so it knows both teams (the game is over). For each decision it gives:
//   - what the bot was likely to do in that spot, from its own seat (the network's real move chances);
//   - your options, each played out one turn in the pinned Showdown simulator against those replies, then judged by the
//     network's win estimate.
// No page code and no worker globals, so the tests can run it in Node.
import {channel, clone, matrix, pending, policy, seat, shared, sigmoid, together, weigh} from './lookahead.js';
import {chooseBring, valueProbs, OUTCOME_SEQ, VALUE_BRING_TEMP} from './preview.js';

export const SETTINGS = {own: 6, foe: 5, seeds: 2, again: 4};

/** Only compare rows that went through the same roll-out stage. A screened-out
 * option may have a higher noisy initial estimate than the resampled winner. */
export function rankedReviewRows(options, grid, replies) {
  const resampled = options.some(x => x.sure);
  return options.map((x, i) => ({command: x.command, p: x.p, sure: !!x.sure, grid: grid[i], win: weigh(grid[i], replies)}))
    .filter(x => x.win !== null && (!resampled || x.sure))
    .sort((a, b) => b.win - a.win || b.p - a.p);
}

/** models: {ve, net, bringNet, ort} (practice.js loadModels); sim: {Battle}; legal(request) -> [{command}]. */
export class Analyst {
  constructor({sim, dex, models, legal, record, settings = {}}) {
    models = together(models);
    const battle = new sim.Battle({formatid: record.format, seed: record.seed}); this.sent = 0;
    battle.setPlayer('p1', {name: 'You', team: record.p1}); battle.setPlayer('p2', {name: 'Discharge', team: record.p2});
    if (record.informationMode === 'bo3') battle.showOpenTeamSheets();
    Object.assign(this, {battle, models, legal, record, dex, share: shared(models, battle), seats: {p1: seat(models, dex, 'p1'), p2: seat(models, dex, 'p2')}, o: {...SETTINGS, ...settings}}); this.sync();
  }
  request(side) { return pending(this.battle, side); }
  /** Hands both seats the lines they saw since the last call. Returns yours. */
  sync() {
    const log = this.battle.log.slice(this.sent), lines = channel(log, 'p1'); this.sent = this.battle.log.length;
    for (const side of ['p1', 'p2']) { this.seats[side].receive(channel(log, side)); const r = this.battle[side].activeRequest; if (r) this.seats[side].receive(['|request|' + JSON.stringify(r)]); }
    return lines;
  }
  /** Applies one choice from the record. False when the simulator refuses it. */
  choose(side, command) {
    const ok = this.battle.choose(side, command), s = this.seats[side]; if (!ok) return false;
    if (command.startsWith('team ')) s.bring = command.slice(5).replace(/\D/g, '').slice(0, 4).split('').map(n => n - 1); else s.tracker?.note_choice(command);
    return true;
  }
  /** Team preview for `side`: every way to bring four, best first. The two sides' estimates are averaged, because on
   *  closed sheets each side alone thinks too well of itself. */
  async preview(side = 'p1') {
    const look = async who => {
      const s = this.seats[who], req = this.request(who);
      if (s.my_sheet && req) s.my_sheet = s.my_sheet.map((x, i) => ({...x, name: req.side.pokemon[i].ident.split(': ')[1]}));
      if (s.foe_sheet === null) { s.foe_sheet = s.foe_species.map(n => ({name: n, species: n, item: '', ability: '', moves: []})); s.ots = false; }
      const {preview} = await chooseBring(s.ve, s.bringNet, s.my_sheet, s.foe_sheet, {fmt: s.engine_fmt, closed: s.closed}), share = valueProbs(preview.logits, VALUE_BRING_TEMP);
      return {logits: preview.logits, share, mean: preview.logits.reduce((s, x, i) => s + x * share[i], 0)};
    };
    const mine = await look(side), theirs = await look(side === 'p1' ? 'p2' : 'p1'), shift = -(theirs.mean + mine.mean) / 2;
    return OUTCOME_SEQ.map((four, i) => ({four, win: sigmoid(mine.logits[i] + shift), p: mine.share[i]})).sort((a, b) => b.win - a.win);
  }
  /** What the two choices really made were worth with average luck: the same turn played out `n` times. 0-1, or null. */
  async even(yours, theirs, n = 8) {
    const seeds = Array.from({length: n}, (_, k) => [7001 + k * 211, 5, 6, 7 + this.battle.turn].join(',')), [[v]] = await matrix(this, 'p1', [{command: yours}], [{command: theirs}], seeds, e => { this.fault ??= e; }); return v;
  }
  /** Your decision now, before `yours` is applied. All chances are 0-1. */
  async decide(yours) {
    const {net} = this.models, copy = s => clone(this.seats[s], this.share), req = this.request('p1'), theirs = this.request('p2');
    const own = await policy(net, copy('p1'), req, this.legal(req)), foe = theirs ? await policy(net, copy('p2'), theirs, this.legal(theirs), .0005, this.record.skill, this.dex) : {rows: [{command: '', p: 1}], value: null};
    const replies = foe.rows.filter((x, i) => !i || x.p >= .02).slice(0, this.o.foe), options = own.rows.slice(0, this.o.own);
    if (yours && !options.some(x => x.command === yours)) options.push({command: yours, p: own.rows.find(x => x.command === yours)?.p ?? 0});
    const seeds = (from, n) => Array.from({length: n}, (_, k) => [1 + (from + k) * 101, 2, 3, 4 + this.battle.turn].join(',')), fault = e => { this.fault ??= e; };
    const grid = await matrix(this, 'p1', options, replies, seeds(0, this.o.seeds), fault);
    // The option that looks best after a few dice rolls was often just lucky: roll again for the leaders and for yours.
    if (this.o.again && options.length > 1) {
      const lead = options.map((x, i) => ({i, win: weigh(grid[i], replies)})).filter(x => x.win !== null).sort((a, b) => b.win - a.win).slice(0, 3).map(x => x.i), mine = options.findIndex(x => x.command === yours);
      if (mine >= 0 && !lead.includes(mine)) lead.push(mine);
      const more = await matrix(this, 'p1', lead.map(i => options[i]), replies, seeds(this.o.seeds, this.o.again), fault), n = this.o.seeds, m = this.o.again;
      lead.forEach((i, k) => { grid[i] = grid[i].map((v, j) => v === null || more[k][j] === null ? v ?? more[k][j] : (v * n + more[k][j] * m) / (n + m)); });
      lead.forEach(i => { options[i].sure = true; });
    }
    const rows = rankedReviewRows(options, grid, replies);
    return {win: Math.min(1, Math.max(0, ((foe.value === null ? own.value : (own.value - foe.value) / 2) + 1) / 2)), rows, replies: theirs ? replies : [], policy: own.rows, foePolicy: foe.rows, request: req, foeRequest: theirs};
  }
}
