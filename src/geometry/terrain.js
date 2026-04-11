import * as THREE from 'three';

/**
 * Ground plane, optionally deformed by an elevation function.
 * A sea plane sits at Y = +0.01.  The terrain mesh is at position.y = −0.06,
 * so terrain vertices at elevation 0 (SRTM sea/flat coast → Y = −0.06) are
 * BELOW the sea plane, making it visible.  Wherever the terrain rises above
 * sea level the mesh pushes above +0.01 and hides the sea plane.
 *
 * @param {number}   size    World size in metres (default 3000)
 * @param {Function} elevFn  Optional: elevFn(x, z) → metres above scene centre
 * @returns {THREE.Group}
 */
export function createTerrain(size = 3000, elevFn = null) {
  const group = new THREE.Group();

  // ── Sea plane ─────────────────────────────────────────────────────────────
  // Visible wherever the terrain is at/below sea level (elevation ≈ 0).
  const seaGeo  = new THREE.PlaneGeometry(size, size);
  seaGeo.rotateX(-Math.PI / 2);
  const seaMesh = new THREE.Mesh(seaGeo, new THREE.MeshLambertMaterial({ color: 0x1e5c80 }));
  seaMesh.receiveShadow = true;
  seaMesh.position.y    = 0.01;
  group.add(seaMesh);

  // ── Land terrain mesh ─────────────────────────────────────────────────────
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
  mesh.position.y    = -0.06; // slightly below roads/areas; at elevation-0 → Y = −0.06 < sea plane
  group.add(mesh);

  return group;
}
