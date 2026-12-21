// touch.js — on-screen controls for phones.
//   left half of the screen: a thumbstick that appears where you touch (up = forward, sideways = turn)
//   right side: a jump button

export class TouchControls {
  constructor(root) {
    this.x = 0;          // -1 (left) … 1 (right)
    this.y = 0;          // -1 (forward) … 1 (back)
    this.jumpQueued = false;
    this.stickId = null;
    this.origin = [0, 0];
    this.radius = 55;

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

    this.zone.addEventListener('pointerdown', (e) => this.start(e));
    window.addEventListener('pointermove', (e) => this.move(e));
    window.addEventListener('pointerup', (e) => this.end(e));
    window.addEventListener('pointercancel', (e) => this.end(e));

    this.jump.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.jumpQueued = true;
      this.jump.classList.add('down');
    });
    const up = () => this.jump.classList.remove('down');
    this.jump.addEventListener('pointerup', up);
    this.jump.addEventListener('pointerleave', up);
  }

  start(e) {
    if (this.stickId !== null || this.pinching) return;
    e.preventDefault();
    this.stickId = e.pointerId;
    this.origin = [e.clientX, e.clientY];
    this.base.style.left = `${e.clientX}px`;
    this.base.style.top = `${e.clientY}px`;
    this.base.classList.add('on');
    this.move(e);
  }

  move(e) {
    if (e.pointerId !== this.stickId || this.pinching) return;
    let dx = e.clientX - this.origin[0];
    let dy = e.clientY - this.origin[1];
    const len = Math.hypot(dx, dy);
    if (len > this.radius) {
      dx = (dx / len) * this.radius;
      dy = (dy / len) * this.radius;
    }
    this.knob.style.transform = `translate(${dx}px, ${dy}px)`;
    // a little dead zone so resting your thumb doesn't drift
    const dead = (v) => (Math.abs(v) < 0.15 ? 0 : v);
    this.x = dead(dx / this.radius);
    this.y = dead(dy / this.radius);
  }

  end(e) {
    if (e.pointerId !== this.stickId) return;
    this.stickId = null;
    this.x = 0;
    this.y = 0;
    this.knob.style.transform = '';
    this.base.classList.remove('on');
  }

  // let go of everything (the game was paused mid-press)
  reset() {
    this.stickId = null;
    this.x = 0;
    this.y = 0;
    this.jumpQueued = false;
    this.knob.style.transform = '';
    this.base.classList.remove('on');
    this.jump.classList.remove('down');
  }

  // read once per frame
  takeJump() {
    const j = this.jumpQueued;
    this.jumpQueued = false;
    return j;
  }
}
