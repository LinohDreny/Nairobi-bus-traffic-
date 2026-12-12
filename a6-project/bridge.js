// bridge.js — tiny shared event hub between the sim (worker) and the 3D components. No A-Frame dependency.
export const SP = 36;                       // world units between junctions (300 m in the sim)
export const jx = j => (j - 1.5) * SP;      // world x of junction j
export const simToWorldX = xm => (xm / 300 - 1.5) * SP;

export const bridge = Object.assign(new EventTarget(), {
  snap: null, info: null, selected: 1, events: [], lastRl: [], workerMode: '…',
  send() {}, train() {},
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); },
  select(j) { this.selected = j; this.emit('select', j); },
});
