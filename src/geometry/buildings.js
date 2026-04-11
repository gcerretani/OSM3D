import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DEFAULT_BUILDING_HEIGHT } from '../constants.js';

// ── Default colours by building type ─────────────────────────────────────────
// [wallHex, roofHex]
const TYPE_COLORS = {
  apartments:    [0xd4c5a9, 0x9c7a5a],
  residential:   [0xd4c5a9, 0x9c7a5a],
  house:         [0xddd0b8, 0xa07850],
  detached:      [0xddd0b8, 0xa07850],
  terrace:       [0xd4c5a9, 0x9c7a5a],
  commercial:    [0xbcccdc, 0x6688aa],
  retail:        [0xc8d4e0, 0x7799bb],
  office:        [0xb0c4d8, 0x5577aa],
  industrial:    [0xb8bec4, 0x7a8088],
  warehouse:     [0xc0c4c8, 0x808488],
  church:        [0xe0d8c8, 0x887060],
  cathedral:     [0xe0d8c8, 0x887060],
  chapel:        [0xe0d8c8, 0x887060],
  school:        [0xd8d0b8, 0x907858],
  university:    [0xd8d0b8, 0x907858],
  hospital:      [0xe8e8e8, 0xaaaaaa],
  hotel:         [0xd0c8b8, 0x886644],
  garage:        [0xb8bec4, 0x7a8088],
  parking:       [0xb4b8bc, 0x787c80],
  yes:           [0xd4c5a9, 0x9c7a5a], // generic building=yes
  default:       [0xd4c5a9, 0x9c7a5a],
};

// ── Material colours by building material (OSM building:material tag) ─────────
const MAT_COLORS = {
  brick:     [0xcc8855, 0x994433],
  stone:     [0xb8b0a0, 0x887860],
  concrete:  [0xb0b4b8, 0x888c90],
  glass:     [0xaaccee, 0x6699bb],
  metal:     [0xb0b8c0, 0x787e84],
  wood:      [0xc8a870, 0x906040],
  plaster:   [0xe0d8cc, 0xa89878],
};

/**
 * Build building meshes from parsed OSM data.
 * Returns a THREE.Group containing wall and roof meshes.
 * Uses manual quad generation to avoid ExtrudeGeometry coordinate issues.
 *
 * @param {Array}    buildings  Parsed building objects
 * @param {Object}   proj       Projection helper
 * @param {Function} [elevFn]   Optional: elevFn(x, z) → metres above scene centre
 */
export function buildBuildingMesh(buildings, proj, elevFn = null) {
  // We build two merged meshes: walls and roofs, both with vertex colors.
  const wallGeos = [];
  const roofGeos = [];

  for (const bldg of buildings) {
    try {
      const result = buildSingle(bldg, proj, elevFn);
      if (result.walls) wallGeos.push(result.walls);
      if (result.roof)  roofGeos.push(result.roof);
    } catch {
      // skip degenerate buildings
    }
  }

  const group = new THREE.Group();
  const wallMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const roofMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });

  if (wallGeos.length > 0) {
    const merged = mergeGeometries(wallGeos, false);
    wallGeos.forEach(g => g.dispose());
    const mesh = new THREE.Mesh(merged, wallMat);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }

  if (roofGeos.length > 0) {
    const merged = mergeGeometries(roofGeos, false);
    roofGeos.forEach(g => g.dispose());
    const mesh = new THREE.Mesh(merged, roofMat);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }

  return group;
}

// ── Single building ───────────────────────────────────────────────────────────

function buildSingle(bldg, proj, elevFn) {
  const height = bldg.height || DEFAULT_BUILDING_HEIGHT;

  const [defaultWall, defaultRoof] = resolveColors(bldg);
  const wCol = parseColor(bldg.wallColor, defaultWall);
  const rCol = parseColor(bldg.roofColor, defaultRoof);

  const outer = projectRing(bldg.nodes, proj);
  if (outer.length < 3) return {};

  // Ground elevation at building centroid
  let groundY = 0;
  if (elevFn) {
    let sx = 0, sz = 0;
    for (const p of outer) { sx += p.x; sz += p.z; }
    groundY = elevFn(sx / outer.length, sz / outer.length);
  }

  // ── Walls ─────────────────────────────────────────────────────────────────
  // Build vertical quads for each edge of every ring (outer + holes)
  const rings = [outer, ...(bldg.holes || []).map(h => projectRing(h, proj)).filter(r => r.length >= 3)];

  const wallPos  = [];
  const wallNrm  = [];
  const wallCol  = [];
  const wallIdx  = [];

  for (const ring of rings) {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];

      // Edge direction and outward normal (in XZ plane)
      const ex = b.x - a.x, ez = b.z - a.z;
      const len = Math.sqrt(ex*ex + ez*ez) || 1;
      const nx = ez / len, nz = -ex / len; // perpendicular, pointing outward for CCW ring

      const base = wallPos.length / 3;
      // 4 verts: a-bottom, b-bottom, b-top, a-top (grounded at terrain elevation)
      wallPos.push(
        a.x, groundY,          a.z,
        b.x, groundY,          b.z,
        b.x, groundY + height, b.z,
        a.x, groundY + height, a.z,
      );
      for (let v = 0; v < 4; v++) {
        wallNrm.push(nx, 0, nz);
        wallCol.push(wCol.r, wCol.g, wCol.b);
      }
      wallIdx.push(base, base+1, base+2,  base, base+2, base+3);
    }
  }

  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(wallPos), 3));
  wallGeo.setAttribute('normal',   new THREE.BufferAttribute(new Float32Array(wallNrm), 3));
  wallGeo.setAttribute('color',    new THREE.BufferAttribute(new Float32Array(wallCol), 3));
  wallGeo.setIndex(wallIdx);

  // ── Roof ──────────────────────────────────────────────────────────────────
  // Use ShapeGeometry: map (scene.x, -scene.z) → shape (x, y)
  // After rotateX(-π/2): shape (x, y, 0) → world (x, 0, -y) = (x, 0, scene.z) ✓
  // Normal (0,0,1) → (0,1,0) pointing up ✓
  const shape = new THREE.Shape(outer.map(p => new THREE.Vector2(p.x, -p.z)));

  // Holes
  for (const holeNodes of (bldg.holes || [])) {
    const hr = projectRing(holeNodes, proj);
    if (hr.length < 3) continue;
    shape.holes.push(new THREE.Path(hr.map(p => new THREE.Vector2(p.x, -p.z))));
  }

  const roofGeo = new THREE.ShapeGeometry(shape);
  roofGeo.rotateX(-Math.PI / 2);
  roofGeo.translate(0, groundY + height, 0);

  // Add vertex colors to roof
  const roofCount = roofGeo.attributes.position.count;
  const roofColArr = new Float32Array(roofCount * 3);
  for (let i = 0; i < roofCount; i++) {
    roofColArr[i*3]   = rCol.r;
    roofColArr[i*3+1] = rCol.g;
    roofColArr[i*3+2] = rCol.b;
  }
  roofGeo.setAttribute('color', new THREE.BufferAttribute(roofColArr, 3));

  return { walls: wallGeo, roof: roofGeo };
}

// ── Colour resolution ─────────────────────────────────────────────────────────

function resolveColors(bldg) {
  // 1. OSM building:material overrides type defaults
  if (bldg.buildingMat) {
    const mc = MAT_COLORS[bldg.buildingMat.toLowerCase()];
    if (mc) return mc;
  }
  // 2. Building type
  const type = (bldg.buildingType || 'default').toLowerCase();
  return TYPE_COLORS[type] || TYPE_COLORS.default;
}

/**
 * Parse an OSM color string (hex #RRGGBB, CSS name, or null for default).
 * Falls back to the provided hex default.
 */
function parseColor(osmStr, defaultHex) {
  if (osmStr) {
    try {
      // THREE.Color accepts CSS color strings and #RGB / #RRGGBB
      const c = new THREE.Color(osmStr);
      return c; // already normalised 0-1
    } catch { /* fall through */ }
  }
  return new THREE.Color(defaultHex);
}

// ── Geometry helpers ──────────────────────────────────────────────────────────

function projectRing(nodes, proj) {
  const result = [];
  for (const n of nodes) {
    if (n.lat === undefined) continue;
    const p = proj.project(n.lat, n.lon);
    if (!isFinite(p.x) || !isFinite(p.z)) continue;
    result.push(p);
  }
  // Remove closing duplicate vertex
  if (result.length >= 2) {
    const f = result[0], l = result[result.length - 1];
    if ((l.x-f.x)**2 + (l.z-f.z)**2 < 0.0001) result.pop();
  }
  return result;
}
