/**
 * Slippy-map tile helpers shared by the DEM (elevation) and imagery loaders.
 * Converts between WGS84 and Web-Mercator "global pixel" coordinates and
 * stitches tiles into a single canvas.
 */

export const TERRARIUM_URL = (z, x, y) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
export const IMAGERY_URL = (z, x, y) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;

/** Global pixel coordinates (256 px tiles) of lat/lon at zoom z. */
export function lonLatToPixel(lat, lon, z) {
  const n = 256 * 2 ** z;
  const s = Math.sin(lat * Math.PI / 180);
  return {
    px: (lon + 180) / 360 * n,
    py: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n,
  };
}

async function loadTileBitmap(url, signal) {
  const res = await fetch(url, { signal, mode: 'cors' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return createImageBitmap(await res.blob());
}

/**
 * Fetch and stitch every tile covering the lat/lon bbox.
 * @returns {Promise<{canvas, ctx, z, originPx, originPy, width, height}>}
 */
export async function stitchTiles(urlFn, bbox, z, { timeoutMs = 20000, required = true } = {}) {
  const nw = lonLatToPixel(bbox.north, bbox.west, z);
  const se = lonLatToPixel(bbox.south, bbox.east, z);
  const tx0 = Math.floor(nw.px / 256), ty0 = Math.floor(nw.py / 256);
  const tx1 = Math.floor(se.px / 256), ty1 = Math.floor(se.py / 256);
  const width = (tx1 - tx0 + 1) * 256, height = (ty1 - ty0 + 1) * 256;

  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  const signal = AbortSignal.timeout(timeoutMs);
  const jobs = [];
  let failures = 0;
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      jobs.push(loadTileBitmap(urlFn(z, tx, ty), signal)
        .then(bmp => ctx.drawImage(bmp, (tx - tx0) * 256, (ty - ty0) * 256))
        .catch(() => { failures++; }));
    }
  }
  await Promise.all(jobs);
  if (required && failures === jobs.length) throw new Error('all tiles failed');
  return { canvas, ctx, z, originPx: tx0 * 256, originPy: ty0 * 256, width, height, failures };
}

/** Lat/lon bbox around a centre, in metres. */
export function bboxAround(lat, lng, halfMeters) {
  const dLat = halfMeters / 111320;
  const dLon = halfMeters / (111320 * Math.cos(lat * Math.PI / 180));
  return { south: lat - dLat, north: lat + dLat, west: lng - dLon, east: lng + dLon };
}
