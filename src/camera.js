import * as THREE from 'three';

const CAMERA_HEIGHT   = 8;    // metres above car
const CAMERA_DISTANCE = 16;   // metres behind car
const POS_LERP_K      = 0.08; // smoothing constant (per-60fps-frame)
const LOOK_LERP_K     = 0.12;

/**
 * Third-person follow camera.
 * Returns { threeCamera, update(carState, dt) }.
 */
export function createCamera() {
  const threeCamera = new THREE.PerspectiveCamera(
    60,
    window.innerWidth / window.innerHeight,
    0.5,
    2000,
  );

  const currentPos  = new THREE.Vector3(0, CAMERA_HEIGHT, CAMERA_DISTANCE);
  const currentLook = new THREE.Vector3(0, 1, 0);
  const desiredPos  = new THREE.Vector3();
  const desiredLook = new THREE.Vector3();
  let   firstFrame  = true;

  function update(carState, dt) {
    const { x, z, angle } = carState;
    const sinA = Math.sin(angle), cosA = Math.cos(angle);

    // Desired position: behind and above car
    desiredPos.set(
      x - sinA * CAMERA_DISTANCE,
      CAMERA_HEIGHT,
      z - cosA * CAMERA_DISTANCE,
    );

    // Look-at point: slightly in front of car, at bumper height
    desiredLook.set(
      x + sinA * 5,
      1.2,
      z + cosA * 5,
    );

    if (firstFrame) {
      currentPos.copy(desiredPos);
      currentLook.copy(desiredLook);
      firstFrame = false;
    } else {
      // Frame-rate independent lerp: alpha = 1 - (1-k)^(dt*60)
      const posAlpha  = 1 - Math.pow(1 - POS_LERP_K,  dt * 60);
      const lookAlpha = 1 - Math.pow(1 - LOOK_LERP_K, dt * 60);
      currentPos.lerp(desiredPos,   posAlpha);
      currentLook.lerp(desiredLook, lookAlpha);
    }

    threeCamera.position.copy(currentPos);
    threeCamera.lookAt(currentLook);
  }

  return { threeCamera, update };
}
