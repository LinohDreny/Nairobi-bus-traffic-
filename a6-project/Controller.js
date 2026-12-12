// Controller.js — glue: RL agents propose (every 5 s), the inference engine decides (every 1 s).
import { CONFIG as C } from './config.js';
import { encodeState } from './Sim.js';
import { buildPercepts } from './InferenceEngine.js';

export class HybridController {
  constructor(sim, agents, engine) { this.sim = sim; this.agents = agents; this.engine = engine; this.rlCache = null; this.last = null; }
  step() {                                        // call once per sim second, BEFORE sim.step()
    const { sim, agents, engine } = this;
    const fresh = sim.t % C.DECISION_INTERVAL === 0;
    if (fresh) this.rlCache = sim.junctions.map((J, i) => { const s = encodeState(J); return { s, q: agents[i].qValues(s) }; });
    const out = engine.infer(buildPercepts(sim, this.rlCache, fresh, engine.K));
    for (const d of out.decisions) if (d.switch) sim.requestSwitch(d.j);
    this.last = out;
    return out;
  }
}
