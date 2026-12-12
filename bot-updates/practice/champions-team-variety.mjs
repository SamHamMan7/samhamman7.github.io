import {preferredChampionsSet} from '../../src/ai/champions-team-abilities.mjs';
// Sparring variety: a light, legal remix of a published team so the same six Pokemon do not
// always carry the same sets. A Pokemon's move, item or ability is only ever changed to one
// that the same species carries on another published team, so every piece of a remixed set
// is something a real team chose for that Pokemon. Stat points are shifted slightly.
export function createTeamVariety(simulator,format,entries,reference=entries){
  const dex=simulator.Dex.mod('champions'),validator=simulator.TeamValidator.get(format),keys=['hp','atk','def','spa','spd','spe'];
  const base=s=>{const sp=dex.species.get(s);return dex.species.get(sp.battleOnly||sp.baseSpecies||sp.name).id;};
  const seen=new Map(); // species -> moves, items and abilities published teams gave it
  for(const e of reference)for(const m of simulator.Teams.unpack(e.packed)){
    const k=base(m.species);if(!seen.has(k))seen.set(k,{moves:new Set(),items:new Set(),abilities:new Set()});const s=seen.get(k);
    for(const x of m.moves)s.moves.add(dex.moves.get(x).name);const item=dex.items.get(m.item);if(item.exists&&!item.megaStone)s.items.add(item.name);if(m.ability)s.abilities.add(dex.abilities.get(m.ability).name);
  }
  const SEEDS={grassyseed:'grassysurge',psychicseed:'psychicsurge',electricseed:'electricsurge',mistyseed:'mistysurge'};
  const keep=new Set(['protect','detect','fakeout','trickroom','tailwind']);
  function attempt(packed,random){
    const team=simulator.Teams.unpack(packed),pick=xs=>xs[Math.floor(random()*xs.length)];let changes=0;
    for(const [index,m] of team.entries()){
      const s=seen.get(base(m.species))||{moves:new Set(),items:new Set(),abilities:new Set()},mega=dex.items.get(m.item).megaStone;
      if(random()<.6&&m.evs){ // shift a few stat points between two stats
        const from=keys.filter(k=>m.evs[k]>0),to=keys.filter(k=>m.evs[k]<32);if(from.length&&to.length){const a=pick(from),b=pick(to),n=Math.min(1+Math.floor(random()*6),m.evs[a],32-m.evs[b]);if(a!==b&&n>0){m.evs[a]-=n;m.evs[b]+=n;changes++;}}
      }
      if(random()<.45){const options=[...s.moves].filter(x=>!m.moves.some(y=>dex.moves.get(y).id===dex.moves.get(x).id)),slots=m.moves.map((x,i)=>i).filter(i=>!keep.has(dex.moves.get(m.moves[i]).id));if(options.length&&slots.length){m.moves[pick(slots)]=pick(options);changes++;}}
      if(random()<.35&&!mega){const free=[...s.items].filter(i=>!team.some(o=>dex.items.get(o.item).name===i));if(free.length){m.item=pick(free);changes++;}}
      if(random()<.25&&!mega){const abilities=[...s.abilities].filter(a=>a!==dex.abilities.get(m.ability).name);if(abilities.length){m.ability=pick(abilities);changes++;}}
      team[index]=preferredChampionsSet(m);
    }
    // A terrain seed only makes sense beside the teammate that sets its terrain.
    for(const m of team){const need=SEEDS[dex.items.get(m.item).id];if(need&&!team.some(o=>o!==m&&dex.abilities.get(o.ability).id===need))return null;}
    if(!changes)return null;
    // The validator rewrites the team it is given, so check a copy and keep ours as built.
    return (validator.validateTeam(structuredClone(team))||[]).length?null:simulator.Teams.pack(team);
  }
  // Returns a remixed packed team, or the original when no legal remix is found.
  return (packed,random)=>{
    for(let i=0;i<6;i++){try{const out=attempt(packed,random);if(out)return out;}catch{}}
    const original=simulator.Teams.unpack(packed);
    const preferred=original.map(preferredChampionsSet);
    return preferred.some((set,i)=>set!==original[i])?simulator.Teams.pack(preferred):packed;
  };
}
