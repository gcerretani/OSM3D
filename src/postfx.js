import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass }     from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass }       from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass }     from 'three/addons/postprocessing/OutputPass.js';

/**
 * Quality presets.
 *  low    → direct renderer.render(): no offscreen targets at all (safest, mobile default)
 *  medium → composer + bloom, no AO
 *  high   → + GTAO
 *  ultra  → higher pixel ratio, 8× MSAA
 *
 * Robustness (black-screen fixes):
 *  - HDR targets are only used if the GPU can render to half floats; otherwise 8-bit.
 *  - The offscreen framebuffer is validated with checkFramebufferStatus.
 *  - Any exception while rendering through the composer drops to 'low'.
 *  - A watchdog samples the canvas; repeated pure-black frames drop to 'low'.
 *  - WebGL context loss/restore is handled.
 */
export const QUALITY = {
  low:    { pixelRatio: 1,    shadow: 1024, ao: false, bloom: false, msaa: 0, composer: false },
  medium: { pixelRatio: 1.25, shadow: 2048, ao: false, bloom: true,  msaa: 0, composer: true },
  high:   { pixelRatio: 1.5,  shadow: 4096, ao: true,  bloom: true,  msaa: 4, composer: true },
  ultra:  { pixelRatio: 2,    shadow: 4096, ao: true,  bloom: true,  msaa: 8, composer: true },
};
export const QUALITY_ORDER = ['ultra', 'high', 'medium', 'low'];

export function isTouchDevice() {
  return matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0 || 'ontouchstart' in window;
}

export function defaultQuality() {
  return isTouchDevice() ? 'low' : 'high';
}

export class PostFX {
  constructor(renderer, scene, camera, sun) {
    this.renderer = renderer; this.scene = scene; this.camera = camera; this.sun = sun;
    this.preset = null;
    this.onFallback = null;      // (reason) => void
    this.onSafeMode = null;      // () => void — still black at 'low': disable shadows/sky
    this._blackStreak = 0;
    this._lastCheck = 0;
    this.contextLost = false;

    const gl = renderer.getContext();
    this.halfFloatOK = !!(renderer.extensions.has('EXT_color_buffer_float') ||
                          renderer.extensions.has('EXT_color_buffer_half_float'));
    this.maxSamples = gl.getParameter(gl.MAX_SAMPLES ?? 0x8D57) || 0;

    const canvas = renderer.domElement;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.contextLost = true; });
    canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      this.setQuality('low');
      this.onFallback?.('contesto grafico ripristinato');
    });
  }

  setQuality(name) {
    const q = QUALITY[name] ?? QUALITY.low;
    this.preset = name in QUALITY ? name : 'low';
    this.q = q;
    const r = this.renderer;
    r.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    r.setSize(window.innerWidth, window.innerHeight, false);

    if (this.sun.shadow.mapSize.x !== q.shadow) {
      this.sun.shadow.mapSize.set(q.shadow, q.shadow);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }

    this._disposeComposer();
    this._blackStreak = 0;
    this._changedAt = performance.now();
    if (!q.composer) return;

    try {
      const w = window.innerWidth, h = window.innerHeight, pr = r.getPixelRatio();
      const target = new THREE.WebGLRenderTarget(Math.round(w * pr), Math.round(h * pr), {
        type: this.halfFloatOK ? THREE.HalfFloatType : THREE.UnsignedByteType,
        samples: Math.min(q.msaa, this.maxSamples),
      });
      if (!this._targetUsable(target)) throw new Error('framebuffer incompleto');
      const c = new EffectComposer(r, target);
      c.addPass(new RenderPass(this.scene, this.camera));
      this.ao = null; this.bloom = null;
      if (q.ao) {
        this.ao = new GTAOPass(this.scene, this.camera, w, h);
        this.ao.updateGtaoMaterial({ radius: 0.6, distanceExponent: 1.5, thickness: 1, scale: 1, samples: 12 });
        this.ao.blendIntensity = 0.9;
        c.addPass(this.ao);
      }
      if (q.bloom && this.halfFloatOK) {
        this.bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.45, 0.55, 1.05);
        c.addPass(this.bloom);
      }
      c.addPass(new OutputPass());
      this.composer = c;
    } catch (err) {
      console.warn('[postfx] falling back to direct rendering:', err.message);
      this._disposeComposer();
      this.preset = 'low';
      this.q = QUALITY.low;
      this.onFallback?.(err.message);
    }
  }

  _targetUsable(target) {
    const r = this.renderer, gl = r.getContext();
    r.setRenderTarget(target);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    r.setRenderTarget(null);
    if (!ok) target.dispose();
    return ok;
  }

  _disposeComposer() {
    if (!this.composer) return;
    for (const p of this.composer.passes) p.dispose?.();
    this.composer.renderTarget1?.dispose();
    this.composer.renderTarget2?.dispose();
    this.composer = null;
  }

  setSize(w, h) {
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
  }

  /**
   * @param {number} night     0..1 (bloom strength, black detection)
   * @param {boolean} watch    sample the frame for the black-screen watchdog
   */
  render(night = 0, watch = false) {
    if (this.contextLost) return;
    if (this.composer) {
      if (this.bloom) this.bloom.strength = 0.3 + night * 0.6;
      try { this.composer.render(); }
      catch (err) { this._fallback('errore di rendering: ' + err.message); this.renderer.render(this.scene, this.camera); }
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    if (watch) this._watchdog(night);
  }

  /** Read a few pixels right after rendering (valid without preserveDrawingBuffer). */
  _watchdog(night) {
    const now = performance.now();
    // Check often right after a quality change / load, rarely afterwards (readPixels stalls the GPU)
    const interval = now - (this._changedAt ?? 0) < 45000 ? 1500 : 15000;
    if (now - this._lastCheck < interval) return;
    this._lastCheck = now;
    const gl = this.renderer.getContext();
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const px = new Uint8Array(4);
    let sum = 0;
    for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.75], [0.75, 0.75], [0.5, 0.9], [0.2, 0.3]]) {
      gl.readPixels((w * fx) | 0, (h * fy) | 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      sum += px[0] + px[1] + px[2];
    }
    // The night sky is deep blue, never pure black: 5 black samples = broken frame
    if (sum < 4 && night < 0.95) this._blackStreak++;
    else this._blackStreak = 0;
    if (this._blackStreak >= 2) {
      this._blackStreak = 0;
      if (this.preset !== 'low') this._fallback('schermo nero rilevato');
      else if (!this.safeMode) { this.safeMode = true; this.onSafeMode?.(); } // last resort
    }
  }

  _fallback(reason) {
    console.warn('[postfx] fallback:', reason);
    this.setQuality('low');
    this.onFallback?.(reason);
  }
}
