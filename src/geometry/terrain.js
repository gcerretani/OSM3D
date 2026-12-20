import * as THREE from 'three';
import { IMAGERY_URL, stitchTiles, lonLatToPixel, bboxAround } from '../osm/tiles.js';

/**
 * Terrain mesh following the DEM. Starts with a procedural grass texture and
 * can be upgraded in place with aerial imagery via applyImagery() once tiles
 * arrive (the world is playable meanwhile).
 *
 * @param {number}   half    Half-size in metres
 * @param {Function} elevFn  elevFn(x, z) → metres
 */
export function createTerrain(half = 1100, elevFn = null) {
  const segs = Math.min(256, Math.round((2 * half) / 8));
  const geo  = new THREE.PlaneGeometry(2 * half, 2 * half, segs, segs);
  geo.rotateX(-Math.PI / 2);

  if (elevFn) {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setY(i, elevFn(pos.getX(i), pos.getZ(i)));
    pos.needsUpdate = true;
  }
  geo.computeVertexNormals();

  // Keep procedural UVs (tiled grass) in uv1; imagery UVs go in uv when applied
  const grassUV = geo.attributes.uv.clone();
  for (let i = 0; i < grassUV.count; i++) grassUV.setXY(i, grassUV.getX(i) * 22, grassUV.getY(i) * 22);
  geo.setAttribute('uv', grassUV);

  const mat = new THREE.MeshStandardMaterial({
    map: _grassTexture(), roughness: 0.97, metalness: 0,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.position.y = -0.06;
  mesh.userData.half = half;
  return mesh;
}

/**
 * Download aerial imagery for the terrain extent and drape it exactly:
 * each vertex gets the Web-Mercator UV of its own lat/lon.
 */
export async function loadImagery(terrain, proj, renderer) {
  const half = terrain.userData.half;
  const { centerLat: lat, centerLng: lng } = proj;
  const bbox = bboxAround(lat, lng, half);

  const tileMetres = 40075016 * Math.cos(lat * Math.PI / 180) / 2 ** 17;
  const tilesAcross = Math.ceil((2 * half) / tileMetres) + 1;
  // Phones: half resolution (¼ of the memory) to stay within mobile GPU limits
  const touch = matchMedia('(pointer: coarse)').matches;
  const z = !touch && tilesAcross <= 13 ? 17 : 16;

  const st = await stitchTiles(IMAGERY_URL, bbox, z, { timeoutMs: 30000 });
  if (st.failures > 0.3 * (st.width / 256) * (st.height / 256)) throw new Error('too many imagery tiles failed');

  const tex = new THREE.CanvasTexture(st.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;

  const geo = terrain.geometry;
  const pos = geo.attributes.position;
  const uv  = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const g = proj.unproject(pos.getX(i), pos.getZ(i));
    const p = lonLatToPixel(g.lat, g.lon, z);
    uv[i * 2]     = (p.px - st.originPx) / st.width;
    uv[i * 2 + 1] = 1 - (p.py - st.originPy) / st.height;
  }
  return { texture: tex, uv };
}

/** Swap the terrain to imagery (or back) — cheap, keeps both resources. */
export function setTerrainImagery(terrain, imagery, enabled) {
  const mat = terrain.material;
  const geo = terrain.geometry;
  if (!geo.userData.grassUV) geo.userData.grassUV = geo.attributes.uv;
  if (!mat.userData.grass)   mat.userData.grass   = mat.map;
  if (enabled && imagery) {
    if (!geo.userData.imgUV) geo.userData.imgUV = new THREE.BufferAttribute(imagery.uv, 2);
    geo.setAttribute('uv', geo.userData.imgUV);
    mat.map = imagery.texture;
    mat.roughness = 0.9;
  } else {
    geo.setAttribute('uv', geo.userData.grassUV);
    mat.map = mat.userData.grass;
    mat.roughness = 0.97;
  }
  mat.needsUpdate = true;
}

let _grass = null;
function _grassTexture() {
  if (_grass) return _grass;
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(S, S);
  const h = (x, y) => { const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n); };
  // Value noise with lattice wrapped at period P → the texture tiles seamlessly
  const vn = (x, y, P) => {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    const w = (v) => ((v % P) + P) % P;
    const g = (a, b) => h(w(a), w(b));
    return g(ix, iy) * (1 - ux) * (1 - uy) + g(ix + 1, iy) * ux * (1 - uy)
         + g(ix, iy + 1) * (1 - ux) * uy + g(ix + 1, iy + 1) * ux * uy;
  };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const n = vn(x / 32, y / 32, S / 32) * 0.5 + vn(x / 16, y / 16, S / 16) * 0.3 + vn(x / 8, y / 8, S / 8) * 0.2;
    const i = (y * S + x) * 4;
    id.data[i]     = 58 + n * 50;
    id.data[i + 1] = 88 + n * 55;
    id.data[i + 2] = 48 + n * 25;
    id.data[i + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  _grass = new THREE.CanvasTexture(c);
  _grass.wrapS = _grass.wrapT = THREE.RepeatWrapping;
  _grass.colorSpace = THREE.SRGBColorSpace;
  return _grass;
}
