import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass }     from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass }       from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass }     from 'three/addons/postprocessing/OutputPass.js';

/**
 * Quality presets. HDR pipeline: scene → (GTAO) → bloom on >1.0 luminance →
 * AgX tone mapping + sRGB in OutputPass. MSAA on the HDR target.
 */
export const QUALITY = {
  low:    { pixelRatio: 1,   shadow: 1024, ao: false, bloom: false, msaa: 0 },
  medium: { pixelRatio: 1.25, shadow: 2048, ao: false, bloom: true,  msaa: 4 },
  high:   { pixelRatio: 1.5, shadow: 4096, ao: true,  bloom: true,  msaa: 4 },
  ultra:  { pixelRatio: 2,   shadow: 4096, ao: true,  bloom: true,  msaa: 8 },
};

export function defaultQuality() {
  const touch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
  const small = Math.min(window.innerWidth, window.innerHeight) < 700;
  return touch || small ? 'medium' : 'high';
}

export class PostFX {
  constructor(renderer, scene, camera, sun) {
    this.renderer = renderer; this.scene = scene; this.camera = camera; this.sun = sun;
    this.preset = null;
  }

  setQuality(name) {
    const q = QUALITY[name] ?? QUALITY.high;
    this.preset = name;
    this.q = q;
    const r = this.renderer;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));

    if (this.sun.shadow.mapSize.x !== q.shadow) {
      this.sun.shadow.mapSize.set(q.shadow, q.shadow);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }

    this.composer?.dispose?.();
    const w = window.innerWidth, h = window.innerHeight;
    const pr = r.getPixelRatio();
    const target = new THREE.WebGLRenderTarget(w * pr, h * pr, {
      type: THREE.HalfFloatType, samples: q.msaa,
    });
    const c = new EffectComposer(r, target);
    c.addPass(new RenderPass(this.scene, this.camera));
    this.ao = null; this.bloom = null;
    if (q.ao) {
      this.ao = new GTAOPass(this.scene, this.camera, w, h);
      this.ao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 1, scale: 1, samples: 12 });
      this.ao.blendIntensity = 0.9;
      c.addPass(this.ao);
    }
    if (q.bloom) {
      this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.45, 0.55, 1.05);
      c.addPass(this.bloom);
    }
    c.addPass(new OutputPass());
    this.composer = c;
  }

  setSize(w, h) { this.composer?.setSize(w, h); }

  render(night = 0) {
    if (this.bloom) this.bloom.strength = 0.3 + night * 0.6;
    this.composer.render();
  }
}
