import * as THREE from 'three';

const ZOOM_MIN = 0.5, ZOOM_MAX = 4.0;

/**
 * Camera presets.
 *  dist/h  : offset behind / above the car (chase), or eye position (rigid)
 *  freq    : spring natural frequency (Hz-ish) — lower = lazier, more "weight"
 *  gLag    : how much longitudinal g pushes the camera back / forward (m per m/s²)
 */
const MODES = [
  { name: 'Inseguimento',  dist: 6.2,  h: 2.0,  look: 1.0, fov: 64, freq: 3.2, gLag: 0.11, ahead: 7 },
  { name: 'Lontana',       dist: 11,   h: 3.6,  look: 1.2, fov: 58, freq: 2.2, gLag: 0.16, ahead: 10 },
  { name: 'Cofano',        dist: -0.9, h: 1.32, look: 1.2, fov: 74, rigid: true },
  { name: 'Paraurti',      dist: -2.45, h: 0.55, look: 0.6, fov: 80, rigid: true },
  { name: 'TV',            tv: true, fov: 40 },
  { name: 'Drone',         top: true, h: 60, fov: 55, freq: 1.5 },
];

/**
 * Game-style follow camera:
 *  - critically damped springs (no jitter, no overshoot) with g-force lag:
 *    accelerating pulls the camera back, braking lets the car come closer
 *  - frames the direction of travel during drifts, looks into the corner
 *  - leans slightly with lateral g; FOV widens with speed; impact shake
 *  - avoids walls: pulled in front of buildings that would block the view
 *  - free look: drag with mouse / finger, re-centres by itself; B = look back
 *  - "TV" mode: trackside cameras that hand over as the car drives past
 */
export function createCamera() {
  const cam = new THREE.PerspectiveCamera(64, window.innerWidth / window.innerHeight, 0.25, 2400);

  const pos = new THREE.Vector3(0, 5, -10), vel = new THREE.Vector3();
  const look = new THREE.Vector3(), lookVel = new THREE.Vector3();
  const want = new THREE.Vector3(), wantLook = new THREE.Vector3();
  let first = true, zoom = 1, modeIdx = 0, yaw = 0, yawVel = 0, roll = 0, shake = 0, t = 0;
  let orbitYaw = 0, orbitPitch = 0, orbitIdle = 99, lookBack = false;
  let tvPoint = null, tvBlocked = 0;
  let grid = null, roadPoint = null;

  const setZoom = (f) => { zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, f)); };

  /** Critically damped spring step (Unity-style SmoothDamp, framerate independent). */
  function damp(cur, target, v, freq, dt) {
    const w = 2 * Math.PI * freq * 0.35;
    const x = w * dt, e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const ch = cur - target;
    const tmp = (v + w * ch) * dt;
    const nv = (v - w * tmp) * e;
    return [target + (ch + tmp) * e, nv];
  }
  function dampVec(p, v, target, freq, dt) {
    for (const k of ['x', 'y', 'z']) { const [a, b] = damp(p[k], target[k], v[k], freq, dt); p[k] = a; v[k] = b; }
  }

  /** Shorten the boom if a wall is between the car and the camera. */
  function avoidWalls(cx, cz, px, pz) {
    if (!grid) return 1;
    const dx = px - cx, dz = pz - cz;
    let best = 1;
    grid.forEachNear((cx + px) / 2, (cz + pz) / 2, Math.hypot(dx, dz) / 2 + 1, (s) => {
      const ex = s.bx - s.ax, ez = s.bz - s.az;
      const den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-6) return;
      const ux = s.ax - cx, uz = s.az - cz;
      const tt = (ux * ez - uz * ex) / den, u = (ux * dz - uz * dx) / den;
      if (tt > 0.05 && tt < best && u >= 0 && u <= 1) best = tt;
    });
    return best;
  }

  function update(s, dt, elevFn) {
    if (dt <= 0) return;
    t += dt;
    const m = MODES[modeIdx];
    const ground = elevFn ? elevFn(s.x, s.z) : 0;
    const carY = ground + (s.y ?? 0);
    const sa = Math.sin(s.angle), ca = Math.cos(s.angle);
    const vxw = sa * s.speed + ca * (s.lateral ?? 0);
    const vzw = ca * s.speed - sa * (s.lateral ?? 0);
    const v = Math.hypot(vxw, vzw);
    orbitIdle += dt;

    // Heading to frame: between the car's nose and its direction of travel
    let target = s.angle;
    if (v > 3 && s.speed > 0) target = s.angle + angDiff(Math.atan2(vxw, vzw), s.angle) * 0.55;
    if (s.speed < -1) target = s.angle; // reversing: stay behind the car
    if (first) yaw = target;
    [yaw, yawVel] = damp(yaw, yaw + angDiff(target, yaw), yawVel, m.freq ? m.freq * 1.4 : 30, dt);
    // Free look re-centres when driving and idle for a moment
    if (orbitIdle > 1.6 && v > 2) {
      orbitYaw *= Math.exp(-2.5 * dt); orbitPitch *= Math.exp(-2.5 * dt);
    }
    const viewYaw = yaw + orbitYaw + (lookBack ? Math.PI : 0);
    const sy = Math.sin(viewYaw), cy = Math.cos(viewYaw);

    let fov = m.fov;
    if (m.rigid) {
      // Fixed to the body (plus a touch of the suspension motion)
      const pitch = -(s.ax ?? 0) * 0.004;
      const fwd = -m.dist;
      want.set(s.x + sa * fwd, carY + m.h + pitch * 2, s.z + ca * fwd);
      wantLook.set(s.x + sa * (fwd + 30) + (lookBack ? -sa * 60 : 0), carY + m.look + pitch * 30, s.z + ca * (fwd + 30) + (lookBack ? -ca * 60 : 0));
      if (lookBack) { wantLook.set(s.x - sa * 30, carY + m.look, s.z - ca * 30); }
      pos.copy(want); look.copy(wantLook); vel.set(0, 0, 0);
      fov += Math.min(16, v * 0.25);
    } else if (m.tv) {
      // Trackside camera: on the road ahead (beside the carriageway), with a
      // clear view of the car; handed over when far away or blocked
      const blocked = tvPoint && avoidWalls(tvPoint.x, tvPoint.z, s.x, s.z) < 0.97;
      if (blocked) tvBlocked += dt; else tvBlocked = 0;
      if (!tvPoint || first || tvBlocked > 0.4 || Math.hypot(tvPoint.x - s.x, tvPoint.z - s.z) > 70) {
        tvPoint = null;
        const lead = Math.max(25, v * 2.2);
        for (let k = 0; k < 8 && !tvPoint; k++) {
          const d = lead * (1 - k * 0.08), side = (k % 2 ? -1 : 1) * (5 + Math.random() * 4);
          let cx = s.x + sa * d + ca * side, cz = s.z + ca * d - sa * side;
          const r = roadPoint?.(cx, cz);
          if (r) { const off = (k % 2 ? -1 : 1) * 4.5; cx = r.x + Math.cos(r.angle) * off; cz = r.z - Math.sin(r.angle) * off; }
          if (avoidWalls(cx, cz, s.x, s.z) >= 0.97) tvPoint = { x: cx, z: cz, y: (elevFn ? elevFn(cx, cz) : 0) + 1.4 + Math.random() * 2.5 };
        }
        // Nowhere visible at street level: a high crane shot behind the car
        if (!tvPoint) tvPoint = { x: s.x - sa * 18, z: s.z - ca * 18, y: carY + 14 };
        pos.set(tvPoint.x, tvPoint.y, tvPoint.z); look.set(s.x, carY + 0.8, s.z); vel.set(0, 0, 0); lookVel.set(0, 0, 0);
        tvBlocked = 0;
      }
      wantLook.set(s.x + vxw * 0.25, carY + 0.8, s.z + vzw * 0.25);
      dampVec(look, lookVel, wantLook, 2.5, dt);
      const dist = Math.hypot(tvPoint.x - s.x, tvPoint.z - s.z);
      fov = THREE.MathUtils.clamp(2 * Math.atan(5.5 / Math.max(dist, 1)) * 180 / Math.PI, 12, 70);
    } else if (m.top) {
      want.set(s.x - sy * 0.01, carY + m.h * zoom, s.z - cy * 0.01);
      wantLook.set(s.x, carY, s.z);
      if (first) { pos.copy(want); look.copy(wantLook); }
      dampVec(pos, vel, want, m.freq, dt);
      look.copy(wantLook);
    } else {
      // Chase: boom behind the car, longer with speed and under acceleration
      const gBack = THREE.MathUtils.clamp((s.ax ?? 0) * m.gLag, -0.8, 1.2);
      const dist = (m.dist + Math.min(2.2, v * 0.035) + gBack) * zoom;
      const height = m.h * zoom + Math.max(0, orbitPitch) * dist * 0.9;
      let px = s.x - sy * dist, pz = s.z - cy * dist;
      // Walls: pull the camera in (and up a bit) rather than looking through them
      const f = avoidWalls(s.x, s.z, px, pz);
      let hExtra = 0;
      if (f < 1) { const k = Math.max(0.25, f - 0.08); px = s.x - sy * dist * k; pz = s.z - cy * dist * k; hExtra = (1 - k) * 1.5; }
      const camGround = elevFn ? elevFn(px, pz) : 0;
      want.set(px, Math.max(carY + height + hExtra, camGround + 0.5), pz);
      // Look into the corner: aim ahead along the path the car is turning on
      const yr = s.yawRate ?? 0;
      const aheadD = m.ahead * Math.max(0.6, zoom);
      const turn = THREE.MathUtils.clamp(yr * 0.35, -0.5, 0.5);
      wantLook.set(
        s.x + Math.sin(viewYaw + turn) * aheadD,
        carY + m.look * Math.max(0.7, zoom) - Math.min(0, orbitPitch) * 3,
        s.z + Math.cos(viewYaw + turn) * aheadD);
      if (first) { pos.copy(want); look.copy(wantLook); vel.set(0, 0, 0); lookVel.set(0, 0, 0); }
      // Stiffer horizontally than vertically: bumps don't shake the view
      const fy = pos.y;
      dampVec(pos, vel, want, m.freq * (orbitIdle < 0.3 ? 4 : 1), dt);
      pos.y = fy; { const [a, b] = damp(fy, want.y, vel.y, m.freq * 0.8, dt); pos.y = a; vel.y = b; }
      dampVec(look, lookVel, wantLook, m.freq * 2.2, dt);
      fov += Math.min(16, v * 0.24);
    }
    first = false;

    // Lean with lateral g (subtle), shake on impacts and at high speed
    const targetRoll = m.rigid ? -(s.ay ?? 0) * 0.006 : -(s.ay ?? 0) * 0.004;
    roll += (targetRoll - roll) * Math.min(1, dt * 4);
    shake = Math.max(shake * Math.exp(-7 * dt), Math.min(1, (s.impact ?? 0) / 10));
    const rumble = (m.rigid ? 0.012 : 0.006) * Math.min(1, v / 45) + shake * 0.3;
    const sx = (Math.sin(t * 41.3) + Math.sin(t * 23.1)) * 0.5 * rumble;
    const sv = (Math.sin(t * 37.7 + 1) + Math.sin(t * 19.9)) * 0.5 * rumble;

    cam.position.set(pos.x + sx, pos.y + sv, pos.z);
    cam.up.set(0, 1, 0);
    cam.lookAt(look);
    cam.rotateZ(roll);

    if (Math.abs(cam.fov - fov) > 0.05) {
      cam.fov += (fov - cam.fov) * Math.min(1, dt * (m.tv ? 6 : 3));
      cam.updateProjectionMatrix();
    }
  }

  /** Mouse / single-finger drag on the 3D view orbits the camera. */
  function attachInput(dom) {
    let id = null, lx = 0, ly = 0;
    const down = new Set(); // pinch-zoom (two fingers) must not orbit
    dom.addEventListener('pointerdown', (e) => {
      down.add(e.pointerId);
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      id = down.size === 1 ? e.pointerId : null; lx = e.clientX; ly = e.clientY;
    });
    window.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id || down.size > 1) return;
      const dx = e.clientX - lx, dy = e.clientY - ly; lx = e.clientX; ly = e.clientY;
      orbitYaw -= dx * 0.008;
      orbitPitch = THREE.MathUtils.clamp(orbitPitch + dy * 0.004, -0.3, 1.2);
      orbitIdle = 0;
    });
    const end = (e) => { down.delete(e.pointerId); if (e.pointerId === id) id = null; };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('keydown', (e) => { if (e.code === 'KeyB' && !/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) lookBack = true; });
    window.addEventListener('keyup', (e) => { if (e.code === 'KeyB') lookBack = false; });
  }

  return {
    threeCamera: cam, update, setZoom, attachInput,
    adjustZoom(d) { setZoom(zoom * (1 + d)); },
    cycleMode() { modeIdx = (modeIdx + 1) % MODES.length; first = true; tvPoint = null; orbitYaw = 0; orbitPitch = 0; return MODES[modeIdx].name; },
    get modeName() { return MODES[modeIdx].name; },
    get isInterior() { return !!MODES[modeIdx].rigid; },
    set grid(g) { grid = g; },
    set roadPoint(f) { roadPoint = f; },
    setLookBack(v) { lookBack = v; },
    shiftOrigin(dx, dz) {
      pos.x -= dx; pos.z -= dz; look.x -= dx; look.z -= dz;
      if (tvPoint) { tvPoint.x -= dx; tvPoint.z -= dz; }
    },
    get zoomFactor() { return zoom; },
  };
}

function angDiff(a, b) { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }
