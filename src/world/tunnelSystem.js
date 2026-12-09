import * as THREE from 'three';
import {
  TUNNEL_CEILING_HEIGHT,
  TUNNEL_CURB_WIDTH,
  TUNNEL_HALF_WIDTH,
  TUNNEL_PORTAL_CLEARANCE,
  TUNNEL_VARIANTS,
  getTunnelForCycle,
  getTunnelState,
} from './tunnelSchedule.js';
import { sampleRoadTangentYaw } from './trackCurves.js';

function hash2d(a, b) {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Manages procedural underground tunnels (~every 1000 m, 200-250 m length, 3 variants),
 * concrete/rock interiors, lit side niches, overhead lights, portal cliffs, and tunnel dust.
 */
export class TunnelSystem {
  constructor(scene) {
    this.scene = scene;
    this.ceilingLamps = [];
    this.lampPool = [];
    this.dustPoints = null;
    this.dustMat = null;
    this._dustSeeds = null;

    this._texs = [];
    this._geos = [];
    this._mats = [];

    this._createTextures();
    this._createMaterials();
    this._createSharedGeos();
    this._initLampPoolAndDust();
  }

  _trackTex(t) { this._texs.push(t); return t; }
  _trackGeo(g) { this._geos.push(g); return g; }
  _trackMat(m) { this._mats.push(m); return m; }

  _makeCanvasTex(w, h, drawFn, { srgb = true, repeatX = 1, repeatY = 1 } = {}) {
    if (typeof document === 'undefined' || !document.createElement) {
      const data = new Uint8Array([140, 140, 140, 255]);
      const dt = new THREE.DataTexture(data, 1, 1);
      dt.needsUpdate = true;
      return this._trackTex(dt);
    }
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) drawFn(ctx, w, h);
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatX, repeatY);
    tex.anisotropy = 4;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return this._trackTex(tex);
  }

  _createTextures() {
    // 1. Wet asphalt / brushed concrete roadway texture + bump + specular puddle roughness
    this.roadMap = this._makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#333840';
      ctx.fillRect(0, 0, w, h);

      // Concrete slab panels + dark damp patches
      for (let i = 0; i < 36; i++) {
        const px = hash2d(i, 12.4) * w;
        const py = hash2d(i, 23.1) * h;
        const pr = 26 + hash2d(i, 34.8) * 58;
        const g = ctx.createRadialGradient(px, py, 2, px, py, pr);
        g.addColorStop(0, i % 3 === 0 ? 'rgba(18, 22, 28, 0.45)' : 'rgba(62, 68, 76, 0.25)');
        g.addColorStop(1, 'rgba(51, 56, 64, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
      }

      // Fine aggregate speckle
      for (let i = 0; i < 2200; i++) {
        const x = hash2d(i, 1.9) * w;
        const y = hash2d(i, 2.3) * h;
        ctx.fillStyle = i % 2 === 0 ? 'rgba(20, 23, 28, 0.42)' : 'rgba(95, 102, 112, 0.28)';
        ctx.fillRect(x, y, 2, 2);
      }

      // Concrete expansion seams
      ctx.fillStyle = 'rgba(16, 18, 22, 0.72)';
      for (let y = 0; y < h; y += 128) {
        ctx.fillRect(0, y, w, 3);
      }

      // Twin darker tire wear lanes
      for (const lx of [w * 0.35, w * 0.65]) {
        const g = ctx.createLinearGradient(lx - 42, 0, lx + 42, 0);
        g.addColorStop(0, 'rgba(18, 20, 24, 0)');
        g.addColorStop(0.5, 'rgba(18, 20, 24, 0.36)');
        g.addColorStop(1, 'rgba(18, 20, 24, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(lx - 42, 0, 84, h);
      }

      // Reflective edge lines + amber dashed center line
      ctx.fillStyle = 'rgba(235, 242, 250, 0.88)';
      ctx.fillRect(w * 0.08, 0, 10, h);
      ctx.fillRect(w * 0.92 - 10, 0, 10, h);
      ctx.fillStyle = '#ffca28';
      for (let y = 16; y < h; y += 96) {
        ctx.fillRect(w * 0.5 - 6, y, 12, 52);
      }
    }, { srgb: true });

    this.roadRough = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = 'rgb(205,205,205)';
      ctx.fillRect(0, 0, w, h);
      // Damp puddles have lower roughness (darker green channel) for specular reflections
      for (let i = 0; i < 24; i++) {
        const px = hash2d(i, 41.2) * w;
        const py = hash2d(i, 52.8) * h;
        const pr = 16 + hash2d(i, 61.3) * 32;
        const g = ctx.createRadialGradient(px, py, 2, px, py, pr);
        g.addColorStop(0, 'rgb(65,65,65)');
        g.addColorStop(1, 'rgb(205,205,205)');
        ctx.fillStyle = g;
        ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
      }
    }, { srgb: false });

    this.roadBump = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = 'rgb(128,128,128)';
      ctx.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 64) {
        ctx.fillStyle = 'rgb(70,70,70)';
        ctx.fillRect(0, y, w, 3);
      }
      for (let i = 0; i < 900; i++) {
        const v = Math.floor(110 + hash2d(i, 91.7) * 44);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(hash2d(i, 93.1) * w, hash2d(i, 94.6) * h, 2, 2);
      }
    }, { srgb: false });

    // 2. Three distinct tunnel interior wall textures (concrete vault, granite mine, expressway dado)
    const buildWallTex = (variant) => this._makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = variant === 1 ? '#4a433f' : variant === 2 ? '#5a636e' : '#535861';
      ctx.fillRect(0, 0, w, h);

      // Ribbed stone / concrete courses
      const stepY = variant === 1 ? 48 : 64;
      for (let y = 0; y < h; y += stepY) {
        ctx.fillStyle = 'rgba(18, 20, 24, 0.36)';
        ctx.fillRect(0, y, w, 3);
      }
      for (let x = 0; x < w; x += 64) {
        ctx.fillStyle = 'rgba(22, 25, 30, 0.25)';
        ctx.fillRect(x, 0, 2, h);
      }

      // Damp vertical water seepage streaks & moisture stains
      for (let i = 0; i < 28; i++) {
        const sx = hash2d(i + variant * 40, 11.1) * w;
        const sy = hash2d(i + variant * 40, 12.7) * (h * 0.55);
        const sh = 90 + hash2d(i + variant * 40, 14.3) * 190;
        const sw = 8 + hash2d(i + variant * 40, 15.9) * 18;
        const g = ctx.createLinearGradient(sx, sy, sx, sy + sh);
        g.addColorStop(0, 'rgba(14, 18, 22, 0.55)');
        g.addColorStop(0.7, 'rgba(18, 22, 26, 0.28)');
        g.addColorStop(1, 'rgba(20, 24, 28, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(sx, sy, sw, sh);
      }

      // Fine rock/concrete fracture cracks
      ctx.strokeStyle = 'rgba(14, 15, 18, 0.62)';
      ctx.lineWidth = 2;
      for (let c = 0; c < 14; c++) {
        let cx = hash2d(c + variant * 20, 31.1) * w;
        let cy = hash2d(c + variant * 20, 32.2) * h;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        for (let k = 0; k < 5; k++) {
          cx += (hash2d(c * 7 + k, 33.3) - 0.5) * 42;
          cy += 18 + hash2d(c * 7 + k, 34.4) * 28;
          ctx.lineTo(cx, cy);
        }
        ctx.stroke();
      }

      // Reflective safety dado stripe on lower wall section (UV.x near outer lower arch edges)
      if (variant === 2) {
        ctx.fillStyle = '#d8dee6';
        ctx.fillRect(0, 0, 96, h);
        ctx.fillRect(w - 96, 0, 96, h);
      }
      const stripeCol = variant === 2 ? '#29b6f6' : variant === 1 ? '#ff9800' : '#ffca28';
      ctx.fillStyle = stripeCol;
      ctx.fillRect(62, 0, 14, h);
      ctx.fillRect(w - 76, 0, 14, h);
    }, { srgb: true });

    this.wallMaps = [buildWallTex(0), buildWallTex(1), buildWallTex(2)];

    this.wallBump = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = 'rgb(128,128,128)';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 650; i++) {
        const v = Math.floor(85 + hash2d(i, 77.1) * 90);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(hash2d(i, 78.2) * w, hash2d(i, 79.3) * h, 5, 5);
      }
    }, { srgb: false });

    this.wallRough = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = 'rgb(215,215,215)';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 18; i++) {
        const sx = hash2d(i, 81.1) * w;
        ctx.fillStyle = 'rgba(70,70,70,0.65)';
        ctx.fillRect(sx, 0, 10 + (i % 6) * 3, h);
      }
    }, { srgb: false });

    // 3. Portal chevron & warning signage textures
    this.signTunnelMap = this._makeSignTex('#ffb300', '#14181e', '⚠ TUNNEL AHEAD', 'LIGHTS AUTO · USE HORN [H]');
    this.signExitMap = this._makeSignTex('#2e7d32', '#ffffff', '☀ EXIT AHEAD', 'OPEN NATURE & DAYLIGHT →');
    this.signPortalMap = this._makeSignTex('#1565c0', '#ffffff', 'MOUNTAIN TUNNEL', 'CLEARANCE 6.0m · LIGHTS ON');

    // 4. Soft circular dust mote texture
    this.dustTex = this._makeCanvasTex(64, 64, (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      const g = ctx.createRadialGradient(w * 0.5, h * 0.5, 2, w * 0.5, h * 0.5, w * 0.48);
      g.addColorStop(0, 'rgba(255, 246, 224, 0.95)');
      g.addColorStop(0.5, 'rgba(220, 230, 245, 0.40)');
      g.addColorStop(1, 'rgba(220, 230, 245, 0.0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    }, { srgb: true });
  }

  _makeSignTex(bgHex, textHex, title, sub) {
    return this._makeCanvasTex(512, 192, (ctx, w, h) => {
      ctx.fillStyle = bgHex;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = textHex;
      ctx.lineWidth = 10;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = textHex;
      ctx.font = '900 42px "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(title, w * 0.5, 68);
      ctx.font = '700 24px "Segoe UI", sans-serif';
      ctx.fillText(sub, w * 0.5, 132);
    }, { srgb: true });
  }

  _createMaterials() {
    this.wallMats = TUNNEL_VARIANTS.map((v, idx) => this._trackMat(new THREE.MeshStandardMaterial({
      map: this.wallMaps[idx],
      bumpMap: this.wallBump,
      bumpScale: idx === 1 ? 0.14 : 0.06,
      roughnessMap: this.wallRough,
      roughness: idx === 2 ? 0.72 : 0.88,
      metalness: 0.08,
      color: v.wallTint,
    })));

    this.curbMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#6e7680',
      roughness: 0.85,
      metalness: 0.05,
    }));

    this.mountainRockMat = this._trackMat(new THREE.MeshStandardMaterial({
      map: this.wallMaps[1],
      bumpMap: this.wallBump,
      bumpScale: 0.16,
      color: '#6b6f75',
      roughness: 0.94,
      metalness: 0.04,
    }));

    this.portalConcreteMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#5a636e',
      bumpMap: this.wallBump,
      bumpScale: 0.04,
      roughness: 0.86,
      metalness: 0.08,
    }));

    this.lampHousingMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#263238',
      roughness: 0.45,
      metalness: 0.7,
    }));

    this.lampBulbMats = TUNNEL_VARIANTS.map((v) => this._trackMat(new THREE.MeshStandardMaterial({
      color: v.lampColor,
      emissive: v.lampColor,
      emissiveIntensity: 2.35,
      roughness: 0.2,
    })));

    this.nicheBulbMats = TUNNEL_VARIANTS.map((v) => this._trackMat(new THREE.MeshStandardMaterial({
      color: v.nicheColor,
      emissive: v.nicheColor,
      emissiveIntensity: 2.2,
      roughness: 0.25,
    })));

    this.signTunnelMat = this._trackMat(new THREE.MeshStandardMaterial({
      map: this.signTunnelMap,
      emissiveMap: this.signTunnelMap,
      emissive: '#ffffff',
      emissiveIntensity: 0.55,
      roughness: 0.35,
    }));

    this.signExitMat = this._trackMat(new THREE.MeshStandardMaterial({
      map: this.signExitMap,
      emissiveMap: this.signExitMap,
      emissive: '#ffffff',
      emissiveIntensity: 0.65,
      roughness: 0.3,
    }));

    this.signPortalMat = this._trackMat(new THREE.MeshStandardMaterial({
      map: this.signPortalMap,
      emissiveMap: this.signPortalMap,
      emissive: '#ffffff',
      emissiveIntensity: 0.55,
      roughness: 0.35,
    }));

    this.hazardBeamMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#ffb300',
      emissive: '#ff8f00',
      emissiveIntensity: 0.45,
      roughness: 0.4,
    }));

    this.chevronMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#ffca28',
      emissive: '#ff9800',
      emissiveIntensity: 1.35,
      roughness: 0.3,
    }));
  }

  _createSharedGeos() {
    this.sharedGeos = {
      lampHousing: this._trackGeo(new THREE.BoxGeometry(1.7, 0.16, 0.42)),
      lampTube: this._trackGeo(new THREE.BoxGeometry(1.45, 0.10, 0.26)),
      nicheFrame: this._trackGeo(new THREE.BoxGeometry(0.32, 2.2, 2.6)),
      nicheBack: this._trackGeo(new THREE.BoxGeometry(0.14, 1.85, 2.1)),
      nicheStrip: this._trackGeo(new THREE.BoxGeometry(0.12, 0.18, 1.8)),
      signBoard: this._trackGeo(new THREE.BoxGeometry(3.8, 1.45, 0.16)),
      signPole: this._trackGeo(new THREE.CylinderGeometry(0.09, 0.11, 3.2, 8)),
      portalHeader: this._trackGeo(new THREE.BoxGeometry(TUNNEL_HALF_WIDTH * 2.55, 2.0, 2.8)),
      portalPillar: this._trackGeo(new THREE.BoxGeometry(2.2, TUNNEL_CEILING_HEIGHT + 1.8, 2.8)),
      portalSignFace: this._trackGeo(new THREE.PlaneGeometry(5.6, 1.45)),
      hazardStrip: this._trackGeo(new THREE.BoxGeometry(TUNNEL_HALF_WIDTH * 2.02, 0.32, 0.42)),
      chevronPost: this._trackGeo(new THREE.CylinderGeometry(0.12, 0.14, 1.35, 8)),
      chevronCap: this._trackGeo(new THREE.BoxGeometry(0.28, 0.36, 0.12)),
      cliffRock: this._trackGeo(new THREE.DodecahedronGeometry(3.8, 1)),
    };
  }

  _initLampPoolAndDust() {
    // 3 pooled dynamic ceiling PointLights follow the car cleanly with high FPS
    for (let i = 0; i < 3; i++) {
      const pl = new THREE.PointLight('#ffcb77', 0, 34, 1.45);
      pl.castShadow = false;
      pl.visible = false;
      this.lampPool.push(pl);
      if (this.scene) this.scene.add(pl);
    }

    // 130 subtle floating tunnel dust motes illuminated inside beams & ceiling pools
    const count = 130;
    const posArr = new Float32Array(count * 3);
    this._dustSeeds = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      this._dustSeeds[i * 3 + 0] = (hash2d(i, 5.1) - 0.5) * 14.0;
      this._dustSeeds[i * 3 + 1] = 0.35 + hash2d(i, 6.2) * 5.8;
      this._dustSeeds[i * 3 + 2] = -10 + hash2d(i, 7.3) * 38.0;
      posArr[i * 3 + 0] = this._dustSeeds[i * 3 + 0];
      posArr[i * 3 + 1] = this._dustSeeds[i * 3 + 1];
      posArr[i * 3 + 2] = this._dustSeeds[i * 3 + 2];
    }
    const dustGeo = this._trackGeo(new THREE.BufferGeometry());
    dustGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    this.dustMat = this._trackMat(new THREE.PointsMaterial({
      map: this.dustTex,
      color: '#e8dcc8',
      size: 0.11,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    this.dustPoints = new THREE.Points(dustGeo, this.dustMat);
    this.dustPoints.frustumCulled = false;
    this.dustPoints.visible = false;
    if (this.scene) this.scene.add(this.dustPoints);
  }

  /**
   * Builds interior tunnel bore, exterior mountain overburden, ceiling lamps, wall niches,
   * chevron reflectors, and portal facades for any tunnel overlapping [chunkStartZ, chunkEndZ].
   */
  buildForChunk(group, chunkStartZ, chunkEndZ, chunkIdx, seed, sampleRoadCenterX, sampleHeight, biome, obstacles, overheads) {
    const startCycle = Math.max(1, Math.floor((chunkStartZ - 35) / 1000));
    const endCycle = Math.max(1, Math.ceil((chunkEndZ + 35) / 1000));

    for (let cycle = startCycle; cycle <= endCycle; cycle++) {
      const t = getTunnelForCycle(cycle, seed);
      if (!t) continue;

      // Approach warning sign ~28 m before tunnel portal
      const warnZ = t.startZ - 26;
      if (warnZ >= chunkStartZ && warnZ < chunkEndZ) {
        this._buildWarningSign(group, warnZ, seed, sampleRoadCenterX, sampleHeight, this.signTunnelMat);
      }

      // Main extruded tunnel bore within chunk span
      const segStart = Math.max(chunkStartZ, t.startZ);
      const segEnd = Math.min(chunkEndZ, t.endZ);
      if (segEnd > segStart + 0.5) {
        this._buildTunnelTube(group, segStart, segEnd, chunkIdx, t, sampleRoadCenterX, sampleHeight);
        this._populateTunnelInteriorDetails(group, segStart, segEnd, chunkIdx, t, seed, sampleRoadCenterX, sampleHeight);
      }

      // Entrance Portal & Mountain Cliff Facade
      if (t.startZ >= chunkStartZ && t.startZ < chunkEndZ) {
        this._buildPortal(group, t.startZ, false, chunkIdx, t, seed, sampleRoadCenterX, sampleHeight, biome, obstacles, overheads);
      }

      // Exit Portal & Mountain Cliff Facade + Interior Exit Sign
      if (t.endZ >= chunkStartZ && t.endZ < chunkEndZ) {
        this._buildPortal(group, t.endZ, true, chunkIdx, t, seed, sampleRoadCenterX, sampleHeight, biome, obstacles, overheads);
      }
      const exitWarnZ = t.endZ - 28;
      if (exitWarnZ >= Math.max(chunkStartZ, t.startZ + 6) && exitWarnZ < Math.min(chunkEndZ, t.endZ)) {
        this._buildInteriorBanner(group, exitWarnZ, seed, sampleRoadCenterX, sampleHeight, this.signExitMat);
      }
    }
  }

  _buildWarningSign(group, z, seed, sampleRoadCenterX, sampleHeight, mat) {
    const yaw = sampleRoadTangentYaw(z, seed);
    const x = sampleRoadCenterX(z) + Math.cos(yaw) * (TUNNEL_HALF_WIDTH + 1.6);
    const y = sampleHeight(x, z);
    const sg = new THREE.Group();
    const p1 = new THREE.Mesh(this.sharedGeos.signPole, this.lampHousingMat);
    p1.position.set(0, 1.55, 0);
    const board = new THREE.Mesh(this.sharedGeos.signBoard, mat);
    board.position.set(0, 3.05, 0);
    sg.add(p1, board);
    sg.position.set(x, y, z);
    sg.rotation.y = yaw + Math.PI - 0.18;
    group.add(sg);
  }

  _buildInteriorBanner(group, z, seed, sampleRoadCenterX, sampleHeight, mat) {
    const yaw = sampleRoadTangentYaw(z, seed);
    const cx = sampleRoadCenterX(z);
    const y = sampleHeight(cx, z);
    const board = new THREE.Mesh(this.sharedGeos.signBoard, mat);
    board.position.set(cx, y + TUNNEL_CEILING_HEIGHT - 1.35, z);
    board.rotation.y = yaw + Math.PI;
    group.add(board);
  }

  _buildTunnelTube(group, segStart, segEnd, chunkIdx, t, sampleRoadCenterX, sampleHeight) {
    const len = segEnd - segStart;
    const stepsZ = Math.max(4, Math.ceil(len / 3.0));
    const hw = TUNNEL_HALF_WIDTH;
    const cw = TUNNEL_CURB_WIDTH;
    const ch = TUNNEL_CEILING_HEIGHT;

    // Cross-section from -X side (right in +Z forward view) over ceiling crown to +X side (left).
    // Ordering yields inward normals pointing into the bore with CCW (a, b, c) triangles!
    const prof = [
      [-cw, 0.0, 0.00],
      [-cw - 0.16, 0.42, 0.06],
      [-hw, 0.44, 0.11],
      [-hw - 0.25, 2.35, 0.22],
      [-hw * 0.88, 4.15, 0.34],
      [-hw * 0.56, 5.65, 0.43],
      [0.0, ch, 0.50],
      [hw * 0.56, 5.65, 0.57],
      [hw * 0.88, 4.15, 0.66],
      [hw + 0.25, 2.35, 0.78],
      [hw, 0.44, 0.89],
      [cw + 0.16, 0.42, 0.94],
      [cw, 0.0, 1.00],
    ];

    const positions = [];
    const uvs = [];
    const indices = [];
    const cols = prof.length;

    for (let iz = 0; iz <= stepsZ; iz++) {
      const z = segStart + (iz / stepsZ) * len;
      const cx = sampleRoadCenterX(z);
      const cy = sampleHeight(cx, z);
      for (let ip = 0; ip < cols; ip++) {
        let [lx, ly, u] = prof[ip];
        // Variant 1 (granite mine) adds organic rock wall irregularity
        if (t.variant === 1 && ip >= 3 && ip <= 9) {
          const jitter = (hash2d(Math.round(z * 0.5) + ip * 13, t.cycleIdx * 9.1) - 0.5) * 0.32;
          lx += Math.sign(lx) * jitter * 0.55;
          ly += jitter * 0.45;
        }
        positions.push(cx + lx, cy + ly, z);
        uvs.push(u, (z - t.startZ) * 0.11);
      }
    }

    for (let iz = 0; iz < stepsZ; iz++) {
      for (let ip = 0; ip < cols - 1; ip++) {
        const a = iz * cols + ip;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        indices.push(a, b, c, b, d, c);
      }
    }

    const tubeGeo = new THREE.BufferGeometry();
    tubeGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    tubeGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    tubeGeo.setIndex(indices);
    tubeGeo.computeVertexNormals();

    const wallMat = this.wallMats[t.variant] || this.wallMats[0];
    const tubeMesh = new THREE.Mesh(tubeGeo, wallMat);
    tubeMesh.userData.chunkOwnedGeo = true;
    tubeMesh.receiveShadow = true;
    group.add(tubeMesh);

    // Exterior opaque mountain ridge casing over the tunnel tube so outside cameras/hills never show holes
    const ridgeSteps = Math.max(3, Math.ceil(len / 8.0));
    const rProf = [
      [-28.0, -2.5],
      [-18.5, 2.8],
      [-9.8, 8.2],
      [0.0, 13.0],
      [9.8, 8.2],
      [18.5, 2.8],
      [28.0, -2.5],
    ];
    const rPos = [];
    const rUv = [];
    const rIdx = [];
    const rCols = rProf.length;
    for (let iz = 0; iz <= ridgeSteps; iz++) {
      const z = segStart + (iz / ridgeSteps) * len;
      const cx = sampleRoadCenterX(z);
      const cy = sampleHeight(cx, z);
      for (let ip = 0; ip < rCols; ip++) {
        const [lx, ly] = rProf[ip];
        const peakVar = hash2d(iz + chunkIdx * 17 + ip * 5, t.cycleIdx * 4.3) * 1.4;
        rPos.push(cx + lx, cy + ly + (ip === 3 ? peakVar : peakVar * 0.5), z);
        rUv.push(ip / (rCols - 1), z * 0.06);
      }
    }
    for (let iz = 0; iz < ridgeSteps; iz++) {
      for (let ip = 0; ip < rCols - 1; ip++) {
        const a = iz * rCols + ip;
        const b = a + 1;
        const c = a + rCols;
        const d = c + 1;
        // Outward up-facing ridge triangles
        rIdx.push(a, c, b, b, c, d);
      }
    }
    const ridgeGeo = new THREE.BufferGeometry();
    ridgeGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
    ridgeGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
    ridgeGeo.setIndex(rIdx);
    ridgeGeo.computeVertexNormals();
    const ridgeMesh = new THREE.Mesh(ridgeGeo, this.mountainRockMat);
    ridgeMesh.userData.chunkOwnedGeo = true;
    ridgeMesh.castShadow = true;
    ridgeMesh.receiveShadow = true;
    group.add(ridgeMesh);
  }

  _populateTunnelInteriorDetails(group, segStart, segEnd, chunkIdx, t, seed, sampleRoadCenterX, sampleHeight) {
    const lampSpacing = 18.0;
    const firstLampK = Math.ceil((segStart - t.startZ + 6) / lampSpacing);
    const bulbMat = this.lampBulbMats[t.variant] || this.lampBulbMats[0];
    const nicheBulbMat = this.nicheBulbMats[t.variant] || this.nicheBulbMats[0];

    for (let k = firstLampK; ; k++) {
      const lz = t.startZ + k * lampSpacing;
      if (lz >= segEnd || lz > t.endZ - 5) break;
      const cx = sampleRoadCenterX(lz);
      const cy = sampleHeight(cx, lz);
      const yaw = sampleRoadTangentYaw(lz, seed);
      const housing = new THREE.Mesh(this.sharedGeos.lampHousing, this.lampHousingMat);
      housing.position.set(cx, cy + TUNNEL_CEILING_HEIGHT - 0.14, lz);
      housing.rotation.y = yaw;
      const tube = new THREE.Mesh(this.sharedGeos.lampTube, bulbMat);
      tube.position.set(cx, cy + TUNNEL_CEILING_HEIGHT - 0.23, lz);
      tube.rotation.y = yaw;
      group.add(housing, tube);

      this.ceilingLamps.push({
        chunkIdx,
        x: cx,
        y: cy + TUNNEL_CEILING_HEIGHT - 0.7,
        z: lz,
        colorHex: TUNNEL_VARIANTS[t.variant].lampColor,
        intensity: TUNNEL_VARIANTS[t.variant].lightIntensity,
      });
    }

    // Lit side-wall refuge / emergency niches every 44 m on alternating walls
    const nicheSpacing = 44.0;
    const firstNiche = Math.ceil((segStart - t.startZ + 14) / nicheSpacing);
    for (let n = firstNiche; ; n++) {
      const nz = t.startZ + n * nicheSpacing;
      if (nz >= segEnd || nz > t.endZ - 14) break;
      const side = n % 2 === 0 ? 1 : -1;
      const cx = sampleRoadCenterX(nz);
      const cy = sampleHeight(cx, nz);
      const yaw = sampleRoadTangentYaw(nz, seed);
      const wallX = cx + side * (TUNNEL_HALF_WIDTH - 0.08);
      const frame = new THREE.Mesh(this.sharedGeos.nicheFrame, this.portalConcreteMat);
      frame.position.set(wallX, cy + 1.55, nz);
      frame.rotation.y = yaw;
      const back = new THREE.Mesh(this.sharedGeos.nicheBack, this.lampHousingMat);
      back.position.set(wallX - side * 0.10, cy + 1.55, nz);
      back.rotation.y = yaw;
      const strip = new THREE.Mesh(this.sharedGeos.nicheStrip, nicheBulbMat);
      strip.position.set(wallX - side * 0.17, cy + 2.25, nz);
      strip.rotation.y = yaw;
      group.add(frame, back, strip);
    }

    // Chevron guide reflector bollards along curbs every 24 m
    const chevSpacing = 24.0;
    const firstChev = Math.ceil((segStart - t.startZ + 8) / chevSpacing);
    for (let m = firstChev; ; m++) {
      const cz = t.startZ + m * chevSpacing;
      if (cz >= segEnd || cz > t.endZ - 6) break;
      const cx = sampleRoadCenterX(cz);
      const cy = sampleHeight(cx, cz);
      const yaw = sampleRoadTangentYaw(cz, seed);
      for (const side of [-1, 1]) {
        const px = cx + side * (TUNNEL_CURB_WIDTH + 0.18);
        const post = new THREE.Mesh(this.sharedGeos.chevronPost, this.lampHousingMat);
        post.position.set(px, cy + 0.92, cz);
        const cap = new THREE.Mesh(this.sharedGeos.chevronCap, this.chevronMat);
        cap.position.set(px, cy + 1.38, cz);
        cap.rotation.y = yaw;
        group.add(post, cap);
      }
    }
  }

  _buildPortal(group, pz, isExit, chunkIdx, t, seed, sampleRoadCenterX, sampleHeight, biome, obstacles, overheads) {
    const cx = sampleRoadCenterX(pz);
    const cy = sampleHeight(cx, pz);
    const yaw = sampleRoadTangentYaw(pz, seed) * 0.65;
    const portal = new THREE.Group();
    portal.position.set(cx, cy, pz);
    portal.rotation.y = yaw;

    const pL = new THREE.Mesh(this.sharedGeos.portalPillar, this.portalConcreteMat);
    pL.position.set(TUNNEL_HALF_WIDTH + 0.75, (TUNNEL_CEILING_HEIGHT + 1.8) * 0.5 - 0.5, 0);
    const pR = new THREE.Mesh(this.sharedGeos.portalPillar, this.portalConcreteMat);
    pR.position.set(-TUNNEL_HALF_WIDTH - 0.75, (TUNNEL_CEILING_HEIGHT + 1.8) * 0.5 - 0.5, 0);

    const header = new THREE.Mesh(this.sharedGeos.portalHeader, this.portalConcreteMat);
    header.position.set(0, TUNNEL_PORTAL_CLEARANCE + 1.0, 0);

    const haz = new THREE.Mesh(this.sharedGeos.hazardStrip, this.hazardBeamMat);
    haz.position.set(0, TUNNEL_PORTAL_CLEARANCE + 0.08, isExit ? 1.42 : -1.42);

    const signFace = new THREE.Mesh(
      this.sharedGeos.portalSignFace,
      isExit ? this.signExitMat : this.signPortalMat
    );
    signFace.position.set(0, TUNNEL_PORTAL_CLEARANCE + 1.05, isExit ? 1.44 : -1.44);
    signFace.rotation.y = isExit ? 0 : Math.PI;

    // Towering mountain cliff boulders flanking and crowning the portal mouth
    for (let i = 0; i < 8; i++) {
      const side = i < 4 ? 1 : -1;
      const tier = i % 4;
      const rx = side * (TUNNEL_HALF_WIDTH + 2.4 + tier * 2.8);
      const ry = 2.2 + (3 - tier) * 2.1;
      const rock = new THREE.Mesh(this.sharedGeos.cliffRock, this.mountainRockMat);
      rock.position.set(rx, ry, (isExit ? -1.0 : 1.0) + (tier % 2) * 1.4);
      rock.scale.set(1.1 + tier * 0.25, 1.35 + (3 - tier) * 0.2, 1.25);
      rock.rotation.set(tier * 0.4, i * 0.8, 0.2);
      portal.add(rock);
    }
    for (let c = -1; c <= 1; c++) {
      const capRock = new THREE.Mesh(this.sharedGeos.cliffRock, this.mountainRockMat);
      capRock.position.set(c * 3.8, TUNNEL_PORTAL_CLEARANCE + 4.4 - Math.abs(c) * 0.7, isExit ? -2.2 : 2.2);
      capRock.scale.set(1.35, 0.95, 1.4);
      capRock.rotation.set(c * 0.3, c * 0.9, 0.15);
      portal.add(capRock);
    }

    portal.add(pL, pR, header, haz, signFace);
    portal.traverse((c) => {
      if (c.isMesh) {
        c.castShadow = true;
        c.receiveShadow = true;
      }
    });
    group.add(portal);

    // Physical colliders for portal piers and upper clearance beam
    overheads.push({
      chunkIdx,
      minX: cx - TUNNEL_HALF_WIDTH - 0.8,
      maxX: cx + TUNNEL_HALF_WIDTH + 0.8,
      minY: cy + TUNNEL_PORTAL_CLEARANCE,
      maxY: cy + TUNNEL_PORTAL_CLEARANCE + 2.2,
      minZ: pz - 1.4,
      maxZ: pz + 1.4,
    });
    obstacles.push(
      {
        chunkIdx, kind: 'box',
        x: cx + TUNNEL_HALF_WIDTH + 0.75, z: pz,
        radius: 1.1, halfW: 1.05, halfD: 1.35,
        minY: cy - 1.0, maxY: cy + TUNNEL_CEILING_HEIGHT + 1.5,
        noDeath: true,
        tag: 'TUNNEL PORTAL WALL',
      },
      {
        chunkIdx, kind: 'box',
        x: cx - TUNNEL_HALF_WIDTH - 0.75, z: pz,
        radius: 1.1, halfW: 1.05, halfD: 1.35,
        minY: cy - 1.0, maxY: cy + TUNNEL_CEILING_HEIGHT + 1.5,
        noDeath: true,
        tag: 'TUNNEL PORTAL WALL',
      }
    );
  }

  cleanupBeforeChunk(minChunkIdx) {
    this.ceilingLamps = this.ceilingLamps.filter((l) => l.chunkIdx >= minChunkIdx);
  }

  clear() {
    this.ceilingLamps = [];
    for (const pl of this.lampPool) {
      pl.visible = false;
      pl.intensity = 0;
    }
    if (this.dustPoints) this.dustPoints.visible = false;
  }

  /**
   * Positions the 3 pooled PointLights onto nearest overhead lamps and animates in-tunnel dust motes.
   */
  update(timeSec, playerPos, state, sampleRoadCenterX, sampleHeight) {
    const showLamps = state.darkness > 0.02 || state.nearPortal;
    if (!showLamps || this.ceilingLamps.length === 0) {
      for (const pl of this.lampPool) {
        pl.visible = false;
        pl.intensity = 0;
      }
    } else {
      const pz = playerPos.z;
      const nearby = [];
      for (let i = 0; i < this.ceilingLamps.length; i++) {
        const l = this.ceilingLamps[i];
        const dz = l.z - pz;
        if (dz >= -14 && dz <= 48) {
          nearby.push({ lamp: l, score: Math.abs(dz - 9) });
        }
      }
      nearby.sort((a, b) => a.score - b.score);
      const lampGain = state.inside ? 1.0 : Math.max(0.25, state.darkness);

      for (let i = 0; i < this.lampPool.length; i++) {
        const pl = this.lampPool[i];
        if (i < nearby.length) {
          const l = nearby[i].lamp;
          pl.visible = true;
          pl.position.set(l.x, l.y, l.z);
          pl.color.set(l.colorHex);
          pl.intensity = l.intensity * lampGain * (1.2 + state.darkness * 1.4);
        } else {
          pl.visible = false;
          pl.intensity = 0;
        }
      }
    }

    if (this.dustPoints && this.dustMat && this._dustSeeds) {
      if (state.darkness > 0.04) {
        this.dustPoints.visible = true;
        this.dustMat.opacity = Math.min(0.28, state.darkness * 0.30);
        const pos = this.dustPoints.geometry.attributes.position;
        const arr = pos.array;
        const pz = playerPos.z;
        const count = arr.length / 3;
        for (let i = 0; i < count; i++) {
          const sx = this._dustSeeds[i * 3 + 0];
          const sy = this._dustSeeds[i * 3 + 1];
          const sz = this._dustSeeds[i * 3 + 2];
          const wz = pz - 10 + ((((sz - pz + 10) % 38) + 38) % 38);
          const cx = sampleRoadCenterX ? sampleRoadCenterX(wz) : playerPos.x;
          const cy = sampleHeight ? sampleHeight(cx, wz) : playerPos.y;
          arr[i * 3 + 0] = cx + sx + Math.sin(timeSec * 0.9 + i) * 0.42;
          arr[i * 3 + 1] = cy + sy + Math.cos(timeSec * 1.2 + i * 0.7) * 0.22;
          arr[i * 3 + 2] = wz;
        }
        pos.needsUpdate = true;
      } else {
        this.dustPoints.visible = false;
      }
    }
  }

  getStateAtZ(z, seed) {
    return getTunnelState(z, seed);
  }

  dispose() {
    for (const pl of this.lampPool) {
      if (pl.parent) pl.parent.remove(pl);
    }
    if (this.dustPoints?.parent) this.dustPoints.parent.remove(this.dustPoints);
    for (const g of this._geos) g.dispose();
    for (const m of this._mats) m.dispose();
    for (const t of this._texs) t.dispose();
  }
}
