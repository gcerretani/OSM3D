import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAR_CG_FRONT, CAR_CG_REAR, CAR_TRACK, WHEEL_RADIUS } from '../constants.js';

const W = 1.86;            // body width
const LEN_F = 2.30, LEN_R = 2.36;
const ZF = CAR_CG_FRONT, ZR = -CAR_CG_REAR;   // axle positions (z forward)
const XW = CAR_TRACK / 2;
const ARCH = WHEEL_RADIUS + 0.07;

/**
 * Procedural sports saloon.
 *  Body: side silhouette with real wheel arches, extruded with a generous
 *  bevel, then shaped in plan (tapered nose / tail) and section (tumblehome),
 *  clear-coated paint reflecting the sky. Glass cabin with painted roof,
 *  LED headlights + DRL, full-width tail light bar, grille, mirrors, plate,
 *  exhausts. Wheels: profiled tyres, multi-spoke alloys, discs and calipers.
 *  Suspension: body pitch/roll follow the physics accelerations through a
 *  spring-damper; each wheel spins at its own speed (wheelspin / lock-up
 *  visible); a soft contact shadow grounds the car on any surface.
 */
export class CarMesh {
  constructor(color = 0x0e3f8f) {
    this.group = new THREE.Group();   // yaw + terrain pitch
    this.body  = new THREE.Group();   // suspension roll / pitch
    this.group.add(this.body);
    this._frontPivots = [];
    this._wheels = [];
    this._roll = 0; this._rollV = 0; this._pitch = 0; this._pitchV = 0;
    this._build(color);
  }

  setColor(hex) { this.paint.color.setHex(hex); }

  _build(color) {
    this.paint = new THREE.MeshPhysicalMaterial({
      color, metalness: 0.6, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.03,
    });
    const glass = new THREE.MeshPhysicalMaterial({
      color: 0x0a0e12, metalness: 0.2, roughness: 0.03, envMapIntensity: 1.8, clearcoat: 1,
    });
    const black = new THREE.MeshStandardMaterial({ color: 0x0c0c0e, roughness: 0.55, metalness: 0.2 });
    const satin = new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.35, metalness: 0.6 });
    const chrome = new THREE.MeshStandardMaterial({ color: 0xd8dce0, roughness: 0.12, metalness: 1 });

    // ── Lower body: side silhouette with arches ─────────────────────────
    const bottom = 0.30;
    const pts = [];
    // rear bumper bottom → rear arch → sill → front arch → front bumper (z grows)
    pts.push([-LEN_R + 0.10, bottom + 0.06], [-LEN_R + 0.25, bottom]);
    const archPts = (zc) => {
      for (let i = 0; i <= 16; i++) {
        const a = Math.PI - Math.PI * (i / 16);        // left → right over the top
        pts.push([zc + Math.cos(a) * ARCH, WHEEL_RADIUS + Math.sin(a) * ARCH]);
      }
    };
    pts.push([ZR - ARCH - 0.02, bottom]);
    archPts(ZR);
    pts.push([ZR + ARCH + 0.02, bottom], [ZF - ARCH - 0.02, bottom]);
    archPts(ZF);
    pts.push([ZF + ARCH + 0.02, bottom], [LEN_F - 0.22, bottom + 0.02]);
    // nose
    pts.push([LEN_F - 0.08, 0.38], [LEN_F - 0.02, 0.50], [LEN_F - 0.06, 0.62], [LEN_F - 0.30, 0.74]);
    // bonnet rising to the windscreen base, beltline, boot
    pts.push([1.40, 0.84], [0.95, 0.90], [-0.20, 0.95], [-1.55, 0.99], [-1.95, 1.00]);
    pts.push([-LEN_R + 0.16, 0.97], [-LEN_R + 0.04, 0.88], [-LEN_R, 0.62], [-LEN_R + 0.06, 0.40]);
    const bodyGeo = extrudeSide(pts, W, 0.13, (x, y, z) => {
      // plan taper at the nose / tail and tumblehome above the beltline
      const plan = 1 - 0.12 * smooth(1.4, LEN_F + 0.1, z) - 0.10 * smooth(1.5, LEN_R + 0.1, -z);
      const tumble = 1 - 0.05 * smooth(0.7, 1.0, y);
      return [x * plan * tumble, y, z];
    });
    const bodyMesh = new THREE.Mesh(bodyGeo, this.paint);
    bodyMesh.castShadow = true; bodyMesh.receiveShadow = true;
    this.body.add(bodyMesh);
    // Details sit on the real body surface (found by ray casts), facing outwards
    const ray = new THREE.Raycaster();
    bodyMesh.updateMatrixWorld();
    const onSurface = (obj, x, y, dir, out = 0.005) => {
      ray.set(new THREE.Vector3(x, y, dir * 5), new THREE.Vector3(0, 0, -dir));
      const hit = ray.intersectObject(bodyMesh)[0];
      if (!hit) { obj.position.set(x, y, dir * 2.3); return obj; }
      const n = hit.face.normal.clone();
      obj.position.copy(hit.point).addScaledVector(n, out);
      obj.lookAt(obj.position.clone().add(n));
      return obj;
    };

    // Wheel-well liners (dark) so the arches read as openings
    const linerGeo = new THREE.CylinderGeometry(ARCH - 0.01, ARCH - 0.01, W - 0.30, 20, 1, true, 0, Math.PI)
      .rotateZ(Math.PI / 2);
    for (const z of [ZF, ZR]) {
      const liner = new THREE.Mesh(linerGeo, new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 1, side: THREE.BackSide }));
      liner.position.set(0, WHEEL_RADIUS, z);
      this.body.add(liner);
    }

    // ── Cabin: glass greenhouse + painted roof ───────────────────────────
    const cabin = [[1.00, 0.90], [0.05, 1.36], [-0.95, 1.38], [-1.80, 0.99]];
    const cabinGeo = extrudeSide(cabin, W - 0.26, 0.07, (x, y, z) => [x * (1 - 0.17 * smooth(0.95, 1.38, y)), y, z]);
    const cabinMesh = new THREE.Mesh(cabinGeo, glass);
    cabinMesh.castShadow = true;
    this.body.add(cabinMesh);
    const roofGeo = extrudeSide([[0.0, 1.355], [-0.92, 1.37], [-0.90, 1.42], [0.0, 1.41]], W - 0.56, 0.04, (x, y, z) => [x, y, z]);
    const roof = new THREE.Mesh(roofGeo, this.paint);
    roof.castShadow = true;
    this.body.add(roof);
    // B-pillars
    for (const sx of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.42, 0.10), black);
      p.position.set(sx * (W / 2 - 0.215), 1.13, -0.42);
      p.rotation.z = sx * 0.17;
      this.body.add(p);
    }

    // ── Front: grille, splitter, lights ──────────────────────────────────
    const grille = onSurface(new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.17), satin), 0, 0.47, 1, 0.006);
    const intake = onSurface(new THREE.Mesh(new THREE.PlaneGeometry(1.35, 0.09), black), 0, 0.37, 1, 0.006);
    this.body.add(grille, intake);

    this._headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4e6, emissiveIntensity: 0.3, roughness: 0.1 });
    this._drlMat  = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xf2f6ff, emissiveIntensity: 2.5 });
    this._tailMat = new THREE.MeshStandardMaterial({ color: 0x3a0000, emissive: 0xe00800, emissiveIntensity: 0.6, roughness: 0.2 });
    this._revMat  = new THREE.MeshStandardMaterial({ color: 0x777777, emissive: 0xffffff, emissiveIntensity: 0 });
    for (const sx of [-1, 1]) {
      const housing = onSurface(new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.12), satin), sx * 0.58, 0.635, 1, 0.006);
      const lens = onSurface(new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.06), this._headMat), sx * 0.62, 0.64, 1, 0.009);
      const drl = onSurface(new THREE.Mesh(new THREE.PlaneGeometry(0.40, 0.018), this._drlMat), sx * 0.58, 0.595, 1, 0.009);
      this.body.add(housing, lens, drl);
    }
    // Rear: full-width light bar, reversing lights, plate, exhausts, diffuser
    this.body.add(onSurface(new THREE.Mesh(new THREE.PlaneGeometry(W - 0.40, 0.05), this._tailMat), 0, 0.86, -1, 0.006));
    for (const sx of [-1, 1]) {
      const tl = onSurface(new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.11), this._tailMat), sx * 0.62, 0.84, -1, 0.008);
      const rl = onSurface(new THREE.Mesh(new THREE.PlaneGeometry(0.10, 0.045), this._revMat), sx * 0.36, 0.76, -1, 0.008);
      const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.16, 12).rotateX(Math.PI / 2), chrome);
      onSurface(ex, sx * 0.55, 0.38, -1, -0.03);
      this.body.add(tl, rl, ex);
    }
    const plateMat = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.4 });
    this.body.add(
      onSurface(new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.11), plateMat), 0, 0.43, 1, 0.012),
      onSurface(new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.11), plateMat), 0, 0.62, -1, 0.012),
      onSurface(new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.08), black), 0, 0.36, -1, 0.006));

    // Mirrors
    for (const sx of [-1, 1]) {
      const mir = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 8).scale(1.1, 0.7, 0.8), this.paint);
      mir.position.set(sx * (W / 2 - 0.02), 1.0, 0.86);
      this.body.add(mir);
    }

    // ── Headlight beams (night) ──────────────────────────────────────────
    this.headlights = [];
    for (const sx of [-1, 1]) {
      const spot = new THREE.SpotLight(0xfff1dc, 0, 95, 0.40, 0.5, 1.4);
      spot.position.set(sx * 0.6, 0.72, LEN_F - 0.1);
      spot.target.position.set(sx * 1.4, -0.6, 24);
      this.body.add(spot, spot.target);
      this.headlights.push(spot);
    }

    // ── Wheels ───────────────────────────────────────────────────────────
    const R = WHEEL_RADIUS, TW = 0.235;
    // Tyre: lathe of a rounded section (tread + sidewalls)
    const prof = [];
    for (let i = 0; i <= 12; i++) {
      const a = -Math.PI / 2 + Math.PI * (i / 12);
      prof.push(new THREE.Vector2(R - 0.075 + Math.cos(a) * 0.075, Math.sin(a) * TW / 2));
    }
    prof.unshift(new THREE.Vector2(R * 0.70, -TW / 2));
    prof.push(new THREE.Vector2(R * 0.70, TW / 2));
    const tyreGeo = new THREE.LatheGeometry(prof, 32).rotateZ(Math.PI / 2);
    const tyreMat = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.9 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xa9aeb5, metalness: 1, roughness: 0.25 });
    const discMat = new THREE.MeshStandardMaterial({ color: 0x6d6f72, metalness: 0.9, roughness: 0.45 });
    const caliperMat = new THREE.MeshStandardMaterial({ color: 0xc0141a, roughness: 0.4 });
    const barrel = new THREE.CylinderGeometry(R * 0.70, R * 0.70, TW * 0.9, 24, 1, true).rotateZ(Math.PI / 2);
    const hub = new THREE.CylinderGeometry(0.06, 0.06, 0.05, 12).rotateZ(Math.PI / 2);
    const spoke = new THREE.BoxGeometry(0.03, 0.045, R * 0.62).translate(0, 0, R * 0.33);
    const disc = new THREE.CylinderGeometry(R * 0.58, R * 0.58, 0.03, 24).rotateZ(Math.PI / 2);

    for (const [x, z, front] of [[XW, ZF, true], [-XW, ZF, true], [XW, ZR, false], [-XW, ZR, false]]) {
      const side = Math.sign(x);
      const pivot = new THREE.Group();          // steering
      pivot.position.set(x, R, z);
      const spin = new THREE.Group();           // rolling
      const tyre = new THREE.Mesh(tyreGeo, tyreMat);
      tyre.castShadow = true;
      spin.add(tyre, new THREE.Mesh(barrel, rimMat));
      const face = new THREE.Group();
      face.position.x = side * TW * 0.32;
      face.add(new THREE.Mesh(hub, chrome));
      for (let k = 0; k < 10; k++) {           // 5 twin spokes
        const sp = new THREE.Mesh(spoke, rimMat);
        sp.rotation.x = (Math.floor(k / 2) / 5) * Math.PI * 2 + (k % 2 ? 0.14 : -0.14);
        face.add(sp);
      }
      spin.add(face);
      pivot.add(spin);
      // Disc and caliper don't spin
      const d = new THREE.Mesh(disc, discMat);
      d.position.x = side * 0.02;
      const cal = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.16, 0.10), caliperMat);
      cal.position.set(side * 0.06, 0.06, front ? -0.13 : 0.13);
      pivot.add(d, cal);
      this.group.add(pivot);
      this._wheels.push(spin);
      if (front) this._frontPivots.push(pivot);
    }

    // ── Contact shadow (soft blob, grounds the car on any surface) ──────
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 4, 32, 32, 32);
    grad.addColorStop(0, 'rgba(0,0,0,0.75)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(W + 0.7, LEN_F + LEN_R + 0.8).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
    blob.position.y = 0.03;
    blob.renderOrder = 1;
    this.group.add(blob);
  }

  /**
   * @param {Object} s        car.state
   * @param {Function} elevFn terrain height
   * @param {Object} env      { night: 0..1, dt }
   */
  sync(s, elevFn, env = {}) {
    const dt = Math.min(env.dt || 1 / 60, 0.05);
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

    // Suspension: spring-damper driven by the physics accelerations
    // (dive under braking, squat under power, roll in corners)
    const tPitch = clamp(-(s.ax ?? 0) * 0.0055, -0.06, 0.06);   // + = nose down
    const tRoll  = clamp((s.ay ?? 0) * 0.0085, -0.075, 0.075);
    const K = 140, C = 16;
    this._pitchV += (K * (tPitch - this._pitch) - C * this._pitchV) * dt;
    this._pitch  += this._pitchV * dt;
    this._rollV  += (K * (tRoll - this._roll) - C * this._rollV) * dt;
    this._roll   += this._rollV * dt;
    this.body.rotation.set(this._pitch, 0, this._roll, 'YXZ');
    this.body.position.y = -Math.abs(this._roll) * 0.25;

    // Wheels: physics order FL, FR, RL, RR; mesh order here +x, −x per axle.
    // +x in the car group is the car's left (group is rotated by angle).
    const rots = s.wheelRots ?? [s.wheelRot, s.wheelRot, s.wheelRot, s.wheelRot];
    for (let i = 0; i < 4; i++) this._wheels[i].rotation.x = rots[i];
    for (const p of this._frontPivots) p.rotation.y = s.wheelAngle;

    // Lamps
    const night = env.night ?? 0;
    this._headMat.emissiveIntensity = 0.3 + night * 7;
    this._tailMat.emissiveIntensity = s.braking ? 2.6 + night * 2 : 0.5 + night * 1.2;
    this._revMat.emissiveIntensity  = s.gear === 'R' ? 5 : 0;
    for (const h of this.headlights) h.intensity = night > 0.25 ? 450 * night : 0;
  }
}

/**
 * Extrude a closed (z, y) side profile across `width` (centred on x = 0) with a
 * rounded bevel, then apply `shape(x, y, z)` to every vertex.
 */
function extrudeSide(pts, width, bevel, shape) {
  const s = new THREE.Shape(pts.map(([z, y]) => new THREE.Vector2(z, y)));
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: width - 2 * bevel, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.8,
    bevelSegments: 5, curveSegments: 6,
  });
  geo.rotateY(-Math.PI / 2);        // shape x → world z, extrude → world −x
  geo.translate((width - 2 * bevel) / 2, 0, 0);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = shape(p.getX(i), p.getY(i), p.getZ(i));
    p.setXYZ(i, x, y, z);
  }
  // Smooth shading across the bevels, crisp only at real creases
  return toCreasedNormals(geo, Math.PI / 5);
}

function smooth(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
