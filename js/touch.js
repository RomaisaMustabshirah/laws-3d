// touch.js — on-screen controls for phones.
//   left side of the screen: a thumbstick that appears where you touch (up = forward, sideways = turn)
//   right side: a jump button, with a bigger invisible area around it so it's easy to hit
//
// Phones sometimes lose the "finger lifted" event (a notification, switching apps, a finger sliding
// onto the laws page). The stick used to wait forever for that lost finger and stop responding, so now
// any fresh touch takes over, and everything lets go when the page is hidden or the screen turns.

const RADIUS = 60;        // how far the knob travels, in pixels
const DEAD = 0.12;        // ignore tiny movements so a resting thumb doesn't drift
const FOLLOW = 1.35;      // past this many radii, the stick slides along under your thumb

export class TouchControls {
  constructor(root) {
    this.x = 0;           // -1 (left) … 1 (right), after the dead zone and curve
    this.y = 0;           // -1 (forward) … 1 (back)
    this.jumpQueued = false;
    this.stickId = null;
    this.jumpId = null;
    this.origin = [0, 0];
    this.pinching = false;

    this.base = document.createElement('div');
    this.base.className = 'stick-base';
    this.knob = document.createElement('div');
    this.knob.className = 'stick-knob';
    this.base.appendChild(this.knob);

    this.jump = document.createElement('button');
    this.jump.className = 'jump-btn';
    this.jump.type = 'button';
    this.jump.textContent = 'JUMP';

    this.zone = document.createElement('div');
    this.zone.className = 'stick-zone';

    root.append(this.zone, this.base, this.jump);

    // the stick: the zone keeps hold of its finger (pointer capture), so moves and lifts still arrive
    // even if the thumb slides over the HUD or off the edge of the screen
    this.zone.addEventListener('pointerdown', (e) => this.start(e));
    this.zone.addEventListener('pointermove', (e) => this.move(e));
    this.zone.addEventListener('pointerup', (e) => this.end(e));
    this.zone.addEventListener('pointercancel', (e) => this.end(e));
    this.zone.addEventListener('lostpointercapture', (e) => this.end(e));

    // the jump button
    this.jump.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.jumpId = e.pointerId;
      try { this.jump.setPointerCapture(e.pointerId); } catch (err) { /* already gone */ }
      this.jumpQueued = true;
      this.jump.classList.add('down');
    });
    const up = (e) => {
      if (this.jumpId !== null && e.pointerId !== this.jumpId) return;
      this.jumpId = null;
      this.jump.classList.remove('down');
    };
    this.jump.addEventListener('pointerup', up);
    this.jump.addEventListener('pointercancel', up);
    this.jump.addEventListener('lostpointercapture', up);
    this.jump.addEventListener('contextmenu', (e) => e.preventDefault());   // long-press menu on Android

    // let go of everything when the phone does something else
    const letGo = () => this.reset();
    document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });
    window.addEventListener('blur', letGo);
    window.addEventListener('pagehide', letGo);
    window.addEventListener('orientationchange', letGo);
  }

  start(e) {
    if (this.pinching) return;
    e.preventDefault();
    // a new finger while we think another is still down: that one was lost, so this one takes over
    if (this.stickId !== null && this.stickId !== e.pointerId) this.release();
    this.stickId = e.pointerId;
    try { this.zone.setPointerCapture(e.pointerId); } catch (err) { /* already gone */ }
    this.origin = [e.clientX, e.clientY];
    this.place();
    this.base.classList.add('on');
    this.move(e);
  }

  move(e) {
    if (e.pointerId !== this.stickId || this.pinching) return;
    let dx = e.clientX - this.origin[0];
    let dy = e.clientY - this.origin[1];
    let len = Math.hypot(dx, dy);
    // a thumb that wanders far from where it started drags the stick with it,
    // so changing direction never needs a long trip back across the screen
    if (len > RADIUS * FOLLOW) {
      const k = (len - RADIUS * FOLLOW) / len;
      this.origin[0] += dx * k;
      this.origin[1] += dy * k;
      dx = e.clientX - this.origin[0];
      dy = e.clientY - this.origin[1];
      len = Math.hypot(dx, dy);
      this.place();
    }
    const shown = Math.min(len, RADIUS);
    const kx = len > 0 ? (dx / len) * shown : 0;
    const ky = len > 0 ? (dy / len) * shown : 0;
    this.knob.style.transform = `translate(${kx}px, ${ky}px)`;

    // dead zone without a jump: movement starts at zero just outside it and grows smoothly
    const m = Math.min(1, len / RADIUS);
    const live = m <= DEAD ? 0 : (m - DEAD) / (1 - DEAD);
    const ux = len > 0 ? dx / len : 0;
    const uy = len > 0 ? dy / len : 0;
    // turning gets a gentle curve, so small thumb movements make small, precise turns
    const tx = ux * live;
    this.x = Math.sign(tx) * Math.abs(tx) ** 1.6;
    this.y = uy * live;
  }

  end(e) {
    if (e.pointerId !== this.stickId) return;
    this.release();
  }

  release() {
    const id = this.stickId;
    this.stickId = null;
    this.x = 0;
    this.y = 0;
    this.knob.style.transform = '';
    this.base.classList.remove('on');
    if (id !== null) {
      try { if (this.zone.hasPointerCapture(id)) this.zone.releasePointerCapture(id); } catch (err) { /* gone */ }
    }
  }

  place() {
    this.base.style.left = `${this.origin[0]}px`;
    this.base.style.top = `${this.origin[1]}px`;
  }

  // let go of everything (the game was paused mid-press, or the phone switched away)
  reset() {
    this.release();
    this.jumpId = null;
    this.jumpQueued = false;
    this.jump.classList.remove('down');
  }

  // read once per frame
  takeJump() {
    const j = this.jumpQueued;
    this.jumpQueued = false;
    return j;
  }
}
