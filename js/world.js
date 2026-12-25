// world.js — everything visual: the cursed domain, its lights, the islands, the hero, and how rules look.
// Game logic never lives here; main.js feeds this the runner and the current rule modifiers.

import * as THREE from '../vendor/three.module.js';
import { EffectComposer } from '../vendor/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from '../vendor/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '../vendor/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '../vendor/jsm/postprocessing/OutputPass.js';
import { behaviourOf, COLONIES } from './level.js';
import { Hero } from './hero.js';
import {
  makeStoneTexture, makeGlowTexture, makeSky, makeAbyssMaterial,
  Eye, makeFlames, makeAtmosphere, makeUnderRock, HAZE,
} from './fx.js';

// Gameplay colors stay clearly apart; the stone texture is multiplied by these.
const PALETTE = {
  gray: 0xd8cfc2,   // bone-white shrine stone
  red: 0xe23a52,    // blood
  blue: 0x5b7dff,   // deep seal-blue
  green: 0x3fd39b,  // jade
};
const MOLTEN = 0xff3a1a;
const FOG_COLOR = 0x1a0509;

export class World {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    this.scene = new THREE.Scene();
    this.fog = new THREE.Fog(FOG_COLOR, 28, 105);
    this.darkFog = new THREE.FogExp2(0x000000, 0.16);
    this.thickFog = new THREE.FogExp2(0x5a3a42, 0.08);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 600);

    // ---- shared resources ----
    this.stoneTex = makeStoneTexture();
    this.glowTex = makeGlowTexture();

    // ---- sky, eye, atmosphere ----
    this.sky = makeSky();
    this.scene.add(this.sky);

    this.eye = new Eye(this.glowTex);
    // huge, low on the horizon, staring across the course
    this.eye.group.position.set(8, 3, -150);
    this.eye.group.scale.setScalar(1.7);
    this.eye.group.lookAt(8, 4, -6);
    this.scene.add(this.eye.group);

    const atmo = makeAtmosphere(this.glowTex);
    this.ash = atmo.ash;
    this.embers = atmo.embers;
    this.scene.add(this.ash, this.embers);

    // ---- lights ----
    this.hemi = new THREE.HemisphereLight(0xb89aa8, 0x40080c, 1.5);
    this.scene.add(this.hemi);

    // cold red light falling from the eye
    this.sun = new THREE.DirectionalLight(0xffc0b0, 2.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    this.sun.shadow.bias = -0.0005;
    const s = this.sun.shadow.camera;
    s.left = -35; s.right = 35; s.top = 35; s.bottom = -35; s.near = 1; s.far = 140;
    this.scene.add(this.sun, this.sun.target);

    // a violet fill from the other side, so shadows aren't flat black
    this.fill = new THREE.DirectionalLight(0x7a4aff, 0.55);
    this.fill.position.set(-30, 10, 20);
    this.scene.add(this.fill);

    // the abyss glows up onto the undersides
    this.abyssGlow = new THREE.PointLight(0xff2a10, 60, 40, 1.5);
    this.abyssGlow.position.set(8, -4, -6);
    this.scene.add(this.abyssGlow);

    this.lantern = new THREE.PointLight(0xffc8a0, 0, 14, 1.5);
    this.lantern.visible = false;           // only switched on when a rule puts the lights out
    this.scene.add(this.lantern);

    this.addWind();

    // ---- level & hero ----
    this.levelGroup = new THREE.Group();
    this.scene.add(this.levelGroup);
    this.blocks = [];
    this.exits = [];
    this.abyssMats = [];

    this.hero = new Hero();
    this.scene.add(this.hero.root);

    // ---- bloom ----
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.7, 0.5, 0.82);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.darkAmount = 0;
    this.fogAmount = 0;
    this.time = 0;

    this.size = [960, 540];
    this.setQuality(1);
  }

  // ---------------------------------------------------------------- quality
  // 0 low: no bloom, no shadows, lower resolution · 1 medium · 2 high
  static QUALITY_NAMES = ['Low', 'Medium', 'High'];

  setQuality(q) {
    this.quality = Math.max(0, Math.min(2, q));
    const dpr = window.devicePixelRatio || 1;
    // sharper than before at every level: phones have dense screens, and 0.75 looked blurry
    this.pixelRatio = [Math.min(dpr, 1), Math.min(dpr, 1.5), Math.min(dpr, 2)][this.quality];
    this.renderer.setPixelRatio(this.pixelRatio);
    this.composer.setPixelRatio(this.pixelRatio);
    this.bloom.enabled = this.quality >= 1;
    const shadows = this.quality >= 1;
    if (this.renderer.shadowMap.enabled !== shadows) {
      this.renderer.shadowMap.enabled = shadows;
      this.scene.traverse((o) => { if (o.material) o.material.needsUpdate = true; });
    }
    this.sun.shadow.mapSize.set(this.quality === 2 ? 2048 : 1024, this.quality === 2 ? 2048 : 1024);
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    this.resize(...this.size);
    return World.QUALITY_NAMES[this.quality];
  }

  // ---------------------------------------------------------------- reactions from the game
  onRunnerEvent(ev) {
    this.hero.onEvent(ev);
  }

  // A law was written or enforced: the Arbiter's eye flares.
  eyeReact() {
    this.eye.react();
  }

  // ---------------------------------------------------------------- wind streaks
  addWind() {
    const n = 140;
    this.windData = [];
    for (let i = 0; i < n; i++) {
      this.windData.push({
        x: (Math.random() - 0.5) * 30,
        y: (Math.random() - 0.5) * 12,
        z: (Math.random() - 0.5) * 30,
        len: 0.6 + Math.random() * 1.2,
        speed: 0.7 + Math.random() * 0.6,
      });
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    this.windLines = new THREE.LineSegments(
      geo,
      new THREE.LineBasicMaterial({ color: 0xc9b2b8, transparent: true, opacity: 0, depthWrite: false })
    );
    this.windLines.frustumCulled = false;
    this.scene.add(this.windLines);
  }

  updateWind(dt, runner, wind) {
    const mat = this.windLines.material;
    const want = Math.min(0.5, Math.abs(wind) * 0.22);
    mat.opacity += (want - mat.opacity) * Math.min(1, dt * 3);
    if (mat.opacity < 0.01) return;
    const pos = this.windLines.geometry.attributes.position;
    const dir = Math.sign(wind) || 1;
    for (let i = 0; i < this.windData.length; i++) {
      const w = this.windData[i];
      w.x += dir * (6 + Math.abs(wind) * 8) * w.speed * dt;
      if (w.x > 15) w.x -= 30;
      if (w.x < -15) w.x += 30;
      const x = runner.pos[0] + w.x;
      const y = runner.pos[1] + w.y;
      const z = runner.pos[2] + w.z;
      pos.setXYZ(i * 2, x, y, z);
      pos.setXYZ(i * 2 + 1, x - dir * w.len, y, z);
    }
    pos.needsUpdate = true;
  }

  // ---------------------------------------------------------------- level
  loadLevel(level) {
    for (const child of [...this.levelGroup.children]) {
      this.levelGroup.remove(child);
      child.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material && o.material.map && o.material.map !== this.stoneTex) o.material.map.dispose();
        if (o.material && o.material !== this.sharedSpikeMat) o.material.dispose();
      });
    }
    this.blocks = [];
    this.exits = [];
    this.abyssMats = [];
    this.seals = [];

    const islands = level.boxes.filter((b) => b.colony !== undefined);

    // the Arbiter's eye watches each course from beyond its far side
    const [cx, , cz] = level.center;
    this.eye.group.position.set(cx, level.lowest + 9, cz - 150);
    this.eye.group.lookAt(cx, level.lowest + 10, cz);
    this.abyssGlow.position.set(cx, level.lowest + 2, cz);

    for (const box of level.boxes) {
      const size = [0, 1, 2].map((a) => box.max[a] - box.min[a]);
      const center = [0, 1, 2].map((a) => (box.max[a] + box.min[a]) / 2);

      if (box.fixed === 'lava') {
        // the abyss: a churning sheet instead of a box
        const mat = makeAbyssMaterial();
        mat.uniforms.center.value.set(level.center[0], level.center[2]);
        const sea = new THREE.Mesh(new THREE.PlaneGeometry(size[0] * 1.6, size[2] * 1.6, 1, 1), mat);
        sea.rotation.x = -Math.PI / 2;
        sea.position.set(center[0], box.max[1], center[2]);
        this.levelGroup.add(sea);
        this.abyssMats.push(mat);
        continue;
      }
      if (box.fixed === 'spike') {
        this.levelGroup.add(this.makeSpikes(box, size));
        continue;
      }
      if (box.seal) {
        const seal = this.makeSeal(size);
        seal.position.set(...center);
        this.levelGroup.add(seal);
        this.seals.push({ box, mesh: seal });
        continue;
      }
      if (box.fixed === 'exit') {
        const gate = this.makeExit(box, islands);
        this.levelGroup.add(gate);
        this.exits.push(gate);
        continue;
      }

      // a colored stone block
      const tex = this.stoneTex.clone();
      tex.repeat.set(Math.max(1, size[0] / 3), Math.max(1, size[2] / 3));
      const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85, metalness: 0.05 });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), mat);
      mesh.position.set(...center);
      const isIsland = box.colony !== undefined;
      mesh.castShadow = isIsland;            // the sky slab and the pillar must not darken the course
      mesh.receiveShadow = true;
      this.levelGroup.add(mesh);

      if (isIsland) {
        // jagged rock hanging underneath — it's a floating ruin
        mesh.add(makeUnderRock(size, this.stoneTex, box.id + 1));

        // the island's border glows in its colony's color, like a seal line
        // sanctuaries (start and exit, which no law can touch) glow gold instead
        const colony = COLONIES[box.colony];
        const edges = new THREE.LineSegments(
          new THREE.EdgesGeometry(mesh.geometry),
          new THREE.LineBasicMaterial({ color: box.sanctuary ? 0xffd27a : colony.color, transparent: true, opacity: 0.85 })
        );
        edges.userData.base = 0.85;
        mesh.add(edges);
        mesh.userData.edges = edges;

        // cursed flames along the top edges
        const flames = makeFlames(size, this.glowTex, box.id + 1);
        mesh.add(flames);
        mesh.userData.flames = flames;
      }
      this.blocks.push({ box, mesh, last: null });
    }
  }

  // A golden seal stone: a safe step no law can touch. Shown when its island is cursed.
  makeSeal(size) {
    const g = new THREE.Group();
    const stone = new THREE.Mesh(
      new THREE.BoxGeometry(size[0], size[1] + 0.02, size[2]),
      new THREE.MeshStandardMaterial({ color: 0x3a2a10, emissive: 0xffb02a, emissiveIntensity: 0.55, roughness: 0.4, metalness: 0.6 })
    );
    stone.receiveShadow = true;
    g.add(stone);
    const ring = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(size[0], size[1] + 0.02, size[2])),
      new THREE.LineBasicMaterial({ color: 0xffe0a0 })
    );
    g.add(ring);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.glowTex, color: 0xffb02a, transparent: true, opacity: 0.35,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    glow.scale.set(size[0] * 1.8, size[0] * 1.8, 1);
    glow.position.y = 0.25;
    g.add(glow);
    g.visible = false;
    return g;
  }

  makeSpikes(box, size) {
    const g = new THREE.Group();
    if (!this.sharedSpikeMat) {
      this.sharedSpikeMat = new THREE.MeshStandardMaterial({
        color: 0x14080c, metalness: 0.7, roughness: 0.25, emissive: 0x5a0010, emissiveIntensity: 0.9,
      });
    }
    const step = 0.42;
    const nx = Math.max(1, Math.round(size[0] / step));
    const nz = Math.max(1, Math.round(size[2] / step));
    const geo = new THREE.ConeGeometry(0.15, 0.6, 5);
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        const cone = new THREE.Mesh(geo, this.sharedSpikeMat);
        const h = 0.75 + ((i * 7 + j * 13) % 5) * 0.1;
        cone.scale.set(1, h, 1);
        cone.position.set(
          box.min[0] + (i + 0.5) * (size[0] / nx),
          box.min[1] + 0.3 * h,
          box.min[2] + (j + 0.5) * (size[2] / nz)
        );
        cone.rotation.set(((i + j) % 3 - 1) * 0.12, 0, ((i * 2 + j) % 3 - 1) * 0.12);
        cone.castShadow = true;
        g.add(cone);
      }
    }
    return g;
  }

  // A stone gate with a swirling portal, turned to face the island you arrive from.
  makeExit(box, islands) {
    const g = new THREE.Group();
    const cx = (box.min[0] + box.max[0]) / 2;
    const cz = (box.min[2] + box.max[2]) / 2;
    g.position.set(cx, box.min[1], cz);

    const stone = new THREE.MeshStandardMaterial({ color: 0x3a2d33, map: this.stoneTex, roughness: 0.9 });
    const pillarGeo = new THREE.BoxGeometry(0.26, 2.3, 0.26);
    for (const x of [-0.78, 0.78]) {
      const p = new THREE.Mesh(pillarGeo, stone);
      p.position.set(x, 1.15, 0);
      p.castShadow = true;
      g.add(p);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.22, 0.34), stone);
    beam.position.y = 2.38;
    beam.castShadow = true;
    g.add(beam);
    const beam2 = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.14, 0.24), stone);
    beam2.position.y = 2.0;
    g.add(beam2);

    // a hanging seal in the middle of the top beam
    const seal = new THREE.Mesh(
      new THREE.PlaneGeometry(0.26, 0.38),
      new THREE.MeshStandardMaterial({ color: 0xc0182a, emissive: 0x8a0a18, side: THREE.DoubleSide })
    );
    seal.position.set(0, 2.05, 0.14);
    g.add(seal);

    const vortex = new THREE.Mesh(
      new THREE.PlaneGeometry(1.32, 1.9),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        uniforms: { time: { value: 0 } },
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          uniform float time;
          void main() {
            vec2 p = (vUv - 0.5) * vec2(1.0, 1.4);
            float r = length(p);
            float a = atan(p.y, p.x);
            float swirl = 0.5 + 0.5 * sin(a * 5.0 + r * 18.0 - time * 3.0);
            vec3 col = mix(vec3(1.0, 0.82, 0.35), vec3(0.9, 0.05, 0.1), smoothstep(0.0, 0.6, r));
            float alpha = smoothstep(0.72, 0.2, r) * (0.55 + 0.45 * swirl);
            gl_FragColor = vec4(col * 1.6, alpha);
          }`,
      })
    );
    vortex.position.y = 1.05;
    g.add(vortex);
    g.userData.vortex = vortex;

    const light = new THREE.PointLight(0xffb040, 14, 9, 1.6);
    light.position.y = 1.2;
    g.add(light);

    // face the island before this one
    const home = islands.find((b) => b.min[0] <= cx && cx <= b.max[0] && b.min[2] <= cz && cz <= b.max[2]);
    const idx = islands.indexOf(home);
    const prev = idx > 0 ? islands[idx - 1] : null;
    if (prev) {
      const px = (prev.min[0] + prev.max[0]) / 2;
      const pz = (prev.min[2] + prev.max[2]) / 2;
      g.rotation.y = Math.atan2(px - cx, pz - cz);
    }
    return g;
  }

  // Restyle a block whenever its behaviour changes; animate the live ones every frame.
  styleBlock(entry, b) {
    const { box, mesh } = entry;
    const mat = mesh.material;
    const base = PALETTE[box.color] || 0xffffff;

    if (entry.last !== b) {
      entry.last = b;
      mat.transparent = false;
      mat.opacity = 1;
      mat.depthWrite = true;
      mat.color.set(base);
      mat.emissive.set(0x000000);
      mat.emissiveIntensity = 1;
      mat.roughness = 0.85;
      mat.metalness = 0.05;
      mesh.castShadow = box.colony !== undefined;

      if (b === 'lava') {
        // molten: the stone cracks open and burns
        mat.color.set(base).lerp(new THREE.Color(MOLTEN), 0.6);
        mat.emissive.set(MOLTEN);
        mat.roughness = 0.5;
      } else if (b === 'ghost') {
        mat.transparent = true;
        mat.opacity = 0.16;
        mat.depthWrite = false;
        mat.emissive.set(0x9a7aff);
        mat.emissiveIntensity = 0.25;
        mesh.castShadow = false;
      } else if (b === 'ice') {
        mat.color.set(base).lerp(new THREE.Color(0xcff4ff), 0.65);
        mat.emissive.set(0x103040);
        mat.roughness = 0.08;
        mat.metalness = 0.5;
      } else if (b === 'bouncy') {
        mat.emissive.set(base);
        mat.emissiveIntensity = 0.45;
      } else if (b === 'drift') {
        mat.emissive.set(base);
        mat.emissiveIntensity = 0.2;
        mat.metalness = 0.3;
      }
      if (mesh.userData.edges) {
        mesh.userData.edges.material.opacity = b === 'ghost' ? 0.4 : mesh.userData.edges.userData.base;
      }
      // the hanging rock fades out with a ghost block
      for (const child of mesh.children) {
        if (child.isMesh && child.material && child.material.isMeshStandardMaterial) {
          child.material.transparent = b === 'ghost';
          child.material.opacity = b === 'ghost' ? 0.12 : 1;
          child.castShadow = b !== 'ghost';
        }
      }
      if (mesh.userData.flames) {
        mesh.userData.flames.material.uniforms.color.value.set(b === 'lava' ? 0xff5a20 : 0x9a3cff);
        mesh.userData.flames.material.uniforms.fade.value = b === 'ghost' ? 0.25 : 1;
      }
    }

    // per-frame life
    if (b === 'lava') {
      mat.emissiveIntensity = 0.75 + 0.3 * Math.sin(this.time * 5 + box.id);
    } else if (b === 'bouncy') {
      const s = 1 + 0.035 * Math.sin(this.time * 9 + box.id);
      mesh.scale.set(1, s, 1);
    }
    if (b !== 'bouncy' && mesh.scale.y !== 1) mesh.scale.set(1, 1, 1);
    if (mesh.userData.flames) mesh.userData.flames.material.uniforms.time.value = this.time;
  }

  // Islands a "touching it kills" law has cursed look solid — so they smoulder red as a warning.
  touchCurseCue(entry, b, mods) {
    const { box, mesh } = entry;
    const cursed = box.color && !box.sanctuary && b === 'solid' && mods.touchCursed.includes(box.color);
    if (cursed) {
      entry.cued = true;
      mesh.material.emissive.set(0xff2a2a);
      mesh.material.emissiveIntensity = 0.35 + 0.15 * Math.sin(this.time * 4 + box.id);
    } else if (entry.cued) {
      entry.cued = false;
      entry.last = null;                  // restyle it as plain stone next frame
    }
  }

  // ---------------------------------------------------------------- frame
  update(dt, runner, mods) {
    this.time += dt;

    for (const entry of this.blocks) {
      const b = behaviourOf(entry.box, mods);
      this.styleBlock(entry, b);
      this.touchCurseCue(entry, b, mods);
      entry.mesh.position.x = (entry.box.min[0] + entry.box.max[0]) / 2;   // follow drifting blocks
    }
    // seal stones appear (and glow) when their island is cursed
    for (const s of this.seals) {
      const isl = s.box.island;
      const cursed = (mods.sealed || []).includes(isl.color);
      s.mesh.visible = cursed;
      if (cursed) {
        s.mesh.position.x = (s.box.min[0] + s.box.max[0]) / 2;
        s.mesh.children[2].material.opacity = 0.3 + 0.12 * Math.sin(this.time * 3 + s.box.id);
      }
    }
    for (const gate of this.exits) gate.userData.vortex.material.uniforms.time.value = this.time;
    for (const m of this.abyssMats) m.uniforms.time.value = this.time;

    this.hero.update(dt, runner, mods);
    this.updateWind(dt, runner, mods.wind);

    // drifting ash & embers stay around the runner
    for (const p of [this.ash, this.embers]) {
      p.material.uniforms.time.value = this.time;
      p.material.uniforms.center.value.set(...runner.pos);
    }

    // ---- darkness: lights die, only the eyes remain ----
    const target = mods.dark ? 1 : 0;
    this.darkAmount += (target - this.darkAmount) * Math.min(1, dt * 2.5);
    const d = this.darkAmount;
    this.hemi.intensity = 1.5 * (1 - d) + 0.05 * d;
    this.sun.intensity = 2.6 * (1 - d);
    this.fill.intensity = 0.55 * (1 - d);
    this.abyssGlow.intensity = 60 * (1 - d * 0.8);
    this.lantern.intensity = 22 * d;
    this.lantern.visible = d > 0.01;
    this.lantern.position.set(runner.pos[0], runner.pos[1] + 1.2, runner.pos[2] + 0.6);
    this.sky.material.uniforms.dark.value = d;
    for (const m of this.abyssMats) m.uniforms.dark.value = d;
    this.ash.material.uniforms.fade.value = 1 - d * 0.7;

    // ---- fog: an ashen haze swallows everything ----
    const fogTarget = mods.fog ? 1 : 0;
    this.fogAmount += (fogTarget - this.fogAmount) * Math.min(1, dt * 1.5);
    const f = this.fogAmount;
    this.thickFog.density = 0.08 * f;
    if (d > 0.5) this.scene.fog = this.darkFog;
    else if (f > 0.05) this.scene.fog = this.thickFog;
    else this.scene.fog = this.fog;
    // the hand-drawn sky, sea, flames and embers fade into the same haze
    HAZE.density.value = d > 0.5 ? 0 : this.thickFog.density;
    HAZE.amount.value = d > 0.5 ? 0 : Math.min(1, f * 1.15);

    // the eye: watching, blinking, flaring
    this.eye.update(dt, runner.pos, d > 0.5);
    this.eye.group.visible = f < 0.85;

    // keep the shadow box and the sky centred on the runner
    this.sun.position.set(runner.pos[0] + 6, runner.pos[1] + 34, runner.pos[2] - 30);
    this.sun.target.position.set(...runner.pos);
    this.sky.position.set(runner.pos[0], 0, runner.pos[2]);
  }

  resize(w, h) {
    this.size = [w, h];
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w / 2, h / 2);
    this.camera.aspect = w / h;
    // a phone held upright: widen the view so the sides of the course aren't cut off
    // (keep at least 60° across, up to 90° top to bottom)
    const across = 60 * Math.PI / 180;
    const tall = 2 * Math.atan(Math.tan(across / 2) / this.camera.aspect) * 180 / Math.PI;
    this.camera.fov = Math.min(90, Math.max(60, tall));
    this.camera.updateProjectionMatrix();
  }

  render() {
    if (this.bloom.enabled) this.composer.render();
    else this.renderer.render(this.scene, this.camera);
  }
}
