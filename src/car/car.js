import {
  CAR_MAX_SPEED, CAR_MAX_REVERSE,
  STEER_MAX_ANGLE, STEER_RATE, STEER_RETURN,
  FLY_ACCEL, FLY_MAX_VSPEED, FLY_DRAG,
  CAR_MASS, CAR_INERTIA, CAR_CG_FRONT, CAR_CG_REAR, CAR_CG_HEIGHT, CAR_TRACK,
  CAR_ROLL_SPLIT, CAR_SUSP_LAG, WHEEL_RADIUS, WHEEL_INERTIA,
  CAR_GRIP, TYRE_SLIP_PEAK, TYRE_ANGLE_PEAK, TYRE_SHAPE_C, TYRE_LOAD_SENS, TYRE_RELAX,
  ENGINE_IDLE_RPM, ENGINE_REDLINE, ENGINE_TORQUE_CURVE, ENGINE_BRAKE_TORQUE,
  GEAR_RATIOS, GEAR_REVERSE, FINAL_DRIVE, DRIVETRAIN_EFF, SHIFT_TIME,
  BRAKE_TORQUE_FRONT, BRAKE_TORQUE_REAR, HANDBRAKE_TORQUE,
  CAR_DRAG, CAR_DOWNFORCE, CAR_ROLL_RESIST,
  CAR_COLLIDER_R, CAR_COLLIDER_OFFSET, CAR_RESTITUTION,
} from '../constants.js';

const G = 9.81;
const SUBSTEPS = 8;
const RPM = 60 / (2 * Math.PI);
const L = CAR_CG_FRONT + CAR_CG_REAR;

/**
 * Vehicle dynamics — four-wheel model of a rear-wheel-drive car.
 *
 *  - Each tyre: combined slip (slip ratio κ + slip angle α) through a
 *    normalised "magic formula" curve: grip rises to a peak and then falls to a
 *    sliding level, so slides build progressively and can be caught.
 *  - Wheel spin is a real state: engine torque → gearbox → limited-slip
 *    differential → rear wheels, integrated implicitly (stable at any slip),
 *    so burnouts, wheelspin, brake lock-up and handbrake turns emerge.
 *  - Engine torque curve, automatic gearbox with shift time, clutch slip at
 *    launch, engine braking, rev limiter.
 *  - Dynamic load transfer (lagged like a suspension) changes each tyre's grip;
 *    the same accelerations drive the visual body roll / pitch.
 *  - Driver aids, by level: ABS, traction control, ESC yaw control and a
 *    counter-steer assist that makes drifts catchable with keys or touch.
 *
 * Frame: angle = 0 faces +Z; F = (sin a, cos a) forward, L = (cos a, −sin a)
 * left; vx along F, vy along L, yawRate = d(angle)/dt (CCW from above).
 */

// Wheel layout: x forward from CG, y to the left
const WHEELS = [
  { x: CAR_CG_FRONT,  y:  CAR_TRACK / 2, front: true  },  // FL
  { x: CAR_CG_FRONT,  y: -CAR_TRACK / 2, front: true  },  // FR
  { x: -CAR_CG_REAR,  y:  CAR_TRACK / 2, front: false },  // RL
  { x: -CAR_CG_REAR,  y: -CAR_TRACK / 2, front: false },  // RR
];

const MF_B = Math.tan(Math.PI / (2 * TYRE_SHAPE_C));
const SLIDE = 0.74; // fraction of peak grip when sliding fully
/** Normalised tyre curve: 0 → 1 at s = 1 (peak), then decays to SLIDE. */
function mf(s) {
  if (s <= 1) return Math.sin(TYRE_SHAPE_C * Math.atan(MF_B * s));
  return 1 - (1 - SLIDE) * (1 - Math.exp(-(s - 1) * 0.9));
}

function engineTorque(rpm) {
  const c = ENGINE_TORQUE_CURVE;
  if (rpm <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) {
    if (rpm <= c[i][0]) {
      const t = (rpm - c[i - 1][0]) / (c[i][0] - c[i - 1][0]);
      return c[i - 1][1] + (c[i][1] - c[i - 1][1]) * t;
    }
  }
  return c[c.length - 1][1];
}

// Assist presets
const ASSISTS = {
  // counter: auto counter-steer gain; slide: body slip (rad) the stability
  // assist lets through before it eases the car back (0 = no assist)
  full:  { abs: true,  tcs: 0.12, esc: true,  counter: 0.9, lock: 1.35, slide: 0.30, slideK: 60000 },
  sport: { abs: true,  tcs: 0.35, esc: false, counter: 0.7, lock: 1.8,  slide: 0.55, slideK: 35000 },
  off:   { abs: false, tcs: 0,    esc: false, counter: 0,   lock: 3.0,  slide: 0,    slideK: 0 },
};

export class Car {
  constructor() {
    this.maxSpeed    = CAR_MAX_SPEED;
    this.elevFn      = null;
    this.grid        = null;   // CollisionGrid of static walls
    this.obstacles   = [];     // dynamic circles [{x,z,r,onHit?}] (traffic)
    this.noClip      = false;
    this.gripScale   = 1;      // weather: rain < 1, snow << 1
    this.assist      = 'full';
    this.odometer    = 0;
    this.reset(0, 0, 0);
  }

  /** Back-compat with the old ESC checkbox. */
  set esc(v) { this.assist = v ? 'full' : 'sport'; }
  get esc() { return this.assist === 'full'; }

  reset(x, z, angle = 0) {
    this.x = x; this.z = z; this.y = 0;
    this.angle   = angle;
    this.vx = 0; this.vy = 0; this.yawRate = 0;
    this.wheelAngle = 0;
    this.w = WHEELS.map(() => ({ omega: 0, rot: 0, alpha: 0, kappa: 0, slip: 0, load: 0, fx: 0, fy: 0 }));
    this.gear = 1; this._gearTarget = 1; this._shift = 0;
    this.rpm = ENGINE_IDLE_RPM;
    this._tcs = 1;
    this.ax = 0; this.ay = 0;          // filtered body accelerations (m/s²)
    this._fx = 0; this._fy = 0;
    this.flying = false; this.altSpeed = 0;
    this.slip = 0; this.rearSlip = 0;
    this.impact = 0;
    this.braking = false; this.throttle = 0; this.handbrake = false;
    this.absActive = false; this.tcsActive = false; this.escActive = false;
  }

  get speed() { return this.vx; }
  set speed(v) { this.vx = v; }
  get wheelRot() { return this.w[2].rot; }

  update(dt, input) {
    this.impact = 0;
    const A = ASSISTS[this.assist] ?? ASSISTS.full;
    const tIn = input.throttle ?? (input.forward ? 1 : 0);
    const bIn = input.brake    ?? (input.backward ? 1 : 0);
    const sIn = input.steer    ?? ((input.left ? 1 : 0) - (input.right ? 1 : 0));
    this.handbrake = !this.flying && !!input.handbrake;

    if (this.flying) { this._fly(dt, tIn, bIn, sIn, input); return; }

    const vTot = Math.hypot(this.vx, this.vy);
    const grip = CAR_GRIP * this.gripScale;

    // ── Gear selection: brake at a standstill engages reverse ─────────────
    if (this.gear > 0 && bIn > 0.1 && tIn < 0.05 && this.vx < 0.4) { this.gear = -1; this._shift = 0; }
    else if (this.gear < 0 && tIn > 0.1 && this.vx > -0.4) { this.gear = 1; this._gearTarget = 1; this._shift = 0; }
    const reverse = this.gear < 0;
    let throttle = reverse ? bIn : tIn;
    const brake  = reverse ? tIn : bIn;
    if (!reverse && this.vx > this.maxSpeed) throttle = 0;
    if (reverse && this.vx < CAR_MAX_REVERSE) throttle = 0;

    // ── Steering: rack rate, speed-sensitive range, counter-steer assist ───
    const beta = this.vx > 3 ? Math.atan2(this.vy, this.vx) : 0;
    const gripLock = A.lock * L * grip * G / Math.max(vTot * vTot, 1);
    // Full lock is available to catch a slide (counter-steer) and for handbrake turns
    const lock = Math.min(STEER_MAX_ANGLE, Math.max(gripLock, this.handbrake ? 0.3 : 0.05, Math.abs(beta) + 0.12));
    let target = sIn * lock;
    if (A.counter > 0 && Math.abs(beta) > 0.04) {
      // Point the front wheels along the slide: drifts are held, not spun out
      target = clamp(target + beta * A.counter, -STEER_MAX_ANGLE, STEER_MAX_ANGLE);
    }
    const rate = (Math.abs(sIn) > 0.05 ? STEER_RATE : STEER_RETURN) * (Math.abs(target) < Math.abs(this.wheelAngle) ? 1.3 : 1);
    const d = target - this.wheelAngle;
    this.wheelAngle += Math.sign(d) * Math.min(Math.abs(d), rate * dt);

    // ── Automatic gearbox ──────────────────────────────────────────────────
    if (this._shift > 0) {
      this._shift -= dt;
      if (this._shift <= 0) this.gear = this._gearTarget;
    } else if (this.gear > 0) {
      const wr = (this.w[2].omega + this.w[3].omega) / 2;
      const rpmW = Math.abs(wr) * GEAR_RATIOS[this.gear - 1] * FINAL_DRIVE * RPM;
      const rearSpin = Math.max(this.w[2].kappa, this.w[3].kappa) > 0.25;
      const up = 4600 + throttle * 2100;
      if (this.gear < GEAR_RATIOS.length && rpmW > up && !rearSpin) this._startShift(this.gear + 1);
      else if (this.gear > 1) {
        const lower = rpmW * GEAR_RATIOS[this.gear - 2] / GEAR_RATIOS[this.gear - 1];
        const down = 1500 + throttle * 2200 + brake * 1200;
        if (rpmW < down && lower < 6300) this._startShift(this.gear - 1);
      }
    }

    this.throttle = throttle * (reverse ? -1 : 1);
    this.braking = brake > 0.05 || this.handbrake;
    this.absActive = this.tcsActive = this.escActive = false;

    // ── Slope (gravity along the heading) ──────────────────────────────────
    let slope = 0;
    if (this.elevFn) {
      const sa = Math.sin(this.angle), ca = Math.cos(this.angle), P = 2.5;
      slope = (this.elevFn(this.x + sa * P, this.z + ca * P) - this.elevFn(this.x - sa * P, this.z - ca * P)) / (2 * P);
    }

    const h = dt / SUBSTEPS;
    for (let s = 0; s < SUBSTEPS; s++) this._step(h, throttle, brake, grip, A, slope);

    // Auto-hold: brake pedal at a standstill keeps the car parked (no creep)
    if (Math.abs(this.vx) < 0.35 && vTot < 0.5 && (brake > 0.1 || this.handbrake) && throttle < 0.05) {
      this.vx = 0; this.vy = 0; this.yawRate = 0;
      for (const w of this.w) w.omega = 0;
    }

    if (!this.noClip) this._resolveCollisions();

    this.slip = this.vx > 1 ? Math.atan2(this.vy, Math.abs(this.vx)) : 0;
    this.rearSlip = Math.max(this.w[2].slip, this.w[3].slip);
    this.odometer += vTot * dt;
  }

  _startShift(g) { this._gearTarget = g; this._shift = SHIFT_TIME; }

  _step(h, throttle, brake, grip, A, slope) {
    const m = CAR_MASS;
    const cosD = Math.cos(this.wheelAngle), sinD = Math.sin(this.wheelAngle);

    // ── Engine / clutch → torque at the rear axle ─────────────────────────
    const rl = this.w[2], rr = this.w[3];
    const ratio = this.gear < 0 ? -GEAR_REVERSE : GEAR_RATIOS[this.gear - 1];
    const total = Math.abs(ratio) * FINAL_DRIVE;
    const wAvg = (rl.omega + rr.omega) / 2;
    const rpmWheels = wAvg * Math.sign(ratio) * total * RPM;
    let axleT = 0;
    const shifting = this._shift > 0;
    if (shifting) {
      this.rpm += (Math.max(ENGINE_IDLE_RPM, rpmWheels) - this.rpm) * Math.min(1, h * 12);
    } else {
      const launch = 1150 + throttle * 2600;     // clutch slips below this
      let engT;
      if (throttle > 0.02 && rpmWheels < launch) {
        this.rpm += (launch - this.rpm) * Math.min(1, h * 8);
        engT = engineTorque(this.rpm) * throttle;
      } else if (throttle <= 0.02 && rpmWheels < ENGINE_IDLE_RPM * 1.1) {
        this.rpm += (ENGINE_IDLE_RPM - this.rpm) * Math.min(1, h * 6); // clutch open
        engT = 0;
      } else {
        this.rpm = Math.max(ENGINE_IDLE_RPM, rpmWheels);
        engT = throttle > 0.02
          ? engineTorque(this.rpm) * throttle
          : -(ENGINE_BRAKE_TORQUE + this.rpm * 0.012);
      }
      if (this.rpm >= ENGINE_REDLINE && engT > 0) engT = 0;            // limiter
      // Traction control: cut torque while the driven wheels spin
      if (A.tcs > 0 && engT > 0 && Math.abs(this.vx) > 1) {
        const k = Math.max(rl.kappa, rr.kappa);
        if (k > A.tcs) { this._tcs = Math.max(0.15, this._tcs - h * 6); this.tcsActive = true; }
        else this._tcs = Math.min(1, this._tcs + h * 2.5);
        engT *= this._tcs;
      }
      axleT = engT * ratio * FINAL_DRIVE * DRIVETRAIN_EFF;
    }
    // Limited-slip differential: equal split + viscous locking
    const lsd = clamp((rl.omega - rr.omega) * 90, -Math.abs(axleT) * 0.4 - 250, Math.abs(axleT) * 0.4 + 250);
    const driveT = [0, 0, axleT / 2 - lsd, axleT / 2 + lsd];

    // ── Brake torques (+ ESC) ──────────────────────────────────────────────
    const brakeT = [
      brake * BRAKE_TORQUE_FRONT, brake * BRAKE_TORQUE_FRONT,
      brake * BRAKE_TORQUE_REAR + (this.handbrake ? HANDBRAKE_TORQUE : 0),
      brake * BRAKE_TORQUE_REAR + (this.handbrake ? HANDBRAKE_TORQUE : 0),
    ];
    if (A.esc && !this.handbrake && this.vx > 6) {
      const vT = Math.hypot(this.vx, this.vy);
      const ref = clamp(this.vx * Math.tan(this.wheelAngle) / (L * (1 + 0.0012 * this.vx * this.vx)),
        -grip * G / vT * 0.95, grip * G / vT * 0.95);
      const e = this.yawRate - ref;
      if (Math.abs(e) > 0.1) {
        this.escActive = true;
        const tq = Math.min(2200, (Math.abs(e) - 0.1) * 5000);
        const left = this.yawRate > 0; // turning left → outside is right
        if (Math.abs(this.yawRate) > Math.abs(ref)) brakeT[left ? 1 : 0] += tq;  // oversteer: outer front
        else brakeT[left ? 2 : 3] += tq;                                          // understeer: inner rear
        driveT[2] *= 0.5; driveT[3] *= 0.5;
      }
    }

    // ── Loads (static + lagged transfer + downforce) ──────────────────────
    const v2 = this.vx * this.vx;
    const kLag = Math.min(1, h / CAR_SUSP_LAG);
    this.ax += (this._fx / m - this.ax) * kLag;
    this.ay += (this._fy / m - this.ay) * kLag;
    const longT = m * this.ax * CAR_CG_HEIGHT / L / 2;
    const latF = m * this.ay * CAR_CG_HEIGHT / CAR_TRACK * CAR_ROLL_SPLIT;
    const latR = m * this.ay * CAR_CG_HEIGHT / CAR_TRACK * (1 - CAR_ROLL_SPLIT);
    const down = CAR_DOWNFORCE * v2 / 4;
    const statF = m * G * CAR_CG_REAR / L / 2, statR = m * G * CAR_CG_FRONT / L / 2;
    const loads = [
      statF - longT - latF + down, statF - longT + latF + down,
      statR + longT - latR + down, statR + longT + latR + down,
    ];

    // ── Tyres ──────────────────────────────────────────────────────────────
    let Fx = 0, Fy = 0, Mz = 0;
    for (let i = 0; i < 4; i++) {
      const W = WHEELS[i], ws = this.w[i];
      const Fz = Math.max(60, loads[i]);
      const mu = grip * (1 - TYRE_LOAD_SENS * (Fz / (m * G / 4) - 1));
      // Contact-patch velocity in the body frame, then in the wheel frame
      const vxw = this.vx - this.yawRate * W.y;
      const vyw = this.vy + this.yawRate * W.x;
      const c = W.front ? cosD : 1, s = W.front ? sinD : 0;
      const vl = vxw * c + vyw * s;
      const vt = -vxw * s + vyw * c;
      // Slip angle with relaxation (no jitter at walking pace)
      const aSS = Math.atan2(vt, Math.max(Math.abs(vl), 0.5));
      ws.alpha += (aSS - ws.alpha) * Math.min(1, h * (Math.abs(vl) + 2) / TYRE_RELAX);
      const den = Math.max(Math.abs(vl), 3);
      const sy = Math.tan(ws.alpha) / Math.tan(TYRE_ANGLE_PEAK);
      const force = (omega) => {
        const kap = (omega * WHEEL_RADIUS - vl) / den;
        const sx = kap / TYRE_SLIP_PEAK;
        const sTot = Math.hypot(sx, sy);
        if (sTot < 1e-6) return [0, 0, kap, 0];
        const F = mu * Fz * mf(sTot);
        return [F * sx / sTot, -F * sy / sTot, kap, sTot];
      };
      // Implicit (linearised) wheel-spin update: stable for stiff tyres
      const [fx0] = force(ws.omega);
      const eps = 0.02 * den / WHEEL_RADIUS;
      const slopeF = Math.max((force(ws.omega + eps)[0] - fx0) / eps, 0.02 * mu * Fz / TYRE_SLIP_PEAK * WHEEL_RADIUS / den);
      const Ieff = WHEEL_INERTIA + h * WHEEL_RADIUS * slopeF;
      let omega = ws.omega + h * (driveT[i] - WHEEL_RADIUS * fx0) / Ieff;
      // Brakes (with ABS) pull the wheel speed towards zero, never past it
      let bt = brakeT[i];
      if (A.abs && bt > 0 && ws.kappa < -0.13 && Math.abs(vl) > 2) { bt *= 0.25; this.absActive = true; }
      const bStep = h * bt / Ieff;
      omega = Math.abs(omega) <= bStep ? 0 : omega - Math.sign(omega) * bStep;
      ws.omega = omega;
      const [fl, ft, kap, sTot] = force(omega);
      ws.kappa = kap; ws.slip = sTot; ws.load = Fz; ws.fx = fl; ws.fy = ft;
      ws.rot += omega * h;
      // Back to the body frame
      const bx = fl * c - ft * s, by = fl * s + ft * c;
      Fx += bx; Fy += by;
      Mz += W.x * by - W.y * bx;
    }

    // Stability assist: past the allowed slide angle, ease the nose back
    // towards the direction of travel (what makes drifts controllable in games)
    if (A.slide > 0 && this.vx > 4) {
      const b = Math.atan2(this.vy, this.vx);
      const over = b - clamp(b, -A.slide, A.slide);
      if (over !== 0) Mz += A.slideK * over - Math.sign(this.yawRate) * Math.min(Math.abs(this.yawRate), 1) * A.slideK * 0.25 * Math.min(1, Math.abs(over) * 4);
    }

    // Resistances
    const sgn = Math.sign(this.vx);
    Fx -= CAR_DRAG * this.vx * Math.abs(this.vx) + CAR_ROLL_RESIST * m * G * clamp(this.vx * 2, -1, 1);
    Fx -= m * G * slope;
    this._fx = Fx + m * G * slope; this._fy = Fy;   // what the occupants feel

    // ── Integrate the body ────────────────────────────────────────────────
    let nvx = this.vx + h * (Fx / m + this.vy * this.yawRate);
    let nvy = this.vy + h * (Fy / m - this.vx * this.yawRate);
    let nw  = this.yawRate + h * Mz / CAR_INERTIA;

    // Low-speed blend to rolling kinematics (parking manoeuvres stay crisp)
    const vT = Math.hypot(nvx, nvy);
    const wDyn = clamp((vT - 1.0) / 2.0, 0, 1);
    if (wDyn < 1) {
      const kin = nvx * Math.tan(this.wheelAngle) / L;
      nw = wDyn * nw + (1 - wDyn) * kin;
      nvy *= wDyn + (1 - wDyn) * Math.exp(-h * 20);
    }
    if (sgn !== 0 && Math.sign(nvx) !== sgn && throttle < 0.02 && Math.abs(nvx) < 0.3) nvx = 0;

    this.vx = nvx; this.vy = nvy; this.yawRate = nw;
    this.angle += nw * h;
    const sa = Math.sin(this.angle), ca = Math.cos(this.angle);
    this.x += (sa * nvx + ca * nvy) * h;
    this.z += (ca * nvx - sa * nvy) * h;
  }

  // Airplane mode: simple arcade flight
  _fly(dt, tIn, bIn, sIn, input) {
    const target = sIn * 0.5;
    this.wheelAngle += clamp(target - this.wheelAngle, -dt * 2, dt * 2);
    const a = tIn * 12 - bIn * 10 - this.vx * 0.05;
    this.vx = clamp(this.vx + a * dt, -12, this.maxSpeed);
    this.vy *= Math.exp(-6 * dt);
    this.yawRate = this.vx * Math.tan(this.wheelAngle) / L;
    this.angle += this.yawRate * dt;
    const sa = Math.sin(this.angle), ca = Math.cos(this.angle);
    this.x += sa * this.vx * dt; this.z += ca * this.vx * dt;
    if (input.flyUp)   this.altSpeed = Math.min( FLY_MAX_VSPEED, this.altSpeed + FLY_ACCEL * dt);
    if (input.flyDown) this.altSpeed = Math.max(-FLY_MAX_VSPEED, this.altSpeed - FLY_ACCEL * dt);
    if (!input.flyUp && !input.flyDown) this.altSpeed *= Math.exp(-FLY_DRAG * dt);
    this.y += this.altSpeed * dt;
    if (this.y < 0) { this.y = 0; this.altSpeed = 0; }
    this.throttle = tIn; this.rpm = 2500 + tIn * 3000;
    for (const w of this.w) { w.omega = this.vx / WHEEL_RADIUS; w.rot += w.omega * dt; w.slip = 0; }
  }

  // ── Collisions ───────────────────────────────────────────────────────────
  _resolveCollisions() {
    const sinA = Math.sin(this.angle), cosA = Math.cos(this.angle);
    const R = CAR_COLLIDER_R;
    for (const off of [CAR_COLLIDER_OFFSET, -CAR_COLLIDER_OFFSET]) {
      const rx = sinA * off, rz = cosA * off;
      if (this.grid) {
        this.grid.forEachNear(this.x + rx, this.z + rz, R + 1, (seg) => {
          const cx = this.x + rx, cz = this.z + rz;
          const dx = seg.bx - seg.ax, dz = seg.bz - seg.az;
          const len2 = dx * dx + dz * dz;
          if (len2 < 1e-4) return;
          const t  = clamp(((cx - seg.ax) * dx + (cz - seg.az) * dz) / len2, 0, 1);
          const px = seg.ax + t * dx, pz = seg.az + t * dz;
          const ex = cx - px, ez = cz - pz;
          const d  = Math.hypot(ex, ez);
          if (d < R && d > 1e-4) this._contact(ex / d, ez / d, R - d, rx, rz, 1);
        });
      }
      for (const o of this.obstacles) {
        const cx = this.x + rx, cz = this.z + rz;
        const ex = cx - o.x, ez = cz - o.z;
        const rr = R + o.r;
        const d2 = ex * ex + ez * ez;
        if (d2 < rr * rr && d2 > 1e-6) {
          const d = Math.sqrt(d2);
          const hit = this._contact(ex / d, ez / d, rr - d, rx, rz, 0.5);
          if (hit > 0.5) o.onHit?.(hit);
        }
      }
    }
  }

  /** Positional correction + velocity impulse along normal n at lever arm r. */
  _contact(nx, nz, pen, rx, rz, massRatio) {
    this.x += nx * pen;
    this.z += nz * pen;
    const sinA = Math.sin(this.angle), cosA = Math.cos(this.angle);
    const wx = sinA * this.vx + cosA * this.vy + this.yawRate * rz;
    const wz = cosA * this.vx - sinA * this.vy - this.yawRate * rx;
    const vn = wx * nx + wz * nz;
    if (vn >= 0) return 0;
    const j  = -(1 + CAR_RESTITUTION) * vn * massRatio;
    const tx = wx - vn * nx, tz = wz - vn * nz;
    const Jx = nx * j - tx * 0.25 * massRatio, Jz = nz * j - tz * 0.25 * massRatio;
    this.vx += Jx * sinA + Jz * cosA;
    this.vy += Jx * cosA - Jz * sinA;
    this.yawRate += (rz * Jx - rx * Jz) * CAR_MASS / CAR_INERTIA * 0.35;
    this.impact = Math.max(this.impact, -vn);
    return -vn;
  }

  get gearLabel() {
    if (this.gear < 0) return 'R';
    if (Math.abs(this.vx) < 0.3 && this.throttle === 0) return 'N';
    return this.gear;
  }

  get state() {
    const sa = Math.sin(this.angle), ca = Math.cos(this.angle);
    return {
      x: this.x, z: this.z, y: this.y,
      angle: this.angle,
      speed: this.vx,
      lateral: this.vy,
      yawRate: this.yawRate,
      slip: this.slip,
      rearSlip: this.rearSlip,
      wheelAngle: this.wheelAngle,
      wheelRot: this.w[2].rot,
      wheelRots: this.w.map(w => w.rot),
      // Per-wheel contact info for skid marks / smoke / audio
      wheels: this.w.map((w, i) => ({
        x: this.x + sa * WHEELS[i].x + ca * WHEELS[i].y,
        z: this.z + ca * WHEELS[i].x - sa * WHEELS[i].y,
        slip: w.slip, kappa: w.kappa, load: w.load,
        sliding: w.slip > 1.6 && Math.hypot(this.vx, this.vy) > 2,
      })),
      flying: this.flying,
      odometer: this.odometer,
      braking: this.braking,
      handbrake: this.handbrake,
      throttle: this.throttle,
      impact: this.impact,
      gear: this.gearLabel,
      shifting: this._shift > 0,
      rpm: this.rpm,
      ax: this.ax, ay: this.ay,
      abs: this.absActive, tcs: this.tcsActive, escOn: this.escActive,
    };
  }
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
