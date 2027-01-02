import {createBattleAssets} from './transport/battle-assets.js';
// Offline transport and entry points for the pinned official Showdown client.
import {parseLocalCommand} from './transport/commands.js';
import {newGameSalt, policySeed} from './core/policy-seed.js';
import {BOT, TOP, current, entry, level, play as playRated} from './core/ps-rating.js';
import {COMPETITIVE_TEAMS} from './data/competitive-teams.js';
import {RULES, TurnClock, sinceTick} from './core/ps-timer.js';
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
// Rated play works like the Showdown ladder (core/ps-rating.js): Elo from 1000, GXE and Glicko-1. The bot
// always plays at full strength and has a fixed rating in each format (BOT).
const RATING_KEY='offline-showdown-rating', OPPONENTS={
  [OTS]:['Discharge'],[CTS]:['Discharge'],gen9ou:['Discharge OU'],gen9randombattle:['Discharge RB']
};
let rated=null;
// Where you start, by your own estimate (Jan 2027), with a clean record. Set once on each device.
try{if(!localStorage.getItem('offline-showdown-start-2027')){
  const at=(elo,r)=>({elo,r,rd:60,peak:elo});
  localStorage.setItem(RATING_KEY,JSON.stringify({[CHAMPIONS_FORMAT]:at(1550,1680),[CTS]:at(1550,1680),gen9ou:at(1400,1600),gen9randombattle:at(1900,1760)}));
  localStorage.setItem('offline-showdown-start-2027','1');
}}catch{}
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
// Wins and losses with each of your teams, by name.
const TEAM_KEY='offline-showdown-by-team';
let teamName='';
const byTeam=()=>{try{const v=JSON.parse(localStorage.getItem(TEAM_KEY)||'{}');return v&&typeof v==='object'?v:{};}catch{return {};}};
function teamResult(format,score){
  if(!teamName)return; const all=byTeam(),key=(isChampions(format)?'VGC':'OU')+'|'+teamName,t=all[key]||[0,0,0]; t[score>.5?0:score<.5?1:2]++; all[key]=t;
  try{localStorage.setItem(TEAM_KEY,JSON.stringify(all));}catch{}
}
function ratedResult(score){
  if(!rated)return null; const {format,foe}=rated; rated=null; teamResult(format,score);
  const store=ratingStore(), old=ratingFor(format), now=playRated(store[ratingKey(format)],foe,score,undefined,botRating(format).r);
  store[ratingKey(format)]=now; if(game)game.rating={from:Math.round(old.elo),to:Math.round(now.elo)}; try{localStorage.setItem(RATING_KEY,JSON.stringify(store));}catch{}
  return {from:Math.round(old.elo),to:Math.round(now.elo),foe,score};
}
let flatSprite=Dex.getSpriteData.bind(Dex);
const battleAssets=createBattleAssets({Dex:Object.create(Dex,{getSpriteData:{value:(...args)=>flatSprite(...args)}}),Storage});

function receive(data) { window.app.receive(data); }
function roomReceive(data) { if(roomid) receive(`>${roomid}\n${data}`); }
function fail(message) { state.error=message; state.busy=false; window.app.addPopupMessage(message); }
function fatal(message) {
  engine?.terminate(); for(const policy of Object.values(policies)) policy.terminate();
  for(const timer of Object.values(timers)) clearTimeout(timer);
  tokens={}; state.aborted=true; state.ready=false; state.busy=false;
  clock?.end(); roomReceive('|request|null'); roomReceive('|allowleave|');
  if(roomid) receive(`>${roomid}\n|expire|Local battle stopped`);
  fail(message+' Return Home to start a new battle. Your saved teams are intact.');
}
// A worker whose file can't be fetched gives an error without a message.
const broken=(what,e)=>e.message?`${what}: ${e.message}`:navigator.onLine===false?'This game isn’t saved on your device yet. Open the site once with internet and let it finish saving, then it works offline.':'The battle files didn’t load. Check your connection and try again.';
function workers(format='') {
  generation++; engine?.terminate(); for(const policy of Object.values(policies)) policy.terminate();
  for(const timer of Object.values(timers)) clearTimeout(timer);
  timers={}; tokens={}; held=null; botBusy=false;
  const champions=isChampions(format);
  engine=new Worker(new URL(champions?'./champions.worker.js':'./engine.worker.js',location.href),{type:'module'});
  policies={};
  engine.onerror=e=>fatal(broken('Battle engine error',e));
  // Each watch-mode player has an isolated policy worker. No policy process
  // receives both private player views, including when history models are added.
  if(!champions) for(const side of mode==='watch'?['p1','p2']:['p2']) {
    const policy=policies[side]=new Worker(new URL('./ai.worker.js',location.href),{type:'module'});
    policy.onerror=e=>fatal(broken('AI error',e));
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
    // The OU bot reads the battle like a player does: only its own side's messages.
    if(data.type==='heard') return policies[data.side]?.postMessage(data);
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
        for(const policy of Object.values(policies)) policy.terminate(); policies={}; // gives the memory back
        clock?.end(); state.busy=false; roomReceive('|allowleave|'); for(const timer of Object.values(timers)) clearTimeout(timer); }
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
        if(mode==='play'&&!data.view.request?.wait) clock?.request({mid:!!data.view.request?.forceSwitch});
      }
      if((data.side==='p2'||mode==='watch')&&policies[data.side]) {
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
  if(roomid&&!state.ended&&!state.aborted) return fail('Finish or forfeit the current local battle first.');
  const tier=OPPONENTS[format];
  if(!tier) return fail('Choose Champions VGC Reg M-D, OU or Random Battle.');
  mode=options.mode||'play';
  const foeElo=botRating(format).elo,strength=level(TOP); // always at its best, by the owner's choice
  rated=mode==='play'?{format,foe:foeElo}:null;
  battleAssets.reset();
  Object.assign(state,{ready:false,busy:true,error:'',turn:0,ended:false,aborted:false,request:null});
  workers(format);
  // A fresh salt per game: the bots sample near-best options differently in each rematch.
  gameSalt=newGameSalt();
  if(isChampions(format)) try{localStorage.setItem(MODE_KEY,format);}catch{}
  const engineFormat=isChampions(format)?CHAMPIONS_FORMAT:format;
  roomid=`battle-${engineFormat}-${Date.now()}${++battleCount}`;
  singlesSlips=mode==='play'&&!isChampions(format)?strength.slips:0;
  document.body.classList.toggle('offline-watch',mode==='watch');
  const title=mode==='watch'?isChampions(format)?'Discharge vs. Discharge':'AI 1 vs. AI 2':'You vs. '+tier[0];
  receive(`>${roomid}\n|init|battle\n|title|${title}`);
  roomReceive('|cantleave|');
  window.app.focusRoom(roomid);
  const ready=mode==='play'&&!packedTeam&&format==='gen9ou';
  const teamPaste=format==='gen9ou'&&(mode==='watch'||ready)?COMPETITIVE_TEAMS[Math.floor(Math.random()*COMPETITIVE_TEAMS.length)].paste:mode==='watch'?'':Storage.exportTeam(Storage.unpackTeam(packedTeam));
  const message={type:'start',options:{
    format:engineFormat,teamPaste,autoTeamP1:mode==='watch'||ready,...(isChampions(format)&&mode==='watch'?{watch:true}:{}),playerNames:mode==='watch'?{p1:'AI 1',p2:'AI 2'}:{p1:'You',p2:tier[0]},
    ...(isChampions(format)?{skill:strength.slips?{...strength,rating:foeElo}:null,look:strength.look,informationMode:format===CTS?'bo1':'bo3',...(foe?{opponentTeamPaste:Storage.exportTeam(Storage.unpackTeam(foe.team))}:{rotation:nextRotation()})}:{}),
    seed:Array.from(crypto.getRandomValues(new Uint16Array(4))),
  }};
  game={format,lines:[]}; clock=mode==='play'?newClock(format):null;
  engine.postMessage(message);
  if(foe) roomReceive(`|raw|<div class="broadcast-blue">${BattleLog.escapeHTML(tier[0])} is playing <strong>${BattleLog.escapeHTML(foe.name)}</strong>.</div>`);
  if(ready) roomReceive('|raw|<div class="broadcast-blue">You have no OU team yet, so you are playing with a <strong>ready-made one</strong>. Make your own in the Teambuilder.</div>');
  if(rated) roomReceive(`|raw|<div class="broadcast-blue"><strong>Rated battle.</strong> You are ${Math.round(ratingFor(format).elo)}. ${BattleLog.escapeHTML(tier[0])} is playing at about ${foeElo}${strength.look<.99?'':', its full strength'}.</div>`);
}
// Champions: the worker holds the choice itself. Singles: it is held here.
// Both have chosen: Back would do nothing now, so it goes.
function tooLate(){window.app.rooms[roomid]?.$controls?.find('button[name=undoChoice]').remove();}
function sendHeld(){if(!held||held.worker)return;const h=held;held=null;tooLate();engine.postMessage({type:'choose',side:'p1',token:h.token,choice:h.choice});}
// ---- the optional timer: off unless you turn it on (main menu, or the Timer button in a battle) ----
let clock=null, lastTick=0;
const botRating=format=>isChampions(format)?BOT.vgc:BOT[format]||BOT.vgc;
function newClock(format){return new TurnClock(RULES[isChampions(format)?'vgc':'singles'],{
  say:text=>roomReceive('|inactive|'+text),
  timeout(how){
    if(how==='auto'&&tokens.p1!==undefined&&isChampions(game?.format)) {
      const token=tokens.p1; delete tokens.p1; state.busy=true; held={token,choice:'default',worker:true};
      roomReceive('|-message|Time’s up, so your moves were picked for you.'); engine.postMessage({type:'choose',side:'p1',token,choice:'default'});
    } else { roomReceive('|-message|You ran out of time.'); engine.postMessage({type:'forfeit'}); }
  }});}
// It waits while the page is in the background: a phone call shouldn't cost you the game.
setInterval(()=>{const r=sinceTick(performance.now(),lastTick,document.hidden);lastTick=r.last;if(r.seconds&&!state.aborted)clock?.tick(r.seconds);},250);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&clock?.on&&clock.ticking)clock.tell();});
function setClock(on){if(!clock||state.ended||mode!=='play')return;clock.set(on);if(!on){roomReceive('|inactiveoff|The timer is off.');const room=window.app.rooms[roomid];if(room?.battle){room.battle.kickingInactive=false;room.updateTimer?.();}}else if(!clock.ticking)roomReceive('|inactive|The timer is on.');}
function takeBack(){
  if(!held)return; // the bot was faster: the turn is already playing
  const h=held; held=null; if(h.worker)engine.postMessage({type:'undo',token:h.token});
  tokens.p1=h.token; state.busy=false; clock?.back();
}
function localSend(message) {
  for(const part of message.split('\n')) {
    if(/(^|\|)\/undo$/.test(part)) { if(part.startsWith(roomid+'|'))takeBack(); continue; }
    {const t=/(?:^|\|)\/timer (on|off)$/.exec(part);if(t){if(part.startsWith(roomid+'|'))setClock(t[1]==='on');continue;}}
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
      const token=tokens.p1; delete tokens.p1; state.busy=true; clock?.sent();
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
const lastTeams={}, teamKind=format=>isChampions(format)?CHAMPIONS_FORMAT:format;
function remember(menu){const i=menu.$('button[name=team]').val(),format=menu.$('button[name=format]').val();if(i!==''&&i!==undefined&&Storage.teams?.[i])lastTeams[teamKind(format)]=Storage.teams[i];}
if(window.FormatPopup){const popup=window.FormatPopup.prototype,select=popup.selectFormat;popup.updateOpen=()=>{};
  // Open and closed sheets use the same teams, so switching between them keeps the one you picked.
  popup.selectFormat=function(format){const menu=window.app.rooms[''];if(!this.onselect)remember(menu);const at=this.onselect?-1:Storage.teams?.indexOf(lastTeams[teamKind(format)])??-1,keep=at>=0?String(at):'';const out=select.apply(this,arguments);
    if(keep){menu.curTeamIndex=+keep;menu.curTeamFormat=teamKind(format);menu.$('button[name=team]').replaceWith(menu.renderTeams(format));}return out;};}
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
// Dark when the phone is, unless a theme was picked here.
if(!Storage.prefs('theme'))Storage.prefs('theme','system');

const getSpriteData=Dex.getSpriteData.bind(Dex);
flatSprite=function(...args) {
  const data=getSpriteData(...args), fallback=window.OfflineResourceFallbacks||{};
  if(Object.hasOwn(fallback,data.url)) Object.assign(data,{url:fallback[data.url],w:96,h:96,pixelated:true});
  const cry='/'+data.cryurl?.replace(/^\//,'');
  if(Object.hasOwn(fallback,cry)) data.cryurl=fallback[cry];
  data.cryurl='';
  return data;
};
Dex.getSpriteData=flatSprite;
addEventListener('error',e=>{const img=e.target;if(!(img instanceof HTMLImageElement))return;const plain=img.src.replace(/(\/sprites\/gen5(?:-back)?(?:-shiny)?\/[a-z0-9]+)-mega[a-z]?\.png$/,'$1.png');if(plain!==img.src)img.src=plain;},true);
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
const samples=[...(window.BATTLE_SAMPLE_TEAMS||[]),...(window.BATTLE_OU_TEAMS||[])].filter(t=>t&&typeof t.packed==='string'&&typeof t.format==='string'&&t.name);
const sampleOriginals=new WeakMap();
const isSample=team=>sampleOriginals.has(team);
function sampleChanged(team){const o=sampleOriginals.get(team);return !o||o.name!==team.name||o.team!==team.team||o.format!==team.format||o.folder!==team.folder;}
function addSamples(){
  if(!Array.isArray(Storage.teams))return;
  const saved=new Set(Storage.teams.filter(t=>!isSample(t)).map(t=>t.format+'|'+t.team)), present=new Set(Storage.teams.filter(isSample).map(t=>sampleOriginals.get(t).id));
  for(const s of samples){
    if(present.has(s.id)||saved.has(s.format+'|'+s.packed))continue;
    const team={name:s.name,format:s.format,team:s.packed,capacity:6,folder:'Ready-made teams',iconCache:''};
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
let foeTeam=null, linkedTeam=new URLSearchParams(location.search).get('team')||'', linkedSaved=new URLSearchParams(location.search).get('saved')||'', linkedFoe=new URLSearchParams(location.search).get('foe')||'';
function applyLinkedTeam(menu){
  if(!(linkedTeam||linkedSaved)||!window.BattleFormats?.[CHAMPIONS_FORMAT]||!Array.isArray(Storage.teams))return false;
  const index=linkedSaved?savedIndex(linkedSaved):sampleIndex(linkedTeam); linkedTeam=linkedSaved='';
  if(linkedFoe){foeTeam=Storage.teams[sampleIndex(linkedFoe)]||null;linkedFoe='';} // the team builder's "Play this matchup"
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
  const options=`<option value=""${foeTeam?'':' selected'}>Any of Discharge’s teams</option>`+[...groups].map(([g,o])=>`<optgroup label="${esc(g)}">${o.join('')}</optgroup>`).join('');
  menu.$('button[name=search]').closest('p').before(`<p class="offline-foe"><label class="label">Opponent team:<select name="offlineFoeTeam" class="button">${options}</select></label></p>`);
}
MainMenuRoom.prototype.events={...MainMenuRoom.prototype.events,'change select[name=offlineFoeTeam]':'selectOfflineFoe'};
MainMenuRoom.prototype.offlineHome=function(){location.href='/#play';};
MainMenuRoom.prototype.offlineLadder=function(){window.app.addPopup(LadderPopup);};
MainMenuRoom.prototype.selectOfflineFoe=function(e){const i=e.currentTarget.value;foeTeam=i===''?null:Storage.teams[+i]||null;};
const renderTeams=MainMenuRoom.prototype.renderTeams;
// The format menu re-renders only the team button: refresh the opponent menu and rating line too.
MainMenuRoom.prototype.renderTeams=function(){const out=renderTeams.apply(this,arguments);const menu=this;if(menu===window.app?.rooms?.['']&&menu.$)queueMicrotask(()=>offlineMenu(menu));return out;};
// Elo after each of your last games (up to 60), newest on the right. A new rating is a flat line.
function eloLine(history,h=36){
  const v=history.length>1?history:[history[0],history[0]],low=Math.min(...v),high=Math.max(...v),mid=(low+high)/2,half=Math.max(high-low,40)/2,W=240,x=i=>6+i/(v.length-1)*(W-12),y=e=>5+(1-(e-mid+half)/(2*half))*(h-10);
  const pts=v.map((e,i)=>`${x(i).toFixed(1)},${y(e).toFixed(1)}`).join(' ');
  return `<svg class="or-line" viewBox="0 0 ${W} ${h}" role="img" aria-label="Elo over your last ${history.length-1} games, from ${Math.round(v[0])} to ${Math.round(v.at(-1))}"><polyline points="${pts}"/><circle cx="${x(v.length-1)}" cy="${y(v.at(-1)).toFixed(1)}" r="3"/></svg>`;
}
// The main menu is Showdown's own. What needs its server is taken out, and the bot's settings use the same labels and buttons.
function offlineMenu(menu) {
  const format=menu.$('button[name=format]').val()||'', search=menu.$('button[name=search]');
  search.html('<strong>Battle!</strong><br /><small>Play against the bot</small>');
  const r=ratingFor(format), n=r.w+r.l+r.t;
  // Your rating, in the same kind of box as the team above it. It opens the ladder.
  const rate=n?`${Math.round((r.w+r.t/2)/n*100)}%`:'–';
  menu.$('.offline-rating').remove(); search.closest('p').after(`<p class="offline-rating"><label class="label">Your rating:</label><button class="select" name="offlineLadder" aria-label="Your rating: ${Math.round(r.elo)}. Open the ladder"><span class="or-row"><span><strong>${Math.round(r.elo)}</strong><small>Elo</small></span><span><strong>${current(r).gxe.toFixed(1)}%</strong><small>GXE</small></span><span><strong>${rate}</strong><small>${n?`${r.w}W ${r.l}L`:'Win rate'}</small></span></span>${eloLine(r.history)}</button></p>`);
  menu.$('input[name=private]').closest('p').remove();
  menu.$('button[value=ladder]').attr({name:'offlineLadder',value:''}); menu.$('button[value=battles]').attr({name:'offlineWatch',value:''});
  menu.$('button[value="/smogtours"],button[name=finduser],button[value="/friends"],button[value=resources],button[value="/resources"]').closest('p').remove();
  menu.$('.rightmenu,.activitymenu,.mainmenufooter small').empty();
  menu.$('.menugroup').filter((_,g)=>!g.querySelector('button,select,a,input')).remove();
  // The AI's competitive opponent pool is intentionally private to the engine.
  // Do not expose those teams in Storage, Teambuilder, or a main-menu selector.
  menu.$('select[name=offlineOpponent]').closest('p').remove();
  if(!menu.$('.offline-home').length) menu.$('button[name=offlineWatch],button[name=offlineLadder]').last().closest('.menugroup').append('<p class="offline-home"><button class="button mainmenu6" name="offlineHome">My site</button></p>');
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
  if(!watch&&format!=='gen9ou'&&!window.BattleFormats[format]?.team&&(index===''||!Storage.teams[index])) return fail('Please select a team first.');
  remember(menu);
  packedTeam=watch?'':(Storage.teams[index]?.team||''); teamName=packedTeam&&format!=='gen9randombattle'?Storage.teams[index].name:'';

  start(format,{mode:watch?'watch':'play'});
}
// ---- single player: leave out what only works on the online service ----
const BattleRoom=window.BattleRoom, noRooms=id=>id==='rooms'||id==='lobby'||id==='resources';
for(const name of ['addRoom','joinRoom']){const native=App.prototype[name];App.prototype[name]=function(id,...rest){return noRooms(id)?undefined:native.call(this,id,...rest);};}
{const style=document.createElement('style');style.textContent=`
#header .userbar .username,#header .userbar button[name=openSounds],#personal-home,.ps-popup button[name=register],.ps-popup button[name=changepassword],.ps-popup button[name=logout],button[name=replacePlayer],#header .tabbar a[href$="/rooms"],#header a.button[href="/rooms"],
.battle-log-add,.battle-userlist,.userlist,.userlist-minimized,button[name=saveReplay],body.offline-watch .timerbutton,
.mainmenufooter small{display:none!important}
.battle-log{bottom:0!important}.battle-log.hasuserlist{top:32px}
.menugroup .offline-foe select.button{display:block;width:100%;max-width:100%;margin:0;box-sizing:border-box;font-size:10pt}
.menugroup .offline-rating button.select{display:block;width:100%;height:auto;padding:5px 6px 3px;box-sizing:border-box;text-align:center}.menugroup .offline-rating button.select:before,.menugroup .offline-rating button.select:after{display:none}
.or-row{display:flex;justify-content:space-around}.or-row>span{display:block;flex:1 1 0}.or-row strong,.or-row small{display:block;line-height:1.25;font-weight:normal;font-size:8pt}.or-row strong{font-weight:bold;font-size:11pt}
.or-line{display:block;width:100%;height:auto;margin-top:2px}.or-line polyline{fill:none;stroke:#3a7bc8;stroke-width:2;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}.or-line circle{fill:#3a7bc8}.dark .or-line polyline{stroke:#7fb2f0}.dark .or-line circle{fill:#7fb2f0}
.offline-sets{margin:10px 8px 14px;font-size:12px;clear:both}.offline-sets>summary{cursor:pointer;padding:8px 2px;font-weight:bold;font-size:13px}
.offline-sets .os{display:grid;grid-template-columns:44px minmax(0,1fr);gap:2px 8px;padding:8px 0;border-top:1px solid rgba(128,128,128,.35);line-height:1.5}
.offline-sets .os.out{opacity:.72}.offline-sets b.known{text-decoration:underline;text-underline-offset:2px}.offline-sets small{opacity:.75}.offline-sets ul{list-style:none;margin:2px 0 0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(128px,1fr));gap:0 10px}`;document.head.append(style);}
const updateControls=BattleRoom.prototype.updateControls;
BattleRoom.prototype.updateControls=function(){
  const out=updateControls.apply(this,arguments);
  if(this.id!==roomid||!this.$controls)return out;
  waitingControls(this); showPredictions(this); if(this.battle.ended&&game?.review&&mode==='play'&&!this.$controls.find('.offline-review').length)this.$controls.find('button[name=closeAndRematch]').after(` <a class="button offline-review" href="./review.html?game=${encodeURIComponent(game.review)}"><strong>Review</strong><br /><small>(analysis of this game)</small></a>`);
  return out;
};
const updateForPlayer=BattleRoom.prototype.updateControlsForPlayer;
BattleRoom.prototype.updateControlsForPlayer=function(){const out=updateForPlayer.apply(this,arguments);if(this.id===roomid&&this.$controls){waitingControls(this);showPredictions(this);}return out;};
// The Ladder button: your ratings in every format, and your last games.
// Teambuilder rows start with the format's id and the folder, which pushes the name off a phone's screen.
{const teamList=TeambuilderRoom.prototype.updateTeamList;TeambuilderRoom.prototype.updateTeamList=function(){const out=teamList.apply(this,arguments);this.$('.teamlist .team strong span').each((_,s)=>{s.textContent=s.textContent.replace('['+CHAMPIONS_FORMAT+']','VGC:').replace('[gen9ou]','OU:').replace('Ready-made teams/','');});return out;};}
const LadderPopup=window.Popup.extend({type:'semimodal',initialize(){
  const e=BattleLog.escapeHTML,rows=[[OTS,'VGC OTS'],[CTS,'VGC CTS'],['gen9ou','OU'],['gen9randombattle','Random Battle']].map(([f,n])=>{const r=ratingFor(f),c=current(r),k=r.w+r.l+r.t;return `<tr><td>${n}</td><td><strong>${Math.round(r.elo)}</strong></td><td>${botRating(f).elo}</td><td>${Math.round(r.peak)}</td><td>${c.gxe.toFixed(1)}%</td><td style="white-space:nowrap">${k?`${Math.round((r.w+r.t/2)/k*100)}% (${r.w}–${r.l})`:'–'}</td></tr>`;}).join('');
  // A line for each format you have played.
  const charts=[[OTS,'OTS'],[CTS,'CTS'],['gen9ou','OU'],['gen9randombattle','Random Battle']].map(([f,n])=>[n,ratingFor(f).history]).filter(([,h])=>h.length>1).map(([n,h])=>`<p class="or-chart"><strong>${n}</strong> <small>last ${h.length-1} ${h.length===2?'game':'games'}, ${Math.round(Math.min(...h))} to ${Math.round(Math.max(...h))}</small>${eloLine(h,48)}</p>`).join('');
  const mine=Object.entries(byTeam()).filter(([,t])=>Array.isArray(t)).map(([k,t])=>{const n=t[0]+t[1]+t[2];return {k,t,n,p:(t[0]+t[2]/2)/n};}).filter(x=>x.n).sort((a,b)=>b.n-a.n||b.p-a.p).slice(0,12);
  const teams=mine.length?`<h3>Your teams</h3><div class="ladder"><table><tr><th>Team</th><th>Won</th><th>Lost</th><th>Win rate</th></tr>${mine.map(x=>`<tr><td>${e(x.k.slice(x.k.indexOf('|')+1))} <small>${x.k.split('|')[0]}</small></td><td>${x.t[0]}</td><td>${x.t[1]}</td><td>${Math.round(x.p*100)}%</td></tr>`).join('')}</table></div>`:'';
  let games=[];try{games=JSON.parse(localStorage.getItem(GAMES_KEY)||'[]');}catch{}
  const list=(Array.isArray(games)?games:[]).filter(g=>g?.id).map(g=>`<li><a href="./review.html?game=${encodeURIComponent(g.id)}">${g.result==='win'?'Won':g.result==='loss'?'Lost':'Tied'}</a> <small>${e(new Date(g.at).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}))}</small></li>`).join('');
  this.$el.html(`<h3>Ladder</h3><div style="overflow-x:auto"><div class="ladder"><table><tr><th>Format</th><th>Elo</th><th>Bot</th><th>Peak</th><th>GXE</th><th>Win rate</th></tr>${rows}</table></div></div>${charts}${teams}<p><small>You against the bot, rated with Showdown’s formulas. The bot’s ratings are estimates. Random Battle runs higher, as it does on the real ladder.</small></p>${list?`<h3>Your last VGC games</h3><ul>${list}</ul>`:''}<p class="buttonbar"><button name="close" class="button"><strong>Close</strong></button></p>`);
}});
function waitingControls(room){
  // Showdown's own "Waiting for opponent... Cancel", taken away once both sides have chosen and it can do nothing.
  if(!held)room.$controls.find('button[name=undoChoice]').remove();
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

if('serviceWorker' in navigator&&!location.hostname.endsWith('androidplatform.net')) {
  navigator.serviceWorker.register('/sw.js').catch(e=>{state.cacheError=e.message;});
  // A new version of the site took over: load it, but never in the middle of a battle.
  let stale=false; const had=!!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange',()=>{stale=had;});
  setInterval(()=>{if(stale&&!state.busy&&(!roomid||state.ended||state.aborted)&&window.app.curRoom?.id===''&&!window.app.popups?.length)location.reload();},1500);
}
Object.defineProperty(window,'offlinePractice',{value:{
  snapshot:()=>JSON.parse(JSON.stringify({...state,roomid,mode,client:'smogon/pokemon-showdown-client'})),
  warmAssets:()=>battleAssets.snapshot(),
}});

