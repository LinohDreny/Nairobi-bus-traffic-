import fs from 'fs';
import { CONFIG as C } from './config.js';
import { Sim, encodeState } from './Sim.js';
import { MultiAgentTrainer } from './MLModel.js';
import { InferenceEngine, formatTrace } from './InferenceEngine.js';
import { HybridController } from './Controller.js';

const kb = JSON.parse(fs.readFileSync('kb.json', 'utf8'));
const policy = JSON.parse(fs.readFileSync('policy.json', 'utf8'));
const trainer = new MultiAgentTrainer(1); trainer.agents.forEach((a, i) => a.load(policy[i]));
const agents = trainer.agents;

function run(mode, seed, demand, o = {}) {
  const sim = new Sim(seed, demand);
  const engine = mode === 'hybrid' ? new InferenceEngine(o.kb || kb) : null;
  const ctl = engine ? new HybridController(sim, agents, engine) : null;
  let amb = null; const log = [];
  for (let t = 0; t < C.EPISODE_STEPS; t++) {
    if (o.ambAt === t) amb = sim.spawnAmbulance(o.dir ?? 1);
    if (o.faultAt === t) sim.junctions[o.faultJ].sensorFault = true;
    if (mode === 'fixed') sim.junctions.forEach((J, i) => { if (J.clearance === 0 && J.timeInPhase >= C.FIXED_GREEN) sim.requestSwitch(i); });
    else if (mode === 'rl' && t % C.DECISION_INTERVAL === 0)
      sim.junctions.forEach((J, i) => { const a = MultiAgentTrainer.minGreenFilter(J, agents[i].greedy(encodeState(J))); if (a) sim.requestSwitch(i); });
    else if (mode === 'hybrid') { const out = ctl.step(); if (o.trace) log.push(out); }
    sim.step();
  }
  return { avgQueue: sim.totalWait / C.EPISODE_STEPS, amb, sim, log, engine };
}
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const seeds = [...Array(20).keys()].map(i => 5000 + i);

console.log(`KB: ${kb.rules.length} rules, ${kb.constraints.length} FOPL constraints`);
const groups = {}; kb.rules.forEach(r => groups[r.group] = (groups[r.group] || 0) + 1); console.log('groups:', JSON.stringify(groups));

console.log('\n=== TEST 1: no emergencies — avg queue (lower is better) ===');
for (const d of [0.7, 1.0, 1.3]) {
  const f = mean(seeds.map(s => run('fixed', s, d).avgQueue)), r = mean(seeds.map(s => run('rl', s, d).avgQueue)), h = mean(seeds.map(s => run('hybrid', s, d).avgQueue));
  console.log(`demand x${d}: fixed=${f.toFixed(1)}  RL-only=${r.toFixed(1)}  hybrid(RL+KB)=${h.toFixed(1)}`);
}

console.log('\n=== TEST 2: ambulance (spawned t=120) — travel time through corridor, free-flow ≈ 87 s ===');
for (const dir of [1, -1]) for (const d of [1.0, 1.3]) {
  const res = {};
  for (const m of ['fixed', 'rl', 'hybrid']) {
    const rs = seeds.map(s => run(m, s, d, { ambAt: 120, dir }));
    const fin = rs.filter(r => r.amb.done), stuck = rs.length - fin.length;     // unfinished runs are reported, never averaged in
    res[m] = `${mean(fin.map(r => r.amb.tDone - r.amb.t0)).toFixed(0)}s (stopped ${mean(fin.map(r => r.amb.stopped)).toFixed(0)}s)${stuck ? ` [${stuck}/20 NEVER CLEARED in 15 min]` : ''}`;
  }
  const q = mean(seeds.map(s => run('hybrid', s, d, { ambAt: 120, dir }).avgQueue)), q0 = mean(seeds.map(s => run('hybrid', s, d).avgQueue));
  console.log(`${dir > 0 ? 'EB' : 'WB'} demand x${d}: fixed=${res.fixed}  RL-only=${res.rl}  hybrid=${res.hybrid}   | queue cost of preemption: ${q0.toFixed(1)} -> ${q.toFixed(1)}`);
}

console.log('\n=== TEST 3: FOPL constraints as independent verifier (KB with safety rules R05,R06,R22 deleted) ===');
const weak = { ...kb, rules: kb.rules.filter(r => !['R05', 'R06', 'R22'].includes(r.id)) };
const r3 = run('hybrid', 5001, 1.0, { ambAt: 120, trace: true, kb: weak });
const vetoes = r3.log.flatMap(o => o.decisions.flatMap(d => d.vetoes.map(v => v.id)));
const cnt = {}; vetoes.forEach(v => cnt[v] = (cnt[v] || 0) + 1);
console.log('vetoes issued by constraint layer:', JSON.stringify(cnt), '-> unsafe switch attempts blocked');

console.log('\n=== TEST 4: sensor fault on J1 at t=100 -> fixed-timer fallback ===');
const r4 = run('hybrid', 5002, 1.0, { faultAt: 100, faultJ: 1, trace: true });
const sw = []; let lastPhase = null;
r4.log.forEach((o, i) => { const d = o.decisions[1]; if (i >= 100 && d.switch) sw.push(i); });
console.log('J1 switch times after fault:', sw.slice(0, 6).join(', '), '(gaps ≈ FIXED_GREEN+ALL_RED =', C.FIXED_GREEN + C.ALL_RED, ')');
const rev = r4.log.flatMap((o, i) => o.decisions[1].revisions.map(r => `t=${i} ${r.change} ${r.belief} (${r.because})`));
console.log(rev.filter(x => x.includes('fixed') || x.includes('rl_controls')).join('\n'));

console.log('\n=== TEST 5: proof trace around an ambulance at J2 (seed 5003, heavy queue demand x1.3) ===');
const r5 = run('hybrid', 5003, 1.3, { ambAt: 120, trace: true });
let shown = 0;
r5.log.forEach((o, t) => { const d = o.decisions[2];
  if (t > 110 && t < 260 && (d.revisions.length || d.switch || d.vetoes.length) && shown < 6) { console.log(`--- t=${t} ---\n` + formatTrace(d)); shown++; } });
console.log('\nambulance result:', r5.amb.tDone - r5.amb.t0, 's, stopped', r5.amb.stopped, 's');
