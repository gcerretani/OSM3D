import {
  CAR_MAX_SPEED, CAR_MAX_REVERSE,
  STEER_MAX_ANGLE, STEER_RATE, STEER_RETURN,
  FLY_ACCEL, FLY_MAX_VSPEED, FLY_DRAG,
  CAR_MASS, CAR_INERTIA, CAR_CG_FRONT, CAR_CG_REAR,
  CAR_CORNER_STIFF_F, CAR_CORNER_STIFF_R, CAR_GRIP,
  CAR_ENGINE_POWER, CAR_MAX_DRIVE_FORCE, CAR_BRAKE_FORCE,
  CAR_DRAG, CAR_ROLL_RESIST, CAR_HANDBRAKE_GRIP,
  CAR_COLLIDER_R, CAR_COLLIDER_OFFSET, CAR_RESTITUTION,
  GEAR_TOP_SPEEDS,
} from '../constants.js';

const G = 9.81;
const SUBSTEPS = 4;

/**
 * Vehicle physics: dynamic bicycle model with tyre slip, weight-limited grip,
 * combined slip on the driven rear axle (power oversteer), handbrake drifts,
 * a kinematic blend at low speed (stable parking manoeuvres), slope gravity,
 * and impulse-based collisions against a spatial grid of wall segments.
 *
 * Coordinate convention (matches Three.js scene):
 *   angle = 0  →  facing +Z (south); angle increases CCW from above (+Y)
 *   forward F = (sin a, cos a), left L = dF/da = (cos a, −sin a)
 *   vx = velocity along F, vy = velocity along L, yawRate = d(angle)/dt
 */
export class Car {
  constructor() {
    this.maxSpeed    = CAR_MAX_SPEED;
    this.elevFn      = null;
    this.grid        = null;   // CollisionGrid of static walls
    this.obstacles   = [];     // dynamic circles [{x,z,r,onHit?}] (traffic)
    this.noClip      = false;  // collisions on by default
    this.esc         = true;   // electronic stability control (disable to drift)
    this.gripScale   = 1;      // weather: rain < 1, snow << 1
    this.odometer    = 0;
    this.reset(0, 0, 0);
  }

  reset(x, z, angle = 0) {
    this.x = x; this.z = z; this.y = 0;
    this.angle      = angle;
    this.vx         = 0;
    this.vy         = 0;
    this.yawRate    = 0;
    this.wheelAngle = 0;
    this.wheelRot   = 0;
    this.flying     = false;
    this.altSpeed   = 0;
    this.slip       = 0;
    this.rearSlip   = 0;
    this.impact     = 0;    // strongest impact speed this frame (m/s)
    this.braking    = false;
    this.throttle   = 0;
    this.handbrake  = false;
  }

  /** Signed forward speed — kept for HUD / camera compatibility. */
  get speed() { return this.vx; }
  set speed(v) { this.vx = v; }

  update(dt, input) {
    this.impact = 0;
    const throttle = input.throttle ?? (input.forward ? 1 : 0);
    const brakeIn  = input.brake    ?? (input.backward ? 1 : 0);
    const steerIn  = input.steer    ?? ((input.left ? 1 : 0) - (input.right ? 1 : 0));
    this.handbrake = !this.flying && !!input.handbrake;

    // ── Steering: rate-limited, speed-sensitive lock ───────────────────────
    const speedAbs  = Math.abs(this.vx);
    // Speed-sensitive lock ≈ what a driver uses near the grip limit
    // (δ ≈ L·μg/v²), so digital keyboard steering doesn't instantly saturate tyres.
    const vTot      = Math.hypot(this.vx, this.vy);
    const gripLock  = 1.25 * (CAR_CG_FRONT + CAR_CG_REAR) * CAR_GRIP * this.gripScale * G / Math.max(vTot * vTot, 1);
    const lock      = Math.min(STEER_MAX_ANGLE, Math.max(gripLock, this.handbrake ? 0.25 : 0.035));
    const target    = steerIn * lock;
    const rate      = Math.abs(steerIn) > 0.05 ? STEER_RATE : STEER_RETURN;
    const delta     = target - this.wheelAngle;
    this.wheelAngle += Math.sign(delta) * Math.min(Math.abs(delta), rate * dt);

    // ── Longitudinal intent ────────────────────────────────────────────────
    // Brake pedal: brakes while moving forward, reverses when (nearly) stopped.
    let drive = 0, brake = 0;
    if (throttle > 0) {
      if (this.vx < -0.5) brake = throttle;             // throttle while reversing = brake
      else drive = throttle;
    }
    if (brakeIn > 0) {
      if (this.vx > 0.5) brake = Math.max(brake, brakeIn);
      else drive = -brakeIn * 0.6;                       // reverse gear
    }
    this.throttle = drive;
    this.braking  = brake > 0.05 || this.handbrake;

    const h = dt / SUBSTEPS;
    for (let s = 0; s < SUBSTEPS; s++) this._step(h, drive, brake);

    // ── Slope gravity (along heading) ──────────────────────────────────────
    if (!this.flying && this.elevFn) {
      const sinA = Math.sin(this.angle), cosA = Math.cos(this.angle);
      const P = 2.5;
      const hF = this.elevFn(this.x + sinA * P, this.z + cosA * P);
      const hB = this.elevFn(this.x - sinA * P, this.z - cosA * P);
      this.vx -= G * ((hF - hB) / (2 * P)) * dt;
    }

    // ── Collisions ─────────────────────────────────────────────────────────
    if (!this.flying && !this.noClip) this._resolveCollisions();

    // ── Airplane vertical movement ─────────────────────────────────────────
    if (this.flying) {
      if (input.flyUp)   this.altSpeed = Math.min( FLY_MAX_VSPEED, this.altSpeed + FLY_ACCEL * dt);
      if (input.flyDown) this.altSpeed = Math.max(-FLY_MAX_VSPEED, this.altSpeed - FLY_ACCEL * dt);
      if (!input.flyUp && !input.flyDown) this.altSpeed *= Math.exp(-FLY_DRAG * dt);
      this.y += this.altSpeed * dt;
      if (this.y < 0) { this.y = 0; this.altSpeed = 0; }
    }

    this.wheelRot += (this.vx * dt) / 0.35;
    this.odometer += Math.hypot(this.vx, this.vy) * dt;
  }

  _step(h, drive, brake) {
    const m = CAR_MASS, a = CAR_CG_FRONT, b = CAR_CG_REAR, L = a + b;
    const delta = this.wheelAngle;
    const grip  = CAR_GRIP * (this.flying ? 1 : this.gripScale);

    const vTot = Math.hypot(this.vx, this.vy);
    // ESC: cut power when the car is sliding (unless the driver wants to drift)
    if (this.esc && !this.handbrake && this.vx > 5 && Math.abs(this.slip) > 0.1) drive *= 0.25;

    // Driving force: power-limited, traction-capped, with top-speed governor
    let Fx = 0;
    if (drive > 0) {
      const v = Math.max(this.vx, 2);
      Fx = Math.min(CAR_MAX_DRIVE_FORCE, CAR_ENGINE_POWER / v) * drive;
      if (this.vx > this.maxSpeed) Fx = 0;
    } else if (drive < 0) {
      Fx = drive * CAR_MAX_DRIVE_FORCE * 0.5;
      if (this.vx < CAR_MAX_REVERSE) Fx = 0;
    }
    // Brakes always oppose motion and never reverse it
    const brakeF = brake * CAR_BRAKE_FORCE * Math.min(1, grip)
                 + (this.handbrake ? CAR_BRAKE_FORCE * 0.35 : 0);
    const resist = CAR_DRAG * this.vx * Math.abs(this.vx) + CAR_ROLL_RESIST * this.vx;

    const vxAbs = Math.abs(this.vx);
    // Weight distribution with longitudinal load transfer
    const loadShift = -Fx * 0.08;
    const Fzf = m * G * b / L + loadShift + brake * 1500;
    const Fzr = m * G * a / L - loadShift - brake * 1500;

    // ── Dynamic model (valid at speed) ─────────────────────────────────────
    let dvx, dvy, dw;
    {
      const vxs  = Math.max(vxAbs, 0.5);
      const alphaF = Math.atan2(this.vy + a * this.yawRate, vxs) - delta;
      const alphaR = Math.atan2(this.vy - b * this.yawRate, vxs);

      const maxF = grip * Fzf;
      let   maxR = grip * Fzr;
      let   Cr   = CAR_CORNER_STIFF_R;
      if (this.handbrake) { maxR *= CAR_HANDBRAKE_GRIP; Cr *= CAR_HANDBRAKE_GRIP; }
      // Combined slip: the driven rear axle loses lateral grip under power
      const rearLong = Math.min(Math.abs(Fx), maxR * 0.98);
      maxR = Math.sqrt(Math.max(maxR * maxR - rearLong * rearLong, (maxR * 0.15) ** 2));

      const Fyf = clamp(-CAR_CORNER_STIFF_F * alphaF, -maxF, maxF);
      const Fyr = clamp(-Cr * alphaR, -maxR, maxR);

      const longF = Fx - Math.sign(this.vx) * brakeF - resist;
      dvx = (longF - Fyf * Math.sin(delta)) / m + this.vy * this.yawRate;
      dvy = (Fyf * Math.cos(delta) + Fyr) / m - this.vx * this.yawRate;
      dw  = (a * Fyf * Math.cos(delta) - b * Fyr) / CAR_INERTIA;
      // ESC yaw control: brake individual wheels (modelled as a corrective
      // yaw moment) when the yaw rate exceeds what the tyres can sustain.
      if (this.esc && !this.handbrake && vxAbs > 4) {
        const yawMax = grip * G / Math.max(vTot, 1) * 1.05;
        const excess = Math.abs(this.yawRate) - yawMax;
        if (excess > 0) dw -= Math.sign(this.yawRate) * excess * 6;
        dvy -= this.vy * 1.5; // and damp the sideslip
      }
      this.slip     = Math.atan2(this.vy, vxs);
      this.rearSlip = Math.abs(alphaR);
    }

    // Integrate dynamic model
    let nvx = this.vx + dvx * h;
    let nvy = this.vy + dvy * h;
    let nw  = this.yawRate + dw * h;

    // Brakes must not flip direction of travel
    if (brakeF > 0 && Math.sign(nvx) !== Math.sign(this.vx) && Fx === 0) nvx = 0;

    // ── Low-speed kinematic blend (no singularity near vx = 0) ─────────────
    // Blend on total speed so a sideways slide is never killed abruptly.
    const wDyn = this.vx > 0 ? clamp((vTot - 2) / 3, 0, 1) : 0; // reverse: kinematic
    if (wDyn < 1) {
      const kinW = nvx * Math.tan(delta) / L;
      nw  = wDyn * nw  + (1 - wDyn) * kinW;
      // Static friction holds the car laterally when slow (≤ μg deceleration)
      const maxDv = grip * G * h;
      nvy = wDyn * nvy + (1 - wDyn) * (nvy - clamp(nvy, -maxDv, maxDv));
    }
    if (this.flying) { nvy *= Math.exp(-6 * h); nw = nvx * Math.tan(delta) / L; }

    if (Math.abs(nvx) < 0.03 && drive === 0) nvx = 0;

    this.vx = nvx; this.vy = nvy; this.yawRate = nw;
    this.angle += this.yawRate * h;

    const sinA = Math.sin(this.angle), cosA = Math.cos(this.angle);
    this.x += (sinA * this.vx + cosA * this.vy) * h;
    this.z += (cosA * this.vx - sinA * this.vy) * h;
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
    // World-space velocity of the contact point (includes yaw)
    let wx = sinA * this.vx + cosA * this.vy + this.yawRate * rz;
    let wz = cosA * this.vx - sinA * this.vy - this.yawRate * rx;
    const vn = wx * nx + wz * nz;
    if (vn >= 0) return 0;

    const j  = -(1 + CAR_RESTITUTION) * vn * massRatio;
    const jx = nx * j, jz = nz * j;
    // Tangential scrub (friction against the wall)
    const tx = wx - vn * nx, tz = wz - vn * nz;
    const fx = -tx * 0.25 * massRatio, fz = -tz * 0.25 * massRatio;

    const Jx = jx + fx, Jz = jz + fz;
    // Apply to centre-of-mass velocity (in body frame)
    this.vx += Jx * sinA + Jz * cosA;
    this.vy += Jx * cosA - Jz * sinA;
    // Angular impulse: τ = r × J (y component), scaled by m / I
    this.yawRate += (rz * Jx - rx * Jz) * CAR_MASS / CAR_INERTIA * 0.35;

    this.impact = Math.max(this.impact, -vn);
    return -vn;
  }

  get gear() {
    const v = Math.abs(this.vx);
    if (this.vx < -0.5) return 'R';
    for (let i = 0; i < GEAR_TOP_SPEEDS.length; i++) if (v < GEAR_TOP_SPEEDS[i]) return i + 1;
    return GEAR_TOP_SPEEDS.length;
  }

  /** Engine rpm derived from speed & automatic gearbox (for HUD and audio). */
  get rpm() {
    const v = Math.abs(this.vx);
    const g = this.gear === 'R' ? 1 : this.gear;
    const lo = g > 1 ? GEAR_TOP_SPEEDS[g - 2] * 0.62 : 0;
    const hi = GEAR_TOP_SPEEDS[g - 1];
    const f  = clamp((v - lo) / (hi - lo), 0, 1);
    return 900 + f * 5600 + this.throttle * 400;
  }

  get state() {
    return {
      x: this.x, z: this.z, y: this.y,
      angle: this.angle,
      speed: this.vx,
      lateral: this.vy,
      yawRate: this.yawRate,
      slip: this.slip,
      rearSlip: this.rearSlip,
      wheelAngle: this.wheelAngle,
      wheelRot: this.wheelRot,
      flying: this.flying,
      odometer: this.odometer,
      braking: this.braking,
      handbrake: this.handbrake,
      throttle: this.throttle,
      impact: this.impact,
      gear: this.gear,
      rpm: this.rpm,
    };
  }
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
