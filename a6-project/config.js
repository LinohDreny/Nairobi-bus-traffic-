// config.js — every viva-tweakable constant lives here
export const CONFIG = {
  // --- simulation ---
  NUM_JUNCTIONS: 4,
  DECISION_INTERVAL: 5,       // agent picks keep/switch every 5 s (1 sim step = 1 s)
  EPISODE_STEPS: 900,         // 15 simulated minutes
  ARRIVAL_NS: 0.12,           // veh/s per side-street approach
  ARRIVAL_EW: 0.20,           // veh/s per arterial approach
  DISCHARGE_RATE: 0.5,        // veh/s per green approach
  PASS_THROUGH: 0.7,          // fraction of E/W departures that continue to the next junction
  // --- safety constants (these move into kb.json as rules in step 3) ---
  MIN_GREEN: 8,               // s
  ALL_RED: 2,                 // s clearance between phases
  // --- ambulance model ---
  JUNCTION_SPACING: 300,      // m
  AMB_SPEED: 14,              // m/s (~50 km/h)
  STOP_LINE: 10,              // m before junction centre
  AMB_QUEUE_DELAY: 0.4,       // s of delay per queued vehicle in its way
  // --- fixed-timer baseline ---
  FIXED_GREEN: 30,
  // --- Q-learning ---
  ALPHA: 0.1,
  GAMMA: 0.9,
  SHARED_REWARD: 0.3,         // 0 = fully selfish junctions, 1 = fully cooperative
  SWITCH_PENALTY: 3,          // discourages thrashing (each switch burns all-red time)
  EPS_START: 1.0,
  EPS_END: 0.05,
  EPS_DECAY_EPISODES: 600,
  TRAIN_EPISODES: 1000,
  CHECKPOINT_EVERY: 25,       // validate every N episodes and keep the best Q-tables
  ALPHA_END: 0.01,            // alpha decays linearly to this
  // --- state discretisation ---
  QUEUE_BUCKETS: [2, 6, 12, 24, 48],  // 6 levels, last = 48+
  TIME_BUCKETS: [8, 20, 40],  // <8 ->0, <=20 ->1, <=40 ->2, else 3
};
