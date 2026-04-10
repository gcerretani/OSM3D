import * as THREE from 'three';

/**
 * Flat ground plane.
 * Slightly below y=0 to avoid z-fighting with road mesh (y=0.02).
 */
export function createTerrain(size = 3000) {
  const geo = new THREE.PlaneGeometry(size, size);
  geo.rotateX(-Math.PI / 2); // XY → XZ plane

  const mat  = new THREE.MeshLambertMaterial({ color: 0x4a7c59 }); // grass green
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.position.y   = -0.06; // below road level

  return mesh;
}
