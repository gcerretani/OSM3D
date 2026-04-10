import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DEFAULT_BUILDING_HEIGHT } from '../constants.js';

const WALL_COLOR = 0xd4c5a9;
const ROOF_COLOR = 0xa89070;

/**
 * Build a merged building mesh (walls + roofs) from parsed OSM buildings.
 * Returns a THREE.Group with two child Meshes (walls, roofs).
 */
export function buildBuildingMesh(buildings, proj) {
  const wallGeos = [];
  const roofGeos = [];

  for (const bldg of buildings) {
    try {
      const { walls, roof } = buildSingle(bldg, proj);
      if (walls) wallGeos.push(walls);
      if (roof)  roofGeos.push(roof);
    } catch (err) {
      // Skip degenerate polygons silently
    }
  }

  const group = new THREE.Group();

  if (wallGeos.length > 0) {
    const merged = mergeGeometries(wallGeos, false);
    wallGeos.forEach(g => g.dispose());
    const mesh = new THREE.Mesh(
      merged,
      new THREE.MeshLambertMaterial({ color: WALL_COLOR }),
    );
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }

  if (roofGeos.length > 0) {
    const merged = mergeGeometries(roofGeos, false);
    roofGeos.forEach(g => g.dispose());
    const mesh = new THREE.Mesh(
      merged,
      new THREE.MeshLambertMaterial({ color: ROOF_COLOR }),
    );
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }

  return group;
}

// ── Single building ───────────────────────────────────────────────────────────

function buildSingle(bldg, proj) {
  const height = bldg.height || DEFAULT_BUILDING_HEIGHT;

  // Project outer ring
  const outer = projectRing(bldg.nodes, proj);
  if (outer.length < 3) return {};

  // Build Three.js Shape in XZ-mapped to XY (Shape uses X/Y)
  const shape = ringToShape(outer);

  // Ensure counter-clockwise (Three.js outer ring convention)
  const vec2outer = outer.map(p => new THREE.Vector2(p.x, p.z));
  if (THREE.ShapeUtils.isClockWise(vec2outer)) {
    shape.curves.reverse();
    shape.autoClose = true;
  }

  // Holes (inner rings — must be opposite winding)
  for (const holeNodes of (bldg.holes || [])) {
    const hring = projectRing(holeNodes, proj);
    if (hring.length < 3) continue;

    const holePath = ringToPath(hring);
    const vec2hole = hring.map(p => new THREE.Vector2(p.x, p.z));
    if (!THREE.ShapeUtils.isClockWise(vec2hole)) {
      holePath.curves.reverse();
    }
    shape.holes.push(holePath);
  }

  // ExtrudeGeometry extrudes along +Z; we rotate -90° around X to get +Y extrusion
  const extrudeSettings = { depth: height, bevelEnabled: false };
  const geo = new THREE.ExtrudeGeometry(shape, extrudeSettings);
  geo.rotateX(-Math.PI / 2);

  // ExtrudeGeometry has 2 groups: 0 = lateral walls, 1 = caps (bottom + top)
  const walls = extractGroup(geo, 0);
  const roof  = extractGroup(geo, 1);
  geo.dispose();

  return { walls, roof };
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function projectRing(nodes, proj) {
  const result = [];
  for (const n of nodes) {
    if (n.lat === undefined) continue;
    const p = proj.project(n.lat, n.lon);
    if (!isFinite(p.x) || !isFinite(p.z)) continue;
    result.push(p);
  }
  // Remove closing duplicate vertex (OSM ways repeat first node at end)
  if (result.length >= 2) {
    const first = result[0], last = result[result.length - 1];
    const dx = last.x - first.x, dz = last.z - first.z;
    if (dx*dx + dz*dz < 0.0001) result.pop();
  }
  return result;
}

function ringToShape(ring) {
  const shape = new THREE.Shape();
  shape.moveTo(ring[0].x, ring[0].z);
  for (let i = 1; i < ring.length; i++) shape.lineTo(ring[i].x, ring[i].z);
  shape.closePath();
  return shape;
}

function ringToPath(ring) {
  const path = new THREE.Path();
  path.moveTo(ring[0].x, ring[0].z);
  for (let i = 1; i < ring.length; i++) path.lineTo(ring[i].x, ring[i].z);
  path.closePath();
  return path;
}

/**
 * Extract one material group from an ExtrudeGeometry into a new BufferGeometry.
 * This avoids the need for multi-material meshes while still splitting walls/roof.
 */
function extractGroup(geo, groupIndex) {
  const groups = geo.groups;
  if (!groups || !groups[groupIndex]) return null;

  const grp    = groups[groupIndex];
  const srcPos = geo.attributes.position;
  const srcNrm = geo.attributes.normal;
  const srcIdx = geo.index;

  const positions = [];
  const normals   = [];
  const indices   = [];
  const vertMap   = new Map();

  for (let i = grp.start; i < grp.start + grp.count; i++) {
    const vi = srcIdx.getX(i);
    if (!vertMap.has(vi)) {
      vertMap.set(vi, positions.length / 3);
      positions.push(srcPos.getX(vi), srcPos.getY(vi), srcPos.getZ(vi));
      normals.push(  srcNrm.getX(vi), srcNrm.getY(vi), srcNrm.getZ(vi));
    }
    indices.push(vertMap.get(vi));
  }

  if (positions.length === 0) return null;

  const newGeo = new THREE.BufferGeometry();
  newGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  newGeo.setAttribute('normal',   new THREE.BufferAttribute(new Float32Array(normals),   3));
  newGeo.setIndex(indices);
  return newGeo;
}
