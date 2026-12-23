// fx.js — the look of the cursed domain: textures, sky, abyss, the Arbiter's eye, flames, ash.
// Everything here is generated in code — no image files.

import * as THREE from '../vendor/three.module.js';

// ---------------------------------------------------------------- small helpers
function rand(seed) {
  // deterministic pseudo-random, so every island looks the same each time you play
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function canvas(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return [c, c.getContext('2d')];
}

// ---------------------------------------------------------------- textures
// Cracked shrine stone with carved seals. Grey, so a block's color can tint it.
export function makeStoneTexture() {
  const size = 512;
  const [c, g] = canvas(size);
  const r = rand(7);

  g.fillStyle = '#9a9a9a';
  g.fillRect(0, 0, size, size);

  // mottled grain
  for (let i = 0; i < 9000; i++) {
    const v = 120 + Math.floor(r() * 70);
    g.fillStyle = `rgba(${v},${v},${v},${0.08 + r() * 0.12})`;
    const s = 1 + r() * 5;
    g.fillRect(r() * size, r() * size, s, s);
  }

  // stone slab seams
  g.strokeStyle = 'rgba(40,40,40,0.55)';
  g.lineWidth = 3;
  for (let i = 0; i <= 4; i++) {
    g.beginPath();
    g.moveTo(0, (i * size) / 4);
    g.lineTo(size, (i * size) / 4);
    g.stroke();
  }
  for (let row = 0; row < 4; row++) {
    const shift = row % 2 ? size / 4 : 0;
    for (let col = 0; col <= 2; col++) {
      const x = (shift + (col * size) / 2) % size;
      g.beginPath();
      g.moveTo(x, (row * size) / 4);
      g.lineTo(x, ((row + 1) * size) / 4);
      g.stroke();
    }
  }

  // cracks: wandering branching lines
  function crack(x, y, angle, len, width) {
    g.lineWidth = width;
    g.strokeStyle = 'rgba(20,16,18,0.75)';
    g.beginPath();
    g.moveTo(x, y);
    for (let i = 0; i < len; i++) {
      angle += (r() - 0.5) * 0.9;
      x += Math.cos(angle) * 7;
      y += Math.sin(angle) * 7;
      g.lineTo(x, y);
      if (r() < 0.06 && width > 0.8) crack(x, y, angle + (r() - 0.5) * 2, len / 2, width * 0.6);
    }
    g.stroke();
  }
  for (let i = 0; i < 7; i++) crack(r() * size, r() * size, r() * Math.PI * 2, 18 + r() * 20, 2.2);

  // carved seals: invented glyphs of short strokes inside a square frame
  for (let i = 0; i < 6; i++) {
    const x = 40 + r() * (size - 120);
    const y = 40 + r() * (size - 120);
    const s = 34 + r() * 18;
    g.strokeStyle = 'rgba(30,22,26,0.55)';
    g.lineWidth = 2;
    g.strokeRect(x, y, s, s);
    g.lineWidth = 2.5;
    for (let k = 0; k < 4; k++) {
      g.beginPath();
      const ax = x + 6 + r() * (s - 12);
      const ay = y + 6 + r() * (s - 12);
      g.moveTo(ax, ay);
      g.lineTo(ax + (r() - 0.5) * s * 0.6, ay + (r() - 0.5) * s * 0.6);
      g.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// A soft round glow, used for flames, ash, embers and the eye's halo.
export function makeGlowTexture() {
  const [c, g] = canvas(64);
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ---------------------------------------------------------------- fog for the custom effects
// The built-in fog only reaches ordinary materials. The sky, the sea, the flames and the embers are drawn
// by hand, so they read these shared values and fade into the same haze (world.js sets them).
export const HAZE = {
  density: { value: 0 },                          // matches the thick fog's density
  amount: { value: 0 },                           // 0 → 1 as a fog law rolls in
  color: { value: new THREE.Color(0x5a3a42) },
};
const HAZE_GLSL = /* glsl */ `
  uniform float hazeDensity;
  uniform vec3 hazeColor;
  float hazeAt(float dist) { return 1.0 - exp(-hazeDensity * hazeDensity * dist * dist); }`;

// ---------------------------------------------------------------- sky
// A huge inside-out sphere: black overhead, crimson glow at the horizon, slow swirling mist.
export function makeSky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      time: { value: 0 },
      dark: { value: 0 },
      hazeAmount: HAZE.amount,
      hazeColor: HAZE.color,
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      uniform float time;
      uniform float dark;
      uniform float hazeAmount;
      uniform vec3 hazeColor;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 3; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
        return v;
      }
      void main() {
        float h = vDir.y;
        vec3 top = vec3(0.012, 0.003, 0.01);
        vec3 horizon = vec3(0.26, 0.015, 0.035);
        vec3 below = vec3(0.05, 0.0, 0.008);
        vec3 col = h > 0.0 ? mix(horizon, top, pow(clamp(h, 0.0, 1.0), 0.45)) : mix(horizon, below, clamp(-h * 3.0, 0.0, 1.0));
        // drifting cursed mist
        vec2 uv = vDir.xz / (abs(vDir.y) + 0.35) * 2.0;
        float m = fbm(uv + vec2(time * 0.02, time * 0.013));
        col += vec3(0.16, 0.01, 0.04) * smoothstep(0.45, 0.85, m) * (1.0 - abs(h));
        col += vec3(0.07, 0.015, 0.11) * smoothstep(0.55, 0.95, fbm(uv * 1.7 - time * 0.015)) * 0.6;
        col *= 1.0 - dark * 0.92;
        col = mix(col, hazeColor, hazeAmount);           // fog: the sky turns to haze
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(260, 48, 24), mat);
  mesh.renderOrder = -10;
  return mesh;
}

// ---------------------------------------------------------------- abyss
// The deadly sea below: churning dark crimson energy.
export function makeAbyssMaterial() {
  return new THREE.ShaderMaterial({
    fog: false,
    uniforms: { time: { value: 0 }, dark: { value: 0 }, center: { value: new THREE.Vector2(8, -6) },
                hazeDensity: HAZE.density, hazeColor: HAZE.color },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorld;
      void main() {
        vUv = uv;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vWorld;
      uniform float time;
      uniform float dark;
      uniform vec2 center;
      ${HAZE_GLSL}
      float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.1 + vec2(1.7, 9.2); a *= 0.5; }
        return v;
      }
      void main() {
        vec2 p = vWorld.xz * 0.08;
        float q = noise(p * 1.3 + time * 0.06);                 // one cheap warp instead of two fbm
        float n = fbm(p + vec2(q, -q) * 2.2 + time * 0.03);
        vec3 col = mix(vec3(0.02, 0.0, 0.005), vec3(0.32, 0.015, 0.03), smoothstep(0.4, 0.8, n));
        col += vec3(1.0, 0.25, 0.08) * pow(smoothstep(0.66, 0.92, n), 3.0) * 1.3;   // bright veins
        float fade = smoothstep(110.0, 40.0, length(vWorld.xz - center));  // melt into the void
        col *= mix(0.25, 1.0, fade) * (1.0 - dark * 0.7);
        col = mix(col, hazeColor, hazeAt(length(vWorld - cameraPosition)));   // fog covers the sea too
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

// ---------------------------------------------------------------- the Arbiter's eye
// A giant eye in the sky. It follows the runner, blinks, and flares when a law is written.
export class Eye {
  constructor(glowTex) {
    this.group = new THREE.Group();
    this.lid = new THREE.Group();        // squashed vertically to blink
    this.group.add(this.lid);

    const W = 24, H = 9;
    // almond outline
    const shape = new THREE.Shape();
    shape.moveTo(-W, 0);
    shape.quadraticCurveTo(0, H * 2, W, 0);
    shape.quadraticCurveTo(0, -H * 2, -W, 0);

    this.halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: 0xff1a30, transparent: true, opacity: 0.55,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }));
    this.halo.scale.set(110, 60, 1);
    this.halo.position.z = -2;
    this.group.add(this.halo);

    this.sclera = new THREE.Mesh(
      new THREE.ShapeGeometry(shape, 32),
      new THREE.MeshBasicMaterial({ color: 0x2a0508, fog: false })
    );
    this.lid.add(this.sclera);

    // a thin burning rim around the almond
    const rimPts = shape.getPoints(64).map((v) => new THREE.Vector3(v.x, v.y, 0.1));
    this.rim = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(rimPts),
      new THREE.LineBasicMaterial({ color: 0xff4a3a, fog: false })
    );
    this.lid.add(this.rim);

    this.irisGroup = new THREE.Group();
    this.irisGroup.position.z = 0.2;
    this.lid.add(this.irisGroup);

    this.iris = new THREE.Mesh(
      new THREE.CircleGeometry(7.2, 48),
      new THREE.ShaderMaterial({
        fog: false,
        transparent: true,
        uniforms: { glow: { value: 1 }, time: { value: 0 } },
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          uniform float glow;
          uniform float time;
          void main() {
            vec2 p = vUv - 0.5;
            float r = length(p) * 2.0;
            float a = atan(p.y, p.x);
            float streaks = 0.5 + 0.5 * sin(a * 38.0 + sin(a * 7.0 + time) * 2.0);
            vec3 inner = vec3(1.0, 0.78, 0.3);
            vec3 outer = vec3(0.7, 0.02, 0.05);
            vec3 col = mix(inner, outer, smoothstep(0.15, 0.95, r));
            col *= 0.75 + 0.35 * streaks;
            col *= glow;
            float edge = smoothstep(1.0, 0.92, r);
            gl_FragColor = vec4(col, edge);
          }`,
      })
    );
    this.irisGroup.add(this.iris);

    this.pupil = new THREE.Mesh(
      new THREE.CircleGeometry(4.6, 32),
      new THREE.MeshBasicMaterial({ color: 0x050002, fog: false })
    );
    this.pupil.position.z = 0.1;
    this.pupil.scale.set(0.26, 1, 1);
    this.irisGroup.add(this.pupil);

    this.blinkT = 0;
    this.nextBlink = 3;
    this.flare = 0;
    this.time = 0;
  }

  // a law was written or enforced
  react() {
    this.flare = 1;
    this.nextBlink = Math.min(this.nextBlink, 0.6);
  }

  update(dt, runnerPos, dark) {
    this.time += dt;
    this.iris.material.uniforms.time.value = this.time;

    // blinking
    this.nextBlink -= dt;
    if (this.nextBlink <= 0) {
      this.blinkT = 0.32;
      this.nextBlink = 3.5 + Math.random() * 4;
    }
    let open = 1;
    if (this.blinkT > 0) {
      this.blinkT -= dt;
      const k = this.blinkT / 0.32;                // 1 → 0
      open = Math.abs(k * 2 - 1);                  // closes then opens
      open = 0.04 + 0.96 * open * open;
    }
    this.lid.scale.y = open;

    // look at the runner
    const local = this.group.worldToLocal(new THREE.Vector3(...runnerPos));
    const dir = new THREE.Vector2(local.x, local.y);
    const len = dir.length() || 1;
    const reach = Math.min(1, len / 60);
    this.irisGroup.position.x += ((dir.x / len) * 12 * reach - this.irisGroup.position.x) * Math.min(1, dt * 3);
    this.irisGroup.position.y += ((dir.y / len) * 3.5 * reach - this.irisGroup.position.y) * Math.min(1, dt * 3);

    // flare when a law lands: iris burns bright, pupil narrows to a needle
    this.flare = Math.max(0, this.flare - dt * 0.6);
    const f = this.flare;
    this.iris.material.uniforms.glow.value = 1 + f * 2.2 + 0.15 * Math.sin(this.time * 2);
    this.pupil.scale.x = 0.26 - f * 0.16;
    this.halo.material.opacity = (0.45 + f * 0.5) * (dark ? 0.7 : 1);
    this.rim.material.color.setRGB(1, 0.29 + f * 0.5, 0.23);
  }
}

// ---------------------------------------------------------------- particles
// One shader for every rising/falling glow: flames, ash, embers.
// Each particle loops through its life using `seed`; no per-frame CPU work.
function particleMaterial({ color, size, glowTex, additive = true }) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: {
      time: { value: 0 },
      map: { value: glowTex },
      color: { value: new THREE.Color(color) },
      size: { value: size },
      center: { value: new THREE.Vector3() },
      spread: { value: 0 },      // > 0: particles wrap around `center` in a box this wide
      fade: { value: 1 },
      hazeDensity: HAZE.density,
      hazeColor: HAZE.color,
    },
    vertexShader: /* glsl */ `
      attribute float seed;
      attribute vec3 motion;     // x: rise speed, y: wander, z: life length
      uniform float time;
      uniform float size;
      uniform vec3 center;
      uniform float spread;
      varying float vLife;
      varying float vDist;
      void main() {
        float life = fract(time / motion.z + seed);
        vLife = life;
        vec3 p = position;
        if (spread > 0.0) {
          // fixed in the world, but always kept within reach of the runner
          p.xz = center.xz + mod(p.xz - center.xz + spread * 0.5, spread) - spread * 0.5;
          p.y += center.y;
        }
        p.y += life * motion.x;
        p.x += sin(time * 1.3 + seed * 40.0) * motion.y * life;
        p.z += cos(time * 1.1 + seed * 27.0) * motion.y * life;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vDist = -mv.z;
        gl_PointSize = size * (1.0 - life * 0.6) * (300.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      uniform vec3 color;
      uniform float fade;
      varying float vLife;
      varying float vDist;
      ${HAZE_GLSL}
      void main() {
        vec4 t = texture2D(map, gl_PointCoord);
        float a = t.a * smoothstep(0.0, 0.15, vLife) * (1.0 - vLife) * fade * (1.0 - hazeAt(vDist));
        gl_FragColor = vec4(color * (1.2 - vLife * 0.5), a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

// Purple cursed flames licking the top edges of an island (local coordinates of its mesh).
export function makeFlames(size, glowTex, seed) {
  const [w, h, d] = size;
  const r = rand(seed * 977 + 13);
  const perim = 2 * (w + d);
  const n = Math.min(90, Math.floor(perim * 6));
  const pos = new Float32Array(n * 3);
  const seeds = new Float32Array(n);
  const motion = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    // a random point on the rectangle's edge
    let t = r() * perim;
    let x, z;
    if (t < w) { x = t - w / 2; z = d / 2; }
    else if ((t -= w) < d) { x = w / 2; z = d / 2 - t; }
    else if ((t -= d) < w) { x = w / 2 - t; z = -d / 2; }
    else { t -= w; x = -w / 2; z = -d / 2 + t; }
    pos.set([x * 1.01, h / 2, z * 1.01], i * 3);
    seeds[i] = r();
    motion.set([0.35 + r() * 0.55, 0.05, 0.6 + r() * 0.6], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('seed', new THREE.BufferAttribute(seeds, 1));
  geo.setAttribute('motion', new THREE.BufferAttribute(motion, 3));
  const pts = new THREE.Points(geo, particleMaterial({ color: 0x8a30ff, size: 0.26, glowTex }));
  pts.frustumCulled = false;
  return pts;
}

// Ash and embers drifting around wherever the runner is.
export function makeAtmosphere(glowTex) {
  function cloud(n, color, size, rise, life, spread, yRange, additive) {
    const r = rand(n * 31 + size * 100);
    const pos = new Float32Array(n * 3);
    const seeds = new Float32Array(n);
    const motion = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos.set([(r() - 0.5) * spread, yRange[0] + r() * (yRange[1] - yRange[0]), (r() - 0.5) * spread], i * 3);
      seeds[i] = r();
      motion.set([rise * (0.6 + r() * 0.8), 1.5, life * (0.7 + r() * 0.6)], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('seed', new THREE.BufferAttribute(seeds, 1));
    geo.setAttribute('motion', new THREE.BufferAttribute(motion, 3));
    const p = new THREE.Points(geo, particleMaterial({ color, size, glowTex, additive }));
    p.material.uniforms.spread.value = spread;
    p.frustumCulled = false;
    return p;
  }
  return {
    ash: cloud(500, 0x8a7d80, 0.16, 3, 9, 60, [-6, 14], false),
    embers: cloud(260, 0xff4020, 0.22, 9, 6, 70, [-10, 2], true),
  };
}

// ---------------------------------------------------------------- rock under an island
// A jagged stalactite of dark stone hanging beneath a floating island.
export function makeUnderRock(size, stoneTex, seed) {
  const [w, h, d] = size;
  const radius = Math.min(w, d) * 0.62;
  const height = Math.min(4.5, Math.min(w, d) * 1.05 + 0.6);
  const geo = new THREE.ConeGeometry(radius, height, 7, 4);
  geo.rotateX(Math.PI);                 // point down
  const r = rand(seed * 131 + 5);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y > height / 2 - 0.01) continue;  // keep the flat top flush with the island
    p.setX(i, p.getX(i) * (0.75 + r() * 0.5));
    p.setZ(i, p.getZ(i) * (0.75 + r() * 0.5));
    p.setY(i, y + (r() - 0.5) * 0.35);
  }
  geo.computeVertexNormals();
  geo.scale(w / (radius * 2) * 0.95, 1, d / (radius * 2) * 0.95);
  const tex = stoneTex.clone();
  tex.repeat.set(1.5, 1.5);
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({ color: 0x3a3036, map: tex, roughness: 0.95, flatShading: true })
  );
  mesh.position.y = -h / 2 - height / 2 + 0.02;
  mesh.castShadow = true;
  return mesh;
}
