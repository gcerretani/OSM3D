import * as THREE from 'three';

// Colors for land and sea vertices
const LAND_COLOR = new THREE.Color(0x4a7c59); // grass green
const SEA_COLOR  = new THREE.Color(0x2a6080); // deep sea blue

/**
 * Ground plane, optionally deformed by an elevation function.
 * Vertices below sea level (Y ≤ 0) are colored blue automatically.
 *
 * @param {number}   size    World size in metres (default 3000)
 * @param {Function} elevFn  Optional: elevFn(x, z) → metres above scene centre
 * @returns {THREE.Group}  Contains the terrain mesh + a background sea plane
 */
export function createTerrain(size = 3000, elevFn = null) {
  const group = new THREE.Group();

  // ── Background sea plane ── always present, visible wherever land dips below 0
  const seaGeo = new THREE.PlaneGeometry(size, size);
  seaGeo.rotateX(-Math.PI / 2);
  const seaMat  = new THREE.MeshLambertMaterial({ color: 0x1e5070 });
  const seaMesh = new THREE.Mesh(seaGeo, seaMat);
  seaMesh.receiveShadow = true;
  seaMesh.position.y    = -0.4; // sits below land terrain
  group.add(seaMesh);

  // ── Land terrain mesh ─────────────────────────────────────────────────────
  const segs = 40;
  const geo  = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const pos    = geo.attributes.position;
  const count  = pos.count;
  const colArr = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    let y = 0;
    if (elevFn) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      y = elevFn(x, z);
      pos.setY(i, y);
    }

    // Color by height: sea = blue, land = green, blended near shore
    const t    = Math.max(0, Math.min(1, y / 1.5)); // 0 at sea level, 1 at 1.5m+
    const col  = SEA_COLOR.clone().lerp(LAND_COLOR, t);
    colArr[i * 3]     = col.r;
    colArr[i * 3 + 1] = col.g;
    colArr[i * 3 + 2] = col.b;
  }

  if (elevFn) {
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));

  const mat  = new THREE.MeshLambertMaterial({ vertexColors: true });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.position.y    = -0.06;
  group.add(mesh);

  return group;
}
