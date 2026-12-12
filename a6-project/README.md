# COM 316 Assignment 2 — Case Study A6
## Nairobi Smart Intersection Signal Control & Emergency Corridor AI

Neuro-symbolic, 100 % client-side. **Q-learning proposes, rules + FOPL constraints decide.**

### Run it (needs a local server, NOT double-click)
1. Unzip, open the folder in VS Code.
2. Install the **Live Server** extension, right-click `index.html` -> *Open with Live Server*.
   (or in a terminal here: `python -m http.server 8000` -> http://localhost:8000)
3. No internet needed: A-Frame is bundled in `lib/`.

### Headless tests (Node 18+)
    node train.mjs          # retrain the Q-tables, writes policy.json
    node test-engine.mjs    # rule engine / ambulance / constraint / fault tests
    node test-host.mjs      # worker runtime test

### File map  (maps to the assignment's required modules)
| File | Role |
|---|---|
| `kb.json` | 29 production rules (4 groups), CFs, priorities, 4 FOPL constraints |
| `MLModel.js` | Multi-agent tabular Q-learning (one agent per junction) |
| `InferenceEngine.js` | Forward chaining, CFs (MYCIN), non-monotonic defaults, conflict resolution, constraint verifier |
| `Sim.js`, `Controller.js`, `config.js` | Traffic + ambulance simulation, RL->logic glue, all constants |
| `sim-host.js` + `sim-worker.js` | Runs everything in a **Web Worker** (fallback: main thread) |
| `train-core.js` + `train-worker.js` | Retraining from the browser, in its own worker |
| `components.js`, `bridge.js` | A-Frame components (read snapshots, mutate entities only) + 3D XAI board |
| `ui.js`, `main.js`, `index.html` | Controls, boot, viva panels |

### Demo script (5 min)
1. Hybrid mode, watch queues; click a junction pad -> XAI board shows Q-values + rules.
2. Press **E**: ambulance. Watch rings turn red/blue, lights go green ahead of it (green wave), board shows R13->R14->R17->R19 chain and BELIEF RETRACTED `rl_controls`.
3. After it passes: R24 restores the default (BELIEF ADDED `rl_controls`).
4. Tick **Detector fault J2**: R26 -> fixed-timer fallback.
5. Switch to *Fixed timer* / *RL only* and repeat E: compare ambulance times in the panel.

### Viva cheat-sheet (each member picks one)
* Rule: *Viva > live-edit* — change `R19` priority to 10, press E, explain why the ambulance now stops.
* Constant: `MIN_GREEN`, `AMB_LEAD_MARGIN`, `EMERGENCY_MIN_TIME`.
* ML: *Retrain* with a different alpha/gamma/episodes, compare the printed fixed-vs-RL queues.

### Results (simulation, 20 seeds, avg queue; lower = better)
| demand | fixed | RL only | hybrid |
|---|---|---|---|
| x0.7 | 14.0 | 11.1 | 9.8 |
| x1.0 | 24.5 | 17.6 | 16.1 |
| x1.3 | 53.0 | 62.4 | 32.3 |

Ambulance corridor time (free flow = 87 s): hybrid 88-89 s (stopped 2-3 s, always cleared);
fixed 109-139 s; RL-only 107-113 s and in 3 of 40 heavy-demand runs it never cleared within 15 min.

### Honest limitations (put these in the report)
* Results come from our own simplified simulator, not real Nairobi data.
* Tabular Q-learning is high-variance; we keep the best validated checkpoint.
* Vehicles are queue counts, not individually simulated cars; the 3D cars are a visual of those counts.
