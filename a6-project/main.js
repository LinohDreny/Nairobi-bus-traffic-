// main.js — boot: starts the simulation worker, wires it to the 3D scene and the control panel.
import { bridge, SP, jx } from './bridge.js';
import './components.js';
import { initUI } from './ui.js';
import { SimHost } from './sim-host.js';

const $ = id => document.getElementById(id);

function onMessage(m) {
  if (m.type === 'snapshot') {
    bridge.snap = m;
    if (m.events.length) { bridge.events.push(...m.events); if (bridge.events.length > 60) bridge.events.splice(0, bridge.events.length - 60); }
    bridge.emit('snapshot', m);
  } else if (m.type === 'info') { bridge.info = m; bridge.emit('info', m); }
}

async function startSim() {
  let host = null;
  const startFallback = async () => {
    bridge.workerMode = 'main thread (fallback)'; bridge.emit('mode-label');
    host = new SimHost(onMessage); await host.init(); host.start();
    bridge.send = msg => host.handle(msg);
  };
  try {
    const w = new Worker(new URL('./sim-worker.js', import.meta.url), { type: 'module' });
    w.onmessage = e => onMessage(e.data);
    w.onerror = err => { console.warn('Worker failed, using main thread', err); w.terminate(); startFallback(); };
    bridge.send = msg => w.postMessage(msg);
    bridge.workerMode = 'Web Worker'; bridge.emit('mode-label');
  } catch (err) { console.warn(err); await startFallback(); }

  // retraining: own worker so the 3D scene keeps 60 FPS
  bridge.train = cfg => {
    const done = d => { bridge.send({ type: 'loadPolicy', policy: d.policy }); bridge.emit('train-done', d); };
    try {
      const tw = new Worker(new URL('./train-worker.js', import.meta.url), { type: 'module' });
      tw.onmessage = e => { if (e.data.type === 'progress') bridge.emit('train-progress', e.data); else { done(e.data); tw.terminate(); } };
      tw.onerror = async () => { tw.terminate(); const { runTraining } = await import('./train-core.js'); done(runTraining(cfg)); };
      tw.postMessage({ cfg });
    } catch { import('./train-core.js').then(({ runTraining }) => done(runTraining(cfg))); }
  };
}

// camera presets (move the rig, then aim the look-controls pitch/yaw)
function setView(name) {
  const rig = $('rig'), cam = $('cam'); if (!rig || !cam) return;
  const V = {
    overview: [0, 30, 52, -30, 0],
    board: [0, 17, 6, 0, 0],
    j1: [jx(0), 11, 17, -25, 0], j2: [jx(1), 11, 17, -25, 0], j3: [jx(2), 11, 17, -25, 0], j4: [jx(3), 11, 17, -25, 0],
    side: [-70, 8, 30, -12, -50],
  }[name]; if (!V) return;
  rig.object3D.position.set(V[0], V[1], V[2]);
  const lc = cam.components && cam.components['look-controls'];
  if (lc && lc.pitchObject) { lc.pitchObject.rotation.x = V[3] * Math.PI / 180; lc.yawObject.rotation.y = V[4] * Math.PI / 180; }
}
bridge.setView = setView;

function boot() {
  const scene = document.querySelector('a-scene');
  const go = () => { scene.setAttribute('corridor-scene', ''); scene.setAttribute('xai-board', ''); $('rig').setAttribute('wheel-zoom', ''); setTimeout(() => setView('overview'), 300); };
  if (scene.hasLoaded) go(); else scene.addEventListener('loaded', go);
}

if (location.protocol === 'file:') {
  $('banner').style.display = 'block';
} else {
  initUI();
  boot();
  startSim();
}
