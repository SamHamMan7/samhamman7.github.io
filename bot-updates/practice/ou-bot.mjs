// Discharge OU: ou-bot by tac1ttales (github.com/tac1ttales/ou-bot, used with permission), compiled to WebAssembly.
// It reads its own side's battle messages like a player on Showdown would, and searches on one core.
// Needs oubot.js, oubot.wasm and oubot.data next to the page (built by bot-updates/oubot/build.sh).
export const THINK = 3000;
let engine, game = null, heard = [];
/** Battle lines of the side this worker plays, as Showdown sends them. */
export function hear(lines) { heard.push(...lines); }
function paste(mons) {
  const STATS = {hp: 'HP', atk: 'Atk', def: 'Def', spa: 'SpA', spd: 'SpD', spe: 'Spe'};
  const spread = (o, usual) => Object.entries(STATS).filter(([k]) => (o?.[k] ?? usual) !== usual).map(([k, n]) => `${o[k]} ${n}`).join(' / ');
  return mons.map(({ownSet: s}) => {
    if (!s) throw Error('the bot does not know its own team');
    const evs = spread(s.evs, 0), ivs = spread(s.ivs, 31);
    return [`${s.species || s.name}${s.item ? ' @ ' + s.item : ''}`, `Ability: ${s.ability}`, s.level && s.level !== 100 && `Level: ${s.level}`, s.teraType && `Tera Type: ${s.teraType}`,
      evs && `EVs: ${evs}`, `${s.nature || 'Serious'} Nature`, ivs && `IVs: ${ivs}`, ...s.moves.map(m => '- ' + m)].filter(Boolean).join('\n');
  }).join('\n\n');
}
const loadEngine = async () => { const at = f => new URL('./' + f, self.location.href).href; return (await import(/* @vite-ignore */ at('oubot.js'))).default({locateFile: at}); };
/** @param load only for tests: gives the compiled module. */
export async function chooseOuBotAction(view, token, {seed = 1, ms = THINK, load = loadEngine} = {}) {
  const M = await (engine ??= load().catch(e => { engine = null; throw e; }));
  if (!game) {
    if (!heard.length) throw Error('ou-bot has not heard the battle');
    const problem = M.start(paste(view.request.side.pokemon), view.request.side.name, (seed >>> 1) || 1, ms, 0);
    if (problem) throw Error(problem);
    game = {turn: '', asked: 0};
  }
  // Asked the same thing again without news: its answer was refused, so the next bot takes over.
  if (!heard.length && game.asked) throw Error('ou-bot’s choice was refused');
  const text = heard.join('\n') + '\n|request|' + JSON.stringify({...view.request, rqid: token}) + '\n'; heard = []; game.asked++;
  const m = /\/choose (.*?)\|\d*$/.exec(M.feed(text));
  if (!m || m[1] === 'default') throw Error('ou-bot gave no choice');
  return {choice: m[1], diagnostics: {policy: 'ou-bot', memory: M.HEAPU8.length, thoughts: M.log().split('\n').filter(l => l.startsWith('## search')).pop() || ''}};
}
