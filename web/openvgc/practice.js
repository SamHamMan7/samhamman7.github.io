// Only the practice worker imports this module. Replays, puzzles and the rest
// of the site can start without loading a single model file.
import {loadVgcEngine} from './dex.js';
import {OpenVGCPlayer} from './player.js';
import {createNet} from './onnx-net.js';
import {createBringNet} from './preview.js';

export const checkpoint = 'e7bea4a0ab1affea2b4f6ea2fb1961fbfc1f9ec4a1a1981184e9f9b2538d8af1';
const dir = new URL('./model/',import.meta.url);
async function bytes(file) {
  const url = new URL(file,dir);
  if (url.protocol === 'file:') return (await import('node:fs/promises')).readFile(url);
  const result = await fetch(url);
  if (!result.ok) throw Error('Could not load '+file+'. Download the offline pack while connected.');
  return new Uint8Array(await result.arrayBuffer());
}

export async function readGraph(entry,read=bytes){
  if(!Number.isSafeInteger(entry.bytes)||entry.bytes<=0||entry.bytes>100*1024*1024) throw Error('Invalid model length');
  const output = new Uint8Array(entry.bytes);
  let offset=0;
  for(const name of entry.pieces){
    if(!/^[a-z0-9-]+\.bin$/.test(name)) throw Error('Invalid model filename');
    const part=await read(name);
    output.set(part,offset);
    offset+=part.length;
  }
  const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',output))].map(x=>x.toString(16).padStart(2,'0')).join('');
  if(offset!==entry.bytes || sha!==entry.sha256) throw Error('Discharge model integrity check failed. Refresh your offline pack.');
  return output;
}

// Showdown sends one choice per forced slot. The site's validator expects
// one per active slot, including the slot that did not need a replacement.
export function asCommand(text,req){
  const tokens=String(text).split(',').map(s=>s.trim().replace(/\s+/g,' ')).filter(Boolean);
  if(req.teamPreview) return tokens.join(', ');
  if(Array.isArray(req.forceSwitch)){
    const slots=[0,1].map(s=>req.forceSwitch[s]?tokens.shift():'pass');
    if(tokens.length||slots.includes(undefined)) throw Error('Incorrect replacement count');
    return slots.join(', ');
  }
  if(tokens.length===1) tokens.push('pass');
  if(tokens.length!==2) throw Error('Incorrect move count');
  return tokens.join(', ');
}

// small: use the compact network (Evolve and Test play thousands of games with it). Falls back to the full one.
export async function loadModels(runtime,{small=false}={}){
  const manifest=JSON.parse(new TextDecoder().decode(await bytes('manifest.json')));
  if(manifest.source!==checkpoint||manifest.obs!==6||manifest.release!=='0.3.1') throw Error('Mismatched practice model');
  const ort=runtime??await import('./ort/ort.wasm.min.mjs');
  if(!runtime){
    ort.env.wasm.numThreads=1;
    ort.env.wasm.proxy=false;
    ort.env.wasm.wasmPaths=new URL('./ort/',import.meta.url).href;
    if(dir.protocol==='file:')ort.env.wasm.wasmBinary=await bytes('../ort/ort-wasm-simd-threaded.wasm');
  }
  const options=runtime?{intraOpNumThreads:1,interOpNumThreads:1}:{executionProviders:['wasm']};
  // Avoid three simultaneous compilations and their transient memory spikes.
  const ve=await loadVgcEngine();
  let recipes=null;
  if(small)try{const [text,{compact}]=await Promise.all([bytes('compact.json'),import('./compact.js')]),{graphs}=JSON.parse(new TextDecoder().decode(text));recipes=async(name,full)=>graphs[name].from===manifest.graphs[name].sha256?compact(full,graphs[name]):full;}catch{}
  const graph=async name=>{const full=await readGraph(manifest.graphs[name]);if(!recipes)return full;try{return await recipes(name,full);}catch(error){console.warn(error.message);return full;}};
  const bringNet=await createBringNet(ort,await graph('bring-value'),options);
  const net=await createNet(ort,{encode:await graph('encode'),slot1:await graph('slot1'),options});
  return {ve,net,bringNet,ort,small:!!recipes};
}
let ready;
export const sharedModels=()=>ready??=loadModels().catch(error=>{ready=null;throw error;});
let guesses;
// Public tournament usage, for guessing what closed sheets hide. Without it the bot simply doesn't look ahead.
const loadPredictor=()=>guesses??=(async()=>{const {createPredictor}=await import('../predict-sets.js');return createPredictor(JSON.parse(new TextDecoder().decode(await bytes('../../team-data.json'))));})().catch(error=>{guesses=null;throw error;});
// battle(): the running simulator battle. The bot copies it and guesses all it was not shown before looking ahead.
export async function practicePlayer({baseStats,rng,side='p2',skill=null,dex=null,look=0,battle=null,legalFor=null,open=false},preloaded){
  const models=preloaded??await sharedModels();
  const thinker=look>0&&battle?await Promise.all([import('./lookahead.js'),loadPredictor()]).then(([m,predictor])=>({m,predictor,at:null})).catch(()=>null):null, seen=[];
  const player=new OpenVGCPlayer({...models,baseStats,rng,side,skill,dex,...(skill?.slips?{valueBringTemp:.25+skill.slips*1.75}:{})});
  return {
    receive(chunk){player.receive(chunk);if(thinker){seen.push(chunk);}},
    async choose(request,legal,open){
      if(request.teamPreview && open!==!!player.ots) throw Error('The practice sheets are out of sync.');
      if(request.side?.id!==side || player.request?.side?.id!==side) throw Error('Unexpected side');
      const result=await player.choose();
      if(!result?.choice||result.random) throw Error('The practice model could not read this position.');
      const command=asCommand(result.choice,request);
      if(!legal.some(j=>j.command===command))throw Error('Invalid practice model choice: '+command);
      if(!thinker||request.teamPreview||legal.length<2||rng()>=look)return command;
      try{
        const b=battle(),t=thinker.at??=new thinker.m.Thinker({battle:b,player,side,models,dex,legal:legalFor,predictor:thinker.predictor,open,rng});
        t.battle=b;for(const c of seen.splice(0))t.note(c);
        const better=await t.choose(request);
        if(better&&legal.some(j=>j.command===better)){player.tracker?.note_choice(better);return better;}
      }catch{}
      return command;
    },
    get errors(){return player.errors.slice();}
  };
}
