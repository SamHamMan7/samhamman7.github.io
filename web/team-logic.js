// Team builder logic: no page code here, so tests/team-builder.test.mjs can run it in Node.
// Data: web/team-data.json (see build-team-data.mjs). A set is
// {mon, form, name, item, ability, nature, moves: [4 ids or ''], sp: [6 stat points], gender, shiny}.
export const FORMAT = 'gen9championsvgc2026regmd';
export const STAT = ['HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe'];
export const MAX_POINTS = 66, MAX_STAT = 32;
export const toID = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Abilities that change what a type does to their holder: type -> multiplier.
const GUARD = {
  levitate: {Ground: 0}, eelevate: {Ground: 0}, eartheater: {Ground: 0}, flashfire: {Fire: 0}, waterabsorb: {Water: 0}, stormdrain: {Water: 0},
  dryskin: {Water: 0}, voltabsorb: {Electric: 0}, motordrive: {Electric: 0}, lightningrod: {Electric: 0}, sapsipper: {Grass: 0},
  thickfat: {Fire: 0.5, Ice: 0.5}, heatproof: {Fire: 0.5}, waterbubble: {Fire: 0.5}, purifyingsalt: {Ghost: 0.5}, fluffy: {Fire: 2},
};
const NORMAL_TO = {aerilate: 'Flying', pixilate: 'Fairy', refrigerate: 'Ice', dragonize: 'Dragon', galvanize: 'Electric'};
const WEATHER_BALL = {drought: 'Fire', megasol: 'Fire', drizzle: 'Water', sandstream: 'Rock', snowwarning: 'Ice'};
// Real attacks whose listed power is low or 0 because it grows with weight, speed, HP or the battle.
const VARIABLE = new Set(['grassyglide', 'lastrespects', 'ragefist', 'powertrip', 'acrobatics', 'saltcure', 'payback', 'lowkick', 'grassknot', 'heavyslam', 'heatcrash', 'gyroball', 'electroball', 'flail', 'reversal', 'hardpress', 'crushgrip']);
const SLOW = new Set(['Brave', 'Quiet', 'Relaxed', 'Sassy']);
export const SPEED_CONTROL = ['tailwind', 'trickroom', 'icywind', 'electroweb', 'thunderwave', 'stringshot', 'scaryface', 'cottonspore', 'bleakwindstorm', 'nuzzle'];
const ROLES = [
  ['Speed control', SPEED_CONTROL], ['Fake Out', ['fakeout']], ['Redirection', ['followme', 'ragepowder']],
  ['Spread attacks', null], ['Priority attacks', null], ['Pivoting', ['uturn', 'voltswitch', 'partingshot', 'flipturn', 'teleport', 'chillyreception']], ['Protect', ['protect', 'detect', 'spikyshield', 'kingsshield', 'banefulbunker', 'silktrap', 'burningbulwark']],
];

export function createTeamLogic(data) {
  const mons = new Map(data.mons.map((m, i) => [m.id, Object.assign(m, {i})]));
  const moves = new Map(data.moves.map(m => [m.id, m]));
  const {items, abilities, natures, types, chart, alias} = data;
  const typeIndex = Object.fromEntries(types.map((t, i) => [t, i]));
  const total = data.source.teams;
  const rosters = [];
  for (let i = 0; i < data.rosters.length; i += 6) rosters.push(data.rosters.slice(i, i + 6));
  const learn = new Map();
  const canLearn = (mon, move) => { if (!learn.has(mon)) learn.set(mon, new Set(mons.get(mon).m.map(i => data.moves[i].id))); return learn.get(mon).has(move); };
  const byStone = new Map(); // "species|stone" -> Mega
  for (const [id, item] of Object.entries(items)) for (const m of item.mega || []) byStone.set((alias[m.from] || m.from) + '|' + id, m);

  const usage = mon => (mons.get(mon)?.c || 0) / total;
  const megaOf = set => byStone.get(set.mon + '|' + set.item) || null;
  // The form that does the fighting: the Mega when the set holds its stone.
  const battleForm = set => { const mega = megaOf(set), m = mons.get(set.mon); return mega ? {n: mega.n, t: mega.t, b: mega.b, a: mega.a, mega: true} : {n: m.n, t: m.t, b: m.b, a: set.ability, mega: false}; };
  const newSet = mon => ({mon, form: mons.get(mon).n, name: '', item: mons.get(mon).req || '', ability: mons.get(mon).a[0], nature: 'Serious', moves: ['', '', '', ''], sp: [0, 0, 0, 0, 0, 0], gender: '', shiny: false});

  // Champions: IVs are always 31, level 50, and one stat point adds one to the stat before the nature.
  function stats(set, base = mons.get(set.mon).b) {
    const [plus, minus] = natures[set.nature] || [];
    return base.map((b, i) => {
      if (i === 0) return b + set.sp[0] + 75;
      const raw = b + set.sp[i] + 20;
      return i === plus ? Math.floor(raw * 110 / 100) : i === minus ? Math.floor(raw * 90 / 100) : raw;
    });
  }

  // ---- what types do ----
  const against = (attack, defTypes) => defTypes.reduce((x, t) => x * chart[typeIndex[attack]][typeIndex[t]], 1);
  const taken = (attack, set) => { const f = battleForm(set); return against(attack, f.t) * (GUARD[f.a]?.[attack] ?? 1); };
  function attackType(move, ability) {
    if (move.id === 'weatherball') return WEATHER_BALL[ability] || move.t;
    if (ability === 'liquidvoice' && move.so) return 'Water';
    return move.t === 'Normal' && NORMAL_TO[ability] || move.t;
  }
  // A real attack, not a weak speed-control or flinching move.
  const isAttack = m => m && m.c !== 'N' && m.id !== 'fakeout' && (m.p >= 60 || (m.p >= 40 && m.pr > 0) || m.mh || VARIABLE.has(m.id));
  function hit(move, ability, form) {
    const type = attackType(move, ability);
    let x = against(type, form.t);
    if (move.id === 'freezedry' && form.t.includes('Water')) x *= 4; // 2x on Water instead of 1/2x
    return x * (GUARD[form.a]?.[type] ?? 1);
  }
  const attacksOf = set => set.moves.map(id => moves.get(id)).filter(isAttack);

  function weaknesses(sets) {
    return types.map(type => {
      const x = sets.map(s => taken(type, s));
      return {type, x, weak: x.filter(v => v > 1).length, resist: x.filter(v => v < 1).length};
    });
  }
  const sharedWeak = rows => rows.filter(r => r.weak >= 2 && r.weak > r.resist).sort((a, b) => (b.weak - b.resist) - (a.weak - a.resist) || b.weak - a.weak);
  // Types that nothing on the team hits super effectively (single-type targets).
  const uncovered = sets => types.filter(t => !sets.some(s => attacksOf(s).some(m => hit(m, battleForm(s).a, {t: [t], a: ''}) > 1)));

  // How the most used Pokemon usually look: main item, ability and the attacks on 1 in 4 of their sheets.
  const field = data.mons.filter(m => m.u && m.c > 0).slice(0, 50).map(m => {
    const u = m.u, main = u.items[0], stone = main && main[1] / u.n >= 0.5 && byStone.get(m.id + '|' + main[0]);
    return {mon: m, form: stone ? {n: stone.n, t: stone.t, b: stone.b, a: stone.a} : {n: m.n, t: m.t, b: m.b, a: u.abilities[0]?.[0] || m.a[0]},
      attacks: u.moves.filter(([, n]) => n / u.n >= 0.25).map(([id]) => moves.get(id)).filter(isAttack)};
  });
  function threats(sets) {
    if (!sets.length) return [];
    return field.map(f => {
      const hits = sets.map(s => { const form = battleForm(s); let best = null; for (const m of f.attacks) { const x = hit(m, f.form.a, form); if (x > 1 && (!best || x > best.x)) best = {x, move: m}; } return best; });
      const answers = sets.map(s => { const a = battleForm(s).a; return attacksOf(s).filter(m => hit(m, a, f.form) > 1); });
      const hitCount = hits.filter(Boolean).length, answerCount = answers.filter(a => a.length).length;
      const safe = sets.filter((s, i) => answers[i].length && !hits[i]).length;
      return {mon: f.mon, name: f.form.n, hits, answers, hitCount, answerCount, safe, share: f.mon.c / total};
    }).filter(t => t.hitCount >= Math.max(2, Math.ceil(sets.length / 2)) && t.safe === 0)
      .sort((a, b) => (b.hitCount - b.answerCount) - (a.hitCount - a.answerCount) || b.share - a.share);
  }

  // Of the 40 most used Pokemon, how many this Speed beats even when they run full Speed (32 points and a
  // Speed nature, no item, Mega counted when they usually carry the stone).
  const topSpeeds = field.slice(0, 40).map(f => Math.floor((Math.max(f.form.b[5], f.mon.b[5]) + 52) * 1.1));
  const outspeeds = speed => topSpeeds.filter(s => speed > s).length;

  // ---- sets ----
  function standardPoints(set) {
    const sp = [0, 0, 0, 0, 0, 0], list = set.moves.map(id => moves.get(id)).filter(m => m && m.c !== 'N');
    const phys = list.filter(m => m.c === 'P').length, spec = list.length - phys, [plus, minus] = natures[set.nature] || [];
    if (list.length <= 1) { const d = minus === 2 || plus === 4 ? 4 : 2; sp[0] = 32; sp[d] = 32; sp[d === 2 ? 4 : 2] = 2; return sp; }
    sp[phys > spec || (phys === spec && plus === 1) ? 1 : 3] = 32;
    if (SLOW.has(set.nature)) { sp[0] = 32; sp[2] = 2; } else { sp[5] = 32; sp[0] = 2; }
    return sp;
  }
  // A published spread with the same nature (the same item first), or the standard one.
  function pointsFor(set) {
    const list = (mons.get(set.mon).sv || []).filter(s => s[0] === set.nature);
    const pick = list.find(s => s[1] === set.item) || list[0];
    return pick ? {sp: [...pick[2]], from: pick[3], sameItem: pick[1] === set.item} : {sp: standardPoints(set), from: ''};
  }
  // The most used published set whose item is still free (Item Clause).
  function suggestSet(mon, others = []) {
    const set = newSet(mon), m = mons.get(mon), taken = new Set(others.map(s => s.item).filter(Boolean));
    const stones = others.filter(megaOf).length;
    const free = (m.u?.sets || []).filter(([item]) => !taken.has(item));
    const pick = (stones >= 2 && free.find(([item]) => !items[item]?.mega)) || free[0];
    if (!pick) return set;
    const [item, , ability, nature, list] = pick;
    Object.assign(set, {item, ability: ability || set.ability, nature, moves: [0, 1, 2, 3].map(i => list[i] || '')});
    set.sp = pointsFor(set).sp;
    return set;
  }

  // ---- partners ----
  // Every tournament line-up votes for its other Pokemon, and counts 12 times more for each Pokemon it
  // shares with yours. Usage alone would always say Rillaboom, so the share is compared with the usual one.
  const BASE = 12, LIFT = 0.6, PRIOR = 12;
  function partners(sets, limit = 10) {
    const have = new Set(sets.map(s => mons.get(s.mon).i)), nums = new Set(sets.map(s => mons.get(s.mon).num));
    if (!sets.length) return data.mons.filter(m => m.c).slice(0, limit).map(m => ({mon: m, score: usage(m.id), reasons: [{kind: 'use', share: usage(m.id)}]}));
    const votes = new Float64Array(data.mons.length), near = new Map(); let weight = 0;
    for (const r of rosters) {
      let o = 0; for (const x of r) if (have.has(x)) o++;
      if (!o) continue;
      const w = BASE ** o; weight += w;
      for (const x of r) if (!have.has(x)) { votes[x] += w; const c = near.get(x); if (!c || o > c.shared) near.set(x, {shared: o, n: 1}); else if (o === c.shared) c.n++; }
    }
    // Usage counts as a few close line-ups, so one odd team can't decide a suggestion alone.
    const prior = PRIOR * BASE ** Math.max(1, sets.length - 1);
    const shared = sharedWeak(weaknesses(sets)), stones = sets.filter(megaOf).length;
    const hasSpeed = sets.some(s => s.moves.some(m => SPEED_CONTROL.includes(m)));
    const list = [];
    for (const m of data.mons) {
      if (!m.c || nums.has(m.num) || !m.u?.sets.length) continue;
      const base = usage(m.id), q = (votes[m.i] + prior * base) / (weight + prior);
      const next = suggestSet(m.id, sets);
      if (!next.moves[0]) continue;
      const cover = shared.filter(r => taken(r.type, next) < 1), adds = shared.filter(r => taken(r.type, next) > 1);
      let score = q * (q / (base + 0.02)) ** LIFT * (1 + 0.08 * Math.min(3, cover.length)) * (1 - 0.06 * Math.min(3, adds.length));
      if (stones >= 2 && megaOf(next)) score *= 0.35;
      list.push({mon: m, score, next, cover, adds, near: near.get(m.i)});
    }
    list.sort((a, b) => b.score - a.score || b.mon.c - a.mon.c);
    return list.slice(0, limit).map(p => {
      const reasons = [], best = evidence(sets, p.mon);
      if (best && best.share >= 0.05) reasons.push(best);
      if (p.near?.shared >= 3 && (!reasons.length || best.names.length < 3)) reasons.push({kind: 'near', ...p.near});
      if (!reasons.length) reasons.push(best || {kind: 'use', share: usage(p.mon.id)});
      if (p.cover.length) reasons.push({kind: 'cover', types: p.cover.slice(0, 2).map(r => r.type), weak: p.cover[0].weak});
      const speed = p.next.moves.find(x => SPEED_CONTROL.includes(x));
      if (!hasSpeed && speed) reasons.push({kind: 'speed', move: moves.get(speed).n});
      return {...p, reasons};
    });
  }
  // The largest group of your Pokemon seen together often enough to say something about the partner.
  function evidence(sets, partner) {
    const mine = sets.map(s => mons.get(s.mon)); let best = null;
    for (let mask = 1; mask < 1 << mine.length; mask++) {
      const group = mine.filter((_, i) => mask >> i & 1);
      if (group.length > 3) continue;
      let n = 0, both = 0;
      for (const r of rosters) if (group.every(g => r.includes(g.i))) { n++; if (r.includes(partner.i)) both++; }
      if (n < 25) continue;
      const share = both / n, value = share * (1 + 0.25 * (group.length - 1));
      if (both && (!best || value > best.value)) best = {kind: 'with', names: group.map(g => g.n), n, both, share, value};
    }
    return best;
  }
  function fill(sets) {
    const out = [...sets];
    while (out.length < 6) {
      const list = partners(out, 12), full = out.filter(megaOf).length >= 2; // only one Pokemon can Mega Evolve
      const p = full && list.find(x => !megaOf(x.next)) || list[0]; if (!p) break;
      out.push(suggestSet(p.mon.id, out));
    }
    return out;
  }

  // ---- roles ----
  function roles(sets) {
    return ROLES.map(([name, list]) => {
      const who = [];
      for (const s of sets) for (const id of s.moves) {
        const m = moves.get(id); if (!m) continue;
        if (list ? list.includes(id) : name === 'Spread attacks' ? m.sp : m.c !== 'N' && m.pr > 0 && id !== 'fakeout') who.push({mon: s.mon, move: m.n});
      }
      return {name, who};
    });
  }

  // ---- instant checks; the Showdown validator has the last word ----
  function gaps(sets) {
    const out = [];
    sets.forEach((s, i) => {
      const n = mons.get(s.mon).n, left = s.moves.filter(m => !m).length;
      if (left === 4) out.push({slot: i, text: `${n} has no moves yet.`}); else if (left) out.push({slot: i, text: `${n} has ${4 - left} of 4 moves.`});
      if (!s.item) out.push({slot: i, text: `${n} has no item.`});
      const used = s.sp.reduce((a, b) => a + b, 0);
      if (used < MAX_POINTS) out.push({slot: i, text: `${n} has ${MAX_POINTS - used} stat points left.`});
    });
    return out;
  }

  // ---- Showdown text ----
  const natureOf = name => Object.keys(natures).find(n => toID(n) === toID(name));
  function exportSet(s) {
    const m = mons.get(s.mon), form = s.form || m.n;
    let head = s.name && toID(s.name) !== toID(form) ? `${s.name} (${form})` : form;
    if (s.gender) head += ` (${s.gender})`;
    if (s.item) head += ` @ ${items[s.item].n}`;
    const lines = [head];
    if (s.ability) lines.push(`Ability: ${abilities[s.ability].n}`);
    lines.push('Level: 50');
    if (s.shiny) lines.push('Shiny: Yes');
    const sp = s.sp.map((v, i) => v ? `${v} ${STAT[i]}` : '').filter(Boolean);
    if (sp.length) lines.push(`EVs: ${sp.join(' / ')}`);
    lines.push(`${s.nature} Nature`);
    for (const id of s.moves) if (id) lines.push(`- ${moves.get(id).n}`);
    return lines.join('\n');
  }
  const exportTeam = sets => sets.map(exportSet).join('\n\n') + (sets.length ? '\n' : '');

  function find(name) {
    const id = toID(name);
    if (mons.has(id)) return {mon: id, form: mons.get(id).n};
    if (alias[id]) return {mon: alias[id], form: /mega|sunny|rainy|snowy|blade|busted|hangry|hero/.test(id) ? mons.get(alias[id]).n : String(name).trim()};
    return null;
  }
  // Old spreads (up to 252 a stat) become stat points: 4 EVs is 1 point and every 8 more is another.
  function toPoints(evs) {
    if (evs.every(v => v <= MAX_STAT)) return {sp: evs, converted: false};
    return {sp: evs.map(v => v >= 4 ? Math.min(MAX_STAT, Math.floor((v + 4) / 8)) : 0), converted: true};
  }
  function finish(raw, notes) {
    const found = find(raw.species) || find(raw.name);
    if (!found) { notes.push(`${raw.species || raw.name || 'A Pokémon'} isn’t in Reg M-D, so it was left out.`); return null; }
    const set = newSet(found.mon), label = mons.get(found.mon).n;
    set.form = found.form;
    if (raw.name && toID(raw.name) !== toID(raw.species) && raw.species) set.name = raw.name;
    if (raw.item) { const id = toID(raw.item); if (items[id]) set.item = id; else { set.item = ''; notes.push(`${label}: ${raw.item} isn’t in Reg M-D.`); } } else set.item = '';
    const ability = toID(raw.ability);
    if (abilities[ability]) set.ability = ability; else if (ability) notes.push(`${label}: ability ${raw.ability} isn’t in Reg M-D.`);
    // A text that names the Mega usually lists the Mega's ability, which the validator refuses.
    const own = mons.get(found.mon).a;
    if (!own.includes(set.ability)) {
      notes.push(`${label} can’t have ${abilities[set.ability].n}${megaOf(set)?.a === set.ability ? ' before it Mega Evolves' : ''}, so its ability is now ${abilities[own[0]].n}.`);
      set.ability = own[0];
    }
    if (raw.nature) set.nature = natureOf(raw.nature) || 'Serious';
    const ids = [];
    for (const mv of raw.moves) { const id = toID(mv); if (moves.has(id)) { if (!ids.includes(id)) ids.push(id); } else if (id) notes.push(`${label}: ${mv} isn’t in Reg M-D.`); }
    if (ids.length > 4) notes.push(`${label} listed more than 4 moves; the first 4 were kept.`);
    set.moves = [0, 1, 2, 3].map(i => ids[i] || '');
    const {sp, converted} = toPoints(raw.evs);
    set.sp = sp; if (converted) notes.push(`${label}: old EVs were changed to stat points. Check them.`);
    if (raw.gender === 'M' || raw.gender === 'F') set.gender = raw.gender;
    set.shiny = !!raw.shiny;
    return set;
  }
  const KEYS = {hp: 0, atk: 1, def: 2, spa: 3, spd: 4, spe: 5};
  function importTeam(text) {
    const raws = [], notes = []; let cur = null;
    for (let line of String(text).replace(/\r/g, '').split('\n')) {
      line = line.trim();
      if (!line || line.startsWith('===')) { cur = null; continue; }
      if (!cur) {
        cur = {name: '', species: '', item: '', ability: '', nature: '', moves: [], evs: [0, 0, 0, 0, 0, 0], gender: '', shiny: false};
        raws.push(cur);
        let head = line; const at = head.lastIndexOf(' @ ');
        if (at >= 0) { cur.item = head.slice(at + 3).trim(); head = head.slice(0, at).trim(); }
        const g = head.match(/\s\((M|F|N)\)$/); if (g) { cur.gender = g[1]; head = head.slice(0, -4).trim(); }
        const m = head.match(/^(.*)\s\(([^()]+)\)$/); if (m) { cur.name = m[1].trim(); cur.species = m[2].trim(); } else cur.name = cur.species = head;
        continue;
      }
      let m;
      if ((m = line.match(/^Ability:\s*(.*)$/i))) cur.ability = m[1];
      else if (/^Shiny:\s*Yes/i.test(line)) cur.shiny = true;
      else if ((m = line.match(/^(?:EVs|SPs|Stat Points):\s*(.*)$/i))) for (const part of m[1].split('/')) { const p = part.trim().match(/^(\d+)\s*(\w+)/), k = p && KEYS[p[2].toLowerCase()]; if (k !== undefined && k !== null) cur.evs[k] = +p[1]; }
      else if ((m = line.match(/^(\w+)\s+Nature/i))) cur.nature = m[1];
      else if (/^[-~]/.test(line)) { const mv = line.replace(/^[-~]\s*/, '').split(' / ')[0].trim(); if (mv) cur.moves.push(mv); }
    }
    const real = raws.filter(r => r.moves.length || r.ability || r.item || find(r.species));
    const sets = real.map(r => finish(r, notes)).filter(Boolean);
    if (sets.length > 6) notes.push('Only the first six Pokémon were loaded.');
    return {sets: sets.slice(0, 6), notes};
  }

  // ---- the packed form the Showdown teambuilder on this site stores ----
  const pack = sets => sets.map(s => {
    const form = s.form || mons.get(s.mon).n, name = s.name || form;
    const sp = s.sp.some(Boolean) ? s.sp.map(v => v || '').join(',') : '';
    return [name.replace(/[|\]\n]/g, ''), toID(name) === toID(form) ? '' : toID(form), s.item, s.ability, s.moves.filter(Boolean).join(','), s.nature, sp, s.gender, '', s.shiny ? 'S' : '', '50', ''].join('|');
  }).join(']');
  function unpack(packed) {
    const notes = [], sets = String(packed).split(']').filter(Boolean).map(p => {
      const f = p.split('|');
      return finish({name: f[0], species: f[1] || f[0], item: items[f[2]]?.n || f[2], ability: abilities[f[3]]?.n || f[3], moves: (f[4] || '').split(','), nature: f[5],
        evs: Array.from({length: 6}, (_, i) => +((f[6] || '').split(',')[i] || 0)), gender: f[7], shiny: f[9] === 'S'}, notes);
    }).filter(Boolean);
    return {sets: sets.slice(0, 6), notes};
  }

  // Published teams on the site that share Pokemon with yours.
  function similar(sets, samples, limit = 8) {
    const mine = new Set(sets.map(s => s.mon));
    if (!mine.size) return [];
    return samples.filter(t => t.format === FORMAT && t.credit).map(team => {
      const line = team.packed.split(']').map(p => { const f = p.split('|'); return find(f[1] || f[0])?.mon; }).filter(Boolean);
      return {team, line, shared: line.filter(m => mine.has(m))};
    }).filter(t => t.shared.length >= Math.min(2, mine.size)).sort((a, b) => b.shared.length - a.shared.length).slice(0, limit);
  }

  return {data, rosters, mons, moves, items, abilities, natures, types, total, usage, megaOf, battleForm, newSet, stats, weaknesses, sharedWeak, uncovered, threats, outspeeds, topSpeeds,
    standardPoints, pointsFor, suggestSet, partners, evidence, fill, roles, gaps, exportSet, exportTeam, importTeam, pack, unpack, find, similar, canLearn};
}
