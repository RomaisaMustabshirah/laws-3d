// main.js — game loop, input, third-person camera, rounds, HUD.
//
// Two modes share this file:
//   host   (index.html) the big screen: judges every law, shows the crowd and the race, has its own runner
//   player (play.html)  a phone: runs its own course through endless stages under the shared laws,
//                        and reports its progress to the race board

import * as THREE from '../vendor/three.module.js';
import { buildLevel, updateDrift, COLONIES } from './level.js';
import { Runner, PHYS } from './runner.js';
import { RuleEngine, spiritTitle, validateRule, LAW_LOCK_SECONDS } from './rules.js';
import { World } from './world.js';
import { UI } from './ui.js';
import { Crowd } from './crowd.js';
import { Enemies } from './enemies.js';
import { PlayerLink } from './player-link.js';
import { TouchControls } from './touch.js';

const MODE = document.body.dataset.mode === 'player' ? 'player' : 'host';
const HOST = MODE === 'host';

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
  runTime: 0,                // player mode: seconds spent running this game
  me: null,                  // player mode: this phone's player, from the server
  paused: false,             // player mode: paused while you write laws (or press P / Esc)
};

// ---------------------------------------------------------------- blessings: the ward
// A faint gold shell around the runner while a ward protects it.
const wardShell = new THREE.Mesh(
  new THREE.SphereGeometry(0.85, 20, 14),
  new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.16, depthWrite: false,
    blending: THREE.AdditiveBlending })
);
wardShell.visible = false;
world.scene.add(wardShell);

const wardCredit = new Map();     // rule id → time its author was last credited (no farming)
let wardToastAt = -10;
// A ward turned a death away. threat: what it stopped, for the message.
function wardHeld(threat) {
  if (state.clock - wardToastAt > 1.5) {
    showToast(`The ward holds: ${threat}`);
    wardToastAt = state.clock;
  }
  const rule = engine.activeWard();
  if (!rule || !link) return;
  const last = wardCredit.get(rule.id);
  if (last !== undefined && state.clock - last < 10) return;
  wardCredit.set(rule.id, state.clock);
  link.reportSaved(rule.id);
}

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
// id: phones pass the big screen's number for the law
function addRule(raw, author = null, id = null) {
  const before = engine.overruled();
  const result = engine.add(raw, author, id);
  if (result.ok) {
    // an "always" summoning: the spirit appears at once and haunts every life after
    const r = result.rule;
    if (r.trig.type === 'always' && r.do.spawn) enemies.spawn(r.do.spawn, r, state.level, state.runner, null, true);
    const after = engine.overruled();
    // rules this new law just overruled
    result.overrules = [...after.keys()].filter((id) => !before.has(id) && after.get(id).by === result.rule.id);
    if (ui) ui.renderRules(engine.rules, after);
    if (crowd) crowd.pushRulebook(engine.rules, after);
    let title = result.overrules.length
      ? `RULE ${result.rule.id} OVERRULES RULE ${result.overrules.join(' & ')}`
      : `RULE ${result.rule.id} HAS BEEN ADDED`;
    if (author) title += ` · BY ${author.name.toUpperCase()}`;
    showBanner(title, result.rule.text);
  }
  return result;
}

// A law that was just repealed can't be proposed again for a while — no repeal, re-propose ping-pong.
const REPROPOSE_BAN_SECONDS = 120;
const recentlyRepealed = new Map();      // law key → when it was repealed
function lawKey(r) {
  return JSON.stringify([r.when, r.do, r.for]);
}

// Repeal one law. The big screen checks the lock (players have already paid the server);
// phones just follow the big screen.
// by: { pid, name } when a player repeals their own law from their phone
function removeRule(id, by = null) {
  const rule = engine.rules.find((r) => r.id === id);
  if (!rule) return { ok: false, error: `There is no Rule ${id}.` };
  if (HOST) {
    const left = engine.lockLeft(rule);
    if (left > 0) return { ok: false, error: `Rule ${id} can be repealed in ${left} seconds.` };
    // remember it, so the same law can't be proposed straight back
    recentlyRepealed.set(lawKey(rule), Date.now());
  }
  engine.remove(id);
  enemies.dismiss(rule);              // spirits this law summoned vanish with it
  const over = engine.overruled();
  if (ui) ui.renderRules(engine.rules, over);
  if (crowd) crowd.pushRulebook(engine.rules, over);
  showBanner(`RULE ${id} HAS BEEN REPEALED${by ? ` · BY ${by.name.toUpperCase()}` : ''}`, rule.text);
  return { ok: true };
}

// The big screen was refreshed: the server still had the rulebook, so bring every law back
// as it was (same numbers, same authors, same repeal locks), without a banner for each.
function restoreRules(list) {
  if (engine.rules.length) return;                  // already have laws: nothing was lost
  for (const r of [...list].sort((a, b) => a.id - b.id)) {
    const res = engine.add({ text: r.text, when: r.when, target: r.target, do: r.do, for: r.for }, r.author, r.id);
    if (!res.ok) continue;
    res.rule.addedAt = Date.now() - (LAW_LOCK_SECONDS - (r.lockLeft || 0)) * 1000;
    if (res.rule.trig.type === 'always' && res.rule.do.spawn) {
      enemies.spawn(res.rule.do.spawn, res.rule, state.level, state.runner, null, true);
    }
  }
  const over = engine.overruled();
  if (ui) ui.renderRules(engine.rules, over);
  if (crowd) crowd.pushRulebook(engine.rules, over);
  if (engine.rules.length) showBanner('THE RULEBOOK IS RESTORED', `${engine.rules.length} law${engine.rules.length > 1 ? 's' : ''} still stand.`);
}

// A player left the game: their laws leave with them (locks don't matter), so new players
// aren't stuck under laws nobody is around to answer for.
function liftLawsOf(pid, name) {
  const theirs = engine.rules.filter((r) => r.author && r.author.pid === pid);
  if (!theirs.length) return;
  for (const rule of theirs) {
    engine.remove(rule.id);
    enemies.dismiss(rule);
  }
  const over = engine.overruled();
  if (ui) ui.renderRules(engine.rules, over);
  if (crowd) crowd.pushRulebook(engine.rules, over);
  showBanner(`${name.toUpperCase()} HAS LEFT THE CULLING`,
    `Their law${theirs.length > 1 ? 's are' : ' is'} lifted: Rule ${theirs.map((r) => r.id).join(', ')}.`);
}

function clearAllRules() {
  engine.clear();
  enemies.reset(state.level, engine.rules, state.runner);
  if (ui) ui.renderRules(engine.rules, engine.overruled());
  if (crowd) crowd.pushRulebook(engine.rules, engine.overruled());
}

const ui = HOST ? new UI({
  onSubmit: (raw) => addRule(raw, null),
  onClearRules: () => clearAllRules(),
  onRepeal: (id) => removeRule(id),
}) : null;
if (ui) ui.renderRules(engine.rules);

const crowd = HOST ? new Crowd({
  onProposal(rule, author) {
    // the same law, repealed under two minutes ago, can't come straight back
    const check = validateRule(rule);
    if (check.ok) {
      const at = recentlyRepealed.get(lawKey(check.rule));
      const left = at ? Math.ceil(REPROPOSE_BAN_SECONDS - (Date.now() - at) / 1000) : 0;
      if (left > 0) return { ok: false, errors: [`That law was repealed recently. It can be proposed again in ${left} seconds.`] };
    }
    return addRule(rule, author);
  },
  onRepeal: (id, by) => removeRule(id, by),
  onNewGame: () => clearAllRules(),        // a new game really does forget every law
  onRestore: (rules) => restoreRules(rules),
  onLift: (pid, name) => liftLawsOf(pid, name),
}) : null;

// ---------------------------------------------------------------- player mode: the shared laws
// A phone doesn't judge laws — it receives the rulebook the big screen accepted and runs under it.
// Laws only ever get added, so new ones are appended; if the rulebook was cleared, start over.
// Laws come and go one at a time, so compare by number: repeal what's gone, add what's new.
function syncRulebook(rules) {
  const incoming = new Map(rules.map((r) => [r.id, r]));
  const gone = engine.rules.filter((r) => !incoming.has(r.id) || incoming.get(r.id).text !== r.text);
  if (gone.length > 1 && gone.length === engine.rules.length && !rules.length) {   // the whole book was cleared
    clearAllRules();
    showBanner('THE RULEBOOK IS EMPTY', 'Every law is forgotten.');
    return;
  }
  for (const r of gone) removeRule(r.id);
  const have = new Set(engine.rules.map((r) => r.id));
  for (const r of rules) if (!have.has(r.id)) addRule(r, r.author, r.id);
}

const link = HOST ? null : new PlayerLink({
  onMe(me) {
    state.me = me;
  },
  onRulebook: (rules) => syncRulebook(rules),
  onRace(board) {
    state.race = board;
  },
  onAward: (text) => showToast(text),
  onNewGame() {
    state.deaths = 0;
    state.runTime = 0;
    loadStage(0);
    showBanner('A NEW GAME BEGINS', 'Every law is forgotten.');
  },
  onFeed() {},
});
const touch = HOST ? null : new TouchControls(document.getElementById('touch'));

// ---------------------------------------------------------------- points
// Which colony's island was the runner last standing on?
function currentZone() {
  let box = state.runner && state.runner.groundBox;
  if (box && box.seal) box = box.island;          // a seal stone belongs to its island's colony
  return box && box.colony !== undefined ? COLONIES[box.colony] : null;
}

// rule: the law that caused the death, if one did
function rewardDeath(rule = null) {
  const zone = currentZone();
  if (!HOST) {
    // the server pays the colony and the law's author
    link.reportDeath(zone ? zone.id : null, rule ? rule.id : null);
    return;
  }
  if (crowd.raceActive) return;   // phones are racing: the big screen's runner is just practice
  if (zone) crowd.awardColony(zone.id, POINTS_DEATH_IN_ZONE, `The runner fell in ${zone.name} territory`);
}

function rewardLaw(rule, what) {
  if (!HOST || !rule.author) return;     // phones: the server pays the author from the death report
  if (crowd.raceActive) return;          // phones are racing: the big screen's runner is just practice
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
  state.stageIndex = index;
  state.level = buildLevel(state.stageIndex);
  if (state.runner) state.runner.setLevel(state.level);
  else state.runner = new Runner(state.level);
  world.loadLevel(state.level);
  engine.newStage(index);              // wards: once per stage (restarting it or dying doesn't re-arm them)
  engine.resetLife();
  engine.startWards();
  enemies.reset(state.level, engine.rules, state.runner);
  state.timeLeft = ROUND_SECONDS;
  state.phase = 'playing';
  cam.yaw = 0;
  cam.facing = Math.PI;
  hud.stage.textContent = state.level.name;
  hud.overlay.classList.remove('show');
  if (link) link.reportStage(index + 1);
}

function killRunner(reason, rule = null) {
  rewardDeath(rule);           // before respawning, while we still know where it fell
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
  if (!HOST && (k === 'p' || k === 'escape')) {
    if (pauser.drawerOpen) pauser.closeLaws();
    else pauser.toggle();
    return;
  }
  if (k === '=' || k === '+') { setZoom(cam.dist / 1.25); return; }
  if (k === '-' || k === '_') { setZoom(cam.dist * 1.25); return; }
  if (!HOST && k === 'l') {
    pauser.openLaws();
    return;
  }
  keys[k] = true;
  if (k === ' ' && !e.repeat) jumpBuffer = JUMP_BUFFER;
  if (k === 'enter' && HOST && state.phase !== 'playing') {
    loadStage(state.phase === 'clear' ? state.stageIndex + 1 : state.stageIndex);
  }
  if (k === 'r') loadStage(state.stageIndex);
  if (k === 'j' && crowd) crowd.toggleBigQR();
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
  let f = (keys['w'] || keys['arrowup'] ? 1 : 0) - (keys['s'] || keys['arrowdown'] ? 1 : 0);
  if (touch) {
    // thumbstick: sideways turns, up/down walks
    turn = Math.max(-1, Math.min(1, turn - touch.x));
    f = Math.max(-1, Math.min(1, f - touch.y));
    if (touch.takeJump()) jumpBuffer = JUMP_BUFFER;
  }
  if (state.mods.reverse) turn = -turn;       // a "reverse" law: left and right swap
  if (Math.cos(cam.roll) < 0) turn = -turn;   // upside-down camera: keep "left" looking left
  cam.facing += turn * TURN_SPEED * dt;

  return {
    moveX: Math.sin(cam.facing) * f,
    moveZ: Math.cos(cam.facing) * f,
    heading: cam.facing,
    jumpPressed: jumpBuffer > 0,
  };
}

// ---------------------------------------------------------------- zoom
// Mouse wheel or + / − keys on a laptop; pinch with two fingers or the + / − buttons on a phone.
// The camera distance is remembered on this device.
const ZOOM_MIN = 3.5;
const ZOOM_MAX = 20;
function setZoom(dist) {
  cam.dist = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, dist));
  try { localStorage.setItem('laws-zoom', cam.dist.toFixed(2)); } catch (e) { /* private mode */ }
}
try {
  const saved = Number(localStorage.getItem('laws-zoom'));
  if (saved) cam.dist = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, saved));
} catch (e) { /* private mode */ }

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  setZoom(cam.dist * Math.exp(e.deltaY * 0.0015));
}, { passive: false });

// two fingers on the screen (not on the jump button) pinch the camera in and out
const pinch = { pointers: new Map(), startGap: 0, startDist: 0, on: false };
function pinchGap() {
  const [a, b] = [...pinch.pointers.values()];
  return Math.hypot(a.x - b.x, a.y - b.y);
}
view.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'touch' || e.target.closest('.jump-btn, button, iframe, #laws-drawer, #pause')) return;
  pinch.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch.pointers.size === 2) {
    pinch.on = true;
    pinch.startGap = pinchGap();
    pinch.startDist = cam.dist;
    if (touch) { touch.reset(); touch.pinching = true; }
  }
}, true);
view.addEventListener('pointermove', (e) => {
  if (!pinch.pointers.has(e.pointerId)) return;
  pinch.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch.on && pinch.pointers.size === 2 && pinch.startGap > 10) {
    setZoom(pinch.startDist * (pinch.startGap / Math.max(10, pinchGap())));   // fingers apart = closer
  }
}, true);
const pinchEnd = (e) => {
  pinch.pointers.delete(e.pointerId);
  if (pinch.pointers.size < 2 && pinch.on) {
    pinch.on = false;
    if (touch) touch.pinching = false;
  }
};
view.addEventListener('pointerup', pinchEnd, true);
view.addEventListener('pointercancel', pinchEnd, true);

// + / − buttons
const zoomBox = document.createElement('div');
zoomBox.id = 'zoom';
zoomBox.innerHTML = '<button id="zoom-in" aria-label="Zoom in">+</button><button id="zoom-out" aria-label="Zoom out">−</button>';
view.appendChild(zoomBox);
document.getElementById('zoom-in').addEventListener('click', () => setZoom(cam.dist / 1.25));
document.getElementById('zoom-out').addEventListener('click', () => setZoom(cam.dist * 1.25));


// ---------------------------------------------------------------- pause (player mode)
// Writing a law pauses your run: the laws drawer opens over the game and your world stops,
// timers and all, until you come back. P or Esc pauses on a keyboard; leaving the app pauses too.
const pauser = {
  drawerOpen: false,
  el: null,
  setup() {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <button id="pause-btn" class="run-chip" aria-label="Pause">❚❚</button>
      <button id="laws-chip" class="run-chip">Laws</button>
      <div id="pause" class="hidden">
        <p class="pause-kicker">Paused</p>
        <p class="pause-title">Your world is holding still.</p>
        <button id="pause-resume" class="pause-main">Resume</button>
        <button id="pause-laws" class="pause-alt">Write or repeal a law</button>
        <p class="pause-keys">P or Esc to resume · L for laws</p>
      </div>
      <div id="laws-drawer" class="hidden">
        <button id="laws-close" class="drawer-close">Back to the run</button>
        <iframe id="laws-frame" title="Laws"></iframe>
      </div>`;
    view.append(...wrap.children);
    const old = document.getElementById('laws-btn');
    if (old) old.remove();
    document.getElementById('pause-btn').onclick = () => this.pause();
    document.getElementById('laws-chip').onclick = () => this.openLaws();
    document.getElementById('pause-resume').onclick = () => this.resume();
    document.getElementById('pause-laws').onclick = () => this.openLaws();
    document.getElementById('laws-close').onclick = () => this.closeLaws();
    window.addEventListener('message', (e) => {
      if (e.origin === location.origin && e.data && e.data.type === 'laws:close') this.closeLaws();
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.pause(); });
  },
  pause() {
    state.paused = true;
    for (const k in keys) keys[k] = false;
    if (touch) touch.reset();
    if (!this.drawerOpen) document.getElementById('pause').classList.remove('hidden');
  },
  resume() {
    state.paused = false;
    document.getElementById('pause').classList.add('hidden');
  },
  toggle() {
    if (state.paused) this.resume();
    else this.pause();
  },
  openLaws() {
    this.pause();
    document.getElementById('pause').classList.add('hidden');
    const frame = document.getElementById('laws-frame');
    if (!frame.src) frame.src = '/join?embed=1';
    document.getElementById('laws-drawer').classList.remove('hidden');
    this.drawerOpen = true;
  },
  closeLaws() {
    document.getElementById('laws-drawer').classList.add('hidden');
    this.drawerOpen = false;
    this.resume();
  },
};

// ---------------------------------------------------------------- update
function handleActions(actions) {
  for (const a of actions) {
    if (a.type === 'fired' && ui) ui.flash(a.rule.id);
    if ((a.type === 'kill' || a.type === 'restart') && state.mods.ward) {
      wardHeld(`Rule ${a.rule.id} can't touch you`);
      continue;
    }
    if (a.type === 'ward-up') showToast(`Rule ${a.rule.id}: warded for ${a.rule.for} seconds`);
    if (a.type === 'banish') {
      const n = enemies.banishAll();
      if (n) showToast(`Rule ${a.rule.id} banishes ${n === 1 ? 'the spirit' : `${n} spirits`}`);
    }
    if (a.type === 'kill') {
      rewardLaw(a.rule, 'struck down');
      killRunner(`Rule ${a.rule.id}: ${a.rule.text}`, a.rule);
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
  if (state.phase !== 'playing' || state.paused) return;

  jumpBuffer = Math.max(0, jumpBuffer - dt);
  state.runTime += dt;
  if (HOST) state.timeLeft -= dt;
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
    if (ev.type === 'warded') wardHeld('the lava can\'t burn you');
    if (ev.type === 'die') {
      killRunner(null);
      return;
    }
    if (ev.type === 'exit') {
      state.phase = 'clear';
      if (HOST) {
        crowd.nextRound();
        showOverlay('STAGE CLEAR', 'The laws remain. Press Enter for the next stage.');
      } else {
        // phones go straight on: the race doesn't wait
        showOverlay(`STAGE ${state.stageIndex + 1} CLEARED`, 'Deeper…');
        setTimeout(() => loadStage(state.stageIndex + 1), 1400);
      }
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
    if (ev.type === 'kill' && state.mods.ward) {
      enemies.burn(ev);
      wardHeld(`the ${spiritTitle(ev.enemy.type)} burns away`);
      continue;
    }
    if (ev.type === 'kill') {
      const who = spiritTitle(ev.enemy.type);
      if (ev.rule) rewardLaw(ev.rule, `summoned the ${who} that struck down`);
      killRunner(ev.rule ? `Rule ${ev.rule.id}: a ${who} took the runner` : `A ${who} took the runner`, ev.rule);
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

function clock(sec) {
  const m = Math.floor(sec / 60);
  return `${m}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
}

function wardHud() {
  if (state.mods.ward) return `  ✦ warded ${Math.ceil(engine.wardLeft())}s`;
  const waking = engine.wardWakingIn();
  return waking > 0 ? `  ✦ ward in ${Math.ceil(waking)}` : '';
}

function updateHUD() {
  const zone = currentZone();
  if (HOST) {
    hud.stats.textContent = `⏱ ${Math.ceil(state.timeLeft)}s   ✝ ${state.deaths}   📜 ${engine.rules.length}`;
  } else {
    const rank = state.me && state.me.rank ? `#${state.me.rank}  ` : '';
    hud.stats.textContent = `${rank}✝ ${state.deaths}  ⏱ ${clock(state.runTime)}${wardHud()}`;
  }
  hud.zone.textContent = zone ? `${zone.name} territory` : '';
  hud.zone.style.color = zone ? zone.color : '';
}

// ---------------------------------------------------------------- sizing & loop
function resize() {
  if (!HOST) {                       // phones: the whole screen
    world.resize(window.innerWidth, window.innerHeight);
    return;
  }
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
  const step = state.paused ? 0 : dt;
  update(step);
  wardShell.visible = !!state.mods.ward && state.phase === 'playing';
  if (wardShell.visible) {
    wardShell.position.set(state.runner.pos[0], state.runner.pos[1] + 0.45, state.runner.pos[2]);
    wardShell.material.opacity = 0.12 + 0.06 * Math.sin(now / 160);
  }
  world.update(step, state.runner, state.mods);
  updateCamera(dt);
  updateHUD();
  world.render();
  requestAnimationFrame(frame);
}

async function start() {
  loadStage(0);
  resize();
  cam.target.set(...state.runner.pos);
  if (!HOST) {
    world.setQuality(0);             // phones start light; automatic quality raises it if there's room
    cam.dist = 7.5;
    const me = await link.start();
    if (!me) {                       // not joined yet: go and join first
      location.href = '/join';
      return;
    }
    // pick up where you got to
    if (me.best > 1) loadStage(me.best - 1);
    pauser.setup();
  }
  requestAnimationFrame(frame);
}
start();

// Handy in the browser console while developing: laws.engine.rules, laws.state …
window.laws = { engine, state, PHYS, world, cam, crowd, enemies, link, MODE };
