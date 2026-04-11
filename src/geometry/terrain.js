import * as THREE from 'three';

/**
 * Ground plane, optionally deformed by an elevation function.
 *
 * @param {number}   size    World size in metres (default 3000)
 * @param {Function} elevFn  Optional: elevFn(x, z) → metres above scene centre
 */
export function createTerrain(size = 3000, elevFn = null) {
  // 40×40 segments → 41×41 = 1681 vertices; fine enough for visible terrain waves
  const segs = 40;
  const geo  = new THREE.PlaneGeometry(size, size, segs, segs);

  // Rotate into the XZ plane before reading positions
  geo.rotateX(-Math.PI / 2);

  if (elevFn) {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, elevFn(x, z));
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }

  const mat  = new THREE.MeshLambertMaterial({ color: 0x4a7c59 }); // grass green
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.position.y   = -0.06; // slightly below road/area surface to avoid z-fighting

  return mesh;
}
