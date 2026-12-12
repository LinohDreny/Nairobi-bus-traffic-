// Sim.js — headless 4-junction corridor. No DOM, so it runs in Node, a Web Worker, or the main thread.
import { CONFIG as C } from './config.js';

export const PHASE_NS = 0, PHASE_EW = 1;
export const JX = i => i * C.JUNCTION_SPACING;   // x position of junction i (m)
export const KEEP = 0, SWITCH = 1;
// approach indices: 0=N-bound, 1=S-bound, 2=E-bound, 3=W-bound
// phase NS serves approaches 0,1 ; phase EW serves 2,3

export class Junction {
  constructor(id) {
    this.id = id;
    this.queues = [0, 0, 0, 0];
    this.phase = PHASE_EW;
    this.timeInPhase = 0;
    this.clearance = 0;       // >0 means all-red, counting down
    this.pendingPhase = null;
    this.waitAccum = 0;       // vehicle-seconds waited since last read
    this.sensorFault = false; // set by the UI / tests to simulate dead detectors
  }
  isGreen(a) {
    if (this.clearance > 0) return false;
    return (this.phase === PHASE_NS) === (a < 2);
  }
}

// small seeded RNG so runs are reproducible (mulberry32)
export function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s |= 0; s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Sim {
  constructor(seed = 1, demandScale = 1) {
    this.rng = makeRng(seed);
    this.demandScale = demandScale;
    this.junctions = Array.from({ length: C.NUM_JUNCTIONS }, (_, i) => new Junction(i));
    this.t = 0;
    this.totalWait = 0;
    this.ambulances = [];
  }

  spawnAmbulance(dir = 1) {
    const N = C.NUM_JUNCTIONS;
    const a = { id: this.ambulances.length + 1, dir, x: dir > 0 ? -200 : JX(N - 1) + 200,
      nextJ: dir > 0 ? 0 : N - 1, atLine: false, queueDelay: 0, stopped: 0, t0: this.t, tDone: null, done: false };
    this.ambulances.push(a);
    return a;
  }

  _moveAmbulances() {
    const N = C.NUM_JUNCTIONS, v = C.AMB_SPEED;
    for (const a of this.ambulances) {
      if (a.done) continue;
      if (a.nextJ < 0 || a.nextJ >= N) {            // already through the corridor
        a.x += a.dir * v;
        if ((a.x - JX(a.dir > 0 ? N - 1 : 0)) * a.dir > 120) { a.done = true; a.tDone = this.t; }
        continue;
      }
      const J = this.junctions[a.nextJ];
      const stopLine = JX(a.nextJ) - a.dir * C.STOP_LINE;
      const dist = (stopLine - a.x) * a.dir;
      if (dist > v) { a.x += a.dir * v; continue; }
      if (dist > 0) a.x = stopLine;
      if (!a.atLine) { a.atLine = true; a.queueDelay = Math.ceil(C.AMB_QUEUE_DELAY * J.queues[a.dir > 0 ? 2 : 3]); }
      if (J.isGreen(2)) {
        if (a.queueDelay > 0) { a.queueDelay--; a.stopped++; }
        else { a.x += a.dir * v; a.atLine = false; a.nextJ += a.dir; }
      } else a.stopped++;
    }
  }

  // request a phase change; returns true if it was accepted
  requestSwitch(j) {
    const J = this.junctions[j];
    if (J.clearance > 0) return false;
    J.pendingPhase = 1 - J.phase;
    J.clearance = C.ALL_RED;
    J.timeInPhase = 0;
    return true;
  }

  step() {
    this.t++;
    const inflow = this.junctions.map(() => [0, 0, 0, 0]);
    for (const J of this.junctions) {
      // phase machine
      if (J.clearance > 0) {
        J.clearance--;
        if (J.clearance === 0) { J.phase = J.pendingPhase; J.pendingPhase = null; J.timeInPhase = 0; }
      } else J.timeInPhase++;

      // random arrivals at the edge of the network / side streets
      for (let a = 0; a < 4; a++) {
        const isEdge = a < 2 || (a === 2 && J.id === 0) || (a === 3 && J.id === C.NUM_JUNCTIONS - 1);
        if (!isEdge) continue;
        const rate = (a < 2 ? C.ARRIVAL_NS : C.ARRIVAL_EW) * this.demandScale;
        if (this.rng() < rate) J.queues[a]++;
      }
      // discharge on green
      for (let a = 0; a < 4; a++) {
        if (J.isGreen(a) && J.queues[a] > 0 && this.rng() < C.DISCHARGE_RATE) {
          J.queues[a]--;
          if (a === 2 && J.id < C.NUM_JUNCTIONS - 1 && this.rng() < C.PASS_THROUGH) inflow[J.id + 1][2]++;
          if (a === 3 && J.id > 0 && this.rng() < C.PASS_THROUGH) inflow[J.id - 1][3]++;
        }
      }
    }
    // platoons arrive at the downstream junction
    this.junctions.forEach((J, i) => { for (let a = 0; a < 4; a++) J.queues[a] += inflow[i][a]; });
    this._moveAmbulances();
    // waiting cost: every queued vehicle waits 1 s
    for (const J of this.junctions) {
      const w = J.queues[0] + J.queues[1] + J.queues[2] + J.queues[3];
      J.waitAccum += w; this.totalWait += w;
    }
  }

  totalQueue() { return this.junctions.reduce((s, J) => s + J.queues.reduce((x, y) => x + y, 0), 0); }
}

// ---- state discretisation (shared by trainer and live demo) ----
const bucket = (v, th) => { let i = 0; while (i < th.length && v > th[i]) i++; return i; };

export function encodeState(J) {
  const ns = bucket(J.queues[0] + J.queues[1], C.QUEUE_BUCKETS);
  const ew = bucket(J.queues[2] + J.queues[3], C.QUEUE_BUCKETS);
  const tb = bucket(J.timeInPhase, C.TIME_BUCKETS);
  // 6 * 6 * 2 * 4 = 288 states
  return ((ns * 6 + ew) * 2 + J.phase) * 4 + tb;
}
export const NUM_STATES = 6 * 6 * 2 * 4;

// ---- fixed-timer baseline ----
export function runFixedTimer(seed = 1, demandScale = 1) {
  const sim = new Sim(seed, demandScale);
  for (let s = 0; s < C.EPISODE_STEPS; s++) {
    sim.junctions.forEach((J, i) => {
      if (J.clearance === 0 && J.timeInPhase >= C.FIXED_GREEN) sim.requestSwitch(i);
    });
    sim.step();
  }
  return { totalWait: sim.totalWait, avgQueue: sim.totalWait / C.EPISODE_STEPS };
}
