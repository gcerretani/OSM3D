import { OVERPASS_URLS } from '../constants.js';
import { fetchVectorOSM } from './vectorTiles.js';

/**
 * Overpass download with:
 *  - hedged requests across mirrors (a second mirror starts if the first is
 *    slow; the first good answer wins, the rest are aborted)
 *  - IndexedDB cache (7 days). localStorage's ~5 MB quota could not hold a
 *    single dense city block, so the old cache mostly never hit.
 */

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const HEDGE_DELAY_MS = 7000;

function bboxFromCenter(lat, lng, r) {
  const dLat = (r / 6_371_000) * (180 / Math.PI);
  const dLng = dLat / Math.cos(lat * Math.PI / 180);
  return { south: lat - dLat, north: lat + dLat, west: lng - dLng, east: lng + dLng };
}

function buildQuery(s, w, n, e) {
  const b = `${s},${w},${n},${e}`;
  return `[out:json][timeout:90];
(
  way["highway"](${b});
  way["building"](${b});
  relation["building"]["type"="multipolygon"](${b});
  way["landuse"](${b});
  way["natural"](${b});
  way["leisure"](${b});
  way["waterway"~"^(river|stream|canal|drain)$"](${b});
  way["railway"~"^(rail|tram|light_rail|narrow_gauge|subway)$"](${b});
  way["barrier"~"^(wall|fence|hedge|retaining_wall|guard_rail)$"](${b});
  node["natural"="tree"](${b});
  node["amenity"="fountain"](${b});
  node["highway"="traffic_signals"](${b});
);
out body;
>;
out skel qt;`;
}

// ── IndexedDB (tiny promise wrapper) ────────────────────────────────────────
let _dbP = null;
function db() {
  if (_dbP) return _dbP;
  _dbP = new Promise((resolve) => {
    if (!('indexedDB' in window)) return resolve(null);
    const req = indexedDB.open('osm3d', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('overpass');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  return _dbP;
}
async function cacheGet(key) {
  const d = await db(); if (!d) return null;
  return new Promise((res) => {
    const r = d.transaction('overpass').objectStore('overpass').get(key);
    r.onsuccess = () => res(r.result ?? null); r.onerror = () => res(null);
  });
}
async function cachePut(key, value) {
  const d = await db(); if (!d) return;
  return new Promise((res) => {
    const tx = d.transaction('overpass', 'readwrite');
    tx.objectStore('overpass').put(value, key);
    tx.oncomplete = tx.onerror = () => res();
  });
}

async function postOverpass(url, query, signal) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `data=${encodeURIComponent(query)}`,
    signal,
  });
  if (!res.ok) throw new Error(`${new URL(url).host}: HTTP ${res.status}`);
  const text = await res.text();
  if (!text.startsWith('{')) throw new Error(`${new URL(url).host}: server busy`);
  const data = JSON.parse(text);
  if (!data?.elements) throw new Error('Invalid Overpass response');
  return data;
}

/** Race mirrors with staggered starts; resolves with the first success. */
function hedged(query) {
  return new Promise((resolve, reject) => {
    const ctrls = [];
    const errors = [];
    let done = false, started = 0;
    const startNext = () => {
      if (done || started >= OVERPASS_URLS.length) return;
      const url = OVERPASS_URLS[started++];
      const ctrl = new AbortController();
      ctrls.push(ctrl);
      const timer = setTimeout(startNext, HEDGE_DELAY_MS);
      postOverpass(url, query, AbortSignal.any ? AbortSignal.any([ctrl.signal, AbortSignal.timeout(95000)]) : ctrl.signal)
        .then((data) => {
          if (done) return;
          done = true; clearTimeout(timer);
          ctrls.forEach(c => c !== ctrl && c.abort());
          resolve(data);
        })
        .catch((err) => {
          clearTimeout(timer);
          if (done) return;
          errors.push(err.message);
          if (errors.length === OVERPASS_URLS.length) reject(new Error('Overpass non raggiungibile — ' + errors.join('; ')));
          else startNext(); // fail fast to the next mirror
        });
    };
    startNext();
  });
}

export async function fetchOSMData(lat, lng, radiusMeters) {
  const b = bboxFromCenter(lat, lng, radiusMeters);
  const r = (n) => Math.round(n * 1000) / 1000;
  const area = `${r(b.south)},${r(b.west)},${r(b.north)},${r(b.east)}`;
  const keyOverpass = `v3:${area}`, keyTiles = `vt1:${area}`;

  // Cached data first (Overpass data is richer: trees, traffic lights, walls)
  for (const key of [keyOverpass, keyTiles]) {
    try {
      const hit = await cacheGet(key);
      if (hit && Date.now() - hit.timestamp < CACHE_TTL_MS) return hit.data;
    } catch { /* cache is best effort */ }
  }

  // 1) Vector tiles from a CDN: fast and reliable
  try {
    const data = await fetchVectorOSM(lat, lng, radiusMeters);
    if (data.elements.length) {
      cachePut(keyTiles, { data, timestamp: Date.now() }).catch(() => {});
      return data;
    }
  } catch (e) {
    console.warn('Vector tiles failed, falling back to Overpass:', e.message);
  }

  // 2) Overpass. Public servers are often briefly overloaded (429/504): retry rounds with backoff
  const query = buildQuery(b.south, b.west, b.north, b.east);
  let data, lastErr;
  for (let round = 0; round < 3 && !data; round++) {
    if (round) await new Promise(r => setTimeout(r, 2500 * round));
    try { data = await hedged(query); } catch (e) { lastErr = e; }
  }
  if (!data) throw lastErr;
  cachePut(keyOverpass, { data, timestamp: Date.now() }).catch(() => {});
  return data;
}

/** Background prefetch (e.g. the area the car is heading to). Never throws. */
export function prefetchOSMData(lat, lng, radiusMeters) {
  return fetchOSMData(lat, lng, radiusMeters).catch(() => null);
}
