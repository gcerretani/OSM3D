# OSM3D — Drive the World

A browser-based 3D driving simulator that renders real-world city geometry from [OpenStreetMap](https://www.openstreetmap.org/) data. Search any city on Earth, spawn a car on a real street, and drive around.

**Live demo:** [gcerretani.github.io/OSM3D](https://gcerretani.github.io/OSM3D/)

![screenshot placeholder](docs/screenshot.png)

---

## Features

- **Real-world geometry** — roads and buildings fetched live from the OpenStreetMap Overpass API
- **Building colours** — reads `building:colour`, `building:material`, and building-type tags to colour each building individually
- **3D buildings** — height from `height`, `building:levels`, or sensible defaults
- **Any location** — search bar powered by Nominatim geocoding
- **GPS support** — one tap to load the area around your current position
- **Keyboard + touch controls** — WASD / arrow keys on desktop; virtual D-pad on mobile
- **Pinch-to-zoom** — two-finger pinch on mobile; scroll wheel on desktop
- **Offline cache** — OSM data cached in `localStorage` for 24 h (instant reload)
- **No server needed** — pure static files, deployable on GitHub Pages or any CDN

---

## Tech Stack

| Role | Library |
|---|---|
| 3D rendering | [Three.js](https://threejs.org/) r167 (WebGL 2) |
| Build / dev server | [Vite](https://vitejs.dev/) 5 |
| OSM data | [Overpass API](https://overpass-api.de/) |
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
│   │   ├── fetcher.js      # Overpass API fetch + localStorage cache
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
Overpass API  →  OSM JSON  →  parser.js  →  roads[] + buildings[]
                                               ↓              ↓
                                          roads.js      buildings.js
                                               ↓              ↓
                                         road mesh    wall + roof mesh
                                               └──────────────┘
                                                  Three.js scene
```

### Car Physics

Arcade-style: no tyre slip model. State: `(x, z, angle, speed, wheelAngle)`.

- **Acceleration**: `speed += ACCEL × dt`
- **Friction**: `speed *= exp(−FRICTION × dt)` (frame-rate independent)
- **Steering**: front wheel angle lerps to target; heading changes proportional to `speed × wheelAngle`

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
