// level.js — 3D stage layouts and how each block behaves under the current rules.
//
// A stage is a list of boxes. Every box has a min/max corner (world units ≈ metres) and either
//   color: gray | red | blue | green   → solid by default; rules can change what a color does
//   fixed: lava | spike | exit         → never changes
// y is up. The runner starts standing on the `start` point.

export const COLORS = ['gray', 'red', 'blue', 'green'];

// The three colonies (must match COLONIES in server.js). Each one rules a stretch of the course.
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
function LAVA_SEA(y, size = 140, cx = 0, cz = 0) {
  return { min: [cx - size / 2, y - 2, cz - size / 2], max: [cx + size / 2, y, cz + size / 2], fixed: 'lava' };
}

function stageOne() {
  return {
    name: 'The Ascent',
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
    name: 'The Spiral',
    start: [7, 0, 0],
    boxes,
  };
}

// ---------------------------------------------------------------- generated stages
// From stage 3 on, stages are generated: every stage number always builds the same course,
// and each one is a little harder — smaller islands, wider gaps, steeper climbs, more spikes.

const STAGE_NAMES = [
  'The Ascent', 'The Spiral', 'The Narrowing', 'Broken Steps', 'The Ossuary',
  'Thin Air', 'The Long Fall', 'Bone Bridges', 'The Gallows', 'The Last Shrine',
];

export function stageName(n) {
  return STAGE_NAMES[n - 1] || `Depth ${n}`;
}

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// The jump: height ≈ 2.4, and about 5 units of reach at full speed on level ground.
// Gaps are kept well inside that, tighter when the next island is higher.
function generateStage(n) {
  const r = seeded(n * 7919 + 17);
  const d = Math.min(1, (n - 3) / 10);                  // 0 at stage 3 → 1 at stage 13+
  const count = 9 + Math.floor(d * 6) + Math.floor(r() * 3);
  const palette = ['red', 'blue', 'green', 'gray'];

  const boxes = [];
  const islands = [];      // in climbing order
  const waypoints = [];    // where an autopilot should aim (used by tests)

  // start island
  let cx = 0, cy = 0, cz = 0, size = 6;
  boxes.push(P(0, 0, 0, 6, 6, 'gray'));
  islands.push({ x: 0, y: 0, z: 0, w: 6, d: 6 });
  waypoints.push([0, 0, 0]);

  let heading = r() * Math.PI * 2;
  let lastColor = 'gray';
  let afterWalkway = null;   // after a long walkway, carry straight on off its far end

  for (let i = 0; i < count; i++) {
    const last = islands[islands.length - 1];
    heading += (r() - 0.5) * 1.6;                       // wander
    if (afterWalkway !== null) heading = afterWalkway;

    // how much higher (or lower) the next island is
    const steps = d > 0.3 ? [0, 0.75, 1.25, 1.5, -1] : [0, 0.75, 1.25, -1];
    const dy = steps[Math.floor(r() * steps.length)];
    // the gap between islands
    let gap = 1.2 + d * 1.0 + r() * 0.6;
    gap = Math.min(gap, dy > 1 ? 2.0 : 2.7);

    // sometimes a long walkway with a spike strip to jump
    const long = i > 0 && i < count - 1 && r() < 0.15 + d * 0.2;
    let w, dd;
    let dirX = Math.sin(heading), dirZ = Math.cos(heading);
    afterWalkway = null;
    if (long) {
      // long walkways run along x or z
      if (Math.abs(dirX) > Math.abs(dirZ)) { dirX = Math.sign(dirX); dirZ = 0; w = 11; dd = 2.6; }
      else { dirX = 0; dirZ = Math.sign(dirZ); w = 2.6; dd = 11; }
      afterWalkway = Math.atan2(dirX, dirZ);
    } else {
      const s = Math.max(2.0, 3.2 - d * 1.2 + (r() - 0.5) * 0.5);
      w = s; dd = s;
    }
    if (i === count - 1) { w = 4; dd = 4; }              // the exit island

    // distance from centre to centre along the heading, so the edge-to-edge gap is `gap`:
    // how far you walk from an island's centre, in this direction, before you step off its edge
    const exitDist = (iw, id) => Math.min(
      Math.abs(dirX) > 1e-6 ? iw / 2 / Math.abs(dirX) : Infinity,
      Math.abs(dirZ) > 1e-6 ? id / 2 / Math.abs(dirZ) : Infinity
    );
    const halfLast = exitDist(last.w, last.d);
    const halfNext = exitDist(w, dd);
    const dist = halfLast + gap + halfNext;
    cx = last.x + dirX * dist;
    cz = last.z + dirZ * dist;
    // never drop down onto a spiked walkway: a falling jump carries you onto the spikes
    cy = last.y + (i === 0 || long ? Math.max(0, dy) : dy);

    let color = palette[Math.floor(r() * palette.length)];
    if (color === lastColor) color = palette[(palette.indexOf(color) + 1) % palette.length];
    lastColor = color;
    if (i === count - 1) color = 'gray';

    boxes.push(P(cx, cy, cz, w, dd, color));
    islands.push({ x: cx, y: cy, z: cz, w, d: dd });

    if (long) {
      // spikes just past the middle: room to land before them, and room to land again after jumping them
      const sx = cx + dirX * 0.75, sz = cz + dirZ * 0.75;
      boxes.push(SPIKES(sx, cy, sz, dirX ? 0.9 : w, dirZ ? 0.9 : dd));
      // aim for the far end of the walkway
      waypoints.push([cx + dirX * (w / 2 - 0.6), cy, cz + dirZ * (dd / 2 - 0.6)]);
    } else {
      waypoints.push([cx, cy, cz]);
    }
  }

  const exit = islands[islands.length - 1];
  boxes.push(EXIT(exit.x, exit.y, exit.z));

  // a sea underneath and a sky-floor above, sized to the course
  const xs = islands.map((i) => i.x), zs = islands.map((i) => i.z), ys = islands.map((i) => i.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const midX = (minX + maxX) / 2, midZ = (minZ + maxZ) / 2;
  const span = Math.max(maxX - minX, maxZ - minZ);
  boxes.unshift(LAVA_SEA(Math.min(...ys) - 6, span + 120, midX, midZ));
  boxes.push(P(midX, Math.max(...ys) + 10, midZ, maxX - minX + 14, maxZ - minZ + 14, 'gray', 1));

  return { name: stageName(n), start: [0, 0, 0], boxes, waypoints };
}

// index 0 = stage 1. Stages 1 and 2 are hand-made; every stage after that is generated.
export function buildLevel(index) {
  const n = index + 1;
  const def = n === 1 ? stageOne() : n === 2 ? stageTwo() : generateStage(n);
  def.number = n;
  def.name = `Stage ${n} — ${def.name}`;
  def.boxes.forEach((b, i) => {
    b.id = i;
    b.offset = 0;      // how far a drifting block has slid from home (x axis)
  });
  assignColonies(def);
  markSanctuaries(def);
  addSeals(def);
  // the middle of the course, for placing the sky, the eye and the abyss
  const isl = def.boxes.filter((b) => b.colony !== undefined);
  const xs = isl.map((b) => (b.min[0] + b.max[0]) / 2), zs = isl.map((b) => (b.min[2] + b.max[2]) / 2);
  def.center = [(Math.min(...xs) + Math.max(...xs)) / 2, 0, (Math.min(...zs) + Math.max(...zs)) / 2];
  def.lowest = Math.min(...def.boxes.filter((b) => b.fixed === 'lava').map((b) => b.max[1]));
  return def;
}

// The start island and the exit island are sanctuaries: no law can change them. Otherwise
// "gray is lava" (every course starts on gray) would kill a runner the instant it spawns, forever.
function markSanctuaries(level) {
  const islands = level.boxes.filter((b) => b.colony !== undefined);
  if (islands.length) islands[0].sanctuary = true;
  const exit = level.boxes.find((b) => b.fixed === 'exit');
  if (exit) {
    const cx = (exit.min[0] + exit.max[0]) / 2, cz = (exit.min[2] + exit.max[2]) / 2;
    const home = islands.find((b) => b.min[0] <= cx && cx <= b.max[0] && b.min[2] <= cz && cz <= b.max[2]);
    if (home) home.sanctuary = true;
  }
}

// ---------------------------------------------------------------- seal stones
// Laws can make a color deadly (lava, "touching it kills") or make it vanish (ghost). If a course has to
// pass through an island of that color, the stage would become impossible. So every island carries
// golden seal stones that no law can touch: when an island is cursed, you cross it by jumping from seal
// to seal. Deadly, but always possible. Seals are spaced so every hop is within jumping range.
export const SEAL = { size: 1.3, height: 0.06, step: 2.3 };

function addSeals(level) {
  const islands = level.boxes.filter((b) => b.colony !== undefined && !b.sanctuary);
  const spikes = level.boxes.filter((b) => b.fixed === 'spike');
  const seals = [];
  for (const isl of islands) {
    const w = isl.max[0] - isl.min[0];
    const d = isl.max[2] - isl.min[2];
    const top = isl.max[1];
    const cx = (isl.min[0] + isl.max[0]) / 2;
    const cz = (isl.min[2] + isl.max[2]) / 2;
    const long = Math.max(w, d) > 6;
    const axis = w >= d ? 0 : 2;
    const across = Math.min(SEAL.size, Math.min(w, d) - 0.3);

    // where the seals go along the island's long side (one in the middle of an ordinary island)
    let spots = [0];
    if (long) {
      const len = Math.max(w, d);
      const n = Math.ceil((len - 1.4) / SEAL.step) + 1;
      const first = -(len / 2) + 0.7;
      const gap = (len - 1.4) / (n - 1);
      spots = Array.from({ length: n }, (_, i) => first + i * gap);
    }
    isl.seals = [];
    for (const off of spots) {
      const x = axis === 0 ? cx + off : cx;
      const z = axis === 2 ? cz + off : cz;
      const sx = axis === 0 ? SEAL.size : across;
      const sz = axis === 2 ? SEAL.size : across;
      const seal = {
        min: [x - sx / 2, top, z - sz / 2],
        max: [x + sx / 2, top + SEAL.height, z + sz / 2],
        seal: true,
        sanctuary: true,
        island: isl,
      };
      // never under a spike strip — those you have to jump
      const blocked = spikes.some((sp) => sp.min[1] >= top - 0.01 && sp.min[1] <= top + 0.01 &&
        seal.min[0] < sp.max[0] && seal.max[0] > sp.min[0] && seal.min[2] < sp.max[2] && seal.max[2] > sp.min[2]);
      if (blocked) continue;
      isl.seals.push(seal);
      seals.push(seal);
    }
  }
  const base = level.boxes.length;
  seals.forEach((s, i) => { s.id = base + i; s.offset = 0; });
  level.boxes.push(...seals);
}

// Split the course's islands into three territories, in the order you climb them.
// Big slabs (the sky, the pillar) belong to no one.
function assignColonies(level) {
  const islands = level.boxes.filter((b) => {
    if (!b.color) return false;
    const w = b.max[0] - b.min[0];
    const d = b.max[2] - b.min[2];
    const h = b.max[1] - b.min[1];
    return Math.max(w, d) < 13 && h < 2;     // not the sky slab or the stone pillar
  });
  islands.forEach((b, i) => {
    b.colony = Math.min(COLONIES.length - 1, Math.floor((i * COLONIES.length) / islands.length));
    b.pathIndex = i;           // its place along the climb
  });
}

// What a block does right now, given the active modifiers from the rule engine.
export function behaviourOf(box, mods) {
  if (box.fixed) return box.fixed;
  if (box.sanctuary) return 'solid';
  return (mods && mods.colorBehaviour[box.color]) || 'solid';
}

// Seal stones are only there when their island needs them (lava, a ghost, a deadly law, lava rain).
// The rest of the time the island is one even surface, so bouncing or sliding works anywhere on it.
export function sealOut(box, mods) {
  return !!(mods && mods.sealed && box.island && mods.sealed.includes(box.island.color));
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
    if (box.fixed || box.seal) continue;
    const drifting = behaviourOf(box, mods) === 'drift';
    const target = drifting ? Math.sin(time * DRIFT_SPEED + box.id * 1.7) * DRIFT_RANGE : 0;
    const next = box.offset + (target - box.offset) * Math.min(1, dt * 4);
    const delta = next - box.offset;
    if (Math.abs(delta) < 1e-6) continue;
    box.offset = next;
    box.min[0] += delta;
    box.max[0] += delta;
    for (const s of box.seals || []) {        // its seal stones ride along
      s.min[0] += delta;
      s.max[0] += delta;
      if (runner && runner.onGround && runner.groundBox === s) runner.pos[0] += delta;
    }
    if (runner && runner.onGround && runner.groundBox === box) runner.pos[0] += delta;
  }
}
