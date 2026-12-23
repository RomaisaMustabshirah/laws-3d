// rain.js — lava rain: "It rains lava on blue".
//
// Blobs of lava fall onto the islands of a colour near the runner. A glowing mark shows where each one
// will land about a second before it does, so it can be dodged, and none ever lands on a seal stone,
// so there is always somewhere safe to stand. A blob that hits the runner kills it (a ward protects).

import * as THREE from '../vendor/three.module.js';

const WARN = 1.1;          // seconds from the mark appearing to the blob landing
const HEIGHT = 14;         // how high above the island a blob starts
const EVERY = 0.45;        // a new blob this often, per raining colour
const NEAR = 22;           // only islands this close to the runner get rain (no point raining out of sight)
const HIT = 0.5;           // how close to the landing spot counts as a hit (plus the runner's own size)
const MAX = 30;            // blobs in the air at once
const SPLASH = 0.35;       // seconds a splash lingers

function ringTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 6, 32, 32, 31);
  grad.addColorStop(0, 'rgba(255,120,40,0.0)');
  grad.addColorStop(0.55, 'rgba(255,90,30,0.55)');
  grad.addColorStop(0.8, 'rgba(255,60,20,0.95)');
  grad.addColorStop(1, 'rgba(255,40,10,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class LavaRain {
  constructor(world) {
    this.world = world;
    this.group = new THREE.Group();
    world.scene.add(this.group);
    this.drops = [];
    this.splashes = [];
    this.timers = {};
    this.markGeo = new THREE.PlaneGeometry(1, 1);
    this.markTex = ringTexture();
    this.blobGeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.blobMat = new THREE.MeshBasicMaterial({ color: 0xff6a1a });
    this.glowMat = new THREE.SpriteMaterial({
      map: world.glowTex, color: 0xff5010, transparent: true, opacity: 0.85,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
  }

  // islands of a colour that rain can fall on, near the runner
  islands(level, color, runner, mods) {
    return level.boxes.filter((b) => b.color === color && b.colony !== undefined && !b.sanctuary && !b.seal
      && (mods.colorBehaviour[b.color] || 'solid') !== 'ghost'
      && Math.hypot((b.min[0] + b.max[0]) / 2 - runner.pos[0], (b.min[2] + b.max[2]) / 2 - runner.pos[2]) < NEAR);
  }

  // a spot on top of the island, clear of its edges and its seal stones
  spot(island) {
    const pad = 0.25;
    for (let tries = 0; tries < 8; tries++) {
      const x = island.min[0] + pad + Math.random() * (island.max[0] - island.min[0] - pad * 2);
      const z = island.min[2] + pad + Math.random() * (island.max[2] - island.min[2] - pad * 2);
      const onSeal = (island.seals || []).some((s) =>
        x > s.min[0] - 0.45 && x < s.max[0] + 0.45 && z > s.min[2] - 0.45 && z < s.max[2] + 0.45);
      if (!onSeal) return { lx: x - island.min[0], lz: z - island.min[2] };
    }
    return null;
  }

  drop(island, color, rule) {
    const at = this.spot(island);
    if (!at) return;
    const mark = new THREE.Mesh(this.markGeo, new THREE.MeshBasicMaterial({
      map: this.markTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    mark.rotation.x = -Math.PI / 2;
    const blob = new THREE.Group();
    blob.add(new THREE.Mesh(this.blobGeo, this.blobMat));
    const glow = new THREE.Sprite(this.glowMat);
    glow.scale.set(1.4, 1.4, 1);
    blob.add(glow);
    blob.scale.set(1, 1.6, 1);              // stretched as it falls
    this.group.add(mark, blob);
    this.drops.push({ island, color, rule, ...at, t: 0, mark, blob });
  }

  remove(d) {
    this.group.remove(d.mark, d.blob);
    d.mark.material.dispose();
    this.drops = this.drops.filter((x) => x !== d);
  }

  clear() {
    for (const d of [...this.drops]) this.remove(d);
    for (const s of this.splashes) this.group.remove(s.sprite);
    this.splashes = [];
  }

  // mods.rain: { color: ruleId } for every colour it's raining on. Returns what happened to the runner:
  // { type: 'kill', ruleId } or { type: 'warded' }, and { type: 'splash', near } for sounds.
  update(dt, runner, mods, level) {
    const events = [];
    const raining = mods.rain || {};
    // rain that stopped (the law ended or was repealed): its blobs go with it
    for (const d of [...this.drops]) if (!raining[d.color]) this.remove(d);

    for (const [color, ruleId] of Object.entries(raining)) {
      this.timers[color] = (this.timers[color] || 0) - dt;
      if (this.timers[color] > 0 || this.drops.length >= MAX) continue;
      this.timers[color] = EVERY * (0.6 + Math.random() * 0.8);
      const choices = this.islands(level, color, runner, mods);
      if (choices.length) this.drop(choices[Math.floor(Math.random() * choices.length)], color, ruleId);
    }

    const rr = 0.3 * (mods.size || 1);
    for (const d of [...this.drops]) {
      d.t += dt;
      const p = Math.min(1, d.t / WARN);
      const x = d.island.min[0] + d.lx;      // follows a drifting island
      const z = d.island.min[2] + d.lz;
      const top = d.island.max[1];
      d.mark.position.set(x, top + 0.03, z);
      d.mark.scale.setScalar(0.7 + p * 0.8);
      d.mark.material.opacity = 0.45 + p * 0.55;
      d.blob.position.set(x, top + 0.22 + HEIGHT * (1 - p * p), z);

      // running or jumping into a falling blob
      const dx = runner.pos[0] - x;
      const dz = runner.pos[2] - z;
      const flat = Math.hypot(dx, dz);
      const inAir = Math.abs(runner.pos[1] - d.blob.position.y) < 0.5 && flat < 0.16 + rr;
      if (p >= 1 || inAir) {
        const feet = runner.pos[1] - 0.45 * (mods.size || 1);
        const hit = inAir || (flat < HIT + rr && feet > top - 0.3 && feet < top + 1.2);
        if (hit) events.push(mods.ward ? { type: 'warded' } : { type: 'kill', ruleId: d.rule });
        events.push({ type: 'splash', near: flat < 8 });
        const s = new THREE.Sprite(this.glowMat.clone());
        s.position.set(x, top + 0.25, z);
        s.scale.set(1.4, 0.8, 1);
        this.group.add(s);
        this.splashes.push({ sprite: s, left: SPLASH });
        this.remove(d);
      }
    }
    for (const s of [...this.splashes]) {
      s.left -= dt;
      s.sprite.material.opacity = Math.max(0, s.left / SPLASH) * 0.9;
      if (s.left <= 0) {
        this.group.remove(s.sprite);
        s.sprite.material.dispose();
        this.splashes = this.splashes.filter((x) => x !== s);
      }
    }
    return events;
  }
}
