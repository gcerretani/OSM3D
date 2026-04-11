import * as THREE from 'three';

import { createScene }       from './scene.js';
import { createCamera }      from './camera.js';
import { initUI }            from './ui.js';
import { Controls }          from './car/controls.js';
import { Car }               from './car/car.js';
import { CarMesh }           from './car/carMesh.js';
import { fetchOSMData }      from './osm/fetcher.js';
import { parseOSMData }      from './osm/parser.js';
import { createProjection }  from './osm/projection.js';
import { fetchElevation }    from './osm/elevation.js';
import { buildRoadMesh }     from './geometry/roads.js';
import { buildBuildingMesh } from './geometry/buildings.js';
import { buildAreaMesh }     from './geometry/areas.js';
import { createTerrain }     from './geometry/terrain.js';
import { buildTreeMesh }     from './geometry/trees.js';
import { buildRailwayMesh }  from './geometry/railways.js';
import { buildBarrierMesh }  from './geometry/barriers.js';
import { buildBridgeMesh }   from './geometry/bridges.js';
import { buildAmenityMesh }  from './geometry/amenities.js';
import {
  DEFAULT_LAT,
  DEFAULT_LNG,
  LOAD_RADIUS_METERS,
} from './constants.js';

// ── Scene setup ──────────────────────────────────────────────────────────────
const { scene, renderer, sun } = createScene();
const camera   = createCamera();
const controls = new Controls();
const car      = new Car();
const carMesh  = new CarMesh();

scene.add(carMesh.group);

// Terrain is rebuilt on each loadArea() call; placeholder until first load
let terrainMesh = createTerrain();
scene.add(terrainMesh);

// ── Window resize ────────────────────────────────────────────────────────────
window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.threeCamera.aspect = window.innerWidth / window.innerHeight;
  camera.threeCamera.updateProjectionMatrix();
});

// ── Scroll-wheel zoom (desktop) ───────────────────────────────────────────────
renderer.domElement.addEventListener('wheel', (e) => {
  e.preventDefault();
  // deltaY > 0 = scroll down = zoom out (increase factor), <0 = zoom in
  camera.adjustZoom(e.deltaY * 0.0012);
}, { passive: false });

// ── Pinch zoom (mobile) ───────────────────────────────────────────────────────
let pinchStartDist = 0;
let pinchStartZoom = 1;

renderer.domElement.addEventListener('touchstart', (e) => {
  if (e.touches.length === 2) {
    pinchStartDist = Math.hypot(
      e.touches[0].clientX - e.touches[1].clientX,
      e.touches[0].clientY - e.touches[1].clientY,
    );
    pinchStartZoom = camera.zoomFactor;
  }
}, { passive: true });

renderer.domElement.addEventListener('touchmove', (e) => {
  if (e.touches.length !== 2) return;
  e.preventDefault();
  const dist = Math.hypot(
    e.touches[0].clientX - e.touches[1].clientX,
    e.touches[0].clientY - e.touches[1].clientY,
  );
  // Pinch out (dist increases) = zoom in (camera closer = smaller zoomFactor)
  camera.setZoom(pinchStartZoom * (pinchStartDist / dist));
}, { passive: false });

// ── Zoom buttons (+/−) ────────────────────────────────────────────────────────
document.getElementById('btn-zoom-in') ?.addEventListener('pointerdown', () => camera.adjustZoom(-0.25));
document.getElementById('btn-zoom-out')?.addEventListener('pointerdown', () => camera.adjustZoom( 0.33));

// ── World objects (replaced on every loadArea call) ──────────────────────────
let worldGroup = null;
let elevFn     = null; // current area's elevation function

async function loadArea(lat, lng) {
  // Remove previous world geometry
  if (worldGroup) {
    scene.remove(worldGroup);
    disposeGroup(worldGroup);
    worldGroup = null;
  }

  // Fetch elevation and OSM data concurrently
  const [rawData, newElevFn] = await Promise.all([
    fetchOSMData(lat, lng, LOAD_RADIUS_METERS),
    fetchElevation(lat, lng, LOAD_RADIUS_METERS),
  ]);

  elevFn = newElevFn;
  car.elevFn = elevFn;

  const proj = createProjection(lat, lng);
  const { roads, buildings, areas, trees, treeRows, railways, barriers, fountains } = parseOSMData(rawData);

  // Rebuild terrain with real elevation
  scene.remove(terrainMesh);
  terrainMesh.geometry.dispose();
  terrainMesh.material.dispose();
  terrainMesh = createTerrain(3000, elevFn);
  scene.add(terrainMesh);

  // Build geometry — order: ground → roads → rail → barriers → buildings → bridges → trees → amenities
  const areaMesh     = buildAreaMesh(areas, proj, elevFn);
  const roadMesh     = buildRoadMesh(roads, proj, elevFn);
  const railwayMesh  = buildRailwayMesh(railways, proj, elevFn);
  const barrierMesh  = buildBarrierMesh(barriers, proj, elevFn);
  const buildingMesh = buildBuildingMesh(buildings, proj, elevFn);
  const bridgeMesh   = buildBridgeMesh(roads, proj, elevFn);
  const treeMesh     = buildTreeMesh(trees, treeRows, proj, elevFn);
  const amenityMesh  = buildAmenityMesh(fountains, buildings, proj, elevFn);

  worldGroup = new THREE.Group();
  worldGroup.add(areaMesh);
  worldGroup.add(roadMesh);
  worldGroup.add(railwayMesh);
  worldGroup.add(barrierMesh);
  worldGroup.add(buildingMesh);
  worldGroup.add(bridgeMesh);
  worldGroup.add(treeMesh);
  worldGroup.add(amenityMesh);
  scene.add(worldGroup);

  // Place car on the first available road node
  const start = findStartPosition(roads, proj);
  car.reset(start.x, start.z, start.angle);
  carMesh.sync(car.state, elevFn);

  // Snap camera immediately (avoids fly-in from old position)
  camera.update(car.state, 0, elevFn);
}

// ── UI ────────────────────────────────────────────────────────────────────────
const ui = initUI(async (lat, lng) => {
  await loadArea(lat, lng);
});

// ── Load default area on startup ──────────────────────────────────────────────
ui.showLoading('Loading OSM data…');
loadArea(DEFAULT_LAT, DEFAULT_LNG)
  .catch((err) => {
    console.error('Failed to load default area:', err);
    ui.showError('Could not load default area. Try searching for a city.');
  })
  .finally(() => ui.hideLoading());

// ── Render loop ───────────────────────────────────────────────────────────────
const clock = new THREE.Clock();

function animate() {
  requestAnimationFrame(animate);

  const rawDt = clock.getDelta();
  const dt    = Math.min(rawDt, 0.05); // cap to prevent physics explosion after tab switch

  controls.update();
  car.update(dt, controls.state);
  carMesh.sync(car.state, elevFn);
  camera.update(car.state, dt, elevFn);

  // Move shadow frustum to follow car
  sun.target.position.set(car.state.x, 0, car.state.z);
  sun.target.updateMatrixWorld();

  ui.updateHUD(car.state);

  renderer.render(scene, camera.threeCamera);
}
animate();

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Find a good starting position and heading for the car on the loaded roads.
 * Prefers residential/secondary streets; falls back to any road.
 */
function findStartPosition(roads, proj) {
  const PREFERRED = new Set(['residential', 'secondary', 'tertiary', 'primary']);

  for (const pass of [PREFERRED, null]) {
    for (const road of roads) {
      if (pass && !pass.has(road.highway)) continue;
      if (!road.nodes || road.nodes.length < 2) continue;

      for (let i = 0; i < road.nodes.length - 1; i++) {
        const n0 = road.nodes[i];
        const n1 = road.nodes[i + 1];
        if (!n0?.lat || !n1?.lat) continue;

        const p0 = proj.project(n0.lat, n0.lon);
        const p1 = proj.project(n1.lat, n1.lon);
        if (!isFinite(p0.x) || !isFinite(p0.z)) continue;

        const dx = p1.x - p0.x, dz = p1.z - p0.z;
        const angle = Math.atan2(dx, dz);

        return {
          x:     (p0.x + p1.x) / 2,
          z:     (p0.z + p1.z) / 2,
          angle,
        };
      }
    }
  }

  return { x: 0, z: 0, angle: 0 };
}

/** Recursively dispose geometry and materials of a Group's children. */
function disposeGroup(group) {
  group.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
      else obj.material.dispose();
    }
  });
}
