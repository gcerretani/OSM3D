import * as THREE from 'three';

const ZOOM_MIN = 0.25, ZOOM_MAX = 5.0;

/** Camera presets: distance/height behind the car, look-at height, FOV. */
const MODES = [
  { name: 'Chase',   dist: 7.5,  h: 2.6, look: 1.1, fov: 62, stiff: 7 },
  { name: 'Far',     dist: 16,   h: 7,   look: 1.2, fov: 60, stiff: 4 },
  { name: 'Hood',    dist: -0.6, h: 1.45, look: 1.35, fov: 72, stiff: 40, rigid: true },
  { name: 'Bumper',  dist: -2.4, h: 0.65, look: 0.7, fov: 78, stiff: 60, rigid: true },
  { name: 'Drone',   dist: 0.01, h: 70,  look: 0,   fov: 55, stiff: 3, top: true },
];

/**
 * Third-person / first-person follow camera.
 * Chase cameras track the *velocity* direction blended with the heading, so
 * drifts are framed like a real chase car; FOV widens with speed; impacts shake.
 */
export function createCamera() {
  const threeCamera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.3, 2400);

  const pos = new THREE.Vector3(0, 5, -10), look = new THREE.Vector3();
  const desiredPos = new THREE.Vector3(), desiredLook = new THREE.Vector3();
  let first = true, zoom = 1, modeIdx = 0, camYaw = 0, shake = 0, t = 0;

  const setZoom = (f) => { zoom = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, f)); };

  function update(s, dt, elevFn) {
    t += dt;
    const m = MODES[modeIdx];
    const ground = elevFn ? elevFn(s.x, s.z) : 0;
    const carY = ground + (s.y ?? 0);

    // Yaw to frame: blend heading with travel direction when sliding
    const vxw = Math.sin(s.angle) * s.speed + Math.cos(s.angle) * (s.lateral ?? 0);
    const vzw = Math.cos(s.angle) * s.speed - Math.sin(s.angle) * (s.lateral ?? 0);
    const vel = Math.hypot(vxw, vzw);
    let target = s.angle;
    if (!m.rigid && vel > 3 && s.speed > 0) {
      const velYaw = Math.atan2(vxw, vzw);
      target = s.angle + angDiff(velYaw, s.angle) * 0.6;
    }
    if (first) camYaw = target;
    camYaw += angDiff(target, camYaw) * Math.min(1, dt * (m.rigid ? 60 : 5));

    const sinA = Math.sin(m.rigid ? s.angle : camYaw), cosA = Math.cos(m.rigid ? s.angle : camYaw);
    const z = m.rigid ? 1 : zoom;
    const dist = m.dist * z, h = m.h * z;

    if (m.top) {
      desiredPos.set(s.x - sinA * 0.01, carY + h, s.z - cosA * 0.01);
      desiredLook.set(s.x, carY, s.z);
    } else {
      const camGround = elevFn ? elevFn(s.x - sinA * dist, s.z - cosA * dist) : 0;
      desiredPos.set(s.x - sinA * dist, Math.max(carY + h, camGround + 0.6), s.z - cosA * dist);
      const ahead = m.rigid ? 30 : 6;
      desiredLook.set(s.x + sinA * ahead, carY + m.look * (m.rigid ? 1 : Math.max(0.6, z)), s.z + cosA * ahead);
    }

    if (first || m.rigid) {
      pos.copy(desiredPos); look.copy(desiredLook); first = false;
    } else {
      const k = 1 - Math.exp(-m.stiff * dt);
      pos.lerp(desiredPos, k);
      look.lerp(desiredLook, 1 - Math.exp(-m.stiff * 1.6 * dt));
    }

    // Impact + road-speed shake
    shake = Math.max(shake * Math.exp(-6 * dt), Math.min(1, (s.impact ?? 0) / 12));
    const rumble = Math.min(1, vel / 60) * 0.02 + shake * 0.35;
    const sx = Math.sin(t * 37.1) * rumble, sy = Math.sin(t * 43.7 + 1) * rumble;

    threeCamera.position.set(pos.x + sx, pos.y + sy, pos.z);
    threeCamera.lookAt(look);

    const fov = m.fov + Math.min(14, vel * 0.22);
    if (Math.abs(threeCamera.fov - fov) > 0.05) {
      threeCamera.fov += (fov - threeCamera.fov) * Math.min(1, dt * 3);
      threeCamera.updateProjectionMatrix();
    }
  }

  return {
    threeCamera, update, setZoom,
    adjustZoom(d) { setZoom(zoom * (1 + d)); },
    cycleMode() { modeIdx = (modeIdx + 1) % MODES.length; first = true; return MODES[modeIdx].name; },
    get modeName() { return MODES[modeIdx].name; },
    get isInterior() { return !!MODES[modeIdx].rigid; },
    shiftOrigin(dx, dz) { pos.x -= dx; pos.z -= dz; look.x -= dx; look.z -= dz; },
    get zoomFactor() { return zoom; },
  };
}

function angDiff(a, b) { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }
