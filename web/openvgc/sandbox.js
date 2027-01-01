// The sandbox: Discharge plays one side with its own team, you play the other and decide the luck. The battle runs in
// the pinned Showdown simulator; Discharge is the practice network in its own seat, so on closed sheets it knows only
// what it has been shown. No page code here.
import {Analyst} from './analysis.js';
import {clone, policy} from './lookahead.js';

const other = side => side === 'p1' ? 'p2' : 'p1', BOT = 'p2', YOU = 'p1';
export const LUCK = {damage: ['', 'low', 'mid', 'high'], crit: ['', 'yes', 'no'], hit: ['', 'yes', 'no'], effect: ['', 'yes', 'no']};

/** Makes the rolls of one step come out as asked. luck: {p1a: {damage, crit, hit, effect}, ...}. Returns the undo. */
export function rig(battle, luck) {
  const acts = battle.actions, keep = {}, own = new Map(); let at = null, kind = '';
  for (const side of battle.sides) side.active.forEach((p, i) => { if (p) own.set(p, luck?.[side.id + 'ab'[i]] || {}); });
  const wish = k => (at && own.get(at)?.[k]) || '';
  const wrap = (name, who, what) => { const had = Object.hasOwn(acts, name), real = acts[name]; keep[name] = () => { if (had) acts[name] = real; else delete acts[name]; };
    acts[name] = function (...args) { const before = [at, kind]; at = args[who] ?? at; kind = what; try { return real.apply(this, args); } finally { [at, kind] = before; } }; };
  wrap('getDamage', 0, 'damage'); wrap('hitStepAccuracy', 1, 'hit'); wrap('secondaries', 1, 'effect');
  const chance = battle.randomChance, random = battle.random, roll = battle.randomizer;
  battle.randomChance = function (n, d) {
    if (kind === 'hit' && wish('hit')) return wish('hit') === 'yes';
    if (kind === 'damage' && n === 1 && wish('crit')) return wish('crit') === 'yes' || d === 1;
    return chance.call(this, n, d);
  };
  battle.random = function (m, n) { if (kind === 'effect' && m === 100 && n === undefined && wish('effect')) return wish('effect') === 'yes' ? 0 : 99; return random.call(this, m, n); };
  battle.randomizer = function (base) { const w = wish('damage'), t = this.trunc; return w ? t(t(base * (100 - {high: 0, mid: 7, low: 15}[w])) / 100) : roll.call(this, base); };
  return () => { for (const back of Object.values(keep)) back(); delete battle.randomChance; delete battle.random; delete battle.randomizer; };
}

export class Sandbox {
  constructor({sim, dex, models, legal, format, bot, foe, open, seed}) {
    Object.assign(this, {dex, legal, models, a: new Analyst({sim, dex, models, legal, record: {format, seed, p1: foe, p2: bot, informationMode: open ? 'bo3' : 'bo1'}}), past: [], lines: [], open});
    this.lines.push(...this.log(0));
  }
  /** Plays a recorded game up to your decision number `n` (0 is team preview). */
  async replay(record, n) {
    const queue = {p1: [], p2: []}; for (const [side, c] of record.choices) queue[side]?.push(c);
    const play = side => { while (queue[side].length) if (this.a.choose(side, queue[side].shift())) return true; return false; };
    for (let at = 0; !this.battle.ended; ) {
      const mine = this.a.request(YOU), theirs = this.a.request(BOT); if (!mine && !theirs || mine && at >= n) break;
      if (mine?.teamPreview) await this.a.preview(BOT); // also gives both seats the names used in this battle
      const from = this.battle.log.length, saved = {battle: clone(this.battle, this.a.share), seats: clone(this.a.seats, this.a.share), sent: this.a.sent, lines: this.lines.length};
      if (theirs && !play(BOT) || mine && !play(YOU)) { Object.assign(this.a, {battle: saved.battle, seats: saved.seats, sent: saved.sent}); break; }
      this.past.push(saved); if (this.past.length > 40) this.past.shift(); this.lines.push(...this.log(from)); this.a.sync(); if (mine) at++;
    }
  }
  get battle() { return this.a.battle; }
  log(from) { const out = [], log = this.battle.log.slice(from); for (let i = 0; i < log.length; i++) { const l = log[i]; if (l.startsWith('|split|')) { if (log[i + 1]) out.push(log[i + 1]); i += 2; } else if (!l.startsWith('|t:|')) out.push(l); } return out; }
  name(side, slot) { return this.battle[side].active[slot]?.species.name || 'empty slot'; }
  part(side, part, slot, request) {
    const w = part.split(' '), mons = request.side.pokemon;
    if (w[0] === 'switch') return `Switch to ${mons[w[1] - 1]?.details.split(',')[0]}`; if (w[0] !== 'move') return 'Nothing';
    const move = request.active?.[slot]?.moves?.[w[1] - 1], t = w.slice(2).find(x => /^-?[12]$/.test(x));
    return `${w.includes('mega') ? 'Mega + ' : ''}${move?.move || 'Move ' + w[1]}${t ? ' → ' + (t > 0 ? this.name(other(side), t - 1) : this.name(side, -t - 1) + ' (ally)') : ''}`;
  }
  label(side, command, request) {
    if (command.startsWith('team ')) return this.four(command).map(i => request.side.pokemon[i].details.split(',')[0]);
    return command.split(', ').map((p, i) => p === 'pass' ? null : `${this.battle[side].active[i]?.species.name || request.side.pokemon[i]?.details.split(',')[0]}: ${this.part(side, p, i, request)}`).filter(Boolean).join(' + ') || 'Nothing to choose';
  }
  four(command) { return command.replace(/\D/g, '').slice(0, 4).split('').map(n => n - 1); }
  mons(side) {
    const b = this.battle[side], active = new Set(b.active), brought = this.battle.requestState !== 'teampreview' || this.battle.turn > 0;
    return b.pokemon.map(p => ({name: p.species.name, hp: p.hp, max: p.maxhp, percent: p.maxhp ? Math.round(p.hp / p.maxhp * 1000) / 10 : 0, status: p.status || '', fainted: !!p.fainted || !p.hp, on: active.has(p), item: p.item ? this.dex.items.get(p.item).name : '', ability: this.dex.abilities.get(p.ability).name,
      moves: p.moveSlots.map(m => m.move), boosts: Object.fromEntries(Object.entries(p.boosts).filter(([, v]) => v)), brought}));
  }
  async view() {
    const b = this.battle, mine = this.a.request(BOT), yours = this.a.request(YOU), out = {turn: b.turn, over: b.ended, winner: b.ended ? b.winner === b[BOT].name ? 'bot' : b.winner ? 'you' : 'tie' : '', open: this.open, back: this.past.length,
      phase: b.ended ? 'over' : (mine || yours)?.teamPreview ? 'preview' : (mine || yours)?.forceSwitch ? 'switch' : 'move', bot: {mons: this.mons(BOT), options: [], each: [], win: null}, you: {mons: this.mons(YOU), commands: [], slots: []}, lines: this.lines};
    if (out.phase === 'preview') {
      const all = await this.a.preview(BOT);
      out.bot.options = [...all].sort((x, y) => y.p - x.p).slice(0, 10).map(x => ({command: 'team ' + x.four.map(i => i + 1).join(''), names: x.four.map(i => mine.side.pokemon[i].details.split(',')[0]), p: x.p, win: x.win}));
      return out;
    }
    if (mine) {
      const legal = this.legal(mine), r = await policy(this.models.net, clone(this.a.seats[BOT], this.a.share), mine, legal, .001);
      out.bot.win = Math.min(1, Math.max(0, (r.value + 1) / 2)); out.bot.options = r.rows.slice(0, 12).map(x => ({command: x.command, label: this.label(BOT, x.command, mine), p: x.p}));
      out.bot.every = legal.map(j => ({command: j.command, label: this.label(BOT, j.command, mine)}));
      out.bot.each = [0, 1].map(i => { const by = new Map(); for (const x of r.rows) { const part = x.command.split(', ')[i]; if (!part || part === 'pass') continue; const t = this.part(BOT, part, i, mine); by.set(t, (by.get(t) || 0) + x.p); } return by.size ? {name: this.name(BOT, i), moves: [...by].sort((x, y) => y[1] - x[1]).filter(x => x[1] >= .002).slice(0, 8)} : null; }).filter(Boolean);
    }
    if (yours) {
      out.you.commands = this.legal(yours).map(j => j.command);
      out.you.slots = [0, 1].map(i => ({name: this.battle[YOU].active[i]?.species.name || '', options: [...new Set(out.you.commands.map(c => c.split(', ')[i]).filter(Boolean))].map(p => ({part: p, label: this.part(YOU, p, i, yours)}))}));
    }
    return out;
  }
  /** you: your command; bot: a command to force on Discharge, or '' for its own pick (its likeliest move). */
  async step({you = '', bot = '', luck = {}} = {}) {
    const mine = this.a.request(BOT), yours = this.a.request(YOU), {battle, seats, sent} = this.a, saved = {battle: clone(battle, this.a.share), seats: clone(seats, this.a.share), sent, lines: this.lines.length};
    let theirs = ''; if (mine) theirs = bot || (await this.view()).bot.options[0]?.command;
    const back = rig(battle, luck), from = battle.log.length;
    try {
      if (yours && !this.a.choose(YOU, you)) throw Error('That choice isn’t allowed here: ' + (battle[YOU].choice.error || you).replace(/^\[.*?\] /, ''));
      if (mine && !this.a.choose(BOT, theirs)) throw Error('Discharge can’t do that here: ' + (battle[BOT].choice.error || theirs));
    } catch (e) { back(); Object.assign(this.a, {battle: saved.battle, seats: saved.seats, sent: saved.sent}); throw e; }
    back(); this.past.push(saved); if (this.past.length > 40) this.past.shift(); this.lines.push(...this.log(from)); this.a.sync(); return this.view();
  }
  /** Puts a Pokemon at an exact HP. Both sides are told, the way the simulator reports any HP change. */
  async setHP(side, index, hp) {
    const b = this.battle, mon = b[side]?.pokemon[index]; if (!mon || b.ended || b.requestState === 'teampreview') throw Error('HP can be set once the battle has started.');
    if (mon.fainted || !mon.hp) throw Error(`${mon.species.name} has fainted. Go back a turn to change that.`); if (!Number.isFinite(hp)) throw Error('Type an HP number, or a percentage such as 45%.');
    this.past.push({battle: clone(b, this.a.share), seats: clone(this.a.seats, this.a.share), sent: this.a.sent, lines: this.lines.length}); const from = b.log.length;
    mon.hp = Math.max(1, Math.min(mon.maxhp, Math.round(hp))); b.add('-sethp', mon, mon.getHealth, '[silent]');
    const now = b.getRequests(b.requestState); b.sides.forEach((s, i) => { if (s.activeRequest && !s.activeRequest.wait) s.activeRequest = now[i]; });
    this.lines.push(...this.log(from)); this.a.sync(); return this.view();
  }
  back() { const s = this.past.pop(); if (s) { Object.assign(this.a, {battle: s.battle, seats: s.seats, sent: s.sent}); this.lines.length = s.lines; } return this.view(); }
}
