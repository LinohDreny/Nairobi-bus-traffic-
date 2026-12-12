import { CONFIG as C } from './config.js';
import { runFixedTimer } from './Sim.js';
import { MultiAgentTrainer } from './MLModel.js';
import fs from 'fs';

const trainer = new MultiAgentTrainer(42);
trainer.train((ep, eps, q, best) => console.log(`ep ${String(ep).padStart(4)}  eps=${eps.toFixed(2)}  avgQueue=${q.toFixed(1)}  bestVal=${best.toFixed(2)}`));

console.log('\n--- evaluation (20 unseen seeds each) ---');
for (const d of [0.7, 1.0, 1.3]) {
  let fixed = 0; for (let s = 0; s < 20; s++) fixed += runFixedTimer(5000 + s, d).avgQueue; fixed /= 20;
  const rl = trainer.evaluate(20, d);
  console.log(`demand x${d}: fixed=${fixed.toFixed(1)}  RL=${rl.toFixed(1)}  improvement=${(100 * (fixed - rl) / fixed).toFixed(1)}%`);
}
fs.writeFileSync('policy.json', JSON.stringify(trainer.exportPolicy()));
fs.writeFileSync('learning_curve.json', JSON.stringify(trainer.history));
console.log('\nsaved policy.json + learning_curve.json');
