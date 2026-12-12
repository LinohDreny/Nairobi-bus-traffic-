// sim-host.js — DOM-free runtime: owns the Sim, RL agents, rule engine and ticking.
// Runs inside a Web Worker (sim-worker.js) or, as a fallback, directly on the main thread.
import { CONFIG as C } from './config.js';
import { Sim, encodeState } from './Sim.js';
import { MultiAgentTrainer } from './MLModel.js';
import { InferenceEngine } from './InferenceEngine.js';
import { HybridController } from './Controller.js';

const ascii = s => String(s).replace(/[^\x20-\x7e]/g, '?');
const EDITABLE_CONSTS = ['MIN_GREEN', 'ALL_RED', 'FIXED_GREEN', 'MAX_GREEN', 'EMERGENCY_MIN_TIME', 'AMB_LEAD_MARGIN', 'AMB_APPROACH_ETA', 'RL_CF_MIN', 'GAP_OUT_WAIT', 'STARVATION_QUEUE'];

export class SimHost {
  constructor(post) {
    this.post = post;
    this.mode = 'hybrid'; this.demand = 1.0; this.speed = 2; this.paused = false;
    this.seed = 7; this.timer = null; this.events = []; this.newEvents = []; this.ambResults = []; this.recorded = new Set();
    this.window = [];                              // rolling total-queue window (60 s)
  }

  async init(opts = {}) {
    const load = async (f) => (await fetch(new URL(f, import.meta.url))).json();
    this.kb = opts.kb ?? await load('./kb.json');
    this.policy = opts.policy ?? await load('./policy.json');
    this.trainer = new MultiAgentTrainer(1);
    this.loadPolicy(this.policy);
    this.engine = new InferenceEngine(this.kb);
    this.reset();
    this.sendInfo();
  }

  loadPolicy(p) { this.policy = p; this.trainer.agents.forEach((a, i) => a.load(p[i])); }

  reset() {
    this.sim = new Sim(this.seed++, this.demand);
    this.ctl = new HybridController(this.sim, this.trainer.agents, this.engine);
    this.engine.persist = []; this.engine.prevBeliefs = [];
    this.window = []; this.recorded = new Set(); this.lastTraces = null; this.events = []; this.newEvents = [];
  }

  sendInfo() {
    this.post({ type: 'info',
      rules: this.engine.rules.map(r => ({ id: r.id, group: r.group, name: r.name, priority: r.priority, cf: r.cf })),
      consts: Object.fromEntries(EDITABLE_CONSTS.map(k => [k, this.engine.K[k]])),
      learning: { ALPHA: C.ALPHA, GAMMA: C.GAMMA, EPS_END: C.EPS_END, TRAIN_EPISODES: 400, SWITCH_PENALTY: C.SWITCH_PENALTY, SHARED_REWARD: C.SHARED_REWARD } });
  }

  start() { this.stop(); const loop = () => { if (!this.paused) this.step(); this.timer = setTimeout(loop, 1000 / this.speed); }; loop(); }
  stop() { clearTimeout(this.timer); }

  handle(m) {
    if (!this.sim) return;                       // ignore early messages until init() finished
    switch (m.type) {
      case 'spawn': { const a = this.sim.spawnAmbulance(m.dir); this.log(`Ambulance #${a.id} dispatched ${m.dir > 0 ? 'eastbound' : 'westbound'}`); break; }
      case 'demand': this.demand = m.value; this.sim.demandScale = m.value; break;
      case 'fault': this.sim.junctions[m.j].sensorFault = m.on; this.log(`J${m.j + 1} detectors ${m.on ? 'FAILED' : 'restored'}`); break;
      case 'mode': this.mode = m.mode; this.engine.persist = []; this.engine.prevBeliefs = []; this.lastTraces = null; this.log(`Controller mode -> ${m.mode}`); break;
      case 'speed': this.speed = m.value; this.start(); break;
      case 'pause': this.paused = m.value; this.post(this.snapshot()); break;
      case 'step': this.step(); break;
      case 'reset': this.reset(); this.post(this.snapshot()); break;
      case 'setRule': { const r = this.engine.rules.find(x => x.id === m.id); if (r) { if (m.priority !== undefined) r.priority = Number(m.priority); if (m.cf !== undefined) r.cf = Number(m.cf);
        this.log(`VIVA EDIT: ${m.id} priority=${r.priority} cf=${r.cf}`); this.sendInfo(); } break; }
      case 'setConst': { const v = Number(m.value); this.engine.K[m.name] = v; if (m.name in C) C[m.name] = v; this.log(`VIVA EDIT: ${m.name}=${v}`); this.sendInfo(); break; }
      case 'loadPolicy': this.loadPolicy(m.policy); this.log('New Q-tables loaded into the 4 agents'); break;
    }
  }

  log(text) { const e = { t: this.sim.t, text: ascii(text) }; this.events.push(e); this.newEvents.push(e); if (this.events.length > 60) this.events.shift(); }

  step() {
    const { sim } = this;
    let traces = null;
    if (this.mode === 'hybrid') {
      const out = this.ctl.step();
      traces = out.decisions.map(d => this.compact(d));
      for (const d of out.decisions) {
        for (const r of d.revisions) this.log(`J${d.j + 1} belief ${r.change} ${r.belief} (${r.because})`);
        for (const v of d.vetoes) this.log(`J${d.j + 1} constraint ${v.id} VETO`);
      }
    } else if (this.mode === 'rl') {
      if (sim.t % C.DECISION_INTERVAL === 0) sim.junctions.forEach((J, i) => {
        const a = MultiAgentTrainer.minGreenFilter(J, this.trainer.agents[i].greedy(encodeState(J)));
        if (a) sim.requestSwitch(i);
      });
    } else {
      sim.junctions.forEach((J, i) => { if (J.clearance === 0 && J.timeInPhase >= C.FIXED_GREEN) sim.requestSwitch(i); });
    }
    sim.step();
    this.lastTraces = traces;
    const tq = sim.totalQueue(); this.window.push(tq); if (this.window.length > 60) this.window.shift();
    for (const a of sim.ambulances) if (a.done && !this.recorded.has(a.id)) {
      this.recorded.add(a.id);
      const r = { id: a.id, dir: a.dir, travel: a.tDone - a.t0, stopped: a.stopped, mode: this.mode };
      this.ambResults.push(r); if (this.ambResults.length > 6) this.ambResults.shift();
      this.log(`Ambulance #${a.id} cleared corridor in ${r.travel}s (stopped ${r.stopped}s) [${this.mode}]`);
    }
    this.post(this.snapshot());
  }

  compact(d) {
    const rule = d.winner && this.engine.rules.find(r => r.id === d.winner.ruleId);
    const bel = new Map(d.beliefs.map(b => [b.name, b.cf]));
    const why = [];
    if (rule) {
      for (const c of rule.if) {
        if (c.fact) { const cf = bel.get(c.fact); why.push(ascii(c.not ? `NOT ${c.fact}: ${cf === undefined ? 'absent OK' : 'present X'}` : `${c.fact}: ${cf === undefined ? 'absent X' : 'CF ' + cf.toFixed(2) + ' OK'}`)); }
        else { const rhs = c.ref ? d.nums[c.ref] : this.engine.resolve(c.value); const lhs = d.nums[c.num];
          const f = v => (typeof v === 'number' && isFinite(v)) ? +v.toFixed(1) : v;
          why.push(ascii(`${c.num}=${f(lhs)} ${c.op} ${c.ref || (typeof c.value === 'string' ? c.value.slice(1) : '')}${c.ref || typeof c.value === 'string' ? '(' + f(rhs) + ')' : f(rhs)}`)); }
      }
      for (const c of rule.unless) why.push(ascii(`UNLESS ${c.fact || c.num}: ${bel.has(c.fact) ? 'TRUE (blocked)' : 'false OK'}`));
    }
    const n = d.nums;
    return { j: d.j, action: d.action, nums: { phase: n.phase, timeInPhase: n.timeInPhase, clearance: n.clearance, nsQueue: n.nsQueue, ewQueue: n.ewQueue },
      rl: d.rl ? { q: d.rl.q, gap: d.rl.gap, cf: d.rl.cf } : null,
      winner: d.winner ? { ruleId: d.winner.ruleId, name: d.winner.name, priority: d.winner.priority, cf: d.winner.cf, explain: ascii(rule?.explain || '') } : null,
      fired: d.fired.map(f => ({ ruleId: f.ruleId, name: f.name, group: f.group, cf: f.cf, produced: f.produced.map(ascii) })),
      conflicts: d.conflicts.map(c => ({ ruleId: c.ruleId, cmd: c.cmd, action: c.action, priority: c.priority, cf: c.cf, outcome: ascii(c.outcome) })),
      vetoes: d.vetoes.map(v => v.id), why,
      emergency: bel.has('emergency_mode'), fixedTimer: bel.has('fixed_timer_mode') };
  }

  snapshot() {
    const { sim } = this;
    const snap = { type: 'snapshot', t: sim.t, mode: this.mode, paused: this.paused, demand: this.demand, speed: this.speed,
      junctions: sim.junctions.map((J, i) => ({ id: i, phase: J.phase, clearance: J.clearance, timeInPhase: J.timeInPhase, queues: [...J.queues],
        green: [0, 1, 2, 3].map(a => J.isGreen(a)), fault: J.sensorFault,
        emergency: !!this.lastTraces?.[i]?.emergency, fixedTimer: !!this.lastTraces?.[i]?.fixedTimer })),
      ambulances: sim.ambulances.filter(a => !a.done).map(a => ({ id: a.id, dir: a.dir, x: a.x, stopped: a.stopped })),
      traces: this.lastTraces, events: this.newEvents,
      metrics: { totalQueue: sim.totalQueue(), avgQueue60: this.window.reduce((a, b) => a + b, 0) / Math.max(1, this.window.length), amb: this.ambResults } };
    this.newEvents = [];
    return snap;
  }
}
