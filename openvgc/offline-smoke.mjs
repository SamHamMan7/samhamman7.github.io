// Optional local integration test with Playwright. No account or live site.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {chromium} from 'playwright';

const cwd=fileURLToPath(new URL('../',import.meta.url));
const port=Number(process.env.SMOKE_PORT || 45179);
const url='http://127.0.0.1:'+port;
const server=spawn(process.execPath,['serve.mjs'],{cwd,windowsHide:true,env:{...process.env,PORT:String(port)}});
const samples={window:{}};
vm.runInNewContext(readFileSync(new URL('../web/sample-teams.js',import.meta.url),'utf8'),samples);
const sun=samples.window.BATTLE_SAMPLE_TEAMS.find(s=>s.id==='regmd-discharge-sun');
const paste=sun.packed.split(']').map(set=>{
  const [name,,item,ability,moves,nature,evs]=set.split('|');
  const points=evs.split(',').map((v,i)=>v && v+' '+['HP','Atk','Def','SpA','SpD','Spe'][i]).filter(Boolean).join(' / ');
  return [name+' @ '+item,'Ability: '+ability,'Level: 50','EVs: '+points,nature+' Nature',
    ...moves.split(',').map(m=>'- '+m)].join('\n');
}).join('\n\n');
let browser;
try{
  await Promise.race([once(server.stdout,'data'),once(server,'exit').then(()=>{throw Error('local server failed');})]);
  browser=await chromium.launch({headless:true,channel:process.env.SMOKE_BROWSER || undefined});
  const context=await browser.newContext();
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url+'/credits.html');
  const saved=await page.evaluate(async()=>{
    await navigator.serviceWorker.register('/sw.js');
    const reg=await navigator.serviceWorker.ready;
    if(!navigator.serviceWorker.controller)await new Promise(resolve=>navigator.serviceWorker.addEventListener('controllerchange',resolve,{once:true}));
    let size=0;
    return new Promise((resolve,reject)=>{
      const t=setTimeout(()=>reject(Error('download timed out')),120000);
      navigator.serviceWorker.addEventListener('message',({data})=>{
        if(data.type==='download-progress')size=data.loaded;
        if(data.type==='download-error')reject(Error(data.error));
        if(data.type==='download-complete'){clearTimeout(t);resolve(size);}
      });
      reg.active.postMessage({type:'download'});
    });
  });
  assert.equal(saved,JSON.parse(readFileSync(new URL('../dist/offline-manifest.json',import.meta.url))).totalBytes);
  await context.setOffline(true);
  // With no local server left, the worker must fetch all its dependencies
  // from the packed install. This includes the model and both WASM modules.
  server.kill();
  await page.reload();
  const games=[];
  for(const informationMode of ['bo3','bo1']){
    const result=await page.evaluate(({paste,informationMode,format})=>new Promise((resolve,reject)=>{
      const w=new Worker('/champions.worker.js',{type:'module'});
      const t=setTimeout(()=>{w.terminate();reject(Error('no terminal record'));},90000);
      let turns=0,sheets=0,replacements=0;
      w.onerror=e=>reject(Error(e.message));
      w.onmessage=({data:m})=>{
        if(m.type==='ready')w.postMessage({type:'start',options:{format,teamPaste:paste,seed:[19,71,11,731],informationMode}});
        if(m.type==='update')sheets+=m.lines.filter(l=>l.startsWith('|showteam|')).length;
        if(m.type==='error')reject(Error(m.message));
        if(m.type==='request'){
          turns=Math.max(turns,m.view.turn);
          replacements+=Number(!!m.view.request.forceSwitch);
          w.postMessage({type:'choose',side:'p1',token:m.token,choice:m.view.request.teamPreview?'team 1234':'default'});
        }
        if(m.type==='record'){
          clearTimeout(t);
          w.terminate();
          resolve({turns,sheets,replacements,model:m.record.opponent,choices:m.record.choices.filter(([s])=>s==='p2').length});
        }
      };
    }),{paste,informationMode,format:sun.format});
    assert.equal(result.model,'openvgc-0.3.1-policy');
    assert.equal(result.sheets,informationMode==='bo3'?2:0);
    assert.ok(result.choices>2 && result.turns>=2);
    games.push({informationMode,...result});
  }
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({saved,games}));
}finally{
  if(!server.killed)server.kill();
  await browser?.close();
}
