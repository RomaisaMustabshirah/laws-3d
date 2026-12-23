// hero.js — the runner's body: a small hooded figure with glowing eyes and a talisman.
// Pure looks. The physics box (0.6 × 0.9 × 0.6) lives in runner.js; this model stands inside it,
// feet at y = -0.45.

import * as THREE from '../vendor/three.module.js';

const EYE_COLOR = 0x9feaff;
const EYE_REVERSED = 0xd28bff;   // when a rule reverses the controls

export class Hero {
  constructor() {
    this.root = new THREE.Group();       // placed at the runner's position, rotated to its heading
    this.body = new THREE.Group();       // squash / stretch / lean / bob happen here
    this.root.add(this.body);

    const cloth = new THREE.MeshStandardMaterial({ color: 0x2a2230, roughness: 0.88 });
    const clothDark = new THREE.MeshStandardMaterial({ color: 0x120e16, roughness: 0.95 });
    this.cloth = cloth;

    // robe: a bell shape turned on a lathe
    const profile = [
      [0.0, -0.45], [0.3, -0.45], [0.29, -0.38], [0.24, -0.15], [0.2, 0.02],
      [0.17, 0.12], [0.12, 0.17], [0.0, 0.18],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const robe = new THREE.Mesh(new THREE.LatheGeometry(profile, 18), cloth);
    robe.castShadow = true;
    this.body.add(robe);
    this.robe = robe;

    // ragged hem: little dark teeth around the bottom
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      const tooth = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.12, 4), clothDark);
      tooth.position.set(Math.cos(a) * 0.27, -0.47, Math.sin(a) * 0.27);
      tooth.rotation.x = Math.PI;
      this.body.add(tooth);
    }

    // a crimson trim along the hem
    const trim = new THREE.Mesh(
      new THREE.TorusGeometry(0.295, 0.018, 6, 28),
      new THREE.MeshStandardMaterial({ color: 0x8a0f1e, emissive: 0x5a0610, roughness: 0.6 })
    );
    trim.rotation.x = Math.PI / 2;
    trim.position.y = -0.4;
    this.body.add(trim);

    // hood
    const hood = new THREE.Mesh(new THREE.SphereGeometry(0.2, 20, 14), cloth);
    hood.position.set(0, 0.29, -0.01);
    hood.scale.set(1, 1.08, 1.05);
    hood.castShadow = true;
    this.body.add(hood);

    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.22, 8), cloth);
    tip.position.set(0, 0.46, -0.1);
    tip.rotation.x = -0.75;
    this.body.add(tip);

    // the face is only darkness…
    const face = new THREE.Mesh(
      new THREE.CircleGeometry(0.135, 24),
      new THREE.MeshBasicMaterial({ color: 0x000000 })
    );
    face.position.set(0, 0.28, 0.185);
    face.scale.set(1, 1.15, 1);
    this.body.add(face);

    // …and two eyes
    this.eyeMat = new THREE.MeshBasicMaterial({ color: EYE_COLOR });
    this.eyes = new THREE.Group();
    for (const x of [-0.055, 0.055]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 8), this.eyeMat);
      eye.position.set(x, 0.29, 0.19);
      eye.scale.set(1, 1.35, 0.5);
      this.eyes.add(eye);
    }
    this.body.add(this.eyes);


    // a crimson talisman hanging on the chest
    const paper = new THREE.Mesh(
      new THREE.PlaneGeometry(0.07, 0.2),
      new THREE.MeshStandardMaterial({ color: 0xc0182a, emissive: 0x600010, side: THREE.DoubleSide })
    );
    paper.position.set(0, 0.0, 0.245);
    paper.rotation.x = -0.18;
    this.body.add(paper);
    this.paper = paper;

    // animation state
    this.squash = 0;      // + stretched (jump), − squashed (landing)
    this.squashV = 0;
    this.walk = 0;
    this.blink = 0;
    this.nextBlink = 2.5;
    this.lastPos = null;
    this.time = 0;
  }

  // runner events from the physics
  onEvent(ev) {
    if (ev.type === 'jump') this.squashV = 4.5;
    if (ev.type === 'land') this.squashV = -5.5;
    if (ev.type === 'bounce') this.squashV = ev.high ? 6 : 5;
  }

  update(dt, runner, mods) {
    this.time += dt;

    // position & facing (upside down when gravity is flipped)
    this.root.position.set(...runner.pos);
    if (mods.gravity < 0) this.root.rotation.set(Math.PI, Math.PI - runner.heading, 0);
    else this.root.rotation.set(0, runner.heading, 0);
    this.root.scale.setScalar(mods.size);

    // how fast it's actually moving
    const speed = Math.hypot(runner.vel[0], runner.vel[2]);
    const run = Math.min(1, speed / 6);

    // spring for squash & stretch
    this.squashV += (-this.squash * 90 - this.squashV * 10) * dt;
    this.squash += this.squashV * dt;
    const sy = 1 + this.squash * 0.25;
    const sxz = 1 - this.squash * 0.12;
    this.body.scale.set(sxz, sy, sxz);

    // walk cycle: bob and sway while running on the ground
    if (runner.onGround) this.walk += dt * (6 + speed * 1.6) * (run > 0.05 ? 1 : 0);
    const bob = runner.onGround ? Math.abs(Math.sin(this.walk)) * 0.045 * run : 0;
    this.body.position.y = bob - (1 - sy) * 0.45;           // keep feet planted when squashing
    this.body.rotation.z = Math.sin(this.walk) * 0.07 * run;
    this.body.rotation.x = run * 0.22;                       // lean into the run
    this.robe.rotation.y = Math.sin(this.time * 2) * 0.05;

    // the talisman flutters
    this.paper.rotation.x = -0.18 - run * 0.5 + Math.sin(this.time * 9) * 0.08 * (0.3 + run);

    // blink
    this.nextBlink -= dt;
    if (this.nextBlink <= 0) {
      this.blink = 0.14;
      this.nextBlink = 2 + Math.random() * 3.5;
    }
    this.blink = Math.max(0, this.blink - dt);
    this.eyes.scale.y = this.blink > 0 ? 0.15 : 1;

    // reversed controls tint the eyes
    const c = mods.reverse ? EYE_REVERSED : EYE_COLOR;
    this.eyeMat.color.setHex(c);
  }
}
