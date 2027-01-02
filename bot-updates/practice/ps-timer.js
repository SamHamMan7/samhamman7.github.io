// The optional battle timer, with Showdown's own numbers (server/room-battle.ts and the VGC Timer rule). Only you have a
// clock: the bot answers on its own. No page code here, so tests can run it.
//   VGC: 7 minutes in all after 90 seconds for team preview, 55 seconds a turn. A turn that runs out is chosen for you.
//   Singles: 2:30 in all plus a minute at the start, 10 seconds back each turn. Running out loses the game.
export const RULES={vgc:{starting:420,grace:90,add:0,turn:55,first:90,auto:true},singles:{starting:150,grace:60,add:10,turn:150,first:150,auto:false}};
export class TurnClock{
 /** say(text): an |inactive| line. timeout('auto' | 'lose'): your time is up. */
 constructor(rules,{say,timeout}){Object.assign(this,{rules,say,timeout,on:false,ticking:false,first:true,total:rules.starting+rules.grace,turn:0});}
 tell(){const grace=Math.max(0,this.total-this.rules.starting);this.say(`Time left: ${this.turn} sec this turn | ${this.total-grace} sec total${grace?` | ${grace} sec grace`:''}`);}
 set(on){if(this.on===on)return;this.on=on;if(!on||!this.ticking)return;if(!this.turn)this.deal();this.tell();}
 deal(){this.turn=Math.min(this.total,this.first?this.rules.first:this.rules.turn);}
 /** A new question for you. mid: a replacement in the middle of a turn. */
 request({mid=false}={}){
  if(!this.first&&this.on)this.total=Math.min(this.total+(mid?Math.min(this.rules.add,5):this.rules.add),this.rules.starting);
  this.ticking=true;this.deal();this.first=false;if(this.on)this.tell();
 }
 /** You have chosen; back: you took it back. The same turn's time goes on. */
 sent(){this.ticking=false;} back(){this.ticking=true;if(this.on)this.tell();}
 end(){this.ticking=false;this.on=false;}
 tick(seconds=1){
  for(;seconds>0&&this.on&&this.ticking;seconds--){
   this.total--;this.turn--;
   if(this.turn>0){if([30,20,15,10,5].includes(this.turn))this.say(`You have ${this.turn} seconds left.`);continue;}
   this.ticking=false;this.timeout(this.rules.auto&&this.total>0?'auto':'lose');
  }
 }
}
/** Whole seconds since `last`, keeping the rest for next time. Nothing passes while the page is hidden or just woke up. */
export function sinceTick(now,last,hidden){const gone=(now-last)/1000;if(hidden||!last||gone>5)return {seconds:0,last:now};const seconds=Math.floor(gone);return {seconds,last:last+seconds*1000};}
