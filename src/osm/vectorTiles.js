import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { VECTOR_TILEJSON_URL, VECTOR_TILE_ZOOM } from '../constants.js';

/**
 * OSM data from OpenFreeMap vector tiles (OpenMapTiles schema), served by a
 * CDN: fast and reliable, unlike the public Overpass servers.
 *
 * The tiles are converted into an Overpass-shaped JSON ({elements: [...]}) so
 * parser.js, the traffic graph (shared node ids) and the cache work unchanged.
 *
 * All coordinates are handled on the global integer grid of the zoom level
 * (tile * extent + local), where vertices are identical in neighbouring tiles.
 * Every feature is clipped to its own tile, so pieces of one road from two
 * tiles meet exactly on the border; border points are then welded so they
 * share a node id (connected road graph).
 */

const EXTENT = 4096;
const WELD = 2.5; // grid units (~1 m) — merges border points of the same road
const SNAP_METERS = 2.5; // dead ends this close to another road are joined to it

/**
 * Tile simplification can drop the shared vertex of a T-junction, leaving the
 * side road ending next to (not on) the main road: the traffic graph would be
 * cut there. Each dangling end close to another road is inserted into it.
 */
function snapJunctions(lines, nodeXY, tol) {
  const deg = new Map();
  for (const l of lines) l.ids.forEach((id, i) => deg.set(id, (deg.get(id) ?? 0) + (i === 0 || i === l.ids.length - 1 ? 1 : 2)));
  // Spatial hash of segments
  const C = tol * 8, grid = new Map();
  const key = (x, y) => `${Math.floor(x / C)},${Math.floor(y / C)}`;
  lines.forEach((l, li) => {
    for (let i = 1; i < l.ids.length; i++) {
      const a = nodeXY[l.ids[i - 1] - 1], b = nodeXY[l.ids[i] - 1];
      const seen = new Set();
      for (let t = 0; t <= 1; t += 0.25) {
        const k = key(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
        if (seen.has(k)) continue; seen.add(k);
        (grid.get(k) ?? grid.set(k, []).get(k)).push([li, l.ids[i - 1], l.ids[i]]);
      }
    }
  });
  const inserts = new Map(); // line index → [{a, b, id}]
  for (const l of lines) {
    for (const end of [l.ids[0], l.ids[l.ids.length - 1]]) {
      if (deg.get(end) !== 1) continue;
      const p = nodeXY[end - 1];
      let best = null, bestD = tol;
      const gx = Math.floor(p[0] / C), gy = Math.floor(p[1] / C);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const [li, ia, ib] of grid.get(`${gx + dx},${gy + dy}`) ?? []) {
          if (lines[li] === l || ia === end || ib === end) continue;
          if ((lines[li].tags.layer ?? '0') !== (l.tags.layer ?? '0')) continue; // passes over/under
          const a = nodeXY[ia - 1], b = nodeXY[ib - 1];
          const ex = b[0] - a[0], ey = b[1] - a[1], L = ex * ex + ey * ey || 1;
          const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / L));
          const d = Math.hypot(a[0] + ex * t - p[0], a[1] + ey * t - p[1]);
          if (d < bestD) { bestD = d; best = { li, ia, ib, t }; }
        }
      }
      if (!best) continue;
      deg.set(end, 2);
      const near = best.t * Math.sqrt((nodeXY[best.ib - 1][0] - nodeXY[best.ia - 1][0]) ** 2 + (nodeXY[best.ib - 1][1] - nodeXY[best.ia - 1][1]) ** 2);
      const far = Math.sqrt((nodeXY[best.ib - 1][0] - nodeXY[best.ia - 1][0]) ** 2 + (nodeXY[best.ib - 1][1] - nodeXY[best.ia - 1][1]) ** 2) - near;
      if (near < tol * 0.4 || far < tol * 0.4) {
        // Close to an existing vertex: reuse it
        const target = near < far ? best.ia : best.ib;
        const k = l.ids[0] === end ? 0 : l.ids.length - 1;
        l.ids[k] = target;
      } else {
        (inserts.get(best.li) ?? inserts.set(best.li, []).get(best.li)).push({ a: best.ia, b: best.ib, id: end });
      }
    }
  }
  for (const [li, list] of inserts) {
    const l = lines[li];
    for (const { a, b, id } of list) {
      for (let i = 1; i < l.ids.length; i++) {
        if (l.ids[i - 1] === a && l.ids[i] === b) { l.ids.splice(i, 0, id); break; }
      }
    }
  }
}

let _template = null;
async function tileTemplate() {
  if (_template) return _template;
  const res = await fetch(VECTOR_TILEJSON_URL, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`TileJSON HTTP ${res.status}`);
  const tj = await res.json();
  if (!tj.tiles?.[0]) throw new Error('TileJSON senza tile');
  _template = tj.tiles[0];
  return _template;
}

async function fetchTile(url) {
  let lastErr;
  for (let i = 0; i < 3; i++) {
    try {
      if (i) await new Promise(r => setTimeout(r, 800 * i));
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (res.status === 204 || res.status === 404) return null; // empty sea tile
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.arrayBuffer();
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// ── Tag mapping (OpenMapTiles → OSM tags understood by parser.js) ───────────
const ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const RAIL_SUB = new Set(['rail', 'tram', 'light_rail', 'narrow_gauge', 'subway']);

function roadTags(p) {
  if (p.brunnel === 'tunnel') return null; // underground: would show on the surface
  const t = {};
  if (ROAD_CLASSES.has(p.class)) t.highway = p.class + (p.ramp ? '_link' : '');
  else if (p.class === 'minor') t.highway = 'residential';
  else if (p.class === 'service') t.highway = 'service';
  else if (p.class === 'track') t.highway = 'track';
  else if (p.class === 'path') t.highway = p.subclass || 'path';
  else if ((p.class === 'rail' || p.class === 'transit') && RAIL_SUB.has(p.subclass)) t.railway = p.subclass;
  else return null;
  if (p.service) t.service = p.service;
  if (p.oneway === 1 || p.oneway === -1) t.oneway = 'yes';
  if (p.brunnel === 'bridge') t.bridge = 'yes';
  if (p.layer) t.layer = String(p.layer);
  return t;
}

function areaTags(layer, p) {
  if (layer === 'water') return p.brunnel === 'tunnel' ? null : { natural: 'water' };
  if (layer === 'landcover') {
    if (p.subclass === 'park' || p.subclass === 'garden') return { leisure: p.subclass };
    return ({
      grass: { landuse: 'grass' }, wood: { natural: 'wood' }, farmland: { landuse: 'farmland' },
      sand: { natural: 'sand' }, wetland: { natural: 'wetland' }, rock: { natural: 'bare_rock' },
    })[p.class] ?? null;
  }
  if (layer === 'landuse') {
    if (['residential', 'commercial', 'industrial', 'retail', 'cemetery', 'military'].includes(p.class)) return { landuse: p.class };
    if (['pitch', 'playground', 'track', 'garden'].includes(p.class)) return { leisure: p.class };
    return null;
  }
  return null;
}

// ── Clipping on the global grid ──────────────────────────────────────────────
/** Clip a polyline to the box; returns the pieces inside. */
function clipLine(pts, x0, y0, x1, y1) {
  const out = [];
  let cur = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    // Liang–Barsky, computed from a canonical endpoint order so the cut point is
    // bit-identical whichever tile clips the segment
    const swap = a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
    const p = swap ? b : a, q = swap ? a : b;
    const dx = q[0] - p[0], dy = q[1] - p[1];
    let t0 = 0, t1 = 1, ok = true;
    for (const [pp, qq] of [[-dx, p[0] - x0], [dx, x1 - p[0]], [-dy, p[1] - y0], [dy, y1 - p[1]]]) {
      if (pp === 0) { if (qq < 0) { ok = false; break; } continue; }
      const r = qq / pp;
      if (pp < 0) { if (r > t1) { ok = false; break; } if (r > t0) t0 = r; }
      else { if (r < t0) { ok = false; break; } if (r < t1) t1 = r; }
    }
    if (!ok) { if (cur) { out.push(cur); cur = null; } continue; }
    const P = t0 === 0 ? p : [p[0] + dx * t0, p[1] + dy * t0];
    const Q = t1 === 1 ? q : [p[0] + dx * t1, p[1] + dy * t1];
    const s = swap ? Q : P, e = swap ? P : Q;
    if (!cur) cur = [s];
    cur.push(e);
    const cutEnd = swap ? t0 > 0 : t1 < 1;
    if (cutEnd) { out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out.filter(l => l.length >= 2);
}

/** Sutherland–Hodgman clip of a ring to the box. */
function clipRing(ring, x0, y0, x1, y1) {
  let pts = ring;
  const edges = [
    (p) => p[0] >= x0, (p) => p[0] <= x1, (p) => p[1] >= y0, (p) => p[1] <= y1,
  ];
  const cut = [
    (a, b) => [x0, a[1] + (b[1] - a[1]) * (x0 - a[0]) / (b[0] - a[0])],
    (a, b) => [x1, a[1] + (b[1] - a[1]) * (x1 - a[0]) / (b[0] - a[0])],
    (a, b) => [a[0] + (b[0] - a[0]) * (y0 - a[1]) / (b[1] - a[1]), y0],
    (a, b) => [a[0] + (b[0] - a[0]) * (y1 - a[1]) / (b[1] - a[1]), y1],
  ];
  for (let k = 0; k < 4 && pts.length; k++) {
    const inside = edges[k], next = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const ia = inside(a), ib = inside(b);
      if (ia) next.push(a);
      if (ia !== ib) next.push(cut[k](a, b));
    }
    pts = next;
  }
  return pts;
}

function signedArea(r) {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[i][1] + r[j][1]);
  return s;
}

/** MVT polygon rings → [{outer, holes}] (winding decides outer vs hole). */
function classifyRings(rings) {
  const polys = [];
  let ccw;
  for (const r of rings) {
    const a = signedArea(r);
    if (a === 0) continue;
    if (ccw === undefined) ccw = a < 0;
    if (ccw === a < 0) polys.push({ outer: r, holes: [] });
    else if (polys.length) polys[polys.length - 1].holes.push(r);
  }
  return polys;
}

// ── Main ────────────────────────────────────────────────────────────────────
export async function fetchVectorOSM(lat, lng, radiusMeters) {
  const z = VECTOR_TILE_ZOOM, n = 2 ** z, N = n * EXTENT;
  const dLat = (radiusMeters / 6_371_000) * (180 / Math.PI);
  const dLng = dLat / Math.cos(lat * Math.PI / 180);
  const gx = (lon) => (lon + 180) / 360 * N;
  const gy = (la) => (1 - Math.asinh(Math.tan(la * Math.PI / 180)) / Math.PI) / 2 * N;
  // Region of interest on the grid (features outside are dropped)
  const rx0 = gx(lng - dLng), rx1 = gx(lng + dLng), ry0 = gy(lat + dLat), ry1 = gy(lat - dLat);

  const template = await tileTemplate();
  const jobs = [];
  for (let tx = Math.floor(rx0 / EXTENT); tx <= Math.floor(rx1 / EXTENT); tx++) {
    for (let ty = Math.floor(ry0 / EXTENT); ty <= Math.floor(ry1 / EXTENT); ty++) {
      const url = template.replace('{z}', z).replace('{x}', tx).replace('{y}', ty);
      jobs.push(fetchTile(url).then(buf => ({ tx, ty, buf })));
    }
  }
  const tiles = await Promise.all(jobs);

  const elements = [];
  const nodeIds = new Map();      // "gx,gy" → id
  const nodeXY = [];              // id-1 → [gx, gy]
  let nextWay = 1;
  const nodeId = (p) => {
    const k = `${Math.round(p[0] * 8)},${Math.round(p[1] * 8)}`;
    let id = nodeIds.get(k);
    if (!id) { id = nodeXY.length + 1; nodeIds.set(k, id); nodeXY.push(p); }
    return id;
  };
  const wayNodes = (pts, closed) => {
    const ids = [];
    for (const p of pts) { const id = nodeId(p); if (ids[ids.length - 1] !== id) ids.push(id); }
    if (closed && ids.length > 2) { if (ids[0] !== ids[ids.length - 1]) ids.push(ids[0]); }
    return ids;
  };
  const inROI = (pts) => {
    let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
    for (const p of pts) { if (p[0] < a) a = p[0]; if (p[0] > b) b = p[0]; if (p[1] < c) c = p[1]; if (p[1] > d) d = p[1]; }
    return b >= rx0 && a <= rx1 && d >= ry0 && c <= ry1;
  };
  const lines = [];      // {ids, tags}
  const borderIds = new Set();

  for (const { tx, ty, buf } of tiles) {
    if (!buf) continue;
    const tile = new VectorTile(new PbfReader(buf));
    const x0 = tx * EXTENT, y0 = ty * EXTENT, x1 = x0 + EXTENT, y1 = y0 + EXTENT;
    const grid = (ext) => (ring) => ring.map(p => [x0 + p.x * EXTENT / ext, y0 + p.y * EXTENT / ext]);

    const tr = tile.layers.transportation;
    const toGridT = grid(tr?.extent ?? EXTENT);
    for (let i = 0; tr && i < tr.length; i++) {
      const f = tr.feature(i);
      if (f.type !== 2) continue;
      const tags = roadTags(f.properties);
      if (!tags) continue;
      for (const part of f.loadGeometry()) {
        let pts = toGridT(part);
        if (f.properties.oneway === -1) pts = pts.reverse();
        for (const piece of clipLine(pts, x0, y0, x1, y1)) {
          if (!inROI(piece)) continue;
          const ids = wayNodes(piece, false);
          if (ids.length < 2) continue;
          const onBorder = (p) => p[0] === x0 || p[0] === x1 || p[1] === y0 || p[1] === y1;
          if (onBorder(piece[0])) borderIds.add(ids[0]);
          if (onBorder(piece[piece.length - 1])) borderIds.add(ids[ids.length - 1]);
          lines.push({ ids, tags });
        }
      }
    }

    for (const layerName of ['building', 'water', 'landcover', 'landuse']) {
      const L = tile.layers[layerName];
      const toGrid = grid(L?.extent ?? EXTENT);
      for (let i = 0; L && i < L.length; i++) {
        const f = L.feature(i);
        if (f.type !== 3) continue;
        const p = f.properties;
        let tags;
        if (layerName === 'building') {
          if ((p.render_min_height ?? 0) > 0 || p.hide_3d) continue; // raised parts: not supported
          tags = { building: 'yes', height: String(Math.max(3, p.render_height ?? 10)) };
          if (p.colour) tags['building:colour'] = p.colour;
        } else {
          tags = areaTags(layerName, p);
          if (!tags) continue;
        }
        for (const poly of classifyRings(f.loadGeometry().map(toGrid))) {
          const outer = clipRing(poly.outer, x0, y0, x1, y1);
          if (outer.length < 3 || !inROI(outer)) continue;
          const outerIds = wayNodes(outer, true);
          if (outerIds.length < 4) continue;
          const holes = poly.holes.map(h => clipRing(h, x0, y0, x1, y1)).filter(h => h.length >= 3)
            .map(h => wayNodes(h, true)).filter(h => h.length >= 4);
          if (layerName === 'building' && holes.length) {
            const members = [{ type: 'way', ref: nextWay, role: 'outer' }];
            elements.push({ type: 'way', id: nextWay++, nodes: outerIds });
            for (const h of holes) { members.push({ type: 'way', ref: nextWay, role: 'inner' }); elements.push({ type: 'way', id: nextWay++, nodes: h }); }
            elements.push({ type: 'relation', id: nextWay++, tags: { type: 'multipolygon', ...tags }, members });
          } else {
            elements.push({ type: 'way', id: nextWay++, nodes: outerIds, tags });
          }
        }
      }
    }
  }

  // Weld border endpoints of roads cut by the tile grid (≈1 m apart at most)
  const remap = new Map();
  const border = [...borderIds];
  for (let i = 0; i < border.length; i++) {
    const a = border[i]; if (remap.has(a)) continue;
    const pa = nodeXY[a - 1];
    for (let j = i + 1; j < border.length; j++) {
      const b = border[j]; if (remap.has(b)) continue;
      const pb = nodeXY[b - 1];
      if (Math.abs(pa[0] - pb[0]) < WELD && Math.abs(pa[1] - pb[1]) < WELD) remap.set(b, a);
    }
  }
  for (const l of lines) l.ids = l.ids.map(id => remap.get(id) ?? id).filter((id, k, arr) => k === 0 || id !== arr[k - 1]);
  // Roads first (so a street joins the street, not a footpath next to it), then everything
  const tol = SNAP_METERS / (40_075_016 * Math.cos(lat * Math.PI / 180) / N);
  const isPath = (h) => ['footway', 'path', 'cycleway', 'steps', 'pedestrian', 'track', 'bridleway', 'corridor', 'platform'].includes(h);
  snapJunctions(lines.filter(l => l.tags.highway && !isPath(l.tags.highway) && l.ids.length >= 2), nodeXY, tol);
  snapJunctions(lines.filter(l => l.tags.highway && l.ids.length >= 2), nodeXY, tol);
  for (const l of lines) {
    if (l.ids.length >= 2) elements.push({ type: 'way', id: nextWay++, nodes: l.ids, tags: l.tags });
  }

  // Nodes (ids are disjoint from way ids by offset)
  const OFFSET = 1e9;
  for (const el of elements) {
    if (el.nodes) el.nodes = el.nodes.map(id => id + OFFSET);
  }
  for (let i = 0; i < nodeXY.length; i++) {
    const [x, y] = nodeXY[i];
    elements.push({
      type: 'node', id: i + 1 + OFFSET,
      lon: x / N * 360 - 180,
      lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / N))) * 180 / Math.PI,
    });
  }
  return { elements, source: 'openfreemap' };
}
