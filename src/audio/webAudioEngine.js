import { saveManager } from '../core/saveManager.js';

class WebAudioEngine {
  constructor() {
    this.ctx = null;
    this.unlocked = false;
    this.engineOsc = null;
    this.engineSub = null;
    this.engineHarm = null;
    this.engineFilter = null;
    this.engineGain = null;
    this.tireFilter = null;
    this.tireGain = null;
    this.concreteTireFilter = null;
    this.concreteTireGain = null;
    this.brakeFilter = null;
    this.brakeGain = null;
    this.windGain = null;
    this.rainGain = null;
    this.waterFilter = null;
    this.waterGain = null;
    this.tunnelWindGain = null;
    this.tunnelWetGain = null;
    this.hornGain = null;
    this.hornActive = false;
    this.musicGain = null;
    this.noiseBuffer = null;
    this._lastSplashMs = 0;
    this.engineActive = false;
    this.musicActive = false;
    this.musicVolume = 0.06;
    this._musicTimerId = null;
    this._musicStep = 0;
    this.coinCombo = 0;
    this.lastCoinMs = 0;
    this.lastLowFuelMs = 0;
  }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this._buildNoiseBuffer();
      this._buildLoops();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this.unlocked = true;
    this.refreshMusic();
  }

  _buildNoiseBuffer() {
    const len = this.ctx.sampleRate;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      lp = lp * 0.72 + white * 0.28;
      data[i] = lp;
    }
    this.noiseBuffer = buf;
  }

  _buildLoops() {
    const ctx = this.ctx;
    this.engineOsc = ctx.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 54;

    this.engineSub = ctx.createOscillator();
    this.engineSub.type = 'triangle';
    this.engineSub.frequency.value = 27;

    this.engineHarm = ctx.createOscillator();
    this.engineHarm.type = 'square';
    this.engineHarm.frequency.value = 81;
    const harmGain = ctx.createGain();
    harmGain.gain.value = 0.18;

    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 260;

    // Tunnel reverberant feedback delay bus (activated dynamically inside tunnels)
    this.tunnelWetGain = ctx.createGain();
    this.tunnelWetGain.gain.value = 0;
    const delayA = ctx.createDelay(0.6);
    delayA.delayTime.value = 0.115;
    const delayB = ctx.createDelay(0.6);
    delayB.delayTime.value = 0.235;
    const fbFilter = ctx.createBiquadFilter();
    fbFilter.type = 'lowpass';
    fbFilter.frequency.value = 1850;
    const fbGain = ctx.createGain();
    fbGain.gain.value = 0.44;
    const wetMix = ctx.createGain();
    wetMix.gain.value = 0.65;
    this.tunnelWetGain.connect(delayA);
    delayA.connect(fbFilter);
    fbFilter.connect(fbGain);
    fbGain.connect(delayA);
    delayA.connect(wetMix);
    delayA.connect(delayB);
    delayB.connect(wetMix);
    wetMix.connect(ctx.destination);

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0.0;

    this.engineOsc.connect(this.engineFilter);
    this.engineSub.connect(this.engineFilter);
    this.engineHarm.connect(harmGain);
    harmGain.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(ctx.destination);
    this.engineGain.connect(this.tunnelWetGain);
    this.engineOsc.start();
    this.engineSub.start();
    this.engineHarm.start();

    // Tire rolling dirt/gravel loop
    const tireSrc = ctx.createBufferSource();
    tireSrc.buffer = this.noiseBuffer;
    tireSrc.loop = true;
    this.tireFilter = ctx.createBiquadFilter();
    this.tireFilter.type = 'bandpass';
    this.tireFilter.frequency.value = 280;
    this.tireFilter.Q.value = 0.85;
    this.tireGain = ctx.createGain();
    this.tireGain.gain.value = 0;
    tireSrc.connect(this.tireFilter);
    this.tireFilter.connect(this.tireGain);
    this.tireGain.connect(ctx.destination);
    tireSrc.start();

    // Concrete/asphalt tunnel tire resonance loop
    const concSrc = ctx.createBufferSource();
    concSrc.buffer = this.noiseBuffer;
    concSrc.loop = true;
    this.concreteTireFilter = ctx.createBiquadFilter();
    this.concreteTireFilter.type = 'bandpass';
    this.concreteTireFilter.frequency.value = 720;
    this.concreteTireFilter.Q.value = 1.45;
    this.concreteTireGain = ctx.createGain();
    this.concreteTireGain.gain.value = 0;
    concSrc.connect(this.concreteTireFilter);
    this.concreteTireFilter.connect(this.concreteTireGain);
    this.concreteTireGain.connect(ctx.destination);
    this.concreteTireGain.connect(this.tunnelWetGain);
    concSrc.start();

    // Brake / tire skid scrub loop
    const brakeSrc = ctx.createBufferSource();
    brakeSrc.buffer = this.noiseBuffer;
    brakeSrc.loop = true;
    this.brakeFilter = ctx.createBiquadFilter();
    this.brakeFilter.type = 'bandpass';
    this.brakeFilter.frequency.value = 1150;
    this.brakeFilter.Q.value = 2.4;
    this.brakeGain = ctx.createGain();
    this.brakeGain.gain.value = 0;
    brakeSrc.connect(this.brakeFilter);
    this.brakeFilter.connect(this.brakeGain);
    this.brakeGain.connect(ctx.destination);
    this.brakeGain.connect(this.tunnelWetGain);
    brakeSrc.start();

    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.noiseBuffer;
    windSrc.loop = true;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 520;
    windFilter.Q.value = 0.7;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    windSrc.connect(windFilter);
    windFilter.connect(this.windGain);
    this.windGain.connect(ctx.destination);
    windSrc.start();

    // Subtle cavern ventilation / draft rumble inside tunnels
    const tWindSrc = ctx.createBufferSource();
    tWindSrc.buffer = this.noiseBuffer;
    tWindSrc.loop = true;
    const tWindFilter = ctx.createBiquadFilter();
    tWindFilter.type = 'lowpass';
    tWindFilter.frequency.value = 230;
    this.tunnelWindGain = ctx.createGain();
    this.tunnelWindGain.gain.value = 0;
    tWindSrc.connect(tWindFilter);
    tWindFilter.connect(this.tunnelWindGain);
    this.tunnelWindGain.connect(ctx.destination);
    tWindSrc.start();

    // Soft natural rainfall patter loop (filtered pink noise)
    const rainSrc = ctx.createBufferSource();
    rainSrc.buffer = this.noiseBuffer;
    rainSrc.loop = true;
    const rainFilter = ctx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.value = 1650;
    rainFilter.Q.value = 0.55;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rainSrc.connect(rainFilter);
    rainFilter.connect(this.rainGain);
    this.rainGain.connect(ctx.destination);
    rainSrc.start();

    // Continuous water wading / mud sloshing loop when tires plow through rivers or swamps
    const waterSrc = ctx.createBufferSource();
    waterSrc.buffer = this.noiseBuffer;
    waterSrc.loop = true;
    this.waterFilter = ctx.createBiquadFilter();
    this.waterFilter.type = 'bandpass';
    this.waterFilter.frequency.value = 540;
    this.waterFilter.Q.value = 0.75;
    this.waterGain = ctx.createGain();
    this.waterGain.gain.value = 0;
    waterSrc.connect(this.waterFilter);
    this.waterFilter.connect(this.waterGain);
    this.waterGain.connect(ctx.destination);
    waterSrc.start();

    // Dual-tone brassy automotive horn oscillators (hold-to-honk, routed through tunnel echo too)
    const hornOscA = ctx.createOscillator();
    hornOscA.type = 'sawtooth';
    hornOscA.frequency.value = 392.0; // G4
    const hornOscB = ctx.createOscillator();
    hornOscB.type = 'sawtooth';
    hornOscB.frequency.value = 493.88; // B4
    const hornFilter = ctx.createBiquadFilter();
    hornFilter.type = 'lowpass';
    hornFilter.frequency.value = 1750;
    hornFilter.Q.value = 1.6;
    this.hornGain = ctx.createGain();
    this.hornGain.gain.value = 0;
    hornOscA.connect(hornFilter);
    hornOscB.connect(hornFilter);
    hornFilter.connect(this.hornGain);
    this.hornGain.connect(ctx.destination);
    this.hornGain.connect(this.tunnelWetGain);
    hornOscA.start();
    hornOscB.start();

    this.musicGain = ctx.createGain();
    this.musicGain.gain.value = 0;
    this.musicGain.connect(ctx.destination);
    this._startMusicScheduler();
  }

  _startMusicScheduler() {
    if (this._musicTimerId !== null) return;
    // Driving arcade bassline notes (A minor -> F -> C -> G groove)
    const bassFreqs = [110, 110, 130.8, 110, 87.3, 87.3, 110, 87.3, 130.8, 130.8, 164.8, 130.8, 98, 98, 123.5, 98];
    const leadFreqs = [440, 0, 523.3, 0, 349.2, 0, 440, 523.3, 523.3, 0, 659.3, 0, 392, 0, 493.9, 587.3];

    this._musicTimerId = window.setInterval(() => {
      if (!this.ctx || !this.musicGain || !this.unlocked) return;
      if (this.ctx.state !== 'running' || !this.musicActive || !saveManager.data.settings.music || document.hidden) return;

      const step = this._musicStep;
      this._musicStep = (this._musicStep + 1) % 16;
      const t = this.ctx.currentTime + 0.015;

      // Soft driving bass pulse
      const bf = bassFreqs[step];
      const bassOsc = this.ctx.createOscillator();
      bassOsc.type = 'triangle';
      bassOsc.frequency.setValueAtTime(bf, t);
      const bg = this.ctx.createGain();
      bg.gain.setValueAtTime(0.001, t);
      bg.gain.linearRampToValueAtTime(0.45, t + 0.015);
      bg.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      bassOsc.connect(bg);
      bg.connect(this.musicGain);
      bassOsc.start(t);
      bassOsc.stop(t + 0.17);

      // Quarter-note soft kick thump
      if (step % 4 === 0) {
        const kick = this.ctx.createOscillator();
        kick.type = 'sine';
        kick.frequency.setValueAtTime(112, t);
        kick.frequency.exponentialRampToValueAtTime(42, t + 0.09);
        const kg = this.ctx.createGain();
        kg.gain.setValueAtTime(0.55, t);
        kg.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
        kick.connect(kg);
        kg.connect(this.musicGain);
        kick.start(t);
        kick.stop(t + 0.11);
      }

      // Crisp offbeat hi-hat noise
      if (step % 2 === 1 && this.noiseBuffer) {
        const hat = this.ctx.createBufferSource();
        hat.buffer = this.noiseBuffer;
        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 3200;
        const hg = this.ctx.createGain();
        hg.gain.setValueAtTime(0.14, t);
        hg.gain.exponentialRampToValueAtTime(0.001, t + 0.04);
        hat.connect(hp);
        hp.connect(hg);
        hg.connect(this.musicGain);
        hat.start(t);
        hat.stop(t + 0.05);
      }

      // Sparse melodic synth shimmer
      const lf = leadFreqs[step];
      if (lf > 0) {
        const lead = this.ctx.createOscillator();
        lead.type = 'sine';
        lead.frequency.setValueAtTime(lf, t);
        const lg = this.ctx.createGain();
        lg.gain.setValueAtTime(0.001, t);
        lg.gain.linearRampToValueAtTime(0.18, t + 0.02);
        lg.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
        lead.connect(lg);
        lg.connect(this.musicGain);
        lead.start(t);
        lead.stop(t + 0.18);
      }
    }, 185);
  }

  _canSfx() {
    return this.unlocked && this.ctx && saveManager.data.settings.sfx;
  }

  setMusicActive(active, volume = 0.06) {
    this.musicActive = Boolean(active);
    this.musicVolume = volume;
    this.refreshMusic();
  }

  refreshMusic() {
    if (!this.ctx || !this.musicGain) return;
    const now = this.ctx.currentTime;
    const shouldPlay = this.unlocked && this.musicActive && Boolean(saveManager.data.settings.music);
    this.musicGain.gain.setTargetAtTime(shouldPlay ? this.musicVolume : 0, now, 0.08);
  }

  setEngineActive(active) {
    this.engineActive = active;
    if (!active) this.stopHorn();
    if (!this.engineGain || !this.ctx) return;
    if (!active || !this._canSfx()) {
      const now = this.ctx.currentTime;
      this.engineGain.gain.setTargetAtTime(0, now, 0.05);
      if (this.windGain) this.windGain.gain.setTargetAtTime(0, now, 0.08);
      if (this.tireGain) this.tireGain.gain.setTargetAtTime(0, now, 0.06);
      if (this.concreteTireGain) this.concreteTireGain.gain.setTargetAtTime(0, now, 0.06);
      if (this.tunnelWindGain) this.tunnelWindGain.gain.setTargetAtTime(0, now, 0.08);
      if (this.tunnelWetGain) this.tunnelWetGain.gain.setTargetAtTime(0, now, 0.12);
      if (this.brakeGain) this.brakeGain.gain.setTargetAtTime(0, now, 0.05);
      if (this.rainGain) this.rainGain.gain.setTargetAtTime(0, now, 0.12);
      if (this.waterGain) this.waterGain.gain.setTargetAtTime(0, now, 0.06);
    }
  }

  startHorn() {
    this.hornActive = true;
    if (!this._canSfx() || !this.hornGain) return;
    const now = this.ctx.currentTime;
    this.hornGain.gain.setTargetAtTime(0.18, now, 0.015);
  }

  stopHorn() {
    this.hornActive = false;
    if (!this.ctx || !this.hornGain) return;
    const now = this.ctx.currentTime;
    this.hornGain.gain.setTargetAtTime(0, now, 0.025);
  }

  updateEngine(speedRatio, gasActive, windIntensity, groundedRatio = 1, brakeIntensity = 0, engineAlive = true, tunnelAcoustics = 0, rainIntensity = 0, waterIntensity = 0, mudIntensity = 0, rpmNorm = null) {
    if (!this.ctx || !this.engineGain) return;
    const now = this.ctx.currentTime;
    if (!this.engineActive || !this._canSfx()) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.05);
      this.windGain.gain.setTargetAtTime(0, now, 0.08);
      if (this.tireGain) this.tireGain.gain.setTargetAtTime(0, now, 0.06);
      if (this.concreteTireGain) this.concreteTireGain.gain.setTargetAtTime(0, now, 0.06);
      if (this.tunnelWindGain) this.tunnelWindGain.gain.setTargetAtTime(0, now, 0.08);
      if (this.tunnelWetGain) this.tunnelWetGain.gain.setTargetAtTime(0, now, 0.12);
      if (this.brakeGain) this.brakeGain.gain.setTargetAtTime(0, now, 0.05);
      if (this.rainGain) this.rainGain.gain.setTargetAtTime(0, now, 0.12);
      if (this.waterGain) this.waterGain.gain.setTargetAtTime(0, now, 0.06);
      return;
    }
    const r = Math.max(0, Math.min(1, speedRatio));
    const rpmVal = rpmNorm !== null ? Math.max(0, Math.min(1, rpmNorm)) : r;
    const tun = Math.max(0, Math.min(1, tunnelAcoustics));
    const wat = Math.max(0, Math.min(1, waterIntensity));
    const mud = Math.max(0, Math.min(1, mudIntensity));
    if (this.tunnelWetGain) {
      this.tunnelWetGain.gain.setTargetAtTime(tun * 0.56, now, 0.12);
    }
    if (engineAlive) {
      const baseFreq = 46 + r * 62 + rpmVal * 82 + (gasActive ? 18 : 0);
      this.engineOsc.frequency.setTargetAtTime(baseFreq, now, 0.04);
      this.engineSub.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.04);
      if (this.engineHarm) this.engineHarm.frequency.setTargetAtTime(baseFreq * 1.5, now, 0.04);
      this.engineFilter.frequency.setTargetAtTime(240 + r * 520 + rpmVal * 620 + (gasActive ? 310 : 0), now, 0.05);
      this.engineGain.gain.setTargetAtTime(gasActive ? 0.115 : 0.048, now, 0.05);
    } else {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
    }

    const gnd = Math.max(0, Math.min(1, groundedRatio));
    const dryTireMult = Math.max(0.22, 1 - Math.max(wat, mud * 0.7) * 0.78);
    if (this.tireGain && this.tireFilter) {
      this.tireFilter.frequency.setTargetAtTime(240 + r * 420, now, 0.06);
      this.tireGain.gain.setTargetAtTime((1 - tun * 0.72) * dryTireMult * gnd * Math.min(0.085, r * 0.095), now, 0.06);
    }
    if (this.concreteTireGain && this.concreteTireFilter) {
      this.concreteTireFilter.frequency.setTargetAtTime(560 + r * 680, now, 0.06);
      this.concreteTireGain.gain.setTargetAtTime(tun * gnd * Math.min(0.095, r * 0.105), now, 0.06);
    }
    if (this.waterGain && this.waterFilter) {
      const slosh = Math.max(wat, mud * 0.58) * gnd * Math.min(1, 0.25 + r * 1.15);
      const centerFreq = wat > mud * 0.5 ? (460 + r * 720) : (260 + r * 340);
      this.waterFilter.frequency.setTargetAtTime(centerFreq, now, 0.05);
      this.waterGain.gain.setTargetAtTime(slosh * 0.165, now, 0.05);
    }
    if (this.brakeGain && this.brakeFilter) {
      const brk = Math.max(0, Math.min(1, brakeIntensity)) * gnd;
      this.brakeFilter.frequency.setTargetAtTime(980 + r * 520, now, 0.05);
      this.brakeGain.gain.setTargetAtTime(brk * 0.075, now, 0.04);
    }
    if (this.tunnelWindGain) {
      this.tunnelWindGain.gain.setTargetAtTime(tun * (0.025 + r * 0.055), now, 0.10);
    }
    if (this.rainGain) {
      const rainAud = Math.max(0, Math.min(1, rainIntensity)) * (1 - tun * 0.75);
      this.rainGain.gain.setTargetAtTime(rainAud * 0.065, now, 0.16);
    }
    this.windGain.gain.setTargetAtTime((1 - tun * 0.6) * Math.max(0, Math.min(1, windIntensity)) * 0.09, now, 0.08);
  }

  playWaterSplash(speedRatio = 0.5) {
    if (!this._canSfx() || !this.noiseBuffer) return;
    const ms = performance.now();
    if (ms - this._lastSplashMs < 240) return;
    this._lastSplashMs = ms;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(950 + speedRatio * 550, now);
    bp.frequency.exponentialRampToValueAtTime(340, now + 0.24);
    bp.Q.value = 0.9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.11 + speedRatio * 0.11, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    src.connect(bp);
    bp.connect(g);
    g.connect(ctx.destination);
    src.start(now);
    src.stop(now + 0.28);
  }

  playEngineStop() {
    if (!this._canSfx()) return;
    this.playTone(98, 28, 0.45, 'sawtooth', 0.14);
    setTimeout(() => this.playTone(62, 24, 0.32, 'triangle', 0.10), 120);
  }

  playNeckSnap() {
    if (!this._canSfx()) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Stage 1 + 2: Crisp visceral dual bone crack ("QIRS!")
    [0.0, 0.058].forEach((offset, idx) => {
      const t = now + offset;
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(idx === 0 ? 2250 : 1650, t);
      bp.frequency.exponentialRampToValueAtTime(520, t + 0.055);
      bp.Q.value = 2.8;

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(idx === 0 ? 0.52 : 0.44, t + 0.003);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.068);
      noise.connect(bp);
      bp.connect(g);
      g.connect(ctx.destination);
      noise.start(t);
      noise.stop(t + 0.08);

      const click = ctx.createOscillator();
      click.type = 'triangle';
      click.frequency.setValueAtTime(idx === 0 ? 1500 : 1080, t);
      click.frequency.exponentialRampToValueAtTime(210, t + 0.042);
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.35, t);
      cg.gain.exponentialRampToValueAtTime(0.001, t + 0.045);
      click.connect(cg);
      cg.connect(ctx.destination);
      click.start(t);
      click.stop(t + 0.05);
    });

    // Stage 3: Heavy metallic chassis crash thud
    const thud = ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(115, now);
    thud.frequency.exponentialRampToValueAtTime(32, now + 0.36);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.45, now);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    thud.connect(tg);
    tg.connect(ctx.destination);
    thud.start(now);
    thud.stop(now + 0.4);
  }

  playTone(f0, f1, dur, type = 'sine', vol = 0.14) {
    if (!this._canSfx()) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.01);
  }

  playCoin() {
    const ms = performance.now();
    this.coinCombo = ms - this.lastCoinMs < 1200 ? Math.min(7, this.coinCombo + 1) : 0;
    this.lastCoinMs = ms;
    const pitch = 1 + (this.coinCombo / 7) * 0.5;
    this.playTone(960 * pitch, 1480 * pitch, 0.12, 'sine', 0.16);
    this.playTone(1920 * pitch, 2400 * pitch, 0.09, 'triangle', 0.08);
  }

  playFuel() {
    this.playTone(210, 360, 0.14, 'sine', 0.16);
    setTimeout(() => this.playTone(340, 780, 0.28, 'triangle', 0.18), 90);
  }

  playLanding(impactSpeed) {
    const norm = Math.max(0, Math.min(1, (impactSpeed - 3.0) / 14.0));
    if (norm <= 0.05) return;
    this.playTone(135, 42, 0.15, 'sine', 0.06 + norm * 0.22);
  }

  playStunt(combo) {
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
      setTimeout(() => this.playTone(freq * (1 + combo * 0.08), freq * 1.05, 0.18, 'triangle', 0.12), i * 38);
    });
  }

  playNitro() {
    this.playTone(220, 880, 0.35, 'sawtooth', 0.13);
  }

  playLowFuel() {
    const ms = performance.now();
    if (ms - this.lastLowFuelMs < 900) return;
    this.lastLowFuelMs = ms;
    this.playTone(880, 820, 0.1, 'square', 0.08);
  }

  playClick() {
    this.playTone(620, 440, 0.05, 'triangle', 0.09);
  }

  playCountdown(isGo) {
    this.playTone(isGo ? 880 : 520, isGo ? 1174 : 520, isGo ? 0.22 : 0.09, isGo ? 'sawtooth' : 'triangle', 0.12);
  }
}

export const webAudio = new WebAudioEngine();
