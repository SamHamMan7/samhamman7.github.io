// openVGCengine (HibikiDev, MIT licence: https://github.com/HibikiDev/openVGCengine) for the browser: the team-sheet
// helpers its battle client uses (trainer/vgc_trainer/showdown/sheets.py, teams.py and agent.sheet_tokens):
// rebuilding our own sheet from the team-preview request (exact stats -> nature + Champions stat points), making a sheet
// the engine accepts (playable_sheet), unpacking |showteam|, and the sheet tokens the bring model reads.
import { toId } from './tracker.js';

export const COSMETIC_FORMES = {
  ...Object.fromEntries(['Blue', 'Orange', 'White', 'Yellow'].map((c) => [`Florges-${c}`, 'Florges'])),
  ...Object.fromEntries(['Dandy', 'Debutante', 'Diamond', 'Heart', 'Kabuki', 'La Reine', 'Matron', 'Pharaoh', 'Star'].map((t) => [`Furfrou-${t}`, 'Furfrou'])),
  'Alcremie-Salted-Cream': 'Alcremie',
};
export const FALLBACK_ABILITY = 'Run Away';

/** sheets.playable_sheet: drop what the engine does not implement (cosmetic formes, unported moves/abilities/items). */
export function playableSheet(ve, sheet, room = '', fmt = null, log = () => {}) {
  const out = sheet.map((s) => ({ ...s, moves: [...(s.moves || [])] }));
  if (out.length !== ve.ROSTER_SIZE) return out;
  for (let n = 0; n < 2 * out.length; n++) {
    const pool = new ve.BattlePool(1);
    try {
      if (fmt == null) pool.register_team(out);
      else pool.register_team(out, fmt);
      return out;
    } catch (e) {
      const msg = String(e?.message ?? e);
      const sp = msg.match(/^unknown species "(.+)"/);
      if (sp) {
        const base = COSMETIC_FORMES[sp[1]];
        const hit = out.findIndex((s) => s.species === sp[1]);
        if (base === undefined || hit < 0) return out;
        for (const s of out) {
          if (s.species === sp[1]) {
            s.species = base;
            if (s.name === sp[1]) s.name = base;
          }
        }
        log(`${room}: the opponent's ${sp[1]} is played as ${base} (a cosmetic forme)`);
        continue;
      }
      const mv = msg.match(/^unknown move "(.+)"/) || msg.match(/^set \d+: move (.+) isn't implemented/);
      if (mv) {
        const k = toId(mv[1]);
        let hit = null;
        out.forEach((s, i) => { for (const x of s.moves || []) if (hit === null && toId(x) === k) hit = [i, x]; });
        if (hit === null) return out;
        const [i, name] = hit;
        out[i].moves = out[i].moves.filter((x) => x !== name);
        log(`${room}: the opponent's ${out[i].species}: move ${name} isn't implemented, so it is played without it`);
        continue;
      }
      const m = msg.match(/^set (\d+): (its Mega forme's )?(ability|item) (.+) isn't implemented/);
      if (!m) return out;
      const i = parseInt(m[1], 10);
      if (m[3] === 'ability' && !m[2]) out[i].ability = FALLBACK_ABILITY;
      else out[i].item = '';
    } finally {
      pool.free();
    }
  }
  return out;
}

export const NATURE_MODS = {
  Lonely: ['atk', 'def'], Adamant: ['atk', 'spa'], Naughty: ['atk', 'spd'], Brave: ['atk', 'spe'],
  Bold: ['def', 'atk'], Impish: ['def', 'spa'], Lax: ['def', 'spd'], Relaxed: ['def', 'spe'],
  Modest: ['spa', 'atk'], Mild: ['spa', 'def'], Rash: ['spa', 'spd'], Quiet: ['spa', 'spe'],
  Calm: ['spd', 'atk'], Gentle: ['spd', 'def'], Careful: ['spd', 'spa'], Sassy: ['spd', 'spe'],
  Timid: ['spe', 'atk'], Hasty: ['spe', 'def'], Jolly: ['spe', 'spa'], Naive: ['spe', 'spd'],
};
const STATS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];

/** sheets._champions_stat */
export function championsStat(base, stat, pts, nature) {
  if (stat === 'hp') return base + pts + 75;
  const v = base + pts + 20;
  const [plus, minus] = NATURE_MODS[nature] ?? [null, null];
  return plus === stat ? Math.floor((v * 110) / 100) : minus === stat ? Math.floor((v * 90) / 100) : v;
}

/** sheets.stat_points: the nature and stat points (0-32) that give these exact stats. baseStats(species) -> {hp, atk, ...}. */
export function statPoints(baseStats, species, stats, nature) {
  const base = baseStats(species);
  if (!base) throw new Error(`no base stats for ${species}`);
  let best = null;
  for (const nat of nature ? [nature] : ['Serious', ...Object.keys(NATURE_MODS)]) {
    const pts = {};
    let miss = 0;
    for (const k of STATS) {
      const fits = [];
      for (let x = 0; x < 33; x++) if (championsStat(base[k], k, x, nat) === stats[k]) fits.push(x);
      if (fits.length) pts[k] = fits[0];
      else {
        let bx = 0, bd = Infinity;
        for (let x = 0; x < 33; x++) {
          const d = Math.abs(championsStat(base[k], k, x, nat) - stats[k]);
          if (d < bd) { bd = d; bx = x; }
        }
        pts[k] = bx;
      }
      miss += fits.length ? 0 : 1;
    }
    if (best === null || miss < best[2]) best = [nat, pts, miss];
    if (!miss) break;
  }
  return [best[0], best[1]];
}

/** sheets.handed_sheet: our sheet from the request's side.pokemon (no shown team: the request's own fields). */
export function handedSheet(baseStats, pokemon, shown = null) {
  const sheet = [];
  for (const p of pokemon) {
    const species = p.details.split(',')[0];
    const lvTag = p.details.split(',').slice(1).map((x) => x.trim()).find((x) => x.slice(0, 1) === 'L' && /^\d+$/.test(x.slice(1)));
    const lvl = lvTag === undefined ? 50 : parseInt(lvTag.slice(1), 10);
    const mine = (shown || []).filter((s) => toId(s.species) === toId(species));
    const s = mine.length ? { ...mine[0] } : {
      name: species, species, item: p.item || '', ability: p.baseAbility || p.ability || '', moves: [...(p.moves || [])], nature: '',
    };
    const stats = { ...p.stats, hp: parseInt(p.condition.trim().split(/\s+/)[0].split('/')[1], 10) };
    [s.nature, s.evs] = statPoints(baseStats, species, stats, s.nature || null);
    s.level = lvl;
    if (p.teraType && !('teraType' in s)) s.teraType = p.teraType;
    sheet.push(s);
  }
  return sheet;
}

/** teams.unpack: Showdown's packed team (|showteam| lines). */
export function unpackTeam(buf) {
  const sets = [];
  for (const chunk of buf.split(']')) {
    const f = chunk.split('|');
    if (f.length < 6) continue;
    const species = f[1] || f[0];
    const s = { name: f[0], species, item: f[2], ability: f[3], moves: f[4].split(',').filter(Boolean), nature: f.length > 5 ? f[5] : '' };
    if (f.length > 6 && f[6]) {
      const vals = f[6].split(',');
      s.evs = Object.fromEntries(STATS.map((k, i) => [k, i < vals.length && vals[i] ? parseInt(vals[i], 10) : 0]));
    }
    if (f.length > 10 && f[10]) s.level = parseInt(f[10], 10);
    const misc = f.length > 11 ? f[11].split(',') : [];
    if (misc.length > 3 && misc[3]) s.gigantamax = true;
    if (misc.length > 4 && misc[4]) s.dynamaxLevel = parseInt(misc[4], 10);
    if (misc.length > 5 && misc[5]) s.teraType = misc[5];
    sets.push(s);
  }
  return sets;
}

const sortedIds = (xs) => xs.map((m) => toId(m)).sort();
/** sheets.sheet_signature / request_signature, as strings. */
export const sheetSignature = (s) => JSON.stringify([toId(s.species), toId(s.item || ''), sortedIds(s.moves)]);
export const requestSignature = (p) => JSON.stringify([toId(p.details.split(',')[0]), toId(p.item || ''), sortedIds(p.moves || [])]);

/** agent.sheet_tokens: a sheet's mon ids (6 x MON_IDS, rows past the sheet zero) as the bring model reads them. */
export function sheetTokens(ve, sheet, fmt = null, asOpponent = false, closed = false) {
  const pool = new ve.BattlePool(1);
  try {
    const out = new Int32Array(ve.ROSTER_SIZE * ve.MON_IDS);
    const n = sheet.length;
    const padded = [];
    for (let i = 0; padded.length < ve.ROSTER_SIZE; i++) padded.push(sheet[i % n]);
    const tid = fmt == null ? pool.register_team(padded) : pool.register_team(padded, fmt);
    if (closed && asOpponent) pool.sheet_ids(tid, out, true, false, true);
    else pool.sheet_ids(tid, out, asOpponent);
    out.fill(0, n * ve.MON_IDS);
    return out;
  } finally {
    pool.free();
  }
}
