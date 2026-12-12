// MLModel.js — independent tabular Q-learners, one per junction (multi-agent)
import { CONFIG as C } from './config.js';
import { Sim, runFixedTimer, encodeState, NUM_STATES, KEEP, SWITCH, makeRng } from './Sim.js';

export class QAgent {
  constructor(id, rng) {
    this.id = id;
    this.rng = rng;
    this.Q = new Float32Array(NUM_STATES * 2);   // [state*2 + action]
  }
  qValues(s) { return [this.Q[s * 2 + KEEP], this.Q[s * 2 + SWITCH]]; }
  greedy(s) { const [k, w] = this.qValues(s); return w > k ? SWITCH : KEEP; }
  act(s, eps) { return this.rng() < eps ? (this.rng() < 0.5 ? KEEP : SWITCH) : this.greedy(s); }
  update(s, a, r, s2) {
    const best = Math.max(this.Q[s2 * 2], this.Q[s2 * 2 + 1]);
    const i = s * 2 + a;
    this.Q[i] += C.ALPHA * (r + C.GAMMA * best - this.Q[i]);   // Bellman update
  }
  toJSON() { return Array.from(this.Q); }
  load(arr) { this.Q.set(arr); }
}

export class MultiAgentTrainer {
  constructor(seed = 42) {
    this.rng = makeRng(seed);
    this.agents = Array.from({ length: C.NUM_JUNCTIONS }, (_, i) => new QAgent(i, this.rng));
    this.history = [];   // avg queue per episode -> your learning curve
  }

  // filter = the safety layer. Today: min-green only. In step 3 this becomes the KB / inference engine.
  static minGreenFilter(J, action) {
    if (action === SWITCH && (J.clearance > 0 || J.timeInPhase < C.MIN_GREEN)) return KEEP;
    return action;
  }

  runEpisode(episode, { train = true, seed, demandScale = 1, eps = 0 } = {}) {
    const sim = new Sim(seed ?? episode + 1000, demandScale);
    const n = C.NUM_JUNCTIONS;
    let prev = new Array(n).fill(null);   // {s, a}

    for (let step = 0; step < C.EPISODE_STEPS; step++) {
      if (step % C.DECISION_INTERVAL === 0) {
        const localCost = sim.junctions.map(J => J.waitAccum / C.DECISION_INTERVAL);
        const meanCost = localCost.reduce((a, b) => a + b, 0) / n;
        sim.junctions.forEach((J, i) => {
          const s = encodeState(J);
          // learn from the previous decision: reward = -avg queue over the last interval
          if (train && prev[i]) {
            const cost = (1 - C.SHARED_REWARD) * localCost[i] + C.SHARED_REWARD * meanCost;
            const r = -cost - (prev[i].a === SWITCH ? C.SWITCH_PENALTY : 0);
            this.agents[i].update(prev[i].s, prev[i].a, r, s);
          }
          J.waitAccum = 0;
          const proposed = this.agents[i].act(s, eps);
          const executed = MultiAgentTrainer.minGreenFilter(J, proposed);
          if (executed === SWITCH) sim.requestSwitch(i);
          prev[i] = { s, a: executed };   // credit the action that actually ran
        });
      }
      sim.step();
    }
    return { totalWait: sim.totalWait, avgQueue: sim.totalWait / C.EPISODE_STEPS };
  }

  // validation score = mean (RL / fixed) queue ratio over several demand levels; lower is better
  validate() {
    if (!this._fixedRef) {
      this._fixedRef = {};
      for (const d of [0.7, 1, 1.3]) {
        let f = 0; for (let s = 0; s < 5; s++) f += runFixedTimer(9000 + s, d).avgQueue;
        this._fixedRef[d] = f / 5;
      }
    }
    let score = 0;
    for (const d of [0.7, 1, 1.3]) {
      let q = 0;
      for (let s = 0; s < 5; s++) q += this.runEpisode(0, { train: false, seed: 9000 + s, demandScale: d, eps: 0 }).avgQueue;
      score += (q / 5) / this._fixedRef[d];
    }
    return score / 3;
  }

  train(onProgress) {
    let bestScore = Infinity, bestQ = null;
    const alpha0 = C.ALPHA;
    for (let ep = 0; ep < C.TRAIN_EPISODES; ep++) {
      const frac = Math.min(1, ep / C.EPS_DECAY_EPISODES);
      const eps = C.EPS_START + (C.EPS_END - C.EPS_START) * frac;
      C.ALPHA = alpha0 + (C.ALPHA_END - alpha0) * (ep / C.TRAIN_EPISODES);
      const demandScale = 0.6 + this.rng() * 0.9;   // vary demand so the policy generalises
      const res = this.runEpisode(ep, { train: true, demandScale, eps });
      this.history.push(res.avgQueue / demandScale);
      if (ep >= C.EPS_DECAY_EPISODES * 0.5 && ep % C.CHECKPOINT_EVERY === 0) {
        const score = this.validate();
        if (score < bestScore) { bestScore = score; bestQ = this.agents.map(a => Float32Array.from(a.Q)); }
      }
      if (onProgress && ep % 100 === 0) onProgress(ep, eps, res.avgQueue, bestScore);
    }
    C.ALPHA = alpha0;
    if (bestQ) this.agents.forEach((a, i) => a.Q.set(bestQ[i]));
    this.bestScore = bestScore;
  }

  evaluate(seeds = 20, demandScale = 1) {
    let sum = 0;
    for (let s = 0; s < seeds; s++) sum += this.runEpisode(0, { train: false, seed: 5000 + s, demandScale, eps: 0 }).avgQueue;
    return sum / seeds;
  }

  exportPolicy() { return this.agents.map(a => a.toJSON()); }
}
