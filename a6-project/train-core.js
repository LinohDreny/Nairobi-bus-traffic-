// train-core.js — headless (re)training with user-chosen hyperparameters. DOM-free: used by train-worker.js.
import { CONFIG as C } from './config.js';
import { runFixedTimer } from './Sim.js';
import { MultiAgentTrainer } from './MLModel.js';

const TUNABLE = ['ALPHA', 'GAMMA', 'EPS_END', 'TRAIN_EPISODES', 'EPS_DECAY_EPISODES', 'SWITCH_PENALTY', 'SHARED_REWARD'];

export function runTraining(cfg, onProgress) {
  const saved = {};
  for (const k of TUNABLE) { saved[k] = C[k]; if (cfg[k] !== undefined) C[k] = Number(cfg[k]); }
  try {
    if (cfg.EPS_DECAY_EPISODES === undefined) C.EPS_DECAY_EPISODES = Math.round(C.TRAIN_EPISODES * 0.6);
    const trainer = new MultiAgentTrainer(cfg.seed ?? 42);
    trainer.train((ep, eps, q, best) => onProgress && onProgress(ep, C.TRAIN_EPISODES, eps, best));
    const seeds = 10, out = {};
    for (const d of [0.7, 1.0, 1.3]) {
      let f = 0; for (let s = 0; s < seeds; s++) f += runFixedTimer(7000 + s, d).avgQueue;
      out[d] = { fixed: f / seeds, rl: trainer.evaluate(seeds, d) };
    }
    return { policy: trainer.exportPolicy(), curve: trainer.history, eval: out, config: Object.fromEntries(TUNABLE.map(k => [k, C[k]])) };
  } finally { for (const k of TUNABLE) C[k] = saved[k]; }
}
