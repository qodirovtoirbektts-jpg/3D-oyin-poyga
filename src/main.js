import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { FUEL_CAN_INTERVAL_METERS, VEHICLE_ORDER, getBiomeAtDistance } from './config/catalog.js';
import { saveManager } from './core/saveManager.js';
import { backendService } from './core/backendService.js';
import { webAudio } from './audio/webAudioEngine.js';
import { TerrainSystem } from './world/terrainSystem.js';
import { DustParticleSystem } from './world/dustSystem.js';
import { SkidMarkSystem } from './world/skidSystem.js';
import { OpponentSystem } from './world/opponentSystem.js';
import { ConvertibleCarModel } from './vehicle/convertibleModel.js';
import { VehiclePhysics } from './vehicle/vehiclePhysics.js';
import { CameraController } from './camera/cameraController.js';
import { HudUi } from './ui/hudUi.js';
import { getRainCycleIntensity } from './world/trackCurves.js';
import { computeGearAndRpm } from './game/raceTelemetry.js';

const STATE = {
  MENU: 'MENU',
  COUNTDOWN: 'COUNTDOWN',
  PLAYING: 'PLAYING',
  PAUSED: 'PAUSED',
  CRASH_SLOWMO: 'CRASH_SLOWMO',
  GAME_OVER: 'GAME_OVER',
};

const SMOKE_POOL_SIZE = 96;
const CLOD_POOL_SIZE = 110;
const RAIN_DROP_COUNT = 300;

/**
 * Pooled camera-facing billboard smoke/plume emitter (exhaust puffs, nitro trails & tire dust).
 */
class BillboardSmokePool {
  constructor(scene) {
    this.scene = scene;
    this.geo = new THREE.PlaneGeometry(1, 1);
    this.tex = this._createSmokeTexture();

    this.alphas = new Float32Array(SMOKE_POOL_SIZE);
    this.colors = new Float32Array(SMOKE_POOL_SIZE * 3);
    this.alphaAttr = new THREE.InstancedBufferAttribute(this.alphas, 1);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colors, 3);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('aAlpha', this.alphaAttr);
    this.geo.setAttribute('aColor', this.colorAttr);

    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uMap: { value: this.tex } },
      vertexShader: `
        attribute float aAlpha;
        attribute vec3 aColor;
        varying vec2 vUv;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          vUv = uv;
          vAlpha = aAlpha;
          vColor = aColor;
          vec4 mvPos = vec4(position, 1.0);
          #ifdef USE_INSTANCING
            mvPos = instanceMatrix * mvPos;
          #endif
          gl_Position = projectionMatrix * modelViewMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec2 vUv;
        varying float vAlpha;
        varying vec3 vColor;
        void main() {
          if (vAlpha <= 0.004) discard;
          vec4 texel = texture2D(uMap, vUv);
          float a = texel.a * vAlpha;
          if (a <= 0.004) discard;
          gl_FragColor = vec4(vColor * texel.rgb, a);
        }
      `,
    });

    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, SMOKE_POOL_SIZE);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);

    this.cursor = 0;
    this._dummy = new THREE.Object3D();
    this.items = [];
    for (let i = 0; i < SMOKE_POOL_SIZE; i++) {
      this.items.push({
        active: false, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0,
        life: 0, maxLife: 0.5, startScale: 0.2, endScale: 1.0, baseAlpha: 0.5, rot: 0,
      });
    }
    this.reset();
  }

  _createSmokeTexture() {
    if (typeof document === 'undefined' || !document.createElement) {
      const dt = new THREE.DataTexture(new Uint8Array([255, 255, 255, 180]), 1, 1);
      dt.needsUpdate = true;
      return dt;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
      grad.addColorStop(0.0, 'rgba(255,255,255,0.95)');
      grad.addColorStop(0.45, 'rgba(245,245,245,0.58)');
      grad.addColorStop(1.0, 'rgba(255,255,255,0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 64, 64);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  reset() {
    this.cursor = 0;
    this._dummy.position.set(0, -999, 0);
    this._dummy.scale.set(0, 0, 0);
    this._dummy.updateMatrix();
    for (let i = 0; i < SMOKE_POOL_SIZE; i++) {
      this.items[i].active = false;
      this.alphas[i] = 0;
      this.mesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
  }

  emit(x, y, z, vx, vy, vz, r, g, b, startScale, endScale, baseAlpha, life) {
    const idx = this.cursor;
    this.cursor = (this.cursor + 1) % SMOKE_POOL_SIZE;
    const p = this.items[idx];
    p.active = true;
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.life = life;
    p.maxLife = life;
    p.startScale = startScale;
    p.endScale = endScale;
    p.baseAlpha = baseAlpha;
    p.rot = Math.random() * Math.PI * 2;
    this.colors[idx * 3] = r;
    this.colors[idx * 3 + 1] = g;
    this.colors[idx * 3 + 2] = b;
    this.colorAttr.needsUpdate = true;
  }

  update(dt, camera) {
    let anyDirty = false;
    for (let i = 0; i < SMOKE_POOL_SIZE; i++) {
      const p = this.items[i];
      if (!p.active) continue;
      anyDirty = true;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        this.alphas[i] = 0;
        this._dummy.scale.set(0, 0, 0);
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.vx *= Math.exp(-2.2 * dt);
        p.vz *= Math.exp(-2.2 * dt);
        p.vy += 0.9 * dt;
        const progress = 1 - p.life / p.maxLife;
        const s = p.startScale + (p.endScale - p.startScale) * progress;
        this.alphas[i] = p.baseAlpha * Math.min(1, progress * 6) * Math.pow(1 - progress, 1.35);
        this._dummy.position.set(p.x, p.y, p.z);
        this._dummy.quaternion.copy(camera.quaternion);
        this._dummy.rotateZ(p.rot + progress * 0.8);
        this._dummy.scale.set(s, s, 1);
      }
      this._dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this._dummy.matrix);
    }
    if (anyDirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.alphaAttr.needsUpdate = true;
    }
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose();
    this.tex.dispose();
  }
}

/**
 * Pooled ballistic 3D dirt clods, gravel pebbles, and sparks ejected from spinning tires/exhaust.
 */
class DirtClodPool {
  constructor(scene) {
    this.scene = scene;
    this.geo = new THREE.DodecahedronGeometry(0.085, 0);
    this.mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0.06 });
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, CLOD_POOL_SIZE);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = false;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);

    this.cursor = 0;
    this._dummy = new THREE.Object3D();
    this._tmpColor = new THREE.Color();
    this.items = [];
    for (let i = 0; i < CLOD_POOL_SIZE; i++) {
      this.items.push({
        active: false, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, life: 0, maxLife: 0.6, scale: 1,
      });
    }
    this.reset();
  }

  reset() {
    this.cursor = 0;
    this._dummy.position.set(0, -999, 0);
    this._dummy.scale.set(0, 0, 0);
    this._dummy.updateMatrix();
    for (let i = 0; i < CLOD_POOL_SIZE; i++) {
      this.items[i].active = false;
      this.mesh.setMatrixAt(i, this._dummy.matrix);
      this.mesh.setColorAt(i, this._tmpColor.set('#5a3e28'));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  emit(x, y, z, vx, vy, vz, colorHex, scale = 1.0, life = 0.65) {
    const idx = this.cursor;
    this.cursor = (this.cursor + 1) % CLOD_POOL_SIZE;
    const p = this.items[idx];
    p.active = true;
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.rx = Math.random() * Math.PI;
    p.ry = Math.random() * Math.PI;
    p.life = life;
    p.maxLife = life;
    p.scale = scale;
    this.mesh.setColorAt(idx, this._tmpColor.set(colorHex));
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  update(dt, terrain) {
    let anyDirty = false;
    for (let i = 0; i < CLOD_POOL_SIZE; i++) {
      const p = this.items[i];
      if (!p.active) continue;
      anyDirty = true;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        this._dummy.scale.set(0, 0, 0);
      } else {
        p.vy -= 20.5 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.rx += 10 * dt;
        p.ry += 8 * dt;
        if (terrain) {
          const gy = terrain.sampleHeight(p.x, p.z) + 0.04;
          if (p.y < gy && p.vy < 0) {
            p.y = gy;
            p.vy = -p.vy * 0.25;
            p.vx *= 0.55;
            p.vz *= 0.55;
          }
        }
        const fade = Math.min(1, (p.life / p.maxLife) * 2.2);
        const s = p.scale * fade;
        this._dummy.position.set(p.x, p.y, p.z);
        this._dummy.rotation.set(p.rx, p.ry, 0);
        this._dummy.scale.set(s, s * 0.85, s * 1.15);
      }
      this._dummy.updateMatrix();
      this.mesh.setMatrixAt(i, this._dummy.matrix);
    }
    if (anyDirty) this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose();
  }
}

/**
 * Single-draw-call InstancedMesh 3D rain streaks surrounding the active camera.
 */
class WeatherRainSystem {
  constructor(scene) {
    this.scene = scene;
    this.geo = new THREE.BoxGeometry(0.022, 0.85, 0.022);
    this.mat = new THREE.MeshBasicMaterial({
      color: '#cbe2f5',
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, RAIN_DROP_COUNT);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);

    this._dummy = new THREE.Object3D();
    this._drops = [];
    for (let i = 0; i < RAIN_DROP_COUNT; i++) {
      this._drops.push({
        ox: (Math.random() - 0.5) * 34,
        oy: Math.random() * 19,
        oz: -8 + Math.random() * 36,
        speed: 24 + Math.random() * 10,
      });
    }
  }

  update(dt, cameraPos, rainIntensity, tunnelDarkness = 0) {
    const visibleAlpha = rainIntensity * (1 - tunnelDarkness);
    if (visibleAlpha <= 0.03) {
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;
    this.mat.opacity = Math.min(0.46, visibleAlpha * 0.44);
    const activeCount = Math.max(40, Math.floor(RAIN_DROP_COUNT * visibleAlpha));
    this.mesh.count = activeCount;

    const safeDt = Math.min(dt, 0.05);
    const d = this._dummy;
    d.rotation.set(0.16, 0, -0.09);

    for (let i = 0; i < activeCount; i++) {
      const dr = this._drops[i];
      dr.oy -= dr.speed * safeDt;
      dr.ox -= 1.8 * safeDt;
      if (dr.oy < -4) {
        dr.oy += 22;
        dr.ox = (Math.random() - 0.5) * 34;
        dr.oz = -8 + Math.random() * 36;
      }
      d.position.set(cameraPos.x + dr.ox, cameraPos.y + dr.oy, cameraPos.z + dr.oz);
      d.scale.set(1, 0.8 + visibleAlpha * 0.5, 1);
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.geo.dispose();
    this.mat.dispose();
  }
}

class TinyRide3DApp {
  constructor() {
    this.canvas = document.getElementById('scene-canvas');
    this.uiRoot = document.getElementById('ui-root');
    this.shell = document.getElementById('game-shell');
    this.vignette = document.getElementById('crash-vignette');
    this.speedLines = document.getElementById('speed-lines-overlay');

    this._initRendererAndScene();

    this.terrain = new TerrainSystem(this.scene);
    this.dust = new DustParticleSystem(this.scene);
    this.skids = new SkidMarkSystem(this.scene);
    this.smokePool = new BillboardSmokePool(this.scene);
    this.clodPool = new DirtClodPool(this.scene);
    this.rainSystem = new WeatherRainSystem(this.scene);
    this.opponents = new OpponentSystem(this.scene);
    this.physics = new VehiclePhysics();
    this.camCtrl = new CameraController(this.camera);

    this.previewVehicleId = saveManager.data.selected_vehicle || 'landcruiser';
    this.carModel = null;

    this.state = STATE.MENU;
    this.countdownTimer = 0;
    this.countdownStep = 4;
    this.slowMoTimer = 0;
    this.crashDelayTimer = 0;
    this.runCoins = 0;
    this.revivedOnce = false;
    this.totalTime = 0;
    this.lastBiomeId = 'valley';
    this._wasInTunnel = false;
    this._wasInWater = false;
    this._wasRaining = false;
    this._forcedRain = null;
    this._rainIntensity = 0;
    this._skidTimer = 0;
    this._exhaustVfxTimer = 0;
    this._clodVfxTimer = 0;
    this._nitroHapticTimer = 0;
    this._tunnelFogColor = new THREE.Color('#0c1017');
    this._tunnelHemiColor = new THREE.Color('#253142');
    this._tunnelHemiGround = new THREE.Color('#14181f');
    this._overcastSkyColor = new THREE.Color('#667787');
    this._overcastHemiColor = new THREE.Color('#738495');
    this._overcastGroundColor = new THREE.Color('#2e3c32');
    this._overcastSunColor = new THREE.Color('#c2d0de');
    this._skidNormal = new THREE.Vector3(0, 1, 0);
    this._aoGroundNormal = new THREE.Vector3(0, 1, 0);
    this._tmpExPos = new THREE.Vector3();

    this.ui = new HudUi(this.uiRoot, this.shell, this.vignette, {
      onCycleVehicle: (dir) => this._cycleMenuVehicle(dir),
      onSelectVehicle: (vid) => this._selectMenuVehicle(vid),
      onStartRace: (vid) => this._startRace(vid),
      onCycleCamera: () => this._cycleCamera(),
      onTogglePause: () => this._togglePause(),
      onQuickRestart: () => this._startRace(saveManager.data.selected_vehicle),
      onReturnMenu: () => this._enterMenu(),
      onNudge: () => this._nudgeCar(),
      onRevive: () => this._reviveAfterCrash(),
      getActiveTrackId: () => this.terrain.currentBiomeId || 'valley_01',
    }, this.speedLines);

    this._setupResize();
    document.addEventListener('visibilitychange', () => webAudio.refreshMusic());
    window.addEventListener('beforeunload', () => this.dispose());
    this._enterMenu();
    backendService.fetchRemoteConfig();

    this._lastFrame = performance.now();
    this._frameTimerId = 0;
    this._disposed = false;

    const params = new URLSearchParams(window.location.search);
    if (params.get('rain') === '1') this._forcedRain = 1;
    else if (params.get('rain') === '0') this._forcedRain = 0;
    if (params.get('autostart') === '1') {
      this._startRace(this.previewVehicleId, true);
    }
    this._scheduleNextFrame();
  }

  _buildProceduralEnvMap() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    const skyGeo = new THREE.SphereGeometry(40, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color('#1d6fd8') },
        uMid: { value: new THREE.Color('#9ad7fa') },
        uHorizon: { value: new THREE.Color('#ffe5b8') },
        uGround: { value: new THREE.Color('#3b522c') },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uMid;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        varying vec3 vWorldPos;
        void main() {
          vec3 dir = normalize(vWorldPos);
          float h = dir.y;
          vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.32, h));
          col = mix(col, uTop, smoothstep(0.28, 0.92, h));
          col = mix(uGround, col, smoothstep(-0.18, 0.03, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const skyMesh = new THREE.Mesh(skyGeo, skyMat);
    envScene.add(skyMesh);

    // Warm HDR sun disc + bright softbox clouds for crisp chrome & clearcoat highlights
    const sunGeo = new THREE.CircleGeometry(5.2, 24);
    const sunMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#fff5cf').multiplyScalar(4.2),
      side: THREE.DoubleSide,
    });
    const sunDisc = new THREE.Mesh(sunGeo, sunMat);
    sunDisc.position.set(18, 28, 16);
    sunDisc.lookAt(0, 0, 0);
    envScene.add(sunDisc);

    const bounceGeo = new THREE.PlaneGeometry(28, 12);
    const bounceMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#e3f2fd').multiplyScalar(1.6),
      side: THREE.DoubleSide,
    });
    const bouncePanel = new THREE.Mesh(bounceGeo, bounceMat);
    bouncePanel.position.set(-18, 14, -14);
    bouncePanel.lookAt(0, 0, 0);
    envScene.add(bouncePanel);

    const envRT = pmrem.fromScene(envScene, 0.04);
    this.scene.environment = envRT.texture;
    if ('environmentIntensity' in this.scene) {
      this.scene.environmentIntensity = 0.88;
    }

    skyGeo.dispose();
    skyMat.dispose();
    sunGeo.dispose();
    sunMat.dispose();
    bounceGeo.dispose();
    bounceMat.dispose();
    pmrem.dispose();

    return envRT;
  }

  _getTargetPixelRatio() {
    if (this.isSoftwareGl) return 1;
    const maxDpr = 1.5;
    return Math.min(window.devicePixelRatio || 1, maxDpr);
  }

  _detectSoftwareGl() {
    try {
      const probe = document.createElement('canvas');
      const gl = probe.getContext('webgl2') || probe.getContext('webgl');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param) || '');
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    } catch {
      return false;
    }
  }

  _initRendererAndScene() {
    this.isSoftwareGl = this._detectSoftwareGl();
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    const pixelRatio = this._getTargetPixelRatio();
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this._useComposer = !this.isSoftwareGl;
    this._slowFrameStreak = 0;

    this.scene = new THREE.Scene();
    this.skyColor = new THREE.Color('#8fd3f4');
    this.hemiTargetColor = new THREE.Color('#87ceeb');
    this._hemiGroundColor = new THREE.Color('#4a6b36');
    this._sunTargetColor = new THREE.Color('#fff4dc');
    this.scene.background = this.skyColor.clone();
    this.scene.fog = new THREE.FogExp2('#9ad7f5', 0.0068);

    this._envRT = this._buildProceduralEnvMap();

    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.14, 240);

    // Rich sunlit outdoor sky/ground bounce + high-res PCFSoftShadowMap key sun light
    this.hemiLight = new THREE.HemisphereLight('#87ceeb', '#4a6b36', 0.92);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight('#fff4dc', 2.45);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 96;
    const d = 26;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);
    this._shadowFocus = new THREE.Vector3(0, 1, 2);

    // Soft opposite sky fill light so metallic paint & suspension undersides stay readable
    this.fillLight = new THREE.DirectionalLight('#bfe3ff', 0.58);
    this.fillLight.position.set(-14, 10, -12);
    this.scene.add(this.fillLight);

    // Post-Processing: Render -> High-Threshold Selective Bloom -> ACES Filmic + sRGB OutputPass (GPU path)
    if (!this.isSoftwareGl) {
      const w = window.innerWidth;
      const h = Math.max(1, window.innerHeight);
      this.composer = new EffectComposer(this.renderer);
      this.composer.setPixelRatio(pixelRatio);
      this.composer.setSize(w, h);

      this.renderPass = new RenderPass(this.scene, this.camera);
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.45, 0.35, 0.92);
      this.outputPass = new OutputPass();

      this.composer.addPass(this.renderPass);
      this.composer.addPass(this.bloomPass);
      this.composer.addPass(this.outputPass);
    }
  }

  _setupResize() {
    this._onResize = () => {
      const w = window.innerWidth;
      const h = Math.max(1, window.innerHeight);
      const pr = this._getTargetPixelRatio();
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setPixelRatio(pr);
      this.renderer.setSize(w, h, false);
      if (this.composer) {
        this.composer.setPixelRatio(pr);
        this.composer.setSize(w, h);
      }
    };
    window.addEventListener('resize', this._onResize);
  }

  _renderScene(dt = 0.016) {
    if (this._useComposer && this.composer) {
      if (dt > 0.032) {
        this._slowFrameStreak += 1;
        if (this._slowFrameStreak >= 45 && this.bloomPass) {
          this.bloomPass.enabled = false;
          this._useComposer = false;
        }
      } else {
        this._slowFrameStreak = 0;
      }
    }

    if (this._useComposer && this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  _afterDraw(cb) {
    const gl = this.renderer?.getContext?.();
    if (!gl || typeof gl.fenceSync !== 'function') {
      this._frameTimerId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this._disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this._frameTimerId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this._frameTimerId = window.setTimeout(cb, 80);
      }
    };
    this._frameTimerId = window.setTimeout(poll, 5);
  }

  _scheduleNextFrame() {
    if (this._disposed) return;
    if (this.isSoftwareGl) {
      this._afterDraw(() => this._frame(performance.now()));
    } else {
      requestAnimationFrame((t) => this._frame(t));
    }
  }

  dispose() {
    this._disposed = true;
    if (this._frameTimerId) window.clearTimeout(this._frameTimerId);
    if (this._onResize) window.removeEventListener('resize', this._onResize);
    if (this._envRT) this._envRT.dispose();
    if (this.bloomPass) this.bloomPass.dispose();
    if (this.outputPass) this.outputPass.dispose();
    if (this.renderPass?.dispose) this.renderPass.dispose();
    if (this.composer) this.composer.dispose();
    if (this.carModel) this.carModel.dispose();
    if (this.opponents) this.opponents.dispose();
    if (this.skids) this.skids.dispose();
    if (this.smokePool) this.smokePool.dispose();
    if (this.clodPool) this.clodPool.dispose();
    if (this.rainSystem) this.rainSystem.dispose();
    if (this.terrain) this.terrain.dispose();
    if (this.renderer) this.renderer.dispose();
  }

  _spawnCarModel(vehicleId) {
    if (this.carModel) {
      this.scene.remove(this.carModel.root);
      this.carModel.dispose();
    }
    const upgrades = saveManager.data.upgrades[vehicleId] || {};
    this.carModel = new ConvertibleCarModel(vehicleId, upgrades);
    this.scene.add(this.carModel.root);
  }

  _vibrate(pattern) {
    if (!saveManager.data.settings.vibration) return;
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try { navigator.vibrate(pattern); } catch (_) { /* ignore */ }
    }
  }

  _clearAllVfx() {
    this.skids.reset();
    this.smokePool.reset();
    this.clodPool.reset();
    if (this.dust?.particles) {
      for (let i = 0; i < this.dust.particles.length; i++) {
        this.dust.particles[i].active = false;
      }
      this.dust.update(0.016);
    }
    this._skidTimer = 0;
    this._exhaustVfxTimer = 0;
    this._clodVfxTimer = 0;
  }

  _enterMenu() {
    this.state = STATE.MENU;
    this._wasInTunnel = false;
    webAudio.setEngineActive(false);
    webAudio.setMusicActive(true, 0.035);
    this._clearAllVfx();
    this.opponents.clear();
    this.ui.setCrashEffects(false);
    this.terrain.reset(42);
    this._selectMenuVehicle(saveManager.data.selected_vehicle || 'landcruiser');
  }

  _cycleMenuVehicle(dir) {
    const idx = VEHICLE_ORDER.indexOf(this.previewVehicleId);
    const nextIdx = (idx + dir + VEHICLE_ORDER.length) % VEHICLE_ORDER.length;
    this._selectMenuVehicle(VEHICLE_ORDER[nextIdx]);
  }

  _selectMenuVehicle(vid) {
    this.previewVehicleId = vid;
    if (saveManager.data.unlocked_vehicles.includes(vid)) {
      saveManager.data.selected_vehicle = vid;
      saveManager.save();
    }
    this._spawnCarModel(vid);
    const upgrades = saveManager.data.upgrades[vid] || {};
    this.physics.reset(vid, upgrades, this.terrain);
    this.carModel.syncFromPhysics(this.physics, 0.016);
    this.terrain.sampleSurfaceNormal(this.physics.pos.x, this.physics.pos.z, this._aoGroundNormal);
    this.carModel.updateContactShadow(this.terrain.sampleHeight(this.physics.pos.x, this.physics.pos.z), this._aoGroundNormal, this.physics.yaw);
    this._applyBiomeAtmosphere(getBiomeAtDistance(0), 1);
    this.ui.renderMenu(vid);
  }

  _startRace(vid, skipCountdown = false) {
    const chosenId = saveManager.data.unlocked_vehicles.includes(vid) ? vid : saveManager.data.selected_vehicle;
    this.state = skipCountdown ? STATE.PLAYING : STATE.COUNTDOWN;
    this.countdownTimer = skipCountdown ? 0 : 2.6;
    this.countdownStep = 4;
    this.slowMoTimer = 0;
    this.crashDelayTimer = 0;
    this.runCoins = 0;
    this.revivedOnce = false;
    this.lastBiomeId = 'valley';
    this._wasInTunnel = false;
    this._wasInWater = false;
    this._wasRaining = false;
    this._nitroHapticTimer = 0;

    this.ui.setCrashEffects(false);
    this._clearAllVfx();
    const urlParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const customSeed = urlParams && urlParams.has('seed') ? Number(urlParams.get('seed')) : null;
    const customStartZ = urlParams && urlParams.has('startZ') ? Math.max(2, Number(urlParams.get('startZ')) || 2) : 2;
    this.terrain.reset(Number.isFinite(customSeed) ? customSeed : Math.random() * 5000);
    if (customStartZ > 2) {
      this.terrain.updateAroundZ(customStartZ);
    }
    const startBiome = getBiomeAtDistance(Math.max(0, customStartZ - 2));
    this.lastBiomeId = startBiome.id;
    this.terrain.currentBiomeId = `${startBiome.id}_01`;
    this._spawnCarModel(chosenId);
    const upgrades = saveManager.data.upgrades[chosenId] || {};
    this.physics.reset(chosenId, upgrades, this.terrain);
    if (customStartZ > 2) {
      const sx = this.terrain.sampleRoadCenterX(customStartZ);
      const sy = this.terrain.sampleHeight(sx, customStartZ) + this.physics.spec.wheelRadius + this.physics.spec.restLength;
      const aheadX = this.terrain.sampleRoadCenterX(customStartZ + 8);
      this.physics.pos.set(sx, sy, customStartZ);
      this.physics.yaw = Math.atan2(aheadX - sx, 8);
      this.physics.distanceMeters = Math.floor(customStartZ - 2);
    }
    const initTun = this.terrain.getTunnelState(this.physics.pos.z);
    this.carModel.syncFromPhysics(this.physics, 0.016, initTun.headlightsOn);
    this.terrain.sampleSurfaceNormal(this.physics.pos.x, this.physics.pos.z, this._aoGroundNormal);
    this.carModel.updateContactShadow(this.terrain.sampleHeight(this.physics.pos.x, this.physics.pos.z), this._aoGroundNormal, this.physics.yaw);
    this.terrain.setVehicleContext(this.physics.pos, this.physics.vel, this.totalTime);
    this.opponents.enabled = (saveManager.data.settings?.raceMode || 'vs') === 'vs';
    this.opponents.spawn(this.terrain, customStartZ);
    this.camCtrl.snapImmediate(this.physics, this.carModel, this.terrain);

    this.ui.renderGameHud(this.camCtrl.mode);
    this.ui.updateHud(0.016, this.physics, startBiome, 0, initTun, {
      terrain: this.terrain,
      opponents: this.opponents.opponents,
    });
    webAudio.setEngineActive(true);
    webAudio.setMusicActive(true, 0.06);
    this._rainIntensity = this._forcedRain !== null ? this._forcedRain : 0;
    this._applyBiomeAtmosphere(startBiome, 1, initTun, this._rainIntensity);
  }

  _cycleCamera() {
    if (this.state === STATE.MENU) return;
    const modeName = this.camCtrl.cycleMode();
    this.ui.setCameraLabel(modeName);
    this.ui.showToast(`CAMERA: ${modeName}`, '#4fc3f7', 0.9);
  }

  _togglePause() {
    if (this.state === STATE.PLAYING) {
      this.state = STATE.PAUSED;
      webAudio.setEngineActive(false);
      webAudio.setMusicActive(false);
      this.ui.showPauseModal();
    } else if (this.state === STATE.PAUSED) {
      this.state = STATE.PLAYING;
      webAudio.setEngineActive(true);
      webAudio.setMusicActive(true, 0.06);
    }
  }

  _nudgeCar() {
    if (this.state !== STATE.PLAYING || this.physics.isDriverDead) return;
    this.physics.nudge(this.terrain);
    webAudio.playLanding(6);
    this._vibrate([35]);
    this.ui.showToast('NUDGED UPRIGHT!', '#66bb6a', 0.9);
  }

  _reviveAfterCrash() {
    if (this.state !== STATE.GAME_OVER) return;
    this.revivedOnce = true;
    this.ui._removeModal();
    this.ui.setCrashEffects(false);
    this.carModel.driver.reset();
    this.physics.revive(this.terrain);
    this.carModel.syncFromPhysics(this.physics, 0.016, this.terrain.getTunnelState(this.physics.pos.z).headlightsOn);
    this.camCtrl.snapImmediate(this.physics, this.carModel, this.terrain);
    this.state = STATE.PLAYING;
    webAudio.setEngineActive(true);
    webAudio.setMusicActive(true, 0.06);
    this.ui.showToast('BACK ON TRACK!', '#66bb6a', 1.2);
  }

  _handleNeckSnap(reason, latDir, fwdDir, strength) {
    if (this.state !== STATE.PLAYING) return;
    this.state = STATE.CRASH_SLOWMO;
    this.slowMoTimer = 0.25;     // 0.25s slow-mo hit-stop!
    this.crashDelayTimer = 1.5;  // 1.5s delay so player sees ragdoll neck slump!

    this.carModel.driver.snapNeck(latDir, fwdDir, strength);
    webAudio.setEngineActive(false);
    webAudio.setMusicActive(false);
    webAudio.playNeckSnap();
    this._vibrate([95, 35, 150]);
    this.camCtrl.addShake(0.65, 0.36);
    this.ui.setCrashEffects(true);
    this.ui.showToast('💀 CRACK! NECK BROKEN!', '#ff5252', 1.45);
    this._pendingDeathReason = reason;
  }

  _finishRun(reason) {
    this.state = STATE.GAME_OVER;
    webAudio.setEngineActive(false);
    webAudio.setMusicActive(false);

    const dist = this.physics.distanceMeters;
    const score = this.physics.score;
    const flips = this.physics.flips;
    const prevBest = saveManager.data.best_distance || 0;
    const trackId = this.terrain.currentBiomeId || 'valley_01';
    saveManager.recordRun(dist, score, flips, trackId);

    backendService.submitRunScore(dist, score, this.physics.spec.id, trackId);
    backendService.syncProfile();

    this.ui.showGameOverModal({
      reason,
      distance: dist,
      score,
      flips,
      runCoins: this.runCoins,
      isNewRecord: dist > prevBest,
      revivedOnce: this.revivedOnce,
    });
  }

  _applyBiomeAtmosphere(biome, blendFactor, tunnelState = null, rainIntensity = 0) {
    this.terrain.currentBiomeId = `${biome.id}_01`;
    const tunDark = tunnelState ? tunnelState.darkness : 0;
    const tunGlare = tunnelState ? tunnelState.exitGlare : 0;
    const rainAmt = rainIntensity * (1 - tunDark);

    this.skyColor.set(biome.fogColor);
    this.hemiTargetColor.set(biome.skyBottom);
    const groundHex = biome.id === 'desert' ? '#8a5430' : biome.id === 'arctic' ? '#7ea8c2' : '#2f4c24';
    const sunHex = biome.id === 'desert' ? '#ffd9a6' : biome.id === 'arctic' ? '#e8f5ff' : '#fff0cf';
    this._hemiGroundColor.set(groundHex);
    this._sunTargetColor.set(sunHex);

    if (rainAmt > 0.01) {
      this.skyColor.lerp(this._overcastSkyColor, rainAmt * 0.72);
      this.hemiTargetColor.lerp(this._overcastHemiColor, rainAmt * 0.68);
      this._hemiGroundColor.lerp(this._overcastGroundColor, rainAmt * 0.55);
      this._sunTargetColor.lerp(this._overcastSunColor, rainAmt * 0.75);
    }

    if (tunDark > 0.001) {
      this._tunnelFogColor.set(tunnelState.variant?.fogColor || '#0c1017');
      this.skyColor.lerp(this._tunnelFogColor, tunDark);
      this.hemiTargetColor.lerp(this._tunnelHemiColor, tunDark);
      this._hemiGroundColor.lerp(this._tunnelHemiGround, tunDark);
    }

    const k = Math.min(1, blendFactor);
    this.scene.background.lerp(this.skyColor, k);
    this.scene.fog.color.lerp(this.skyColor, k);
    const openFog = THREE.MathUtils.lerp(0.0060, 0.0105, rainAmt);
    this.scene.fog.density = THREE.MathUtils.lerp(this.scene.fog.density, THREE.MathUtils.lerp(openFog, 0.0175, tunDark), k);
    this.hemiLight.color.lerp(this.hemiTargetColor, k * 0.6);
    this.hemiLight.groundColor.lerp(this._hemiGroundColor, k * 0.6);
    this.sunLight.color.lerp(this._sunTargetColor, k * 0.5);

    const openSun = 2.45 * (1 - rainAmt * 0.48);
    this.sunLight.intensity = THREE.MathUtils.lerp(openSun, 0.04, Math.min(1, tunDark * 1.15));
    this.fillLight.intensity = THREE.MathUtils.lerp(0.58 + rainAmt * 0.14, 0.05, tunDark);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.92 - rainAmt * 0.14, 0.16, tunDark);

    // Human eye-adaptation curve on portal entry and bright daylight rebound upon exit
    const entryAdaptDip = -0.22 * Math.sin(tunDark * Math.PI);
    const darkAdaptLift = 0.16 * tunDark;
    const exitFlash = 0.28 * tunGlare;
    this.renderer.toneMappingExposure = THREE.MathUtils.clamp(1.15 - rainAmt * 0.08 + entryAdaptDip + darkAdaptLift + exitFlash, 0.86, 1.44);

    // Keep distant sky & mountain backdrop hidden only deep in mid-tunnel; reveal exit daylight ahead!
    const hideOpenSky = Boolean(tunnelState?.inside && tunnelState.covered > 24 && tunnelState.remaining > 55 && tunDark > 0.88);
    if (this.terrain.skyDome?.mesh) this.terrain.skyDome.mesh.visible = !hideOpenSky;
    if (this.terrain.cloudsGroup) this.terrain.cloudsGroup.visible = !hideOpenSky;
    if (this.terrain.mountainsGroup) this.terrain.mountainsGroup.visible = !hideOpenSky;
    if (this.terrain.setRainIntensity) this.terrain.setRainIntensity(rainIntensity);

    if (this.terrain.updateSkyDome && !hideOpenSky) {
      this.terrain.updateSkyDome(biome, k, rainIntensity);
    }
  }

  _emitSkidMarksAndSparks(dt, stepInput, biome, tunState = null) {
    const p = this.physics;
    const s = p.spec;
    const hardBrake = Boolean(stepInput.brake && Math.abs(p.forwardSpeed) > 2.4);
    const sliding = Math.abs(p.latSpeed) > 2.8;
    const turning = Math.abs(p.steerAngle) > 0.08 && Math.abs(p.forwardSpeed) > 3.5;
    const gasActive = Boolean(stepInput.gas && p.fuelSeconds > 0 && !p.isDriverDead);
    const launching = Boolean(gasActive && p.forwardSpeed > 0.8 && p.forwardSpeed < 10.5);
    const nitroOn = !p.isDriverDead && p.nitroTimer > 0;
    const rearGrounded = p.wheelGround[2] || p.wheelGround[3];
    const frontGrounded = p.wheelGround[0] || p.wheelGround[1];

    // 1. Directional Soil Tracks (turning/launching) & Dark Skid Marks (braking/sliding)
    if ((sliding || hardBrake || turning || launching) && (rearGrounded || ((hardBrake || turning) && frontGrounded))) {
      this._skidTimer -= dt;
      if (this._skidTimer <= 0) {
        this._skidTimer = (hardBrake || sliding) ? 0.028 : 0.044;
        const halfTW = s.trackWidth * 0.5;
        const halfWB = s.wheelbase * 0.5;
        const lenScale = THREE.MathUtils.clamp(Math.abs(p.forwardSpeed) * 0.055, 0.85, 1.75);
        const startIdx = (hardBrake || turning) ? 0 : 2;
        const inConcrete = Boolean(tunState && tunState.roadMask > 0.55);
        const trackTint = (hardBrake || sliding)
          ? (inConcrete ? '#1c1f24' : '#3b291a')
          : (inConcrete ? '#3a3f46' : (biome.id === 'arctic' ? '#8ea8b8' : biome.id === 'desert' ? '#9e744e' : '#8c7056'));

        for (let i = startIdx; i < 4; i++) {
          if (!p.wheelGround[i]) continue;
          const xSign = (i === 0 || i === 2) ? 1 : -1;
          const zSign = i < 2 ? 1 : -1;
          const wx = p.pos.x + p._right.x * xSign * halfTW + p._fwd.x * zSign * halfWB;
          const wz = p.pos.z + p._right.z * xSign * halfTW + p._fwd.z * zSign * halfWB;
          const wy = this.terrain.sampleHeight(wx, wz);
          this.terrain.sampleSurfaceNormal(wx, wz, this._skidNormal);
          this.skids.stamp(
            wx, wy, wz, p.yaw,
            this._skidNormal.x, this._skidNormal.y, this._skidNormal.z,
            hardBrake ? 1.18 : (turning ? 0.92 : 1.0), lenScale, trackTint
          );

          if (hardBrake && p.forwardSpeed > 15 && Math.random() < 0.45) {
            this.clodPool.emit(
              wx + (Math.random() - 0.5) * 0.14,
              wy + 0.08,
              wz + (Math.random() - 0.5) * 0.14,
              -p._fwd.x * 3.2 + (Math.random() - 0.5) * 2.2,
              2.6 + Math.random() * 2.4,
              -p._fwd.z * 3.2 + (Math.random() - 0.5) * 2.2,
              0xffb74d, 0.65, 0.32
            );
          }
        }
      }
    } else {
      this._skidTimer = 0;
    }
    this.skids.flush();

    // 2. Speed- & Acceleration-Scaled Flying Dirt Clods, Mud/Water Splashes & Billboard Dust/Spray Plumes
    const speedMag = Math.abs(p.forwardSpeed);
    const inConcrete = Boolean(tunState && tunState.roadMask > 0.55);
    const inWater = p.inWater;
    const inMud = p.inMud;
    const rainWetSpray = !inConcrete && this._rainIntensity > 0.25 && speedMag > 6.5;

    if (inWater && rearGrounded && speedMag > 2.4) {
      webAudio.playWaterSplash(Math.min(1, speedMag / 22));
    }

    if (rearGrounded && (gasActive || sliding || hardBrake || speedMag > 5.0 || inWater || inMud)) {
      this._clodVfxTimer -= dt;
      if (this._clodVfxTimer <= 0) {
        const speedNorm = Math.min(1.0, speedMag / 32.0);
        this._clodVfxTimer = (inWater || gasActive || sliding)
          ? Math.max(0.024, 0.044 - speedNorm * 0.018)
          : Math.max(0.045, 0.085 - speedNorm * 0.03);
        const halfTW = s.trackWidth * 0.5;
        const halfWB = s.wheelbase * 0.5;
        const clodHex = inWater ? '#d4f1f9'
          : inMud ? '#3d2817'
          : inConcrete ? '#464b54'
          : (biome.id === 'arctic' ? '#d8eef7' : biome.id === 'desert' ? '#9c7148' : '#4a321f');
        const pebbleHex = inWater ? '#90d5ec' : (biome.id === 'arctic' ? '#90a4ae' : '#3a2d24');
        const dustRGB = (inWater || rainWetSpray) ? [0.80, 0.90, 0.96]
          : inMud ? [0.42, 0.29, 0.18]
          : inConcrete ? [0.58, 0.60, 0.65]
          : (biome.id === 'arctic' ? [0.88, 0.96, 1.0] : biome.id === 'desert' ? [0.88, 0.72, 0.48] : [0.72, 0.60, 0.46]);

        for (let r = 2; r <= 3; r++) {
          if (!p.wheelGround[r]) continue;
          const xSign = r === 2 ? 1 : -1;
          const wx = p.pos.x + p._right.x * xSign * halfTW - p._fwd.x * halfWB;
          const wz = p.pos.z + p._right.z * xSign * halfTW - p._fwd.z * halfWB;
          const wy = this.terrain.sampleHeight(wx, wz) + (inWater ? 0.25 : 0.08);

          const kickSpeed = Math.max(3.5, speedMag * (inWater ? 0.52 : 0.42));
          this.clodPool.emit(
            wx + (Math.random() - 0.5) * 0.22,
            wy,
            wz + (Math.random() - 0.5) * 0.22,
            -p._fwd.x * kickSpeed + (Math.random() - 0.5) * (inWater ? 4.2 : 2.4),
            (inWater ? 3.2 : 2.2) + speedNorm * 1.6 + Math.random() * 2.8,
            -p._fwd.z * kickSpeed + (Math.random() - 0.5) * (inWater ? 4.2 : 2.4),
            Math.random() < 0.38 ? pebbleHex : clodHex,
            (inWater ? 0.92 : 0.72) + speedNorm * 0.35 + Math.random() * 0.75,
            0.55 + Math.random() * 0.3
          );

          const dustAlpha = (inWater ? 0.42 : (gasActive ? 0.36 : 0.24)) + speedNorm * 0.18;
          this.smokePool.emit(
            wx, wy + 0.14, wz,
            -p._fwd.x * (2.2 + speedNorm * 2.4) + (Math.random() - 0.5) * 1.5,
            (inWater ? 1.1 : 0.7) + Math.random() * 1.2,
            -p._fwd.z * (2.2 + speedNorm * 2.4) + (Math.random() - 0.5) * 1.5,
            dustRGB[0], dustRGB[1], dustRGB[2],
            0.35 + speedNorm * 0.18, 1.35 + speedNorm * 0.65, dustAlpha, 0.65
          );
        }
      }
    }

    // 3. Volumetric Exhaust Smoke Puffs (gasActive) & Nitro Blue-Orange Flame/Spark Jet
    if ((gasActive || nitroOn) && this.carModel?.exhaustFlames?.length) {
      this._exhaustVfxTimer -= dt;
      if (this._exhaustVfxTimer <= 0) {
        this._exhaustVfxTimer = nitroOn ? 0.025 : 0.055;
        this.carModel.chassisGroup.updateMatrixWorld(false);
        for (let i = 0; i < this.carModel.exhaustFlames.length; i++) {
          this.carModel.exhaustFlames[i].getWorldPosition(this._tmpExPos);
          if (nitroOn) {
            const isBlue = i % 2 === 0;
            this.smokePool.emit(
              this._tmpExPos.x, this._tmpExPos.y, this._tmpExPos.z,
              -p._fwd.x * 9.5 + (Math.random() - 0.5) * 1.2,
              0.4 + Math.random() * 0.6,
              -p._fwd.z * 9.5 + (Math.random() - 0.5) * 1.2,
              isBlue ? 0.15 : 1.45, isBlue ? 1.15 : 0.62, isBlue ? 1.65 : 0.15,
              0.22, 0.72, 0.72, 0.24
            );
            this.clodPool.emit(
              this._tmpExPos.x, this._tmpExPos.y, this._tmpExPos.z,
              -p._fwd.x * 11.5 + (Math.random() - 0.5) * 3.0,
              1.2 + Math.random() * 2.0,
              -p._fwd.z * 11.5 + (Math.random() - 0.5) * 3.0,
              0xffb74d, 0.55, 0.28
            );
          } else {
            this.smokePool.emit(
              this._tmpExPos.x, this._tmpExPos.y, this._tmpExPos.z,
              -p._fwd.x * 3.4 + (Math.random() - 0.5) * 0.7,
              0.6 + Math.random() * 0.7,
              -p._fwd.z * 3.4 + (Math.random() - 0.5) * 0.7,
              0.82, 0.85, 0.89,
              0.18, 0.92, 0.42, 0.55
            );
          }
        }
      }
    }
  }

  _updateSunLight(dt = 0.016) {
    const smooth = 1 - Math.exp(-Math.min(1, dt * 14));
    this._shadowFocus.lerp(this.physics.pos, smooth);
    const px = this._shadowFocus.x;
    const py = this._shadowFocus.y;
    const pz = this._shadowFocus.z;
    this.sunLight.position.set(px + 22, py + 23, pz + 18);
    this.sunLight.target.position.set(px, py, pz + 4);
    this.sunLight.target.updateMatrixWorld();
  }

  _frame(now) {
    if (this._disposed) return;
    const rawDt = Math.min(0.05, Math.max(0.001, (now - this._lastFrame) / 1000));
    this._lastFrame = now;
    this.totalTime += rawDt;
    if (document.body) document.body.dataset.state = this.state;

    if (this.state === STATE.MENU) {
      this._rainIntensity = this._forcedRain !== null ? this._forcedRain : 0;
      this.rainSystem.update(rawDt, this.camera.position, this._rainIntensity, 0);
      this.carModel.driver.updateDynamics(rawDt, 0, 0, 0, Math.sin(this.totalTime) * 0.15, this.carModel.chassisGroup.quaternion);
      this.terrain.sampleSurfaceNormal(this.physics.pos.x, this.physics.pos.z, this._aoGroundNormal);
      this.carModel.updateContactShadow(this.terrain.sampleHeight(this.physics.pos.x, this.physics.pos.z), this._aoGroundNormal, this.physics.yaw);
      this.camCtrl.updateMenuOrbit(this.totalTime, this.physics.pos);
      this.terrain.setVehicleContext(this.physics.pos, this.physics.vel, this.totalTime);
      this.terrain.animatePickups(this.totalTime, rawDt, this.physics.pos);
      this._updateSunLight(rawDt);
      this._renderScene(rawDt);
    } else if (this.state === STATE.COUNTDOWN) {
      this.countdownTimer -= rawDt;
      const step = Math.ceil(this.countdownTimer / 0.8);
      if (step !== this.countdownStep && step >= 0) {
        this.countdownStep = step;
        if (step >= 1 && step <= 3) {
          this.ui.setCountdownText(String(step));
          webAudio.playCountdown(false);
        } else if (step === 0) {
          this.ui.setCountdownText('GO!');
          webAudio.playCountdown(true);
        }
      }
      if (this.countdownTimer <= 0) {
        this.ui.setCountdownText('');
        this.state = STATE.PLAYING;
      }
      this.physics.step(rawDt, { gas: false, brake: false, steerLeft: false, steerRight: false }, this.terrain, this.dust);
      this.carModel.syncFromPhysics(this.physics, rawDt);
      this.terrain.sampleSurfaceNormal(this.physics.pos.x, this.physics.pos.z, this._aoGroundNormal);
      this.carModel.updateContactShadow(this.terrain.sampleHeight(this.physics.pos.x, this.physics.pos.z), this._aoGroundNormal, this.physics.yaw);
      this.camCtrl.update(rawDt, this.physics, this.carModel, this.terrain);
      this.terrain.setVehicleContext(this.physics.pos, this.physics.vel, this.totalTime);
      this.terrain.animatePickups(this.totalTime, rawDt, this.physics.pos);
      this.opponents.update(rawDt, this.physics, this.terrain, this.dust, false, false);
      this.ui.updateHud(rawDt, this.physics, getBiomeAtDistance(this.physics.distanceMeters), this.runCoins, this.terrain.getTunnelState(this.physics.pos.z), {
        terrain: this.terrain,
        opponents: this.opponents.opponents,
      });
      this._updateSunLight(rawDt);
      this._renderScene(rawDt);
    } else if (this.state === STATE.PLAYING || this.state === STATE.CRASH_SLOWMO) {
      let simDt = rawDt;
      if (this.state === STATE.CRASH_SLOWMO) {
        if (this.slowMoTimer > 0) {
          this.slowMoTimer -= rawDt;
          simDt = rawDt * 0.28; // Slow-mo hit-stop
        }
        this.crashDelayTimer -= rawDt;
        if (this.crashDelayTimer <= 0) {
          this._finishRun(this._pendingDeathReason || 'FATAL HEAD INJURY');
        }
      }

      const emptyInput = { gas: false, brake: false, steerLeft: false, steerRight: false };
      const stepInput = this.state === STATE.PLAYING ? this.ui.input : emptyInput;

      this.physics.step(simDt, stepInput, this.terrain, this.dust, {
        onCoin: (amt, cx, cy, cz) => {
          this.runCoins += amt;
          saveManager.addCoins(amt);
          webAudio.playCoin();
          if (cx !== undefined) {
            for (let k = 0; k < 5; k++) {
              this.clodPool.emit(
                cx + (Math.random() - 0.5) * 0.3,
                cy + (Math.random() - 0.5) * 0.2,
                cz + (Math.random() - 0.5) * 0.3,
                (Math.random() - 0.5) * 4.5,
                2.5 + Math.random() * 3.0,
                (Math.random() - 0.5) * 4.5,
                k % 2 === 0 ? 0xffd54f : 0xfff59d,
                0.72,
                0.42
              );
            }
            this.smokePool.emit(cx, cy, cz, 0, 1.4, 0, 1.25, 0.95, 0.25, 0.4, 1.35, 0.65, 0.35);
          }
        },
        onFuel: (fx, fy, fz) => {
          webAudio.playFuel();
          webAudio.playNitro();
          this._vibrate([12]);
          this._nitroHapticTimer = 0.28;
          this.ui.showToast('⛽ FULL FUEL + NITRO!', '#00e5ff', 1.2);
          if (fx !== undefined) {
            for (let k = 0; k < 7; k++) {
              this.clodPool.emit(
                fx + (Math.random() - 0.5) * 0.4,
                fy + (Math.random() - 0.5) * 0.3,
                fz + (Math.random() - 0.5) * 0.4,
                (Math.random() - 0.5) * 5.2,
                2.8 + Math.random() * 3.4,
                (Math.random() - 0.5) * 5.2,
                k % 2 === 0 ? 0xff7043 : 0x00e5ff,
                0.85,
                0.48
              );
            }
            this.smokePool.emit(fx, fy, fz, 0, 1.6, 0, 0.2, 1.05, 1.35, 0.55, 1.85, 0.72, 0.42);
          }
        },
        onLowFuel: () => {
          webAudio.playLowFuel();
          this.ui.showToast('⚠ LOW FUEL!', '#ff7043', 1.1);
        },
        onEngineStop: () => {
          webAudio.playEngineStop();
          this.ui.showToast('⛽ ENGINE STOPPED — OUT OF FUEL!', '#ff7043', 1.8);
        },
        onLanding: (impact) => {
          if (impact > 4.2) {
            webAudio.playLanding(impact);
            this._vibrate([35]);
            this.camCtrl.addShake(Math.min(0.45, impact * 0.035), 0.22);
          }
        },
        onStunt: (label, combo) => {
          webAudio.playStunt(combo);
          this.ui.showToast(label, '#ffd54f', 1.25);
        },
        onNeckSnap: (reason, latDir, fwdDir, strength) => {
          this._handleNeckSnap(reason, latDir, fwdDir, strength);
        },
        onOutOfFuel: () => {
          this._finishRun(`Tank ran dry — find Fuel cans every ${Math.round(FUEL_CAN_INTERVAL_METERS)}m!`);
        },
      });

      const biome = getBiomeAtDistance(this.physics.distanceMeters);
      if (biome.id !== this.lastBiomeId) {
        this.lastBiomeId = biome.id;
        this.ui.showToast(`🌍 ${biome.name.toUpperCase()}`, '#4fc3f7', 1.5);
      }
      const tunState = this.terrain.getTunnelState(this.physics.pos.z);
      if (tunState.inside && !this._wasInTunnel) {
        this._wasInTunnel = true;
        this.ui.showToast(`⛰ TUNNEL (${tunState.length} m) · 🔦 LIGHTS ON`, '#ffca28', 1.55);
      } else if (!tunState.inside && this._wasInTunnel) {
        this._wasInTunnel = false;
        this.ui.showToast('☀ OPEN NATURE', '#81c784', 1.25);
      }

      if (this.physics.inWater && !this._wasInWater) {
        this._wasInWater = true;
        this.ui.showToast('🌊 RIVER CROSSING · MUDDY BOG', '#4fc3f7', 1.3);
      } else if (!this.physics.inWater && !this.physics.inMud) {
        this._wasInWater = false;
      }

      this._rainIntensity = this._forcedRain !== null
        ? this._forcedRain
        : (biome.id === 'desert' ? 0 : getRainCycleIntensity(this.totalTime));
      if (this._rainIntensity > 0.35 && !this._wasRaining && !tunState.inside) {
        this._wasRaining = true;
        this.ui.showToast('🌧 RAIN SHOWER · SLICK TRAIL', '#80d8ff', 1.5);
      } else if (this._rainIntensity < 0.12) {
        this._wasRaining = false;
      }

      this.terrain.updateAroundZ(this.physics.pos.z);
      this.terrain.setVehicleContext(this.physics.pos, this.physics.vel, this.totalTime);
      this.terrain.animatePickups(this.totalTime, simDt, this.physics.pos);
      this.terrain.updateDynamicRocks(simDt, this.physics, this.clodPool, biome);
      if (this.terrain.tunnelSystem) {
        this.terrain.tunnelSystem.update(
          this.totalTime,
          this.physics.pos,
          tunState,
          (z) => this.terrain.sampleRoadCenterX(z),
          (x, z) => this.terrain.sampleHeight(x, z)
        );
      }
      this.carModel.syncFromPhysics(this.physics, simDt, tunState.headlightsOn || this._rainIntensity > 0.35);
      this.opponents.update(simDt, this.physics, this.terrain, this.dust, tunState.headlightsOn || this._rainIntensity > 0.35, this.state === STATE.PLAYING, this.clodPool);
      this.terrain.sampleSurfaceNormal(this.physics.pos.x, this.physics.pos.z, this._aoGroundNormal);
      this.carModel.updateContactShadow(this.terrain.sampleHeight(this.physics.pos.x, this.physics.pos.z), this._aoGroundNormal, this.physics.yaw);
      this.camCtrl.update(rawDt, this.physics, this.carModel, this.terrain);
      this.rainSystem.update(rawDt, this.camera.position, this._rainIntensity, tunState.darkness);
      this._emitSkidMarksAndSparks(simDt, stepInput, biome, tunState);
      this.dust.update(simDt);
      this.smokePool.update(simDt, this.camera);
      this.clodPool.update(simDt, this.terrain);

      if (this.state === STATE.PLAYING && this.physics.nitroTimer > 0) {
        this._nitroHapticTimer -= rawDt;
        if (this._nitroHapticTimer <= 0) {
          this._nitroHapticTimer = 0.28;
          this._vibrate([12]);
        }
      } else {
        this._nitroHapticTimer = 0;
      }

      this._applyBiomeAtmosphere(biome, rawDt * 2.4, tunState, this._rainIntensity);
      this.ui.updateHud(rawDt, this.physics, biome, this.runCoins, tunState, {
        terrain: this.terrain,
        opponents: this.opponents.opponents,
      });

      if (this.state === STATE.PLAYING) {
        let gndCount = 0;
        for (let i = 0; i < 4; i++) if (this.physics.wheelGround[i]) gndCount++;
        const spdAbs = Math.abs(this.physics.forwardSpeed);
        const brkIntensity = (stepInput.brake && spdAbs > 2.0) || Math.abs(this.physics.latSpeed) > 2.8
          ? Math.min(1, spdAbs / 18 + Math.abs(this.physics.latSpeed) / 10)
          : 0;
        const tunnelAcoustics = tunState.inside ? Math.max(0.45, tunState.darkness) : tunState.darkness;
        const rainAudio = this._rainIntensity * (1 - tunState.darkness * 0.78);
        const waterAudio = this.physics.inWater ? Math.min(1, 0.35 + this.physics.waterDepth * 1.15) : 0;
        const mudAudio = this.physics.inMud ? 0.85 : 0;
        const gearTelemetry = computeGearAndRpm(
          this.physics.forwardSpeed,
          this.physics.spec.topSpeed,
          stepInput.gas && this.physics.fuelSeconds > 0,
          this.physics.engineStopped || this.physics.isDriverDead
        );
        webAudio.updateEngine(
          Math.min(1, spdAbs / Math.max(10, this.physics.spec.topSpeed)),
          stepInput.gas && this.physics.fuelSeconds > 0,
          Math.min(1, spdAbs / 40),
          gndCount / 4,
          brkIntensity,
          !this.physics.engineStopped && !this.physics.isDriverDead,
          tunnelAcoustics,
          rainAudio,
          waterAudio,
          mudAudio,
          gearTelemetry.rpm
        );
      }

      this._updateSunLight(rawDt);
      this._renderScene(rawDt);
    } else if (this.state === STATE.PAUSED || this.state === STATE.GAME_OVER) {
      // Keep rendering softly (e.g. ragdoll settled inside cockpit/3rd-person & dissipating smoke/clods)
      if (this.state === STATE.GAME_OVER && this.carModel) {
        this.carModel.syncFromPhysics(this.physics, rawDt * 0.4);
        this.smokePool.update(rawDt * 0.5, this.camera);
        this.clodPool.update(rawDt * 0.5, this.terrain);
      }
      this._renderScene(rawDt);
    }

    this._scheduleNextFrame();
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new TinyRide3DApp();
});
