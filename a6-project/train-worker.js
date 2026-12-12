// train-worker.js — runs RL training off the main thread so the 3D scene keeps its frame rate.
import { runTraining } from './train-core.js';
onmessage = e => {
  const res = runTraining(e.data.cfg, (ep, total, eps, best) => postMessage({ type: 'progress', ep, total, eps, best }));
  postMessage({ type: 'done', ...res });
};
