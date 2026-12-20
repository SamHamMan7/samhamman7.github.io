import {preferredChampionsSet} from '../../src/ai/champions-team-abilities.mjs';

// Discharge uses complete tournament teams as published. The player can
// still pick any legal team, including one outside this automatic rotation.
export function practiceTeams(sim, format, entries) {
  const dex = sim.Dex.mod('champions');
  return entries.filter(entry => {
    if (entry.format !== format) return false;
    const team = sim.Teams.unpack(entry.packed);
    return team?.length === 6 && team.every(m => {
      if (!m.item || !m.ability || !m.nature || m.moves.length !== 4 ||
          !Object.values(m.evs || {}).some(Boolean) || preferredChampionsSet(m) !== m) return false;
      // The offline sprite archive lacks Mega-Z art. Only the held stone
      // matters here, not other forms this species could theoretically use.
      const mega = dex.items.get(m.item).megaStone;
      const form = typeof mega === 'string' ? mega : mega?.[dex.species.get(m.species).name];
      return !form?.endsWith('-Mega-Z');
    });
  });
}
