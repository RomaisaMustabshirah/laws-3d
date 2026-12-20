// main.js — game loop, input, third-person camera, rounds, HUD.

import * as THREE from '../vendor/three.module.js';
import { buildLevel, LEVELS, updateDrift, COLONIES } from './level.js';
import { Runner, PHYS } from './runner.js';
import { RuleEngine, spiritTitle } from './rules.js';
import { World } from './world.js';
import { UI } from './ui.js';
import { Crowd } from './crowd.js';
import { Enemies } from './enemies.js';

const ROUND_SECONDS = 90;

// points (server.py keeps the totals)
const POINTS_DEATH_IN_ZONE = 5;   // every member of the colony whose island the runner died on
const POINTS_LAW_STRIKES = 15;    // the author of a law that kills the runner or sends it home
const JUMP_BUFFER = 0.12;

const canvas = document.getElementById('game');
const view = document.getElementById('view');
const hud = {
  toast: document.getElementById('toast'),
  zone: document.getElementById('hud-zone'),
  stage: document.getElementById('hud-stage'),
  stats: document.getElementById('hud-stats'),
  banner: document.getElementById('banner'),
  bannerTitle: document.getElementById('banner-title'),
  bannerText: document.getElementById('banner-text'),
  overlay: document.getElementById('overlay'),
  overlayTitle: document.getElementById('overlay-title'),
  overlaySub: document.getElementById('overlay-sub'),
  
};

const world = new World(canvas);
const enemies = new Enemies(world);
const engine = new RuleEngine();

const state = {
  stageIndex: 0,
  level: null,
  runner: null,
  deaths: 0,
  timeLeft: ROUND_SECONDS,
  phase: 'playing',          // 'playing' | 'clear' | 'over'
  bannerT: 0,
  clock: 0,                  // world time, drives drifting blocks
  mods: engine.mods(),
};

// third-person camera rig
const cam = {
  yaw: 0,          // 0 = camera sits on +z side of the runner, looking toward -z
  pitch: 0.42,
  dist: 8.5,
  roll: 0,         // animates to π when gravity flips
  facing: Math.PI, // the runner's heading; A/D turn it, the camera follows it
  target: new THREE.Vector3(),
};

// ---------------------------------------------------------------- laws
// Every new law comes through here, whether typed into the manual Arbiter or sent from a phone.
function addRule(raw, author = null) {
  const before = engine.overruled();
  const result = engine.add(raw, author);
  if (result.ok) {
    // an "always" summoning: the spirit appears at once and haunts every life after
    const r = result.rule;
    if (r.trig.type === 'always' && r.do.spawn) enemies.spawn(r.do.spawn, r, state.level, state.runner, null, true);
    const after = engine.overruled();
    // rules this new law just overruled
    result.overrules = [...after.keys()].filter((id) => !before.has(id) && after.get(id).by === result.rule.id);
    ui.renderRules(engine.rules, after);
    crowd.pushRulebook(engine.rules, after);
    let title = result.overrules.length
      ? `RULE ${result.rule.id} OVERRULES RULE ${result.overrules.join(' & ')}`
      : `RULE ${result.rule.id} HAS BEEN ADDED`;
    if (author) title += ` · BY ${author.name.toUpperCase()}`;
    showBanner(title, result.rule.text);
  }
  return result;
}

const ui = new UI({
  onSubmit: (raw) => addRule(raw, null),
  onClearRules() {
    engine.clear();
    enemies.reset(state.level, engine.rules, state.runner);
    ui.renderRules(engine.rules, engine.overruled());
    crowd.pushRulebook(engine.rules, engine.overruled());
  },
});
ui.renderRules(engine.rules);

const crowd = new Crowd({ onProposal: (rule, author) => addRule(rule, author) });

// ---------------------------------------------------------------- points
// Which colony's island was the runner last standing on?
function currentZone() {
  const box = state.runner && state.runner.groundBox;
  return box && box.colony !== undefined ? COLONIES[box.colony] : null;
}

function rewardDeath() {
  const zone = currentZone();
  if (zone) crowd.awardColony(zone.id, POINTS_DEATH_IN_ZONE, `The runner fell in ${zone.name} territory`);
}

function rewardLaw(rule, what) {
  if (!rule.author) return;
  crowd.awardPlayer(
    rule.author.pid,
    POINTS_LAW_STRIKES,
    `Your Rule ${rule.id} ${what} the runner`,
    `${rule.author.name}'s Rule ${rule.id} ${what} the runner (+${POINTS_LAW_STRIKES})`
  );
}

function showBanner(title, text, seconds = 3.5) {
  hud.bannerTitle.textContent = title;
  hud.bannerText.textContent = `“${text}”`;
  hud.banner.classList.add('show');
  state.bannerT = seconds;
  world.eyeReact();            // the Arbiter's eye flares whenever it speaks
}

function showOverlay(title, sub) {
  hud.overlayTitle.textContent = title;
  hud.overlaySub.textContent = sub;
  hud.overlay.classList.add('show');
}

// ---------------------------------------------------------------- stages & rounds
function loadStage(index) {
  state.stageIndex = index % LEVELS.length;
  state.level = buildLevel(state.stageIndex);
  if (state.runner) state.runner.setLevel(state.level);
  else state.runner = new Runner(state.level);
  world.loadLevel(state.level);
  engine.resetLife();
  enemies.reset(state.level, engine.rules, state.runner);
  state.timeLeft = ROUND_SECONDS;
  state.phase = 'playing';
  cam.yaw = 0;
  cam.facing = Math.PI;
  hud.stage.textContent = state.level.name;
  hud.overlay.classList.remove('show');
}

function killRunner(reason) {
  rewardDeath();               // before respawning, while we still know where it fell
  state.deaths++;
  state.runner.respawn();
  engine.resetLife();
  enemies.reset(state.level, engine.rules, state.runner);
  cam.yaw = 0;
  cam.facing = Math.PI;
  if (reason) showBanner('ENFORCED', reason, 2.2);
}

// ---------------------------------------------------------------- input
const keys = {};
let jumpBuffer = 0;

function typingInPanel(e) {
  const tag = e.target && e.target.tagName;
  return tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT';
}

window.addEventListener('keydown', (e) => {
  if (typingInPanel(e)) return;
  const k = e.key.toLowerCase();
  keys[k] = true;
  if (k === ' ' && !e.repeat) jumpBuffer = JUMP_BUFFER;
  if (k === 'enter' && state.phase !== 'playing') {
    loadStage(state.phase === 'clear' ? state.stageIndex + 1 : state.stageIndex);
  }
  if (k === 'r') loadStage(state.stageIndex);
  if (k === 'j') crowd.toggleBigQR();
  if (k === 'q') {
    perf.auto = false;                                        // you chose: stop adjusting by itself
    const name = world.setQuality((world.quality + 1) % 3);
    showToast(`Quality: ${name}`);
  }
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
});
window.addEventListener('keyup', (e) => {
  keys[e.key.toLowerCase()] = false;
});
window.addEventListener('blur', () => {
  for (const k in keys) keys[k] = false;
});

const TURN_SPEED = 2.8;   // radians per second

// A / D turn the runner, W / S walk forward and back along where it faces.
function readInput(dt) {
  let turn = (keys['a'] || keys['arrowleft'] ? 1 : 0) - (keys['d'] || keys['arrowright'] ? 1 : 0);
  if (Math.cos(cam.roll) < 0) turn = -turn;   // upside-down camera: keep "left" looking left
  cam.facing += turn * TURN_SPEED * dt;

  const f = (keys['w'] || keys['arrowup'] ? 1 : 0) - (keys['s'] || keys['arrowdown'] ? 1 : 0);
  return {
    moveX: Math.sin(cam.facing) * f,
    moveZ: Math.cos(cam.facing) * f,
    heading: cam.facing,
    jumpPressed: jumpBuffer > 0,
  };
}

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  cam.dist = Math.max(4, Math.min(16, cam.dist + e.deltaY * 0.01));
}, { passive: false });


// ---------------------------------------------------------------- update
function handleActions(actions) {
  for (const a of actions) {
    if (a.type === 'fired') ui.flash(a.rule.id);
    if (a.type === 'kill') {
      rewardLaw(a.rule, 'struck down');
      killRunner(`Rule ${a.rule.id}: ${a.rule.text}`);
      return true;
    }
    if (a.type === 'spawn') {
      // a triggered summoning: one more spirit; a number in "for" is how long it lasts
      const life = a.rule.for === 'permanent' ? null : a.rule.for;
      if (enemies.spawn(a.enemy, a.rule, state.level, state.runner, life)) {
        showToast(`A ${spiritTitle(a.enemy)} answers Rule ${a.rule.id}`);
      }
    }
    if (a.type === 'restart') {
      rewardLaw(a.rule, 'sent home');
      // sent home: not a death, and the runner keeps what the rules did to it
      state.runner.respawn();
      cam.yaw = 0;
      cam.facing = Math.PI;
      showBanner('ENFORCED', `Rule ${a.rule.id}: ${a.rule.text}`, 2.2);
      return true;
    }
  }
  return false;
}

function update(dt) {
  if (state.bannerT > 0) {
    state.bannerT -= dt;
    if (state.bannerT <= 0) hud.banner.classList.remove('show');
  }
  if (state.phase !== 'playing') return;

  jumpBuffer = Math.max(0, jumpBuffer - dt);
  state.timeLeft -= dt;
  if (state.timeLeft <= 0) {
    state.timeLeft = 0;
    state.phase = 'over';
    crowd.nextRound();
    showOverlay('ROUND OVER', 'Press Enter to try again under the same laws.');
    return;
  }

  state.mods = engine.mods();
  state.clock += dt;
  updateDrift(state.level, state.mods, state.clock, dt, state.runner);
  const events = state.runner.update(dt, readInput(dt), state.mods);

  for (const ev of events) {
    world.onRunnerEvent(ev);     // squash, stretch
    if (ev.type === 'jump') jumpBuffer = 0;
    if (ev.type === 'die') {
      killRunner(null);
      return;
    }
    if (ev.type === 'exit') {
      state.phase = 'clear';
      crowd.nextRound();
      showOverlay('STAGE CLEAR', 'The laws remain. Press Enter for the next stage.');
      return;
    }
    if (handleActions(engine.handle(ev))) return;
  }
  if (handleActions(engine.update(dt, state.runner))) return;

  // cursed spirits
  for (const ev of enemies.update(dt, state.runner, state.mods, state.level)) {
    if (ev.type === 'banish') {
      state.runner.vel[1] = 9;                     // bounce off its head
      world.onRunnerEvent({ type: 'jump' });
      showToast(`Banished a ${spiritTitle(ev.enemy.type)}!`);
    }
    if (ev.type === 'kill') {
      const who = spiritTitle(ev.enemy.type);
      if (ev.rule) rewardLaw(ev.rule, `summoned the ${who} that struck down`);
      killRunner(ev.rule ? `Rule ${ev.rule.id}: a ${who} took the runner` : `A ${who} took the runner`);
      return;
    }
  }
}

// The camera always swings round to sit behind the way the runner is facing.
const FOLLOW_SPEED = 5;
function autoFollow(dt) {
  const desired = cam.facing + Math.PI;
  const diff = Math.atan2(Math.sin(desired - cam.yaw), Math.cos(desired - cam.yaw));
  cam.yaw += diff * Math.min(1, dt * FOLLOW_SPEED);
}

function updateCamera(dt) {
  autoFollow(dt);
  // upside down when gravity flips, or when a rule inverts the world — both at once cancel out
  const flipped = (state.mods.gravity < 0) !== state.mods.invert;
  const rollTarget = flipped ? Math.PI : 0;
  cam.roll += (rollTarget - cam.roll) * Math.min(1, dt * 4);

  const p = state.runner.pos;
  const cr = Math.cos(cam.roll), sr = Math.sin(cam.roll);
  // "up" for the camera rotates around the view direction as gravity flips
  const right = new THREE.Vector3(Math.cos(cam.yaw), 0, -Math.sin(cam.yaw));
  const up = new THREE.Vector3(0, 1, 0).multiplyScalar(cr).addScaledVector(right, sr);

  const want = new THREE.Vector3(p[0], p[1], p[2]).addScaledVector(up, 0.8);
  cam.target.lerp(want, Math.min(1, dt * 10));

  const h = Math.cos(cam.pitch) * cam.dist;
  const offset = new THREE.Vector3(Math.sin(cam.yaw) * h, 0, Math.cos(cam.yaw) * h)
    .addScaledVector(up, Math.sin(cam.pitch) * cam.dist);

  world.camera.position.copy(cam.target).add(offset);
  world.camera.up.copy(up);
  world.camera.lookAt(cam.target);
}

function updateHUD() {
  const t = Math.ceil(state.timeLeft);
  const zone = currentZone();
  hud.stats.textContent = `⏱ ${t}s   ✝ ${state.deaths}   📜 ${engine.rules.length}`;
  hud.zone.textContent = zone ? `${zone.name} territory` : '';
  hud.zone.style.color = zone ? zone.color : '';
}

// ---------------------------------------------------------------- sizing & loop
function resize() {
  const w = view.clientWidth;
  const h = Math.round(w * 9 / 16);
  view.style.height = h + 'px';
  world.resize(w, h);
}
window.addEventListener('resize', resize);

// ---------------------------------------------------------------- automatic quality
// Watch the frame rate for a few seconds; step quality down while it's too slow, up if there's room.
const perf = { auto: true, frames: 0, time: 0, warmup: 4, slow: 0, raised: false };
function watchPerformance(dt) {
  if (!perf.auto || document.hidden) return;
  if (perf.warmup > 0) {                 // the first seconds are slow while shaders compile: ignore them
    perf.warmup -= dt;
    return;
  }
  perf.frames++;
  perf.time += dt;
  if (perf.time < 2.5) return;
  const fps = perf.frames / perf.time;
  perf.frames = 0;
  perf.time = 0;
  perf.slow = fps < 40 ? perf.slow + 1 : 0;
  if (perf.slow >= 2 && world.quality > 0) {          // slow twice in a row: step down
    perf.slow = 0;
    showToast(`Quality: ${world.setQuality(world.quality - 1)} (press Q to change)`);
  } else if (fps > 55 && world.quality < 2 && !perf.raised) {
    perf.raised = true;                                // try going up once, so it never flip-flops
    showToast(`Quality: ${world.setQuality(world.quality + 1)}`);
  }
}

function showToast(text) {
  hud.toast.textContent = text;
  hud.toast.classList.add('show');
  clearTimeout(showToast.t);
  showToast.t = setTimeout(() => hud.toast.classList.remove('show'), 2200);
}

let last = performance.now();
function frame(now) {
  // clamp: the first rAF timestamp can be earlier than `last`, which would give a negative step
  const raw = Math.max(0, (now - last) / 1000);
  const dt = Math.min(1 / 30, raw);
  last = now;
  watchPerformance(raw);
  update(dt);
  world.update(dt, state.runner, state.mods);
  updateCamera(dt);
  updateHUD();
  world.render();
  requestAnimationFrame(frame);
}

loadStage(0);
resize();
cam.target.set(...state.runner.pos);
requestAnimationFrame(frame);

// Handy in the browser console while developing: laws.engine.rules, laws.state …
window.laws = { engine, state, PHYS, world, cam, crowd, enemies };
