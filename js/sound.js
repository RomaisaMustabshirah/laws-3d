// sound.js — every sound in Laws, made on the spot with Web Audio. No audio files.
//
// Browsers only allow sound after the player touches or clicks something, so nothing plays until then.
// M (or the ♪ button) mutes; the choice is remembered on this device.

let ctx = null;
let master = null;
let drone = null;
let muted = false;
try { muted = localStorage.getItem('laws-sound') === 'off'; } catch (e) { /* private mode */ }

const listeners = new Set();

function start() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume();
    return;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.8;
  // a gentle limiter so stacked sounds never clip
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.ratio.value = 4;
  master.connect(comp).connect(ctx.destination);
  startDrone();
}
for (const ev of ['pointerdown', 'keydown', 'touchstart']) {
  window.addEventListener(ev, start, { capture: true, passive: true });
}

export function isMuted() { return muted; }
export function onMuteChange(fn) { listeners.add(fn); }
export function toggleMute() {
  muted = !muted;
  try { localStorage.setItem('laws-sound', muted ? 'off' : 'on'); } catch (e) { /* private mode */ }
  if (ctx) master.gain.setTargetAtTime(muted ? 0 : 0.8, ctx.currentTime, 0.05);
  for (const fn of listeners) fn(muted);
  return muted;
}

// ---------------------------------------------------------------- building blocks
const ready = () => ctx && !muted && ctx.state === 'running';

// a tone that swells in and dies away
function tone(freq, { type = 'sine', at = 0, attack = 0.005, decay = 0.3, gain = 0.2, slideTo = null, detune = 0 } = {}) {
  const t = ctx.currentTime + at;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  o.detune.value = detune;
  if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + decay);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + attack + decay + 0.05);
}

let noiseBuf = null;
function noise({ at = 0, decay = 0.2, gain = 0.15, filter = 'bandpass', freq = 1200, q = 1, sweepTo = null } = {}) {
  if (!noiseBuf) {
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = ctx.currentTime + at;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const f = ctx.createBiquadFilter();
  f.type = filter;
  f.frequency.setValueAtTime(freq, t);
  if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + decay);
  f.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random() * 0.5);
  src.stop(t + decay + 0.05);
}

// a struck bell or gong: a few inharmonic partials, each fading at its own pace
function bell(freq, { at = 0, gain = 0.12, length = 1.6, partials = [1, 2.01, 2.76, 4.07] } = {}) {
  partials.forEach((p, i) => tone(freq * p, { at, attack: 0.004, decay: length / (1 + i * 0.6), gain: gain / (1 + i * 0.9) }));
}

// ---------------------------------------------------------------- the low hum of the abyss
function startDrone() {
  const g = ctx.createGain();
  g.gain.value = 0;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = 220;
  [55, 55.4, 82.4].forEach((f) => {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    o.connect(lp);
    o.start();
  });
  // a slow breath in the filter, so it never sounds like a machine
  const lfo = ctx.createOscillator();
  const lfoGain = ctx.createGain();
  lfo.frequency.value = 0.07;
  lfoGain.gain.value = 90;
  lfo.connect(lfoGain).connect(lp.frequency);
  lfo.start();
  lp.connect(g).connect(master);
  g.gain.setTargetAtTime(0.035, ctx.currentTime, 3);
  drone = g;
}

// ---------------------------------------------------------------- what the game plays
export const sound = {
  jump() {
    if (!ready()) return;
    noise({ decay: 0.16, gain: 0.07, freq: 500, sweepTo: 2200, q: 2 });
  },
  land() {
    if (!ready()) return;
    tone(95, { decay: 0.12, gain: 0.22, slideTo: 50 });
    noise({ decay: 0.06, gain: 0.05, filter: 'lowpass', freq: 900 });
  },
  bounce(high) {
    if (!ready()) return;
    // a taut drum skin: low thump that springs upward
    tone(high ? 130 : 110, { type: 'triangle', decay: 0.22, gain: 0.16, slideTo: high ? 420 : 300 });
    noise({ decay: 0.05, gain: 0.04, filter: 'lowpass', freq: 700 });
  },
  death() {
    if (!ready()) return;
    // a taiko hit and a falling breath
    tone(70, { decay: 0.6, gain: 0.45, slideTo: 38 });
    noise({ decay: 0.5, gain: 0.12, filter: 'lowpass', freq: 1800, sweepTo: 120 });
    tone(196, { type: 'triangle', at: 0.05, decay: 0.7, gain: 0.06, slideTo: 98 });
  },
  clear() {
    if (!ready()) return;
    // three rising notes of a pentatonic bell
    bell(523.25, { gain: 0.09, length: 1.2 });
    bell(659.25, { at: 0.12, gain: 0.09, length: 1.2 });
    bell(783.99, { at: 0.24, gain: 0.1, length: 1.8 });
  },
  law() {
    if (!ready() || ctx.currentTime - (sound.lawAt || -9) < 1.5) return;
    sound.lawAt = ctx.currentTime;
    // a law is written: a deep temple gong
    bell(98, { gain: 0.26, length: 3.2, partials: [1, 1.48, 2.0, 2.97, 4.2] });
    noise({ decay: 0.25, gain: 0.05, filter: 'lowpass', freq: 600 });
  },
  lifted() {
    if (!ready() || ctx.currentTime - (sound.liftAt || -9) < 1) return;
    sound.liftAt = ctx.currentTime;
    // a law is gone: a soft falling chime
    bell(880, { gain: 0.05, length: 0.9 });
    bell(659.25, { at: 0.14, gain: 0.05, length: 1.1 });
  },
  coin() {
    if (!ready()) return;
    tone(1318.5, { decay: 0.12, gain: 0.07 });
    tone(1975.5, { at: 0.06, decay: 0.25, gain: 0.06 });
  },
  spend() {
    if (!ready()) return;
    tone(330, { type: 'triangle', decay: 0.18, gain: 0.08, slideTo: 247 });
  },
  ward() {
    if (!ready()) return;
    [784, 988, 1175].forEach((f, i) => tone(f, { at: i * 0.04, attack: 0.08, decay: 0.9, gain: 0.035, detune: i * 4 }));
  },
  spirit() {
    if (!ready()) return;
    tone(46, { type: 'sawtooth', attack: 0.15, decay: 0.9, gain: 0.08, slideTo: 41 });
    noise({ attack: 0.1, decay: 0.8, gain: 0.05, freq: 300, q: 6, sweepTo: 180 });
  },
  banish() {
    if (!ready()) return;
    noise({ decay: 0.35, gain: 0.08, freq: 3000, sweepTo: 600, q: 3 });
    bell(1046.5, { at: 0.05, gain: 0.05, length: 0.6 });
  },
  sizzle() {
    if (!ready()) return;
    noise({ decay: 0.22, gain: 0.06, freq: 4200, q: 1.5, sweepTo: 1800 });
    tone(150, { decay: 0.12, gain: 0.05, slideTo: 80 });
  },
  freeze() {
    if (!ready()) return;
    // a cold glassy crack
    [1568, 2093, 2637].forEach((f, i) => tone(f, { at: i * 0.03, decay: 0.5, gain: 0.03 }));
    noise({ decay: 0.18, gain: 0.05, freq: 6000, q: 3 });
  },
  // a quieter world while the game is paused
  hush(on) {
    if (!ctx || !drone) return;
    drone.gain.setTargetAtTime(on ? 0.012 : 0.035, ctx.currentTime, 0.4);
  },
};
