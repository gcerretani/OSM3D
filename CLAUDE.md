# OSM3D — Claude Code Guide

This file tells Claude Code how to work with this project.

## Development Commands

```bash
npm run dev      # Start Vite dev server on http://localhost:5173
npm run build    # Production build → dist/
npm run preview  # Serve production build locally
```

No test suite yet. Correctness is verified by running `npm run dev` and manually testing in the browser.

## Architecture Overview

Vanilla JS ES modules + Three.js + Vite. No framework. No type system.

```
src/
  main.js          ← entry: wires everything, runs rAF render loop
  scene.js         ← Three.js renderer/scene/lights (call once)
  camera.js        ← follow camera with zoom; exposes setZoom/adjustZoom
  ui.js            ← DOM: search, GPS button, HUD, loading overlay, error toast
  constants.js     ← ALL magic numbers live here (physics, road widths, colours)
  osm/
    fetcher.js     ← Overpass API POST + localStorage 24h cache
    parser.js      ← OSM JSON → {roads[], buildings[]} with full tag extraction
    projection.js  ← WGS84 → local XZ metres; createProjection(lat, lng)
  geometry/
    roads.js       ← road mesh: offset-polyline with miter joins, merged geometry
    buildings.js   ← building mesh: manual wall quads + ShapeGeometry roof, vertex colours
    terrain.js     ← flat ground plane
  car/
    car.js         ← arcade physics state machine; update(dt, input)
    carMesh.js     ← procedural Three.js car model; sync(state) each frame
    controls.js    ← keyboard + touch pointer events → {forward,backward,left,right}
```

## Coordinate Convention

- **+X = east**, **+Z = south**, **+Y = up**
- `angle = 0` → car faces +Z (south); angle increases counter-clockwise from above
- Car position is in world metres relative to the loaded area centre (0, 0)
- `group.rotation.y = angle` — Three.js positive-Y rotation = CCW from above = matches

## Key Invariants

- **Steering sign**: `input.left → +STEER_MAX_ANGLE` (angle increases = CCW = left); `input.right → −STEER_MAX_ANGLE`. Do not flip.
- **Building Z**: `ShapeGeometry` roof uses `(p.x, -p.z)` shape coords + `rotateX(-π/2)` to land at `(x, height, +z)`. Using `+p.z` breaks it (z-flip bug).
- **Merge geometries**: roads and buildings each merge into ONE `BufferGeometry` to minimise draw calls. Do not add per-object `Mesh` for static world geometry.
- **dt cap**: render loop caps `dt = Math.min(rawDt, 0.05)` to prevent physics explosion after tab switch.
- **Shadow target**: `sun.target.position` is updated every frame to follow the car; without this, shadows disappear far from origin.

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
| Overpass API | Fetch OSM roads & buildings | None (POST, rate-limited) |
| Nominatim | Geocode text search | None (requires User-Agent header) |
| Browser Geolocation | GPS button | User permission prompt |

Overpass endpoint: `https://overpass-api.de/api/interpreter`  
Fallback: `https://overpass.kumi.systems/api/interpreter`

## Deployment

GitHub Actions workflow in `.github/workflows/deploy.yml` builds and deploys to GitHub Pages on every push. The `VITE_BASE=/OSM3D/` env var is injected at build time so asset paths resolve correctly under the subdirectory URL.

Local dev uses `base: '/'` (Vite default, falls back when `VITE_BASE` is unset).
