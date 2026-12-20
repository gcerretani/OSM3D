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
    this.steerMode = 'drag';   // touch steering: 'drag' pad | 'tilt' | 'buttons'
    this._pad = { id: null, x0: 0, value: 0 };
    this._tilt = { neutral: null, value: 0, on: false };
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
    this._setupSteerPad();
  }

  /**
   * Analog steering pad: put a finger anywhere on it and slide sideways.
   * Steering is proportional to the distance from where the finger landed
   * (floating centre), so it works without looking at the screen.
   */
  _setupSteerPad() {
    const pad = document.getElementById('steer-pad');
    const knob = document.getElementById('steer-knob');
    if (!pad) return;
    const RANGE = 60; // px for full lock
    const show = (v) => {
      if (knob) knob.style.transform = `translateX(${(-v * RANGE).toFixed(1)}px)`;
      pad.classList.toggle('active', this._pad.id !== null);
    };
    pad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      pad.setPointerCapture(e.pointerId);
      this._pad.id = e.pointerId; this._pad.x0 = e.clientX; this._pad.value = 0;
      show(0);
    });
    pad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this._pad.id) return;
      let dx = e.clientX - this._pad.x0;
      // Let the centre follow if the finger goes past full lock (no dead travel back)
      if (Math.abs(dx) > RANGE) { this._pad.x0 += dx - Math.sign(dx) * RANGE; dx = Math.sign(dx) * RANGE; }
      const v = dx / RANGE;
      this._pad.value = -Math.sign(v) * Math.pow(Math.abs(v), 1.3); // + = left
      show(this._pad.value);
    });
    const end = (e) => {
      if (e.pointerId !== this._pad.id) return;
      this._pad.id = null; this._pad.value = 0; show(0);
    };
    pad.addEventListener('pointerup', end);
    pad.addEventListener('pointercancel', end);
  }

  /** Tilt steering (turn the phone like a wheel). Needs a user gesture on iOS. */
  async enableTilt(on) {
    this._tilt.on = false; this._tilt.neutral = null; this._tilt.value = 0;
    if (!on) return true;
    try {
      if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission) {
        if (await DeviceMotionEvent.requestPermission() !== 'granted') return false;
      }
    } catch { return false; }
    if (!this._tiltBound) {
      this._tiltBound = true;
      window.addEventListener('devicemotion', (e) => {
        const g = e.accelerationIncludingGravity;
        if (!this._tilt.on || !g || g.x === null) return;
        // Angle of gravity in the screen plane; relative to the calibrated
        // neutral it is the wheel angle (independent of platform sign conventions)
        const a = Math.atan2(g.x, g.y);
        if (this._tilt.neutral === null) this._tilt.neutral = a;
        const d = Math.atan2(Math.sin(a - this._tilt.neutral), Math.cos(a - this._tilt.neutral));
        const MAX = 0.55; // ~32° of tilt for full lock
        const v = Math.max(-1, Math.min(1, d / MAX));
        this._tilt.value = Math.abs(v) < 0.04 ? 0 : v;
      });
      window.addEventListener('orientationchange', () => { this._tilt.neutral = null; });
    }
    this._tilt.on = true;
    return true;
  }

  recenterTilt() { this._tilt.neutral = null; }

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
        // Progressive curve: fine control around the centre, full lock at the edge
        steer:     -Math.sign(p.axes[0] ?? 0) * Math.pow(Math.abs(dz(p.axes[0] ?? 0)), 1.6),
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
    if (this._pad.id !== null && this.steerMode === 'drag') s.steer = this._pad.value;
    else if (this._tilt.on && this.steerMode === 'tilt') s.steer = this._tilt.value;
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
