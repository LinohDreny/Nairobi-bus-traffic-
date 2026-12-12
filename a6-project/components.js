// components.js — A-Frame ECS layer. Components ONLY read simulation snapshots and mutate their own entity.
// All AI logic lives in the worker (sim-host.js / InferenceEngine.js / MLModel.js).
import { bridge, SP, jx, simToWorldX } from './bridge.js';

const THREE = AFRAME.THREE;
const FONT = 'Consolas, "Courier New", monospace';
const NAMES = ['N', 'S', 'E', 'W'];

const mk = (parent, tag, attrs = {}) => {
  const e = document.createElement(tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent.appendChild(e);
  return e;
};

function makeCanvasPlane(w, h, pw, ph) {
  const canvas = document.createElement('canvas'); canvas.width = pw; canvas.height = ph;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter; tex.generateMipmaps = false;
  if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, toneMapped: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  return { canvas, ctx, tex, mesh };
}

// ---------------------------------------------------------------------------
// corridor-scene: procedural Nairobi corridor (roads, junction pads, lights, bars, buildings)
// ---------------------------------------------------------------------------
AFRAME.registerComponent('corridor-scene', {
  init() {
    const s = this.el;
    mk(s, 'a-entity', { light: 'type: ambient; color: #bcc8d8; intensity: 0.75' });
    mk(s, 'a-entity', { light: 'type: directional; color: #ffffff; intensity: 0.9', position: '30 60 40' });
    mk(s, 'a-plane', { rotation: '-90 0 0', width: 520, height: 420, color: '#5d8b4c', position: '0 0 0' });
    const half = 2 * SP + 70;
    mk(s, 'a-box', { position: '0 0.02 0', width: half * 2, height: 0.04, depth: 6.6, color: '#2b2f36' });
    mk(s, 'a-box', { position: '0 0.05 0', width: half * 2, height: 0.02, depth: 0.12, color: '#e3c13b' });   // arterial centre line

    // seeded buildings so the scene feels like a city
    let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let x = -half + 6; x < half - 6; x += 7 + rnd() * 4) {
      if ([0, 1, 2, 3].some(j => Math.abs(x - jx(j)) < 8)) continue;
      for (const side of [-1, 1]) {
        const h = 4 + rnd() * 16, d = 6 + rnd() * 5, w = 5 + rnd() * 4, g = 0.35 + rnd() * 0.25;
        mk(s, 'a-box', { position: `${x} ${h / 2} ${side * (11 + d / 2 + rnd() * 6)}`, width: w, height: h, depth: d,
          color: `rgb(${Math.round(g * 255)},${Math.round(g * 262)},${Math.round(g * 275)})` });
      }
    }

    for (let j = 0; j < 4; j++) {
      const X = jx(j);
      mk(s, 'a-box', { position: `${X} 0.02 0`, width: 6.6, height: 0.04, depth: 190, color: '#2b2f36' });             // side street
      mk(s, 'a-box', { position: `${X} 0.05 0`, width: 0.12, height: 0.02, depth: 190, color: '#e3c13b' });
      const pad = mk(s, 'a-box', { class: 'clickable', 'junction-pad': `j: ${j}`, position: `${X} 0.04 0`, width: 6.6, height: 0.08, depth: 6.6, color: '#3a3f48' });
      // stop lines
      [[X - 1.65, 3.4, 3, 0.3], [X + 1.65, -3.4, 3, 0.3], [X - 3.4, -1.65, 0.3, 3], [X + 3.4, 1.65, 0.3, 3]].forEach(([x, z, w, d]) =>
        mk(s, 'a-box', { position: `${x} 0.09 ${z}`, width: w, height: 0.02, depth: d, color: '#f4f4f4' }));
      // traffic lights (left-hand traffic, like Kenya): lamp for each approach
      const lamp = [[-3.6, 3.6], [3.6, -3.6], [-3.6, -3.6], [3.6, 3.6]];
      for (let a = 0; a < 4; a++) {
        const [lx, lz] = lamp[a];
        mk(s, 'a-cylinder', { position: `${X + lx} 1.6 ${lz}`, radius: 0.12, height: 3.2, color: '#222' });
        mk(s, 'a-entity', { position: `${X + lx} 3.5 ${lz}`, 'traffic-light': `j: ${j}; a: ${a}` });
        const bx = X + lx * 1.6, bz = lz * 1.45;
        mk(s, 'a-entity', { position: `${bx} 0 ${bz}`, 'queue-bar': `j: ${j}; a: ${a}` });
      }
      mk(s, 'a-entity', { position: `${X} 10 0`, 'look-at': '[camera]', 'junction-label': `j: ${j}` });
      mk(s, 'a-entity', { position: `${X} 0.25 0`, 'emergency-ring': `j: ${j}` });
    }
    mk(s, 'a-entity', { 'vehicle-stream': '' });
    mk(s, 'a-entity', { 'ambulance-fleet': '' });
  },
});

// ---------------------------------------------------------------------------
AFRAME.registerComponent('junction-pad', {
  schema: { j: { type: 'int' } },
  init() {
    this.el.addEventListener('click', () => bridge.select(this.data.j));
    this.on = () => this.el.setAttribute('material', 'color', bridge.selected === this.data.j ? '#5b7590' : '#3a3f48');
    bridge.addEventListener('select', this.on); this.on();
  },
  remove() { bridge.removeEventListener('select', this.on); },
});

AFRAME.registerComponent('traffic-light', {
  schema: { j: { type: 'int' }, a: { type: 'int' } },
  init() {
    this.mat = new THREE.MeshBasicMaterial({ color: 0x661111 });
    this.el.setObject3D('lamp', new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 12), this.mat));
    this.cur = null;
    this.on = e => this.refresh(e.detail);
    bridge.addEventListener('snapshot', this.on);
  },
  refresh(snap) {
    const J = snap.junctions[this.data.j], a = this.data.a;
    const group = a < 2 ? 0 : 1;
    let c = 0xe02424;                                                   // red
    if (J.green[a]) c = 0x22d65a;                                       // green
    else if (J.clearance > 0 && J.phase === group) c = 0xffb020;        // amber / all-red clearance of outgoing group
    if (c !== this.cur) { this.mat.color.setHex(c); this.cur = c; }
  },
  remove() { bridge.removeEventListener('snapshot', this.on); },
});

AFRAME.registerComponent('queue-bar', {
  schema: { j: { type: 'int' }, a: { type: 'int' } },
  init() {
    this.mat = new THREE.MeshLambertMaterial({ color: 0x22c55e });
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1, 0.9), this.mat);
    this.el.setObject3D('bar', this.mesh);
    this.label = makeCanvasPlane(2.2, 1.1, 128, 64);
    const holder = document.createElement('a-entity'); holder.setAttribute('look-at', '[camera]');
    this.el.appendChild(holder); holder.setObject3D('mesh', this.label.mesh); this.holder = holder;
    this.q = -1;
    this.on = e => this.refresh(e.detail);
    bridge.addEventListener('snapshot', this.on);
    this.refresh(null);
  },
  refresh(snap) {
    const q = snap ? snap.junctions[this.data.j].queues[this.data.a] : 0;
    if (q === this.q) return; this.q = q;
    const h = Math.max(0.05, Math.min(q, 45) * 0.13);
    this.mesh.scale.y = h; this.mesh.position.y = h / 2;
    this.mat.color.setHSL(Math.max(0, 0.36 - Math.min(q, 25) / 25 * 0.36), 0.8, 0.5);
    this.holder.object3D.position.set(0, h + 0.9, 0);
    const { ctx, tex } = this.label;
    ctx.clearRect(0, 0, 128, 64); ctx.fillStyle = 'rgba(8,12,24,0.75)'; ctx.fillRect(0, 0, 128, 64);
    ctx.fillStyle = '#fff'; ctx.font = `bold 34px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(`${NAMES[this.data.a]}${q}`, 64, 34); tex.needsUpdate = true;
  },
  remove() { bridge.removeEventListener('snapshot', this.on); },
});

AFRAME.registerComponent('junction-label', {
  schema: { j: { type: 'int' } },
  init() {
    this.panel = makeCanvasPlane(10, 3.1, 512, 160);
    this.el.setObject3D('mesh', this.panel.mesh);
    this.key = '';
    this.on = e => this.refresh(e.detail);
    bridge.addEventListener('snapshot', this.on);
  },
  refresh(snap) {
    const J = snap.junctions[this.data.j];
    const tag = J.fault ? (J.fixedTimer ? 'SENSOR FAULT - FIXED TIMER' : 'SENSOR FAULT') : J.emergency ? 'EMERGENCY PREEMPT' : J.fixedTimer ? 'FIXED TIMER' : snap.mode === 'hybrid' ? 'RL + RULES' : snap.mode === 'rl' ? 'RL ONLY' : 'FIXED TIMER';
    const phase = J.clearance > 0 ? 'ALL-RED' : `${J.phase ? 'EW' : 'NS'} GREEN ${J.timeInPhase}s`;
    const key = `${tag}|${phase}`; if (key === this.key) return; this.key = key;
    const { ctx, tex } = this.panel;
    ctx.clearRect(0, 0, 512, 160);
    ctx.fillStyle = J.emergency ? 'rgba(185,28,28,0.9)' : (J.fault || J.fixedTimer) ? 'rgba(194,65,12,0.9)' : 'rgba(8,12,24,0.82)';
    ctx.fillRect(0, 0, 512, 160);
    ctx.strokeStyle = '#60a5fa'; ctx.lineWidth = 4; ctx.strokeRect(2, 2, 508, 156);
    ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `bold 52px ${FONT}`; ctx.fillText(`J${this.data.j + 1}   ${phase}`, 256, 52);
    ctx.font = `30px ${FONT}`; ctx.fillStyle = '#fde68a'; ctx.fillText(tag, 256, 112);
    tex.needsUpdate = true;
  },
  remove() { bridge.removeEventListener('snapshot', this.on); },
});

AFRAME.registerComponent('emergency-ring', {
  schema: { j: { type: 'int' } },
  init() {
    this.mat = new THREE.MeshBasicMaterial({ color: 0xff2222 });
    this.mesh = new THREE.Mesh(new THREE.TorusGeometry(7, 0.22, 8, 48), this.mat);
    this.mesh.rotation.x = Math.PI / 2; this.mesh.visible = false;
    this.el.setObject3D('ring', this.mesh);
  },
  tick(time) {
    const snap = bridge.snap; if (!snap) return;
    const J = snap.junctions[this.data.j];
    if (J.emergency) { this.mesh.visible = true; this.mat.color.setHex(Math.floor(time / 250) % 2 ? 0xff2222 : 0x2255ff); }
    else if (J.fault || J.fixedTimer) { this.mesh.visible = true; this.mat.color.setHex(0xff8a00); }
    else this.mesh.visible = false;
  },
});

// ---------------------------------------------------------------------------
// vehicle-stream: ONE InstancedMesh for every queued + departing car (single draw call => 60 FPS)
// ---------------------------------------------------------------------------
const PALETTE = ['#e8e8e8', '#f2c14e', '#4aa3df', '#d1495b', '#6ab04c', '#9b59b6', '#34495e', '#f39c12'].map(c => new THREE.Color(c));
const HEAD = [[0, -1], [0, 1], [1, 0], [-1, 0]];                     // heading (x,z) per approach (N,S,E,W bound)
const CAP = 16, STATIC_MAX = 4 * 4 * CAP, MOVING_MAX = 64;

function slotPos(j, a, d) {                                         // position of a car d units behind the junction centre on approach a
  const X = jx(j);
  if (a === 0) return [X - 1.5, d];                                 // N-bound (left-hand traffic): west lane, queue extends south
  if (a === 1) return [X + 1.5, -d];
  if (a === 2) return [X - d, -1.5];                                // E-bound: north lane, queue extends west
  return [X + d, 1.5];
}

AFRAME.registerComponent('vehicle-stream', {
  init() {
    const geo = new THREE.BoxGeometry(0.85, 0.75, 1.5); geo.translate(0, 0.4, 0);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff }), STATIC_MAX + MOVING_MAX);
    for (let i = 0; i < STATIC_MAX + MOVING_MAX; i++) this.mesh.setColorAt(i, PALETTE[0]);
    this.mesh.frustumCulled = false; this.mesh.count = 0;
    this.el.setObject3D('cars', this.mesh);
    this.dummy = new THREE.Object3D();
    this.prev = null; this.moving = []; this.staticN = 0;
    this.on = e => this.refresh(e.detail);
    bridge.addEventListener('snapshot', this.on);
  },
  refresh(snap) {
    let n = 0;
    for (let j = 0; j < 4; j++) for (let a = 0; a < 4; a++) {
      const q = snap.junctions[j].queues[a], shown = Math.min(q, CAP);
      for (let k = 0; k < shown; k++) {
        const [x, z] = slotPos(j, a, 4.3 + k * 1.7);
        this.place(n, x, z, a);
        this.mesh.setColorAt(n, PALETTE[(j * 7 + a * 3 + k * 5) % PALETTE.length]);
        n++;
      }
      // cars that just left the queue on green become moving cars crossing the junction
      if (this.prev) {
        const left = this.prev[j][a] - q;
        if (left > 0 && snap.junctions[j].green[a]) for (let i = 0; i < Math.min(left, 3) && this.moving.length < MOVING_MAX; i++)
          this.moving.push({ j, a, s: -i * 2.2, c: (j + a + i + snap.t) % PALETTE.length });
      }
    }
    this.prev = snap.junctions.map(J => [...J.queues]);
    this.staticN = n;
    this.mesh.instanceMatrix.needsUpdate = true; if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  },
  place(i, x, z, a) {
    const d = this.dummy; d.position.set(x, 0, z); d.rotation.y = a < 2 ? 0 : Math.PI / 2; d.updateMatrix();
    this.mesh.setMatrixAt(i, d.matrix);
  },
  tick(time, dt) {
    const s = (dt || 16) / 1000, speed = bridge.snap ? Math.max(1, bridge.snap.speed) : 1;
    let n = this.staticN;
    this.moving = this.moving.filter(m => m.s < 24);
    for (const m of this.moving) {
      m.s += (m.s < 4 ? 5 : 9) * s * Math.min(speed, 3);
      const [x, z] = slotPos(m.j, m.a, 3.4);
      const h = HEAD[m.a];
      this.place(n, x + h[0] * Math.max(0, m.s), z + h[1] * Math.max(0, m.s), m.a);
      this.mesh.setColorAt(n, PALETTE[m.c]); n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true; if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  },
});

// ---------------------------------------------------------------------------
AFRAME.registerComponent('ambulance-fleet', {
  init() {
    this.slots = [];
    for (let i = 0; i < 3; i++) {
      const g = new THREE.Group(); g.visible = false;
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.1, 2.6), new THREE.MeshLambertMaterial({ color: 0xffffff })); body.position.y = 0.75;
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.22, 2.62), new THREE.MeshLambertMaterial({ color: 0xdc2626 })); stripe.position.y = 0.75;
      const l = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.25, 0.35), new THREE.MeshBasicMaterial({ color: 0xff2222 })); l.position.set(-0.3, 1.45, 0.4);
      const r = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.25, 0.35), new THREE.MeshBasicMaterial({ color: 0x2255ff })); r.position.set(0.3, 1.45, 0.4);
      g.add(body, stripe, l, r); this.el.object3D.add(g);
      this.slots.push({ g, l, r, id: null, tx: 0, init: false });
    }
    this.on = e => this.refresh(e.detail);
    bridge.addEventListener('snapshot', this.on);
  },
  refresh(snap) {
    const live = new Set(snap.ambulances.map(a => a.id));
    for (const s of this.slots) if (s.id !== null && !live.has(s.id)) { s.id = null; s.g.visible = false; s.init = false; }
    for (const a of snap.ambulances) {
      let s = this.slots.find(x => x.id === a.id) || this.slots.find(x => x.id === null);
      if (!s) continue;
      s.id = a.id; s.tx = simToWorldX(a.x); s.dir = a.dir; s.g.visible = true;
      s.g.rotation.y = a.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      s.g.position.z = a.dir > 0 ? -1.5 : 1.5;
      if (!s.init) { s.g.position.x = s.tx; s.init = true; }
    }
  },
  tick(time, dt) {
    const k = 1 - Math.exp(-(dt || 16) / 1000 * 7);
    for (const s of this.slots) if (s.id !== null) {
      s.g.position.x += (s.tx - s.g.position.x) * k;
      const f = Math.floor(time / 180) % 2;
      s.l.material.color.setHex(f ? 0xff2222 : 0x330000); s.r.material.color.setHex(f ? 0x000033 : 0x3366ff);
    }
  },
});

// ---------------------------------------------------------------------------
// wheel-zoom: scroll to dolly the camera rig along its view direction
// ---------------------------------------------------------------------------
AFRAME.registerComponent('wheel-zoom', {
  init() {
    const dir = new THREE.Vector3();
    this.h = e => {
      if (e.target.closest && e.target.closest('#hud')) return;
      const cam = this.el.querySelector('[camera]'); if (!cam) return;
      cam.object3D.getWorldDirection(dir);
      this.el.object3D.position.addScaledVector(dir, -e.deltaY * 0.03);
    };
    window.addEventListener('wheel', this.h, { passive: true });
  },
  remove() { window.removeEventListener('wheel', this.h); },
});

// ---------------------------------------------------------------------------
// xai-board: floating diegetic panel. Left = ML (Q-values / softmax / certainty), right = symbolic proof trace.
// ---------------------------------------------------------------------------
const W = 2048, H = 1280;
const GROUP_COLOR = { emergency: '#fca5a5', safety: '#93c5fd', default: '#d1d5db', fallback: '#fdba74' };
const clip = (s, n) => (s.length > n ? s.slice(0, n - 2) + '..' : s);

function wrap(text, n) {
  const out = []; let cur = '';
  for (const w of String(text).split(' ')) { if ((cur + ' ' + w).trim().length > n) { out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); }
  if (cur) out.push(cur); return out;
}

export function drawBoard(ctx, snap, j) {
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#0a1020'; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#3b82f6'; ctx.lineWidth = 8; ctx.strokeRect(8, 8, W - 16, H - 16);
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  let y = 0;
  const line = (s, x, color = '#cbd5e1', size = 27) => { ctx.fillStyle = color; ctx.font = `${size}px ${FONT}`; y += size + 9; ctx.fillText(s, x, y); };
  const head = (s, x, color = '#38bdf8') => { y += 10; line(s, x, color, 31); };

  if (!snap) { y = 200; line('Waiting for simulation worker...', 60, '#fff', 44); return; }
  const tr = snap.traces ? snap.traces[j] : null;
  const J = snap.junctions[j];
  const hdr = !tr ? '#475569' : tr.emergency ? '#b91c1c' : tr.fixedTimer ? '#c2410c' : tr.action === 'SWITCH' ? '#0f766e' : '#1d4ed8';
  ctx.fillStyle = hdr; ctx.fillRect(16, 16, W - 32, 92);
  ctx.fillStyle = '#fff'; ctx.font = `bold 46px ${FONT}`;
  ctx.fillText(`XAI TRACE  J${j + 1}   t=${snap.t}s   MODE: ${snap.mode.toUpperCase()}${tr ? '   DECISION: ' + tr.action : ''}`, 40, 78);

  // ---------------- LEFT: ML module ----------------
  const L = 44; y = 118;
  head('[ML] TABULAR Q-LEARNING AGENT (1 per junction)', L);
  line(`state: ${J.clearance > 0 ? 'ALL-RED' : (J.phase ? 'EW' : 'NS') + ' green ' + J.timeInPhase + 's'}  queues N/S=${J.queues[0]}/${J.queues[1]}  E/W=${J.queues[2]}/${J.queues[3]}`, L);
  const rl = tr && tr.rl ? { ...tr.rl, t: snap.t } : bridge.lastRl[j];
  if (rl) {
    const [qk, qs] = rl.q, m = Math.max(qk, qs), ek = Math.exp((qk - m) / 2), es = Math.exp((qs - m) / 2), sum = ek + es;
    line(`Q[keep]=${qk.toFixed(2)}   Q[switch]=${qs.toFixed(2)}   (higher = less future waiting)`, L);
    for (const [name, p, col] of [['KEEP  ', ek / sum, '#60a5fa'], ['SWITCH', es / sum, '#34d399']]) {
      y += 6; ctx.fillStyle = '#1e293b'; ctx.fillRect(L, y, 620, 30); ctx.fillStyle = col; ctx.fillRect(L, y, 620 * p, 30);
      ctx.fillStyle = '#fff'; ctx.font = `24px ${FONT}`; ctx.fillText(`${name} ${(p * 100).toFixed(0)}%`, L + 640, y + 24); y += 32;
    }
    line(`gap=${rl.gap.toFixed(2)} -> fact ${rl.cf < 0.3 ? 'rl_uncertain' : rl.gap > 0 ? 'rl_suggests_switch' : 'rl_suggests_keep'}  CF=${rl.cf.toFixed(2)}  (refreshed t=${rl.t})`, L, '#fde68a');
  } else line(snap.mode === 'hybrid' ? 'waiting for first RL refresh (every 5 s)...' : 'RL Q-values are shown in HYBRID mode', L, '#94a3b8');

  head('[WHY] conditions checked by the winning rule', L);
  if (tr && tr.winner) {
    line(`${tr.winner.ruleId} ${tr.winner.name}  p${tr.winner.priority}  CF ${tr.winner.cf.toFixed(2)}`, L, '#fff');
    tr.why.slice(0, 9).forEach(s => line('  ' + clip(s, 58), L, s.includes(' X') ? '#fca5a5' : '#86efac'));
  } else if (tr) line('no rule proposed a command -> default: KEEP', L, '#94a3b8');
  else line('rule engine inactive in this mode', L, '#94a3b8');

  // ---------------- RIGHT: symbolic module ----------------
  const R = 1056; y = 118;
  head('[LOGIC] FORWARD-CHAINING PROOF TRACE (in firing order)', R, '#f472b6');
  if (tr) {
    if (!tr.fired.length) line('(no rules fired)', R, '#94a3b8');
    tr.fired.slice(0, 11).forEach(f => line(clip(`${f.ruleId} ${f.name} CF${f.cf.toFixed(2)} ${f.produced.join(' ')}`, 62), R, GROUP_COLOR[f.group] || '#fff', 25));
    if (tr.fired.length > 11) line(`... +${tr.fired.length - 11} more`, R, '#94a3b8');
    head('[CONFLICT RESOLUTION] priority > specificity > CF > recency', R, '#f472b6');
    tr.conflicts.slice(0, 6).forEach(c => line(clip(`${c.ruleId} ${c.cmd}->${c.action} p${c.priority} CF${c.cf.toFixed(2)} ${c.outcome}`, 62), R, c.outcome === 'WINNER' ? '#4ade80' : '#cbd5e1', 25));
    if (!tr.conflicts.length) line('(no competing commands)', R, '#94a3b8');
    if (tr.vetoes.length) line(`FOPL CONSTRAINT VETO: ${tr.vetoes.join(', ')}`, R, '#f87171', 28);
  } else line('Switch to HYBRID mode to see the symbolic proof.', R, '#94a3b8');
  head('[EVENT LOG] belief revision & system events', R, '#a78bfa');
  bridge.events.slice(-8).forEach(e => line(clip(`t=${e.t} ${e.text}`, 62), R, '#e2e8f0', 24));

  // ---------------- FOOTER: plain-language reason ----------------
  ctx.fillStyle = '#111c33'; ctx.fillRect(16, H - 150, W - 32, 134);
  ctx.fillStyle = '#fbbf24'; ctx.font = `bold 30px ${FONT}`; ctx.fillText('HOW / WHY THIS ACTION:', 40, H - 108);
  const why = tr && tr.winner ? tr.winner.explain : tr ? 'No rule overrode the default: keep the current phase.' : 'Fixed-timer / RL-only modes have no symbolic explanation.';
  wrap(why, 120).slice(0, 3).forEach((s, i) => { ctx.fillStyle = '#f1f5f9'; ctx.font = `27px ${FONT}`; ctx.fillText(s, 40, H - 68 + i * 34); });
}

AFRAME.registerComponent('xai-board', {
  init() {
    const root = document.createElement('a-entity');
    root.setAttribute('position', '0 17 -16'); root.setAttribute('look-at', '[camera]');
    this.el.appendChild(root);
    this.panel = makeCanvasPlane(26, 16.25, W, H);
    root.setObject3D('mesh', this.panel.mesh);
    this.dirty = true; this.acc = 0;
    this.mark = () => { this.dirty = true; };
    bridge.addEventListener('snapshot', this.mark); bridge.addEventListener('select', this.mark);
    bridge.addEventListener('snapshot', e => { const tr = e.detail.traces; if (tr) tr.forEach((t, j) => { if (t.rl) bridge.lastRl[j] = { ...t.rl, t: e.detail.t }; }); });
  },
  tick(time, dt) {
    this.acc += dt || 16;
    if (!this.dirty || this.acc < 200) return;          // redraw at most 5 Hz
    this.acc = 0; this.dirty = false;
    drawBoard(this.panel.ctx, bridge.snap, bridge.selected);
    this.panel.tex.needsUpdate = true;
  },
});
