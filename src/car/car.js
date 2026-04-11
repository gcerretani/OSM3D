import {
  CAR_ACCEL, CAR_BRAKE, CAR_FRICTION,
  CAR_MAX_SPEED, CAR_MAX_REVERSE,
  STEER_MAX_ANGLE, STEER_RATE, STEER_RETURN,
} from '../constants.js';

/**
 * Arcade car physics.
 *
 * Coordinate convention (matches Three.js scene):
 *   angle = 0  →  facing +Z (Three.js default "into screen" = south)
 *   angle increases clockwise when viewed from above (+Y)
 *
 * State is accessed via car.state (readonly snapshot).
 */
export class Car {
  constructor() {
    this.x          = 0;
    this.z          = 0;
    this.angle      = 0;   // heading in radians
    this.speed      = 0;   // m/s  (positive = forward)
    this.wheelAngle = 0;   // front wheel steer angle (radians)
    this.wheelRot   = 0;   // cumulative spin (for wheel animation)
    this.elevFn     = null; // optional: elevFn(x, z) → metres
    this.maxSpeed   = CAR_MAX_SPEED; // can be changed at runtime via settings
  }

  reset(x, z, angle = 0) {
    this.x          = x;
    this.z          = z;
    this.angle      = angle;
    this.speed      = 0;
    this.wheelAngle = 0;
    this.wheelRot   = 0;
  }

  /** Physics step. Call once per frame with the elapsed time (seconds). */
  update(dt, input) {
    // 1. Throttle / brake
    if (input.forward) {
      this.speed += CAR_ACCEL * dt;
    } else if (input.backward) {
      if (this.speed > 0.5) {
        // Braking while moving forward
        this.speed -= CAR_BRAKE * dt;
      } else {
        // Reversing
        this.speed -= CAR_ACCEL * 0.7 * dt;
      }
    }

    // 2. Friction (frame-rate independent exponential decay)
    //    speed *= e^(-FRICTION * dt)   ≈  (1 - FRICTION * dt) for small dt
    this.speed *= Math.exp(-CAR_FRICTION * dt);

    // 3. Clamp speed
    this.speed = Math.max(CAR_MAX_REVERSE, Math.min(this.maxSpeed, this.speed));

    // 4. Dead-zone — stop micro-oscillation
    if (Math.abs(this.speed) < 0.04) this.speed = 0;

    // 5. Steering — move wheel toward target angle
    // Increasing angle = CCW from above = turning left, so:
    //   left  → positive wheelAngle → angle increases → turns left  ✓
    //   right → negative wheelAngle → angle decreases → turns right ✓
    const targetWheelAngle = input.left  ?  STEER_MAX_ANGLE
                           : input.right ? -STEER_MAX_ANGLE
                           : 0;

    const delta    = targetWheelAngle - this.wheelAngle;
    const rate     = input.left || input.right ? STEER_RATE : STEER_RETURN;
    const maxDelta = rate * dt;
    this.wheelAngle += Math.sign(delta) * Math.min(Math.abs(delta), maxDelta);

    // 6. Yaw — turn rate scales with speed so the car can't spin in place
    const speedNorm = Math.abs(this.speed) / this.maxSpeed;
    const turnRate  = this.wheelAngle * 2.0 * Math.min(speedNorm, 1);
    const dir       = this.speed >= 0 ? 1 : -1;
    this.angle     += turnRate * dir * dt;

    // 7. Slope gravity — probe terrain 3 m ahead and behind
    if (this.elevFn) {
      const sinA   = Math.sin(this.angle);
      const cosA   = Math.cos(this.angle);
      const PROBE  = 3; // metres
      const hFront = this.elevFn(this.x + sinA * PROBE, this.z + cosA * PROBE);
      const hBack  = this.elevFn(this.x - sinA * PROBE, this.z - cosA * PROBE);
      // slope > 0 = going uphill in the forward direction
      const slope  = (hFront - hBack) / (PROBE * 2);
      // gravity decelerates uphill travel, accelerates downhill
      this.speed  -= 9.81 * slope * dt;
    }

    // 8. Position integration
    this.x += Math.sin(this.angle) * this.speed * dt;
    this.z += Math.cos(this.angle) * this.speed * dt;

    // 9. Wheel spin animation
    const WHEEL_RADIUS = 0.35;
    this.wheelRot += (this.speed * dt) / WHEEL_RADIUS;
  }

  /** Immutable state snapshot used by carMesh, camera, HUD. */
  get state() {
    return {
      x:          this.x,
      z:          this.z,
      angle:      this.angle,
      speed:      this.speed,
      wheelAngle: this.wheelAngle,
      wheelRot:   this.wheelRot,
    };
  }
}
