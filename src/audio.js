/**
 * Procedural car audio with the Web Audio API (no samples):
 *  - engine: firing-frequency oscillators (4-cyl → rpm/30 Hz) through a
 *    waveshaper and a load-dependent low-pass filter
 *  - tyre squeal: resonant band-passed noise driven by slip
 *  - wind: low-passed noise ∝ v²; rain: high-passed noise bed
 *  - impacts: filtered noise bursts scaled by impact speed
 * The context starts on the first user gesture (browser autoplay policy).
 */
export class CarAudio {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem('osm3d_muted') === '1';
    this.rain = 0;
    const start = () => { this._init(); };
    window.addEventListener('pointerdown', start, { once: true });
    window.addEventListener('keydown', start, { once: true });
  }

  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem('osm3d_muted', this.muted ? '1' : '0');
    if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.8, this.ctx.currentTime, 0.05);
    return this.muted;
  }

  _init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.8;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);

    const noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this._noiseBuf = noiseBuf;
    const noise = () => { const n = ctx.createBufferSource(); n.buffer = noiseBuf; n.loop = true; n.start(); return n; };

    // ── Engine ──────────────────────────────────────────────────────────
    this.o1 = ctx.createOscillator(); this.o1.type = 'sawtooth';
    this.o2 = ctx.createOscillator(); this.o2.type = 'square';
    this.o3 = ctx.createOscillator(); this.o3.type = 'triangle';
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; curve[i] = Math.tanh(x * 2.2); }
    shaper.curve = curve;
    this.engFilter = ctx.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.Q.value = 2.5;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    const g1 = ctx.createGain(); g1.gain.value = 0.35;
    const g2 = ctx.createGain(); g2.gain.value = 0.25;
    const g3 = ctx.createGain(); g3.gain.value = 0.5;
    this.o1.connect(g1).connect(shaper);
    this.o2.connect(g2).connect(shaper);
    this.o3.connect(g3).connect(shaper);
    shaper.connect(this.engFilter).connect(this.engGain).connect(this.master);
    // intake rasp
    this.intake = ctx.createBiquadFilter(); this.intake.type = 'bandpass'; this.intake.Q.value = 1.2;
    this.intakeGain = ctx.createGain(); this.intakeGain.gain.value = 0;
    noise().connect(this.intake).connect(this.intakeGain).connect(this.master);
    for (const o of [this.o1, this.o2, this.o3]) o.start();

    // ── Tyres ───────────────────────────────────────────────────────────
    this.squeal = ctx.createBiquadFilter(); this.squeal.type = 'bandpass'; this.squeal.Q.value = 9;
    this.squeal.frequency.value = 1100;
    this.squealGain = ctx.createGain(); this.squealGain.gain.value = 0;
    noise().connect(this.squeal).connect(this.squealGain).connect(this.master);

    // ── Wind / road roar ────────────────────────────────────────────────
    this.wind = ctx.createBiquadFilter(); this.wind.type = 'lowpass'; this.wind.frequency.value = 500;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
    noise().connect(this.wind).connect(this.windGain).connect(this.master);

    // ── Rain bed ────────────────────────────────────────────────────────
    const rainF = ctx.createBiquadFilter(); rainF.type = 'highpass'; rainF.frequency.value = 2500;
    this.rainGain = ctx.createGain(); this.rainGain.gain.value = 0;
    noise().connect(rainF).connect(this.rainGain).connect(this.master);
  }

  impact(strength) {
    if (!this.ctx || strength < 1.5) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 300 + strength * 60;
    const g = ctx.createGain();
    const v = Math.min(1.2, strength / 10);
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.35 + v * 0.3);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random()); src.stop(t + 0.8);
  }

  /** Short exhaust pop (backfire on lift-off / gear change). */
  pop(level = 0.5) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this._noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 180 + Math.random() * 140; f.Q.value = 1.5;
    const g = ctx.createGain();
    g.gain.setValueAtTime(level * 0.5, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.08 + Math.random() * 0.05);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random()); src.stop(t + 0.2);
  }

  update(s, dt) {
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') this.ctx.resume();
    const t = this.ctx.currentTime, k = 0.04;
    const rpm = s.rpm ?? 900;
    const load = Math.max(0, s.throttle ?? 0);
    const fire = rpm / 30;  // 4-stroke, 4 cylinders
    this.o1.frequency.setTargetAtTime(fire, t, k);
    this.o2.frequency.setTargetAtTime(fire * 0.5, t, k);
    this.o3.frequency.setTargetAtTime(fire * 2.01, t, k);
    this.engFilter.frequency.setTargetAtTime(300 + rpm * 0.25 + load * 1800, t, k);
    if (!s.shifting) this.engGain.gain.setTargetAtTime(s.flying ? 0.05 : 0.10 + load * 0.16 + rpm / 60000, t, k);
    this.intake.frequency.setTargetAtTime(600 + rpm * 0.4, t, k);
    this.intakeGain.gain.setTargetAtTime(load * 0.05, t, k);

    const v = Math.hypot(s.speed, s.lateral ?? 0);
    // Tyres: lateral slides squeal, lock-ups / wheelspin screech higher
    let slide = 0, lock = 0;
    for (const w of s.wheels ?? []) {
      const k = Math.min(1, Math.max(0, (w.slip - 1.05) / 1.6));
      if (Math.abs(w.kappa) > 0.3) lock = Math.max(lock, k); else slide = Math.max(slide, k);
    }
    const sq = v > 2 && !s.flying ? Math.max(slide, lock) : 0;
    this.squealGain.gain.setTargetAtTime(sq * 0.24, t, 0.03);
    this.squeal.frequency.setTargetAtTime((lock > slide ? 1500 : 950) + sq * 350 + Math.sin(t * 23) * 60, t, 0.02);

    // Gear change: brief drop of the engine note; lift-off at high revs: pops
    if (s.shifting && !this._wasShifting) {
      this.engGain.gain.setTargetAtTime(0.05, t, 0.02);
      this.pop(0.35);
    }
    this._wasShifting = s.shifting;
    const lifting = (this._lastThrottle ?? 0) > 0.6 && load < 0.1 && rpm > 4500;
    if (lifting) { this.pop(0.6); setTimeout(() => this.pop(0.4), 90 + Math.random() * 80); }
    this._lastThrottle = load;

    this.windGain.gain.setTargetAtTime(Math.min(0.35, v * v / 6000) + Math.min(0.05, v / 400), t, 0.1);
    this.wind.frequency.setTargetAtTime(300 + v * 20, t, 0.1);
    this.rainGain.gain.setTargetAtTime(this.rain * 0.05, t, 0.3);

    if (s.impact > 0) this.impact(s.impact);
  }
}
