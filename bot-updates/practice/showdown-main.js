import {createBattleAssets} from './transport/battle-assets.js';
// Offline transport and entry points for the pinned official Showdown client.
import {parseLocalCommand} from './transport/commands.js';
import {newGameSalt, policySeed} from './core/policy-seed.js';
import {current, entry, level, pair, play as playRated} from './core/ps-rating.js';
const {App, MainMenuRoom, TeambuilderRoom, Storage, Dex, BattleLog, Popup} = window;
const state = {ready:false, busy:false, error:'', turn:0, ended:false, request:null};
let engine, policies={}, roomid, packedTeam='', generation=0, mode='play';
// The current game: its format, and the public lines so far (closed sheets are guessed from them).
let game=null;
// Your locked-in choice waits here until the bot has chosen, so Back can still take it off the table.
let held=null, botBusy=false, singlesSlips=0;
let tokens={}, timers={}, battleCount=0, gameSalt=newGameSalt();
// Champions VGC runs entirely in its own browser worker (simulator + Discharge search).
// Teams belong to the base format. You battle in one of its two versions: open or closed team sheets.
const CHAMPIONS_FORMAT='gen9championsvgc2026regmd', OTS=CHAMPIONS_FORMAT+'ots', CTS=CHAMPIONS_FORMAT+'cts', GAMES_KEY='offline-showdown-games';
const isChampions=format=>format===OTS||format===CTS||format===CHAMPIONS_FORMAT, MODE_KEY='offline-showdown-sheets';
const lastSheets=()=>{try{return localStorage.getItem(MODE_KEY)===CTS?CTS:OTS;}catch{return OTS;}};
let championsValidator=null;
// Rated play works like the Showdown ladder (core/ps-rating.js): Elo from 1000, GXE and Glicko-1. The bot is paired
// near your rating and plays at that level.
const RATING_KEY='offline-showdown-rating', OPPONENTS={
  [OTS]:['Discharge'],[CTS]:['Discharge'],gen9ou:['Discharge OU'],gen9randombattle:['Discharge RB']
};
let rated=null;
// Counts Champions games on this device so the bot can go through its whole team pool,
// in a shuffled order, before bringing any team back.
function nextRotation(){
  try{let r=JSON.parse(localStorage.getItem('offline-showdown-rotation')||'null');if(!r||!Number.isInteger(r.seed)||!Number.isInteger(r.game))r={seed:crypto.getRandomValues(new Uint32Array(1))[0]|0,game:-1};
    r.game++;localStorage.setItem('offline-showdown-rotation',JSON.stringify(r));return r;}catch{return null;}
}
function ratingStore(){try{const v=JSON.parse(localStorage.getItem(RATING_KEY)||'{}');return v&&typeof v==='object'?v:{};}catch{return {};}}
// Open team sheets keep the rating from when they were the only version.
const ratingKey=format=>format===OTS?CHAMPIONS_FORMAT:format;
const ratingFor=format=>entry(ratingStore()[ratingKey(format)]);
function ratedResult(score){
  if(!rated)return null; const {format,foe}=rated; rated=null;
  const store=ratingStore(), old=ratingFor(format), now=playRated(store[ratingKey(format)],foe,score);
  store[ratingKey(format)]=now; if(game)game.rating={from:Math.round(old.elo),to:Math.round(now.elo)}; try{localStorage.setItem(RATING_KEY,JSON.stringify(store));}catch{}
  return {from:Math.round(old.elo),to:Math.round(now.elo),foe,score};
}
function spark(history){
  if(history.length<2)return ''; const lo=Math.min(...history),hi=Math.max(...history,lo+40),x=i=>(i/(history.length-1)*116+2).toFixed(1),y=v=>(30-(v-lo)/(hi-lo)*26).toFixed(1);
  return `<svg viewBox="0 0 120 34" preserveAspectRatio="none" role="img" aria-label="Your last ${history.length} ratings"><polyline points="${history.map((v,i)=>x(i)+','+y(v)).join(' ')}" fill="none" stroke="#6ea0ff" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
function ratingCard(format){
  const r=ratingFor(format),now=current(r),n=r.w+r.l+r.t;
  return `<div class="offline-card"><div><small>Elo</small><strong>${Math.round(r.elo)}</strong></div><div><small>GXE</small><b>${n?now.gxe.toFixed(1)+'%':'–'}</b></div><div><small>Glicko-1</small><b>${n?Math.round(now.r)+' ± '+Math.round(now.rd):'–'}</b></div><div><small>W–L</small><b>${r.w}–${r.l}${r.t?'–'+r.t:''}</b></div>${spark(r.history)}</div>`;
}

// Only the bundled 2D sprites are loaded ahead; 3D ones stream in and must never hold up a battle.
let flatSprite=Dex.getSpriteData.bind(Dex);
const battleAssets=createBattleAssets({Dex:Object.create(Dex,{getSpriteData:{value:(...args)=>flatSprite(...args)}}),Storage});

function receive(data) { window.app.receive(data); }
function roomReceive(data) { if(roomid) receive(`>${roomid}\n${data}`); }
function fail(message) { state.error=message; state.busy=false; window.app.addPopupMessage(message); }
function fatal(message) {
  engine?.terminate(); for(const policy of Object.values(policies)) policy.terminate();
  for(const timer of Object.values(timers)) clearTimeout(timer);
  tokens={}; state.aborted=true; state.ready=false; state.busy=false;
  roomReceive('|request|null'); roomReceive('|allowleave|');
  if(roomid) receive(`>${roomid}\n|expire|Local battle stopped`);
  fail(message+' Return Home to start a new battle. Your saved teams are intact.');
}
function workers(format='') {
  generation++; engine?.terminate(); for(const policy of Object.values(policies)) policy.terminate();
  for(const timer of Object.values(timers)) clearTimeout(timer);
  timers={}; tokens={}; held=null; botBusy=false;
  const champions=isChampions(format);
  engine=new Worker(new URL(champions?'./champions.worker.js':'./engine.worker.js',location.href),{type:'module'});
  policies={};
  engine.onerror=e=>fatal(`Battle engine error: ${e.message}`);
  // Each watch-mode player has an isolated policy worker. No policy process
  // receives both private player views, including when history models are added.
  if(!champions) for(const side of mode==='watch'?['p1','p2']:['p2']) {
    const policy=policies[side]=new Worker(new URL('./ai.worker.js',location.href),{type:'module'});
    policy.onerror=e=>fatal(`AI error: ${e.message}`);
    policy.onmessage=({data})=>{
      clearTimeout(timers[data.side]);
      if(data.type==='decision') {
        engine.postMessage({type:'choose',side:data.side,token:data.token,choice:data.choice});
        if(data.side==='p2'){botBusy=false;sendHeld();}
        state.lastDecisionMs=data.elapsedMs;
        state.neural=data.diagnostics?{backend:!!data.diagnostics.neuralBackend,fallback:data.diagnostics.neuralFallback||null,observationVersion:data.diagnostics.observationVersion||null}:null;
      } else fatal('AI evaluation failed: '+data.message);
    };
  }
  const workerGeneration=generation;
  let incoming=Promise.resolve();
  engine.onmessage=({data})=>{ incoming=incoming.then(async()=>{
    if(workerGeneration!==generation||state.aborted)return;
    if(data.type==='ready') state.ready=true;
    if(data.type==='validation') receive('|popup|'+(data.validation.errors.length ? data.validation.errors.join('\n') : 'Your team is valid for this format.'));
    if(data.type==='error') {
      if(!state.request&&!state.turn) state.ended=true;
      if(data.message.startsWith('[Invalid choice]')) roomReceive('|error|'+data.message);
      else fail(data.message);
    }
    if(data.type==='record'&&mode==='play') {
      // A finished Champions game: keep it (last 8) so the review page can replay it.
      const id=Date.now().toString(36)+Math.random().toString(36).slice(2,6), saved={id,at:Date.now(),result:state.lastResult||'',record:data.record};
      try{const games=JSON.parse(localStorage.getItem(GAMES_KEY)||'[]');games.unshift(saved); if(game)game.review=id;localStorage.setItem(GAMES_KEY,JSON.stringify(games.slice(0,8)));
        roomReceive(`|raw|<div class="broadcast-blue"><a href="./review.html?game=${encodeURIComponent(id)}" target="_blank" rel="noopener"><strong>Review this game</strong></a>: see what Discharge would have played in your seat, turn by turn.</div>`);}catch{}
    }
    if(data.type==='update') {
      // Team preview/reveal lines give us a head start on image decode without
      // exposing any hidden information to the AI or renderer.
      await battleAssets.prepare({lines:data.lines});
      if(workerGeneration!==generation||state.aborted)return;
      Object.assign(state,{turn:data.view.turn,ended:!!data.view.ended,request:data.view.request});
      // The sheets are open or closed from the start here, so the Accept/Deny buttons do nothing.
      const lines=data.lines.filter(l=>!/acceptopenteamsheets/i.test(l));
      if(lines.length) { game?.lines.push(...lines); roomReceive(lines.join('\n')); }
      if(data.view.ended) {
        if(rated&&mode==='play') {
          const win=data.lines.map(l=>/^\|win\|(.*)$/.exec(l)).find(Boolean), tie=data.lines.some(l=>/^\|tie(\||$)/.test(l));
          const change=win||tie?ratedResult(tie?.5:win[1].trim()==='You'?1:0):null;
          if(change) roomReceive(`|raw|Your rating: ${change.from} &rarr; <strong>${change.to}</strong><br />(${change.to>=change.from?'+':''}${change.to-change.from} for ${change.score===1?'winning':change.score===0?'losing':'tying'} against a ${change.foe}-rated bot)`);
          const menu=window.app.rooms['']; if(menu) offlineMenu(menu);
        }
        {const win=data.lines.map(l=>/^\|win\|(.*)$/.exec(l)).find(Boolean);state.lastResult=win?(win[1].trim()==='You'?'win':'loss'):data.lines.some(l=>/^\|tie(\||$)/.test(l))?'tie':'';}
        state.busy=false; roomReceive('|allowleave|'); for(const timer of Object.values(timers)) clearTimeout(timer); }
    }
    if(data.type==='sent') { held=null; tooLate(); }
    if(data.type==='request') {
      tokens[data.side]=data.token; if(data.side==='p1') held=null;
      if(data.side==='p1') {
        state.request=data.view.request; state.busy=false;
        // Only the human player's private request is used for private prewarming.
        // Never inspect p2's private request here.
        await battleAssets.prepare({request:data.view.request});
        if(workerGeneration!==generation||state.aborted)return;
        // BattleStream has no server rqid: our one-use token supplies that boundary.
        // BattleRoom.add requires each request in a separate protocol message.
        if(mode==='play') roomReceive('|request|'+JSON.stringify({...data.view.request,rqid:data.token}));
      }
      if(data.side==='p2'||mode==='watch') {
        if(data.view.request?.wait) return;
        if(data.side==='p2') botBusy=true;
        const seed=policySeed(gameSalt,data.token,data.side);
        const slip=data.side==='p2'&&(Math.abs(seed)%1000)/1000<singlesSlips;
        policies[data.side].postMessage({...data,difficulty:slip?'Medium':'Very Strong',...(slip?{loose:12+48*singlesSlips}:{}),seed});
        clearTimeout(timers[data.side]);
        timers[data.side]=setTimeout(()=>fatal('The local AI took more than 30 seconds.'),30000);
      }
    }
  }).catch(e=>fatal('Battle resource error: '+e.message)); };
}
function start(format, options={}) {
  if(format===CHAMPIONS_FORMAT) format=lastSheets();
  // A Champions opponent team picked in the main menu (otherwise Discharge's own rotating pool).
  const foe=isChampions(format)&&options.mode!=='watch'&&foeTeam&&Storage.teams?.includes(foeTeam)?foeTeam:null;
  if(!state.ready&&!state.aborted) return fail('The local battle engine is still loading.');
  if(roomid&&!state.ended&&!state.aborted) return fail('Finish or forfeit the current local battle first.');
  const tier=OPPONENTS[format];
  if(!tier) return fail('Choose Champions VGC Reg M-D, OU or Random Battle.');
  mode=options.mode||'play';
  const foeElo=pair(ratingFor(format).elo),strength=level(foeElo);
  rated=mode==='play'?{format,foe:foeElo}:null;
  battleAssets.reset();
  Object.assign(state,{ready:false,busy:true,error:'',turn:0,ended:false,aborted:false,request:null});
  if(isChampions(format)&&mode==='watch') { state.busy=false; return fail('Champions VGC supports playing against the AI, not watch mode.'); }
  workers(format);
  // A fresh salt per game: the bots sample near-best options differently in each rematch.
  gameSalt=newGameSalt();
  if(isChampions(format)) try{localStorage.setItem(MODE_KEY,format);}catch{}
  const engineFormat=isChampions(format)?CHAMPIONS_FORMAT:format;
  roomid=`battle-${engineFormat}-${Date.now()}${++battleCount}`;
  singlesSlips=mode==='play'&&!isChampions(format)?strength.slips:0;
  const title=mode==='watch'?'AI 1 vs. AI 2':'You vs. '+tier[0];
  receive(`>${roomid}\n|init|battle\n|title|${title}`);
  roomReceive('|cantleave|');
  window.app.focusRoom(roomid);
  const teamPaste=mode==='watch'?'':Storage.exportTeam(Storage.unpackTeam(packedTeam));
  const message={type:'start',options:{
    format:engineFormat,teamPaste,autoTeamP1:mode==='watch',playerNames:mode==='watch'?{p1:'AI 1',p2:'AI 2'}:{p1:'You',p2:tier[0]},
    ...(isChampions(format)?{skill:strength.slips?{...strength,rating:foeElo}:null,look:strength.look,informationMode:format===CTS?'bo1':'bo3',...(foe?{opponentTeamPaste:Storage.exportTeam(Storage.unpackTeam(foe.team))}:{rotation:nextRotation()})}:{}),
    seed:Array.from(crypto.getRandomValues(new Uint16Array(4))),
  }};
  game={format,lines:[]};
  engine.postMessage(message);
  if(foe) roomReceive(`|raw|<div class="broadcast-blue">${BattleLog.escapeHTML(tier[0])} is playing <strong>${BattleLog.escapeHTML(foe.name)}</strong>.</div>`);
  if(rated) roomReceive(`|raw|<div class="broadcast-blue"><strong>Rated battle.</strong> You are ${Math.round(ratingFor(format).elo)}. ${BattleLog.escapeHTML(tier[0])} is playing at about ${foeElo}${strength.look<.99?'':', its full strength'}.</div>`);
}
// Champions: the worker holds the choice itself. Singles: it is held here.
// Both have chosen: Back would do nothing now, so it goes.
function tooLate(){window.app.rooms[roomid]?.$controls?.find('button[name=undoChoice]').remove();}
function sendHeld(){if(!held||held.worker)return;const h=held;held=null;tooLate();engine.postMessage({type:'choose',side:'p1',token:h.token,choice:h.choice});}
function takeBack(){
  if(!held)return; // the bot was faster: the turn is already playing
  const h=held; held=null; if(h.worker)engine.postMessage({type:'undo',token:h.token});
  tokens.p1=h.token; state.busy=false;
}
function localSend(message) {
  for(const part of message.split('\n')) {
    if(/(^|\|)\/undo$/.test(part)) { if(part.startsWith(roomid+'|'))takeBack(); continue; }
    const cmd=parseLocalCommand(part);
    if(cmd.type==='team') packedTeam=cmd.team;
    else if(cmd.type==='start') start(cmd.format);
    else if(cmd.type==='validate'&&isChampions(cmd.format)) {
      if(!championsValidator){championsValidator=new Worker(new URL('./champions.worker.js',location.href),{type:'module'});championsValidator.onmessage=({data})=>{if(data.type==='validation')receive('|popup|'+(data.validation.errors.length?data.validation.errors.join('\n'):'Your team is valid for this format.'));};}
      championsValidator.postMessage({type:'validate',paste:Storage.exportTeam(Storage.unpackTeam(packedTeam)),format:CHAMPIONS_FORMAT});
    }
    else if(cmd.type==='validate') engine.postMessage({type:'validate',paste:Storage.exportTeam(Storage.unpackTeam(packedTeam)),format:cmd.format});
    else if(cmd.type==='choice'&&cmd.room===roomid&&mode==='play') {
      if(cmd.rqid!==null&&cmd.rqid!==tokens.p1) continue;
      if(tokens.p1===undefined) continue;
      const token=tokens.p1; delete tokens.p1; state.busy=true;
      const worker=isChampions(game?.format);
      held={token,choice:cmd.choice,worker};
      if(worker) engine.postMessage({type:'choose',side:'p1',token,choice:cmd.choice}); else if(!botBusy) sendHeld();
    } else if(cmd.type==='forfeit'&&cmd.room===roomid) engine.postMessage({type:'forfeit'});
    else if(cmd.type==='rooms') receive('|queryresponse|rooms|'+JSON.stringify({official:[],chat:[],userCount:1,battleCount:state.ended?0:1}));
    else if(cmd.type==='unsupported') fail('This command needs the online Showdown service. Local battles and the teambuilder work offline.');
  }
}
// One short list of formats: show it opened out.
try{const o=Storage.prefs('openformats')||{};if(!o['Offline Practice'])Storage.prefs('openformats',{...o,'Offline Practice':true});}catch{}
if(window.FormatPopup){const popup=window.FormatPopup.prototype,select=popup.selectFormat;popup.updateOpen=()=>{};
  // Open and closed sheets use the same teams, so switching between them keeps the one you picked.
  popup.selectFormat=function(format){const menu=window.app.rooms[''],keep=!this.onselect&&isChampions(format)&&isChampions(menu.curFormat)?menu.$('button[name=team]').val():'';const out=select.apply(this,arguments);
    if(keep){menu.curTeamIndex=+keep;menu.curTeamFormat=CHAMPIONS_FORMAT;menu.$('button[name=team]').replaceWith(menu.renderTeams(format));}return out;};}
Dex.resourcePrefix='/'; Dex.fxPrefix='/fx/';
// The pinned client builds move buttons from a stale request after its active
// Pokemon faints (double KOs, instant playback). Render those buttons without
// effectiveness tags instead of throwing and stopping the local battle.
if(window.BattleTooltips){const moveTypeText=window.BattleTooltips.prototype.getMoveTypeText;
window.BattleTooltips.prototype.getMoveTypeText=function(move,value,forMaxMove){if(value&&!value.pokemon){let type=move.type;try{type=this.getMoveType(move,value,forMaxMove)[0];}catch{}return [type,''];}return moveTypeText.call(this,move,value,forMaxMove);};}
// Browser edition: bundled static sprites, move animations on, silent play.
const nativePrefs=Dex.prefs.bind(Dex);
Dex.prefs=(key)=>['bwgfx','nogif'].includes(key)?true:key==='noanim'?false:nativePrefs(key);
Storage.prefs('mute',true);
if(window.BattleSound){window.BattleSound.setMute(true);window.BattleSound.getSound=()=>undefined;}

const getSpriteData=Dex.getSpriteData.bind(Dex);
flatSprite=function(...args) {
  const data=getSpriteData(...args), fallback=window.OfflineResourceFallbacks||{};
  if(Object.hasOwn(fallback,data.url)) Object.assign(data,{url:fallback[data.url],w:96,h:96,pixelated:true});
  const cry='/'+data.cryurl?.replace(/^\//,'');
  if(Object.hasOwn(fallback,cry)) data.cryurl=fallback[cry];
  data.cryurl='';
  return data;
};
Dex.getSpriteData=window.Sprites3D?window.Sprites3D.wrap(Dex,getSpriteData,flatSprite):flatSprite;
const getTypeIcon=Dex.getTypeIcon.bind(Dex);
Dex.getTypeIcon=(...args)=>getTypeIcon(...args).replace(/%3f%3f%3f\.png/ig,'unknown.png');
Storage.loadRemoteTeams=after=>after?.();
TeambuilderRoom.prototype.tryLoadFormatResource=function() {};
App.prototype.initializeCCPAIntercept=function() {};
App.prototype.connect=function() {
  this.socket={readyState:1,send:localSend,close(){}}; this.isDisconnected=false;
  queueMicrotask(()=>{
    this.trigger('init:socketopened');
    this.user.loaded=true;
    this.user.set({name:'You',userid:'you',named:true,avatar:'1'});
    this.receive('|formats|,1|Offline Practice|[Gen 9 Champions] VGC 2026 Reg M-D (OTS),e|[Gen 9 Champions] VGC 2026 Reg M-D (CTS),e|[Gen 9] OU,e|[Gen 9] Random Battle,f');
    for(const message of this.sendQueue||[]) localSend(message);
    this.sendQueue=[]; this.resize();
  });
};
// Sample teams (web/sample-teams.js, loaded by battle.html before this module) are listed in the
// team selector and Teambuilder without being saved. A sample edited in the Teambuilder becomes
// the player's own team and is saved like any other.
const samples=(Array.isArray(window.BATTLE_SAMPLE_TEAMS)?window.BATTLE_SAMPLE_TEAMS:[]).filter(t=>t&&typeof t.packed==='string'&&typeof t.format==='string'&&t.name);
const sampleOriginals=new WeakMap();
const isSample=team=>sampleOriginals.has(team);
function sampleChanged(team){const o=sampleOriginals.get(team);return !o||o.name!==team.name||o.team!==team.team||o.format!==team.format||o.folder!==team.folder;}
function addSamples(){
  if(!Array.isArray(Storage.teams))return;
  const saved=new Set(Storage.teams.filter(t=>!isSample(t)).map(t=>t.format+'|'+t.team)), present=new Set(Storage.teams.filter(isSample).map(t=>sampleOriginals.get(t).id));
  for(const s of samples){
    if(present.has(s.id)||saved.has(s.format+'|'+s.packed))continue;
    const team={name:s.name,format:s.format,team:s.packed,capacity:6,folder:s.credit?`Tournament results ${s.reg||''}`.trim():'Sample teams',iconCache:''};
    sampleOriginals.set(team,{id:s.id,name:team.name,team:team.team,format:team.format,folder:team.folder});
    Storage.teams.push(team);
  }
}
function withoutSamples(run){
  const all=Storage.teams; if(!Array.isArray(all))return run();
  for(const team of all) if(isSample(team)&&sampleChanged(team)) sampleOriginals.delete(team);
  Storage.teams=all.filter(team=>!isSample(team));
  try{return run();}finally{Storage.teams=all;}
}
for(const name of ['saveTeams','exportAllTeams']){const native=Storage[name];Storage[name]=function(...args){return withoutSamples(()=>native.apply(this,args));};}
{const nativeLoad=Storage.loadTeams;Storage.loadTeams=function(...args){const out=nativeLoad.apply(this,args);addSamples();return out;};}
const sampleIndex=id=>{const s=samples.find(x=>x.id===id);return s?Storage.teams?.findIndex(t=>t.format===s.format&&t.team===s.packed)??-1:-1;};
// battle.html?team=MD269 opens with that sample selected for Champions. (A #fragment would
// open a chat room; the client drops the query once it starts routing.)
// battle.html?saved=Folder/Name does the same for a team saved in this browser (the team builder's Play).
const savedIndex=name=>Storage.teams.findIndex(t=>!isSample(t)&&t.format===CHAMPIONS_FORMAT&&(t.folder?t.folder+'/':'')+t.name===name);
let foeTeam=null, linkedTeam=new URLSearchParams(location.search).get('team')||'', linkedSaved=new URLSearchParams(location.search).get('saved')||'';
function applyLinkedTeam(menu){
  if(!(linkedTeam||linkedSaved)||!window.BattleFormats?.[CHAMPIONS_FORMAT]||!Array.isArray(Storage.teams))return false;
  const index=linkedSaved?savedIndex(linkedSaved):sampleIndex(linkedTeam); linkedTeam=linkedSaved='';
  if(index<0)return false;
  const format=lastSheets();
  menu.curFormat=format; menu.curTeamIndex=index; menu.curTeamFormat=CHAMPIONS_FORMAT;
  menu.$('button[name=format]').val(format);
  return true;
}
function foeMenu(menu){
  menu.$('p.offline-foe').remove();
  if(!isChampions(menu.$('button[name=format]').val()||'')||!Array.isArray(Storage.teams))return;
  const esc=BattleLog.escapeHTML, groups=new Map();
  if(foeTeam&&!Storage.teams.includes(foeTeam))foeTeam=null;
  Storage.teams.forEach((team,i)=>{if(team.format!==CHAMPIONS_FORMAT)return;const g=isSample(team)?team.folder:'Your teams';if(!groups.has(g))groups.set(g,[]);groups.get(g).push(`<option value="${i}"${team===foeTeam?' selected':''}>${esc(team.name)}</option>`);});
  const options=`<option value=""${foeTeam?'':' selected'}>Discharge's own teams (rotating)</option>`+[...groups].map(([g,o])=>`<optgroup label="${esc(g)}">${o.join('')}</optgroup>`).join('');
  menu.$('button[name=search]').closest('p').before(`<p class="offline-foe"><label class="label" for="offline-foe-team">Opponent team:</label><select id="offline-foe-team" name="offlineFoeTeam" class="button" style="max-width:100%;width:100%">${options}</select></p>`);
}
MainMenuRoom.prototype.events={...MainMenuRoom.prototype.events,'change select[name=offlineFoeTeam]':'selectOfflineFoe','change input[name=offline3d]':'setOffline3d'};
MainMenuRoom.prototype.setOffline3d=function(e){window.Sprites3D?.set(e.currentTarget.checked);};
MainMenuRoom.prototype.selectOfflineFoe=function(e){const i=e.currentTarget.value;foeTeam=i===''?null:Storage.teams[+i]||null;};
const renderTeams=MainMenuRoom.prototype.renderTeams;
// The format menu re-renders only the team button: refresh the opponent menu and rating line too.
MainMenuRoom.prototype.renderTeams=function(){const out=renderTeams.apply(this,arguments);const menu=this;if(menu===window.app?.rooms?.['']&&menu.$)queueMicrotask(()=>offlineMenu(menu));return out;};
function offlineMenu(menu) {
  menu.$('button[name=search]').html('<strong>Offline Battle</strong><br /><small>Play against local AI</small>');
  menu.$('input[name=private]').closest('p').remove();
  menu.$('button[value=ladder],button[value="/smogtours"],button[value=battles],button[name=finduser],button[value="/friends"]').closest('p').remove();
  menu.$('.rightmenu,.activitymenu,.mainmenufooter small').empty();
  menu.$('button[value=resources],button[value="/resources"]').closest('p,.menugroup').remove();
  menu.$('.menugroup').filter((_,g)=>!g.querySelector('button,select,a,input')).remove();
  // The AI's competitive opponent pool is intentionally private to the engine.
  // Do not expose those teams in Storage, Teambuilder, or a main-menu selector.
  menu.$('select[name=offlineOpponent]').closest('p').remove();
  if(!menu.$('button[name=offlineWatch]').length) menu.$('button[name=search]').closest('p').after('<p><button class="button" name="offlineWatch">Watch AI Battle</button></p>');
  menu.$('.offline-rating').remove();
  menu.$('button[name=search]').closest('p').before(`<div class="offline-rating">${ratingCard(menu.$('button[name=format]').val()||'')}</div>`);
  menu.$('.offline-3d').remove();
  if(window.Sprites3D) menu.$('button[name=offlineWatch]').closest('p').after(`<p class="offline-3d"><label><input type="checkbox" name="offline3d"${window.Sprites3D.wanted()?' checked':''}> 3D animated sprites <small>(needs internet)</small></label></p>`);
  foeMenu(menu);
}
const menuInitialize=MainMenuRoom.prototype.initialize;
MainMenuRoom.prototype.initialize=function() {
  menuInitialize.apply(this,arguments); offlineMenu(this);
  window.app.user.on('saveteams',()=>offlineMenu(this));
};
const updateSearch=MainMenuRoom.prototype.updateSearch;
MainMenuRoom.prototype.updateSearch=function() { updateSearch.apply(this,arguments); offlineMenu(this); };
const updateFormats=MainMenuRoom.prototype.updateFormats;
MainMenuRoom.prototype.updateFormats=function() { if(window.BattleFormats?.[lastSheets()])this.curFormat||=lastSheets(); applyLinkedTeam(this); updateFormats.apply(this,arguments); offlineMenu(this); };
function selectedBattle(menu,watch=false) {
  const format=menu.$('button[name=format]').val(), index=menu.$('button[name=team]').val();
  if(!watch&&!window.BattleFormats[format]?.team&&(index===''||!Storage.teams[index])) return fail('Please select a team in the Showdown team selector.');
  packedTeam=watch?'':(Storage.teams[index]?.team||'');

  start(format,{mode:watch?'watch':'play'});
}
// ---- single player: leave out what only works on the online service ----
const BattleRoom=window.BattleRoom, noRooms=id=>id==='rooms'||id==='lobby'||id==='resources';
for(const name of ['addRoom','joinRoom']){const native=App.prototype[name];App.prototype[name]=function(id,...rest){return noRooms(id)?undefined:native.call(this,id,...rest);};}
{const style=document.createElement('style');style.textContent=`
#header .userbar .username,#header .userbar button[name=openSounds],#header .tabbar a[href$="/rooms"],#header a.button[href="/rooms"],
.battle-log-add,.battle-userlist,.userlist,.userlist-minimized,.timerbutton,button[name=saveReplay],.replayDownloadButton,button[name=setTimer],
.mainmenufooter small{display:none!important}
.battle-log{bottom:0!important}.battle-log.hasuserlist{top:32px}
.offline-rating{margin:8px 0}.offline-card{display:grid;grid-template-columns:auto auto;justify-content:space-between;gap:8px 12px;align-items:end;padding:10px 12px;border-radius:8px;background:rgba(12,18,36,.72);color:#fff;text-shadow:none;font-size:13px;line-height:1.2}
.offline-card small{display:block;font-size:10px;opacity:.75}.offline-card strong{font-size:24px;line-height:1}.offline-card b{font-weight:600;white-space:nowrap;font-variant-numeric:tabular-nums}.offline-card svg{grid-column:1/-1;width:100%;height:34px}
.offline-3d label{color:#fff;text-shadow:0 1px 2px #000;font-size:13px;cursor:pointer}.offline-3d input{vertical-align:-2px}
.offline-end{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin:8px;padding:10px 12px;border-radius:8px;background:rgba(80,130,255,.16);font-size:14px}.offline-end .button{margin-left:auto;padding:8px 14px;font-size:14px}
.offline-sets{margin:10px 8px 14px;font-size:12px;clear:both}.offline-sets>summary{cursor:pointer;padding:8px 2px;font-weight:bold;font-size:13px}
.offline-sets .os{display:grid;grid-template-columns:44px minmax(0,1fr);gap:2px 8px;padding:8px 0;border-top:1px solid rgba(128,128,128,.35);line-height:1.5}
.offline-sets .os.out{opacity:.72}.offline-sets b.known{text-decoration:underline;text-underline-offset:2px}.offline-sets small{opacity:.75}.offline-sets ul{list-style:none;margin:2px 0 0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:0 10px}`;document.head.append(style);}
const updateControls=BattleRoom.prototype.updateControls;
BattleRoom.prototype.updateControls=function(){
  const out=updateControls.apply(this,arguments);
  if(this.id!==roomid||!this.$controls)return out;
  waitingControls(this); showPredictions(this); endCard(this);
  this.$controls.find('button[name=closeAndRematch]').html('<strong>Play again</strong><br /><small>(new game, same team)</small>');
  this.$('button[name=showChat]').html('<i class="fa fa-caret-left"></i> Log');
  return out;
};
const updateForPlayer=BattleRoom.prototype.updateControlsForPlayer;
BattleRoom.prototype.updateControlsForPlayer=function(){const out=updateForPlayer.apply(this,arguments);if(this.id===roomid&&this.$controls){waitingControls(this);showPredictions(this);}return out;};
// The end of a game: what it did to your rating and the way to the review, without opening the log.
function endCard(room){
  room.$controls.find('.offline-end').remove(); if(!room.battle.ended||!game||mode!=='play')return; const r=game.rating;
  const html=(r?`<span>Your rating: ${r.from} &rarr; <strong>${r.to}</strong> (${r.to>=r.from?'+':''}${r.to-r.from})</span>`:'')+(game.review?`<a class="button" href="./review.html?game=${encodeURIComponent(game.review)}">Review this game</a>`:'');
  if(html)room.$controls.prepend(`<div class="offline-end">${html}</div>`);
}
// The way back to the site would sit on top of the battle's text.
{const focus=App.prototype.focusRoom;App.prototype.focusRoom=function(id){const out=focus.apply(this,arguments),home=document.getElementById('personal-home');if(home)home.style.display=/^battle-/.test(this.curRoom?.id||'')?'none':'';return out;};}
// While the bot thinks: a plain Back button, so you can still pick something else.
function waitingControls(room){
  if(!held){room.$controls.find('button[name=undoChoice]').remove();return;}
  room.$controls.find('button[name=undoChoice]').html('<i class="fa fa-chevron-left"></i> Back').css({fontSize:'14px',padding:'8px 16px',marginLeft:'6px'}).closest('p').find('small em').text(`${OPPONENTS[game?.format]?.[0]||'The bot'} is thinking…`);
}

// ---- closed team sheets: likely sets for what you are facing, from public tournament teams ----
let predictor=null, setsOpen=true;
async function loadPredictor(){
  if(predictor)return;
  try{const [m,r]=await Promise.all([import(new URL('./predict-sets.js',location.href).href),fetch('./team-data.json')]);if(!r.ok)throw Error('HTTP '+r.status);predictor={...m.createPredictor(await r.json()),read:m.readReveals};
    const room=window.app.rooms[roomid];if(room)showPredictions(room);}catch(e){state.predictError=e.message;}
}
const pct=p=>p>=.995?'':` <small>${Math.max(1,Math.round(p*100))}%</small>`;
function predicted(){
  if(!predictor||game?.format!==CTS)return [];
  // Only what the screen has already shown: the rest of the turn is still being animated.
  const shown=window.app.rooms[roomid]?.battle,lines=shown?.stepQueue?shown.stepQueue.slice(0,shown.currentStep):game.lines;
  const {roster}=predictor.read(lines,'p2'), sets=predictor.team(roster);
  return roster.map((r,i)=>({...r,set:sets[i]}));
}
function setText(r){
  const e=BattleLog.escapeHTML,n=predictor.name,p=r.set; if(!p)return '<small>No tournament sheets for this Pokémon.</small>';
  const item=r.seen.noItem?`<b class="known">No item</b> <small>(${e(r.seen.item)} is gone)</small>`:r.seen.item?`<b class="known">${e(r.seen.item)}</b>`:p.items.filter((x,i)=>!i||x[1]>=.12).slice(0,3).map(([x,q])=>e(n.item(x)||'No item')+pct(q)).join(', ');
  const ability=r.seen.ability?`<b class="known">${e(r.seen.ability)}</b>`:p.abilities.slice(0,2).filter((x,i)=>!i||x[1]>=.1).map(([x,q])=>e(n.ability(x))+pct(q)).join(', ');
  const moves=p.moves.filter(([,q],i)=>i<4||q>=.2).slice(0,r.seen.moves.length>=4?4:6).map(([m,q])=>p.shown.includes(m)?`<li><b class="known">${e(n.move(m))}</b></li>`:`<li>${e(n.move(m))}${pct(q)}</li>`).join('');
  return `${item} · ${ability}<ul>${moves}</ul>`;
}
function showPredictions(room){
  room.$controls.find('.offline-sets').remove();
  if(game?.format!==CTS||state.ended||mode!=='play')return;
  if(!predictor)return void loadPredictor();
  const list=predicted(); if(!list.length)return;
  const active=new Set((room.battle.farSide?.active||[]).filter(Boolean).map(p=>p.speciesForme.split('-')[0])), on=r=>active.has(r.species.split('-')[0]);
  const order=[...list].sort((a,b)=>on(b)-on(a)||b.brought-a.brought);
  const html=order.map(r=>`<div class="os${on(r)||!active.size?'':' out'}"><span class="picon" style="${Dex.getPokemonIcon(r.species)}"></span><div><strong>${BattleLog.escapeHTML(r.species)}</strong>${on(r)?' <small>on the field</small>':r.brought?' <small>brought</small>':''}<br />${setText(r)}</div></div>`).join('');
  const box=window.$(`<details class="offline-sets"${setsOpen?' open':''}><summary>Predicted sets</summary><p><small>From 3,953 public tournament teams, updated by what the battle shows. Underlined means seen. These are guesses, not their real sheet.</small></p>${html}</details>`);
  box.on('toggle',e=>{setsOpen=e.currentTarget.open;}); room.$controls.append(box);
}
BattleRoom.prototype.closeAndRematch=function(){const format=game?.format;this.close();if(format)start(format);};
MainMenuRoom.prototype.search=function() { selectedBattle(this); };
MainMenuRoom.prototype.offlineWatch=function() { selectedBattle(this,true); };

// Keep user teams and AI opponent teams in separate stores. The AI pool now
// exists only inside the engine worker/session bundle, never the client/Storage.
Storage.whenTeamsLoaded(addSamples);
Storage.whenTeamsLoaded(()=>{
  if(!localStorage.getItem('offline-showdown-native-migration')) {
    let previous=[];
    try { previous=JSON.parse(localStorage.getItem('offline-showdown-teams-v1')||'[]'); } catch {}
    for(const team of previous) {
      if(!team.paste) continue;
      const packed=Storage.packTeam(Storage.importTeam(team.paste));
      if(!Storage.teams.some(t=>t.team===packed)) Storage.teams.push({name:team.name||'Imported team',format:'gen9ou',folder:'',team:packed,capacity:6});
    }
    Storage.saveTeams(); localStorage.setItem('offline-showdown-native-migration','1');
  }
  if(!localStorage.getItem('offline-showdown-private-ai-pool-v2')) {
    // A saved team may have been edited without being renamed. Never delete it
    // by a bundled sample's name. New AI teams remain private to the engine;
    // existing user storage is preserved, including previously saved samples.
    localStorage.setItem('offline-showdown-private-ai-pool-v2','1');
  }
});
window.app=new App(); workers();

if('serviceWorker' in navigator&&!location.hostname.endsWith('androidplatform.net')) navigator.serviceWorker.register('/sw.js').catch(e=>{state.cacheError=e.message;});
Object.defineProperty(window,'offlinePractice',{value:{
  snapshot:()=>JSON.parse(JSON.stringify({...state,roomid,mode,client:'smogon/pokemon-showdown-client'})),
  warmAssets:()=>battleAssets.snapshot(),
}});

