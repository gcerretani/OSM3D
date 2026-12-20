# OSM3D — Drive the World

A browser-based 3D driving simulator that renders real-world city geometry from [OpenStreetMap](https://www.openstreetmap.org/) data. Search any city on Earth, spawn a car on a real street, and drive around.

**Live demo:** [gcerretani.github.io/OSM3D](https://gcerretani.github.io/OSM3D/)

![screenshot placeholder](docs/screenshot.png)

---

## Features

- **Real-world geometry** — roads, buildings, landuse, water, trees, railways, barriers from OpenStreetMap
- **Real terrain** — high-resolution DEM (AWS Terrain Tiles) with **aerial imagery** draped on the ground
- **Physically based lighting** — atmospheric sky, image-based lighting from the sky, real sun position for the place/date/time, stars at night, soft shadows, GTAO ambient occlusion, HDR bloom
- **Living city** — lit windows at night, wet reflective asphalt in rain, AI traffic that keeps its lane, respects one-way streets, turns at junctions and keeps a safe distance
- **Realistic driving** — dynamic bicycle model with tyre slip, weight transfer, power oversteer, ESC (switch it off to drift), handbrake, collisions with buildings and cars
- **Gameplay** — checkpoint races on real streets with records per area, drift scoring, 5 camera views
- **Procedural audio** — engine, tyres, wind, rain, impacts (Web Audio, no samples)
- **Search anywhere** — autocomplete (Photon), addresses, coordinates, or **your current GPS position**
- **Seamless streaming** — the next area is prefetched while you drive; OSM data cached in IndexedDB for 7 days
- **Keyboard, touch and gamepad** — analog steering and pedals on gamepads
- **No server needed** — pure static files, deployable on GitHub Pages

---

## Tech Stack

| Role | Library |
|---|---|
| 3D rendering | [Three.js](https://threejs.org/) r167 (WebGL 2) |
| Build / dev server | [Vite](https://vitejs.dev/) 5 |
| OSM data | [OpenFreeMap](https://openfreemap.org/) vector tiles, [Overpass API](https://overpass-api.de/) fallback |
| Photorealistic city (optional) | [Google Photorealistic 3D Tiles](https://developers.google.com/maps/documentation/tile/3d-tiles) via [3d-tiles-renderer](https://github.com/NASA-AMMOS/3DTilesRendererJS) — needs your own API key |
| Geocoding | [Nominatim](https://nominatim.org/) |
| Language | Vanilla JavaScript (ES modules) |

---

## Getting Started

```bash
git clone https://github.com/gcerretani/OSM3D.git
cd OSM3D
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) in your browser.

### Build for production

```bash
npm run build   # output in dist/
npm run preview # serve the built app locally
```

---

## Controls

| Input | Action |
|---|---|
| `W` / `↑` · `S` / `↓` | Throttle · Brake / reverse |
| `A` / `←` · `D` / `→` | Steer |
| `Space` | Handbrake (climb in fly mode) |
| `C` | Cycle camera (chase, far, hood, bumper, TV trackside, drone) |
| `B` (hold) · mouse/touch drag | Look back · orbit the camera |
| `R` | Put the car back on the nearest road |
| `T` | Start / cancel a checkpoint race |
| `N` | Jump to the next time of day |
| `F` | Fly mode |
| `M` | Mute / unmute |
| Gamepad | Left stick steer, RT/LT throttle/brake, X/RB handbrake |
| Touch | Analog steering pad (drag), tilt steering or buttons — menu → Sterzo; assists (full / sport / off) in the menu |
| Scroll / pinch / `+` `−` | Zoom |
| ⊕ button or "La mia posizione" in search | Load the area at your GPS position |

---|---|
| `W` / `↑` | Accelerate |
| `S` / `↓` | Brake / Reverse |
| `A` / `←` | Steer left |
| `D` / `→` | Steer right |
| Scroll wheel | Zoom in / out |
| `+` / `−` buttons | Zoom in / out |
| Pinch (mobile) | Zoom in / out |
| Virtual D-pad (mobile) | Drive |
| GPS button (⊕) | Load area at your current location |

---

## Project Structure

```
OSM3D/
├── index.html              # Single-page app entry + UI overlay
├── src/
│   ├── main.js             # App init, render loop, event wiring
│   ├── scene.js            # Three.js renderer, lights, shadows
│   ├── camera.js           # Third-person follow camera with zoom
│   ├── ui.js               # Search bar, GPS button, HUD, toasts
│   ├── constants.js        # All tunable constants (physics, widths, colours)
│   ├── osm/
│   │   ├── fetcher.js      # cache → vector tiles → Overpass fallback
│   │   ├── vectorTiles.js  # OpenFreeMap MVT → OSM-shaped JSON
│   │   ├── parser.js       # OSM JSON → roads / buildings data model
│   │   └── projection.js   # WGS84 → local XZ metres (equirectangular)
│   ├── geometry/
│   │   ├── roads.js        # Road mesh (miter-join offset polyline)
│   │   ├── buildings.js    # Building mesh (manual walls + ShapeGeometry roof)
│   │   └── terrain.js      # Ground plane
│   └── car/
│       ├── car.js          # Arcade physics (acceleration, friction, steering)
│       ├── carMesh.js      # Procedural 3D car model with animated wheels
│       └── controls.js     # Keyboard + touch pointer input
├── .github/workflows/
│   └── deploy.yml          # GitHub Actions → GitHub Pages auto-deploy
└── package.json
```

---

## How It Works

### Coordinate System

OSM data uses WGS84 (latitude/longitude). The app projects coordinates to a flat local XZ plane centred on the loaded area using an equirectangular approximation:

```
x = (lon − lon₀) × cos(lat₀) × R × π/180
z = −(lat − lat₀) × R × π/180
```

1 unit = 1 metre. Valid within a few kilometres of the centre.

### Data Pipeline

```
Vector tiles / Overpass (IndexedDB cache)  →  OSM JSON  →  parser.js  →  roads[] + buildings[]
                                               ↓              ↓
                                          roads.js      buildings.js
                                               ↓              ↓
                                         road mesh    wall + roof mesh
                                               └──────────────┘
                                                  Three.js scene
```

### Car Physics

Dynamic bicycle model (`src/car/car.js`), 4 substeps per frame:

- **Tyres**: linear cornering stiffness capped by μ·Fz (front/rear loads include longitudinal weight transfer)
- **Combined slip**: rear lateral grip shrinks under drive force → power oversteer; handbrake cuts rear grip
- **Engine**: power-limited drive force with traction cap, aero drag, rolling resistance, 6-speed auto box (rpm for HUD/audio)
- **ESC**: limits yaw rate to what the tyres can sustain and cuts power while sliding (toggle off to drift)
- **Low speed**: blends to a kinematic model below ~5 m/s for stable manoeuvring
- **Weather**: grip ×0.72 in rain, ×0.42 in snow
- **Collisions**: two circles vs. wall segments from a spatial hash, impulse response with yaw torque

---

## Deployment

The included GitHub Actions workflow (`.github/workflows/deploy.yml`) builds the app and publishes it to GitHub Pages on every push to the main branch.

To enable on your fork:
1. Go to **Settings → Pages → Source → GitHub Actions**
2. Push to the branch — the deploy runs automatically

---

## License

This project is licensed under the **GNU General Public License v3.0**.  
See [LICENSE](LICENSE) for the full text.

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), licensed under [ODbL](https://opendatacommons.org/licenses/odbl/).

## Photorealistic city (optional)

Menu → *Città 3D reale* + *Chiave Google*. Create a key in Google Cloud Console with the **Map Tiles API** enabled (billing account required; Google grants a monthly free quota). The key is stored only in your browser's localStorage. Driving physics and traffic still use OpenStreetMap data.
