/**
 * Unified input: keyboard, touch buttons and Gamepad API.
 *
 * `state` exposes both digital flags (forward/backward/left/right — kept for
 * compatibility) and analog channels consumed by Car.update():
 *   throttle 0..1, brake 0..1, steer −1..1 (+ = left), handbrake bool
 *
 * Keyboard steering is ramped so that tapping produces small corrections,
 * like a real steering wheel rather than an on/off switch.
 */
export class Controls {
  constructor() {
    this.state = {
      forward: false, backward: false, left: false, right: false,
      flyUp: false, flyDown: false,
      throttle: 0, brake: 0, steer: 0, handbrake: false,
    };
    this.flying = false; // set by main.js: Space = climb when flying, handbrake otherwise

    this._keys  = new Set();
    this._touch = { forward: false, backward: false, left: false, right: false,
                    flyUp: false, flyDown: false, handbrake: false };
    this._kbSteer = 0;
    this._kbThrottle = 0;
    this._kbBrake = 0;
    this.gamepadConnected = false;

    this._setupKeyboard();
    this._setupTouch();
    window.addEventListener('gamepadconnected',    () => { this.gamepadConnected = true; });
    window.addEventListener('gamepaddisconnected', () => { this.gamepadConnected = false; });
  }

  _setupKeyboard() {
    const isField = (e) => ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName);
    window.addEventListener('keydown', (e) => {
      if (isField(e)) return;
      this._keys.add(e.code);
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => {
      if (isField(e)) return;
      this._keys.delete(e.code);
    });
    window.addEventListener('blur', () => this._keys.clear());
  }

  _setupTouch() {
    if ('ontouchstart' in window || navigator.maxTouchPoints > 0) {
      document.getElementById('touch-controls')?.classList.add('visible');
    }
    const BTN_MAP = {
      'btn-left': 'left', 'btn-right': 'right',
      'btn-gas': 'forward', 'btn-brake': 'backward',
      'btn-fly-up': 'flyUp', 'btn-fly-down': 'flyDown',
      'btn-handbrake': 'handbrake',
    };
    for (const [id, action] of Object.entries(BTN_MAP)) {
      const btn = document.getElementById(id);
      if (btn) this._bindTouchBtn(btn, action);
    }
  }

  _bindTouchBtn(btn, action) {
    const active = new Set();
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      btn.setPointerCapture(e.pointerId);
      active.add(e.pointerId);
      this._touch[action] = true;
      btn.classList.add('active');
    });
    const release = (e) => {
      active.delete(e.pointerId);
      if (!active.size) { this._touch[action] = false; btn.classList.remove('active'); }
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
  }

  _readGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p || !p.connected) continue;
      const dz = (v) => (Math.abs(v) < 0.08 ? 0 : (v - Math.sign(v) * 0.08) / 0.92);
      const rt = p.buttons[7]?.value ?? 0;
      const lt = p.buttons[6]?.value ?? 0;
      return {
        steer:     -dz(p.axes[0] ?? 0),
        throttle:  Math.max(rt, p.buttons[0]?.pressed ? 1 : 0),
        brake:     Math.max(lt, p.buttons[1]?.pressed ? 1 : 0),
        handbrake: !!(p.buttons[2]?.pressed || p.buttons[5]?.pressed),
        flyUp:     !!p.buttons[3]?.pressed,
        flyDown:   !!p.buttons[4]?.pressed,
      };
    }
    return null;
  }

  /** Merge all sources. Call once per frame with the frame dt. */
  update(dt = 1 / 60) {
    const k = this._keys, t = this._touch;
    const fwd   = k.has('KeyW') || k.has('ArrowUp')    || t.forward;
    const back  = k.has('KeyS') || k.has('ArrowDown')  || t.backward;
    const left  = k.has('KeyA') || k.has('ArrowLeft')  || t.left;
    const right = k.has('KeyD') || k.has('ArrowRight') || t.right;
    const space = k.has('Space');
    const shift = k.has('ShiftLeft') || k.has('ShiftRight');

    // Ramp digital inputs into analog channels
    const ramp = (cur, target, up, down) => {
      const r = (Math.abs(target) > Math.abs(cur) ? up : down) * dt;
      return cur + Math.max(-r, Math.min(r, target - cur));
    };
    this._kbSteer    = ramp(this._kbSteer, (left ? 1 : 0) - (right ? 1 : 0), 3.5, 6);
    this._kbThrottle = ramp(this._kbThrottle, fwd ? 1 : 0, 4, 8);
    this._kbBrake    = ramp(this._kbBrake, back ? 1 : 0, 6, 10);

    const s = this.state;
    s.steer     = this._kbSteer;
    s.throttle  = this._kbThrottle;
    s.brake     = this._kbBrake;
    s.handbrake = (!this.flying && space) || t.handbrake;
    s.flyUp     = (this.flying && space) || t.flyUp;
    s.flyDown   = shift || t.flyDown;

    const gp = this._readGamepad();
    if (gp) {
      if (Math.abs(gp.steer) > Math.abs(s.steer)) s.steer = gp.steer;
      s.throttle  = Math.max(s.throttle, gp.throttle);
      s.brake     = Math.max(s.brake, gp.brake);
      s.handbrake = s.handbrake || gp.handbrake;
      s.flyUp     = s.flyUp || gp.flyUp;
      s.flyDown   = s.flyDown || gp.flyDown;
    }

    s.forward  = s.throttle > 0.05;
    s.backward = s.brake > 0.05;
    s.left     = s.steer > 0.05;
    s.right    = s.steer < -0.05;
  }
}
