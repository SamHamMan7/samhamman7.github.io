// Static-site Champions VGC worker: runs the pinned simulator and the Discharge
// openVGCengine policy entirely in the browser. Same message protocol as
// champions.remote.worker.js, so the battle UI is unchanged.
import * as sim from './ps-sim.js';
import {enumerateChampionsActions} from '../ai/champions-actions.mjs';
import {chooseChampionsLookahead} from '../ai/champions-lookahead.mjs';
import {createChampionsPublic,observeChampionsPublic} from '../ai/champions-public.mjs';
import {createNeuralTracker,observeNeuralTracker} from '../ai/champions-neural.mjs';
import {chooseArenaRollout} from '../../scripts/lib/vgc-arena-rollout.mjs';
import {chooseArenaPreview} from '../../scripts/lib/vgc-arena-preview.mjs';
import {chooseArenaReplacement} from '../../scripts/lib/vgc-arena-phase.mjs';
import {ARENA_PROFILES} from '../../scripts/lib/vgc-arena-agent.mjs';
import {createChampionsBrowserTeamPool,createChampionsAITeamPool} from '../../scripts/lib/champions-ai-teams.mjs';
import {practiceTeams} from '../../scripts/lib/champions-team-variety.mjs';
import samples from '../data/champions-practice-teams.json' with {type:'json'};

const FORMAT='gen9championsvgc2026regmd',dex=sim.Dex.mod('champions'),aiTeams=createChampionsBrowserTeamPool(sim,FORMAT);
// Review and puzzle scoring still need a counterfactual payoff table. They
// never select practice moves. Only actual battles load the neural weights.
const STABLE=ARENA_PROFILES['discharge-v2'];
// Sparring variety: sample among moves the search rates close to its best
// (within 0.09 on its -1..1 scale) instead of nearly always the top one, so
// the same position is not always answered the same way. Search is unchanged.
const DISCHARGE={...STABLE,settings:{...STABLE.settings,mixWindow:.09,mixTemperature:.045}};
// Practice rotates intact M-D teams. Keep the damage calculator's seeded pool independent.
const opponents=createChampionsAITeamPool(sim,practiceTeams(sim,FORMAT,samples),FORMAT);
function nextTeam(seed,rotation){
 let team=opponents.select(seed);const n=opponents.entries.length;
 if(rotation&&Number.isInteger(rotation.game)&&rotation.game>=0&&Number.isInteger(rotation.seed)){
  let s=(rotation.seed^Math.imul(Math.floor(rotation.game/n)+1,2654435761))>>>0;const r=()=>{s=(s+0x6d2b79f5)>>>0;let t=s;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};
  const order=opponents.entries.map((_,i)=>i);for(let i=n-1;i>0;i--){const j=Math.floor(r()*(i+1));[order[i],order[j]]=[order[j],order[i]];}
  team=opponents.entries[order[rotation.game%n]];
 }
 return team;
}
export function validateChampionsTeam(paste){
 try{
  if(typeof paste!=='string'||!paste.trim())return {errors:['Select a Champions team first.'],notes:[],team:null};
  const team=sim.Teams.import(paste);if(!team?.length)return {errors:['Could not import the selected team.'],notes:[],team:null};
  const errors=sim.TeamValidator.get(FORMAT).validateTeam(team)||[];if(team.length!==6)errors.push('Champions M-D practice requires a full team of six.');
  return {errors,notes:[],team:errors.length?null:team};
 }catch(error){return {errors:[error.message],notes:[],team:null};}
}
const randomSeed=()=>Array.from(crypto.getRandomValues(new Uint16Array(4)));
class Session{
 constructor({teamPaste,opponentTeamPaste='',seed,difficulty='Very Strong',informationMode='bo3',rotation=null,skill=null,look=0,watch=false}){
  if(!['bo1','bo3'].includes(informationMode))throw Error('Invalid Champions information mode');
  Object.assign(this,{teamPaste,opponentTeamPaste,seed:seed||randomSeed(),difficulty,informationMode,rotation,skill,look,watch,turn:0,ended:false,request:null,token:0,pending:null,closed:false,log:[],recorded:false});
  let s=this.seed.reduce((a,w)=>Math.imul(a^w,16777619)>>>0,2166136261);this.random=()=>{s=(s+0x6d2b79f5)>>>0;let t=s;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};
 }
 async start(){
  // Watching: the bot plays both sides with its own teams.
  let packed;if(this.watch)packed=nextTeam(this.seed.map(x=>(x*31+7)%65536)).packed;else{const v=validateChampionsTeam(this.teamPaste);if(v.errors.length)throw Error(v.errors.join('\n'));packed=sim.Teams.pack(v.team);}this.packed=packed;
  // The player may pick the team Discharge plays (a sample or their own); it is played as given.
  if(this.opponentTeamPaste){const o=validateChampionsTeam(this.opponentTeamPaste);if(o.errors.length)throw Error('Opponent team: '+o.errors.join('\n'));this.aiTeam={id:'chosen',packed:sim.Teams.pack(o.team)};}
  else this.aiTeam=nextTeam(this.seed,this.rotation);
  this.stream=new sim.BattleStream();this.streams=sim.getPlayerStreams(this.stream);
  void this.consumeP1();void this.consumeP2();
  for(const c of ['omniscient','spectator','p3','p4'])void(async()=>{try{for await(const _ of this.streams[c]){}}catch{}})();
  await this.streams.omniscient.write(`>start ${JSON.stringify({formatid:FORMAT,seed:this.seed})}`);
  await this.streams.omniscient.write(`>player p1 ${JSON.stringify({name:this.watch?'Discharge 1':'You',team:packed})}`);
  await this.streams.omniscient.write(`>player p2 ${JSON.stringify({name:this.watch?'Discharge 2':'Discharge',team:this.aiTeam.packed})}`);
  if(this.informationMode==='bo3')await this.streams.omniscient.write('>show-openteamsheets');
 }
 async consumeP1(){
  try{const bot=this.watch?await this.bot('p1'):null;for await(const chunk of this.streams.p1){if(this.closed)return;let seen=false;const lines=[];
   for(const line of chunk.split('\n')){if(!line)continue;if(line.startsWith('|request|')){this.request=JSON.parse(line.slice(9));seen=true;continue;}lines.push(line);
    const t=line.match(/^\|turn\|(\d+)$/);if(t)this.turn=+t[1];if(line.startsWith('|win|')||line==='|tie')this.ended=true;if(line.startsWith('|error|'))postMessage({type:'error',message:line.slice(7)});}
   if(lines.length)postMessage({type:'update',side:'p1',view:{turn:this.turn,ended:this.ended,request:this.request},lines});
   // After the game only: everything needed to replay it for the review page.
   if(this.ended&&!this.recorded){this.recorded=true;postMessage({type:'record',record:{v:1,format:FORMAT,seed:this.seed,p1:this.packed,p2:this.aiTeam.packed,informationMode:this.informationMode,difficulty:this.difficulty,...(this.skill?{skill:this.skill}:{}),opponent:'openvgc-0.3.1-policy',choices:this.log}});}
   if(bot){await bot(chunk);continue;}
   if(seen&&!this.ended){this.pending=++this.token;postMessage({type:'request',side:'p1',token:this.pending,view:{turn:this.turn,ended:false,request:this.request,format:FORMAT}});}
  }}catch(e){if(!this.closed)postMessage({type:'error',message:e.message});}
 }
 /** One seat of the bot: give it each chunk of its stream and it answers. */
 async bot(side){
   const {practicePlayer}=await import(new URL('./openvgc/practice.js',import.meta.url).href);
   const player=await practicePlayer({baseStats:s=>dex.species.get(s).baseStats,rng:this.random,skill:this.skill,dex,side,look:this.look,battle:()=>this.stream.battle,legalFor:enumerateChampionsActions,open:this.informationMode==='bo3'});
   const open=this.informationMode==='bo3', sheets=new Set();
   let request=null, submitted=-1, retries=0;
   return async chunk=>{
    if(this.closed||this.ended)return;
    player.receive(chunk);
    for(const line of chunk.split('\n')){
     if(line.startsWith('|request|'))request=JSON.parse(line.slice(9));
     if(line.startsWith('|showteam|'))sheets.add(line.split('|')[2]);
     if(line.startsWith('|turn|'))retries=0;
     if(line.startsWith('|error|')){
      // A hidden trap or disable updates our own request. Discard only the
      // refused attempt. Wait for the replacement mask before asking again.
      if(!line.startsWith('|error|[Unavailable choice]')||submitted<0||++retries>8)
       throw Error('Champions practice choice failed: '+line.slice(7));
      this.log.splice(submitted,1);
      submitted=-1;
      request=null;
     }
     if(line.startsWith('|win|')||line==='|tie')return;
    }
    if(!request||request.wait)return;
    // Showdown can deliver the public OTS messages *after* the preview request.
    if(request.teamPreview&&open&&(!sheets.has('p1')||!sheets.has('p2')))return;
    // When it plays both sides they think one after the other: the network takes one caller at a time.
    const mine=request,before=this.thinking;let free;this.thinking=new Promise(r=>{free=r;});await before;
    let command;try{command=await player.choose(mine,enumerateChampionsActions(mine),open);}finally{free();}
    if(this.closed||this.ended)return;
    request=null;
    submitted=this.log.push([side,command])-1;
    await this.streams[side].write(command);
    await this.release();
   };
 }
 async consumeP2(){
  try{const play=await this.bot('p2');for await(const chunk of this.streams.p2){if(this.closed||this.ended)return;await play(chunk);}
  }catch(e){if(!this.closed&&!this.ended)postMessage({type:'error',message:'Could not run Discharge. '+e.message});}
 }
 async choose({side,token,choice}){if(side!=='p1'||this.closed||this.pending!==token)return;if(typeof choice!=='string'||choice.length>250||/[\r\n|>]/.test(choice))throw Error('Invalid battle command');
  // The timer ran out: the first four, or the first moves it can make. Written out, so the review can read it.
  if(choice==='default'&&this.request){const all=this.request.teamPreview?[]:enumerateChampionsActions(this.request).map(j=>j.command);choice=this.request.teamPreview?'team 1234':all.find(c=>!/switch/.test(c))||all[0]||choice;}
  this.held={token,choice};if(!this.botOwes())await this.release();}
 // Your choice stays here, unseen by the bot, until the bot has made its own. Until then it can be taken back.
 botOwes(){const side=this.stream?.battle?.sides?.[1];return !!side?.activeRequest&&!side.activeRequest.wait&&!side.isChoiceDone();}
 async release(){if(!this.held||this.closed||this.ended||this.held.token!==this.pending||this.botOwes())return;const {choice}=this.held;this.held=null;this.pending=null;postMessage({type:'sent'});this.log.push(['p1',choice]);await this.streams.p1.write(choice);}
 undo(token){if(this.held?.token===token)this.held=null;}
 async forfeit(){if(this.streams&&!this.closed)this.log.push(['end','forcewin p2']);if(this.streams&&!this.closed)await this.streams.omniscient.write('>forcewin p2');}
 async close(){if(this.closed)return;this.closed=true;if(this.streams)await this.streams.omniscient.writeEnd();}
}

// ---- Game review -----------------------------------------------------------------
// Replays a finished game from its record and, at each of the player's decisions, asks
// Discharge what it would have played in the player's seat (using only what the player
// could see). Runs after the game, never during it.
const signedToChance=v=>Math.round(Math.max(0,Math.min(1,(v+1)/2))*1000)/10;
const canon=c=>String(c).toLowerCase().replace(/\+/g,'').replace(/\s+/g,' ').replace(/\s*,\s*/g,', ').trim();
function matchLegal(choice,legal,request){
 const want=canon(choice);let hit=legal.find(j=>canon(j.command)===want);if(hit)return hit;
 // The client may name a move or leave out a target the search writes down.
 const parts=want.split(', ').map((part,slot)=>{const w=part.split(' ');if(w[0]!=='move')return part;const mega=w.includes('mega');let rest=w.slice(1).filter(x=>x!=='mega');let target='';if(rest.length>1&&/^-?[12]$/.test(rest[rest.length-1]))target=rest.pop();let id=rest.join('');
  if(!/^\d+$/.test(id)){const moves=request.active?.[slot]?.moves||[];const k=moves.findIndex(m=>m.id===id.replace(/[^a-z0-9]/g,''));if(k>=0)id=String(k+1);}
  return {id,target,mega};});
 const same=(j)=>{const js=canon(j.command).split(', ');if(js.length!==parts.length)return false;return js.every((part,i)=>{const p=parts[i];if(typeof p==='string')return part===p||(p==='default'||p==='pass');const w=part.split(' ');if(w[0]!=='move'||w[1]!==p.id||w.includes('mega')!==p.mega)return false;const t=w.slice(2).find(x=>/^-?[12]$/.test(x))||'';return !p.target||!t||t===p.target;});};
 return legal.find(same)||null;
}
const neural=async()=>{const at=f=>new URL('./openvgc/'+f,import.meta.url).href,[p,a]=await Promise.all([import(at('practice.js')),import(at('analysis.js'))]);return {models:await p.sharedModels(),Analyst:a.Analyst};};
const channelLines=log=>{const out=[];for(let i=0;i<log.length;i++){const l=log[i];if(l.startsWith('|split|')){const line=log[i+(l==='|split|p1'?1:2)];i+=2;if(line)out.push(line);}else out.push(l);}return out;};
class Review{
 constructor(record){this.record=record;this.steps=0;this.stopped=false;this.active={};this.fresh=[];this.turn=0;
  let s=record.seed.reduce((a,w)=>Math.imul(a^w,16777619)>>>0,40503);this.random=()=>{s=(s+0x6d2b79f5)>>>0;let t=s;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};
  this.queue={p1:[],p2:[]};this.forfeit=false;for(const [side,choice] of record.choices){if(side==='end')this.forfeit=true;else this.queue[side].push(choice);}
  this.total=this.queue.p1.length;this.tracker=createNeuralTracker('p1',dex,sim.Teams);this.tracker.state.formatId=record.format;
 }
 name(ident){return String(ident||'').replace(/^p\d[a-d]?: /,'');}
 seat(side,target,slot){ // target as written in a command by `side`
  const foe=side==='p1'?'p2':'p1',t=+target;if(!t)return '';const key=t>0?foe+'ab'[t-1]:side+'ab'[-t-1];return this.active[key]||(t>0?'foe '+t:'ally');}
 labelOwn(command,request){
  if(command.startsWith('team '))return command.slice(5).split('').map(n=>request.side.pokemon[n-1]?.details.split(',')[0]).join(', ');
  return canon(command).split(', ').map((part,slot)=>{const w=part.split(' '),who=request.side.pokemon[slot]?.details.split(',')[0]||'Your Pokémon';
   if(w[0]==='pass')return null;if(w[0]==='switch')return `${who} switches to ${request.side.pokemon[w[1]-1]?.details.split(',')[0]}`;
   if(w[0]==='move'){const move=request.active?.[slot]?.moves?.[w[1]-1],t=w.slice(2).find(x=>/^-?[12]$/.test(x));return `${who}${w.includes('mega')?' (Mega)':''}: ${move?.move||'move '+w[1]}${t?' into '+this.seat('p1',t,slot):''}`;}
   return part;}).filter(Boolean).join(' + ');
 }
 labelFoe(joint){
  return (joint.actions||[]).map((a,slot)=>{const who=this.active['p2'+'ab'[a.slot??slot]]||'Foe';
   if(a.type==='pass')return null;if(a.type==='switch')return `${who} switches${a.species||a.name?' to '+(a.species||a.name):''}`;
   const id=a.move?.id||a.moveId||a.id,move=id?dex.moves.get(id).name:'a move';return `${who}${a.mega?' (Mega)':''}: ${move}${a.target?' into '+this.seat('p2',a.target,slot):''}`;}).filter(Boolean).join(' + ')||joint.command;
 }
 observe(line){
  const p=line.split('|');
  if(['switch','drag','replace'].includes(p[1])){const m=/^(p[12][ab]): (.*)$/.exec(p[2]);if(m)this.active[m[1]]=p[3].split(',')[0];}
  if(p[1]==='detailschange'){const m=/^(p[12][ab]): /.exec(p[2]);if(m)this.active[m[1]]=p[3].split(',')[0];}
  if(p[1]==='turn')this.turn=+p[2];
 }
 async analyse(request,choice){
  const legal=enumerateChampionsActions(request),mine=matchLegal(choice,legal,request),step={n:++this.steps,of:this.total,turn:this.turn,board:{yours:[this.active.p1a,this.active.p1b].filter(Boolean),theirs:[this.active.p2a,this.active.p2b].filter(Boolean)},yours:{command:choice,label:mine?this.labelOwn(mine.command,request):choice}};
  try{
   if(request.teamPreview){step.kind='preview';const r=await chooseArenaPreview(this.tracker,request,{random:this.random,settings:DISCHARGE.previewSearch});step.bot={command:r.chosen.command,label:this.labelOwn(r.chosen.command,request)};
    const lead=c=>c.replace('team ','').slice(0,2).split('').sort().join(''),back=c=>c.replace('team ','').slice(2).split('').sort().join('');step.same=lead(canon(choice))===lead(r.chosen.command)&&back(canon(choice))===back(r.chosen.command);step.sameFour=canon(choice).replace('team ','').split('').sort().join('')===r.chosen.command.replace('team ','').split('').sort().join('');}
   else if(request.forceSwitch?.some(Boolean)){step.kind='replace';const r=await chooseArenaReplacement(this.tracker,request,{random:this.random});step.bot={command:r.chosen.command,label:this.labelOwn(r.chosen.command,request)};step.same=!!mine&&mine.command===r.chosen.command;
    if(r.policy)step.rows=r.policy.map(x=>({command:x.command,label:this.labelOwn(x.command,request),share:Math.round(x.probability*1000)/10})).sort((a,b)=>b.share-a.share).slice(0,4);}
   else{step.kind='move';
    const r=await chooseArenaRollout(this.tracker,request,{random:this.random,settings:{...DISCHARGE.settings,timeMs:12000,trace:true,...(mine?{inspectRows:[mine.command]}:{})}}),t=r.diagnostics.searchTrace,values=t.weightedValues||t.rows.map((_,i)=>t.payoffs[i].reduce((s,x,j)=>s+x*t.equilibriumColumns[j],0)),replies=r.diagnostics.responseProbabilities||t.equilibriumColumns;
    const share=new Map(r.policy.map(x=>[x.command,x.probability]));
    const rows=t.rows.map((command,i)=>({command,label:this.labelOwn(command,request),share:Math.round((share.get(command)||0)*1000)/10,chance:signedToChance(values[i]),i}));
    const best=rows.reduce((a,b)=>b.chance>a.chance?b:a),you=mine?rows.find(x=>x.command===mine.command):null;
    const order=replies.map((p,j)=>[p,j]).sort((a,b)=>b[0]-a[0]).filter(x=>x[0]>.02).slice(0,3),foes=order.map(([p,j])=>({label:this.labelFoe({command:t.columns[j],actions:t.columnActions?.[j]}),share:Math.round(p*1000)/10,j}));
    step.bot={command:best.command,label:best.label,chance:best.chance};step.same=!!you&&you.command===best.command;if(you){step.yours.chance=you.chance;step.loss=Math.round((best.chance-you.chance)*10)/10;}
    const shown=[...rows].sort((a,b)=>b.chance-a.chance).slice(0,4);if(you&&!shown.includes(you))shown.push(you);
    step.rows=shown.map(x=>({label:x.label,share:x.share,chance:x.chance,you:x===you,grid:foes.map(f=>signedToChance(t.payoffs[x.i][f.j]))}));step.replies=foes.map(f=>({label:f.label,share:f.share}));
    step.ms=Math.round(r.diagnostics.totalMs);this.lastReplies=replies.map((p,j)=>({p,command:t.columns[j]}));}
  }catch(e){step.kind=step.kind||'move';step.error=e.message;step.midTurn=/Interrupted turn/.test(e.message);}
  return step;
 }
 // ---- the same analysis with the practice network (openvgc/analysis.js) ----
 label(side,command,request){
  if(!command)return '';if(command.startsWith('team '))return command.slice(5).replace(/\D/g,'').slice(0,4).split('').map(n=>request.side.pokemon[n-1]?.details.split(',')[0]).join(', ');
  const force=request.forceSwitch;
  return canon(command).split(', ').map((part,slot)=>{const w=part.split(' '),who=request.side.pokemon[slot]?.details.split(',')[0]||'Pokémon';
   if(w[0]==='switch'){const to=request.side.pokemon[w[1]-1]?.details.split(',')[0];return force?`${to} comes in`:`${who} switches to ${to}`;}
   if(w[0]!=='move')return null;const move=request.active?.[slot]?.moves?.[w[1]-1],t=w.slice(2).find(x=>/^-?[12]$/.test(x));
   return `${who}${w.includes('mega')?' (Mega)':''}: ${move?.move||'move '+w[1]}${t?' into '+this.seat(side,t,slot):''}`;}).filter(Boolean).join(' + ')||'Nothing to choose';
 }
 async judge(analyst,choice,reply=''){
  const request=analyst.request('p1'),started=performance.now(),pct=v=>Math.round(v*1000)/10,step={n:++this.steps,of:this.total,turn:this.turn,net:true,board:{yours:[this.active.p1a,this.active.p1b].filter(Boolean),theirs:[this.active.p2a,this.active.p2b].filter(Boolean)}};
  if(request.teamPreview){
   const four=canon(choice).replace('team ','').replace(/\D/g,'').slice(0,4).split('').map(n=>n-1),key=f=>[...f.slice(0,2)].sort().join('')+'|'+[...f.slice(2)].sort().join(''),all=await analyst.preview('p1'),you=all.find(x=>key(x.four)===key(four)),name=i=>request.side.pokemon[i]?.details.split(',')[0],label=f=>f.map(name).join(', '),best=all[0];
   Object.assign(step,{kind:'preview',yours:{command:choice,label:label(four)},bot:{command:'team '+best.four.map(i=>i+1).join(''),label:label(best.four),chance:pct(best.win)},same:key(best.four)===key(four),sameFour:[...best.four].sort().join()===[...four].sort().join()});
   if(you){step.yours.chance=pct(you.win);step.loss=Math.max(0,Math.round((step.bot.chance-step.yours.chance)*10)/10);}
   const shown=all.slice(0,5);if(you&&!shown.includes(you))shown.push(you);step.rows=shown.map(x=>({label:label(x.four),chance:pct(x.win),you:x===you}));
   step.ms=Math.round(performance.now()-started);return step;
  }
  const legal=enumerateChampionsActions(request),mine=matchLegal(choice,legal,request),r=await analyst.decide(mine?.command??null),tell=c=>this.label('p1',c,request),best=r.rows[0],you=r.rows.find(x=>x.command===mine?.command);
  step.kind=request.forceSwitch?.some(Boolean)?'replace':'move';step.chance=pct(r.win);step.yours={command:choice,label:mine?tell(mine.command):choice};if(!best)throw Error('No option could be played out');
  step.bot={command:best.command,label:tell(best.command),chance:pct(best.win)};step.same=!!you&&best.win-you.win<.0005;
  if(you){step.yours.chance=pct(you.win);step.loss=Math.max(0,Math.round((step.bot.chance-step.yours.chance)*10)/10);}
  const shown=r.rows.slice(0,5);if(you&&!shown.includes(you))shown.push(you);const foes=r.replies.slice(0,4);
  step.rows=shown.map(x=>({label:tell(x.command),share:pct(x.p),chance:pct(x.win),you:x===you,grid:foes.map((_,j)=>x.grid[j]===null?null:pct(x.grid[j]))}));
  step.replies=foes.map(f=>({label:this.label('p2',f.command,r.foeRequest),share:pct(f.p),command:f.command}));
  // The same chances, one Pokémon at a time.
  const each=(side,rows,req)=>[0,1].map(slot=>{const by=new Map();for(const x of rows){const part=canon(x.command).split(', ')[slot];if(!part||part==='pass')continue;const [name,...rest]=this.label(side,Array.from({length:2},(_,i)=>i===slot?part:'pass').join(', '),req).split(': ');const what=rest.length?rest.join(': '):name.replace(/^.* switches to /,'Switch to ');by.set(what,(by.get(what)||0)+x.p);}
   return by.size?{name:req.side.pokemon[slot]?.details.split(',')[0],moves:[...by].sort((a,b)=>b[1]-a[1]).filter((x,i)=>!i||x[1]>=.005).slice(0,6).map(([what,p])=>[what,pct(p)])}:null;}).filter(Boolean);
  if(step.kind==='move'){step.yourMons=each('p1',r.policy,request);if(r.foeRequest)step.foeMons=each('p2',r.foePolicy,r.foeRequest);}
  // What the opponent did pick, and how likely the network had it.
  if(r.foeRequest&&reply){const hit=matchLegal(reply,enumerateChampionsActions(r.foeRequest),r.foeRequest)?.command??reply;step.reply={label:this.label('p2',hit,r.foeRequest),share:pct(r.foePolicy.find(x=>x.command===hit)?.p??0),listed:foes.findIndex(f=>f.command===hit)};}
  // With average luck, this is what the two choices would have led to. The review compares it with what came of them.
  if(mine&&(!r.foeRequest||reply)){const even=await analyst.even(mine.command,r.foeRequest?matchLegal(reply,enumerateChampionsActions(r.foeRequest),r.foeRequest)?.command??reply:'');if(even!==null)step.even=pct(even);}
  step.ms=Math.round(performance.now()-started);return step;
 }
 async runNeural(){
  const {models,Analyst}=await neural(),r=this.record,analyst=new Analyst({sim,dex,models,legal:enumerateChampionsActions,record:r}),first=channelLines(analyst.battle.log),done=(winner,forfeit)=>{postMessage({type:'review-done',lines:this.fresh.splice(0),winner,forfeit});this.stopped=true;};
  const take=lines=>{for(const line of lines){if(!line||line.startsWith('|request|'))continue;this.observe(line);this.fresh.push(line);}};take(first);
  // A choice the simulator refused at the time is in the record too; the next one is what was played.
  const play=side=>{while(this.queue[side].length)if(analyst.choose(side,this.queue[side].shift()))return true;return false;};
  while(!analyst.battle.ended&&!this.stopped){
   const mine=analyst.request('p1'),theirs=analyst.request('p2');if(!mine&&!theirs)break;
   if(mine&&!this.queue.p1.length)return done(this.forfeit?'Discharge':'',this.forfeit);
   if(mine){const legal=mine.teamPreview?null:enumerateChampionsActions(mine);let choice=this.queue.p1[0];if(legal)choice=this.queue.p1.find(c=>matchLegal(c,legal,mine))??choice;
    const lines=this.fresh.splice(0);let step;try{step=await this.judge(analyst,choice,theirs?this.queue.p2[0]:'');}catch(e){step={n:this.steps,of:this.total,turn:this.turn,net:true,kind:mine.forceSwitch?'replace':'move',yours:{command:choice,label:choice},error:e.message};}
    if(this.stopped)return;postMessage({type:'review-step',step:{...step,lines}});}
   if(theirs&&!play('p2')||mine&&!play('p1')){take(analyst.sync());return done(this.forfeit?'Discharge':'',this.forfeit);}
   take(analyst.sync());
  }
  if(!this.stopped)done(analyst.battle.winner||'',false);
 }
 async run(){
  const r=this.record;
  if(r.format===FORMAT)try{return await this.runNeural();}catch(e){if(this.stopped)return;if(this.steps){postMessage({type:'review-error',message:e.message});return;}console.warn('Review without the network: '+e.message);this.fresh=[];this.active={};this.turn=0;for(const side of ['p1','p2'])this.queue[side]=r.choices.filter(c=>c[0]===side).map(c=>c[1]);}
  this.streams=sim.getPlayerStreams(new sim.BattleStream());
  for(const c of ['omniscient','spectator','p3','p4'])void(async()=>{try{for await(const _ of this.streams[c]){}}catch{}})();
  const feed=async side=>{try{for await(const chunk of this.streams[side]){if(this.stopped)return;if(side==='p1')observeNeuralTracker(this.tracker,chunk);let request=null,retry=false;
    for(const line of chunk.split('\n')){if(!line)continue;if(line.startsWith('|request|')){request=JSON.parse(line.slice(9));continue;}if(line.startsWith('|error|'))retry=true;
     if(side==='p1'){this.observe(line);this.fresh.push(line);if(line.startsWith('|win|')||line==='|tie'){postMessage({type:'review-done',lines:this.fresh.splice(0),winner:line.startsWith('|win|')?line.slice(5):''});this.stopped=true;}}}
    if(this.stopped)return;
    if(request&&!request.wait||retry){const choice=this.queue[side].shift();
     if(choice===undefined){if(side==='p1'){postMessage({type:'review-done',lines:this.fresh.splice(0),winner:this.forfeit?'Discharge':'',forfeit:this.forfeit});this.stopped=true;}continue;}
     if(side==='p1'&&request&&!retry){const lines=this.fresh.splice(0),step=await this.analyse(request,choice);if(this.stopped)return;postMessage({type:'review-step',step:{...step,lines}});}
     await this.streams[side].write(choice);}
   }}catch(e){if(!this.stopped)postMessage({type:'review-error',message:e.message});}};
  void feed('p1');void feed('p2');
  await this.streams.omniscient.write(`>start ${JSON.stringify({formatid:r.format,seed:r.seed})}`);
  await this.streams.omniscient.write(`>player p1 ${JSON.stringify({name:'You',team:r.p1})}`);
  await this.streams.omniscient.write(`>player p2 ${JSON.stringify({name:'Discharge',team:r.p2})}`);
  if(r.informationMode==='bo3')await this.streams.omniscient.write('>show-openteamsheets');
 }
 stop(){this.stopped=true;try{void this.streams?.omniscient.writeEnd();}catch{}}
}
function validRecord(r){return r&&r.v===1&&[FORMAT,'gen9championsvgc2026regmc'].includes(r.format)&&Array.isArray(r.seed)&&r.seed.length===4&&r.seed.every(Number.isInteger)&&typeof r.p1==='string'&&typeof r.p2==='string'&&r.p1.length<6000&&r.p2.length<6000&&['bo1','bo3'].includes(r.informationMode)&&Array.isArray(r.choices)&&r.choices.length<=400&&r.choices.every(c=>Array.isArray(c)&&['p1','p2','end'].includes(c[0])&&typeof c[1]==='string'&&c[1].length<=250&&!/[\r\n|>]/.test(c[1]));}
let review=null;

// ---- Damage calc game ---------------------------------------------------------------
// Builds a real battle from two pool teams, leads one attacker into one defender (entry
// abilities such as Intimidate, weather and terrain apply as in a real game), then asks
// the simulator for all 16 damage rolls of one move. Answers come from Showdown itself.
const STATS=['hp','atk','def','spa','spd','spe'];
function calcRandom(seed){let s=seed>>>0||1;return ()=>{s=(s+0x6d2b79f5)>>>0;let t=s;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
function monInfo(m){const set=m.set,boosts=Object.fromEntries(Object.entries(m.boosts).filter(([,v])=>v));
 return {species:m.species.name,sprite:m.species.spriteid,item:m.getItem().name||'',ability:m.getAbility().name,nature:set.nature||'',level:m.level,types:m.getTypes(),
  stats:{hp:m.maxhp,...Object.fromEntries(STATS.slice(1).map(k=>[k,m.storedStats[k]]))},points:set.evs,boosts,status:m.status||'',hp:m.hp,maxhp:m.maxhp,mega:!!m.species.isMega};}
function damageQuestion(seed,{allowCrit=true}={}){
 const random=calcRandom(seed),pick=xs=>xs[Math.floor(random()*xs.length)],n=aiTeams.entries.length;
 for(let attempt=0;attempt<40;attempt++){
  const a=aiTeams.entries[Math.floor(random()*n)],d=aiTeams.entries[Math.floor(random()*n)];
  const ai=1+Math.floor(random()*6),di=1+Math.floor(random()*6),order=x=>[x,...[1,2,3,4,5,6].filter(y=>y!==x)].slice(0,4).join('');
  let b;try{b=new sim.Battle({formatid:FORMAT,seed:[1+Math.floor(random()*60000),2,3,4]});b.setPlayer('p1',{name:'Attacker',team:a.packed});b.setPlayer('p2',{name:'Defender',team:d.packed});
   b.choose('p1','team '+order(ai));b.choose('p2','team '+order(di));}catch{continue;}
  const atk=b.p1.active[0],def=b.p2.active[0];if(!atk||!def||atk.fainted||def.fainted)continue;
  const moves=atk.moveSlots.map(x=>b.dex.moves.get(x.id)).filter(m=>m.category!=='Status'&&!m.damageCallback&&!m.ohko&&!m.damage&&m.basePower>0&&!m.multihit&&!m.selfdestruct&&!['allySide','ally','adjacentAlly','adjacentAllyOrSelf','self'].includes(m.target));
  if(!moves.length||atk.getAbility().id==='parentalbond')continue;
  const mega=atk.canMegaEvo&&random()<.5;
  if(mega){try{b.actions.runMegaEvo(atk);}catch{}}
  const move=pick(moves),crit=allowCrit&&random()<.12,spread=['allAdjacentFoes','allAdjacent'].includes(move.target)&&b.p2.active.filter(x=>x&&!x.fainted).length>1;
  // The same type/move-changing steps Showdown runs before damage (Weather Ball, -ate abilities, ...).
  const prepared=()=>{let am=b.dex.getActiveMove(move.id);b.setActiveMove(am,atk,def);b.singleEvent('ModifyType',am,null,atk,def,am,am);b.singleEvent('ModifyMove',am,null,atk,def,am,am);
   am=b.runEvent('ModifyType',atk,def,am,am);am=b.runEvent('ModifyMove',atk,def,am,am);am.willCrit=crit;if(spread)am.spreadHit=true;return am;};
  const real=b.random.bind(b);let roll=0;const rolls=[];
  try{
   b.random=(m,n)=>m===16&&n===undefined?roll:real(m,n);
   for(roll=0;roll<16;roll++){const am=prepared();const dmg=b.actions.getDamage(atk,def,am,true);if(typeof dmg!=='number'){rolls.length=0;break;}rolls.push(dmg);}
  }catch{rolls.length=0;}finally{b.random=real;}
  if(rolls.length!==16||rolls[15]<=0)continue;
  // Public battle log so the page can draw the position in the Showdown battle screen.
  const log=[];for(let i=0;i<b.log.length;i++){const l=b.log[i];if(l.startsWith('|split|')){i++;continue;}if(!l.startsWith('|t:|'))log.push(l);}
  rolls.sort((x,y)=>x-y);let am;b.random=(m,n)=>m===16&&n===undefined?0:real(m,n);try{am=prepared();}finally{b.random=real;b.clearActiveMove?.(true);}const eff=def.runEffectiveness(am),immune=!def.runImmunity(am);
  const hp=def.hp,ko=rolls.filter(x=>x>=hp).length;
  return {id:seed,attacker:monInfo(atk),defender:monInfo(def),move:{name:move.name,type:am.type,category:am.category,basePower:am.basePower,spread},crit,
   field:{weather:b.field.weather?b.dex.conditions.get(b.field.weather).name:'',terrain:b.field.terrain?b.dex.conditions.get(b.field.terrain).name:'',
    attackerSide:Object.keys(b.p1.sideConditions).map(k=>b.dex.conditions.get(k).name),defenderSide:Object.keys(b.p2.sideConditions).map(k=>b.dex.conditions.get(k).name),
    partner:{attacker:b.p1.active[1]?.species.name||'',defender:b.p2.active[1]?.species.name||''}},
   effectiveness:immune?0:2**eff,log,attackerIdent:atk.toString(),defenderIdent:def.toString(),otherFoe:b.p2.active[1]&&!b.p2.active[1].fainted?b.p2.active[1].toString():'',rolls,hp,maxhp:def.maxhp,koRolls:ko,
   min:Math.round(rolls[0]/def.maxhp*1000)/10,max:Math.round(rolls[15]/def.maxhp*1000)/10};
 }
 throw Error('Could not build a damage question');
}

// ---- Puzzles: "what would you do?" ----------------------------------------------------
// Two pool teams play a few turns against each other with the quick bot (open team sheets),
// then the player takes p1's seat at an ordinary move turn. After the player locks in, the
// same Discharge search the review uses grades every option, and the turn is played out with
// the player's choice against a reply drawn from what Discharge expected the opponent to do.
function puzzleLabel(view,request,part,slot){const w=part.split(' ');
 if(w[0]==='pass')return 'Nothing';
 if(w[0]==='switch')return 'Switch to '+(request.side.pokemon[w[1]-1]?.details.split(',')[0]||w[1]);
 if(w[0]==='move'){const m=request.active?.[slot]?.moves?.[w[1]-1],t=w.slice(2).find(x=>/^-?[12]$/.test(x));return `${w.includes('mega')?'Mega + ':''}${m?.move||'move '+w[1]}${t?' → '+(+t<0?'ally ':'')+view.seat('p1',t,slot):''}`;}
 return part;}
function sheetOf(packed){try{return sim.Teams.unpack(packed).map(m=>({species:m.species||m.name,item:m.item?dex.items.get(m.item).name:'',ability:m.ability?dex.abilities.get(m.ability).name:'',moves:m.moves.map(x=>dex.moves.get(x).name)}));}catch{return [];}}
function buildPuzzle(random){
 return new Promise(resolve=>{
  const n=aiTeams.entries.length,A=aiTeams.entries[Math.floor(random()*n)],B=aiTeams.entries[Math.floor(random()*n)],target=2+Math.floor(random()*6);
   const ownPacked=A.id==='MC501'?sim.Teams.pack(sim.Teams.unpack(A.packed).map(set=>set.species==='Dragonite'?
    {...set,evs:{hp:2,spa:32,spe:32}}:set)):A.packed;
  const streams=sim.getPlayerStreams(new sim.BattleStream()),tracker=createNeuralTracker('p1',dex,sim.Teams),pub={p1:createChampionsPublic('p1',dex,sim.Teams),p2:createChampionsPublic('p2',dex,sim.Teams)};
  tracker.state.formatId=FORMAT;pub.p1.formatId=FORMAT;pub.p2.formatId=FORMAT;
   const view=Object.create(Review.prototype);Object.assign(view,{active:{},turn:0,steps:0,total:1,random,tracker,stopped:false});
   const st={lines:[],p2req:null,p1Pending:false,done:false,ended:false,fainted:new Set(),answer:null,answerReply:null,choices:[],after:[],onTurn:null};
  const stop=()=>{if(st.ended)return;st.ended=true;void streams.omniscient.writeEnd().catch(()=>{});};
  const give=v=>{if(st.done)return;st.done=true;if(!v)stop();resolve(v);};
   const quick=async(side,request)=>{
    if(request.teamPreview){
     const state=pub[side],complete=()=>['p1','p2'].every(s=>state.roster[s].length>=4&&state.roster[s].every(m=>m.sheet));
     // Preview requests can precede the queued OTS disclosure on this stream.
     const deadline=performance.now()+1000;
     while(!complete()&&performance.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
     if(!complete())throw Error('Puzzle preview did not receive both public team sheets');
     const settings={...DISCHARGE.previewSearch,matchupOnlyProposals:true,coverBrings:true,ownCandidates:15,opponentLeads:5,worlds:1,actions:2,maxExchanges:600,timeMs:10000,contextualMoves:false};
     return chooseArenaPreview({state:pub[side]},request,{random,settings}).chosen.command;
    }
    return (await chooseChampionsLookahead(enumerateChampionsActions(request),pub[side],dex,{request,temperature:.65,window:2.5,random})).chosen.command;
   };
    const writeP2=async(choice)=>{
     const r=st.p2req;st.p2req=null;if(!r||st.ended)return;
     let c=choice;if(!c)try{c=await quick('p2',r);}catch{if(r.teamPreview){give(null);return;}c='default';}
     if(st.answer)st.answerReply=c;
     else st.choices.push(['p2',c]);
     await streams.p2.write(c);
    };
  const releaseP2=()=>{st.p1Pending=false;if(st.p2req)void writeP2();};
  for(const c of ['omniscient','spectator','p3','p4'])void(async()=>{try{for await(const _ of streams[c]){}}catch{}})();
  void(async()=>{try{for await(const chunk of streams.p2){if(st.ended)return;observeChampionsPublic(pub.p2,chunk);let req=null;
   for(const line of chunk.split('\n'))if(line.startsWith('|request|'))req=JSON.parse(line.slice(9));
   if(req&&!req.wait){st.p2req=req;setTimeout(()=>{if(st.p2req===req&&!st.p1Pending&&!st.done)void writeP2();},30);}
  }}catch{}})();
  void(async()=>{try{for await(const chunk of streams.p1){if(st.ended)return;observeNeuralTracker(tracker,chunk);observeChampionsPublic(pub.p1,chunk);let req=null,over=false;
   for(const line of chunk.split('\n')){if(!line)continue;if(line.startsWith('|request|')){req=JSON.parse(line.slice(9));continue;}
    if(line.startsWith('|error|')){give(null);return;}
    (st.answer?st.after:st.lines).push(line);view.observe(line);
    const f=/^\|faint\|(p[12][ab]): /.exec(line);if(f)st.fainted.add(f[1]);const sw=/^\|(?:switch|drag|replace)\|(p[12][ab]): /.exec(line);if(sw)st.fainted.delete(sw[1]);
    if(line.startsWith('|win|')||line==='|tie')over=true;}
   if(over&&!st.answer){give(null);return;}
   if(st.answer&&(over||req)){setTimeout(()=>{if(st.onTurn){const cb=st.onTurn;st.onTurn=null;cb(st.after.splice(0));}stop();},0);continue;}
   if(!req)continue;
   if(!req.wait)st.p1Pending=true;
   setTimeout(async()=>{if(st.done||st.ended)return;
    if(req.wait){releaseP2();return;}
    const mons=req.side?.pokemon||[],alive=k=>mons[k]&&!/ fnt$/.test(mons[k].condition);
    if(!req.teamPreview&&!req.forceSwitch&&view.turn>=target&&req.active?.length===2&&alive(0)&&alive(1)&&view.active.p2a&&view.active.p2b&&!st.fainted.has('p2a')&&!st.fainted.has('p2b')){
     const legal=enumerateChampionsActions(req).map(j=>canon(j.command)),slots=[0,1].map(i=>{const seen=new Map();for(const c of legal){const part=c.split(', ')[i];if(part&&!seen.has(part))seen.set(part,puzzleLabel(view,req,part,i));}return [...seen].map(([part,label])=>({part,label}));});
      const record={v:1,format:FORMAT,seed:[...s4],p1:ownPacked,p2:B.packed,informationMode:'bo3',choices:[...st.choices]};
      give({view,request:req,streams,st,writeP2,stop,puzzle:{record,log:st.lines.filter(l=>!l.startsWith('|t:|')),turn:view.turn,request:structuredClone(req),legal,slots,
      you:mons.map(m=>({species:m.details.split(',')[0],condition:m.condition,active:m.active,item:m.item?dex.items.get(m.item).name:'',ability:m.ability?dex.abilities.get(m.ability).name:'',moves:m.moves.map(x=>dex.moves.get(x).name)})),
      names:[0,1].map(i=>mons[i].details.split(',')[0]),theirs:sheetOf(B.packed),foeActive:[view.active.p2a,view.active.p2b]}});return;}
    if(view.turn>target+5){give(null);return;}
     let c;try{c=await quick('p1',req);}catch{give(null);return;}st.choices.push(['p1',c]);await streams.p1.write(c);releaseP2();},0);
  }}catch{give(null);}})();
  const s4=[0,0,0,0].map(()=>1+Math.floor(random()*65000));
  void(async()=>{await streams.omniscient.write(`>start ${JSON.stringify({formatid:FORMAT,seed:s4})}`);
    await streams.omniscient.write(`>player p1 ${JSON.stringify({name:'You',team:ownPacked})}`);
   await streams.omniscient.write(`>player p2 ${JSON.stringify({name:'Opponent',team:B.packed})}`);
   await streams.omniscient.write('>show-openteamsheets');})();
  setTimeout(()=>give(null),60000);
 });
}
let puzzle=null;
async function newPuzzle(seed){puzzle?.stop();puzzle=null;const random=calcRandom(seed);
 for(let k=0;k<10;k++){const p=await buildPuzzle(random);if(p){puzzle=p;return p.puzzle;}}
 throw Error('Could not set up a puzzle');}
async function answerPuzzle(choice){
 const p=puzzle;if(!p||p.answered)throw Error('No puzzle is open');if(typeof choice!=='string'||!p.puzzle.legal.includes(canon(choice)))throw Error('That is not a legal choice here');p.answered=true;
 const step=await p.view.analyse(p.request,choice);
 // Opponent: a reply drawn from Discharge's own estimate of what they would do.
 let foe=null;const r=p.view.lastReplies||[],p2=p.st.p2req;
 if(p2&&r.length){const legal=enumerateChampionsActions(p2).map(j=>j.command);let x=p.view.random()*r.reduce((s,y)=>s+y.p,0);for(const y of r){x-=y.p;if(x<=0){const hit=legal.find(c=>canon(c)===canon(y.command));if(hit)foe=hit;break;}}}
 const lines=await new Promise(res=>{p.st.onTurn=res;p.st.answer=choice;void p.streams.p1.write(choice);p.st.p1Pending=false;if(p.st.p2req)void p.writeP2(foe);setTimeout(()=>{if(p.st.onTurn){p.st.onTurn=null;res(p.st.after.splice(0));}},20000);});
  return {step,foe:p.st.answerReply,lines:lines.filter(l=>!l.startsWith('|t:|'))};
}
let session=null,sandbox=null;
self.onmessage=async({data})=>{
 try{
  if(data.type==='validate')return postMessage({type:'validation',validation:validateChampionsTeam(data.paste)});
  if(data.type==='start'){await session?.close();const o=data.options||{};if(o.format!==FORMAT)throw Error("Unsupported Champions format");session=new Session({teamPaste:o.teamPaste,opponentTeamPaste:typeof o.opponentTeamPaste==='string'?o.opponentTeamPaste:'',seed:Array.isArray(o.seed)&&o.seed.length===4?o.seed:null,difficulty:o.difficulty,informationMode:o.informationMode||'bo3',rotation:o.rotation&&typeof o.rotation==='object'?{seed:o.rotation.seed|0,game:o.rotation.game|0}:null,skill:o.skill&&o.skill.slips>0?{slips:Math.min(1,+o.skill.slips),loose:Math.max(0,Math.min(1,+o.skill.loose||0)),rating:+o.skill.rating||1500}:null,look:Math.max(0,Math.min(1,+o.look||0)),watch:!!o.watch});await session.start();return;}
  if(data.type==='calc')return postMessage({type:'calc',question:damageQuestion((data.seed>>>0)||1,{allowCrit:data.crit!==false}),token:data.token});
  if(data.type==='puzzle')return postMessage({type:'puzzle',puzzle:await newPuzzle((data.seed>>>0)||1)});
  if(data.type==='puzzle-answer')return postMessage({type:'puzzle-result',result:await answerPuzzle(data.choice)});
  if(data.type==='review'){review?.stop();if(!validRecord(data.record))throw Error('This saved game cannot be reviewed.');review=new Review(data.record);await review.run();return;}
  if(data.type==='review-stop'){review?.stop();review=null;return;}
  if(data.type==='sandbox'){
   try{
    if(data.op==='start'){
     const pack=(t,who)=>{const v=validateChampionsTeam(sim.Teams.export(sim.Teams.unpack(String(t||''))||[]));if(v.errors.length)throw Error(who+': '+v.errors.slice(0,3).join(' '));return sim.Teams.pack(v.team);};
     const bot=pack(data.bot,'Discharge’s team'),foe=pack(data.foe,'Your team'),at=f=>new URL('./openvgc/'+f,import.meta.url).href,[{models},{Sandbox}]=await Promise.all([neural(),import(at('sandbox.js'))]);
     sandbox=new Sandbox({sim,dex,models,legal:enumerateChampionsActions,format:FORMAT,bot,foe,open:!!data.open,seed:randomSeed()});return postMessage({type:'sandbox',view:await sandbox.view()});
    }
    if(data.op==='replay'){
     if(!validRecord(data.record)||data.record.format!==FORMAT)throw Error('This saved game can’t be opened here.');
     const at=f=>new URL('./openvgc/'+f,import.meta.url).href,[{models},{Sandbox}]=await Promise.all([neural(),import(at('sandbox.js'))]),r=data.record;
     sandbox=new Sandbox({sim,dex,models,legal:enumerateChampionsActions,format:FORMAT,bot:r.p2,foe:r.p1,open:r.informationMode==='bo3',seed:r.seed});await sandbox.replay(r,data.decision|0);return postMessage({type:'sandbox',view:await sandbox.view()});
    }
    if(!sandbox)throw Error('Start a sandbox first.');
    return postMessage({type:'sandbox',view:data.op==='back'?await sandbox.back():data.op==='step'?await sandbox.step(data):data.op==='hp'?await sandbox.setHP(data.side==='p1'?'p1':'p2',data.index|0,+data.hp):await sandbox.view()});
   }catch(e){return postMessage({type:'sandbox',error:e.message});}
  }
  if(data.type==='choose')return void await session?.choose(data);
  if(data.type==='undo')return void session?.undo(data.token);
  if(data.type==='forfeit')return void await session?.forfeit();
  if(data.type==='close'){await session?.close();session=null;}
 }catch(e){postMessage({type:'error',message:e.message});}
};
postMessage({type:'ready'});
