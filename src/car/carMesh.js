import * as THREE from 'three';

const W = 1.82;       // body width
const WHEEL_R = 0.34;

/**
 * Procedural PBR car: extruded rounded body (clear-coated paint that reflects
 * the sky IBL), glass greenhouse, alloy wheels, emissive lamps, real spotlight
 * headlights at night, brake/reverse lights, and body roll/pitch driven by the
 * physics accelerations (suspension feel) while the wheels stay planted.
 */
export class CarMesh {
  constructor(color = 0x0f3d8c) {
    this.group = new THREE.Group();   // yaw + terrain pitch
    this.body  = new THREE.Group();   // roll / pitch from suspension
    this.group.add(this.body);
    this._frontPivots = [];
    this._wheels = [];
    this._prev = null;
    this._roll = 0; this._pitch = 0;
    this._build(color);
  }

  setColor(hex) { this.paint.color.setHex(hex); }

  _build(color) {
    this.paint = new THREE.MeshPhysicalMaterial({
      color, metalness: 0.55, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.04,
    });
    const glass = new THREE.MeshPhysicalMaterial({
      color: 0x0c1014, metalness: 0.1, roughness: 0.04, envMapIntensity: 1.6,
      transparent: true, opacity: 0.88,
    });
    const trim = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.6 });

    // ── Body: side profile (z forward, y up) extruded across the width ─────
    const body = profile([
      [-2.18, 0.36], [2.12, 0.36], [2.26, 0.42], [2.24, 0.70], [2.05, 0.80],
      [1.15, 0.92], [0.78, 0.98], [-1.62, 1.00], [-2.12, 0.96], [-2.24, 0.74], [-2.22, 0.42],
    ], W - 0.16, 0.08);
    const bodyMesh = new THREE.Mesh(body, this.paint);
    bodyMesh.castShadow = bodyMesh.receiveShadow = true;
    this.body.add(bodyMesh);

    // Greenhouse (glass) and painted roof
    const green = profile([[0.80, 0.96], [-1.66, 0.98], [-1.02, 1.40], [0.05, 1.42]], W - 0.42, 0.05);
    const gMesh = new THREE.Mesh(green, glass);
    gMesh.castShadow = true;
    this.body.add(gMesh);
    const roof = profile([[0.02, 1.40], [-1.0, 1.39], [-0.98, 1.45], [0.0, 1.46]], W - 0.40, 0.04);
    this.body.add(new THREE.Mesh(roof, this.paint));

    // Bumpers / sills
    const sill = new THREE.Mesh(new THREE.BoxGeometry(W + 0.02, 0.12, 2.6), trim);
    sill.position.set(0, 0.34, 0);
    this.body.add(sill);

    // Mirrors
    for (const sx of [-1, 1]) {
      const mir = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.12, 0.14), this.paint);
      mir.position.set(sx * (W / 2 + 0.08), 1.02, 0.72);
      this.body.add(mir);
    }

    // ── Lamps ──────────────────────────────────────────────────────────────
    this._headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2dd, emissiveIntensity: 0.2 });
    this._tailMat = new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff1508, emissiveIntensity: 0.4 });
    this._revMat  = new THREE.MeshStandardMaterial({ color: 0x666666, emissive: 0xffffff, emissiveIntensity: 0 });
    for (const sx of [-1, 1]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.11, 0.06), this._headMat);
      hl.position.set(sx * 0.6, 0.72, 2.25);
      hl.rotation.x = -0.35;
      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.12, 0.05), this._tailMat);
      tl.position.set(sx * 0.6, 0.86, -2.22);
      const rl = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, 0.05), this._revMat);
      rl.position.set(sx * 0.3, 0.86, -2.23);
      this.body.add(hl, tl, rl);
    }

    // Headlight beams (only enabled at night)
    this.headlights = [];
    for (const sx of [-1, 1]) {
      const spot = new THREE.SpotLight(0xfff1dc, 0, 90, 0.42, 0.55, 1.4);
      spot.position.set(sx * 0.6, 0.75, 2.2);
      spot.target.position.set(sx * 1.2, -0.6, 22);
      this.body.add(spot, spot.target);
      this.headlights.push(spot);
    }

    // ── Wheels: tyre + alloy rim with spokes ───────────────────────────────
    const tyreGeo = new THREE.CylinderGeometry(WHEEL_R, WHEEL_R, 0.24, 28).rotateZ(Math.PI / 2);
    const rimGeo  = new THREE.CylinderGeometry(WHEEL_R * 0.66, WHEEL_R * 0.66, 0.25, 20).rotateZ(Math.PI / 2);
    const spokeGeo = new THREE.BoxGeometry(0.255, 0.05, WHEEL_R * 1.2);
    const tyreMat = new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.92 });
    const rimMat  = new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 1, roughness: 0.28 });

    for (const [x, z, front] of [[-0.86, 1.38, true], [0.86, 1.38, true], [-0.86, -1.32, false], [0.86, -1.32, false]]) {
      const wheel = new THREE.Group();
      const tyre = new THREE.Mesh(tyreGeo, tyreMat);
      tyre.castShadow = true;
      wheel.add(tyre, new THREE.Mesh(rimGeo, rimMat));
      for (let k = 0; k < 5; k++) {
        const sp = new THREE.Mesh(spokeGeo, rimMat);
        sp.rotation.x = (k / 5) * Math.PI;
        wheel.add(sp);
      }
      const pivot = new THREE.Group();
      pivot.position.set(x, WHEEL_R, z);
      pivot.add(wheel);
      this.group.add(pivot);
      this._wheels.push(wheel);
      if (front) this._frontPivots.push(pivot);
    }
  }

  /**
   * @param {Object} s        car.state
   * @param {Function} elevFn terrain height
   * @param {Object} env      { night: 0..1, dt }
   */
  sync(s, elevFn, env = {}) {
    const dt = env.dt || 1 / 60;
    const sinA = Math.sin(s.angle), cosA = Math.cos(s.angle);
    const ground = elevFn ? elevFn(s.x, s.z) : 0;

    // Terrain pitch and roll from four probes
    let pitch = 0, roll = 0;
    if (!s.flying && elevFn) {
      const P = 1.4, Q = 0.8;
      const hF = elevFn(s.x + sinA * P, s.z + cosA * P), hB = elevFn(s.x - sinA * P, s.z - cosA * P);
      const hL = elevFn(s.x + cosA * Q, s.z - sinA * Q), hR = elevFn(s.x - cosA * Q, s.z + sinA * Q);
      pitch = Math.atan2(hB - hF, 2 * P);
      roll  = Math.atan2(hL - hR, 2 * Q);
    }
    this.group.rotation.order = 'YXZ';
    this.group.position.set(s.x, ground + (s.flying ? s.y : 0), s.z);
    this.group.rotation.set(pitch, s.angle, roll);

    // Suspension: body leans against lateral accel, dives under braking
    if (this._prev && dt > 0) {
      const ax = (s.speed - this._prev.speed) / dt;           // longitudinal
      const ay = s.speed * (s.yawRate ?? 0);                   // lateral (centripetal)
      const tRoll  = clamp(ay * 0.011, -0.07, 0.07);
      const tPitch = clamp(-ax * 0.006, -0.05, 0.05);          // + = nose down
      const k = 1 - Math.exp(-8 * dt);
      this._roll  += (tRoll  - this._roll)  * k;
      this._pitch += (tPitch - this._pitch) * k;
    }
    this._prev = { speed: s.speed };
    this.body.rotation.set(this._pitch, 0, this._roll, 'YXZ');

    for (const w of this._wheels) w.rotation.x = s.wheelRot;
    for (const p of this._frontPivots) p.rotation.y = s.wheelAngle;

    // Lamps
    const night = env.night ?? 0;
    this._headMat.emissiveIntensity = 0.3 + night * 6;
    this._tailMat.emissiveIntensity = (s.braking ? 6 : 0.4 + night * 1.6);
    this._revMat.emissiveIntensity  = s.speed < -0.3 ? 4 : 0;
    for (const h of this.headlights) h.intensity = night > 0.25 ? 450 * night : 0;
  }
}

/** Extrude a closed (z, y) side profile across the car width, centred on x = 0. */
function profile(pts, width, bevel) {
  const shape = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, curveSegments: 4,
  });
  geo.rotateY(-Math.PI / 2);          // shape x → world z, extrude z → world −x
  geo.translate(width / 2, 0, 0);
  geo.computeVertexNormals();
  return geo;
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
