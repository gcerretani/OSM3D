/**
 * High-resolution terrain elevation from Terrarium DEM tiles
 * (AWS Open Data "Terrain Tiles": SRTM/NED/… fused, ~5–10 m/px at zoom 14–15).
 *
 * The decoded heights are resampled onto a regular grid in local scene metres
 * and exposed as a bilinear elevFn(x, z). The centre elevation is subtracted so
 * the scene origin stays near y = 0. Falls back to flat terrain on failure.
 */
import { TERRARIUM_URL, stitchTiles, lonLatToPixel, bboxAround } from './tiles.js';
import { createProjection } from './projection.js';

const DEM_ZOOM  = 14;
const GRID_STEP = 6; // metres between resampled grid points

const _cache = new Map(); // in-memory: key → elevFn (tiles are HTTP-cached by the browser)

export async function fetchElevation(lat, lng, radiusMeters) {
  const half = radiusMeters + 400; // cover the terrain skirt too
  const key  = `${lat.toFixed(4)},${lng.toFixed(4)},${half}`;
  if (_cache.has(key)) return _cache.get(key);

  let fn;
  try {
    fn = await _build(lat, lng, half);
  } catch (err) {
    console.warn('[elevation] DEM unavailable, using flat terrain:', err.message);
    fn = flatElevation();
  }
  _cache.set(key, fn);
  return fn;
}

export function flatElevation() {
  const f = () => 0;
  f.flat = true;
  return f;
}

async function _build(lat, lng, half) {
  const bbox = bboxAround(lat, lng, half);
  const st   = await stitchTiles(TERRARIUM_URL, bbox, DEM_ZOOM, { timeoutMs: 15000 });
  const img  = st.ctx.getImageData(0, 0, st.width, st.height).data;

  const decode = (px, py) => {
    const x = Math.max(0, Math.min(st.width - 1, px | 0));
    const y = Math.max(0, Math.min(st.height - 1, py | 0));
    const i = (y * st.width + x) * 4;
    return img[i] * 256 + img[i + 1] + img[i + 2] / 256 - 32768;
  };
  // Bilinear sample in global pixel space
  const sample = (gx, gy) => {
    const x = gx - st.originPx - 0.5, y = gy - st.originPy - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    return decode(x0, y0) * (1 - fx) * (1 - fy) + decode(x0 + 1, y0) * fx * (1 - fy)
         + decode(x0, y0 + 1) * (1 - fx) * fy + decode(x0 + 1, y0 + 1) * fx * fy;
  };

  const proj = createProjection(lat, lng);
  const N    = Math.ceil((2 * half) / GRID_STEP) + 1;
  const grid = new Float32Array(N * N);
  for (let j = 0; j < N; j++) {
    const z = -half + j * GRID_STEP;
    for (let i = 0; i < N; i++) {
      const x = -half + i * GRID_STEP;
      const { lat: la, lon: lo } = proj.unproject(x, z);
      const p = lonLatToPixel(la, lo, DEM_ZOOM);
      grid[j * N + i] = sample(p.px, p.py);
    }
  }
  // Light 3×3 smoothing: DEM tiles are 8-bit-ish noisy at this zoom
  const sm = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    let s = 0, c = 0;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ii = i + di, jj = j + dj;
      if (ii < 0 || jj < 0 || ii >= N || jj >= N) continue;
      s += grid[jj * N + ii]; c++;
    }
    sm[j * N + i] = s / c;
  }
  const c0 = sm[((N / 2) | 0) * N + ((N / 2) | 0)];
  for (let k = 0; k < sm.length; k++) sm[k] -= c0;

  const fn = (x, z) => {
    const gx = Math.max(0, Math.min(N - 1.001, (x + half) / GRID_STEP));
    const gz = Math.max(0, Math.min(N - 1.001, (z + half) / GRID_STEP));
    const i0 = gx | 0, j0 = gz | 0, fx = gx - i0, fz = gz - j0;
    const a = sm[j0 * N + i0], b = sm[j0 * N + i0 + 1];
    const c = sm[(j0 + 1) * N + i0], d = sm[(j0 + 1) * N + i0 + 1];
    return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
  };
  fn.absoluteOffset = c0;
  return fn;
}
