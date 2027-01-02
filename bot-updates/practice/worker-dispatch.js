import {chooseNeuralPreview} from './experimental.js';
import {chooseFoulPlayAction} from '../foulplay/randbats.mjs';
import {chooseOuBotAction} from '../oubot/ou-bot.mjs';

const warned = new Set();
/** One console warning per distinct failure (engine load failures repeat every turn). */
export function warnFoulPlayFallback(error) {
  const message = String(error?.message || error);
  if (warned.has(message) || warned.size > 50) return;
  warned.add(message);
  console.warn('[Very Strong] Foul Play search failed, this decision is played by the heuristic bot instead: ' + message);
}

function warnOuBotFallback(error) {
  const message = 'ou-bot: ' + String(error?.message || error);
  if (!warned.has(message)) { warned.add(message); console.warn('[Very Strong] ' + message + '. Foul Play takes this turn.'); }
}

/** Keep the normal worker path synchronous except for the opt-in preview. */
export async function chooseWorkerAction(data, {chooseAction, legalActions}) {
  // OU: ou-bot, and if it can't run, the search below.
  if (data?.difficulty === 'Very Strong' && data.view?.format === 'gen9ou' && data.view.request) {
    try { return await chooseOuBotAction(data.view, data.token, {seed: data.seed}); }
    catch (error) { warnOuBotFallback(error); }
  }
  // Very Strong Random Battles and OU: the Foul Play-style search, with the previous bot as a fallback.
  if (data?.difficulty === 'Very Strong' && ['gen9randombattle', 'gen9ou'].includes(data.view?.format) && data.view.request && !data.view.request.teamPreview) {
    try { return await chooseFoulPlayAction(data.view, {seed: data.seed}); }
    catch (error) {
      // Loud, not silent: a missing /poke-engine.wasm would otherwise quietly turn Very Strong into the heuristic.
      warnFoulPlayFallback(error);
      const result = chooseAction(data.view, {difficulty: data.difficulty, seed: data.seed});
      return {...result, diagnostics: {...result.diagnostics, foulPlayFallback: error.message}};
    }
  }
  if (data?.difficulty !== 'Neural Preview') {
    return chooseAction(data.view, {difficulty: data.difficulty, seed: data.seed});
  }
  return chooseNeuralPreview(data.view, {
    seed: data.seed,
    chooseAction,
    legalActions,
  });
}
