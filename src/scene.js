import * as THREE from 'three';

/**
 * Renderer, scene and lights. Lighting is driven by DayNightCycle (sky,
 * sun position, IBL); values here are only initial.
 */
export function createScene() {
  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type    = THREE.PCFSoftShadowMap;
  renderer.toneMapping       = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  renderer.outputColorSpace  = THREE.SRGBColorSpace;
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0xb8c8d8, 0.0011);

  // Ambient is only a tiny floor; most fill light comes from the sky IBL
  const ambient = new THREE.AmbientLight(0xffffff, 0.0);
  scene.add(ambient);

  // Sun: tight shadow frustum that follows the car (crisp ~5 cm texels)
  const sun = new THREE.DirectionalLight(0xfff3d0, 3.0);
  sun.castShadow = true;
  const sc = sun.shadow.camera;
  sc.near = 1; sc.far = 1200;
  sc.left = -SHADOW_HALF; sc.right = SHADOW_HALF; sc.top = SHADOW_HALF; sc.bottom = -SHADOW_HALF;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias       = -0.0003;
  sun.shadow.normalBias = 0.04;
  sun.shadow.radius     = 2;
  scene.add(sun);
  scene.add(sun.target);

  const hemi = new THREE.HemisphereLight(0xbcd4ff, 0x5a5040, 0.25);
  scene.add(hemi);

  return { scene, renderer, sun, ambient, hemi };
}

export const SHADOW_HALF = 140;

/**
 * Keep the shadow camera centred on the car, snapped to whole shadow texels so
 * shadows don't shimmer while driving.
 */
export function followShadow(sun, x, y, z) {
  const dir = sun.userData.dir ?? new THREE.Vector3(0.4, 0.8, 0.3).normalize();
  const texel = (2 * SHADOW_HALF) / sun.shadow.mapSize.x;
  const sx = Math.round(x / texel) * texel, sz = Math.round(z / texel) * texel;
  sun.target.position.set(sx, y, sz);
  sun.position.set(sx + dir.x * 600, y + dir.y * 600, sz + dir.z * 600);
  sun.target.updateMatrixWorld();
}
