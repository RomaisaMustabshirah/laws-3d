// level.js — 3D stage layouts and how each block behaves under the current rules.
//
// A stage is a list of boxes. Every box has a min/max corner (world units ≈ metres) and either
//   color: gray | red | blue | green   → solid by default; rules can change what a color does
//   fixed: lava | spike | exit         → never changes
// y is up. The runner starts standing on the `start` point.

export const COLORS = ['gray', 'red', 'blue', 'green'];

// The three colonies (must match COLONIES in server.py). Each one rules a stretch of the course.
export const COLONIES = [
  { id: 0, name: 'Amber', color: '#ffb020' },
  { id: 1, name: 'Violet', color: '#a970ff' },
  { id: 2, name: 'Teal', color: '#20d0c0' },
];
export const BEHAVIOURS = ['solid', 'lava', 'bouncy', 'ice', 'ghost', 'drift'];

const SLAB = 0.6;   // platform thickness

// Platform whose TOP surface is at yTop, centred on (x, z), size w × d.
function P(x, yTop, z, w, d, color, h = SLAB) {
  return {
    min: [x - w / 2, yTop - h, z - d / 2],
    max: [x + w / 2, yTop, z + d / 2],
    color,
  };
}

// A strip of spikes standing on a surface at yTop.
function SPIKES(x, yTop, z, w, d) {
  return { min: [x - w / 2, yTop, z - d / 2], max: [x + w / 2, yTop + 0.55, z + d / 2], fixed: 'spike' };
}

// The exit portal, standing on a surface at yTop.
function EXIT(x, yTop, z) {
  return { min: [x - 0.7, yTop, z - 0.2], max: [x + 0.7, yTop + 2.2, z + 0.2], fixed: 'exit' };
}

// The lava sea under everything.
function LAVA_SEA(y, size = 140) {
  return { min: [-size / 2, y - 2, -size / 2], max: [size / 2, y, size / 2], fixed: 'lava' };
}

function stageOne() {
  return {
    name: 'Stage 1 — The Ascent',
    start: [0, 0, 1.5],
    boxes: [
      LAVA_SEA(-6),
      P(0, 0, 0, 6, 6, 'gray'),               // start island
      P(0, 0, -6, 3, 3, 'blue'),
      P(0, 1.5, -11, 3, 3, 'green'),
      P(4.5, 3, -13, 3, 3, 'red'),
      P(11, 3, -13, 8, 3, 'gray'),
      SPIKES(13, 3, -13, 1, 3),
      P(17.5, 4.5, -13, 3, 3, 'blue'),
      P(17.5, 6, -8, 3, 3, 'green'),
      P(17.5, 7.5, -3, 3, 3, 'red'),
      P(12.5, 7.5, -3, 3, 3, 'blue'),
      P(7, 9, -3, 4, 4, 'gray'),              // exit island
      EXIT(7, 9, -4),
      P(9, 18, -6, 36, 30, 'gray', 1),         // the sky's floor — you'll meet it if gravity flips
    ],
  };
}

function stageTwo() {
  const boxes = [LAVA_SEA(-6), P(0, 20.5, 0, 3, 3, 'gray', 27)]; // lava + central pillar
  const cycle = ['blue', 'green', 'red', 'gray'];
  const n = 12;
  let last = null;
  for (let i = 0; i < n; i++) {
    const a = i * 0.62;
    const x = Math.cos(a) * 7;
    const z = Math.sin(a) * 7;
    const y = i * 1.25;
    boxes.push(P(x, y, z, 2.8, 2.8, i === 0 ? 'gray' : cycle[i % cycle.length]));
    last = [x, y, z];
  }
  boxes.push(EXIT(last[0], last[1], last[2]));
  boxes.push(P(0, 24, 0, 40, 40, 'gray', 1));    // ceiling
  return {
    name: 'Stage 2 — The Spiral',
    start: [7, 0, 0],
    boxes,
  };
}

export const LEVELS = [stageOne, stageTwo];

export function buildLevel(index) {
  const def = LEVELS[index % LEVELS.length]();
  def.boxes.forEach((b, i) => {
    b.id = i;
    b.offset = 0;      // how far a drifting block has slid from home (x axis)
  });
  assignColonies(def);
  return def;
}

// Split the course's islands into three territories, in the order you climb them.
// Big slabs (the sky, the pillar) belong to no one.
function assignColonies(level) {
  const islands = level.boxes.filter((b) => {
    if (!b.color) return false;
    const w = b.max[0] - b.min[0];
    const h = b.max[1] - b.min[1];
    return w < 10 && h < 2;
  });
  islands.forEach((b, i) => {
    b.colony = Math.min(COLONIES.length - 1, Math.floor((i * COLONIES.length) / islands.length));
  });
}

// What a block does right now, given the active modifiers from the rule engine.
export function behaviourOf(box, mods) {
  if (box.fixed) return box.fixed;
  return (mods && mods.colorBehaviour[box.color]) || 'solid';
}

export function isSolid(behaviour) {
  return behaviour === 'solid' || behaviour === 'bouncy' || behaviour === 'ice' || behaviour === 'drift';
}

// Drifting blocks slide side to side. Blocks that stop drifting ease back home.
// A runner standing on a drifting block is carried with it.
const DRIFT_RANGE = 1.8;   // units either side of home
const DRIFT_SPEED = 1.3;   // radians per second

export function updateDrift(level, mods, time, dt, runner) {
  for (const box of level.boxes) {
    if (box.fixed) continue;
    const drifting = behaviourOf(box, mods) === 'drift';
    const target = drifting ? Math.sin(time * DRIFT_SPEED + box.id * 1.7) * DRIFT_RANGE : 0;
    const next = box.offset + (target - box.offset) * Math.min(1, dt * 4);
    const delta = next - box.offset;
    if (Math.abs(delta) < 1e-6) continue;
    box.offset = next;
    box.min[0] += delta;
    box.max[0] += delta;
    if (runner && runner.onGround && runner.groundBox === box) runner.pos[0] += delta;
  }
}
