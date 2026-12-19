import * as THREE from 'three';

const DRIVABLE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified',
  'residential', 'living_street', 'service', 'motorway_link', 'trunk_link', 'primary_link',
  'secondary_link', 'tertiary_link']);
const N_CHECKPOINTS = 6;
const REACH = 10; // metres

/**
 * Checkpoint race on the real street network + drift scoring.
 * Checkpoints are stored as lat/lon so they survive world reloads (origin shifts).
 */
export class Mission {
  constructor(scene, hud) {
    this.hud = hud;           // { timer, cp, best, drift, banner }
    this.active = false;
    this.points = [];
    this.idx = 0;
    this.time = 0;
    this.driftScore = 0; this.driftCombo = 0; this.driftRun = 0; this._calm = 0;

    // Checkpoint gate: emissive ring + light beam (bloom makes it glow)
    this.gate = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.TorusGeometry(5, 0.35, 12, 48),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.25, 1.3, 0.8), toneMapped: false }));
    ring.position.y = 5;
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.5, 80, 32, 1, true),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 0.9, 0.55), transparent: true, opacity: 0.22, fog: false,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
    beam.position.y = 40;
    this.gate.add(ring, beam);
    this._ring = ring;
    this.gate.visible = false;
    scene.add(this.gate);

    // Direction arrow floating above the car
    // Flat chevron lying in the horizontal plane, tip towards +Z (lookAt axis)
    const chevron = new THREE.Shape();
    chevron.moveTo(0, 1.1); chevron.lineTo(0.9, -0.5); chevron.lineTo(0, -0.1); chevron.lineTo(-0.9, -0.5); chevron.closePath();
    const arrowGeo = new THREE.ExtrudeGeometry(chevron, { depth: 0.12, bevelEnabled: false }).rotateX(Math.PI / 2);
    this.arrow = new THREE.Mesh(arrowGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 2, 1), toneMapped: false }));
    this.arrow.visible = false;
    scene.add(this.arrow);
  }

  start(roads, proj, car, areaKey) {
    const nodes = [];
    for (const r of roads) {
      if (!DRIVABLE.has(r.highway) || r.bridge) continue;
      for (const n of r.nodes) {
        const p = proj.project(n.lat, n.lon);
        if (Math.hypot(p.x, p.z) < 520) nodes.push({ lat: n.lat, lon: n.lon, x: p.x, z: p.z });
      }
    }
    if (nodes.length < 20) return false;

    const pts = [];
    let cx = car.x, cz = car.z, dir = car.angle;
    for (let k = 0; k < N_CHECKPOINTS; k++) {
      let best = null, bestScore = -Infinity;
      for (let t = 0; t < 250; t++) {
        const n = nodes[(Math.random() * nodes.length) | 0];
        const d = Math.hypot(n.x - cx, n.z - cz);
        if (d < 140 || d > 320) continue;
        if (pts.some(p => Math.hypot(p.x - n.x, p.z - n.z) < 100)) continue;
        const heading = Math.atan2(n.x - cx, n.z - cz);
        const score = Math.cos(heading - dir) + Math.random() * 0.8 - Math.hypot(n.x, n.z) / 600;
        if (score > bestScore) { bestScore = score; best = n; }
      }
      if (!best) break;
      pts.push(best);
      dir = Math.atan2(best.x - cx, best.z - cz);
      cx = best.x; cz = best.z;
    }
    if (pts.length < 3) return false;

    this.points = pts.map(p => ({ lat: p.lat, lon: p.lon }));
    this.idx = 0; this.time = 0; this.active = true;
    this.areaKey = areaKey;
    this.best = parseFloat(localStorage.getItem(`osm3d_best_${areaKey}`)) || null;
    this.gate.visible = this.arrow.visible = true;
    this._banner('VIA! Raggiungi i checkpoint', 2000);
    return true;
  }

  stop() {
    this.active = false;
    this.gate.visible = this.arrow.visible = false;
    this.hud.timer.parentElement.classList.remove('visible');
  }

  /** Current target in scene coordinates (for the minimap). */
  target(proj) {
    if (!this.active) return null;
    const p = this.points[this.idx];
    return proj.project(p.lat, p.lon);
  }

  update(dt, s, proj, elevFn, t) {
    this._updateDrift(dt, s);
    if (!this.active) return;
    this.time += dt;

    const tgt = this.target(proj);
    const gy = elevFn ? elevFn(tgt.x, tgt.z) : 0;
    this.gate.position.set(tgt.x, gy, tgt.z);
    this.gate.rotation.y = t * 0.6;
    this._ring.rotation.y = 0;

    const cy = (elevFn ? elevFn(s.x, s.z) : 0) + (s.y ?? 0);
    this.arrow.position.set(s.x, cy + 2.6 + Math.sin(t * 3) * 0.08, s.z);
    this.arrow.lookAt(tgt.x, cy + 2.6, tgt.z);

    const d = Math.hypot(tgt.x - s.x, tgt.z - s.z);
    if (d < REACH) {
      this.idx++;
      if (this.idx >= this.points.length) return this._finish();
      this._banner(`Checkpoint ${this.idx}/${this.points.length}`, 1200);
    }

    const h = this.hud;
    h.timer.parentElement.classList.add('visible');
    h.timer.textContent = fmt(this.time);
    h.cp.textContent = `${this.idx + 1}/${this.points.length} · ${Math.round(d)} m`;
    h.best.textContent = this.best ? `record ${fmt(this.best)}` : '';
  }

  _finish() {
    const t = this.time;
    const record = !this.best || t < this.best;
    if (record) localStorage.setItem(`osm3d_best_${this.areaKey}`, String(t));
    this._banner(record ? `🏆 NUOVO RECORD ${fmt(t)}` : `Arrivo! ${fmt(t)} (record ${fmt(this.best)})`, 4000);
    this.stop();
  }

  _updateDrift(dt, s) {
    const v = Math.hypot(s.speed, s.lateral ?? 0);
    const angle = Math.abs(s.slip ?? 0);
    const el = this.hud.drift;
    if (!s.flying && v > 8 && angle > 0.2 && angle < 1.6) {
      this._calm = 0;
      this.driftRun += dt * v * angle * 12;
      this.driftCombo = Math.min(5, 1 + Math.floor(this.driftRun / 400));
      el.textContent = `DRIFT ${Math.round(this.driftRun)} ×${this.driftCombo}`;
      el.classList.add('visible');
    } else if (this.driftRun > 0) {
      this._calm += dt;
      if (s.impact > 3) { el.textContent = 'DRIFT PERSO'; this.driftRun = 0; setTimeout(() => el.classList.remove('visible'), 900); }
      else if (this._calm > 1.2) {
        this.driftScore += Math.round(this.driftRun * this.driftCombo);
        el.textContent = `+${Math.round(this.driftRun * this.driftCombo)} · totale ${this.driftScore}`;
        this.driftRun = 0;
        setTimeout(() => { if (!this.driftRun) el.classList.remove('visible'); }, 1500);
      }
    }
  }

  _banner(text, ms) {
    const b = this.hud.banner;
    b.textContent = text;
    b.classList.add('visible');
    clearTimeout(this._bt);
    this._bt = setTimeout(() => b.classList.remove('visible'), ms);
  }
}

function fmt(t) {
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}
