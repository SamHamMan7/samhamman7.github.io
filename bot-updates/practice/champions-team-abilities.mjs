// Apply only when building our own teams. Arena requests, opponent sets and
// replay observations must preserve their actual abilities.
const preferred = new Map([
  ['rillaboom', 'Grassy Surge'],
  ['ninetalesalola', 'Snow Warning'],
  ['raichu', 'Lightning Rod'],
  ['incineroar', 'Intimidate'],
  ['indeedee', 'Psychic Surge'],
  ['indeedeem', 'Psychic Surge'],
  ['indeedeef', 'Psychic Surge'],
  ['farigiraf', 'Armor Tail'],
]);

export function preferredChampionsSet(set) {
  const species = set.species.toLowerCase().replace(/[^a-z0-9]/g, '');
  const ability = preferred.get(species);
  return ability && set.ability !== ability ? {...set, ability} : set;
}
