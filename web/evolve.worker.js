// One helper of the Evolve tab: loads the practice bot once, then answers {id, kind: 'guess' | 'play'}.
import {loadModels} from './openvgc/practice.js';
import {createArena} from './evolve-games.js';

const arena = loadModels().then(models => createArena(models));
arena.then(() => postMessage({ready: true}), error => postMessage({failed: error.message}));
onmessage = async ({data: {id, kind, teams, jobs}}) => {
  try {
    const a = await arena;
    if (kind === 'check') return postMessage({id, out: a.supports(teams[0])});
    if (kind === 'guess') { const out = []; for (const [x, y] of jobs) out.push(await a.guess(teams[x], teams[y])); return postMessage({id, out}); }
    postMessage({id, out: await a.play(jobs.map(([x, y, seed]) => ({a: teams[x], b: teams[y], seed})), {onResult: () => postMessage({played: 1})})});
  } catch (error) { postMessage({id, error: error.message}); }
};
