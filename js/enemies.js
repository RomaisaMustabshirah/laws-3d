// enemies.js — cursed spirits that laws can summon.
//
//   wraith    (Grade 1) floats through the air and slowly hunts the runner. Can't be stomped — outrun it.
//   spitter   (Grade 2) a floating eye above an island that spits cursed orbs at the runner. Stompable.
//   sentinel  (Grade 3) a stone guardian patrolling an island ahead. Jump on its head to banish it.
//
// Touching any of them (or an orb) kills the runner. Each enemy remembers the law that summoned it,
// so that law's author can be rewarded.

import * as THREE from '../vendor/three.module.js';
import { behaviourOf } from './level.js';

const MAX_ALIVE = 8;
const MAX_SPITTERS = 3;      // more than this and the orbs would fill the sky
const WRAITH_SPEED = 2.0;
const SENTINEL_SPEED = 1.6;
const SPIT_EVERY = 2.6;
const ORB_SPEED = 5.5;
const ORB_LIFE = 4;
const RUNNER_RADIUS = 0.33;

// ---------------------------------------------------------------- models
function glowSprite(tex, color, size, opacity = 0.7) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  s.scale.set(size, size, 1);
  return s;
}

function redEyes(y, z, spacing = 0.09, size = 0.035) {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0xff2a2a });
  for (const x of [-spacing / 2, spacing / 2]) {
    const e = new THREE.Mesh(new THREE.SphereGeometry(size, 8, 6), mat);
    e.position.set(x, y, z);
    e.scale.set(1.3, 0.8, 0.5);
    g.add(e);
  }
  return g;
}

function makeWraith(glowTex) {
  const g = new THREE.Group();
  const shroud = new THREE.MeshStandardMaterial({
    color: 0x2a1238, emissive: 0x3a0a50, emissiveIntensity: 0.6,
    transparent: true, opacity: 0.88, roughness: 0.9, side: THREE.DoubleSide,
  });
  // a tattered shroud tapering into a wisp
  const body = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.3, 9, 3, true), shroud);
  body.rotation.x = Math.PI;
  body.position.y = -0.25;
  const p = body.geometry.attributes.position;
  for (let i = 0; i < p.count; i++) {      // ragged edges
    const y = p.getY(i);
    const k = 1 + Math.sin(i * 12.9898) * 0.18;
    p.setX(i, p.getX(i) * k);
    p.setZ(i, p.getZ(i) * k);
    p.setY(i, y + (y < 0 ? Math.sin(i * 4.1) * 0.08 : 0));
  }
  body.geometry.computeVertexNormals();
  g.add(body);
  // hood and a pale mask
  const hood = new THREE.Mesh(new THREE.SphereGeometry(0.3, 14, 10), shroud);
  hood.position.y = 0.48;
  g.add(hood);
  const mask = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.6),
    new THREE.MeshStandardMaterial({ color: 0xd8ccc0, roughness: 0.6 })
  );
  mask.rotation.x = Math.PI / 2;
  mask.position.set(0, 0.46, 0.14);
  g.add(mask);
  g.add(redEyes(0.5, 0.31, 0.11, 0.035));
  // long claws
  for (const side of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.75, 5), shroud);
    arm.position.set(side * 0.38, 0.05, 0.15);
    arm.rotation.set(-0.9, 0, side * 0.5);
    g.add(arm);
  }
  g.add(glowSprite(glowTex, 0x8a2aff, 2.6, 0.45));
  g.userData.radius = 0.4;
  return g;
}

function makeSentinel(glowTex, stoneTex) {
  const g = new THREE.Group();
  const stone = new THREE.MeshStandardMaterial({ color: 0x7a6a70, map: stoneTex, roughness: 0.9 });
  const rune = new THREE.MeshStandardMaterial({ color: 0xff2030, emissive: 0xff1020, emissiveIntensity: 1.4 });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.7, 0.46), stone);
  body.position.y = 0.05;
  body.castShadow = true;
  g.add(body);
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.34, 0.4), stone);
  head.position.y = 0.6;
  head.castShadow = true;
  g.add(head);
  // ears, a blunt snout and a heavy carved mane
  for (const x of [-0.15, 0.15]) {
    const ear = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.16, 4), stone);
    ear.position.set(x, 0.83, -0.04);
    g.add(ear);
  }
  const snout = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.14, 0.14), stone);
  snout.position.set(0, 0.52, 0.25);
  g.add(snout);
  const mane = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.07, 6, 12), stone);
  mane.position.set(0, 0.6, -0.02);
  g.add(mane);
  // one burning eye slit
  const eye = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.05, 0.02), rune);
  eye.position.set(0, 0.62, 0.21);
  g.add(eye);
  // a glowing seal line down the chest
  const line = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.5, 0.02), rune);
  line.position.set(0, 0.05, 0.24);
  g.add(line);
  // stumpy legs
  for (const x of [-0.18, 0.18]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.22, 0.22), stone);
    leg.position.set(x, -0.4, 0);
    leg.castShadow = true;
    g.add(leg);
    g.userData[x < 0 ? 'legL' : 'legR'] = leg;
  }
  // heavy fists
  for (const x of [-0.45, 0.45]) {
    const fist = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.42, 0.22), stone);
    fist.position.set(x, -0.05, 0);
    fist.castShadow = true;
    g.add(fist);
  }
  const glow = glowSprite(glowTex, 0xff2030, 1.0, 0.35);
  glow.position.set(0, 0.62, 0.25);
  g.add(glow);
  g.userData.half = [0.36, 0.5, 0.26];   // hit box (half sizes), centred on the group
  return g;
}

function makeSpitter(glowTex) {
  const g = new THREE.Group();
  const ball = new THREE.Mesh(
    new THREE.SphereGeometry(0.42, 20, 14),
    new THREE.MeshStandardMaterial({ color: 0x1a0810, roughness: 0.35, metalness: 0.4, emissive: 0x2a0008 })
  );
  ball.castShadow = true;
  g.add(ball);
  // one eye that turns to follow the runner
  const eye = new THREE.Group();
  const sclera = new THREE.Mesh(
    new THREE.CircleGeometry(0.26, 24),
    new THREE.MeshBasicMaterial({ color: 0xe8d8c8 })
  );
  const iris = new THREE.Mesh(new THREE.CircleGeometry(0.16, 20), new THREE.MeshBasicMaterial({ color: 0xd01828 }));
  iris.position.z = 0.005;
  const pupil = new THREE.Mesh(new THREE.CircleGeometry(0.12, 16), new THREE.MeshBasicMaterial({ color: 0x050002 }));
  pupil.position.z = 0.01;
  pupil.scale.set(0.3, 1, 1);
  eye.add(sclera, iris, pupil);
  eye.position.z = 0.41;
  g.add(eye);
  // spines
  const spineMat = new THREE.MeshStandardMaterial({ color: 0x14080c, emissive: 0x5a0010 });
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const spine = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.32, 5), spineMat);
    spine.position.set(Math.cos(a) * 0.36, Math.sin(a) * 0.36, -0.12);
    spine.rotation.z = a - Math.PI / 2;
    g.add(spine);
  }
  g.add(glowSprite(glowTex, 0xff2040, 2.0, 0.5));
  g.userData.radius = 0.45;
  return g;
}

function makeOrb(glowTex) {
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff5aa0 })));
  g.add(glowSprite(glowTex, 0xff2a80, 1.1, 0.8));
  return g;
}

// ---------------------------------------------------------------- the horde
export class Enemies {
  constructor(world) {
    this.world = world;
    this.group = new THREE.Group();
    world.scene.add(this.group);
    this.list = [];
    this.orbs = [];
    this.time = 0;
  }

  // ---- islands
  // islands a spirit may stand on: never a sanctuary (start or exit)
  islands(level) {
    return level.boxes.filter((b) => b.colony !== undefined && !b.sanctuary &&
      (b.max[0] - b.min[0]) >= 2 && (b.max[2] - b.min[2]) >= 2);
  }

  // The nearest island ahead of the runner that isn't already guarded.
  islandAhead(level, runner) {
    const islands = this.islands(level);
    if (!islands.length) return null;
    const taken = new Set(this.list.filter((e) => e.island).map((e) => e.island));
    const ground = runner.groundBox && runner.groundBox.seal ? runner.groundBox.island : runner.groundBox;
    const here = ground ? islands.indexOf(ground) : -1;
    const order = [...islands.slice(here + 1), ...islands.slice(0, Math.max(0, here)).reverse()];
    return order.find((b) => !taken.has(b)) || order[0] || null;
  }

  // ---- summoning
  // rule: the law that summoned it (null for tests) · lifetime: seconds, or null for until the runner dies
  spawn(type, rule, level, runner, lifetime = null, haunting = false) {
    if (type === 'spitter' && this.list.filter((e) => e.type === 'spitter' && e.dying <= 0).length >= MAX_SPITTERS) {
      return null;
    }
    // keep the horde to a sane size: the oldest summoned (non-haunting) spirit gives way
    if (this.list.length >= MAX_ALIVE) {
      const oldest = this.list.find((e) => !e.haunting);
      if (!oldest) return null;
      this.remove(oldest);
    }
    const tex = this.world.glowTex;
    let e = null;
    if (type === 'wraith') {
      const mesh = makeWraith(tex);
      const a = Math.random() * Math.PI * 2;
      mesh.position.set(runner.pos[0] + Math.cos(a) * 14, runner.pos[1] + 3, runner.pos[2] + Math.sin(a) * 14);
      e = { type, mesh };
    } else {
      const island = this.islandAhead(level, runner);
      if (!island) return null;
      const mesh = type === 'sentinel' ? makeSentinel(tex, this.world.stoneTex) : makeSpitter(tex);
      e = {
        type, mesh, island,
        along: Math.random(),                     // 0..1 position along the patrol line
        dir: 1,
        axis: (island.max[0] - island.min[0]) >= (island.max[2] - island.min[2]) ? 0 : 2,
        cooldown: 1.2,
      };
    }
    e.rule = rule;
    e.life = lifetime;
    e.haunting = haunting;
    e.dying = 0;
    e.age = 0;
    this.group.add(e.mesh);
    this.list.push(e);
    this.place(e, 0);
    return e;
  }

  remove(e) {
    this.group.remove(e.mesh);
    e.mesh.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    this.list = this.list.filter((x) => x !== e);
  }

  // A law was repealed: the spirits it summoned (and their orbs) fade away.
  dismiss(rule) {
    for (const e of this.list) if (e.rule === rule || (e.rule && e.rule.id === rule.id)) e.dying = 0.4;
    for (const o of [...this.orbs]) {
      if (o.rule === rule) {
        this.group.remove(o.mesh);
        this.orbs = this.orbs.filter((x) => x !== o);
      }
    }
  }

  // A banishing law: every spirit on the course fades at once.
  banishAll() {
    let n = 0;
    for (const e of this.list) if (e.dying <= 0) { e.dying = 0.4; n++; }
    this.clearOrbs();
    return n;
  }

  // A warded runner was struck: the spirit (or its orb) is burnt away instead.
  burn(ev) {
    if (ev.orb) {
      this.group.remove(ev.orb.mesh);
      this.orbs = this.orbs.filter((x) => x !== ev.orb);
    } else if (ev.enemy && ev.enemy.dying <= 0) {
      ev.enemy.dying = 0.4;
    }
  }

  clearOrbs() {
    for (const o of this.orbs) this.group.remove(o.mesh);
    this.orbs = [];
  }

  // New life (death, restart of the stage): summoned spirits vanish; haunting ones (from "always" laws) return.
  reset(level, rules, runner) {
    for (const e of [...this.list]) this.remove(e);
    this.clearOrbs();
    for (const r of rules) {
      if (r.trig.type === 'always' && r.do.spawn) this.spawn(r.do.spawn, r, level, runner, null, true);
    }
  }

  // ---- positioning on islands (islands can drift, so recompute every frame)
  place(e, dt) {
    if (!e.island) return;
    const b = e.island;
    const ax = e.axis;
    const lo = b.min[ax] + 0.45;
    const hi = b.max[ax] - 0.45;
    if (e.type === 'sentinel') {
      const span = Math.max(0.01, hi - lo);
      e.along += (e.dir * SENTINEL_SPEED * dt) / span;
      if (e.along > 1) { e.along = 1; e.dir = -1; }
      if (e.along < 0) { e.along = 0; e.dir = 1; }
    }
    const t = e.type === 'sentinel' ? e.along : 0.5;
    const p = [(b.min[0] + b.max[0]) / 2, b.max[1], (b.min[2] + b.max[2]) / 2];
    p[ax] = lo + (hi - lo) * t;
    p[1] += e.type === 'sentinel' ? 0.52 : 1.75;
    e.mesh.position.set(...p);
  }

  // ---------------------------------------------------------------- every frame
  // Returns events: { type: 'kill', enemy, rule } when the runner is struck,
  //                 { type: 'banish', enemy } when the runner stomps one.
  update(dt, runner, mods, level) {
    this.time += dt;
    const events = [];
    const rp = new THREE.Vector3(...runner.pos);
    const rr = RUNNER_RADIUS * mods.size;
    const halfH = 0.45 * mods.size;

    for (const e of [...this.list]) {
      e.age += dt;
      const m = e.mesh;

      // fading out (banished or expired)
      if (e.dying > 0) {
        e.dying -= dt;
        const k = Math.max(0, e.dying / 0.4);
        m.scale.setScalar(k);
        m.rotation.y += dt * 12;
        if (e.dying <= 0) this.remove(e);
        continue;
      }
      if (e.life !== null && e.age > e.life) { e.dying = 0.4; continue; }

      // fade in when summoned
      const appear = Math.min(1, e.age / 0.6);

      if (e.type === 'wraith') {
        const to = rp.clone().add(new THREE.Vector3(0, 0.2, 0)).sub(m.position);
        const dist = to.length();
        if (dist > 0.01) m.position.addScaledVector(to.normalize(), WRAITH_SPEED * dt);
        m.position.y += Math.sin(this.time * 2.5 + e.age) * 0.004;
        m.lookAt(rp.x, m.position.y, rp.z);
        m.scale.setScalar(appear);
        m.children[0].rotation.y += dt * 1.5;   // the shroud swirls
        if (appear > 0.5 && m.position.distanceTo(rp) < m.userData.radius + rr) {
          events.push({ type: 'kill', enemy: e, rule: e.rule });
        }
        continue;
      }

      // island dwellers: gone if their island is gone (turned to ghost or lava)
      const b = behaviourOf(e.island, mods);
      if (b === 'ghost' || b === 'lava') { e.dying = 0.4; continue; }

      this.place(e, dt);
      m.scale.setScalar(appear);

      if (e.type === 'sentinel') {
        // face the way it walks, stomp-stomp
        const yaw = e.axis === 0 ? (e.dir > 0 ? Math.PI / 2 : -Math.PI / 2) : (e.dir > 0 ? 0 : Math.PI);
        m.rotation.y = yaw;
        const step = Math.sin(this.time * 9);
        m.userData.legL.position.y = -0.4 + Math.max(0, step) * 0.08;
        m.userData.legR.position.y = -0.4 + Math.max(0, -step) * 0.08;
        m.position.y += Math.abs(step) * 0.03;
      } else {
        // spitter: hover, glare, spit
        m.position.y += Math.sin(this.time * 2 + e.age) * 0.12;
        m.lookAt(rp);
        e.cooldown -= dt;
        const dist = m.position.distanceTo(rp);
        if (e.cooldown <= 0 && dist < 16 && appear >= 1) {
          e.cooldown = SPIT_EVERY;
          const orb = makeOrb(this.world.glowTex);
          orb.position.copy(m.position);
          const vel = rp.clone().sub(m.position).normalize().multiplyScalar(ORB_SPEED);
          this.group.add(orb);
          this.orbs.push({ mesh: orb, vel, life: ORB_LIFE, rule: e.rule, enemy: e });
        }
      }

      if (appear < 0.5) continue;

      // touching it: stomp from above, or die
      const c = m.position;
      let hit;
      let fromAbove;
      if (e.type === 'sentinel') {
        const h = m.userData.half;
        hit = Math.abs(rp.x - c.x) < h[0] + rr && Math.abs(rp.z - c.z) < h[0] + rr &&
              Math.abs(rp.y - (c.y + 0.1)) < h[1] + halfH;
        fromAbove = runner.vel[1] < 0 && rp.y - halfH > c.y + 0.35;
      } else {
        hit = c.distanceTo(rp) < m.userData.radius + rr;
        fromAbove = runner.vel[1] < 0 && rp.y - halfH > c.y + 0.1;
      }
      if (!hit) continue;
      if (fromAbove && mods.gravity > 0) {
        e.dying = 0.4;
        events.push({ type: 'banish', enemy: e });
      } else {
        events.push({ type: 'kill', enemy: e, rule: e.rule });
      }
    }

    // cursed orbs
    for (const o of [...this.orbs]) {
      o.life -= dt;
      o.mesh.position.addScaledVector(o.vel, dt);
      o.mesh.rotation.z += dt * 6;
      if (o.life <= 0) {
        this.group.remove(o.mesh);
        this.orbs = this.orbs.filter((x) => x !== o);
        continue;
      }
      if (o.mesh.position.distanceTo(rp) < 0.15 + rr) {
        events.push({ type: 'kill', enemy: o.enemy, rule: o.rule, orb: o });
      }
    }
    return events;
  }
}
