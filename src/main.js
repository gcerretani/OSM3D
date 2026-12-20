import * as THREE from 'three';

import { createScene, followShadow } from './scene.js';
import { createCamera }      from './camera.js';
import { initUI }            from './ui.js';
import { Controls }          from './car/controls.js';
import { Car }               from './car/car.js';
import { CarMesh }           from './car/carMesh.js';
import { CollisionGrid }     from './physics/collisionGrid.js';
import { fetchOSMData, prefetchOSMData } from './osm/fetcher.js';
import { parseOSMData }      from './osm/parser.js';
import { createProjection }  from './osm/projection.js';
import { fetchElevation }    from './osm/elevation.js';
import { buildRoadMesh, roadUniforms } from './geometry/roads.js';
import { buildBuildingMesh, buildingUniforms } from './geometry/buildings.js';
import { buildAreaMesh, buildWaterMesh } from './geometry/areas.js';
import { createTerrain, loadImagery, setTerrainImagery } from './geometry/terrain.js';
import { buildTreeMesh }     from './geometry/trees.js';
import { buildRailwayMesh }  from './geometry/railways.js';
import { buildBarrierMesh }  from './geometry/barriers.js';
import { buildBridgeMesh }   from './geometry/bridges.js';
import { buildAmenityMesh }  from './geometry/amenities.js';
import { buildSeaMesh }      from './geometry/sea.js';
import { buildTrafficLightsMesh } from './geometry/traffic_lights.js';
import { Traffic }           from './traffic.js';
import { Minimap }           from './minimap.js';
import { DayNightCycle }     from './daynight.js';
import { Weather }           from './weather.js';
import { SkidMarks, TyreSmoke } from './effects.js';
import { PostFX, defaultQuality, QUALITY_ORDER, isTouchDevice } from './postfx.js';
import { CarAudio }          from './audio.js';
import { Mission }           from './mission.js';
import {
  DEFAULT_LAT, DEFAULT_LNG, LOAD_RADIUS_METERS, WORLD_RELOAD_TRIGGER, WEATHER_GRIP,
} from './constants.js';

// ── Core objects ──────────────────────────────────────────────────────────────
const { scene, renderer, sun, ambient, hemi } = createScene();
const camera   = createCamera();
const controls = new Controls();
const car      = new Car();
const carMesh  = new CarMesh();
const traffic  = new Traffic();
const daynight = new DayNightCycle(scene, sun, ambient, hemi, renderer);
const weather  = new Weather(scene);
const postfx   = new PostFX(renderer, scene, camera.threeCamera, sun);
const audio    = new CarAudio();
const $        = (id) => document.getElementById(id);
const mission  = new Mission(scene, {
  timer: $('race-timer'), cp: $('race-cp'), best: $('race-best'),
  drift: $('drift-score'), banner: $('banner'),
});

scene.add(carMesh.group, traffic.mesh);
const skids = new SkidMarks();
const smoke = new TyreSmoke();
scene.add(skids.mesh, smoke.points);

const settings = loadSettings();

// ── Diagnostics: what the GPU did, so a black screen on a phone can be reported ──
const diagLog = [];
const diag = (msg) => { diagLog.push(`${(performance.now() / 1000).toFixed(1)}s ${msg}`); if (diagLog.length > 30) diagLog.shift(); };
renderer.debug.onShaderError = (gl, program, vs, fs) => {
  const info = (gl.getProgramInfoLog(program) || '') + (gl.getShaderInfoLog(vs) || '') + (gl.getShaderInfoLog(fs) || '');
  diag('shader: ' + info.trim().slice(0, 300));
  console.error('Shader error', info);
};
window.addEventListener('error', (e) => diag('js: ' + e.message));
window.addEventListener('unhandledrejection', (e) => diag('promise: ' + (e.reason?.message ?? e.reason)));
function diagnosticsText() {
  const gl = renderer.getContext();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  const ri = renderer.info.render;
  return [
    `GPU: ${gpu}`,
    `Browser: ${navigator.userAgent}`,
    `Schermo: ${innerWidth}×${innerHeight} @${devicePixelRatio} · buffer ${renderer.domElement.width}×${renderer.domElement.height}`,
    `Qualità: ${postfx.preset} · half-float ${postfx.halfFloatOK} · ombre ${renderer.shadowMap.enabled} · cielo ${daynight.sky.visible}`,
    `Frame: ${ri.calls} draw call, ${ri.triangles} triangoli · contesto ${gl.isContextLost() ? 'PERSO' : 'ok'}`,
    `Mondo: ${worldGroup?.children.length ?? 0} gruppi · auto (${car.x.toFixed(0)}, ${car.z.toFixed(0)})`,
    'Eventi:', ...(diagLog.length ? diagLog : ['(nessuno)']),
  ].join('\n');
}
$('side-diag-btn')?.addEventListener('click', () => {
  const box = $('diag-box');
  box.hidden = !box.hidden;
  if (!box.hidden) {
    box.textContent = diagnosticsText();
    navigator.clipboard?.writeText(box.textContent).then(() => ui.showInfo('Diagnostica copiata negli appunti', 2500), () => {});
  }
});

postfx.onFallback = (reason) => {
  diag('fallback: ' + reason);
  settings.quality = postfx.preset; saveSettings();
  ['setting-quality', 'side-quality'].forEach(id => { if ($(id)) $(id).value = postfx.preset; });
  setTimeout(() => ui.showInfo(`Grafica in modalità compatibile (${reason})`, 4000)); // ui may not exist yet
};
postfx.onSafeMode = () => {
  diag('safe mode');
  // Still black with the simplest pipeline: drop the features most likely to break on this GPU
  renderer.shadowMap.enabled = false;
  daynight.sky.visible = false;
  daynight.stars.visible = false;
  scene.traverse((o) => { if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { m.needsUpdate = true; }); });
  setTimeout(() => ui.showInfo("Modalità sicura: ombre e cielo disattivati", 4000));
};
postfx.setQuality(settings.quality);

let terrainMesh = createTerrain();
let seaMesh = null;
scene.add(terrainMesh);

const minimap = $('minimap-canvas') ? new Minimap($('minimap-canvas')) : null;

// Keep the drawing buffer matched to the viewport. Mobile browsers report the
// new size late after a rotation or when the URL bar slides, so besides the
// events the render loop re-checks the size twice a second.
let viewW = 0, viewH = 0;
function fitViewport() {
  const w = window.innerWidth, h = window.innerHeight;
  if (w === viewW && h === viewH) return;
  viewW = w; viewH = h;
  renderer.setSize(w, h, false);
  camera.threeCamera.aspect = w / h;
  camera.threeCamera.updateProjectionMatrix();
  postfx.setSize(w, h);
}
window.addEventListener('resize', fitViewport);
window.visualViewport?.addEventListener('resize', fitViewport);
window.addEventListener('orientationchange', () => { setTimeout(fitViewport, 250); setTimeout(fitViewport, 800); });
setInterval(fitViewport, 500);
fitViewport();

camera.attachInput(renderer.domElement);
camera.roadPoint = (x, z) => nearestRoadPoint(x, z);

// ── Zoom: wheel, pinch, buttons ───────────────────────────────────────────────
renderer.domElement.addEventListener('wheel', (e) => { e.preventDefault(); camera.adjustZoom(e.deltaY * 0.0012); }, { passive: false });
let pinch0 = 0, zoom0 = 1;
const pinchDist = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
renderer.domElement.addEventListener('touchstart', (e) => { if (e.touches.length === 2) { pinch0 = pinchDist(e); zoom0 = camera.zoomFactor; } }, { passive: true });
renderer.domElement.addEventListener('touchmove', (e) => { if (e.touches.length === 2) { e.preventDefault(); camera.setZoom(zoom0 * (pinch0 / pinchDist(e))); } }, { passive: false });
$('btn-zoom-in') ?.addEventListener('pointerdown', () => camera.adjustZoom(-0.25));
$('btn-zoom-out')?.addEventListener('pointerdown', () => camera.adjustZoom(0.33));

// ── World state ───────────────────────────────────────────────────────────────
let worldGroup = null, waterMesh = null, areaMesh = null, elevFn = null;
let loadedProj = createProjection(DEFAULT_LAT, DEFAULT_LNG);
let loadedRoads = [];
let roadSegs = [];
let imagery = null;
let isLoading = false;
let loadToken = 0;
let totalTime = 0;

async function loadArea(lat, lng, { preserveCar = false, savedCarX = 0, savedCarZ = 0 } = {}) {
  const token = ++loadToken;
  const tLoad = performance.now();
  const [rawData, newElevFn] = await Promise.all([
    fetchOSMData(lat, lng, LOAD_RADIUS_METERS).finally(() => diag(`osm ${((performance.now() - tLoad) / 1000).toFixed(1)}s`)),
    fetchElevation(lat, lng, LOAD_RADIUS_METERS).finally(() => diag(`dem ${((performance.now() - tLoad) / 1000).toFixed(1)}s`)),
  ]);
  if (token !== loadToken) return; // a newer request superseded this one

  const proj = createProjection(lat, lng);
  const d = parseOSMData(rawData);

  const newTerrain   = createTerrain(LOAD_RADIUS_METERS + 400, newElevFn);
  const newSea       = buildSeaMesh(d.coastlines, proj, LOAD_RADIUS_METERS);
  const newAreas     = buildAreaMesh(d.areas, proj, newElevFn);
  const newWater     = buildWaterMesh(d.areas, proj, newElevFn);
  const group = new THREE.Group();
  group.add(newAreas,
    buildRoadMesh(d.roads, proj, newElevFn),
    buildRailwayMesh(d.railways, proj, newElevFn),
    buildBarrierMesh(d.barriers, proj, newElevFn),
    buildBuildingMesh(d.buildings, proj, newElevFn),
    buildBridgeMesh(d.roads, proj, newElevFn),
    buildTreeMesh(d.trees, d.treeRows, proj, newElevFn),
    buildAmenityMesh(d.fountains, d.buildings, proj, newElevFn),
    buildTrafficLightsMesh(d.trafficSignals, proj, newElevFn));
  if (newWater) group.add(newWater);

  // Atomic swap
  if (worldGroup) { scene.remove(worldGroup); disposeGroup(worldGroup); }
  scene.remove(terrainMesh); disposeGroup(terrainMesh);
  if (seaMesh) { scene.remove(seaMesh); disposeGroup(seaMesh); }
  if (imagery) { imagery.texture.dispose(); imagery = null; }

  terrainMesh = newTerrain; seaMesh = newSea; worldGroup = group;
  waterMesh = newWater; areaMesh = newAreas; elevFn = newElevFn; loadedProj = proj;
  loadedRoads = d.roads;
  scene.add(terrainMesh, worldGroup);
  if (seaMesh) scene.add(seaMesh);

  if (photoreal) photoreal.setOrigin(lat, lng, elevFn.absoluteOffset ?? 0);
  applyPhotorealVisibility();

  car.elevFn = elevFn;
  car.grid = new CollisionGrid(buildCollidables(d.buildings, d.barriers, proj));
  camera.grid = car.grid;
  roadSegs = buildRoadSegments(d.roads, proj);
  daynight.setLocation(lat, lng);
  if (minimap) minimap.setCenter(lat, lng, LOAD_RADIUS_METERS);

  if (preserveCar) {
    car.x -= savedCarX; car.z -= savedCarZ;
    camera.shiftOrigin(savedCarX, savedCarZ);
    skids.shiftOrigin(savedCarX, savedCarZ);
    smoke.shiftOrigin(savedCarX, savedCarZ);
  } else {
    const start = findStartPosition(d.roads, proj);
    car.reset(start.x, start.z, start.angle);
    skids.clear();
    mission.stop();
  }
  traffic.load(d.roads, proj, elevFn, car.x, car.z);
  carMesh.sync(car.state, elevFn);
  camera.update(car.state, 0, elevFn);

  diag(`area pronta ${((performance.now() - tLoad) / 1000).toFixed(1)}s (${rawData.source ?? 'overpass'}, ${d.buildings.length} edifici)`);
  // Aerial imagery streams in afterwards; the world is already drivable.
  if (settings.satellite && !photoreal) requestImagery(token);
}

async function requestImagery(token = loadToken) {
  const terrain = terrainMesh;
  try {
    const img = await loadImagery(terrain, loadedProj, renderer);
    if (token !== loadToken || terrain !== terrainMesh) { img.texture.dispose(); return; }
    imagery = img;
    applySatellite();
  } catch (err) {
    console.warn('[imagery]', err.message);
  }
}

// ── Photorealistic city (Google 3D Tiles, optional) ─────────────────────────
let photoreal = null;
function applyPhotorealVisibility() {
  const on = !!photoreal && !photoreal.failed;
  if (worldGroup) worldGroup.visible = !on;
  if (terrainMesh) terrainMesh.visible = !on;
  if (seaMesh) seaMesh.visible = !on;
  $('photoreal-attrib')?.classList.toggle('visible', on);
}
let photorealReq = 0;
async function setPhotoreal(on) {
  const req = ++photorealReq;
  if (photoreal) { photoreal.dispose(); photoreal = null; }
  if (on) {
    const key = (settings.googleKey || '').trim();
    if (!key) {
      setTimeout(() => ui.showError('Inserisci la tua chiave API Google (Map Tiles API) nel menu'), 0);
    } else {
      let PhotorealCity;
      try { ({ PhotorealCity } = await import('./photoreal.js')); }  // loaded only when used
      catch (e) { diag('photoreal import: ' + e.message); return; }
      if (req !== photorealReq) return; // toggled again meanwhile
      photoreal = new PhotorealCity(renderer, camera.threeCamera, key, {
        mobile: isTouchDevice(),
        onError: (msg) => {
          diag('photoreal: ' + msg);
          ui.showError('Città 3D Google non disponibile: chiave non valida o Map Tiles API non abilitata');
          applyPhotorealVisibility();
        },
      });
      scene.add(photoreal.root);
      if (loadedProj && elevFn) {
        const c = loadedProj.unproject(0, 0);
        photoreal.setOrigin(c.lat, c.lon, elevFn.absoluteOffset ?? 0);
      }
    }
  }
  applyPhotorealVisibility();
  if (!photoreal && settings.satellite && !imagery && worldGroup) requestImagery();
}

function applySatellite() {
  const on = settings.satellite && !!imagery;
  setTerrainImagery(terrainMesh, imagery, on);
  if (areaMesh) areaMesh.visible = !on; // OSM landuse polygons would hide the photo
}

// ── UI wiring ─────────────────────────────────────────────────────────────────
const ui = initUI(async (lat, lng) => {
  isLoading = true;
  try { await loadArea(lat, lng); localStorage.setItem('osm3d_last', JSON.stringify({ lat, lng })); }
  finally { isLoading = false; }
}, () => loadedProj ? loadedProj.unproject(car.x, car.z) : null);

/** Bind every element in `ids` (desktop + side menu copies) to one setting. */
function bindSetting(ids, key, apply, { event = 'input', read = (el) => el.value, write = (el, v) => { el.value = v; } } = {}) {
  const els = ids.map($).filter(Boolean);
  const set = (v, save = true) => {
    settings[key] = v;
    els.forEach(el => write(el, v));
    apply(v);
    if (save) saveSettings();
  };
  els.forEach(el => el.addEventListener(event, () => set(read(el))));
  set(settings[key], false);
  return set;
}
const checkbox = { event: 'change', read: (el) => el.checked, write: (el, v) => { el.checked = v; } };

$('settings-btn')?.addEventListener('click', () => {
  const open = $('settings-panel').classList.toggle('visible');
  $('settings-btn').classList.toggle('active', open);
});

bindSetting(['setting-max-speed', 'side-max-speed'], 'maxSpeed', (v) => {
  car.maxSpeed = +v / 3.6;
  ['setting-max-speed-val', 'side-max-speed-val'].forEach(id => { if ($(id)) $(id).textContent = `${v} km/h`; });
});
bindSetting(['setting-collisions', 'side-collisions'], 'collisions', (v) => { car.noClip = !v; }, checkbox);
const setSteerMode = bindSetting(['side-steer'], 'steerMode', async (v) => {
  controls.steerMode = v;
  document.documentElement.classList.toggle('steer-buttons', v === 'buttons');
  document.documentElement.classList.toggle('steer-tilt', v === 'tilt');
  if (v === 'tilt') {
    // iOS grants motion access only inside a user gesture: wait for the first touch
    if (navigator.userActivation && !navigator.userActivation.isActive) {
      await new Promise(r => window.addEventListener('pointerdown', r, { once: true }));
    }
    const ok = await controls.enableTilt(true);
    if (!ok) setTimeout(() => { ui.showError('Sensore di movimento non disponibile: uso il trascinamento'); setSteerMode('drag'); }, 0);
    else setTimeout(() => ui.showInfo('Tieni il telefono dritto: quella è la posizione neutra', 2500), 0);
  } else controls.enableTilt(false);
}, { event: 'change' });
bindSetting(['setting-assist', 'side-assist'], 'assist', (v) => { car.assist = v; }, { event: 'change' });
bindSetting(['setting-satellite', 'side-satellite'], 'satellite', (v) => {
  if (v && !imagery && worldGroup) requestImagery();
  applySatellite();
}, checkbox);
bindSetting(['setting-google-key', 'side-google-key'], 'googleKey', () => {}, { event: 'change' });
bindSetting(['setting-photoreal', 'side-photoreal'], 'photoreal', (v) => setPhotoreal(v), checkbox);
['setting-google-key', 'side-google-key'].forEach(id => $(id)?.addEventListener('change', () => {
  if (settings.photoreal) setPhotoreal(true); // new key: reconnect
}));
bindSetting(['setting-quality', 'side-quality'], 'quality', (v) => { if (postfx.preset !== v) postfx.setQuality(v); }, { event: 'change' });

const fmtHour = (h) => `${String(Math.floor(h) % 24).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;
const setTimeAuto = bindSetting(['setting-time-auto', 'side-time-auto'], 'realTime', (v) => daynight.setRealTime(v), checkbox);
bindSetting(['setting-time', 'side-time'], 'hour', (v) => {
  if (settings.realTime) return;
  daynight.setHour(parseFloat(v));
  ['setting-time-val', 'side-time-val'].forEach(id => { if ($(id)) $(id).textContent = fmtHour(+v); });
});
['setting-time', 'side-time'].forEach(id => $(id)?.addEventListener('input', () => {
  if (settings.realTime) { setTimeAuto(false); daynight.setHour(parseFloat($(id).value)); }
}));

bindSetting(['setting-weather', 'side-weather'], 'weather', (v) => {
  weather.setType(v);
  car.gripScale = WEATHER_GRIP[v] ?? 1;
  daynight.setOvercast(v === 'none' ? 0 : v === 'rain' ? 0.85 : 0.65);
  audio.rain = v === 'rain' ? 1 : 0;
}, { event: 'change' });

// ── Actions ───────────────────────────────────────────────────────────────────
function toggleFly() {
  car.flying = !car.flying;
  if (!car.flying) { car.y = 0; car.altSpeed = 0; }
  controls.flying = car.flying;
  $('btn-fly')?.classList.toggle('active', car.flying);
  $('side-fly-btn')?.classList.toggle('active', car.flying);
  $('fly-touch-cluster')?.classList.toggle('visible', car.flying);
}
function cycleCamera() { ui.showInfo(`Visuale: ${camera.cycleMode()}`, 1200); }
function resetToRoad() {
  const p = nearestRoadPoint(car.x, car.z);
  if (p) { car.reset(p.x, p.z, p.angle); ui.showInfo('Auto riposizionata sulla strada', 1500); }
}
function toggleRace() {
  if (mission.active) { mission.stop(); ui.showInfo('Gara annullata', 1500); return; }
  const key = `${loadedProj.centerLat.toFixed(2)},${loadedProj.centerLng.toFixed(2)}`;
  if (!mission.start(loadedRoads, loadedProj, car, key)) ui.showError('Poche strade qui per una gara.');
}
function toggleMute() { ui.showInfo(audio.toggleMute() ? 'Audio disattivato' : 'Audio attivo', 1200); }

$('btn-fly')?.addEventListener('click', toggleFly);
$('btn-camera')?.addEventListener('click', cycleCamera);
$('btn-race')?.addEventListener('click', toggleRace);
$('side-race-btn')?.addEventListener('click', toggleRace);
$('side-camera-btn')?.addEventListener('click', cycleCamera);
$('btn-reset')?.addEventListener('click', resetToRoad);

window.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName) || e.repeat) return;
  switch (e.code) {
    case 'KeyF': toggleFly(); break;
    case 'KeyC': cycleCamera(); break;
    case 'KeyR': resetToRoad(); break;
    case 'KeyT': toggleRace(); break;
    case 'KeyM': toggleMute(); break;
    case 'KeyN': {
      const hours = [7, 12, 18.6, 21.5];
      const h = daynight.hour;
      const next = hours.find(x => x > h + 0.1) ?? hours[0];
      setTimeAuto(false);
      daynight.setHour(next);
      ui.showInfo(`Ora: ${fmtHour(next)}`, 1000);
      break;
    }
  }
});

// ── Startup: last place, else default ─────────────────────────────────────────
{
  const last = JSON.parse(localStorage.getItem('osm3d_last') || 'null');
  const lat = last?.lat ?? DEFAULT_LAT, lng = last?.lng ?? DEFAULT_LNG;
  const start = () => {
    isLoading = true;
    ui.showLoading('Caricamento della città…');
    loadArea(lat, lng)
      .then(() => ui.hideLoading())
      .catch((err) => {
        console.error('Failed to load area:', err);
        ui.showLoadFailed('I server delle mappe OpenStreetMap sono occupati in questo momento. Riprova tra qualche secondo.', start);
      })
      .finally(() => { isLoading = false; });
  };
  start();
}

// ── Render loop ───────────────────────────────────────────────────────────────
const clock = new THREE.Clock();
let fpsAcc = 0, fpsN = 0;

function animate() {
  requestAnimationFrame(animate);
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);
  totalTime += dt;

  controls.update(dt);
  car.obstacles = traffic.obstacles;
  car.update(dt, controls.state);
  const s = car.state;
  const night = daynight.nightFactor;

  carMesh.sync(s, elevFn, { night, dt });
  carMesh.group.visible = !camera.isInterior || camera.modeName !== 'Paraurti';
  camera.update(s, dt, elevFn);
  traffic.update(dt, s, night);
  skids.update(s, elevFn);
  smoke.update(s, dt, elevFn, 1 - night * 0.8, renderer.domElement.height * 0.9);
  daynight.update(camera.threeCamera);
  mission.update(dt, s, loadedProj, elevFn, totalTime);
  audio.update(s, dt);

  buildingUniforms.uNight.value = night;
  const wetTarget = weather.type === 'rain' ? 1 : weather.type === 'snow' ? 0.4 : 0;
  roadUniforms.uWet.value += (wetTarget - roadUniforms.uWet.value) * Math.min(1, dt * 0.3);
  if (waterMesh?.material?.uniforms?.time) waterMesh.material.uniforms.time.value = totalTime;
  weather.update(dt, s.x, s.y ?? 0, s.z);

  if (minimap) minimap.draw(s, loadedProj, mission.target(loadedProj));
  followShadow(sun, s.x, elevFn ? elevFn(s.x, s.z) : 0, s.z);

  ui.updateHUD(s);
  checkWorldBounds();
  if (photoreal && !photoreal.failed) {
    photoreal.setBrightness(1 - night * 0.75);
    photoreal.update(dt, s, elevFn);
    if ((totalTime % 1) < dt) $('photoreal-attrib').textContent = 'Google · ' + photoreal.attributions();
  }
  postfx.render(night, true);

  // Adaptive quality: drop one preset if the frame rate stays low
  // (ignore loading hitches: geometry building blocks the main thread)
  if (isLoading || rawDt > 0.25) { fpsAcc = 0; fpsN = 0; }
  else { fpsAcc += rawDt; fpsN++; }
  if (fpsAcc > 5) {
    const fps = fpsN / fpsAcc; fpsAcc = 0; fpsN = 0;
    if (fps < 28 && settings.autoQuality !== false) {
      const order = QUALITY_ORDER;
      const i = order.indexOf(postfx.preset);
      if (i >= 0 && i < order.length - 1) {
        postfx.setQuality(order[i + 1]);
        settings.quality = postfx.preset; saveSettings();
        ['setting-quality', 'side-quality'].forEach(id => { if ($(id)) $(id).value = order[i + 1]; });
        ui.showInfo(`Qualità ridotta a "${order[i + 1]}" (${fps.toFixed(0)} fps)`, 2500);
      }
    }
  }
}
animate();

// Debug handle (handy from the devtools console)
window.__osm3d = { scene, sun, car, daynight, camera, postfx, traffic, controls };

// ── Seamless streaming: prefetch ahead, reload when far from centre ──────────
// Reload centres are snapped to a ~220 m grid so the area the car is heading
// to can be prefetched (OSM + DEM) and the reload becomes a cache hit.
const SNAP = 0.002;
const snap = (v) => Math.round(v / SNAP) * SNAP;
let prefetched = '';
function checkWorldBounds() {
  if (isLoading) return;
  const { x, z } = car;
  const dist = Math.hypot(x, z);

  if (dist > WORLD_RELOAD_TRIGGER * 0.55 && dist <= WORLD_RELOAD_TRIGGER) {
    const lead = WORLD_RELOAD_TRIGGER - dist + 30;
    const g = loadedProj.unproject(x + Math.sin(car.angle) * lead, z + Math.cos(car.angle) * lead);
    const lat = snap(g.lat), lon = snap(g.lon);
    const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
    if (key !== prefetched) {
      prefetched = key;
      prefetchOSMData(lat, lon, LOAD_RADIUS_METERS);
      fetchElevation(lat, lon, LOAD_RADIUS_METERS);
    }
  }
  if (dist <= WORLD_RELOAD_TRIGGER) return;

  const g = loadedProj.unproject(x, z);
  const lat = snap(g.lat), lon = snap(g.lon);
  const c = loadedProj.project(lat, lon); // new origin expressed in current coordinates
  isLoading = true;
  ui.setStatus('⟳ Caricamento zona vicina…');
  loadArea(lat, lon, { preserveCar: true, savedCarX: c.x, savedCarZ: c.z })
    .catch((err) => { console.warn('Auto-reload failed:', err); ui.showError('Impossibile caricare la zona vicina.'); })
    .finally(() => { isLoading = false; });
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function loadSettings() {
  const def = { v: 2, maxSpeed: 198, collisions: true, assist: 'full', steerMode: 'drag', satellite: true, photoreal: false, googleKey: '', quality: defaultQuality(),
                hour: 12, realTime: false, weather: 'none' };
  try {
    const saved = JSON.parse(localStorage.getItem('osm3d_settings') || '{}');
    // v1 saved a GPU-heavy default on phones (black screens): reset rendering choices
    if (saved.v !== 2) { delete saved.quality; delete saved.realTime; delete saved.hour; }
    if (saved.assist === undefined && saved.esc === false) saved.assist = 'sport'; // old ESC checkbox
    delete saved.esc;
    return { ...def, ...saved, v: 2 };
  } catch { return def; }
}
function saveSettings() { localStorage.setItem('osm3d_settings', JSON.stringify(settings)); }

const VEHICLE_ROADS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified',
  'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);

function buildRoadSegments(roads, proj) {
  const segs = [];
  for (const r of roads) {
    if (!VEHICLE_ROADS.has(r.highway) || r.bridge) continue;
    for (let i = 0; i < r.nodes.length - 1; i++) {
      const a = proj.project(r.nodes[i].lat, r.nodes[i].lon), b = proj.project(r.nodes[i + 1].lat, r.nodes[i + 1].lon);
      segs.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z });
    }
  }
  return segs;
}

function nearestRoadPoint(x, z) {
  let best = null, bd = Infinity;
  for (const s of roadSegs) {
    const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz;
    if (l2 < 0.01) continue;
    const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / l2));
    const px = s.ax + t * dx, pz = s.az + t * dz;
    const d = (px - x) ** 2 + (pz - z) ** 2;
    if (d < bd) { bd = d; best = { x: px, z: pz, angle: Math.atan2(dx, dz) }; }
  }
  return best;
}

function findStartPosition(roads, proj) {
  const PREFERRED = new Set(['residential', 'secondary', 'tertiary', 'primary', 'unclassified']);
  for (const pass of [PREFERRED, VEHICLE_ROADS]) {
    let best = null, bestDist = Infinity;
    for (const road of roads) {
      if (!pass.has(road.highway) || road.bridge || !road.nodes || road.nodes.length < 2) continue;
      for (let i = 0; i < road.nodes.length - 1; i++) {
        const p0 = proj.project(road.nodes[i].lat, road.nodes[i].lon);
        const p1 = proj.project(road.nodes[i + 1].lat, road.nodes[i + 1].lon);
        if (Math.hypot(p1.x - p0.x, p1.z - p0.z) < 12) continue; // need room to start
        const mx = (p0.x + p1.x) / 2, mz = (p0.z + p1.z) / 2;
        const dist = mx * mx + mz * mz;
        if (dist < bestDist) { bestDist = dist; best = { x: mx, z: mz, angle: Math.atan2(p1.x - p0.x, p1.z - p0.z) }; }
      }
    }
    if (best) return best;
  }
  return { x: 0, z: 0, angle: 0 };
}

function buildCollidables(buildings, barriers, proj) {
  const segs = [];
  const add = (nodes) => {
    for (let i = 0; i < nodes.length - 1; i++) {
      const a = proj.project(nodes[i].lat, nodes[i].lon), b = proj.project(nodes[i + 1].lat, nodes[i + 1].lon);
      segs.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z });
    }
  };
  for (const b of buildings) if (b.nodes?.length) add(b.nodes);
  for (const b of barriers) if (b.nodes?.length && b.barrierType !== 'hedge') add(b.nodes);
  return segs;
}

function disposeGroup(obj) {
  obj.traverse((c) => {
    c.geometry?.dispose();
    if (c.material) (Array.isArray(c.material) ? c.material : [c.material]).forEach(m => m.dispose());
  });
}
