// runner.js — the player: movement, gravity, box collisions, contacts. Pure logic, no drawing.

import { behaviourOf, isSolid, sealOut } from './level.js';

export const PHYS = {
  gravity: 30,      // units/s²
  speed: 6.5,       // units/s
  jump: 12,         // units/s   (≈2.4 units jump height at normal gravity)
  maxFall: 40,
  half: [0.3, 0.45, 0.3],   // half-size of the runner's box at size 1
  accelGround: 14,
  accelIce: 1.6,
  accelAir: 6,
  bounce: 1.25,
  bounceBoost: 1.2,  // pressing jump just before a bounce
  wind: 9,          // how hard 1 unit of wind pushes (units/s²)
  killBelow: -24,   // falling this far below the sea means you're gone
};

const EPS = 0.001;
const COYOTE = 0.12;    // seconds
const AXES = [0, 2, 1];   // x, then z, then y

export class Runner {
  constructor(level) {
    this.setLevel(level);
  }

  setLevel(level) {
    this.level = level;
    this.spawn = [level.start[0], level.start[1] + PHYS.half[1] + EPS, level.start[2]];
    this.respawn();
  }

  respawn() {
    this.pos = [...this.spawn];
    this.vel = [0, 0, 0];
    this.onGround = true;           // so spawning doesn't count as a "land"
    this.groundBehaviour = 'solid';
    this.groundBox = null;
    this.touching = new Set();
    this.stillTime = 0;
    this.heading = Math.PI;         // facing -z
  }

  half(size) {
    return PHYS.half.map((h) => h * size);
  }

  overlaps(box, half, pad = 0) {
    for (let a = 0; a < 3; a++) {
      if (this.pos[a] + half[a] + pad <= box.min[a]) return false;
      if (this.pos[a] - half[a] - pad >= box.max[a]) return false;
    }
    return true;
  }

  // input: { moveX, moveZ } world-space direction (length ≤ 1), jumpPressed
  update(dt, input, mods) {
    const events = [];
    const half = this.half(mods.size);

    // ---- horizontal intent ----
    let mx = input.moveX || 0;
    let mz = input.moveZ || 0;
    // (a "reverse" law swaps left and right when turning — that happens in main.js, which steers)
    const moving = Math.hypot(mx, mz) > 0.01;
        if (input.heading !== undefined) this.heading = input.heading;
    else if (moving) this.heading = Math.atan2(mx, mz);

    let accel = PHYS.accelAir;
    if (this.onGround) accel = this.groundBehaviour === 'ice' ? PHYS.accelIce : PHYS.accelGround;
    const k = Math.min(1, accel * dt);
    this.vel[0] += (mx * PHYS.speed * mods.speed - this.vel[0]) * k;
    this.vel[2] += (mz * PHYS.speed * mods.speed - this.vel[2]) * k;

    // ---- wind: a steady push along +x (negative wind blows the other way) ----
    if (mods.wind) this.vel[0] += mods.wind * PHYS.wind * dt;

    // ---- gravity & jump ----
    const g = -PHYS.gravity * mods.gravity;          // negative = falls down
    const down = Math.sign(g) || -1;                 // -1 normally, +1 when flipped
    this.vel[1] += g * dt;
    const maxFall = PHYS.maxFall * Math.max(1, Math.abs(mods.gravity));
    this.vel[1] = Math.max(-maxFall, Math.min(maxFall, this.vel[1]));

    // coyote time: a jump still works for a moment after stepping off an edge (or off a seal stone)
    this.coyote = this.onGround ? COYOTE : Math.max(0, (this.coyote || 0) - dt);
    if (input.jumpPressed && (this.onGround || this.coyote > 0)) {
      this.coyote = 0;
      const from = this.groundColor();                 // the colour you jumped from (for "jumping while on red")
      const fromAny = this.groundColor(true);
      this.vel[1] = -down * PHYS.jump * mods.jump;
      this.onGround = false;
      events.push({ type: 'jump', color: from, colorAny: fromAny, zone: this.groundZone() });
    } else if (input.jumpPressed) {
      this.jumpBuffer = 0.18;                          // pressed in the air: a bouncy landing soon after goes higher
    }
    this.jumpBuffer = Math.max(0, (this.jumpBuffer || 0) - dt);
    this.events = events;

    // ---- move & collide, one axis at a time ----
    const wasGround = this.onGround;
    this.onGround = false;
    for (const axis of AXES) {
      this.pos[axis] += this.vel[axis] * dt;
      this.collide(axis, half, mods, down);
    }
    if (this.onGround && !wasGround) events.push({ type: 'land', color: this.groundColor(), colorAny: this.groundColor(true), zone: this.groundZone() });

    // ---- contacts: hazards, exit, color touches ----
    const touchingNow = new Set();
    let died = null;
    let exit = false;
    let warded = false;
    for (const box of this.level.boxes) {
      if (!this.overlaps(box, half, 0.04)) continue;
      const b = behaviourOf(box, mods);
      if (b === 'lava') {
        if (mods.ward) warded = true;              // a ward: the lava can't burn you
        else died = died || 'lava';
      }
      if (b === 'spike') died = died || 'spike';
      if (b === 'exit') exit = true;
      // sanctuaries don't count as touching a color, so "touching gray kills" can't trap you at the start
      if (box.color && b !== 'ghost' && !box.sanctuary) touchingNow.add(box.color);
    }
    for (const color of touchingNow) {
      if (!this.touching.has(color)) {
        events.push({ type: 'touch', color });
      }
    }
    this.touching = touchingNow;

    const floor = (this.level.lowest ?? -6) + PHYS.killBelow;     // a little below the sea
    if (this.pos[1] < floor || this.pos[1] > floor + 100) died = died || 'fell';

    // ---- standing still (for "standstill:N" rules) ----
    const hSpeed = Math.hypot(this.vel[0], this.vel[2]);
    if (this.onGround && !moving && hSpeed < 0.3) this.stillTime += dt;
    else this.stillTime = 0;

    if (warded && !died) events.push({ type: 'warded', cause: 'lava' });
    if (died) events.push({ type: 'die', cause: died });
    else if (exit) events.push({ type: 'exit' });
    return events;
  }

  // the colour under your feet, or null in the air or on safe ground (the start and the gate).
  // strict (the default): a seal stone doesn't count either, so a harmful law about a colour can always
  // be escaped by standing on one. loose: a seal stone counts as the colour of its island, so a helpful
  // law ("stand on blue to fly") works wherever on the island you stand.
  groundColor(loose = false) {
    let box = this.onGround ? this.groundBox : null;
    if (box && box.seal && loose) box = box.island || null;
    return box && !box.sanctuary && box.color ? box.color : null;
  }

  // the colony whose territory you're standing in (a seal stone belongs to its island), or null
  groundZone() {
    let box = this.onGround ? this.groundBox : null;
    if (box && box.seal) box = box.island || null;
    return box && box.colony !== undefined ? box.colony : null;
  }

  collide(axis, half, mods, down) {
    const v = this.vel[axis];
    if (v === 0) return;
    let hit = null;
    for (const box of this.level.boxes) {
      if (box.seal && !sealOut(box, mods)) continue;               // a seal stone that isn't needed isn't there
      const b = behaviourOf(box, mods);
      if (!isSolid(b) && !(b === 'lava' && mods.ward)) continue;   // warded: lava holds you like stone
      if (!this.overlaps(box, half)) continue;
      // a low lip (a seal stone) is stepped onto, not walked into
      if (axis !== 1 && down < 0 && box.max[1] - (this.pos[1] - half[1]) <= 0.12) {
        this.pos[1] = box.max[1] + half[1] + EPS;
        continue;
      }
      if (v > 0 && (hit === null || box.min[axis] < hit.box.min[axis])) hit = { box, b };
      if (v < 0 && (hit === null || box.max[axis] > hit.box.max[axis])) hit = { box, b };
    }
    if (!hit) return;

    if (v > 0) this.pos[axis] = hit.box.min[axis] - half[axis] - EPS;
    else this.pos[axis] = hit.box.max[axis] + half[axis] + EPS;

    if (axis === 1 && Math.sign(v) === down) {
      // landed on something (in the direction gravity pulls)
      if (hit.b === 'bouncy') {
        // a bounce is always higher than a jump (it follows jump laws), and higher still if you press jump
        const boost = this.jumpBuffer > 0 ? PHYS.bounceBoost : 1;
        this.jumpBuffer = 0;
        this.vel[1] = -down * PHYS.jump * mods.jump * PHYS.bounce * boost;
        if (this.events) this.events.push({ type: 'bounce', high: boost > 1 });
        return;
      }
      this.onGround = true;
      this.groundBehaviour = hit.b;
      this.groundBox = hit.box;
    }
    this.vel[axis] = 0;
  }
}
