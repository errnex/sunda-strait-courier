// Sunda Strait Courier — synthesized audio.
//
// No audio files: the engine is a pair of detuned oscillators plus
// filtered noise, wind is shaped noise, and every chime, beep and
// thunderclap is generated. The context starts on the first user
// gesture, as browsers require, and M mutes everything.

export class FlightAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.engineOsc = null;
    this.engineOsc2 = null;
    this.engineGain = null;
    this.windGain = null;
    this.windFilter = null;
    this.lastBeep = 0;
  }

  /** Create the graph on first input; safe to call repeatedly. */
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.85;
    this.master.connect(ctx.destination);

    // Engine: sawtooth fundamental + square sub, through a lowpass.
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 420;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineOsc = ctx.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 72;
    this.engineOsc2 = ctx.createOscillator();
    this.engineOsc2.type = 'square';
    this.engineOsc2.frequency.value = 36;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.55;
    this.engineOsc.connect(this.engineFilter);
    this.engineOsc2.connect(subGain).connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain).connect(this.master);
    this.engineOsc.start();
    this.engineOsc2.start();

    // Wind: looping white noise through a bandpass that opens with speed.
    const noise = this.noiseSource();
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 700;
    this.windFilter.Q.value = 0.6;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    noise.connect(this.windFilter).connect(this.windGain).connect(this.master);
    noise.start();
  }

  noiseSource() {
    const ctx = this.ctx;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    return src;
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.85;
    return this.muted;
  }

  /** Per-frame engine and wind update from throttle and airspeed. */
  update(throttle, speed, boosting, running) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const rpm = running ? 52 + throttle * 96 + (boosting ? 26 : 0) : 0;
    this.engineOsc.frequency.setTargetAtTime(rpm, t, 0.08);
    this.engineOsc2.frequency.setTargetAtTime(rpm / 2, t, 0.08);
    this.engineFilter.frequency.setTargetAtTime(300 + throttle * 900, t, 0.1);
    this.engineGain.gain.setTargetAtTime(running ? 0.05 + throttle * 0.075 : 0, t, 0.12);
    const windLevel = running ? Math.min(0.16, Math.max(0, (speed - 24) / 620)) : 0;
    this.windGain.gain.setTargetAtTime(windLevel, t, 0.2);
    this.windFilter.frequency.setTargetAtTime(480 + speed * 9, t, 0.2);
  }

  /** A short pitched blip with an exponential decay envelope. */
  tone(freq, dur, type = 'sine', gain = 0.16, when = 0, glideTo = null) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const start = ctx.currentTime + when;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (glideTo) osc.frequency.exponentialRampToValueAtTime(glideTo, start + dur);
    g.gain.setValueAtTime(gain, start);
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    osc.connect(g).connect(this.master);
    osc.start(start);
    osc.stop(start + dur + 0.02);
  }

  /** Ring pass: bright two-note chime, pitch rises with the combo. */
  ringChime(combo) {
    const base = 784 * Math.pow(1.059, Math.min(combo, 8));
    this.tone(base, 0.32, 'sine', 0.2);
    this.tone(base * 1.5, 0.42, 'sine', 0.16, 0.07);
    this.tone(base * 2, 0.5, 'triangle', 0.08, 0.14);
  }

  /** Mail pod collected: soft marimba knock. */
  podPickup() {
    this.tone(523, 0.18, 'triangle', 0.22);
    this.tone(1046, 0.26, 'sine', 0.1, 0.05);
  }

  /** Stall / gear warning beep, rate-limited by the caller. */
  warningBeep(now) {
    if (now - this.lastBeep < 0.55) return;
    this.lastBeep = now;
    this.tone(1180, 0.14, 'square', 0.07);
  }

  /** Gear clunk and touchdown thump. */
  clunk(strength = 1) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const src = this.noiseSource();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 240;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.3 * strength, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.28);
    src.connect(filter).connect(g).connect(this.master);
    src.start();
    src.stop(ctx.currentTime + 0.3);
    this.tone(68, 0.3, 'sine', 0.24 * strength, 0, 42);
  }

  /** Distant thunder: long filtered noise swell. */
  thunder() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const src = this.noiseSource();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(320, ctx.currentTime);
    filter.frequency.exponentialRampToValueAtTime(70, ctx.currentTime + 2.4);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + 0.24);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 2.8);
    src.connect(filter).connect(g).connect(this.master);
    src.start();
    src.stop(ctx.currentTime + 3);
  }

  /** Win fanfare / lose sting. */
  fanfare(won) {
    if (won) {
      [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.5, 'triangle', 0.18, i * 0.13));
      this.tone(1318, 0.9, 'sine', 0.14, 0.55);
    } else {
      this.tone(392, 0.5, 'triangle', 0.16, 0, 370);
      this.tone(311, 0.7, 'triangle', 0.16, 0.32, 294);
      this.tone(233, 1.1, 'triangle', 0.18, 0.7, 220);
    }
  }
}
