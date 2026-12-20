import * as THREE from 'three';

/**
 * Tyre effects driven by the per-wheel slip of the physics:
 *  - SkidMarks: dark ribbons left on the ground while a tyre slides, spins or
 *    locks (one ring-buffer mesh = one draw call, old marks fade out).
 *  - TyreSmoke: soft billboard particles from heavily slipping tyres.
 */
const MAX_SEG = 2400;
const MARK_W = 0.21;

export class SkidMarks {
  constructor() {
    this.pos = new Float32Array(MAX_SEG * 4 * 3);
    this.alpha = new Float32Array(MAX_SEG * 4);
    const idx = new Uint32Array(MAX_SEG * 6);
    for (let i = 0; i < MAX_SEG; i++) {
      const v = i * 4;
      idx.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], i * 6);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      uniforms: { uColor: { value: new THREE.Color(0x0b0b0b) } },
      vertexShader: 'attribute float alpha; varying float vA; void main(){ vA = alpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform vec3 uColor; varying float vA; void main(){ gl_FragColor = vec4(uColor, vA * 0.75); }',
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.next = 0;
    this.last = [null, null, null, null];
  }

  _addSegment(a, b, strength) {
    const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz);
    if (len < 0.05) return false;
    const nx = -dz / len * MARK_W / 2, nz = dx / len * MARK_W / 2;
    const i = this.next, p = this.pos, v = i * 12;
    p.set([a.x + nx, a.y, a.z + nz, a.x - nx, a.y, a.z - nz, b.x + nx, b.y, b.z + nz, b.x - nx, b.y, b.z - nz], v);
    this.alpha.fill(strength, i * 4, i * 4 + 4);
    this.next = (i + 1) % MAX_SEG;
    return true;
  }

  update(s, elevFn) {
    let dirty = false;
    const speed = Math.hypot(s.speed, s.lateral ?? 0);
    (s.wheels ?? []).forEach((w, i) => {
      const y = (elevFn ? elevFn(w.x, w.z) : 0) + 0.025;
      const strength = Math.min(1, (w.slip - 1.25) / 1.5);
      if (s.flying || speed < 1.5 || strength <= 0) { this.last[i] = null; return; }
      const p = { x: w.x, y, z: w.z };
      if (this.last[i] && this._addSegment(this.last[i], p, strength)) { this.last[i] = p; dirty = true; }
      else if (!this.last[i]) this.last[i] = p;
    });
    // Slow fade of everything (old marks vanish)
    if (dirty || (this._t = (this._t ?? 0) + 1) % 30 === 0) {
      const a = this.alpha;
      for (let k = 0; k < a.length; k++) if (a[k] > 0) a[k] = Math.max(0, a[k] - 0.0008);
      this.mesh.geometry.attributes.alpha.needsUpdate = true;
      this.mesh.geometry.attributes.position.needsUpdate = true;
    }
  }

  shiftOrigin(dx, dz) {
    const p = this.pos;
    for (let k = 0; k < p.length; k += 3) { p[k] -= dx; p[k + 2] -= dz; }
    this.mesh.geometry.attributes.position.needsUpdate = true;
    this.last = [null, null, null, null];
  }

  clear() { this.alpha.fill(0); this.mesh.geometry.attributes.alpha.needsUpdate = true; this.last = [null, null, null, null]; }
}

const MAX_P = 260;

export class TyreSmoke {
  constructor() {
    this.p = new Float32Array(MAX_P * 3);
    this.v = new Float32Array(MAX_P * 3);
    this.life = new Float32Array(MAX_P);
    this.size = new Float32Array(MAX_P);
    this.alpha = new Float32Array(MAX_P);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.p, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('size', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uScale: { value: 600 }, uLight: { value: 1 } },
      vertexShader: `attribute float size; attribute float alpha; varying float vA; uniform float uScale;
        void main(){ vA = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = size * uScale / -mv.z; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vA; uniform float uLight;
        void main(){ vec2 c = gl_PointCoord - 0.5; float d = dot(c, c) * 4.0;
          if (d > 1.0) discard; float a = (1.0 - d) * (1.0 - d) * vA;
          gl_FragColor = vec4(vec3(0.82, 0.83, 0.85) * uLight, a * 0.55); }`,
    });
    this.points = new THREE.Points(g, mat);
    this.points.frustumCulled = false;
    this.next = 0;
  }

  update(s, dt, elevFn, light = 1, viewportH = 800) {
    const speed = Math.hypot(s.speed, s.lateral ?? 0);
    const sa = Math.sin(s.angle), ca = Math.cos(s.angle);
    if (!s.flying) {
      (s.wheels ?? []).forEach((w) => {
        const k = Math.min(1, (w.slip - 2.0) / 2.5);
        if (k <= 0 || speed < 1) return;
        // Emission ∝ slip; spinning wheels at a standstill smoke too
        const n = Math.random() < k * 0.9 ? 1 : 0;
        for (let j = 0; j < n; j++) {
          const i = this.next; this.next = (i + 1) % MAX_P;
          const y = (elevFn ? elevFn(w.x, w.z) : 0) + 0.25;
          this.p.set([w.x + (Math.random() - 0.5) * 0.3, y, w.z + (Math.random() - 0.5) * 0.3], i * 3);
          // Smoke is left behind (low velocity) and drifts up / sideways
          this.v.set([(Math.random() - 0.5) * 1.2 - sa * 0.8, 0.5 + Math.random() * 0.6, (Math.random() - 0.5) * 1.2 - ca * 0.8], i * 3);
          this.life[i] = 1.6 + Math.random() * 0.8;
          this.size[i] = 0.8;
          this.alpha[i] = 0.4 + k * 0.6;
        }
      });
    }
    for (let i = 0; i < MAX_P; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      this.life[i] -= dt;
      const o = i * 3;
      this.p[o] += this.v[o] * dt; this.p[o + 1] += this.v[o + 1] * dt; this.p[o + 2] += this.v[o + 2] * dt;
      this.v[o] *= 0.97; this.v[o + 2] *= 0.97;
      this.size[i] += dt * 2.4;
      this.alpha[i] *= Math.exp(-dt * 1.3);
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = g.attributes.size.needsUpdate = g.attributes.alpha.needsUpdate = true;
    this.points.material.uniforms.uLight.value = light;
    this.points.material.uniforms.uScale.value = viewportH;
  }

  shiftOrigin(dx, dz) {
    for (let k = 0; k < this.p.length; k += 3) { this.p[k] -= dx; this.p[k + 2] -= dz; }
  }
}
