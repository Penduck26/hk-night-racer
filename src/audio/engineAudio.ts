import { SeededRNG } from '../core/rng';

/**
 * Procedural Web Audio Huracan V10 engine synth + automatic Zone 1 tunnel Convolver reverb
 * + drift tire screech + collision Foley (zero external audio 404s, deterministic IR generation).
 */
export class EngineAudioSystem {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private dryGain: GainNode | null = null;
  private wetGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private oscFundamental: OscillatorNode | null = null;
  private oscHarmonic: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private tireGain: GainNode | null = null;
  private tireFilter: BiquadFilterNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private muted = false;
  private started = false;
  private tunnelWetMix = 0.14;

  unlock(): void {
    try {
      if (this.started) {
        if (this.ctx) {
          const state = this.ctx.state as string;
          if (state === 'suspended' || state === 'interrupted') {
            this.ctx.resume().catch(() => {
              // Ignore autoplay/policy rejection until next user gesture
            });
          }
        }
        return;
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      this.ctx = ctx;
      if ((ctx.state as string) !== 'running') {
        ctx.resume().catch(() => {
          // Will retry seamlessly on next touch/keypress
        });
      }

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.34;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Dry & Tunnel Reverb Wet Bus
      const dry = ctx.createGain();
      dry.gain.value = 0.88;
      dry.connect(master);
      this.dryGain = dry;

      const wet = ctx.createGain();
      wet.gain.value = 0.14;
      wet.connect(master);
      this.wetGain = wet;

      const convolver = ctx.createConvolver();
      convolver.buffer = this.createTunnelImpulseResponse(ctx, 2.2, 2.6);
      convolver.connect(wet);

      // V10 Huracan Engine Synth Bus
      const engFilter = ctx.createBiquadFilter();
      engFilter.type = 'lowpass';
      engFilter.frequency.value = 380;
      engFilter.Q.value = 2.4;

      const engGain = ctx.createGain();
      engGain.gain.value = 0.16;

      engFilter.connect(engGain);
      engGain.connect(dry);
      engGain.connect(convolver);
      this.engineFilter = engFilter;
      this.engineGain = engGain;

      const osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.value = 62;

      const osc2 = ctx.createOscillator();
      osc2.type = 'triangle';
      osc2.frequency.value = 155; // V10 2.5x firing harmonic

      const osc3 = ctx.createOscillator();
      osc3.type = 'sine';
      osc3.frequency.value = 31;

      const g1 = ctx.createGain();
      g1.gain.value = 0.55;
      const g2 = ctx.createGain();
      g2.gain.value = 0.32;
      const g3 = ctx.createGain();
      g3.gain.value = 0.45;

      osc1.connect(g1).connect(engFilter);
      osc2.connect(g2).connect(engFilter);
      osc3.connect(g3).connect(engFilter);

      osc1.start();
      osc2.start();
      osc3.start();
      this.oscFundamental = osc1;
      this.oscHarmonic = osc2;
      this.oscSub = osc3;

      // Shared deterministic white-noise buffer for tire screech & impact Foley
      this.noiseBuffer = this.createNoiseBuffer(ctx, 2.0);
      const tireSrc = ctx.createBufferSource();
      tireSrc.buffer = this.noiseBuffer;
      tireSrc.loop = true;

      const tireFilter = ctx.createBiquadFilter();
      tireFilter.type = 'bandpass';
      tireFilter.frequency.value = 1450;
      tireFilter.Q.value = 4.2;

      const tireGain = ctx.createGain();
      tireGain.gain.value = 0.0;

      tireSrc.connect(tireFilter).connect(tireGain);
      tireGain.connect(dry);
      tireGain.connect(convolver);
      tireSrc.start();

      this.tireFilter = tireFilter;
      this.tireGain = tireGain;
      this.started = true;
    } catch {
      // Never throw if AudioContext is restricted by browser/iOS sandbox
    }
  }

  private createTunnelImpulseResponse(ctx: AudioContext, duration: number, decay: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * duration);
    const buf = ctx.createBuffer(2, length, ctx.sampleRate);
    const rng = new SeededRNG(20260852);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        const env = Math.pow(1 - i / length, decay);
        data[i] = (rng.next() * 2 - 1) * env;
      }
    }
    return buf;
  }

  private createNoiseBuffer(ctx: AudioContext, duration: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * duration);
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    const rng = new SeededRNG(9910421);
    for (let i = 0; i < length; i++) {
      data[i] = rng.next() * 2 - 1;
    }
    return buf;
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    try {
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.34, this.ctx.currentTime, 0.04);
      }
    } catch {
      // ignore audio graph errors
    }
    return this.muted;
  }

  update(
    dt: number,
    rpmRatio: number,
    throttle: number,
    speedKmh: number,
    lateralSlipMs: number,
    inTunnel: boolean
  ): void {
    if (!this.started || !this.ctx || this.ctx.state !== 'running') return;
    try {
      const now = this.ctx.currentTime;

      // V10 pitch sweep: 55Hz idle -> ~240Hz redline with 2.5x V10 scream overtone
      const baseFreq = 54 + rpmRatio * 188 + throttle * 16;
      this.oscFundamental?.frequency.setTargetAtTime(baseFreq, now, 0.045);
      this.oscHarmonic?.frequency.setTargetAtTime(baseFreq * 2.5, now, 0.045);
      this.oscSub?.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.05);

      const cutoff = 320 + rpmRatio * 1650 + throttle * 520;
      this.engineFilter?.frequency.setTargetAtTime(cutoff, now, 0.06);

      const vol = 0.14 + throttle * 0.16 + rpmRatio * 0.12;
      this.engineGain?.gain.setTargetAtTime(vol, now, 0.05);

      // Automatic Zone 1 Tunnel Reverb swell
      const targetWet = inTunnel ? 0.68 : 0.12;
      this.tunnelWetMix += (targetWet - this.tunnelWetMix) * Math.min(1, dt * 3.5);
      this.wetGain?.gain.setTargetAtTime(this.tunnelWetMix, now, 0.06);
      this.dryGain?.gain.setTargetAtTime(1.0 - this.tunnelWetMix * 0.35, now, 0.06);

      // Drift tire screech modulated by lateral slip speed
      const slipFactor =
        speedKmh > 28 ? Math.min(1, Math.max(0, (Math.abs(lateralSlipMs) - 2.6) / 9.0)) : 0;
      this.tireGain?.gain.setTargetAtTime(slipFactor * 0.16, now, 0.05);
      this.tireFilter?.frequency.setTargetAtTime(1250 + slipFactor * 550, now, 0.08);
    } catch {
      // ignore transient audio param errors
    }
  }

  playImpact(intensity: number): void {
    if (
      !this.started ||
      !this.ctx ||
      this.ctx.state !== 'running' ||
      !this.dryGain ||
      !this.noiseBuffer ||
      this.muted
    ) {
      return;
    }
    try {
      const now = this.ctx.currentTime;
      const strength = Math.min(1, Math.max(0.15, intensity));

      // Low chassis thump
      const thudOsc = this.ctx.createOscillator();
      thudOsc.type = 'sine';
      thudOsc.frequency.setValueAtTime(135, now);
      thudOsc.frequency.exponentialRampToValueAtTime(38, now + 0.16);
      const thudGain = this.ctx.createGain();
      thudGain.gain.setValueAtTime(0.55 * strength, now);
      thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
      thudOsc.connect(thudGain).connect(this.dryGain);
      thudOsc.start(now);
      thudOsc.stop(now + 0.2);

      // Crisp metallic/plastic crunch burst
      const crunch = this.ctx.createBufferSource();
      crunch.buffer = this.noiseBuffer;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 820;
      filter.Q.value = 1.6;
      const cGain = this.ctx.createGain();
      cGain.gain.setValueAtTime(0.4 * strength, now);
      cGain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      crunch.connect(filter).connect(cGain).connect(this.dryGain);
      crunch.start(now);
      crunch.stop(now + 0.17);
    } catch {
      // ignore transient audio impact errors
    }
  }
}
