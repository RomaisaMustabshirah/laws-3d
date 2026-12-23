// rules.js — the rule engine.
//
// Every rule follows one grammar:
//   { "text": "...", "when": <trigger>, "target": <target>, "do": { <effects> }, "for": "permanent" | seconds }
//
// Triggers:  always | jump | land | standstill:<sec> | touch:<color> | every:<sec>
// Who:       all (default) | leader | colony:<0|1|2> | others   (others = everyone but the law's author)
// More effects: rain: <color>  lava falls on that colour's islands (see rain.js)
//               freeze         the runner can't move or jump (0.5–5 seconds, never "always")
// While:     on:<color>   only while the runner stands on that colour (safe ground never counts):
//            zone:<0|1|2> only while the runner is in that colony's territory (can't kill or send home)
//            "jumping while on red", "standing on blue for 2 seconds", "while on green, speed doubles"
// Targets:   runner | tiles | world          (informational for now; effects define what they touch)
// Effects:   gravity, speed, jump, size      → multipliers (gravity can be negative = flipped)
//            wind                            → push along +x (negative = the other way), adds up
//            reverse, dark, fog, invert      → true   (reverse = left and right swap when turning;
//                                                        invert = the camera turns upside down)
//            kill, restart                   → true   (restart = sent back to the start, no death)
//            spawn: wraith | spitter | sentinel  → summons a cursed spirit (see enemies.js)
//                   with "always" it haunts every life; triggered, each firing summons one more,
//                   and a number in "for" is how many seconds it lasts
//            becomes: { <color>: <behaviour> }  e.g. { "red": "lava" }
//                     behaviours: solid | lava | bouncy | ice | ghost | drift
//
// Blessings (good laws that work against deadly ones):
//            ward                            → true   while it lasts, no law can kill the runner or send it
//                                                     home: lava doesn't burn, spirits that touch it are burnt
//                                                     away. Falling and the course's own spikes still kill.
//                                                     A ward needs no trigger: while the law stands, every stage
//                                                     gives each runner one ward, waking WARD_DELAY seconds after
//                                                     the stage starts and lasting 1–8 seconds ("for").
//            banish                          → true   every cursed spirit on the course vanishes at once.
//                                                     Not "always"; on a timer, at most every 10 seconds.
//
// Contradictions: when two permanent rules give the same color different behaviours,
// the newer law overrules the older one. overruled() reports which.
//
// validateRule() is the safety gate. Later, the Arbiter (LLM) will only ever produce JSON
// that must pass through here — the game never runs code it didn't write itself.

import { COLORS, BEHAVIOURS } from './level.js';
import { PHYS } from './runner.js';

// A law can be repealed only after it has stood this long — no adding one and pulling it straight back.
export const LAW_LOCK_SECONDS = 90;

// Laws that kill or send the runner home can't fire on something the runner can't avoid.
const UNAVOIDABLE = ['always', 'every', 'land', 'jump'];

const MULT_KEYS = ['gravity', 'speed', 'jump', 'size'];
const FLAG_KEYS = ['reverse', 'dark', 'fog', 'invert', 'kill', 'restart', 'ward', 'banish', 'freeze'];
const FREEZE_MAX = 5;          // seconds a freeze can last
const FREEZE_GAP = 3;          // seconds free between freezes on a timer
const INSTANT_KEYS = ['kill', 'restart', 'spawn', 'banish'];   // happen once when fired, never stack
const WARD_MAX = 8;            // seconds a ward can last
export const WARD_DELAY = 2.5; // seconds after a stage starts (or the law arrives) before the ward wakes
const BANISH_EVERY_MIN = 10;

// A blessing helps every runner: a ward, a banishing, or turning a color back into plain ground.
export function isBlessing(rule) {
  const d = rule.do || {};
  if (d.ward || d.banish) return true;
  const becomes = d.becomes ? Object.values(d.becomes) : [];
  return becomes.length > 0 && becomes.every((b) => b === 'solid') && !d.kill && !d.restart && !d.spawn;
}
// Cursed spirits, ranked by grade: 1 is the most dangerous.
export const SPIRITS = {
  wraith: { name: 'Wraith', grade: 1, about: 'hunts the runner through the air' },
  spitter: { name: 'Spitter', grade: 2, about: 'a floating eye that spits cursed orbs' },
  sentinel: { name: 'Sentinel', grade: 3, about: 'a stone guardian that patrols an island — stomp it' },
};
export const ENEMY_TYPES = Object.keys(SPIRITS);
export function spiritTitle(type) {
  const s = SPIRITS[type];
  return s ? `Grade ${s.grade} ${s.name}` : type;
}
const TARGETS = ['runner', 'tiles', 'world'];
const WHO_RE = /^(all|leader|others|colony:[012])$/;
const WHILE_RE = new RegExp('^(on:(' + COLORS.join('|') + ')|zone:[012])$');

// Final limits after all rules stack, so the game always stays playable-ish.
export const LIMITS = {
  gravity: [0.2, 3],   // absolute value; sign is kept
  speed: [0.25, 3],
  jump: [0.3, 2.5],
  size: [0.35, 2.5],
  wind: [-4, 4],
};

const TRIGGER_RE = new RegExp(
  '^(always|jump|land|standstill:\\d+(\\.\\d+)?|every:\\d+(\\.\\d+)?|touch:(' + COLORS.join('|') + '))$'
);

export function defaultMods() {
  return {
    gravity: 1, speed: 1, jump: 1, size: 1, wind: 0,
    reverse: false, dark: false, fog: false, invert: false,
    ward: false,
    freeze: false,
    rain: {},                 // color → id of the law making it rain lava there
    colorBehaviour: {},
    touchCursed: [],
    sealed: [],               // colors whose seal stones are out (solid and shown)          // colors a "touching it kills / sends you home" law has cursed
  };
}

export function parseTrigger(when) {
  const [type, arg] = when.split(':');
  if (type === 'standstill' || type === 'every') return { type, arg: Number(arg) };
  if (type === 'touch') return { type, arg };
  return { type, arg: null };
}

export function validateRule(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['Rule must be a JSON object.'] };
  }

  const text = String(raw.text || '').trim().slice(0, 140) || 'An unnamed rule.';
  const when = String(raw.when || 'always').trim();
  if (!TRIGGER_RE.test(when)) errors.push(`Unknown trigger "${when}".`);

  const trig = TRIGGER_RE.test(when) ? parseTrigger(when) : null;
  if (trig && trig.type === 'every' && (trig.arg < 2 || trig.arg > 120)) errors.push('every:<sec> must be 2–120.');
  if (trig && trig.type === 'standstill' && (trig.arg < 0.5 || trig.arg > 30)) errors.push('standstill:<sec> must be 0.5–30.');

  const target = TARGETS.includes(raw.target) ? raw.target : 'runner';
  const who = raw.who === undefined || raw.who === null || raw.who === '' ? 'all' : String(raw.who).trim();
  if (!WHO_RE.test(who)) errors.push(`Unknown "who": "${who}". Use all, leader, others or colony:0–2.`);
  const whileOn = raw.while ? String(raw.while).trim() : null;
  if (whileOn && !WHILE_RE.test(whileOn)) errors.push(`Unknown "while": "${whileOn}". Use on:<color>.`);

  const d = raw.do;
  const clean = {};
  if (!d || typeof d !== 'object' || Array.isArray(d)) {
    errors.push('"do" must be an object of effects.');
  } else {
    for (const [k, v] of Object.entries(d)) {
      if (MULT_KEYS.includes(k)) {
        let n = Number(v);
        if (!Number.isFinite(n)) { errors.push(`"${k}" must be a number.`); continue; }
        if (k === 'gravity') {
          n = Math.max(-3, Math.min(3, n));
          if (Math.abs(n) < 0.2) n = n < 0 ? -0.2 : 0.2;
        } else {
          n = Math.max(0.25, Math.min(4, n));
        }
        clean[k] = n;
      } else if (k === 'wind') {
        const n = Number(v);
        if (!Number.isFinite(n)) { errors.push('"wind" must be a number.'); continue; }
        clean.wind = Math.max(-3, Math.min(3, n));
      } else if (FLAG_KEYS.includes(k)) {
        if (v) clean[k] = true;
      } else if (k === 'rain') {
        const c = v === 'grey' ? 'gray' : v;
        if (!COLORS.includes(c)) errors.push(`Lava can rain on ${COLORS.join(', ')}, not "${v}".`);
        else clean.rain = c;
      } else if (k === 'spawn') {
        if (!ENEMY_TYPES.includes(v)) errors.push(`Unknown spirit "${v}". Try ${ENEMY_TYPES.join(', ')}.`);
        else clean.spawn = v;
      } else if (k === 'becomes') {
        if (!v || typeof v !== 'object') { errors.push('"becomes" must be { color: behaviour }.'); continue; }
        const map = {};
        for (const [color, beh] of Object.entries(v)) {
          if (!COLORS.includes(color)) errors.push(`Unknown color "${color}".`);
          else if (!BEHAVIOURS.includes(beh)) errors.push(`Unknown behaviour "${beh}".`);
          else map[color] = beh;
        }
        if (Object.keys(map).length) clean.becomes = map;
      } else {
        errors.push(`Unknown effect "${k}".`);
      }
    }
    if (Object.keys(clean).length === 0) errors.push('Rule has no valid effects.');
  }

  let duration = raw.for === undefined ? 'permanent' : raw.for;
  if (duration !== 'permanent') {
    duration = Number(duration);
    if (!Number.isFinite(duration) || duration < 0.5 || duration > 30) {
      errors.push('"for" must be "permanent" or 0.5–30 seconds.');
    }
  }
  // a ward always comes at the start of a stage, whatever trigger was asked for, and lasts a few seconds
  const ward = !!(clean.ward && !clean.kill && !clean.restart && !clean.spawn);
  let wardWhen = when;
  if (ward) {
    wardWhen = 'always';
    if (duration === 'permanent' || duration > WARD_MAX) {
      if (raw.for !== undefined && raw.for !== 'permanent' && Number.isFinite(Number(raw.for))) {
        errors.push(`A ward lasts 1–${WARD_MAX} seconds.`);
      } else {
        duration = 5;                    // no length given: five seconds of grace
      }
    }
  } else if (trig && trig.type === 'always') {
    duration = 'permanent';
  }

  // The Arbiter's core law: a rule may not simply end the game.
  // The Arbiter's core law: a rule may not simply end the game. Death has to be avoidable.
  // gravity flipped for good leaves every island out of reach above you
  if (trig && trig.type === 'always' && clean.gravity < 0) {
    errors.push('Rejected: gravity flipped forever would leave every island out of reach. Give it a time limit or a trigger.');
  }
  // blessings: strong, so they come and go
  if (clean.ward || clean.banish) {
    if (clean.kill || clean.restart || clean.spawn) errors.push('A blessing can\'t also curse: keep wards and banishings in a law of their own.');
    if (clean.banish && trig && trig.type === 'always') {
      errors.push('Rejected: banishing spirits forever would cancel every summoning. Put it on a timer or a trigger.');
    }
  }
  if (clean.banish && trig && (trig.type === 'jump' || trig.type === 'land')) {
    errors.push('Rejected: banishing on every jump or landing would leave no spirit standing. Use a timer, standing still, or touching a color.');
  }
  if (clean.banish && trig && trig.type === 'every' && trig.arg < BANISH_EVERY_MIN) {
    errors.push(`Banishing on a timer can come at most every ${BANISH_EVERY_MIN} seconds.`);
  }
  // freezing: short, and never for good
  if (clean.freeze) {
    if (trig && trig.type === 'always') errors.push('Freezing needs a when, like "every 20 seconds" or "when you land", or nobody could ever move.');
    else if (duration === 'permanent' || duration > FREEZE_MAX) errors.push(`A freeze lasts at most ${FREEZE_MAX} seconds: add "for 3 seconds".`);
    else if (trig && trig.type === 'every' && trig.arg < duration + FREEZE_GAP) {
      errors.push(`A freeze every ${trig.arg} seconds for ${duration} would leave no time to move. Space them at least ${duration + FREEZE_GAP} seconds apart.`);
    }
    if (clean.ward || clean.banish) errors.push('A blessing can\'t also freeze. Keep them in separate laws.');
  }
  // a territory is a third of the course and you have to cross it: no killing or sending home there
  if (whileOn && whileOn.startsWith('zone:') && (clean.kill || clean.restart || clean.spawn)) {
    errors.push('A territory law can\'t kill, send home or summon: everyone has to cross every territory. Try freezing or slowing instead.');
  }
  if (whileOn && trig && trig.type === 'touch') errors.push('A law can\'t need both touching one colour and standing on one. Keep one of them.');
  if (whileOn && clean.ward) errors.push('A ward comes at the start of every stage: it can\'t depend on where you stand.');
  if (whileOn && trig && trig.type === 'always' && (clean.spawn || clean.banish)) {
    errors.push('Summoning or banishing needs a trigger, like jumping or standing still, not just standing on a colour.');
  }
  // standing on a colour can always be avoided (safe ground never counts), so it makes any law escapable
  if (!whileOn && trig && UNAVOIDABLE.includes(trig.type) && (clean.kill || clean.restart)) {
    const what = clean.kill ? 'kills' : 'sends home';
    const when = { always: 'always', every: 'on a timer', land: 'on every landing', jump: 'on every jump' }[trig.type];
    errors.push(`Rejected: a law that ${what} the runner ${when} can't be escaped — it would end the game.`);
  }

  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [], rule: { text, when: wardWhen, target, do: clean, for: duration, who, while: whileOn } };
}

function applyEffect(m, d, n, timed = false, rule = null) {
  if (d.rain) m.rain[d.rain] = rule ? rule.id : true;
  if (d.freeze && timed) m.freeze = true;
  for (const k of MULT_KEYS) {
    if (d[k] !== undefined) m[k] *= Math.pow(d[k], n);
  }
  if (d.wind !== undefined) m.wind += d.wind * n;
  if (d.reverse && n % 2 === 1) m.reverse = !m.reverse;
  if (d.invert && n % 2 === 1) m.invert = !m.invert;
  if (d.dark) m.dark = true;
  if (d.ward && timed) m.ward = true;       // a ward protects only while its few seconds run
  if (d.fog) m.fog = true;
  if (d.becomes) Object.assign(m.colorBehaviour, d.becomes);
}

// The world must stay winnable, however the laws stack up: a runner always has to be able to
// jump one step up (islands climb up to 1.5) and clear the widest gap (2.7).
const MIN_JUMP_HEIGHT = 1.75;
const MIN_JUMP_REACH = 3.6;

function clampMods(m) {
  const sign = Math.sign(m.gravity) || 1;
  const g = Math.max(LIMITS.gravity[0], Math.min(LIMITS.gravity[1], Math.abs(m.gravity)));
  m.gravity = sign * g;
  for (const k of ['speed', 'jump', 'size', 'wind']) {
    m[k] = Math.max(LIMITS[k][0], Math.min(LIMITS[k][1], m[k]));
  }
  // jump height = v² / 2g — raise the jump just enough if heavy gravity and weak legs stack up
  const v = PHYS.jump * m.jump;
  const gAbs = PHYS.gravity * g;
  if ((v * v) / (2 * gAbs) < MIN_JUMP_HEIGHT) {
    m.jump = Math.sqrt(MIN_JUMP_HEIGHT * 2 * gAbs) / PHYS.jump;
  }
  // reach = run speed × time in the air
  const air = (2 * PHYS.jump * m.jump) / gAbs;
  if (PHYS.speed * m.speed * air < MIN_JUMP_REACH) {
    m.speed = Math.min(LIMITS.speed[1], MIN_JUMP_REACH / (PHYS.speed * air));
  }
  // wind slows a jump into it: keep it weak enough that you can still jump against it
  const needed = MIN_JUMP_REACH / air;                              // speed a jump needs
  const maxWind = Math.max(0, ((PHYS.speed * m.speed - needed) * PHYS.accelAir) / PHYS.wind);
  if (Math.abs(m.wind) > maxWind) m.wind = Math.sign(m.wind) * maxWind;
  return m;
}

export class RuleEngine {
  constructor() {
    this.rules = [];
    this.timed = [];
    this.wardUsed = new Set();   // ward laws already used up on this stage
    this.wardWaking = [];        // { rule, left }: wards waking up
    this.stageKey = null;
    this.clock = 0;
    this.nextId = 1;
    this.self = { rank: null, colony: null };   // who this screen's runner is: for laws aimed at someone
    this.ground = null;                          // the colour under the runner's feet (seal stones don't count)
    this.groundAny = null;                       // the same, with a seal stone counting as its island's colour
    this.zone = null;                            // the colony whose territory the runner is in
  }

  // does this law reach this screen's runner?
  applies(r) {
    if (r.who === 'leader') return this.self.rank === 1;
    if (r.who === 'others') return !r.mine;
    if (r.who && r.who.startsWith('colony:')) return this.self.colony === Number(r.who.slice(7));
    return true;
  }

  // is the runner standing where the law asks? A harmful law only counts the colour itself (a seal stone
  // is always a way out); a helpful one counts the whole island, seal stone included.
  standsOn(r, color = this.ground, colorAny = this.groundAny, zone = this.zone) {
    if (!r.while) return true;
    if (r.while.startsWith('zone:')) return zone === Number(r.while.slice(5));
    const harmful = r.do.kill || r.do.restart || r.do.spawn;
    return (harmful ? color : colorAny) === r.while.slice(3);
  }

  // author: { pid, name, colony } for laws proposed from a phone; null for the manual Arbiter
  // id: phones pass the big screen's id so the numbers match everywhere; otherwise the next number
  add(raw, author = null, id = null) {
    const v = validateRule(raw);
    if (!v.ok) return v;
    const ruleId = id ?? this.nextId;
    this.nextId = Math.max(this.nextId, ruleId + 1);
    const rule = {
      ...v.rule,
      author,
      id: ruleId,
      addedAt: Date.now(),
      trig: parseTrigger(v.rule.when),
      stack: 0,
      fired: false,
      nextAt: null,
    };
    if (rule.trig.type === 'every') rule.nextAt = this.clock + rule.trig.arg;
    this.rules.push(rule);
    if (rule.do.ward) this.startWards();     // a new ward law: this stage's ward wakes shortly
    return { ok: true, errors: [], rule };
  }

  clear() {
    this.rules = [];
    this.timed = [];
    this.wardUsed.clear();
    this.wardWaking = [];
    this.nextId = 1;
  }

  // Repeal one law. Returns the removed rule, or null.
  remove(id) {
    const rule = this.rules.find((r) => r.id === id);
    if (!rule) return null;
    this.rules = this.rules.filter((r) => r !== rule);
    this.timed = this.timed.filter((t) => t.rule !== rule);
    this.wardWaking = this.wardWaking.filter((w) => w.rule !== rule);
    return rule;
  }

  // Seconds until a law may be repealed (0 = it can be now).
  lockLeft(rule, now = Date.now()) {
    return Math.max(0, Math.ceil(LAW_LOCK_SECONDS - (now - rule.addedAt) / 1000));
  }

  // Called when the runner dies or a new round starts: rules stay, their effects on this life reset.
  resetLife() {
    this.wardWaking = [];
    this.timed = [];
    for (const r of this.rules) {
      r.stack = 0;
      r.fired = false;
    }
    // wards are once per stage: dying doesn't bring a ward back, even one that hadn't woken yet
  }

  // Every ward law not yet used on this stage starts waking up, and is spent for this stage.
  startWards() {
    for (const r of this.rules) {
      if (!r.do.ward || this.wardUsed.has(r.id) || !this.applies(r)) continue;
      this.wardUsed.add(r.id);
      this.wardWaking.push({ rule: r, left: WARD_DELAY });
    }
  }

  // A new stage: every ward can be used once more. Restarting the same stage doesn't count.
  newStage(key) {
    if (key === this.stageKey) return;
    this.stageKey = key;
    this.wardUsed.clear();
    this.wardWaking = [];
    this.timed = this.timed.filter((t) => !t.rule.do.ward);
  }

  fire(rule) {
    const actions = [{ type: 'fired', rule }];
    const lasting = Object.keys(rule.do).filter((k) => !INSTANT_KEYS.includes(k));
    if (lasting.length) {
      if (rule.for === 'permanent') rule.stack++;
      else this.timed.push({ rule, left: rule.for });
    }
    if (rule.do.spawn) actions.push({ type: 'spawn', rule, enemy: rule.do.spawn });
    if (rule.do.banish) actions.push({ type: 'banish', rule });
    if (rule.do.kill) actions.push({ type: 'kill', rule });
    else if (rule.do.restart) actions.push({ type: 'restart', rule });
    return actions;
  }

  // Feed runner events (jump, land, touch) into the rules.
  handle(event) {
    const actions = [];
    for (const r of this.rules) {
      if (r.trig.type !== event.type || !this.applies(r)) continue;
      if (r.trig.type === 'touch' && r.trig.arg !== event.color) continue;
      if (!this.standsOn(r, event.color, event.colorAny, event.zone)) continue;
      actions.push(...this.fire(r));
    }
    return actions;
  }

  // Time-based triggers: every:N and standstill:N.
  update(dt, runner) {
    this.clock += dt;
    const actions = [];

    for (const t of this.timed) t.left -= dt;
    this.timed = this.timed.filter((t) => t.left > 0);

    // wards waking up: protection starts once the delay runs out
    for (const w of this.wardWaking) {
      w.left -= dt;
      if (w.left <= 0) {
        this.timed.push({ rule: w.rule, left: w.rule.for });
        actions.push({ type: 'ward-up', rule: w.rule });
      }
    }
    this.wardWaking = this.wardWaking.filter((w) => w.left > 0);

    for (const r of this.rules) {
      const reaches = this.applies(r);
      if (r.trig.type === 'every') {
        while (this.clock >= r.nextAt) {
          if (reaches && this.standsOn(r)) actions.push(...this.fire(r));
          r.nextAt += r.trig.arg;
        }
      } else if (r.trig.type === 'always' && r.while && (r.do.kill || r.do.restart)) {
        // "standing on red kills": it strikes the moment you step onto the colour
        const on = reaches && this.standsOn(r);
        if (on && !r.wasOn) actions.push(...this.fire(r));
        r.wasOn = on;
      } else if (r.trig.type === 'standstill') {
        if (!reaches || !this.standsOn(r)) { r.fired = false; continue; }
        if (runner.stillTime >= r.trig.arg && !r.fired) {
          r.fired = true;
          actions.push(...this.fire(r));
        }
        if (runner.stillTime === 0) r.fired = false;
      }
    }
    return actions;
  }

  // Which rules have been overruled by a newer one?  Returns Map(ruleId → { by, color }).
  // Only permanent, always-on color laws can contradict: "red is lava" then "red is ice".
  overruled() {
    const owner = {};          // color → id of the newest rule that decides it
    const out = new Map();
    for (const r of this.rules) {
      // only laws for everyone, everywhere can contradict each other
      if (r.trig.type !== 'always' || !r.do.becomes || (r.who && r.who !== 'all') || r.while) continue;
      for (const color of Object.keys(r.do.becomes)) {
        if (owner[color] !== undefined) out.set(owner[color], { by: r.id, color });
        owner[color] = r.id;
      }
    }
    // a rule is only fully overruled if *every* color it set was taken over
    for (const [id, info] of [...out]) {
      const rule = this.rules[id - 1];
      const colors = Object.keys(rule.do.becomes);
      const stillOwns = colors.some((c) => owner[c] === id);
      if (stillOwns) out.delete(id);
      else info.colors = colors;
    }
    return out;
  }

  // Seconds until a ward wakes (0 = none waking).
  wardWakingIn() {
    return this.wardWaking.reduce((m, w) => (m === 0 ? w.left : Math.min(m, w.left)), 0);
  }

  // Seconds of ward left (0 = none).
  wardLeft() {
    return this.timed.filter((x) => x.rule.do.ward).reduce((m, x) => Math.max(m, x.left), 0);
  }

  // The ward law protecting the runner right now, if any (for crediting its author).
  activeWard() {
    const t = this.timed.find((x) => x.rule.do.ward);
    return t ? t.rule : null;
  }

  // The world's current physics, computed from every rule.
  mods() {
    const m = defaultMods();
    for (const r of this.rules) {
      if (!this.applies(r)) continue;
      if (r.trig.type === 'always') { if (this.standsOn(r)) applyEffect(m, r.do, 1, false, r); }
      else if (r.stack > 0) applyEffect(m, r.do, r.stack, false, r);
    }
    for (const t of this.timed) if (this.applies(t.rule)) applyEffect(m, t.rule.do, 1, true, t.rule);
    m.touchCursed = [...new Set(this.rules
      .filter((r) => r.trig.type === 'touch' && (r.do.kill || r.do.restart) && this.applies(r))
      .map((r) => r.trig.arg))];
    clampMods(m);
    // colours whose seal stones are needed right now: only then are the stones there to stand on
    const sealed = new Set([...m.touchCursed, ...Object.keys(m.rain)]);
    for (const [c, b] of Object.entries(m.colorBehaviour)) if (b === 'lava' || b === 'ghost') sealed.add(c);
    for (const r of this.rules) {
      if (r.while && r.while.startsWith('on:') && (r.do.kill || r.do.restart || r.do.spawn) && this.applies(r)) {
        sealed.add(r.while.slice(3));
      }
    }
    m.sealed = [...sealed];
    return m;
  }
}

export function summarize(rule) {
  const parts = [];
  for (const [k, v] of Object.entries(rule.do)) {
    if (k === 'becomes') {
      for (const [c, b] of Object.entries(v)) parts.push(`${c}→${b}`);
    } else if (k === 'wind') {
      parts.push(`wind ${v > 0 ? '+' : ''}${v}`);
    } else if (k === 'spawn') {
      parts.push(`summon ${spiritTitle(v)}`);
    } else if (k === 'rain') {
      parts.push(`lava rains on ${v}`);
    } else if (typeof v === 'number') {
      parts.push(`${k} ×${v}`);
    } else {
      parts.push(k);
    }
  }
  const dur = rule.for === 'permanent' ? 'permanent' : `${rule.for}s`;
  const who = rule.who && rule.who !== 'all' ? ` [${rule.who}]` : '';
  const on = rule.while ? ` while ${rule.while}` : '';
  return `${rule.when}${on} → ${parts.join(', ')} (${dur})${who}`;
}
