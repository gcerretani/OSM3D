import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Colour palette for OSM area types.
 * Each entry: [fillHex]
 */
const AREA_COLORS = {
  // Landuse — green family
  forest:           0x2e6b24,
  wood:             0x2e6b24,
  scrub:            0x4a7a34,
  heath:            0x8a7a44,
  tundra:           0x7a8a68,
  grass:            0x5fad40,
  meadow:           0x68b84a,
  village_green:    0x68b84a,
  orchard:          0x5a9040,
  vineyard:         0x7a9040,
  farmland:         0x9ab060,
  farmyard:         0xb4a870,
  allotments:       0x8aaa50,
  park:             0x5ab050,
  garden:           0x62b855,
  recreation_ground:0x5ab050,
  cemetery:         0x6a9860,
  common:           0x5ab050,
  nature_reserve:   0x3a7a30,
  // Residential / urban
  residential:      0xd8c8c0,
  commercial:       0xd0c4bc,
  industrial:       0xb0b0b8,
  retail:           0xd8c4bc,
  construction:     0xc8b898,
  brownfield:       0xb8a888,
  greenfield:       0xa8b898,
  military:         0x9a9a80,
  // Water
  water:            0x4488bb,
  basin:            0x4488bb,
  reservoir:        0x4488bb,
  pond:             0x55aacc,
  wetland:          0x608890,
  // Sand / beach
  beach:            0xd4bb88,
  sand:             0xd8c090,
  bare_rock:        0xb0a898,
  scree:            0xb0a898,
  // Leisure
  pitch:            0x3a8830,   // sports pitch — dark green
  track:            0xcc8844,   // running track — tan
  golf_course:      0x5ab850,
  playground:       0x7aba60,
  sports_centre:    0x4a9440,
  // Fallback
  default:          0x8aaa60,
};

/**
 * Build a single merged mesh for all OSM ground areas (parks, water, forests…).
 *
 * @param {Array}    areas    Parsed area objects: { id, areaType, nodes }
 * @param {Object}   proj     Projection: { project(lat, lon) → {x, z} }
 * @param {Function} [elevFn] Optional: elevFn(x, z) → metres above scene centre
 * @returns {THREE.Mesh|null}
 */
export function buildAreaMesh(areas, proj, elevFn = null) {
  const geos = [];

  for (const area of areas) {
    const geo = _buildSingleArea(area, proj, elevFn);
    if (geo) geos.push(geo);
  }

  if (geos.length === 0) return new THREE.Group();

  const merged = mergeGeometries(geos, false);
  geos.forEach(g => g.dispose());

  const mat  = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(merged, mat);
  mesh.receiveShadow = true;
  return mesh;
}

// ── Single area ───────────────────────────────────────────────────────────────

function _buildSingleArea(area, proj, elevFn) {
  // Project node ring
  const ring = [];
  for (const n of area.nodes) {
    if (n.lat === undefined) continue;
    const p = proj.project(n.lat, n.lon);
    if (!isFinite(p.x) || !isFinite(p.z)) continue;
    ring.push(p);
  }
  // Remove closing duplicate
  if (ring.length >= 2) {
    const f = ring[0], l = ring[ring.length - 1];
    if ((f.x - l.x) ** 2 + (f.z - l.z) ** 2 < 0.01) ring.pop();
  }
  if (ring.length < 3) return null;

  // Compute centroid elevation for flat area (slight elevation offset above terrain)
  const centElev = elevFn ? _centroidElev(ring, elevFn) : 0;
  const Y = centElev + 0.01; // 1 cm above terrain

  // Pick colour
  const hex   = AREA_COLORS[area.areaType] ?? AREA_COLORS.default;
  const color = new THREE.Color(hex);

  // Build ShapeGeometry in scene-XZ plane (same trick as buildings roof)
  // Shape coords (x, -z) so that rotateX(-π/2) maps shape y → -scene_z = scene_z ✓
  const shape = new THREE.Shape(ring.map(p => new THREE.Vector2(p.x, -p.z)));
  const geo   = new THREE.ShapeGeometry(shape);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, Y, 0);

  // Add vertex colours
  const count  = geo.attributes.position.count;
  const colArr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colArr[i * 3]     = color.r;
    colArr[i * 3 + 1] = color.g;
    colArr[i * 3 + 2] = color.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));

  return geo;
}

function _centroidElev(ring, elevFn) {
  let sx = 0, sz = 0;
  for (const p of ring) { sx += p.x; sz += p.z; }
  return elevFn(sx / ring.length, sz / ring.length);
}
