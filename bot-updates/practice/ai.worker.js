import {chooseAction, legalActions} from './ai/policy.js';
import {chooseWorkerAction} from './ai/neural/worker-dispatch.js';
import {hear} from './ai/oubot/ou-bot.mjs';
import {initializeBundledNeuralPreview} from './ai/neural/experimental.js';
self.onmessage = async ({data}) => {
  if (data.type === 'heard') return hear(data.lines);
  try {
    const started = performance.now();
    if(data.difficulty==='Neural Preview'&&data.view?.format==='gen9randombattle')await initializeBundledNeuralPreview();
    const result = await chooseWorkerAction(data, {chooseAction, legalActions});
    // Below full strength (core/ps-rating.js) some turns are drawn from all scored options, not just the best ones.
    if (data.loose > 0) {
      const options = (result.scores || []).filter(x => x.choice && Number.isFinite(x.score));
      if (options.length > 1) {
        const top = Math.max(...options.map(x => x.score)), weights = options.map(x => Math.exp((x.score - top) / data.loose));
        let r = ((Math.imul(data.seed | 0, 2654435761) >>> 0) / 4294967296) * weights.reduce((s, x) => s + x, 0);
        result.choice = (options.find((_, i) => (r -= weights[i]) <= 0) || options[0]).choice;
      }
    }
    if (!result.choice) throw new Error('No legal action found for the current request');
    postMessage({type:'decision',token:data.token,side:data.side,choice:result.choice,elapsedMs:performance.now()-started,diagnostics:result.diagnostics});
  } catch (error) {
    postMessage({type:'error',token:data.token,side:data.side,message:error.message});
  }
};

