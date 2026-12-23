// ghosts.js — the other runners on your stage, as faint figures in their colony's colour.
// Positions arrive about twice a second; each ghost glides towards the latest one so it never jumps.

import * as THREE from '../vendor/three.module.js';
import { Hero } from './hero.js';

const FADE_AFTER = 3;          // seconds without news: the ghost fades out

function label(name, color) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d');
  g.font = '600 30px "Shippori Mincho", Georgia, serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(12, 11, 10, 0.85)';
  g.strokeText(name, 128, 32);
  g.fillStyle = color;
  g.fillText(name, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.9 }));
  sprite.scale.set(2.4, 0.6, 1);
  sprite.position.y = 1.05;
  return sprite;
}

export class Ghosts {
  constructor(scene, colonies) {
    this.scene = scene;
    this.colonies = colonies;
    this.all = new Map();      // name → { hero, runner, target, heard, label }
  }

  // the latest positions for this stage
  set(list) {
    const t = performance.now() / 1000;
    for (const g of list) {
      let ghost = this.all.get(g.n);
      if (!ghost) ghost = this.make(g);
      ghost.target = [g.x, g.y, g.z];
      ghost.targetHeading = g.h;
      ghost.heard = t;
    }
  }

  make(g) {
    const color = (this.colonies.find((c) => c.id === g.c) || { color: '#e9e1cf' }).color;
    const hero = new Hero();
    const tint = new THREE.Color(color);
    hero.root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = false;
      o.material = o.material.clone();
      o.material.transparent = true;
      o.material.opacity = 0.45;
      o.material.depthWrite = false;
      if (o.material.emissive) o.material.emissive.copy(tint).multiplyScalar(0.35);
    });
    hero.eyeMat.color.set(color);
    const tag = label(g.n, color);
    hero.root.add(tag);
    this.scene.add(hero.root);
    const ghost = {
      hero, tag, color,
      runner: { pos: [g.x, g.y, g.z], vel: [0, 0, 0], heading: g.h, onGround: true },
      target: [g.x, g.y, g.z], targetHeading: g.h, heard: 0,
    };
    this.all.set(g.n, ghost);
    return ghost;
  }

  clear() {
    for (const g of this.all.values()) this.remove(g);
    this.all.clear();
  }

  remove(g) {
    this.scene.remove(g.hero.root);
    g.hero.root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { o.material.map?.dispose(); o.material.dispose(); }
    });
  }

  update(dt) {
    const t = performance.now() / 1000;
    const k = 1 - Math.exp(-dt * 8);
    for (const [name, g] of this.all) {
      const age = t - g.heard;
      if (age > FADE_AFTER + 1) { this.remove(g); this.all.delete(name); continue; }
      const r = g.runner;
      // a big leap (respawn, a new stage) snaps; small moves glide
      const far = Math.hypot(g.target[0] - r.pos[0], g.target[1] - r.pos[1], g.target[2] - r.pos[2]) > 6;
      for (let i = 0; i < 3; i++) {
        const next = far ? g.target[i] : r.pos[i] + (g.target[i] - r.pos[i]) * k;
        r.vel[i] = dt > 0 ? (next - r.pos[i]) / dt : 0;
        r.pos[i] = next;
      }
      r.onGround = Math.abs(r.vel[1]) < 0.5;
      let dh = g.targetHeading - r.heading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      r.heading += dh * k;
      g.hero.update(dt, r, { gravity: 1, size: 1, reverse: false });
      g.hero.eyeMat.color.set(g.color);                 // Hero resets its eyes; keep the colony's
      g.hero.root.visible = age < FADE_AFTER;
    }
  }
}
