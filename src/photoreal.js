import * as THREE from 'three';
import { TilesRenderer } from '3d-tiles-renderer';
import {
  GoogleCloudAuthPlugin, ReorientationPlugin, GLTFExtensionsPlugin,
  TileCompressionPlugin, UnloadTilesPlugin, TilesFadePlugin,
} from '3d-tiles-renderer/plugins';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import {
  PHOTOREAL_ERROR_TARGET, PHOTOREAL_ERROR_TARGET_MOBILE, PHOTOREAL_GEOID_GUESS,
} from './constants.js';

/**
 * Google Photorealistic 3D Tiles: the real city (photogrammetry) instead of
 * the procedural OSM meshes. Needs the user's own Google Maps Platform key
 * (Map Tiles API). Physics, traffic and collisions still use OSM data.
 *
 * Frames: ReorientationPlugin puts the given lat/lon at the origin with
 * X = west, Z = north; the game uses X = east, Z = south, hence the extra
 * 180° turn of `root` about Y.
 *
 * Height: the DEM gives orthometric heights, the tiles are ellipsoidal (they
 * differ by the geoid, ~40–50 m in Europe) and the DEM is coarse. The tileset
 * is therefore shifted vertically so that the photographed road under the car
 * matches the height the physics uses (rays cast every few frames).
 */
const DEG = Math.PI / 180;
const _ray = new THREE.Raycaster();
const _down = new THREE.Vector3(0, -1, 0);
const _o = new THREE.Vector3();

let _draco = null;

export class PhotorealCity {
  constructor(renderer, camera, apiKey, { mobile = false, onError = () => {} } = {}) {
    this.renderer = renderer;
    this.camera = camera;
    this.onError = onError;
    this.root = new THREE.Group();
    this.root.rotation.y = Math.PI;
    this.root.name = 'photoreal';
    this.materials = new Set();
    this.offset = 0;          // vertical shift applied to the tileset
    this.calibrated = false;
    this._rejects = 0;
    this._t = 0;
    this._failed = false;

    if (!_draco) {
      _draco = new DRACOLoader().setDecoderPath(`${import.meta.env.BASE_URL}draco/`);
    }
    const tiles = new TilesRenderer();
    tiles.registerPlugin(new GoogleCloudAuthPlugin({ apiToken: apiKey, autoRefreshToken: true }));
    tiles.registerPlugin(new GLTFExtensionsPlugin({ dracoLoader: _draco }));
    tiles.registerPlugin(new TileCompressionPlugin());
    tiles.registerPlugin(new UnloadTilesPlugin());
    tiles.registerPlugin(new TilesFadePlugin());
    this.reorient = new ReorientationPlugin({ lat: 0, lon: 0, height: 0 });
    tiles.registerPlugin(this.reorient);
    tiles.errorTarget = mobile ? PHOTOREAL_ERROR_TARGET_MOBILE : PHOTOREAL_ERROR_TARGET;
    if (mobile) { // phones: keep the GPU memory in check
      tiles.lruCache.minBytesSize = 0.12 * 2 ** 30;
      tiles.lruCache.maxBytesSize = 0.2 * 2 ** 30;
    }
    tiles.setCamera(camera);
    tiles.setResolutionFromRenderer(camera, renderer);

    tiles.addEventListener('load-model', ({ scene }) => {
      scene.traverse((o) => {
        if (!o.isMesh) return;
        o.castShadow = false; o.receiveShadow = false;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          // Photographs already contain lighting: show them as they are
          m.toneMapped = false;
          this.materials.add(m);
          m.color?.setScalar(this._brightness ?? 1);
        }
      });
    });
    tiles.addEventListener('dispose-model', ({ scene }) => {
      scene.traverse((o) => {
        if (!o.isMesh) return;
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => this.materials.delete(m));
      });
    });
    tiles.addEventListener('load-error', ({ error, url }) => {
      if (this._failed) return;
      // The root tileset failing means a bad key or the API not enabled
      const root = !tiles.root;
      console.warn('[photoreal] load error', url, error);
      if (root) { this._failed = true; this.onError(error?.message ?? String(error)); }
    });

    this.tiles = tiles;
    this.root.add(tiles.group);
  }

  get failed() { return this._failed; }

  /** Move the origin to a new area centre. absElev = DEM height of the centre. */
  setOrigin(lat, lng, absElev = 0) {
    const r = this.reorient;
    r.lat = lat * DEG; r.lon = lng * DEG; r.height = absElev + PHOTOREAL_GEOID_GUESS;
    if (this.tiles.root) r.transformLatLonHeightToOrigin(r.lat, r.lon, r.height);
    this.offset = 0; this.root.position.y = 0;
    this.calibrated = false; this._rejects = 0;
  }

  /** Night / overcast dimming of the photographed textures. */
  setBrightness(b) {
    if (Math.abs((this._brightness ?? 1) - b) < 0.01) return;
    this._brightness = b;
    for (const m of this.materials) m.color?.setScalar(b);
  }

  update(dt, car, elevFn) {
    const tiles = this.tiles;
    this.camera.updateMatrixWorld();
    tiles.setResolutionFromRenderer(this.camera, this.renderer);
    tiles.update();

    // Vertical calibration on the road under the car
    this._t += dt;
    if (!elevFn || this._t < (this.calibrated ? 0.5 : 0.15)) return;
    this._t = 0;
    _o.set(car.x, elevFn(car.x, car.z) + 300, car.z);
    _ray.set(_o, _down);
    _ray.far = 900;
    _ray.firstHitOnly = true;
    const hit = _ray.intersectObject(tiles.group, true)[0];
    if (!hit) return;
    const want = elevFn(car.x, car.z) - (hit.point.y - this.offset);
    if (!this.calibrated) {
      this.offset = want; this.calibrated = true;
    } else if (Math.abs(want - this.offset) > 4) {
      // Probably a tree, a roof or a bridge over the car: ignore unless persistent
      if (++this._rejects > 8) { this.offset = want; this._rejects = 0; }
    } else {
      this._rejects = 0;
      this.offset += (want - this.offset) * 0.25;
    }
    this.root.position.y = this.offset;
  }

  /** Attribution strings required by Google (shown on screen while active). */
  attributions() {
    return this.tiles.getAttributions().filter(a => a.type === 'string').map(a => a.value).join(' · ');
  }

  dispose() {
    this.root.removeFromParent();
    this.tiles.dispose();
    this.materials.clear();
  }
}
