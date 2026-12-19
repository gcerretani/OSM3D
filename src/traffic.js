import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { TRAFFIC_COUNT, ROAD_WIDTHS, DRIVING_SIDE } from './constants.js';

/** Highway types cars may use, with free-flow speed in m/s. */
const DRIVABLE = {
  motorway: 33, motorway_link: 18, trunk: 25, trunk_link: 16,
  primary: 14, primary_link: 12, secondary: 13, secondary_link: 11,
  tertiary: 12, tertiary_link: 10, unclassified: 10, residential: 8.5,
  living_street: 5, service: 6,
};

const PALETTE = [0xf2f2f2, 0x111214, 0x8c8f94, 0xb9bcc0, 0x1d3f7a, 0x8a1c1c,
                 0x23302a, 0xd9d2c0, 0x3a3f47, 0x5b6f86, 0x7a1f2b, 0xe8e4da];

const SPAWN_MIN = 60, SPAWN_MAX = 320, DESPAWN = 380;
const CAR_LEN = 4.4;

/**
 * Traffic agents driving on a directed graph built from OSM ways:
 * they keep their lane (right- or left-hand traffic), respect oneway tags,
 * turn at junctions, keep a safe time gap from the car in front (IDM),
 * slow down for curves and react to collisions with the player.
 * Rendered with two InstancedMeshes (bodies + lamps): 2 draw calls total.
 */
export class Traffic {
  constructor() {
    this._edges  = [];
    this._out    = new Map();  // nodeId → [edgeIdx]
    this._agents = [];
    this._dummy  = new THREE.Object3D();
    this._color  = new THREE.Color();
    this.obstacles = [];       // circles for the player's collision solver
    this.group   = new THREE.Group();
    this._buildMeshes();
  }

  get mesh() { return this.group; }

  load(roads, proj, elevFn, playerX = 0, playerZ = 0) {
    this._elevFn = elevFn;
    this._edges = [];
    this._out = new Map();
    const pos = new Map();

    for (const r of roads) {
      const vmax = DRIVABLE[r.highway];
      if (!vmax || !r.nodes || r.nodes.length < 2 || r.bridge) continue;
      const halfW = (r.width || ROAD_WIDTHS[r.highway] || ROAD_WIDTHS.default) / 2;
      const lane  = r.oneway ? 0 : Math.min(halfW * 0.5, 2.2);
      for (let i = 0; i < r.nodes.length - 1; i++) {
        const a = r.nodes[i], b = r.nodes[i + 1];
        if (a.id == null || b.id == null || a.id === b.id) continue;
        if (!pos.has(a.id)) pos.set(a.id, proj.project(a.lat, a.lon));
        if (!pos.has(b.id)) pos.set(b.id, proj.project(b.lat, b.lon));
        this._addEdge(a.id, b.id, pos, vmax, lane);
        if (!r.oneway) this._addEdge(b.id, a.id, pos, vmax, lane);
      }
    }
    this._agents = [];
    this._spawnAround(playerX, playerZ, true);
  }

  /** Re-base positions after the world origin moved by (dx, dz). */
  shiftOrigin(dx, dz) {
    for (const e of this._edges) { e.ax -= dx; e.az -= dz; e.bx -= dx; e.bz -= dz; }
  }

  _addEdge(from, to, pos, vmax, lane) {
    const p = pos.get(from), q = pos.get(to);
    const dx = q.x - p.x, dz = q.z - p.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) return;
    const ux = dx / len, uz = dz / len;
    // Right-hand vector of the travel direction (left = (uz, −ux) in this frame)
    const side = DRIVING_SIDE === 'left' ? 1 : -1;
    const ox = uz * lane * side, oz = -ux * lane * side;
    const e = { from, to, len, ux, uz, vmax,
                ax: p.x + ox, az: p.z + oz, bx: q.x + ox, bz: q.z + oz,
                heading: Math.atan2(dx, dz) };
    const idx = this._edges.push(e) - 1;
    if (!this._out.has(from)) this._out.set(from, []);
    this._out.get(from).push(idx);
  }

  _spawnAround(px, pz, initial) {
    if (!this._edges.length) return;
    let tries = 0;
    while (this._agents.length < TRAFFIC_COUNT && tries++ < 400) {
      const ei = (Math.random() * this._edges.length) | 0;
      const e  = this._edges[ei];
      const s  = Math.random() * e.len;
      const x  = e.ax + (e.bx - e.ax) * s / e.len, z = e.az + (e.bz - e.az) * s / e.len;
      const d  = Math.hypot(x - px, z - pz);
      if (d > SPAWN_MAX || (!initial && d < SPAWN_MIN) || d < 12) continue;
      if (this._agents.some(a => Math.hypot(a.x - x, a.z - z) < 10)) continue;
      const color = PALETTE[(Math.random() * PALETTE.length) | 0];
      this._agents.push({ edge: ei, s, x, z, heading: e.heading,
        speed: e.vmax * 0.6, desire: 0.8 + Math.random() * 0.35, stun: 0, color, next: -1 });
    }
    this._agents.forEach((a, i) => {
      this._bodies.setColorAt(i, this._color.setHex(a.color));
    });
    if (this._bodies.instanceColor) this._bodies.instanceColor.needsUpdate = true;
  }

  _chooseNext(edgeIdx) {
    const e = this._edges[edgeIdx];
    const outs = this._out.get(e.to);
    if (!outs || !outs.length) return -1;
    const forward = outs.filter(i => this._edges[i].to !== e.from);
    const pool = forward.length ? forward : outs;
    // Prefer going roughly straight; turns are less likely
    let best = pool[0], bestW = -1;
    for (const i of pool) {
      const n = this._edges[i];
      const w = Math.random() * (1.4 + (n.ux * e.ux + n.uz * e.uz));
      if (w > bestW) { bestW = w; best = i; }
    }
    return best;
  }

  update(dt, player, nightFactor = 0) {
    const agents = this._agents;
    const px = player.x, pz = player.z;

    // Despawn far agents, refill around the player
    for (let i = agents.length - 1; i >= 0; i--) {
      if (Math.hypot(agents[i].x - px, agents[i].z - pz) > DESPAWN) agents.splice(i, 1);
    }
    if (agents.length < TRAFFIC_COUNT) this._spawnAround(px, pz, false);

    this.obstacles.length = 0;

    for (const a of agents) {
      let e = this._edges[a.edge];
      if (a.next < 0) a.next = this._chooseNext(a.edge);

      // ── Desired speed: road limit, curve ahead, dead end ────────────────
      let vDes = e.vmax * a.desire;
      const remain = e.len - a.s;
      if (a.next >= 0) {
        const n = this._edges[a.next];
        const cos = e.ux * n.ux + e.uz * n.uz;            // 1 = straight
        const vCurve = 4 + 12 * Math.max(0, cos) ** 2;      // slow for sharp turns
        if (remain < 25) vDes = Math.min(vDes, vCurve + remain * 0.4);
      } else {
        vDes = Math.min(vDes, remain * 0.5);
      }

      // ── Leader: nearest agent / player ahead in a forward cone ─────────
      const fx = Math.sin(a.heading), fz = Math.cos(a.heading);
      let gap = Infinity, vLead = 0;
      const consider = (ox, oz, ov) => {
        const dx = ox - a.x, dz = oz - a.z;
        const along = dx * fx + dz * fz;
        if (along <= 0 || along > 40) return;
        const lat = Math.abs(dx * fz - dz * fx);
        if (lat > 2.4) return;
        const g = along - CAR_LEN;
        if (g < gap) { gap = g; vLead = ov; }
      };
      for (const b of agents) if (b !== a) consider(b.x, b.z, b.speed);
      consider(px, pz, Math.max(0, player.speed));

      // ── Intelligent Driver Model acceleration ──────────────────────────
      const A = 1.6, B = 3.0, T = 1.3, S0 = 2.5;
      let acc = A * (1 - (a.speed / Math.max(vDes, 0.1)) ** 4);
      if (gap < Infinity) {
        const sStar = S0 + a.speed * T + a.speed * (a.speed - vLead) / (2 * Math.sqrt(A * B));
        acc -= A * (Math.max(sStar, 0) / Math.max(gap, 0.3)) ** 2;
      }
      if (a.stun > 0) { a.stun -= dt; acc = -8; }
      a.speed = Math.max(0, a.speed + Math.max(acc, -9) * dt);

      // ── Advance along edges ───────────────────────────────────────────
      a.s += a.speed * dt;
      while (a.s >= e.len) {
        if (a.next < 0) { a.s = e.len; a.speed = 0; break; }
        a.s -= e.len;
        a.edge = a.next;
        e = this._edges[a.edge];
        a.next = this._chooseNext(a.edge);
      }
      const t = a.s / e.len;
      a.x = e.ax + (e.bx - e.ax) * t;
      a.z = e.az + (e.bz - e.az) * t;

      // Smooth heading through corners
      let dh = e.heading - a.heading;
      dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      a.heading += dh * Math.min(1, dt * (2 + a.speed * 0.6));

      // Collision circles exposed to the player car
      const o1 = { x: a.x + fx * 1.1, z: a.z + fz * 1.1, r: 1.0, onHit: () => { a.stun = 2.5; } };
      const o2 = { x: a.x - fx * 1.1, z: a.z - fz * 1.1, r: 1.0, onHit: o1.onHit };
      this.obstacles.push(o1, o2);
    }

    // ── Upload instance matrices ─────────────────────────────────────────
    const d = this._dummy;
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      const y = this._elevFn ? this._elevFn(a.x, a.z) : 0;
      d.position.set(a.x, y, a.z);
      d.rotation.set(0, a.heading, 0);
      d.updateMatrix();
      this._bodies.setMatrixAt(i, d.matrix);
      this._lamps.setMatrixAt(i, d.matrix);
    }
    this._bodies.count = this._lamps.count = agents.length;
    this._bodies.instanceMatrix.needsUpdate = true;
    this._lamps.instanceMatrix.needsUpdate  = true;
    this._lampMat.color.setScalar(0.5 + nightFactor * 5); // HDR → bloom at night
  }

  dispose() {}

  _buildMeshes() {
    const paint = (geo, hex) => {
      if (geo.index) geo = geo.toNonIndexed(); // RoundedBox is non-indexed: match it
      const c = new THREE.Color(hex);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      geo.deleteAttribute('uv');
      return geo;
    };
    const body  = paint(new RoundedBoxGeometry(1.8, 0.75, 4.3, 3, 0.25).translate(0, 0.72, 0), 0xffffff);
    const cabin = paint(new RoundedBoxGeometry(1.6, 0.62, 2.3, 3, 0.25).translate(0, 1.33, -0.25), 0x2a2f36);
    const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 14).rotateZ(Math.PI / 2);
    const wheels = [];
    for (const [x, z] of [[-0.82, 1.35], [0.82, 1.35], [-0.82, -1.35], [0.82, -1.35]]) {
      wheels.push(paint(wheelGeo.clone().translate(x, 0.34, z), 0x0b0b0b));
    }
    const geo = mergeGeometries([body, cabin, ...wheels], false);
    const mat = new THREE.MeshPhysicalMaterial({
      vertexColors: true, roughness: 0.35, metalness: 0.4, clearcoat: 1, clearcoatRoughness: 0.08,
    });
    this._bodies = new THREE.InstancedMesh(geo, mat, TRAFFIC_COUNT);
    this._bodies.castShadow = true;
    this._bodies.receiveShadow = true;
    this._bodies.frustumCulled = false;
    this._bodies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._bodies.setColorAt(0, new THREE.Color(1, 1, 1));

    const lampParts = [];
    for (const x of [-0.62, 0.62]) {
      lampParts.push(paint(new THREE.BoxGeometry(0.34, 0.14, 0.06).translate(x, 0.82, 2.16), 0xfff4dd));
      lampParts.push(paint(new THREE.BoxGeometry(0.30, 0.12, 0.06).translate(x, 0.84, -2.16), 0xff1a10));
    }
    this._lampMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    this._lamps = new THREE.InstancedMesh(mergeGeometries(lampParts, false), this._lampMat, TRAFFIC_COUNT);
    this._lamps.frustumCulled = false;
    this._lamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    this._bodies.count = this._lamps.count = 0;
    this.group.add(this._bodies, this._lamps);
  }
}
