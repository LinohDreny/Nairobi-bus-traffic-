// InferenceEngine.js — hybrid neuro-symbolic controller brain.
// Forward chaining + certainty factors + non-monotonic defaults + explicit conflict resolution.
// Pure JS (no DOM): runs in Node, the main thread, or a Web Worker.
import { CONFIG as C } from './config.js';
import { JX } from './Sim.js';

export const KEEP = 0, SWITCH = 1;
const FACT_THRESHOLD = 0.2;                       // MYCIN-style "believed" threshold
const OPS = { '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b,
              '>=': (a, b) => a >= b, '==': (a, b) => a === b, '!=': (a, b) => a !== b };

// MYCIN certainty-factor combination for two pieces of evidence about the same fact
export function combineCF(a, b) {
  if (a >= 0 && b >= 0) return a + b * (1 - a);
  if (a <= 0 && b <= 0) return a + b * (1 + a);
  return (a + b) / (1 - Math.min(Math.abs(a), Math.abs(b)));
}

// ---------------------------------------------------------------------------
// PERCEPTION: turns raw sim + ML output into numeric percepts and base facts.
// This is the ML -> symbolic bridge: Q-value gaps become facts with certainty factors.
// ---------------------------------------------------------------------------
export function buildPercepts(sim, rlCache, rlFresh, K) {
  const N = sim.junctions.length;
  return sim.junctions.map((J, j) => {
    const ns = J.queues[0] + J.queues[1], ew = J.queues[2] + J.queues[3];
    const fault = J.sensorFault;
    const nums = {
      phase: J.phase, timeInPhase: J.timeInPhase, clearance: J.clearance,
      nsQueue: fault ? 0 : ns, ewQueue: fault ? 0 : ew,
      curQueue: fault ? 0 : (J.phase === 0 ? ns : ew), otherQueue: fault ? 0 : (J.phase === 0 ? ew : ns),
      ewMinusNs: fault ? 0 : ew - ns,
      downstreamEwQueue: (!fault && j < N - 1) ? sim.junctions[j + 1].queues[2] + sim.junctions[j + 1].queues[3] : 0,
      greenNS: J.isGreen(0) ? 1 : 0, greenEW: J.isGreen(2) ? 1 : 0,
      ambEta: Infinity, ambLead: 0, ambDist: Infinity, ambInBox: 0, ambQueueAhead: 0,
    };
    const facts = [{ name: fault ? 'sensor_fault' : 'sensor_ok', cf: 1 }];

    // ---- ambulance detection (V2X / siren sensor, CF 0.95) ----
    let best = null, passed = false;
    for (const a of sim.ambulances) {
      if (a.done) continue;
      const dist = (JX(j) - a.x) * a.dir;                // >0 ahead, <0 behind
      if (dist > -15 && dist < C.STOP_LINE - 1) nums.ambInBox = 1;
      if (dist >= C.STOP_LINE - 1) {
        const eta = Math.max(0, dist - C.STOP_LINE) / C.AMB_SPEED;
        if (!best || eta < best.eta) best = { eta, dist, dir: a.dir };
      } else if (dist <= -15 && dist > -100) passed = true;
    }
    if (best) {
      nums.ambEta = best.eta; nums.ambDist = best.dist;
      nums.ambQueueAhead = J.queues[best.dir > 0 ? 2 : 3];
      const flush = nums.ambQueueAhead / C.DISCHARGE_RATE;
      nums.ambLead = Math.min(K.AMB_LEAD_CAP, C.ALL_RED + flush + K.AMB_LEAD_MARGIN);
      facts.push({ name: 'amb_detected', cf: 0.95 });
    }
    if (nums.ambInBox) facts.push({ name: 'amb_detected', cf: 0.95 });
    if (passed) facts.push({ name: 'amb_passed', cf: 0.95 });

    // ---- ML -> logic: Q-value gap becomes a fact with a certainty factor ----
    let rl = null;
    if (rlFresh && rlCache && !fault) {
      const [qKeep, qSwitch] = rlCache[j].q;
      const gap = qSwitch - qKeep;
      const cf = Math.tanh(Math.abs(gap) / K.RL_CF_SCALE);
      rl = { q: [qKeep, qSwitch], gap, cf, state: rlCache[j].s };
      if (cf < K.RL_CF_MIN) facts.push({ name: 'rl_uncertain', cf: 1 });
      else facts.push({ name: gap > 0 ? 'rl_suggests_switch' : 'rl_suggests_keep', cf });
    }
    return { nums, facts, rl };
  });
}

// ---------------------------------------------------------------------------
// ENGINE
// ---------------------------------------------------------------------------
export class InferenceEngine {
  constructor(kb) {
    this.kb = kb;
    this.K = { ...C, ...kb.constants };
    this.rules = kb.rules.map((r, i) => ({ ...r, index: i, specificity: r.if.length + (r.unless?.length || 0) }));
    this.persist = [];          // per-junction persistent beliefs (survive across cycles until retracted)
    this.prevBeliefs = [];      // per-junction tracked beliefs from last cycle
    this.cycle = 0;
  }

  get ruleCount() { return this.rules.length; }
  resolve(v) { return (typeof v === 'string' && v[0] === '$') ? this.K[v.slice(1)] : v; }

  evalCond(c, nums, wm) {
    if (c.fact) {
      const f = wm.get(c.fact);
      const th = this.resolve(c.minCf) ?? FACT_THRESHOLD;
      const present = !!f && f.cf >= th;
      return c.not ? { ok: !present, cf: 1 } : { ok: present, cf: present ? f.cf : 0 };
    }
    const lhs = nums[c.num];
    const rhs = c.ref ? nums[c.ref] : this.resolve(c.value);
    return { ok: OPS[c.op](lhs, rhs), cf: 1 };
  }

  match(r, nums, wm) {
    let minCf = 1;
    for (const c of r.if) { const e = this.evalCond(c, nums, wm); if (!e.ok) return { ok: false }; minCf = Math.min(minCf, e.cf); }
    const blockers = [];
    for (const c of r.unless) if (this.evalCond(c, nums, wm).ok) blockers.push(c.fact || c.num);
    if (blockers.length) return { ok: false, blockedBy: blockers };
    return { ok: true, minCf };
  }

  // conflict resolution order: priority > specificity > CF > recency
  static cmp(a, b) {
    return (b.priority - a.priority) || (b.specificity - a.specificity) || (b.cf - a.cf) || (b.seq - a.seq);
  }

  infer(percepts) {
    this.cycle++;
    return { cycle: this.cycle, decisions: percepts.map((p, j) => this.inferJunction(j, p)) };
  }

  inferJunction(j, p) {
    const persist = (this.persist[j] ||= new Map());
    const wm = new Map();                                   // working memory: name -> {cf, source}
    for (const f of p.facts) wm.set(f.name, { cf: f.cf, source: 'percept' });
    for (const [n, cf] of persist) wm.set(n, { cf, source: 'persistent' });

    const fired = [], proposals = [], retracted = new Map(), defaultBlocks = new Map(), done = new Set();
    let seq = 0;

    for (;;) {                                              // match -> select -> fire until quiescence
      const agenda = [];
      for (const r of this.rules) {
        if (done.has(r.id)) continue;
        const m = this.match(r, p.nums, wm);
        if (m.ok) agenda.push({ r, cf: r.cf * m.minCf, priority: r.priority, specificity: r.specificity, seq: -r.index });
        else if (m.blockedBy) defaultBlocks.set(r.id, m.blockedBy);
      }
      if (!agenda.length) break;
      agenda.sort(InferenceEngine.cmp);
      const { r, cf } = agenda[0];
      done.add(r.id);
      const produced = [];
      for (const act of r.then) {
        if (act.assert) {
          if (retracted.has(act.assert)) continue;           // a retraction this cycle blocks re-assertion
          const old = wm.get(act.assert);
          const newCf = old ? combineCF(old.cf, cf) : cf;
          wm.set(act.assert, { cf: newCf, source: r.id });
          if (act.persist) persist.set(act.assert, newCf);
          produced.push(`+${act.assert} (CF ${newCf.toFixed(2)})`);
        } else if (act.retract) {
          if (wm.has(act.retract) || persist.has(act.retract)) produced.push(`-${act.retract}`);
          wm.delete(act.retract); persist.delete(act.retract); retracted.set(act.retract, r.id);
        } else if (act.cmd) {
          proposals.push({ ruleId: r.id, name: r.name, cmd: act.cmd, phase: act.phase, priority: r.priority,
                           specificity: r.specificity, cf, seq: seq++ });
          produced.push(`cmd:${act.cmd}${act.phase !== undefined ? '(' + (act.phase ? 'EW' : 'NS') + ')' : ''}`);
        }
      }
      fired.push({ ruleId: r.id, name: r.name, group: r.group, cf, produced, explain: r.explain });
    }

    // ---- conflict resolution among command proposals ----
    const toAction = c => c.cmd === 'switch' ? SWITCH
      : c.cmd === 'switch_to' ? (c.phase === p.nums.phase ? KEEP : SWITCH) : KEEP;
    const sorted = [...proposals].sort(InferenceEngine.cmp);
    const winner = sorted[0] || null;
    let action = winner ? toAction(winner) : KEEP;
    const conflicts = sorted.map(c => {
      const a = toAction(c);
      let outcome = c === winner ? 'WINNER' : a === action ? 'agrees' : null;
      if (!outcome) {
        const w = winner;
        const why = c.priority !== w.priority ? `priority ${w.priority} > ${c.priority}`
          : c.specificity !== w.specificity ? `specificity ${w.specificity} > ${c.specificity}`
          : c.cf !== w.cf ? `CF ${w.cf.toFixed(2)} > ${c.cf.toFixed(2)}` : 'recency';
        outcome = `overruled by ${w.ruleId} (${why})`;
      }
      return { ruleId: c.ruleId, name: c.name, cmd: c.cmd, action: a === SWITCH ? 'SWITCH' : 'KEEP',
               priority: c.priority, cf: c.cf, outcome };
    });

    // ---- FOPL integrity constraints: independent verification layer (defence in depth) ----
    const vetoes = this.checkConstraints(action, p.nums, wm);
    if (vetoes.length) action = KEEP;

    // ---- belief revision log (tracked default / exception beliefs) ----
    const tracked = this.kb.trackedBeliefs || [];
    const now = new Set(tracked.filter(n => wm.has(n) && wm.get(n).cf >= FACT_THRESHOLD));
    const prev = this.prevBeliefs[j] || new Set();
    const revisions = [];
    for (const n of prev) if (!now.has(n)) {
      const byRule = retracted.get(n);
      const blockers = [...defaultBlocks.values()].flat();
      revisions.push({ belief: n, change: 'RETRACTED', because: byRule ? `rule ${byRule}` : (blockers.length ? `exception: ${[...new Set(blockers)].join(', ')}` : 'support lost') });
    }
    for (const n of now) if (!prev.has(n)) revisions.push({ belief: n, change: 'ADDED', because: wm.get(n).source });
    this.prevBeliefs[j] = now;

    const beliefs = [...wm].filter(([, v]) => v.cf >= FACT_THRESHOLD).map(([name, v]) => ({ name, cf: v.cf, source: v.source }));
    return { j, action: action === SWITCH ? 'SWITCH' : 'KEEP', switch: action === SWITCH, winner, conflicts, fired,
             beliefs, revisions, vetoes, rl: p.rl, nums: p.nums };
  }

  checkConstraints(action, nums, wm) {
    const v = [];
    const sw = action === SWITCH;
    const def = id => this.kb.constraints.find(c => c.id === id);
    if (nums.greenNS && nums.greenEW) v.push(def('C1'));
    if (sw && nums.clearance > 0) v.push(def('C2'));
    if (sw && nums.ambInBox) v.push(def('C3'));
    if (sw && nums.timeInPhase < this.K.MIN_GREEN && !wm.has('emergency_mode') && !wm.has('min_green_waived')) v.push(def('C4'));
    return v.filter(Boolean).map(c => ({ id: c.id, fopl: c.fopl, text: c.text }));
  }
}

// readable "WHY / HOW" proof trace — the 3D XAI board will render exactly this data
export function formatTrace(d) {
  const L = [];
  L.push(`J${d.j}: ${d.action}  (phase ${d.nums.phase ? 'EW' : 'NS'}, ${d.nums.timeInPhase}s, qNS=${d.nums.nsQueue} qEW=${d.nums.ewQueue})`);
  if (d.rl) L.push(`  ML : Q[keep]=${d.rl.q[0].toFixed(2)} Q[switch]=${d.rl.q[1].toFixed(2)} gap=${d.rl.gap.toFixed(2)} -> CF ${d.rl.cf.toFixed(2)}`);
  for (const f of d.fired) L.push(`  fire ${f.ruleId} ${f.name} [CF ${f.cf.toFixed(2)}] ${f.produced.join(' ')}`);
  for (const c of d.conflicts) L.push(`  cmd  ${c.ruleId} ${c.cmd}->${c.action} p${c.priority} CF ${c.cf.toFixed(2)}: ${c.outcome}`);
  for (const r of d.revisions) L.push(`  BELIEF ${r.change} ${r.belief} because ${r.because}`);
  for (const v of d.vetoes) L.push(`  VETO ${v.id}: ${v.fopl}`);
  return L.join('\n');
}
