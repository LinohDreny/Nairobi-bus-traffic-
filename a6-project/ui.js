// ui.js — DOM control panel (buttons, sliders, viva-tuning). Talks to the simulation only through bridge.send().
import { bridge } from './bridge.js';
const $ = id => document.getElementById(id);

export function initUI() {
  const send = m => bridge.send(m);
  let paused = false;

  document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => send({ type: 'mode', mode: b.dataset.mode }));
  $('spawnE').onclick = () => send({ type: 'spawn', dir: 1 });
  $('spawnW').onclick = () => send({ type: 'spawn', dir: -1 });
  $('pause').onclick = () => { paused = !paused; send({ type: 'pause', value: paused }); $('pause').textContent = paused ? 'Resume' : 'Pause'; };
  $('step').onclick = () => send({ type: 'step' });
  $('reset').onclick = () => send({ type: 'reset' });
  $('speed').onchange = e => send({ type: 'speed', value: Number(e.target.value) });
  $('demand').oninput = e => { $('demandV').textContent = Number(e.target.value).toFixed(2); send({ type: 'demand', value: Number(e.target.value) }); };
  document.querySelectorAll('[data-fault]').forEach(c => c.onchange = () => send({ type: 'fault', j: Number(c.dataset.fault), on: c.checked }));
  document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => bridge.setView(b.dataset.view));

  window.addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
    if (e.key >= '1' && e.key <= '4') bridge.select(Number(e.key) - 1);
    else if (e.key === 'e' || e.key === 'E') send({ type: 'spawn', dir: 1 });
    else if (e.key === 'q' || e.key === 'Q') send({ type: 'spawn', dir: -1 });
    else if (e.key === ' ') { e.preventDefault(); $('pause').click(); }
  });

  // ---- live status ----
  bridge.addEventListener('mode-label', () => { $('worker').textContent = bridge.workerMode; });
  bridge.addEventListener('snapshot', e => {
    const s = e.detail;
    $('status').textContent = `t=${s.t}s  |  mode: ${s.mode.toUpperCase()}  |  waiting now: ${s.metrics.totalQueue}  |  avg(60s): ${s.metrics.avgQueue60.toFixed(1)}`;
    document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === s.mode));
    $('ambres').innerHTML = s.metrics.amb.length
      ? s.metrics.amb.slice(-4).reverse().map(a => `#${a.id} ${a.dir > 0 ? '&rarr;' : '&larr;'} ${a.travel}s (stopped ${a.stopped}s) <i>${a.mode}</i>`).join('<br>')
      : '<i>no ambulance yet - press E or Q (free-flow = 87 s)</i>';
  });
  bridge.addEventListener('select', e => { $('sel').textContent = `Selected: J${e.detail + 1}`; });
  $('sel').textContent = 'Selected: J2';

  // ---- viva panel: live edit rules / constants ----
  const ruleSel = $('ruleSel'), constSel = $('constSel');
  bridge.addEventListener('info', e => {
    const info = e.detail;
    const keepR = ruleSel.value, keepC = constSel.value;
    ruleSel.innerHTML = info.rules.map(r => `<option value="${r.id}">${r.id} ${r.name} [${r.group}]</option>`).join('');
    constSel.innerHTML = Object.keys(info.consts).map(k => `<option>${k}</option>`).join('');
    if (keepR) ruleSel.value = keepR; if (keepC) constSel.value = keepC;
    const fillR = () => { const r = info.rules.find(x => x.id === ruleSel.value); if (r) { $('rulePri').value = r.priority; $('ruleCf').value = r.cf; } };
    const fillC = () => { $('constVal').value = info.consts[constSel.value]; };
    ruleSel.onchange = fillR; constSel.onchange = fillC; fillR(); fillC();
  });
  $('applyRule').onclick = () => { send({ type: 'setRule', id: ruleSel.value, priority: $('rulePri').value, cf: $('ruleCf').value }); $('vivaMsg').textContent = `applied to ${ruleSel.value}`; };
  $('applyConst').onclick = () => { send({ type: 'setConst', name: constSel.value, value: $('constVal').value }); $('vivaMsg').textContent = `applied ${constSel.value}`; };

  // ---- retrain RL with new hyperparameters ----
  $('train').onclick = () => {
    $('trainMsg').textContent = 'training in worker...';
    bridge.train({ ALPHA: $('hpA').value, GAMMA: $('hpG').value, TRAIN_EPISODES: $('hpE').value, SWITCH_PENALTY: $('hpP').value, SHARED_REWARD: $('hpS').value });
  };
  bridge.addEventListener('train-progress', e => { $('trainMsg').textContent = `episode ${e.detail.ep}/${e.detail.total}  eps=${e.detail.eps.toFixed(2)}`; });
  bridge.addEventListener('train-done', e => {
    const ev = e.detail.eval;
    $('trainMsg').innerHTML = 'done - new policy loaded:<br>' + Object.entries(ev).map(([d, v]) => `demand x${d}: fixed ${v.fixed.toFixed(1)} &rarr; RL ${v.rl.toFixed(1)}`).join('<br>');
    drawCurve(e.detail.curve);
  });
  $('origPolicy').onclick = async () => { const p = await (await fetch('policy.json')).json(); send({ type: 'loadPolicy', policy: p }); $('trainMsg').textContent = 'original policy restored'; };
  fetch('learning_curve.json').then(r => r.json()).then(drawCurve).catch(() => {});
}

function drawCurve(data) {
  const c = $('curve'), g = c.getContext('2d'); g.clearRect(0, 0, c.width, c.height);
  const w = 20, sm = data.map((_, i) => { const s = data.slice(Math.max(0, i - w), i + 1); return s.reduce((a, b) => a + b, 0) / s.length; });
  const max = Math.max(...sm), min = Math.min(...sm);
  g.strokeStyle = '#38bdf8'; g.lineWidth = 2; g.beginPath();
  sm.forEach((v, i) => { const x = i / (sm.length - 1) * (c.width - 10) + 5, y = c.height - 14 - (v - min) / (max - min + 1e-9) * (c.height - 24); i ? g.lineTo(x, y) : g.moveTo(x, y); });
  g.stroke(); g.fillStyle = '#94a3b8'; g.font = '10px sans-serif';
  g.fillText('episodes ->', c.width - 62, c.height - 2); g.fillText(`avg queue (smoothed) ${max.toFixed(0)} -> ${sm[sm.length - 1].toFixed(0)}`, 6, 11);
}
