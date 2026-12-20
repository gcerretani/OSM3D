# OSM3D — Claude Code Guide

This file tells Claude Code how to work with this project.

## Development Commands

```bash
npm run dev      # Start Vite dev server on http://localhost:5173
npm run build    # Production build → dist/
npm run preview  # Serve production build locally
```

No test suite yet. Correctness is verified by running `npm run dev` and manually testing in the browser.
`window.__osm3d` exposes `{scene, sun, car, daynight, camera, postfx, traffic, controls}` for console debugging.

## Architecture Overview

Vanilla JS ES modules + Three.js + Vite. No framework. No type system.

```
src/
  main.js          ← entry: wires everything, loadArea(), streaming, settings, rAF loop
  scene.js         ← renderer (ACES, PCF soft shadows), lights, followShadow() texel-snapped
  postfx.js        ← quality presets (low = direct render, no composer; medium+ = HDR target → GTAO → bloom → OutputPass),
                     framebuffer checks, black-frame watchdog → fallback to low → safe mode
  daynight.js      ← Sky shader + PMREM IBL (scene.environment), real solar position, stars, overcast
  camera.js        ← critically damped chase cam (g-force lag, look into corners, wall avoidance), hood, bumper,
                     TV trackside cams (road-snapped, line of sight), drone; drag to orbit, B = look back
  ui.js            ← search (Photon autocomplete + Nominatim fallback), GPS, HUD, toasts
  audio.js         ← procedural Web Audio: engine, tyre squeal, wind, rain, impacts
  mission.js       ← checkpoint race on the real road network + drift scoring
  traffic.js       ← AI cars on a directed road graph (lanes, oneway, IDM car-following)
  minimap.js       ← OSM raster minimap, car-up, checkpoint marker
  photoreal.js     ← optional Google Photorealistic 3D Tiles (user key), lazy-loaded; hides procedural world
  weather.js       ← rain/snow particles
  effects.js       ← skid marks (ring-buffer ribbons) + tyre smoke (points) from per-wheel slip
  constants.js     ← ALL magic numbers live here (physics, road widths, colours, endpoints)
  physics/
    collisionGrid.js ← spatial hash of wall segments for car collisions
  osm/
    fetcher.js     ← cache (IndexedDB 7 days) → OpenFreeMap vector tiles → Overpass fallback (hedged mirrors)
    vectorTiles.js ← MVT z14 → Overpass-shaped JSON (tile clipping, border welding, T-junction snapping)
    parser.js      ← OSM JSON → {roads[], buildings[], …} with full tag extraction
    projection.js  ← WGS84 → local XZ metres; createProjection(lat, lng)
    tiles.js       ← slippy-tile math + stitching (DEM and imagery)
    elevation.js   ← Terrarium DEM tiles (z14) → 6 m grid → bilinear elevFn(x, z)
  geometry/
    roads.js       ← densified offset-polyline strips, dashed centre line, asphalt/wet shader
    buildings.js   ← walls + roofs, windows (glossy by day, lit at night), plaster shader
    terrain.js     ← DEM-following terrain; loadImagery() drapes Esri aerial photos
    …              ← areas, water, sea, trees, railways, barriers, bridges, amenities, traffic lights
  car/
    car.js         ← 4-wheel RWD model: combined-slip tyre curve, implicit wheel spin, torque curve + auto gearbox,
                     LSD, lagged load transfer, assists (full / sport / off: ABS, TCS, ESC, counter-steer, slide limit)
    carMesh.js     ← procedural car: arched side silhouette extruded + plan/tumblehome shaping, details ray-cast
                     onto the body, profiled tyres, spring-damper body motion from physics ax/ay, contact shadow
    controls.js    ← keyboard (ramped), touch (analog drag pad / tilt / buttons), Gamepad → {throttle, brake, steer, handbrake}
```

## Coordinate Convention

- **+X = east**, **+Z = south**, **+Y = up**
- `angle = 0` → car faces +Z (south); angle increases counter-clockwise from above
- Car position is in world metres relative to the loaded area centre (0, 0)
- `group.rotation.y = angle` — Three.js positive-Y rotation = CCW from above = matches

## Key Invariants

- **Steering sign**: `steer > 0` = left → positive wheel angle → angle increases (CCW). Do not flip.
- **Car body frame**: forward `F = (sin a, cos a)`, left `L = (cos a, −sin a)`; `vx` along F, `vy` along L, `yawRate = da/dt`. Wheels are indexed FL, FR, RL, RR (left = +y body = +x in the car mesh group). 8 substeps per frame; the wheel-spin update is implicit (linearised tyre slope) — keep it so, explicit integration explodes. Below ~3 m/s yaw/side-slip blend to kinematics.
- **Car tuning**: all vehicle numbers are in constants.js (tyre peak slip/angle, torque curve, ratios, brake torques). Sanity targets: 0–100 ≈ 6.3 s, 100–0 ≈ 39 m with ABS, handbrake turn recoverable with assists `full`/`sport`, spin possible with `off`.
- **Shader patches**: roads (`roadUniforms.uWet`) and building walls (`buildingUniforms.uNight`, attribute `win`) use `onBeforeCompile` with a `customProgramCacheKey`. Every wall geometry must carry the `win` attribute or `mergeGeometries` fails.
- **Streaming**: reload centres are snapped to a 0.002° grid so the next area can be prefetched (OSM + DEM) before the car reaches it.
- **Building Z**: `ShapeGeometry` roof uses `(p.x, -p.z)` shape coords + `rotateX(-π/2)` to land at `(x, height, +z)`. Using `+p.z` breaks it (z-flip bug).
- **Merge geometries**: roads and buildings each merge into ONE `BufferGeometry` to minimise draw calls. Do not add per-object `Mesh` for static world geometry.
- **dt cap**: render loop caps `dt = Math.min(rawDt, 0.05)` to prevent physics explosion after tab switch.
- **Mobile**: touch devices default to the `low` preset (no EffectComposer: HalfFloat/MSAA targets go black on some mobile GPUs). Never call `renderer.setSize(w, h)` without `false`: CSS stretches the canvas over the viewport, and `fitViewport()` in main.js resizes the buffer (also polled, since mobile resize events arrive late). `html.touch` / `html.compact` classes (set inline in index.html) drive the mobile layout; settings live in the drawer `#side-menu`.
- **Vector tiles**: everything is computed on the global z14 integer grid so neighbouring tiles agree; roads are clipped per tile and welded at borders. Junction vertices can be lost by tile simplification, so dangling road ends within 2.5 m of another road (same `layer`) are snapped into it — keep this or the traffic graph falls apart.
- **Photoreal**: ReorientationPlugin gives X=west/Z=north, so `root.rotation.y = π` maps to the game frame. Vertical offset is calibrated by raycasting the tiles under the car (DEM is orthometric, tiles are ellipsoidal). Physics/traffic keep using OSM + DEM. Draco decoder is served from `public/draco/`.
- **Settings**: stored in localStorage with a version (`v: 2`); bump it and migrate when a default must override old saves.
- **Diagnostics**: menu → "Diagnostica grafica" shows GPU, preset, buffer size, shader errors and fallbacks (copied to clipboard) — ask users for it when they report rendering problems.
- **Shadow target**: `followShadow()` moves sun + target with the car every frame (±140 m frustum, texel-snapped). The sun *direction* lives in `sun.userData.dir` (set by DayNightCycle).

## Adding New Features — Patterns to Follow

### New car control key
Add the key code to `Controls._setupKeyboard()` and expose a new field in `this.state`. Use it in `Car.update()`.

### New OSM tag
Extract it in `parser.js` (both the `way` block and the `relation` block). Add it to the building/road object. Use it in the corresponding geometry builder.

### New geometry type
Create `src/geometry/myType.js`, export `buildMyTypeMesh(data, proj)`, import and call it in `main.js → loadArea()`. Add to `worldGroup`. Dispose in `disposeGroup()`.

### Changing camera behaviour
All camera logic is in `src/camera.js`. The `zoomFactor` scales both `CAMERA_DISTANCE` and `CAMERA_HEIGHT`. The lerp smoothing constants are `POS_LERP_K` and `LOOK_LERP_K`.

## External APIs

| API | Usage | Auth |
|---|---|---|
| OpenFreeMap vector tiles (`VECTOR_TILEJSON_URL`) | Primary OSM source (roads, buildings, water, landuse) | None, CDN |
| Overpass API (3 mirrors, see `OVERPASS_URLS`) | Fallback; richer data (trees, traffic lights, walls) | None (POST, rate-limited) |
| Google Map Tiles API (3D Tiles) | Optional photorealistic city | User's own API key (settings); attribution shown on screen |
| Photon (komoot) | Search autocomplete, reverse geocode | None |
| Nominatim | Search fallback | None — **never send custom headers** (CORS preflight fails) |
| AWS Terrain Tiles (Terrarium) | Elevation (DEM) | None, CORS ok |
| Esri World Imagery | Aerial photo on terrain (toggle) | None; attribution required |
| OSM raster tiles | Minimap | None |
| Browser Geolocation | GPS (needs HTTPS) | User permission prompt |

## Deployment

GitHub Actions workflow in `.github/workflows/deploy.yml` builds and deploys to GitHub Pages on every push. The `VITE_BASE=/OSM3D/` env var is injected at build time so asset paths resolve correctly under the subdirectory URL.

Local dev uses `base: '/'` (Vite default, falls back when `VITE_BASE` is unset).
