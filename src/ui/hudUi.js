import {
  CAMERA_MODES,
  MAX_UPGRADE_LEVEL,
  SHOP_FREE_AD_COINS,
  SHOP_NO_ADS_PRICE,
  SHOP_PACKS,
  UPGRADE_KEYS,
  UPGRADE_META,
  VEHICLE_ORDER,
  VEHICLES,
  getEffectiveStats,
  getUpgradeCost,
} from '../config/catalog.js';
import { saveManager } from '../core/saveManager.js';
import { backendService } from '../core/backendService.js';
import { webAudio } from '../audio/webAudioEngine.js';
import { computeGearAndRpm, computeRaceStandings, projectMinimapData } from '../game/raceTelemetry.js';
import { drawForzaMinimap, drawForzaSpeedometer } from './forzaHudWidgets.js';

function esc(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function fmtNum(n) {
  return Math.round(n).toLocaleString('en-US');
}

/**
 * Renders interactive HUD, multi-touch controls (with independent pointerId tracking),
 * Garage Menu, Pause, Neck-Snap Crash Modal, Shop, Leaderboard, and Settings.
 */
export class HudUi {
  constructor(rootEl, shellEl, vignetteEl, callbacks, speedLinesEl = null) {
    this.root = rootEl;
    this.shell = shellEl;
    this.vignette = vignetteEl;
    this.speedLines = speedLinesEl;
    this.cb = callbacks;

    this.input = {
      gas: false,
      brake: false,
      steerLeft: false,
      steerRight: false,
      horn: false,
    };

    this._keyState = {
      gas: false,
      brake: false,
      steerLeft: false,
      steerRight: false,
      horn: false,
    };
    this._touchPointers = new Map(); // pointerId -> action name
    this._hudEls = null;
    this._toastTimer = 0;
    this._displayFuelRatio = 1.0;
    this._hudCache = null;
    this._widgetDrawAccum = 1;

    this._bindGlobalInput();
  }

  _bindGlobalInput() {
    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      const code = e.code;
      if (code === 'ArrowUp' || code === 'KeyW' || code === 'Space') {
        this._keyState.gas = true;
        this._syncInput();
      } else if (code === 'ArrowDown' || code === 'KeyS') {
        this._keyState.brake = true;
        this._syncInput();
      } else if (code === 'ArrowLeft' || code === 'KeyA') {
        this._keyState.steerLeft = true;
        this._syncInput();
      } else if (code === 'ArrowRight' || code === 'KeyD') {
        this._keyState.steerRight = true;
        this._syncInput();
      } else if (code === 'KeyH') {
        webAudio.unlock();
        if (!this._keyState.horn) {
          this._keyState.horn = true;
          this._syncInput();
        }
      } else if (code === 'KeyC' && !e.repeat) {
        if (this.cb.onCycleCamera) this.cb.onCycleCamera();
      } else if ((code === 'Escape' || code === 'KeyP') && !e.repeat) {
        if (this.cb.onTogglePause) this.cb.onTogglePause();
      } else if (code === 'KeyR' && !e.repeat) {
        if (this.cb.onQuickRestart) this.cb.onQuickRestart();
      }
    });

    window.addEventListener('keyup', (e) => {
      const code = e.code;
      if (code === 'ArrowUp' || code === 'KeyW' || code === 'Space') {
        this._keyState.gas = false;
        this._syncInput();
      } else if (code === 'ArrowDown' || code === 'KeyS') {
        this._keyState.brake = false;
        this._syncInput();
      } else if (code === 'ArrowLeft' || code === 'KeyA') {
        this._keyState.steerLeft = false;
        this._syncInput();
      } else if (code === 'ArrowRight' || code === 'KeyD') {
        this._keyState.steerRight = false;
        this._syncInput();
      } else if (code === 'KeyH') {
        this._keyState.horn = false;
        this._syncInput();
      }
    });

    window.addEventListener('blur', () => {
      this._keyState.gas = false;
      this._keyState.brake = false;
      this._keyState.steerLeft = false;
      this._keyState.steerRight = false;
      this._keyState.horn = false;
      this._touchPointers.clear();
      this._syncInput();
    });
  }

  _syncInput() {
    const activeTouch = { gas: false, brake: false, steerLeft: false, steerRight: false, horn: false };
    for (const action of this._touchPointers.values()) {
      activeTouch[action] = true;
    }
    const prevHorn = this.input.horn;
    this.input.gas = this._keyState.gas || activeTouch.gas;
    this.input.brake = this._keyState.brake || activeTouch.brake;
    this.input.steerLeft = this._keyState.steerLeft || activeTouch.steerLeft;
    this.input.steerRight = this._keyState.steerRight || activeTouch.steerRight;
    this.input.horn = this._keyState.horn || activeTouch.horn;

    if (this.input.horn && !prevHorn) {
      webAudio.startHorn();
    } else if (!this.input.horn && prevHorn) {
      webAudio.stopHorn();
    }

    if (this._hudEls) {
      this._hudEls.btnGas?.classList.toggle('active', this.input.gas);
      this._hudEls.btnBrake?.classList.toggle('active', this.input.brake);
      this._hudEls.btnLeft?.classList.toggle('active', this.input.steerLeft);
      this._hudEls.btnRight?.classList.toggle('active', this.input.steerRight);
      this._hudEls.btnHorn?.classList.toggle('active', this.input.horn);
    }
  }

  clearInputs() {
    this._keyState.gas = false;
    this._keyState.brake = false;
    this._keyState.steerLeft = false;
    this._keyState.steerRight = false;
    this._keyState.horn = false;
    this._touchPointers.clear();
    this._syncInput();
  }

  setCrashEffects(active) {
    this.vignette?.classList.toggle('active', Boolean(active));
    this.shell?.classList.toggle('crashed-desat', Boolean(active));
    if (active && this.speedLines) this.speedLines.style.opacity = '0';
  }

  renderMenu(previewVehicleId) {
    this._hudEls = null;
    this.setCrashEffects(false);
    if (this.speedLines) this.speedLines.style.opacity = '0';
    const data = saveManager.data;
    const vid = previewVehicleId || data.selected_vehicle;
    const spec = VEHICLES[vid] || VEHICLES.landcruiser;
    const unlocked = data.unlocked_vehicles.includes(vid);
    const eff = getEffectiveStats(vid, data.upgrades[vid] || {});
    const vUpgrades = data.upgrades[vid] || {};

    const speedPct = Math.min(100, Math.round((eff.topSpeed / 64) * 100));
    const torquePct = Math.min(100, Math.round((eff.torque / 48) * 100));
    const suspPct = Math.min(100, Math.round(((eff.springStiffness - 450) / 360) * 100));

    const onlineText = backendService.isOnline()
      ? '<span style="color:#66bb6a;">● ONLINE</span>'
      : '<span style="color:#ffca28;">● LOCAL</span>';

    const upgradeCards = UPGRADE_KEYS.map((key) => {
      const meta = UPGRADE_META[key];
      const lvl = vUpgrades[key] || 1;
      const isMax = lvl >= MAX_UPGRADE_LEVEL;
      const cost = getUpgradeCost(lvl);
      const canBuy = unlocked && !isMax && data.coins >= cost;
      return `
        <button class="btn btn-slate interactive" data-upgrade="${key}" ${canBuy ? '' : 'disabled'}
          style="flex-direction:column;gap:4px;padding:8px 6px;border-color:${meta.color}88;">
          <span style="font-size:12px;color:${meta.color};">${meta.title}</span>
          <span style="font-size:13px;">LVL ${lvl}/${MAX_UPGRADE_LEVEL}</span>
          <span style="font-size:12px;color:#ffd54f;">${isMax ? 'MAXED' : '🪙 ' + fmtNum(cost)}</span>
        </button>
      `;
    }).join('');

    this.root.innerHTML = `
      <div class="menu-shell">
        <div class="top-row">
          <div class="panel hud-pill interactive" style="min-width:210px;">
            <div style="display:flex;align-items:center;gap:10px;justify-content:space-between;">
              <strong style="font-size:20px;letter-spacing:0.5px;color:#ffd54f;">TINY RIDE 3D</strong>
              <span style="font-size:11px;font-weight:700;">${onlineText}</span>
            </div>
            <div style="font-size:13px;color:#b0bec5;">
              Driver: <strong style="color:#fff;">${esc(data.player_name)}</strong> · Best: <strong style="color:#4fc3f7;">${fmtNum(data.best_distance)}m</strong>
            </div>
          </div>

          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button id="btn-mode" class="btn ${(data.settings?.raceMode || 'vs') === 'vs' ? 'btn-red' : 'btn-slate'} interactive" style="font-size:13px;padding:8px 12px;">
              ${(data.settings?.raceMode || 'vs') === 'vs' ? '🏁 VS OFFROAD' : '♾ ENDLESS'}
            </button>
            <div class="panel hud-pill" style="padding:10px 16px;flex-direction:row;align-items:center;gap:8px;">
              <span style="font-size:20px;">🪙</span>
              <strong style="font-size:19px;color:#ffd54f;">${fmtNum(data.coins)}</strong>
            </div>
            <button id="btn-shop" class="btn btn-gold interactive">SHOP</button>
            <button id="btn-board" class="btn btn-blue interactive">🏆 TOP</button>
            <button id="btn-settings" class="btn btn-slate interactive">⚙</button>
          </div>
        </div>

        <div class="menu-car-stage">
          <button id="btn-prev-car" class="btn btn-slate interactive" style="font-size:26px;">◀</button>
          <div class="menu-car-spacer"></div>
          <div class="panel menu-side interactive">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <strong style="font-size:18px;color:${spec.bodyType === 'suv' ? '#cfd8dc' : spec.primaryColor};">${esc(spec.name)}</strong>
              <span style="font-size:11px;padding:3px 8px;border-radius:99px;background:#1c2833;color:#90caf9;">
                ${spec.bodyType === 'suv' ? `${spec.hp || 550}HP SUV 3D` : (spec.bodyType === 'trophy' ? 'TROPHY TRUCK' : 'OPEN TOP 3D')}
              </span>
            </div>
            <div style="font-size:12px;color:#b0bec5;">${esc(spec.feature)}</div>
            <div style="font-size:11px;color:#cfd8dc;">Top Speed <strong>${Math.round(eff.topSpeed * 3.6)} km/h</strong></div>
            <div class="stat-bar"><div style="width:${speedPct}%;background:#ff7043;"></div></div>
            <div style="font-size:11px;color:#cfd8dc;">Engine Torque</div>
            <div class="stat-bar"><div style="width:${torquePct}%;background:#ffca28;"></div></div>
            <div style="font-size:11px;color:#cfd8dc;">Suspension Stiffness (${Math.round(eff.springStiffness)})</div>
            <div class="stat-bar"><div style="width:${suspPct}%;background:#42a5f5;"></div></div>
            ${
              unlocked
                ? `<div style="margin-top:4px;font-size:12px;color:#66bb6a;font-weight:700;">✓ GARAGE READY — ${spec.bodyType === 'suv' ? '4WD OFF-ROAD SUV' : (spec.bodyType === 'trophy' ? 'UNLIMITED OFFROAD' : 'CONVERTIBLE ROADSTER')}</div>`
                : `<button id="btn-unlock-car" class="btn btn-gold interactive" style="margin-top:6px;" ${data.coins >= spec.cost ? '' : 'disabled'}>UNLOCK FOR 🪙 ${fmtNum(spec.cost)}</button>`
            }
          </div>
          <button id="btn-next-car" class="btn btn-slate interactive" style="font-size:26px;">▶</button>
        </div>

        <div class="panel interactive" style="padding:12px;">
          <div class="upgrade-grid">
            ${upgradeCards}
            <button id="btn-play" class="btn ${unlocked ? 'btn-green' : 'btn-gold'} interactive" style="font-size:20px;padding:10px 26px;">
              ${unlocked ? 'RACE 3D ▶' : `BUY 🪙 ${fmtNum(spec.cost)}`}
            </button>
          </div>
        </div>
      </div>
    `;

    this.root.querySelector('#btn-mode').onclick = () => {
      webAudio.unlock();
      webAudio.playClick();
      data.settings.raceMode = (data.settings.raceMode || 'vs') === 'vs' ? 'endless' : 'vs';
      saveManager.save();
      this.renderMenu(vid);
    };

    this.root.querySelector('#btn-prev-car').onclick = () => { webAudio.unlock(); webAudio.playClick(); this.cb.onCycleVehicle(-1); };
    this.root.querySelector('#btn-next-car').onclick = () => { webAudio.unlock(); webAudio.playClick(); this.cb.onCycleVehicle(+1); };
    this.root.querySelector('#btn-shop').onclick = () => { webAudio.unlock(); webAudio.playClick(); this.renderShop(vid); };
    this.root.querySelector('#btn-board').onclick = () => { webAudio.unlock(); webAudio.playClick(); this.renderLeaderboard(vid); };
    this.root.querySelector('#btn-settings').onclick = () => { webAudio.unlock(); webAudio.playClick(); this.renderSettings(vid); };

    const unlockBtn = this.root.querySelector('#btn-unlock-car');
    if (unlockBtn) {
      unlockBtn.onclick = () => {
        webAudio.unlock();
        if (saveManager.unlockVehicle(vid)) {
          webAudio.playCoin();
          this.cb.onSelectVehicle(vid);
        }
      };
    }

    this.root.querySelector('#btn-play').onclick = () => {
      webAudio.unlock();
      webAudio.playClick();
      if (!unlocked) {
        if (saveManager.unlockVehicle(vid)) {
          webAudio.playCoin();
          this.cb.onSelectVehicle(vid);
        }
        return;
      }
      this.cb.onStartRace(vid);
    };

    for (const btn of this.root.querySelectorAll('[data-upgrade]')) {
      btn.onclick = () => {
        webAudio.unlock();
        const key = btn.getAttribute('data-upgrade');
        if (saveManager.upgradeStat(vid, key)) {
          webAudio.playCoin();
          this.cb.onSelectVehicle(vid);
        }
      };
    }
  }

  renderGameHud(camModeIdx = 0) {
    this.clearInputs();
    this._displayFuelRatio = 1.0;
    this._hudCache = {};
    this._widgetDrawAccum = 1;
    const camName = CAMERA_MODES[camModeIdx] || CAMERA_MODES[0];
    const isVs = (saveManager.data.settings?.raceMode || 'vs') === 'vs';
    const showWheel = saveManager.data.settings?.showSteeringWheel !== false;

    this.root.innerHTML = `
      <div class="top-row">
        <div style="display:flex;gap:10px;align-items:flex-start;">
          ${
            showWheel
              ? `<div id="fh-wheel-pip" class="fh-wheel-pip" title="Steering Wheel Telemetry">
                  <svg id="fh-wheel-svg" class="fh-wheel-svg" viewBox="0 0 100 100" aria-label="Steering Wheel">
                    <circle cx="50" cy="50" r="40" fill="none" stroke="#cfd8dc" stroke-width="10"/>
                    <path d="M22,22 A40,40 0 0,1 78,22" fill="none" stroke="#ab47bc" stroke-width="10" stroke-linecap="round"/>
                    <rect x="46" y="5" width="8" height="12" rx="2" fill="#ffd54f"/>
                    <path d="M16,50 L84,50 M50,50 L50,86" stroke="#90a4ae" stroke-width="8" stroke-linecap="round"/>
                    <circle cx="50" cy="50" r="11" fill="#263238" stroke="#cfd8dc" stroke-width="3"/>
                  </svg>
                </div>`
              : ''
          }
          <div class="panel hud-pill">
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
              ${
                isVs
                  ? `<div id="hud-pos-badge" class="fh-pos-badge"><span style="font-size:18px;">5</span><span style="font-size:11px;opacity:0.9;">/ 5</span></div>`
                  : ''
              }
              <strong id="hud-dist" style="font-size:20px;color:#ffd54f;">0 m</strong>
              <span id="hud-coins" style="font-size:14px;font-weight:700;color:#fff176;">🪙 0</span>
            </div>
            <div style="display:flex;gap:12px;font-size:12px;color:#b0bec5;">
              <span id="hud-biome">Jungle Sprint</span>
              <span id="hud-score">Score: 0</span>
              <span id="hud-flips">Flips: 0</span>
            </div>
          </div>
        </div>

        <div class="panel hud-pill" style="align-items:center;">
          <div style="display:flex;align-items:center;gap:8px;width:100%;justify-content:space-between;">
            <span style="font-size:12px;font-weight:800;color:#cfd8dc;">⛽ FUEL</span>
            <span id="hud-tunnel-badge" style="font-size:11px;font-weight:900;color:#ffca28;display:none;"></span>
            <span id="hud-nitro" style="font-size:11px;font-weight:900;color:#00e5ff;display:none;">⚡ NITRO!</span>
          </div>
          <div class="fuel-track"><div id="hud-fuel-bar" class="fuel-fill"></div></div>
        </div>

        <div style="display:flex;gap:8px;align-items:center;">
          <button id="btn-cam" class="btn btn-blue interactive" style="padding:8px 12px;font-size:13px;">📷 ${esc(camName)}</button>
          <button id="btn-pause" class="btn btn-slate interactive" style="font-size:18px;">⏸</button>
        </div>
      </div>

      <div class="hud-center-banner">
        <div id="hud-countdown" class="countdown-text" style="display:none;"></div>
        <div id="hud-toast" class="toast-text" style="display:none;"></div>
        <button id="btn-nudge" class="btn btn-gold interactive" style="display:none;">STUCK? NUDGE UPRIGHT</button>
      </div>

      <div class="controls-row">
        <div class="fh-hud-corner">
          <canvas id="fh-minimap" class="fh-minimap-canvas" width="180" height="180" aria-label="GPS Minimap"></canvas>
          <div class="steer-cluster">
            <button id="btn-left" class="btn btn-slate steer-btn interactive">◀</button>
            <button id="btn-right" class="btn btn-slate steer-btn interactive">▶</button>
            <button id="btn-horn" class="btn btn-gold horn-btn interactive">📣<span class="key-hint"><br>[H]</span></button>
          </div>
        </div>
        <div class="fh-hud-corner">
          <div class="pedal-cluster">
            <button id="btn-brake" class="btn btn-red pedal-btn interactive">BRAKE<span class="key-hint"><br>[S / ▼]</span></button>
            <button id="btn-gas" class="btn btn-green pedal-btn interactive">GAS<span class="key-hint"><br>[W / ▲]</span></button>
          </div>
          <canvas id="fh-speedo" class="fh-speedo-canvas" width="220" height="220" aria-label="Forza Speedometer"></canvas>
        </div>
      </div>
    `;

    this._hudEls = {
      dist: this.root.querySelector('#hud-dist'),
      speed: this.root.querySelector('#hud-speed'),
      coins: this.root.querySelector('#hud-coins'),
      biome: this.root.querySelector('#hud-biome'),
      score: this.root.querySelector('#hud-score'),
      flips: this.root.querySelector('#hud-flips'),
      posBadge: this.root.querySelector('#hud-pos-badge'),
      wheelSvg: this.root.querySelector('#fh-wheel-svg'),
      minimap: this.root.querySelector('#fh-minimap'),
      speedo: this.root.querySelector('#fh-speedo'),
      fuelBar: this.root.querySelector('#hud-fuel-bar'),
      tunnelBadge: this.root.querySelector('#hud-tunnel-badge'),
      nitro: this.root.querySelector('#hud-nitro'),
      btnCam: this.root.querySelector('#btn-cam'),
      btnPause: this.root.querySelector('#btn-pause'),
      countdown: this.root.querySelector('#hud-countdown'),
      toast: this.root.querySelector('#hud-toast'),
      btnNudge: this.root.querySelector('#btn-nudge'),
      btnLeft: this.root.querySelector('#btn-left'),
      btnRight: this.root.querySelector('#btn-right'),
      btnHorn: this.root.querySelector('#btn-horn'),
      btnBrake: this.root.querySelector('#btn-brake'),
      btnGas: this.root.querySelector('#btn-gas'),
    };

    const bindTouch = (el, action) => {
      if (!el) return;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        webAudio.unlock();
        try { el.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        this._touchPointers.set(e.pointerId, action);
        this._syncInput();
      });
      const release = (e) => {
        this._touchPointers.delete(e.pointerId);
        this._syncInput();
      };
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
      el.addEventListener('lostpointercapture', release);
    };

    bindTouch(this._hudEls.btnLeft, 'steerLeft');
    bindTouch(this._hudEls.btnRight, 'steerRight');
    bindTouch(this._hudEls.btnHorn, 'horn');
    bindTouch(this._hudEls.btnBrake, 'brake');
    bindTouch(this._hudEls.btnGas, 'gas');

    this._hudEls.btnCam.onclick = () => {
      webAudio.unlock();
      webAudio.playClick();
      if (this.cb.onCycleCamera) this.cb.onCycleCamera();
    };
    this._hudEls.btnPause.onclick = () => {
      webAudio.unlock();
      webAudio.playClick();
      if (this.cb.onTogglePause) this.cb.onTogglePause();
    };
    this._hudEls.btnNudge.onclick = () => {
      webAudio.unlock();
      if (this.cb.onNudge) this.cb.onNudge();
    };
  }

  setCameraLabel(modeName) {
    if (this._hudEls?.btnCam) {
      this._hudEls.btnCam.textContent = `📷 ${modeName}`;
    }
  }

  setCountdownText(text) {
    if (!this._hudEls?.countdown) return;
    if (!text) {
      this._hudEls.countdown.style.display = 'none';
    } else {
      this._hudEls.countdown.style.display = 'block';
      this._hudEls.countdown.textContent = text;
    }
  }

  showToast(text, color = '#ffd54f', duration = 1.35) {
    if (!this._hudEls?.toast) return;
    this._hudEls.toast.textContent = text;
    this._hudEls.toast.style.color = color;
    this._hudEls.toast.style.display = 'block';
    this._toastTimer = duration;
  }

  updateHud(dt, physics, biome, runCoins, tunnelState = null, raceContext = null) {
    if (!this._hudEls) return;
    const h = this._hudEls;
    const c = this._hudCache || (this._hudCache = {});
    const kmh = Math.round(Math.abs(physics.forwardSpeed) * 3.6);

    if (c.dist !== physics.distanceMeters) {
      c.dist = physics.distanceMeters;
      h.dist.textContent = `${fmtNum(physics.distanceMeters)} m`;
    }
    if (h.speed && c.kmh !== kmh) {
      h.speed.textContent = `${kmh} km/h`;
    }
    c.kmh = kmh;
    const totalCoins = saveManager.data.coins;
    if (c.coins !== totalCoins || c.runCoins !== runCoins) {
      c.coins = totalCoins;
      c.runCoins = runCoins;
      h.coins.textContent = `🪙 ${fmtNum(totalCoins)} (+${fmtNum(runCoins)})`;
    }
    if (c.biome !== biome.name) {
      c.biome = biome.name;
      h.biome.textContent = biome.name;
    }
    const scoreR = Math.round(physics.score);
    if (c.score !== scoreR) {
      c.score = scoreR;
      h.score.textContent = `Score: ${fmtNum(scoreR)}`;
    }
    if (c.flips !== physics.flips) {
      c.flips = physics.flips;
      h.flips.textContent = `Flips: ${physics.flips}`;
    }

    // Throttle Forza speedometer & minimap 2D canvas redraws (~24 Hz) for smooth 60fps WebGL
    this._widgetDrawAccum += dt;
    if (this._widgetDrawAccum >= 0.042) {
      this._widgetDrawAccum = 0;
      const telemetry = computeGearAndRpm(
        physics.forwardSpeed,
        physics.spec.topSpeed,
        Boolean(this.input.gas && physics.fuelSeconds > 0),
        physics.engineStopped || physics.isDriverDead
      );
      drawForzaSpeedometer(h.speedo, telemetry, physics.nitroTimer > 0);

      if (h.minimap && raceContext?.terrain) {
        const mini = projectMinimapData({
          playerX: physics.pos.x,
          playerZ: physics.pos.z,
          playerYaw: physics.yaw,
          sampleRoadCenterX: (z) => raceContext.terrain.sampleRoadCenterX(z),
          opponents: raceContext.opponents || [],
          pickups: raceContext.terrain.pickups || [],
        });
        drawForzaMinimap(h.minimap, mini);
      }
    }

    // Position Badge (only mutate DOM when rank or rival count changes!)
    if (h.posBadge && raceContext?.opponents) {
      const st = computeRaceStandings(physics.pos.z, raceContext.opponents);
      if (c.rank !== st.rank || c.total !== st.total) {
        c.rank = st.rank;
        c.total = st.total;
        const ord = st.rank === 1 ? '1st' : st.rank === 2 ? '2nd' : st.rank === 3 ? '3rd' : `${st.rank}th`;
        h.posBadge.innerHTML = `<span style="font-size:17px;">${ord}</span><span style="font-size:11px;opacity:0.9;">/ ${st.total}</span>`;
      }
    }

    // PiP Steering Wheel rotation
    if (h.wheelSvg) {
      const deg = (-physics.steerAngle * 240).toFixed(1);
      if (c.wheelDeg !== deg) {
        c.wheelDeg = deg;
        h.wheelSvg.style.transform = `rotate(${deg}deg)`;
      }
    }

    // High-speed edge radial motion vignette
    if (this.speedLines) {
      const speedBlur = Math.max(0, Math.min(1, (kmh - 70) / 85));
      const nitroBoost = physics.nitroTimer > 0 ? 0.35 : 0;
      const opStr = (Math.min(0.9, speedBlur * 0.72 + nitroBoost)).toFixed(2);
      if (c.speedOp !== opStr) {
        c.speedOp = opStr;
        this.speedLines.style.opacity = opStr;
      }
    }

    if (h.tunnelBadge) {
      let badgeText = '';
      if (tunnelState?.inside) {
        badgeText = `🚇 ${Math.round(tunnelState.covered)}/${tunnelState.length}m 🔦`;
      } else if (tunnelState?.headlightsOn) {
        badgeText = '🔦 LIGHTS ON';
      }
      if (c.badgeText !== badgeText) {
        c.badgeText = badgeText;
        if (badgeText) {
          h.tunnelBadge.style.display = 'inline';
          h.tunnelBadge.textContent = badgeText;
        } else {
          h.tunnelBadge.style.display = 'none';
        }
      }
    }

    const fuelRatio = Math.max(0, Math.min(1, physics.fuelSeconds / Math.max(1, physics.maxFuelSeconds)));
    const rate = fuelRatio > this._displayFuelRatio ? 8.5 : 18.0;
    this._displayFuelRatio += (fuelRatio - this._displayFuelRatio) * (1 - Math.exp(-rate * Math.min(dt, 0.05)));
    if (Math.abs(fuelRatio - this._displayFuelRatio) < 0.002) this._displayFuelRatio = fuelRatio;
    const fuelW = `${(this._displayFuelRatio * 100).toFixed(1)}%`;
    if (c.fuelW !== fuelW) {
      c.fuelW = fuelW;
      h.fuelBar.style.width = fuelW;
    }
    const isLowFuel = fuelRatio <= 0.22;
    if (c.isLowFuel !== isLowFuel) {
      c.isLowFuel = isLowFuel;
      h.fuelBar.classList.toggle('low', isLowFuel);
    }
    const fuelBg = fuelRatio > 0.5 ? '#43a047' : '#ffb300';
    if (!isLowFuel && c.fuelBg !== fuelBg) {
      c.fuelBg = fuelBg;
      h.fuelBar.style.background = fuelBg;
    }
    const showNitro = physics.nitroTimer > 0;
    if (c.showNitro !== showNitro) {
      c.showNitro = showNitro;
      h.nitro.style.display = showNitro ? 'inline' : 'none';
    }
    if (c.canNudge !== physics.canNudge) {
      c.canNudge = physics.canNudge;
      h.btnNudge.style.display = physics.canNudge ? 'inline-flex' : 'none';
    }

    if (this._toastTimer > 0) {
      this._toastTimer -= dt;
      if (this._toastTimer <= 0) h.toast.style.display = 'none';
    }
  }

  showPauseModal() {
    this.clearInputs();
    this._removeModal();
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop interactive';
    wrap.id = 'active-modal';
    wrap.innerHTML = `
      <div class="panel modal-card">
        <h2 style="margin:0;text-align:center;color:#ffd54f;">RACE PAUSED</h2>
        <div style="text-align:center;font-size:13px;color:#b0bec5;">Press <strong>C</strong> to cycle Camera Modes anytime</div>
        <button id="m-resume" class="btn btn-green">▶ RESUME</button>
        <button id="m-restart" class="btn btn-gold">↻ RESTART TRACK</button>
        <button id="m-garage" class="btn btn-slate">🏠 BACK TO GARAGE</button>
      </div>
    `;
    this.root.appendChild(wrap);
    wrap.querySelector('#m-resume').onclick = () => { this._removeModal(); this.cb.onTogglePause(); };
    wrap.querySelector('#m-restart').onclick = () => { this._removeModal(); this.cb.onQuickRestart(); };
    wrap.querySelector('#m-garage').onclick = () => { this._removeModal(); this.cb.onReturnMenu(); };
  }

  showGameOverModal(summary) {
    this.clearInputs();
    this._removeModal();
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop interactive';
    wrap.id = 'active-modal';
    const isNeck = summary.reason.includes('NECK') || summary.reason.includes('OVERHEAD');
    const titleColor = isNeck ? '#ff5252' : '#ffd54f';
    const titleText = isNeck ? '💀 DRIVER DOWN — NECK BROKEN!' : '⛽ OUT OF FUEL';
    const canReviveCoins = !summary.revivedOnce && saveManager.data.coins >= 250;

    wrap.innerHTML = `
      <div class="panel modal-card">
        <h2 style="margin:0;text-align:center;color:${titleColor};">${titleText}</h2>
        <div style="text-align:center;font-size:13px;color:#cfd8dc;">${esc(summary.reason)}</div>
        <div class="panel" style="padding:12px;display:grid;grid-template-columns:repeat(2,1fr);gap:10px;text-align:center;">
          <div><div style="font-size:11px;color:#90a4ae;">DISTANCE</div><strong style="font-size:20px;color:#4fc3f7;">${fmtNum(summary.distance)} m</strong></div>
          <div><div style="font-size:11px;color:#90a4ae;">SCORE</div><strong style="font-size:20px;color:#ffd54f;">${fmtNum(summary.score)}</strong></div>
          <div><div style="font-size:11px;color:#90a4ae;">FLIPS</div><strong style="font-size:18px;">${summary.flips}</strong></div>
          <div><div style="font-size:11px;color:#90a4ae;">COINS EARNED</div><strong style="font-size:18px;color:#fff176;">+${fmtNum(summary.runCoins)}</strong></div>
        </div>
        ${summary.isNewRecord ? `<div style="text-align:center;color:#66bb6a;font-weight:900;">🏆 NEW PERSONAL BEST DISTANCE!</div>` : ''}
        ${
          !summary.revivedOnce
            ? `<button id="m-revive" class="btn btn-purple" ${canReviveCoins ? '' : ''}>🚑 REVIVE DRIVER (${saveManager.data.no_ads ? 'FREE NO-ADS' : '🪙 250'})</button>`
            : ''
        }
        <button id="m-again" class="btn btn-green">↻ RACE AGAIN [R]</button>
        <button id="m-garage" class="btn btn-slate">🏠 GARAGE & UPGRADES</button>
      </div>
    `;
    this.root.appendChild(wrap);

    const reviveBtn = wrap.querySelector('#m-revive');
    if (reviveBtn) {
      if (!saveManager.data.no_ads && saveManager.data.coins < 250) reviveBtn.disabled = true;
      reviveBtn.onclick = () => {
        if (saveManager.data.no_ads || saveManager.spendCoins(250)) {
          webAudio.playFuel();
          this._removeModal();
          this.cb.onRevive();
        }
      };
    }
    wrap.querySelector('#m-again').onclick = () => { this._removeModal(); this.cb.onQuickRestart(); };
    wrap.querySelector('#m-garage').onclick = () => { this._removeModal(); this.cb.onReturnMenu(); };
  }

  renderShop(vid) {
    this._removeModal();
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop interactive';
    wrap.id = 'active-modal';
    const packsHtml = SHOP_PACKS.map((p, idx) => `
      <button class="btn btn-gold" data-pack="${idx}" style="justify-content:space-between;padding:12px 16px;">
        <span>${esc(p.title)} (+🪙 ${fmtNum(p.coins)})</span>
        <strong>${esc(p.price)}</strong>
      </button>
    `).join('');

    wrap.innerHTML = `
      <div class="panel modal-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <h2 style="margin:0;color:#ffd54f;">COIN SHOP</h2>
          <strong>🪙 ${fmtNum(saveManager.data.coins)}</strong>
        </div>
        <button id="s-free" class="btn btn-purple">📺 BONUS GIFT (+🪙 ${SHOP_FREE_AD_COINS})</button>
        ${
          saveManager.data.no_ads
            ? `<div style="text-align:center;color:#66bb6a;font-weight:800;">✓ NO-ADS VIP ACTIVE</div>`
            : `<button id="s-noads" class="btn btn-blue">🛡 UNLOCK VIP NO-ADS (${SHOP_NO_ADS_PRICE})</button>`
        }
        ${packsHtml}
        <button id="s-close" class="btn btn-slate">CLOSE</button>
      </div>
    `;
    this.root.appendChild(wrap);
    wrap.querySelector('#s-free').onclick = () => {
      saveManager.addCoins(SHOP_FREE_AD_COINS);
      webAudio.playCoin();
      backendService.syncProfile();
      this.renderMenu(vid);
      this.renderShop(vid);
    };
    const noAds = wrap.querySelector('#s-noads');
    if (noAds) {
      noAds.onclick = () => {
        saveManager.data.no_ads = true;
        saveManager.save();
        webAudio.playCoin();
        backendService.syncProfile();
        this.renderMenu(vid);
        this.renderShop(vid);
      };
    }
    for (const btn of wrap.querySelectorAll('[data-pack]')) {
      btn.onclick = () => {
        const p = SHOP_PACKS[Number(btn.getAttribute('data-pack'))];
        if (p) {
          saveManager.addCoins(p.coins);
          webAudio.playCoin();
          backendService.syncProfile();
          this.renderMenu(vid);
          this.renderShop(vid);
        }
      };
    }
    wrap.querySelector('#s-close').onclick = () => { this._removeModal(); };
  }

  async renderLeaderboard(vid, selectedTrackId) {
    this._removeModal();
    const activeTrack = selectedTrackId || this.cb.getActiveTrackId?.() || backendService.lastTrackId || 'valley_01';
    const tracks = [
      { id: 'valley_01', label: 'Valley' },
      { id: 'desert_01', label: 'Desert' },
      { id: 'arctic_01', label: 'Arctic' },
    ];
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop interactive';
    wrap.id = 'active-modal';
    wrap.innerHTML = `
      <div class="panel modal-card">
        <h2 style="margin:0;color:#4fc3f7;">🏆 GLOBAL LEADERBOARD</h2>
        <div style="display:flex;gap:8px;">
          ${tracks.map((t) => `<button data-track="${t.id}" class="btn ${t.id === activeTrack ? 'btn-blue' : 'btn-slate'}" style="flex:1;min-height:48px;font-size:13px;">${t.label}</button>`).join('')}
        </div>
        <div id="lb-body" style="min-height:160px;font-size:14px;color:#cfd8dc;">Loading live records...</div>
        <button id="lb-close" class="btn btn-slate">CLOSE</button>
      </div>
    `;
    this.root.appendChild(wrap);
    wrap.querySelector('#lb-close').onclick = () => { this._removeModal(); };
    for (const tb of wrap.querySelectorAll('[data-track]')) {
      tb.onclick = () => {
        webAudio.playClick();
        this.renderLeaderboard(vid, tb.getAttribute('data-track'));
      };
    }

    const rows = await backendService.fetchLeaderboard(activeTrack);
    const body = wrap.querySelector('#lb-body');
    if (!body) return;
    if (!rows || !rows.length) {
      body.innerHTML = `<div style="padding:20px;text-align:center;">No runs yet on ${esc(activeTrack)} — be the first!</div>`;
      return;
    }
    const onlineLabel = backendService.isConfigured() && backendService.isOnline()
      ? `Supabase Live Cloud (${esc(activeTrack)})`
      : `Offline Local Fallback (${esc(backendService.lastTrackId)})`;
    body.innerHTML = `
      <div style="font-size:12px;color:${backendService.isOnline() ? '#66bb6a' : '#ffca28'};margin-bottom:8px;">
        Source: ${onlineLabel}
      </div>
      ${rows.slice(0, 10).map((r, i) => `
        <div style="display:flex;justify-content:space-between;padding:7px 10px;border-radius:8px;background:${i % 2 === 0 ? 'rgba(255,255,255,0.05)' : 'transparent'};">
          <span><strong>#${i + 1}</strong> ${esc(r.username || 'Racer')} (${esc(r.vehicle_used || 'buggy')})</span>
          <span style="color:#ffd54f;"><strong>${fmtNum(r.best_distance || 0)}m</strong> · ${fmtNum(r.best_score || 0)} pts</span>
        </div>
      `).join('')}
    `;
  }

  renderSettings(vid) {
    this._removeModal();
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop interactive';
    wrap.id = 'active-modal';
    const d = saveManager.data;
    wrap.innerHTML = `
      <div class="panel modal-card">
        <h2 style="margin:0;color:#cfd8dc;">⚙ SETTINGS & PROFILE</h2>
        <label style="display:flex;flex-direction:column;gap:6px;font-size:13px;">
          Driver Display Name
          <input id="set-name" type="text" maxlength="16" value="${esc(d.player_name)}"
            style="padding:10px 12px;border-radius:10px;border:2px solid #455a64;background:#0e151d;color:#fff;font-size:15px;" />
        </label>
        <div style="display:flex;gap:10px;flex-wrap:wrap;">
          <button id="set-sfx" class="btn ${d.settings.sfx ? 'btn-green' : 'btn-slate'}" style="flex:1;">SOUND & ENGINE: ${d.settings.sfx ? 'ON' : 'OFF'}</button>
          <button id="set-music" class="btn ${d.settings.music ? 'btn-green' : 'btn-slate'}" style="flex:1;">MUSIC: ${d.settings.music ? 'ON' : 'OFF'}</button>
          <button id="set-vib" class="btn ${d.settings.vibration ? 'btn-green' : 'btn-slate'}" style="flex:1;">HAPTIC: ${d.settings.vibration ? 'ON' : 'OFF'}</button>
          <button id="set-wheel" class="btn ${d.settings.showSteeringWheel !== false ? 'btn-green' : 'btn-slate'}" style="flex:1;">STEERING WHEEL PIP: ${d.settings.showSteeringWheel !== false ? 'ON' : 'OFF'}</button>
        </div>
        <div style="font-size:12px;color:#90a4ae;">
          Controls: <strong>W/▲</strong> Gas · <strong>S/▼</strong> Brake · <strong>A/D</strong> Steer · <strong>C</strong> Camera Mode
          · <a href="privacy.html" target="_blank" style="color:#4fc3f7;">Privacy Policy</a>
        </div>
        <button id="set-save" class="btn btn-blue">SAVE & CLOSE</button>
      </div>
    `;
    this.root.appendChild(wrap);
    wrap.querySelector('#set-sfx').onclick = () => {
      d.settings.sfx = !d.settings.sfx;
      if (!d.settings.sfx) webAudio.setEngineActive(false);
      saveManager.save();
      this.renderSettings(vid);
    };
    wrap.querySelector('#set-music').onclick = () => {
      d.settings.music = !d.settings.music;
      saveManager.save();
      webAudio.unlock();
      webAudio.refreshMusic();
      this.renderSettings(vid);
    };
    wrap.querySelector('#set-vib').onclick = () => {
      d.settings.vibration = !d.settings.vibration;
      saveManager.save();
      if (d.settings.vibration && navigator?.vibrate) {
        try { navigator.vibrate([15]); } catch (_) { /* ignore */ }
      }
      this.renderSettings(vid);
    };
    wrap.querySelector('#set-wheel').onclick = () => {
      d.settings.showSteeringWheel = d.settings.showSteeringWheel === false;
      saveManager.save();
      this.renderSettings(vid);
    };
    wrap.querySelector('#set-save').onclick = () => {
      const val = wrap.querySelector('#set-name').value.trim();
      if (val) d.player_name = val.slice(0, 16);
      saveManager.save();
      backendService.syncProfile();
      this._removeModal();
      this.renderMenu(vid);
    };
  }

  _removeModal() {
    const old = this.root.querySelector('#active-modal');
    if (old) old.remove();
  }
}
