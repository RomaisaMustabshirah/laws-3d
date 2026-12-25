// main.js — game loop, input, third-person camera, rounds, HUD.
//
// Two modes share this file:
//   host   (index.html) the big screen: judges every law, shows the crowd and the race, has its own runner
//   player (play.html)  a phone: runs its own course through endless stages under the shared laws,
//                        and reports its progress to the race board

import * as THREE from '../vendor/three.module.js';
import { buildLevel, updateDrift, COLONIES } from './level.js';
import { Runner, PHYS } from './runner.js';
import { RuleEngine, spiritTitle, LAW_LOCK_SECONDS } from './rules.js';
import { World } from './world.js';
import { UI } from './ui.js';
import { Crowd } from './crowd.js';
import { Enemies } from './enemies.js';
import { PlayerLink } from './player-link.js';
import { TouchControls } from './touch.js';
import { sound, toggleMute, isMuted, onMuteChange } from './sound.js';
import { Ghosts } from './ghosts.js';
import { LavaRain } from './rain.js';

const MODE = document.body.dataset.mode === 'player' ? 'player' : 'host';
const HOST = MODE === 'host';

const ROUND_SECONDS = 90;

// points (server.js keeps the totals)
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
const ghosts = HOST ? null : new Ghosts(world.scene, COLONIES);   // other runners on your stage
const rain = new LavaRain(world);                                  // "it rains lava on blue"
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
    showToast(`Warded from ${threat}`);
    sound.ward();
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
// The server is the Arbiter: it judges every law and sends everyone the rulebook. Each screen applies
// that rulebook to its own world (syncRulebook).

// Apply a law to this screen's world. id: the server's number for it.
function addRule(raw, author = null, id = null, lockLeft = null) {
  const before = engine.overruled();
  const result = engine.add(raw, author, id);
  if (result.ok) {
    const r = result.rule;
    r.mine = !!raw.mine;                 // the server says which laws are this player's ("everyone but me")
    if (lockLeft !== null) r.addedAt = Date.now() - (LAW_LOCK_SECONDS - lockLeft) * 1000;
    // an "always" summoning: the spirit appears at once and haunts every life after
    if (r.trig.type === 'always' && r.do.spawn) enemies.spawn(r.do.spawn, r, state.level, state.runner, null, true);
    const after = engine.overruled();
    // rules this new law just overruled
    result.overrules = [...after.keys()].filter((id) => !before.has(id) && after.get(id).by === result.rule.id);
    if (ui) ui.renderRules(engine.rules, after);
    const title = result.overrules.length
      ? `RULE ${result.rule.id} OVERRULES RULE ${result.overrules.join(' & ')}`
      : author ? `${author.name.toUpperCase()} WRITES RULE ${result.rule.id}` : `RULE ${result.rule.id}`;
    showBanner(title, result.rule.text);
    sound.law();
  }
  return result;
}

// Take a law out of this screen's world. how: why it went ("repealed by Sara", "Noor left the Culling")
function removeRule(id, how = '') {
  const rule = engine.rules.find((r) => r.id === id);
  if (!rule) return { ok: false, error: `There is no Rule ${id}.` };
  engine.remove(id);
  enemies.dismiss(rule);              // spirits this law summoned vanish with it
  if (ui) ui.renderRules(engine.rules, engine.overruled());
  const lifted = /left the Culling/.test(how);
  showBanner(lifted ? `RULE ${id} LIFTED` : `RULE ${id} REPEALED`, rule.text);
  sound.lifted();
  return { ok: true };
}

function clearAllRules() {
  engine.clear();
  enemies.reset(state.level, engine.rules, state.runner);
  if (ui) ui.renderRules(engine.rules, engine.overruled());
}

// Bring this screen's laws in line with the server's rulebook: repeal what's gone, add what's new.
// gone: recently removed laws with why they went, for the banner.
function syncRulebook(rules, gone = []) {
  const incoming = new Map(rules.map((r) => [r.id, r]));
  const leaving = engine.rules.filter((r) => !incoming.has(r.id) || incoming.get(r.id).text !== r.text);
  if (leaving.length > 1 && leaving.length === engine.rules.length && !rules.length) {   // the whole book was cleared
    clearAllRules();
    showBanner('EVERY LAW IS GONE', 'The world is innocent again.');
    return;
  }
  for (const r of leaving) {
    const why = gone.find((g) => g.id === r.id);
    removeRule(r.id, why ? why.how : '');
  }
  const have = new Set(engine.rules.map((r) => r.id));
  for (const r of rules) if (!have.has(r.id)) addRule(r, r.author, r.id, r.lockLeft ?? null);
  // locks count down on the server: keep this screen's ✕ countdowns in step
  for (const r of engine.rules) {
    const s = incoming.get(r.id);
    if (s && typeof s.lockLeft === 'number') r.addedAt = Date.now() - (LAW_LOCK_SECONDS - s.lockLeft) * 1000;
  }
  if (ui) ui.renderRules(engine.rules, engine.overruled());
}

// The big screen's moderator panel. Online: the server does it. Solo (no server): done right here.
const ui = HOST ? new UI({
  onSubmit: (raw) => (crowd && crowd.online ? crowd.writeLaw(raw) : addRule(raw, null)),
  onClearRules: () => (crowd && crowd.online ? crowd.clearLaws() : clearAllRules()),
  onRepeal: (id) => (crowd && crowd.online ? crowd.repealLaw(id) : removeRule(id, 'by the host')),
}) : null;
if (ui) ui.renderRules(engine.rules);

const crowd = HOST ? new Crowd({
  onRulebook: (rules, gone) => syncRulebook(rules, gone),
  onNewGame: () => {
    clearAllRules();
    showBanner('A NEW GAME', 'The world is innocent again.');
  },
  onOffline: () => liveOnly.show(),         // no server: point to the live game
}) : null;

// ---------------------------------------------------------------- full view (big screen page)
// ⤢ fills the screen with the game: on a TV, or on a phone.
// In full view the Laws button opens the rulebook and the Arbiter box over the paused game.
const fullview = {
  on: false,
  wentFullscreen: false,
  setup() {
    if (!HOST) return;
    const bar = document.createElement('div');
    bar.id = 'fv-bar';
    bar.innerHTML = `
      <button id="fv-enter" class="fv-chip" title="Full screen (F)">⤢ Full screen</button>
      <button id="fv-laws" class="fv-chip">Laws</button>
      <button id="fv-sound" class="fv-chip" title="Sound (M)"></button>
      <button id="fv-exit" class="fv-chip" title="Leave full screen (Esc)">⤡</button>`;
    view.appendChild(bar);
    const back = document.createElement('button');
    back.id = 'fv-back';
    back.textContent = 'Back to the run';
    document.querySelector('aside').prepend(back);
    document.getElementById('fv-enter').onclick = () => this.enter();
    const sb = document.getElementById('fv-sound');
    const sLabel = () => { sb.textContent = isMuted() ? '♪ off' : '♪ on'; };
    sb.onclick = () => toggleMute();
    onMuteChange(sLabel);
    sLabel();
    document.getElementById('fv-exit').onclick = () => this.exit();
    document.getElementById('fv-laws').onclick = () => this.openLaws();
    back.onclick = () => this.closeLaws();
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && this.on && this.wentFullscreen) this.exit();
    });
  },
  enter() {
    document.body.classList.add('fullview');
    this.on = true;
    this.wentFullscreen = false;
    const el = document.documentElement;
    if (el.requestFullscreen) {
      el.requestFullscreen({ navigationUI: 'hide' }).then(() => {
        this.wentFullscreen = true;
        // phones: turn sideways if the browser allows it
        if (COARSE && screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(() => {});
      }).catch(() => {});
    }
    resize();
  },
  exit() {
    document.body.classList.remove('fullview', 'laws-open');
    this.on = false;
    state.paused = false;
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
    this.wentFullscreen = false;
    resize();
  },
  toggle() {
    if (this.on) this.exit();
    else this.enter();
  },
  openLaws() {
    document.body.classList.add('laws-open');
    state.paused = true;
    if (touch) touch.reset();
  },
  closeLaws() {
    document.body.classList.remove('laws-open');
    state.paused = false;
  },
};

// ---------------------------------------------------------------- no server: Laws is only played live
// Opened without a game server (the website, or a laptop that hasn't started one): no game, just the way in.
const LIVE_GAME = 'https://playlaws.onrender.com';
const liveOnly = {
  show() {
    if (!HOST || document.getElementById('live-only')) return;
    const local = ['localhost', '127.0.0.1', ''].includes(location.hostname) || /^192\.168\.|^10\./.test(location.hostname);
    const el = document.createElement('div');
    el.id = 'live-only';
    el.innerHTML = local
      ? `<div class="live-card">
           <h2 class="live-title">Laws</h2>
           <p>The game server isn't running. Start it in this folder with <code>node server.js</code>, then reload.</p>
           <a class="live-go" href="${LIVE_GAME}/join">Or join the live game</a>
         </div>`
      : `<div class="live-card">
           <h2 class="live-title">Laws</h2>
           <p>Laws is played live, with everyone in the same world.</p>
           <a class="live-go" href="${LIVE_GAME}/join">Join the game</a>
         </div>`;
    document.body.appendChild(el);
    state.paused = true;
  },
};

const link = HOST ? null : new PlayerLink({
  onMe(me) {
    state.me = me;
    engine.self = { rank: me.rank, colony: me.colony };    // for laws aimed at the leader or a colony
    showPoints(me.points);
    document.getElementById('hud').classList.toggle('private', !!me.room);
    pauser.showRoom(me);
  },
  onRulebook: (rules, gone) => syncRulebook(rules, gone),
  onRace(board) {
    state.race = board;
  },
  onGhosts(stage, list) {
    if (ghosts && stage === state.stageIndex + 1) ghosts.set(list);
  },
  onAward: (text) => showToast(text),
  onNewGame() {
    state.deaths = 0;
    state.runTime = 0;
    loadStage(0);
    showBanner('A NEW GAME', 'The world is innocent again.');
  },
  onFeed() {},
});
// thumbstick + jump: always on the phone run page; on the big screen page only on touch screens
// (e.g. the big screen opened on a tablet)
const COARSE = matchMedia('(pointer: coarse)').matches;
const touchRoot = document.getElementById('touch') || (() => {
  const d = document.createElement('div');
  d.id = 'touch';
  view.appendChild(d);
  return d;
})();
const touch = !HOST || COARSE ? new TouchControls(touchRoot) : null;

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
  // the big screen's own runner is a practice run: no points
}

// phones: the server pays the law's author from the death report; the big screen's runner is practice
function rewardLaw() {}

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
  rain.clear();
  if (ghosts) ghosts.clear();
  engine.newStage(index);              // wards: once per stage (restarting it or dying doesn't re-arm them)
  engine.resetLife();
  engine.startWards();
  enemies.reset(state.level, engine.rules, state.runner);
  state.timeLeft = ROUND_SECONDS;
  state.phase = 'playing';
  cam.yaw = 0;
  cam.facing = Math.PI;
  const [num, title] = state.level.name.split(' — ');
  hud.stage.replaceChildren(Object.assign(document.createElement('b'), { textContent: num }),
                            Object.assign(document.createElement('i'), { textContent: title || '' }));
  hud.overlay.classList.remove('show');
  if (link) link.reportStage(index + 1);
}

function killRunner(reason, rule = null) {
  rewardDeath(rule);           // before respawning, while we still know where it fell
  sound.death();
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
  if (k === 'm') { showToast(toggleMute() ? 'Sound off' : 'Sound on'); return; }
  if (!HOST && (k === 'p' || k === 'escape')) {
    if (pauser.drawerOpen) pauser.closeLaws();
    else pauser.toggle();
    return;
  }
  if (HOST && k === 'escape' && fullview.on) {
    if (document.body.classList.contains('laws-open')) fullview.closeLaws();
    else fullview.exit();
    return;
  }
  if (HOST && k === 'f') { fullview.toggle(); return; }
  if (k === '=' || k === '+') { setZoom(cam.dist / 1.25); return; }
  if (k === '-' || k === '_') { setZoom(cam.dist * 1.25); return; }
  if (!HOST && k === 'l') {
    pauser.openLaws();
    return;
  }
  keys[k] = true;
  if (k === ' ' && !e.repeat) jumpBuffer = JUMP_BUFFER;
  if (k === 'enter' && HOST && state.phase !== 'playing') continueAfterOverlay();
  if (k === 'r') loadStage(state.stageIndex);
  if (k === 'j' && crowd) crowd.toggleBigQR();
  if (k === 'q') {
    const name = chooseQuality((world.quality + 1) % 3);      // you chose: stop adjusting by itself
    showToast(`Quality: ${name}`);
    if (pauser.qLabel) pauser.qLabel();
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
const stickSmooth = { x: 0, y: 0 };
function readInput(dt) {
  let turn = (keys['a'] || keys['arrowleft'] ? 1 : 0) - (keys['d'] || keys['arrowright'] ? 1 : 0);
  let f = (keys['w'] || keys['arrowup'] ? 1 : 0) - (keys['s'] || keys['arrowdown'] ? 1 : 0);
  if (touch) {
    // thumbstick: sideways turns, up/down walks. Eased a little so a twitchy thumb doesn't jerk the view.
    const ease = Math.min(1, dt * 16);
    stickSmooth.x += (touch.x - stickSmooth.x) * ease;
    stickSmooth.y += (touch.y - stickSmooth.y) * ease;
    if (touch.stickId === null) { stickSmooth.x = 0; stickSmooth.y = 0; }   // letting go stops at once
    turn = Math.max(-1, Math.min(1, turn - stickSmooth.x));
    f = Math.max(-1, Math.min(1, f - stickSmooth.y));
    if (touch.takeJump()) jumpBuffer = JUMP_BUFFER;
  }
  if (state.mods.freeze) { turn = 0; f = 0; jumpBuffer = 0; }   // a freeze: nothing moves until it thaws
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
  if (e.pointerType !== 'touch') return;
  if (e.isPrimary) pinch.pointers.clear();      // first finger down: nothing else can still be touching
  // the thumbstick and the buttons have their own fingers; a pinch is two fingers anywhere else
  if (e.target.closest('.stick-zone, .jump-btn, button, iframe, #laws-drawer, #pause')) return;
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
document.addEventListener('visibilitychange', () => {   // fingers lifted while the page was hidden never report back
  if (!document.hidden) return;
  pinch.pointers.clear();
  pinch.on = false;
  if (touch) touch.pinching = false;
});

// + / − buttons
const zoomBox = document.createElement('div');
zoomBox.id = 'zoom';
zoomBox.innerHTML = '<button id="zoom-in" aria-label="Zoom in">+</button><button id="zoom-out" aria-label="Zoom out">−</button>';
view.appendChild(zoomBox);
document.getElementById('zoom-in').addEventListener('click', () => setZoom(cam.dist / 1.25));
document.getElementById('zoom-out').addEventListener('click', () => setZoom(cam.dist * 1.25));


// ---------------------------------------------------------------- your points (player mode)
// top right, beside the Pause and Laws chips; it pops when the number changes and says by how much
let shownPoints = null;
function showPoints(points) {
  const chip = document.getElementById('pts-chip');
  if (!chip || typeof points !== 'number') return;
  chip.classList.remove('hidden');
  document.getElementById('pts-num').textContent = points;
  document.getElementById('pts-word').textContent = points === 1 ? 'point' : 'points';
  document.getElementById('pause-points').textContent =
    `${points} ${points === 1 ? 'point' : 'points'}`;
  if (shownPoints !== null && points !== shownPoints) {
    const diff = points - shownPoints;
    const delta = document.getElementById('pts-delta');
    delta.textContent = ` ${diff > 0 ? '+' : '−'}${Math.abs(diff)}`;
    chip.classList.remove('up', 'down');
    void chip.offsetWidth;                // restart the pop
    chip.classList.add(diff > 0 ? 'up' : 'down');
    if (diff > 0) sound.coin(); else sound.spend();
    clearTimeout(showPoints.t);
    showPoints.t = setTimeout(() => { chip.classList.remove('up', 'down'); delta.textContent = ''; }, 2400);
  }
  shownPoints = points;
}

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
      <div id="pts-chip" class="run-chip hidden" role="status" aria-live="polite">
        <b id="pts-num">0</b> <span id="pts-word">points</span><span id="pts-delta"></span>
      </div>
      <div id="pause" class="hidden">
        <p class="pause-title">Paused</p>
        <p id="pause-points" class="pause-points"></p>
        <div id="pause-room-on" class="pause-room" hidden>
          <p class="pause-points">Private game. Send your friends this link:</p>
          <input id="pause-room-url" readonly aria-label="Link to this private game" />
          <div class="pause-row">
            <button id="pause-room-copy" class="pause-alt">Copy link</button>
            <button id="pause-room-share" class="pause-alt" hidden>Share</button>
          </div>
        </div>
        <button id="pause-resume" class="pause-main">Resume</button>
        <button id="pause-laws" class="pause-alt">Laws</button>
        <button id="pause-room-new" class="pause-alt" hidden>Play with friends privately</button>
        <button id="pause-room-leave" class="pause-link" hidden>Leave, back to the public game</button>
        <div class="pause-row">
          <button id="pause-sound" class="pause-alt"></button>
          <button id="pause-quality" class="pause-alt"></button>
        </div>
        <p class="pause-keys">P or Esc resumes, L opens the laws, M mutes, Q changes quality</p>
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
    // private games, from the pause screen
    const roomUrl = () => `${location.origin}/join?room=${state.me.room}`;
    document.getElementById('pause-room-new').onclick = async (e) => {
      e.target.disabled = true;
      try { sessionStorage.setItem('laws-room-new', '1'); } catch (err) { /* private mode */ }
      const res = await link.post('/api/room/new', {});    // the run reloads into it when the server says so
      if (!res || !res.room) { e.target.disabled = false; showToast("Couldn't start a private game. Try again."); }
    };
    document.getElementById('pause-room-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(roomUrl()); } catch (err) {
        const box = document.getElementById('pause-room-url');
        box.select();
        document.execCommand('copy');
      }
      const btn = document.getElementById('pause-room-copy');
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = 'Copy link'; }, 1800);
    };
    document.getElementById('pause-room-share').onclick = () => {
      navigator.share({ title: 'Laws', text: 'Play Laws with me. Our private game:', url: roomUrl() }).catch(() => {});
    };
    document.getElementById('pause-room-leave').onclick = () => {
      if (confirm('Leave this private game? Your points here stay behind, and it ends once everyone has left.')) {
        link.post('/api/room/leave', {});
      }
    };
    document.getElementById('pause-room-url').addEventListener('focus', (e) => e.target.select());
    const soundBtn = document.getElementById('pause-sound');
    const label = () => { soundBtn.textContent = isMuted() ? 'Sound: off' : 'Sound: on'; };
    soundBtn.onclick = () => toggleMute();
    onMuteChange(label);
    label();
    // graphics quality: Auto picks for this device; tapping steps through Low, Medium and High
    const qBtn = document.getElementById('pause-quality');
    const qLabel = () => {
      const name = World.QUALITY_NAMES[world.quality];
      qBtn.textContent = perf.auto ? `Quality: auto (${name.toLowerCase()})` : `Quality: ${name.toLowerCase()}`;
    };
    qBtn.onclick = () => {
      chooseQuality(perf.auto ? 0 : world.quality === 2 ? 'auto' : world.quality + 1);
      qLabel();
    };
    this.qLabel = qLabel;
    qLabel();
    document.getElementById('laws-close').onclick = () => this.closeLaws();
    window.addEventListener('message', (e) => {
      if (e.origin === location.origin && e.data && e.data.type === 'laws:close') this.closeLaws();
    });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.pause(); });
  },
  // what the pause screen offers: start a private game, or the link to the one you're in
  showRoom(me) {
    if (!document.getElementById('pause-room-new')) return;
    const inRoom = !!me.room;
    document.getElementById('pause-room-new').hidden = inRoom;
    document.getElementById('pause-room-leave').hidden = !inRoom;
    document.getElementById('pause-room-on').hidden = !inRoom;
    if (inRoom) {
      document.getElementById('pause-room-url').value = `${location.origin}/join?room=${me.room}`;
      document.getElementById('pause-room-share').hidden = !navigator.share;
    }
    // just started one from the run: open the pause screen with the link ready to send
    let fresh = null;
    try { fresh = sessionStorage.getItem('laws-room-new'); if (fresh) sessionStorage.removeItem('laws-room-new'); } catch (e) { /* private mode */ }
    if (fresh && inRoom) {
      this.closeLaws();
      this.pause();
    }
  },
  pause() {
    state.paused = true;
    for (const k in keys) keys[k] = false;
    if (touch) touch.reset();
    if (!this.drawerOpen) document.getElementById('pause').classList.remove('hidden');
    sound.hush(true);
  },
  resume() {
    state.paused = false;
    sound.hush(false);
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
    // a law that just started working on you for a few seconds ("stand on blue to fly"): say so,
    // since low gravity or more speed can't be seen until you move
    if (a.type === 'fired' && a.rule.do.freeze) {
      showToast(`Frozen for ${a.rule.for} s (Rule ${a.rule.id})`);
      sound.freeze();
    } else if (a.type === 'fired' && ['standstill', 'touch'].includes(a.rule.trig.type) && a.rule.for !== 'permanent'
        && Object.keys(a.rule.do).some((k) => ['gravity', 'speed', 'jump', 'size', 'reverse', 'dark', 'fog', 'invert', 'wind'].includes(k))) {
      showToast(`Rule ${a.rule.id} for ${a.rule.for} s: ${a.rule.text}`);
      sound.ward();
    }
    if ((a.type === 'kill' || a.type === 'restart') && state.mods.ward) {
      wardHeld(`Rule ${a.rule.id} can't touch you`);
      continue;
    }
    if (a.type === 'ward-up') { showToast(`Rule ${a.rule.id}: warded for ${a.rule.for} s`); sound.ward(); }
    if (a.type === 'banish') {
      const n = enemies.banishAll();
      if (n) { showToast(`Rule ${a.rule.id} banishes ${n === 1 ? 'the spirit' : `${n} spirits`}`); sound.banish(); }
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
        sound.spirit();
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
    showOverlay('ROUND OVER', `${COARSE ? 'Tap' : 'Enter'} to go again`);
    return;
  }

  state.mods = engine.mods();
  state.clock += dt;
  updateDrift(state.level, state.mods, state.clock, dt, state.runner);
  const events = state.runner.update(dt, readInput(dt), state.mods);
  engine.ground = state.runner.groundColor();     // for laws about standing on a colour
  engine.groundAny = state.runner.groundColor(true);
  engine.zone = state.runner.groundZone();

  for (const ev of events) {
    world.onRunnerEvent(ev);     // squash, stretch
    if (ev.type === 'jump') { jumpBuffer = 0; sound.jump(); }
    if (ev.type === 'land') sound.land();
    if (ev.type === 'bounce') { jumpBuffer = 0; sound.bounce(ev.high); }
    if (ev.type === 'warded') wardHeld('the lava can\'t burn you');
    if (ev.type === 'die') {
      killRunner(null);
      return;
    }
    if (ev.type === 'exit') {
      state.phase = 'clear';
      sound.clear();
      if (HOST) {
        crowd.nextRound();
        showOverlay('STAGE CLEAR', `${COARSE ? 'Tap' : 'Enter'} for the next stage`);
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

  // lava rain
  for (const ev of rain.update(dt, state.runner, state.mods, state.level)) {
    if (ev.type === 'splash' && ev.near) sound.sizzle();
    if (ev.type === 'warded') wardHeld('the lava rain');
    if (ev.type === 'kill') {
      const rule = engine.rules.find((r) => r.id === ev.ruleId) || null;
      killRunner(rule ? `Rule ${rule.id}: ${rule.text}` : 'The lava rain took the runner', rule);
      return;
    }
  }

  // cursed spirits
  for (const ev of enemies.update(dt, state.runner, state.mods, state.level)) {
    if (ev.type === 'banish') {
      state.runner.vel[1] = 9;                     // bounce off its head
      world.onRunnerEvent({ type: 'jump' });
      showToast(`${spiritTitle(ev.enemy.type)} banished`);
      sound.banish();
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
  if (state.mods.ward) return `warded ${Math.ceil(engine.wardLeft())} s`;
  const waking = engine.wardWakingIn();
  return waking > 0 ? `ward in ${Math.ceil(waking)}` : '';
}

const ordinal = (n) => n + ({ 1: 'st', 2: 'nd', 3: 'rd' }[(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || 'th');
const deathsText = () => `${state.deaths} ${state.deaths === 1 ? 'death' : 'deaths'}`;
let lastStats = '';
function setStats(parts) {
  const list = parts.filter(Boolean);
  const key = list.join('|');
  if (key === lastStats) return;            // the HUD is redrawn every frame: only touch the page when it changes
  lastStats = key;
  hud.stats.replaceChildren(...list.map((t) => {
    const span = document.createElement('span');
    span.textContent = t;
    if (/^ward/.test(t)) span.className = 'ward';
    return span;
  }));
}

function updateHUD() {
  const zone = currentZone();
  if (HOST) {
    setStats([`${Math.ceil(state.timeLeft)} s left`, deathsText(), `${engine.rules.length} ${engine.rules.length === 1 ? 'law' : 'laws'}`]);
  } else {
    const rank = state.me && state.me.rank ? ordinal(state.me.rank) : null;
    setStats([rank, deathsText(), clock(state.runTime), wardHud()]);
  }
  hud.zone.textContent = zone ? `${zone.name} territory` : '';
  hud.zone.style.color = zone ? zone.color : '';
}

// stage clear / round over on the big screen page: Enter, or a tap
function continueAfterOverlay() {
  if (state.phase === 'playing') return;
  loadStage(state.phase === 'clear' ? state.stageIndex + 1 : state.stageIndex);
}
if (HOST) hud.overlay.addEventListener('click', continueAfterOverlay);

// ---------------------------------------------------------------- sizing & loop
function resize() {
  if (!HOST) {                       // phones: the whole screen
    world.resize(window.innerWidth, window.innerHeight);
    return;
  }
  if (document.body.classList.contains('fullview')) {
    view.style.height = '';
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
// ceiling: the highest quality this device has handled; a step down after a step up lowers it for good
const perf = { auto: true, frames: 0, time: 0, warmup: 2.5, slow: 0, ceiling: 2, worst: 0 };
function watchPerformance(dt) {
  if (!perf.auto || document.hidden) return;
  if (perf.warmup > 0) {                 // the first seconds are slow while shaders compile: ignore them
    perf.warmup -= dt;
    return;
  }
  perf.frames++;
  perf.time += dt;
  perf.worst = Math.max(perf.worst, dt);
  if (perf.time < 2) return;
  const fps = perf.frames / perf.time;
  // Many iPhones (Low Power Mode, some browsers) run every page at a steady 30 frames a second.
  // That's a ceiling, not the phone struggling: steady 30 counts as smooth, and only below that is slow.
  const capped30 = fps > 27 && fps < 33 && perf.worst < 0.05;
  const smooth = fps > 55 || capped30;
  const slow = capped30 ? false : fps < (perf.cap30 ? 24 : 40);
  if (capped30) perf.cap30 = true;
  perf.frames = 0;
  perf.time = 0;
  perf.worst = 0;
  perf.slow = slow ? perf.slow + 1 : 0;
  if (perf.slow >= 2 && world.quality > 0) {          // slow twice in a row: step down, and stay below
    perf.slow = 0;
    perf.ceiling = world.quality - 1;
    showToast(`Quality: ${world.setQuality(world.quality - 1)} (change it on the pause screen)`);
  } else if (smooth && world.quality < perf.ceiling) {
    // smooth with room to spare: climb one step and watch again, up to High on phones that can take it
    showToast(`Quality: ${world.setQuality(world.quality + 1)}`);
    perf.warmup = 1;                                   // new shaders compile after a change: don't count that
  }
  if (pauser.qLabel) pauser.qLabel();
}

// a quality picked by hand is remembered on this device; 'auto' hands it back to the frame-rate watcher
const QUALITY_KEY = 'laws-quality';
function savedQuality() {
  try { return localStorage.getItem(QUALITY_KEY); } catch (e) { return null; }
}
function chooseQuality(choice) {
  try { localStorage.setItem(QUALITY_KEY, String(choice)); } catch (e) { /* private mode */ }
  if (choice === 'auto') {
    Object.assign(perf, { auto: true, frames: 0, time: 0, warmup: 1, slow: 0, ceiling: 2, worst: 0, cap30: false });
    return 'Auto';
  }
  perf.auto = false;
  return world.setQuality(choice);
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
  // frozen: the runner glows icy blue until it thaws
  if (world.hero && world.hero.cloth && world.hero.cloth.emissive) {
    world.hero.cloth.emissive.setHex(state.mods.freeze ? 0x5aaee6 : 0x000000);
  }
  if (ghosts) {
    ghosts.update(dt);
    // tell the others where you are, about 2.5 times a second
    frame.posT = (frame.posT || 0) + dt;
    if (link && state.phase === 'playing' && !state.paused && frame.posT > 0.4) {
      frame.posT = 0;
      link.reportPos(state.stageIndex + 1, state.runner.pos, state.runner.heading);
    }
  }
  updateCamera(dt);
  updateHUD();
  world.render();
  requestAnimationFrame(frame);
}

async function start() {
  fullview.setup();
  loadStage(0);
  resize();
  cam.target.set(...state.runner.pos);
  if (!HOST) {
    const picked = savedQuality();
    if (['0', '1', '2'].includes(picked)) {   // chosen by hand before on this device
      world.setQuality(Number(picked));
      perf.auto = false;
    } else {
      world.setQuality(0);           // phones start light; automatic quality raises it if there's room
    }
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
