import * as THREE from 'three';

/**
 * Ground plane, optionally deformed by an elevation function.
 * Sea is rendered separately by sea.js using OSM coastline data.
 *
 * @param {number}   size    World size in metres (default 3000)
 * @param {Function} elevFn  Optional: elevFn(x, z) → metres above scene centre
 * @returns {THREE.Mesh}
 */
export function createTerrain(size = 3000, elevFn = null) {
  const segs = 40;
  const geo  = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);

  if (elevFn) {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, elevFn(pos.getX(i), pos.getZ(i)));
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }

  const mat  = new THREE.MeshLambertMaterial({ color: 0x4a7c59 }); // grass green
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.position.y    = -0.06;
  return mesh;
}
