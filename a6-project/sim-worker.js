// sim-worker.js — the whole simulation + ML + inference engine runs here (not on the render thread).
import { SimHost } from './sim-host.js';
const host = new SimHost(msg => postMessage(msg));
onmessage = e => host.handle(e.data);
host.init().then(() => host.start());
