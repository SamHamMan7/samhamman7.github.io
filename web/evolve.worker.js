// One helper of the Evolve tab: loads the practice bot once, then answers {id, kind: 'guess' | 'play'}.
import {loadModels} from './openvgc/practice.js';
import {createArena} from './evolve-games.js';

// Says how much of the practice bot has loaded, whether it comes from the network or the offline copy.
const plain = self.fetch.bind(self); let loaded = 0;
self.fetch = async (...args) => {
  const r = await plain(...args); if (arena.done || !r.ok || !r.body || !/\.(bin|wasm)$/.test(new URL(r.url || String(args[0]), location.href).pathname)) return r;
  return new Response(r.body.pipeThrough(new TransformStream({transform(chunk, c) { loaded += chunk.length; postMessage({loading: loaded}); c.enqueue(chunk); }})), {status: r.status, headers: r.headers});
};

const arena = loadModels(undefined,{small:true}).then(models => createArena(models));
arena.then(() => { arena.done = true; postMessage({ready: true}); }, error => postMessage({failed: error.message}));
let lastBoard = 0;
onmessage = async ({data: {id, kind, teams, jobs, tag, foes}}) => {
  try {
    const a = await arena;
    if (kind === 'check') return postMessage({id, out: a.supports(teams[0])});
    if (kind === 'scout') return postMessage({id, out: await a.scout(teams[0], teams.slice(1))});
    if (kind === 'quick') return postMessage({id, out: await a.quick(teams[0], teams.slice(1), jobs)});
    if (kind === 'plan') return postMessage({id, out: await a.plan(teams[0], teams[1])});
    if (kind === 'guess') { const out = []; for (const [x, y] of jobs) out.push(await a.guess(teams[x], teams[y])); return postMessage({id, out}); }
    postMessage({id, out: await a.play(jobs.map(([x, y, seed]) => ({a: teams[x], b: teams[y], seed})), {
      onResult: (at, won) => postMessage({played: 1, won, tag, foe: foes?.[jobs[at][1] - 1]}),
      onBoard: b => { const now = performance.now(); if (now - lastBoard < 300 && !b.over) return; lastBoard = now; postMessage({board: {...b, tag, foe: foes?.[jobs[b.at][1] - 1]}}); },
    })});
  } catch (error) { postMessage({id, error: error.message}); }
};
