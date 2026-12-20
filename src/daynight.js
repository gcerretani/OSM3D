import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

const DEG = Math.PI / 180;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Physically based sky + sun.
 *
 * - Sun direction from real solar geometry (latitude, day of year, solar time).
 * - Preetham/Hosek-style atmospheric scattering via three's Sky shader.
 * - The same sky is rendered into a PMREM cube → scene.environment, so every
 *   PBR material receives matching image-based lighting and reflections.
 * - Overcast factor (weather) raises turbidity, dims the sun, thickens fog.
 */
export class DayNightCycle {
  constructor(scene, sun, ambient, hemi, renderer) {
    this._scene = scene; this._sun = sun; this._ambient = ambient; this._hemi = hemi;
    this._renderer = renderer;
    this._hour = 12; this._useReal = false;
    this._lat = 41.9; this._lng = 12.5;
    this._overcast = 0;
    this._dayOfYear = dayOfYear(new Date());

    this.sky = new Sky();
    this.sky.scale.setScalar(1800);
    this.sky.material.depthWrite = false;
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -1;
    this._skyGain = { value: 1 };
    this._skyNight = { value: new THREE.Color(0x0b1838) };
    this.sky.material.onBeforeCompile = (sh) => {
      sh.uniforms.uGain = this._skyGain;
      sh.uniforms.uNightCol = this._skyNight;
      sh.fragmentShader = sh.fragmentShader
        .replace('void main() {', 'uniform float uGain;\nuniform vec3 uNightCol;\nvoid main() {')
        .replace('#include <tonemapping_fragment>', 'gl_FragColor.rgb = mix(uNightCol, gl_FragColor.rgb, uGain);\n#include <tonemapping_fragment>');
    };
    scene.add(this.sky);
    this.stars = makeStars();
    scene.add(this.stars);

    // Separate tiny scene for PMREM capture of the sky
    this._envScene = new THREE.Scene();
    this._envSky = new Sky();
    this._envSky.scale.setScalar(100);
    this._envScene.add(this._envSky);
    this._pmrem = new THREE.PMREMGenerator(renderer);
    this._envRT = null;
    this._lastEnvKey = '';

    this.sunDir = new THREE.Vector3(0, 1, 0);
    this.elevation = 45;
    this._apply();
  }

  setLocation(lat, lng) { this._lat = lat; this._lng = lng; this._apply(); }
  setHour(h) { this._hour = ((h % 24) + 24) % 24; this._useReal = false; this._apply(); }
  setRealTime(on) { this._useReal = on; if (on) this._syncReal(); }
  setOvercast(f) { this._overcast = f; this._apply(); }

  get hour() { return this._hour; }
  /** 0 = full day … 1 = full night. */
  get nightFactor() { return 1 - smooth(-6, 4, this.elevation); }
  get isNight() { return this.nightFactor > 0.5; }

  update(camera) {
    if (this._useReal) this._syncReal();
    if (camera) { this.sky.position.copy(camera.position); this.stars.position.copy(camera.position); }
  }

  _syncReal() {
    const now = new Date();
    // Solar time at the loaded longitude, independent of the browser's time zone
    const utcH = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600;
    const h = ((utcH + this._lng / 15) % 24 + 24) % 24;
    if (Math.abs(h - this._hour) > 0.01) { this._hour = h; this._apply(); }
  }

  _apply() {
    // ── Solar position ──────────────────────────────────────────────────────
    const decl = -23.44 * DEG * Math.cos(2 * Math.PI * (this._dayOfYear + 10) / 365);
    const lat  = this._lat * DEG;
    const H    = (this._hour - 12) * 15 * DEG;
    const sinEl = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(H);
    const el = Math.asin(sinEl);
    const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat)) + Math.PI;
    this.elevation = el / DEG;
    // Scene: north = −Z, east = +X
    this.sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)).normalize();

    const oc   = this._overcast;
    const day  = smooth(-4, 8, this.elevation);
    const gold = 1 - smooth(2, 25, this.elevation);

    // ── Sky shader ─────────────────────────────────────────────────────────
    for (const s of [this.sky, this._envSky]) {
      const u = s.material.uniforms;
      u.turbidity.value       = 2.5 + oc * 12;
      u.rayleigh.value        = 1.2 + gold * 1.5 - oc * 0.8;
      u.mieCoefficient.value  = 0.004 + oc * 0.02;
      u.mieDirectionalG.value = 0.8 - oc * 0.3;
      u.sunPosition.value.copy(this.sunDir);
    }

    // Fade the scattering sky into a deep night blue after dusk, reveal stars
    this._skyGain.value = smooth(-9, -1, this.elevation) * (1 - oc * 0.2);
    this.stars.material.opacity = (1 - smooth(-12, -4, this.elevation)) * (1 - oc);
    this.stars.visible = this.stars.material.opacity > 0.01;

    // ── Sun light (moonlight when below the horizon) ───────────────────────
    const sunColor = new THREE.Color(0xff9a50).lerp(new THREE.Color(0xfff6ea), 1 - gold);
    if (this.elevation > -3) {
      this._sun.color.copy(sunColor);
      this._sun.intensity = 3.4 * smooth(-3, 6, this.elevation) * (1 - oc * 0.85);
      this._sun.position.copy(this.sunDir).multiplyScalar(600);
    } else {
      // Moon: opposite-ish direction, cool and dim — still casts soft shadows
      this._sun.color.set(0x8fa8ff);
      this._sun.intensity = 0.12 * (1 - oc * 0.7);
      this._sun.position.set(-this.sunDir.x, Math.max(0.35, -this.sunDir.y), -this.sunDir.z).normalize().multiplyScalar(600);
    }
    this._sun.visible = this._sun.intensity > 0.01;
    this._sun.userData.dir = this._sun.position.clone().normalize();

    // ── Fill lights + IBL ──────────────────────────────────────────────────
    this._scene.environmentIntensity = 0.12 + 0.76 * day * (1 - oc * 0.3);
    // At night the hemisphere light stands in for city lighting: sodium/LED
    // street lamps bouncing off the ground, a faint blue sky dome above.
    const night = 1 - day;
    // Game-style readable nights: streets stay lit, silhouettes stay visible.
    this._hemi.color.set(0x9db8ff).lerp(new THREE.Color(0x7d8fc0), night);
    this._hemi.groundColor.set(0x3a3428).lerp(new THREE.Color(0xb09070), night);
    this._hemi.intensity = 0.06 + night * 1.1 + oc * 0.4 * day;
    this._ambient.intensity = 0.02;

    // ── Fog colour ≈ sky horizon ───────────────────────────────────────────
    const fogDay = new THREE.Color(0xbfd0e2).lerp(new THREE.Color(0xe0b088), gold * day);
    const fog = new THREE.Color(0x1a2440).lerp(fogDay, day).lerp(new THREE.Color(0x9aa0a8).multiplyScalar(0.25 + 0.75 * day), oc * 0.8);
    if (this._scene.fog) {
      this._scene.fog.color.copy(fog);
      this._scene.fog.density = 0.0009 + oc * 0.0035 + (1 - day) * 0.0006;
    }
    this._scene.background = fog; // visible only if the sky is hidden

    this._renderer.toneMappingExposure = 0.9 + (1 - day) * 0.6;

    this._updateEnv();
  }

  _updateEnv() {
    const key = `${this.elevation.toFixed(1)}|${this._overcast.toFixed(2)}`;
    if (key === this._lastEnvKey) return;
    this._lastEnvKey = key;
    const rt = this._pmrem.fromScene(this._envScene, 0, 0.1, 200);
    if (this._envRT) this._envRT.dispose();
    this._envRT = rt;
    this._scene.environment = rt.texture;
  }
}

function makeStars() {
  const N = 2500, pos = new Float32Array(N * 3), col = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const u = Math.random(), v = Math.random() * 0.95 + 0.05;  // upper hemisphere
    const th = 2 * Math.PI * u, y = v, r = Math.sqrt(1 - y * y);
    pos.set([Math.cos(th) * r * 1500, y * 1500, Math.sin(th) * r * 1500], i * 3);
    const b = 0.4 + Math.random() ** 3 * 2.5, t = Math.random();
    col.set([b * (0.85 + 0.15 * t), b * 0.9, b * (1.05 - 0.15 * t)], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const m = new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true,
    transparent: true, depthWrite: false, fog: false, toneMapped: false });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  p.renderOrder = -1;
  return p;
}

function dayOfYear(d) {
  return Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 86400000);
}
