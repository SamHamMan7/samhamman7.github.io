// openVGCengine (HibikiDev, MIT licence: https://github.com/HibikiDev/openVGCengine) for the browser: a port of
// trainer/vgc_trainer/showdown/requests.py. RequestMasks turns a Showdown request into the policy's per-slot action
// bitmasks (4 targets x 4 moves, 4 switches, pass), the gimmick codes, the forced-switch count, and turns the policy's
// actions back into the /choose text.
import { toId, split1 } from './tracker.js';

export const TARGET_FOE_A = 0, TARGET_FOE_B = 1, TARGET_ALLY = 2, TARGET_SELF = 3;
export const SWITCH_BASE = 16, PASS_ACTION = 20, SLOT_ACTIONS = 21;
export const KIND_MEGA = 1, KIND_Z = 2, KIND_ULTRA = 3, KIND_TERA = 4, KIND_DYNAMAX = 5;

export const CHOOSABLE = {
  none: [TARGET_SELF],
  adjacent: [TARGET_FOE_A, TARGET_FOE_B, TARGET_ALLY],
  adjacentfoe: [TARGET_FOE_A, TARGET_FOE_B],
  adjacentally: [TARGET_ALLY],
  allyorself: [TARGET_ALLY, TARGET_SELF],
};

export const REQUEST_TARGET = {
  normal: 'adjacent', any: 'adjacent', adjacentFoe: 'adjacentfoe', adjacentAlly: 'adjacentally', adjacentAllyOrSelf: 'allyorself',
};

const reqTarget = (t) => (Object.prototype.hasOwnProperty.call(REQUEST_TARGET, t) ? REQUEST_TARGET[t] : 'none');

function maxTargets(mx) {
  return CHOOSABLE[reqTarget(mx.target ?? '')];
}

function choiceClass(ve, mv) {
  if ('target' in mv) return reqTarget(mv.target);
  return ve.move_choice_target(ve.lookup('move', mv.id));
}

const nameOf = (ident) => {
  const p = split1(ident, ': ');
  if (p.length < 2) throw new Error(`bad ident ${ident}`);
  return toId(p[1]);
};

const fainted = (p) => {
  const head = p.condition.split(' ')[0];
  return head === '0' || head === '0fnt' || p.condition.endsWith('fnt');
};

export class RequestMasks {
  /** request: the Showdown request; bringNames: the 4 brought mons' sheet names, in bring order; tracker: optional. */
  constructor(ve, request, bringNames, tracker = null) {
    this.ve = ve;
    this.shadow_tagged = tracker ? (slot) => tracker.shadow_tagged(slot) : () => false;
    this.imprisoned = tracker ? tracker.imprisoned() : new Set();
    this.request = request;
    this.bring = bringNames.map((n) => toId(n));
    this.actions = [0, 0];
    this.mega = [false, false];
    this.gimmick = [0, 0];
    this.forced = [0, 0];
    this.kind = [0, 0];
    this.z_target = [new Map(), new Map()];
    this.min_switches = 0;
    this.to_move = !!request && !request.wait && !request.teamPreview;
    if (!this.to_move) return;
    const party = request.side.pokemon;
    this.party_names = party.map((p) => nameOf(p.ident));
    if (request.forceSwitch && request.forceSwitch.length) this._switch_request(party, request.forceSwitch);
    else for (const slot of [0, 1]) this._turn_slot(slot, party, request.active || []);
  }

  gimmick_codes() {
    const code = (s, a) => {
      const state = (this.forced[s] >>> a) & 1 ? 2 : (this.gimmick[s] >>> a) & 1 ? 1 : 0;
      return state ? state + 4 * this.kind[s] : 0;
    };
    return [0, 1].map((s) => Array.from({ length: SLOT_ACTIONS }, (_, a) => code(s, a)));
  }

  _k(p) {
    const k = this.bring.indexOf(nameOf(p.ident));
    if (k < 0) throw new Error(`${nameOf(p.ident)} is not in the bring`);
    return k;
  }

  _allow(slot, action) {
    this.actions[slot] |= 1 << action;
  }

  _switch_request(party, force) {
    const owed = [!!force[0], force.length > 1 ? !!force[1] : false];
    const reviving = [0, 1].map((s) => owed[s] && s < party.length && !!party[s].reviving);
    const bench = party.filter((p) => !p.active && !fainted(p));
    const asked = owed.filter(Boolean).length;
    const required = Math.min(asked, bench.length);
    this.min_switches = required;
    for (const s of [0, 1]) {
      if (!owed[s] || asked > required) this._allow(s, PASS_ACTION);
      if (owed[s]) {
        for (const p of party) {
          const candidate = reviving[s] ? fainted(p) : !p.active && !fainted(p);
          if (candidate) this._allow(s, SWITCH_BASE + this._k(p));
        }
      }
    }
  }

  _turn_slot(slot, party, active) {
    const ve = this.ve;
    if (slot >= party.length || fainted(party[slot]) || slot >= active.length || !active[slot] || party[slot].commanding) {
      this._allow(slot, PASS_ACTION);
      return;
    }
    const a = active[slot];
    const moves = a.moves || [];
    const maxes = (a.maxMoves || {}).maxMoves || [];
    if ((moves.length === 1 && !('pp' in moves[0])) || (moves.length === 1 && moves[0].id === 'struggle')) {
      this._allow(slot, 0 * 4 + TARGET_SELF);
    } else if (maxes.length && !a.canDynamax) {
      if (moves.some((mv) => !mv.disabled)) {
        maxes.slice(0, moves.length).forEach((mx, i) => {
          if (!mx.disabled) for (const t of maxTargets(mx)) this._allow(slot, i * 4 + t);
        });
      } else this._allow(slot, 0 * 4 + TARGET_SELF);
    } else {
      let usable = false;
      const plain = new Array(moves.length).fill(false);
      moves.forEach((mv, i) => {
        if (mv.disabled || (a.maybeDisabled && this.imprisoned.has(ve.lookup('move', mv.id)))) return;
        usable = plain[i] = true;
        for (const t of CHOOSABLE[choiceClass(ve, mv)]) this._allow(slot, i * 4 + t);
      });
      if (usable) {
        const forme = !!(a.canMegaEvo || a.canUltraBurst);
        const zs = a.canZMove || [];
        if (a.canDynamax && maxes.length) {
          this.kind[slot] = KIND_DYNAMAX;
          const plainActions = this.actions[slot];
          maxes.slice(0, moves.length).forEach((mx, i) => {
            if (mx.disabled) return;
            for (const t of maxTargets(mx)) {
              const bit = 1 << (i * 4 + t);
              this.gimmick[slot] |= bit;
              if (!(plainActions & bit)) this.forced[slot] |= bit;
            }
          });
        } else if (forme || a.canTerastallize) {
          this.kind[slot] = a.canUltraBurst ? KIND_ULTRA : forme ? KIND_MEGA : KIND_TERA;
          this.gimmick[slot] = this.actions[slot] & ((1 << SWITCH_BASE) - 1);
        } else if (zs.some(Boolean)) {
          this.kind[slot] = KIND_Z;
          zs.slice(0, moves.length).forEach((z, i) => {
            if (!z) return;
            this.z_target[slot].set(i, z.target ?? '');
            const cls = choiceClass(ve, moves[i]);
            const untargeted = reqTarget(z.target ?? '') === 'none' && cls !== 'none';
            const targets = untargeted ? [TARGET_FOE_A] : CHOOSABLE[cls];
            for (const t of targets) {
              const bit = 1 << (i * 4 + t);
              this.gimmick[slot] |= bit;
              if (!plain[i]) this.forced[slot] |= bit;
            }
          });
        }
        this.mega[slot] = this.kind[slot] !== 0;
      } else {
        this._allow(slot, 0 * 4 + TARGET_SELF);
        const forme = !!(a.canMegaEvo || a.canUltraBurst);
        if (forme || a.canTerastallize) {
          this.kind[slot] = a.canUltraBurst ? KIND_ULTRA : forme ? KIND_MEGA : KIND_TERA;
          this.gimmick[slot] = 1 << (0 * 4 + TARGET_SELF);
          this.mega[slot] = true;
        }
      }
    }
    if (!a.trapped && !(a.maybeTrapped && this.shadow_tagged(slot))) {
      for (const p of party) if (!p.active && !fainted(p)) this._allow(slot, SWITCH_BASE + this._k(p));
    }
  }

  /** RequestMasks.choice: [[action, mega], [action, mega]] -> "move 1 2, switch 3" (the /choose text). */
  choice(actions) {
    const ve = this.ve;
    if (!this.to_move) return '';
    const parts = [];
    actions.forEach(([action, mega], slot) => {
      if (action === PASS_ACTION) parts.push('pass');
      else if (action >= SWITCH_BASE) {
        const k = this.party_names.indexOf(this.bring[action - SWITCH_BASE]);
        if (k < 0) throw new Error(`${this.bring[action - SWITCH_BASE]} is not in the party`);
        parts.push(`switch ${k + 1}`);
      } else {
        const m = Math.floor(action / 4);
        let t = action % 4;
        const act = (this.request.active || [])[slot];
        const move = act.moves[m];
        let cls = 'target' in move ? ve.move_choice_target(ve.lookup('move', move.id)) : 'none';
        if (act.maxMoves && (!act.canDynamax || (mega && this.kind[slot] === KIND_DYNAMAX))) {
          const mx = act.maxMoves.maxMoves[m];
          cls = reqTarget(mx.target ?? '');
        }
        let s = `move ${m + 1}`;
        const ztgt = mega && this.kind[slot] === KIND_Z ? (this.z_target[slot].has(m) ? this.z_target[slot].get(m) : null) : null;
        if (ztgt !== null && reqTarget(ztgt) === 'none') {
          t = null;
          cls = 'none';
        } else if (ztgt !== null && t === TARGET_SELF && cls === 'none') t = TARGET_FOE_A;
        if (t === TARGET_FOE_A) s += ' 1';
        else if (t === TARGET_FOE_B) s += ' 2';
        else if (t === TARGET_ALLY) s += ` -${2 - slot}`;
        else if (cls === 'allyorself') s += ` -${slot + 1}`;
        if (mega) s += { [KIND_Z]: ' zmove', [KIND_ULTRA]: ' ultra', [KIND_TERA]: ' terastallize', [KIND_DYNAMAX]: ' dynamax' }[this.kind[slot]] ?? ' mega';
        parts.push(s);
      }
    });
    let out = parts;
    if (this.request.forceSwitch && this.request.forceSwitch.length) out = parts.filter((_, s) => this.request.forceSwitch[s]);
    return out.join(', ');
  }
}

/** requests.describe_action */
export function describeAction(action, moves, foe, ally, bring, mega = false) {
  if (action === PASS_ACTION) return 'pass';
  if (action >= SWITCH_BASE) {
    const k = action - SWITCH_BASE;
    return `switch ${k < bring.length ? bring[k] : `#${k + 1}`}`;
  }
  const m = Math.floor(action / 4), t = action % 4;
  let s = m < moves.length && moves[m] ? moves[m] : `move ${m + 1}`;
  if (t === TARGET_FOE_A || t === TARGET_FOE_B) s += ` -> ${foe[t] || ['foe A', 'foe B'][t]}`;
  else if (t === TARGET_ALLY) s += ` -> ${ally || 'ally'}`;
  return s + (mega ? ' +mega' : '');
}

/** requests.team_choice */
export function teamChoice(bring) {
  return 'team ' + bring.map((i) => String(i + 1)).join('');
}
