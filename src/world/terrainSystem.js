import * as THREE from 'three';
import { CHUNK_LENGTH_METERS, FUEL_CAN_INTERVAL_METERS, getBiomeAtDistance } from '../config/catalog.js';
import { TunnelSystem } from './tunnelSystem.js';
import { TUNNEL_CURB_WIDTH, getTunnelAtZ, getTunnelState } from './tunnelSchedule.js';
import {
  sampleRoadCenterX as evalRoadCenterX,
  sampleRoadTangentYaw as evalRoadTangentYaw,
  getWaterCrossingAtZ,
  evaluateWaterAndMud,
} from './trackCurves.js';

const ROAD_HALF_WIDTH = 8.4;
const SHOULDER_HALF_WIDTH = 31.0;

const GRASS_PER_CHUNK = 360;
const ROCK_PER_CHUNK = 48;
const ROAD_BUMPS_PER_CHUNK = 10;
const BOULDER_PER_CHUNK = 1; // Kept at 1 (hidden) to satisfy InstancedMesh count >= 1 without roadside boulders
const LOOSE_PER_CHUNK = 14;
const LOOSE_ROCK_POOL = 96;
const SHRUB_PER_CHUNK = 56;
const PINE_PER_CHUNK = 48;
const BROAD_PER_CHUNK = 64;
const PALM_PER_CHUNK = 24;

function hash2d(a, b) {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Lightweight static BufferGeometry merger preserving position, normal, and uv attributes.
 */
function mergeStaticGeos(geos) {
  let totalVerts = 0;
  const nonIndexed = geos.map((g) => (g.index ? g.toNonIndexed() : g.clone()));
  for (const g of nonIndexed) {
    totalVerts += g.attributes.position.count;
  }

  const posArr = new Float32Array(totalVerts * 3);
  const normArr = new Float32Array(totalVerts * 3);
  const uvArr = new Float32Array(totalVerts * 2);
  let offset = 0;

  for (const g of nonIndexed) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const count = g.attributes.position.count;
    posArr.set(g.attributes.position.array, offset * 3);
    normArr.set(g.attributes.normal.array, offset * 3);
    if (g.attributes.uv) {
      uvArr.set(g.attributes.uv.array, offset * 2);
    }
    offset += count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  return out;
}

export class TerrainSystem {
  constructor(scene) {
    this.scene = scene;
    this.chunks = new Map();
    this.pickups = [];
    this.overheads = [];
    this.obstacles = [];
    this.wheelBumps = [];
    this.shrubSpots = [];
    this.currentChunkIdx = 0;
    this.currentBiomeId = 'valley_01';
    this.seed = Math.random() * 1000;
    this.nextFuelZ = FUEL_CAN_INTERVAL_METERS;

    this.uTime = { value: 0 };
    this.uRain = { value: 0 };
    this.uCarPos = { value: new THREE.Vector3(0, -999, 0) };
    this.uCarVel = { value: new THREE.Vector3(0, 0, 0) };
    this._texs = [];
    this._geos = [];
    this._mats = [];

    this._proceduralTexs = this._createProceduralTextures();
    this._sharedMats = this._createMaterials();
    this._sharedGeos = this._createSharedGeos();
    this.tunnelSystem = new TunnelSystem(this.scene);
    this._biomeTerrainMats = this._createBiomeTerrainMaterials();
    this._foliagePool = [];
    this._mountainMaterials = [];
    this.skyDome = this._createSkyDome();
    this.mountainsGroup = this._createHorizonMountains();
    this.cloudsGroup = this._createSkyClouds();
    this._initLooseRockPool();
    if (this.scene && this.skyDome) {
      this.scene.add(this.skyDome.mesh);
    }
    if (this.scene && this.mountainsGroup) {
      this.scene.add(this.mountainsGroup);
    }
    if (this.scene && this.cloudsGroup) {
      this.scene.add(this.cloudsGroup);
    }

    // Scratch objects for instanced matrix/color assignment
    this._dummy = new THREE.Object3D();
    this._tmpColor = new THREE.Color();
    this._skyTargetTop = new THREE.Color();
    this._skyTargetMid = new THREE.Color();
    this._skyTargetHorizon = new THREE.Color();
    this._skyTargetSun = new THREE.Color();
  }

  _trackTex(t) { this._texs.push(t); return t; }
  _trackGeo(g) { this._geos.push(g); return g; }
  _trackMat(m) { this._mats.push(m); return m; }

  _makeCanvasTex(w, h, drawFn, { srgb = true, repeatX = 1, repeatY = 1 } = {}) {
    if (typeof document === 'undefined' || !document.createElement) {
      const data = new Uint8Array([190, 190, 190, 255]);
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

  _createProceduralTextures() {
    // 1. High-Res 512px Loamy Jungle Dirt, Damp Wheel Ruts & Fine Gravel Grit
    const dirtMap = this._makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#7d5738';
      ctx.fillRect(0, 0, w, h);

      // Soft organic clay & sandy mineral patches
      for (let i = 0; i < 48; i++) {
        const px = hash2d(i, 301) * w;
        const py = hash2d(i, 302) * h;
        const pr = 22 + hash2d(i, 303) * 52;
        const g = ctx.createRadialGradient(px, py, 2, px, py, pr);
        g.addColorStop(0, i % 2 === 0 ? 'rgba(156, 114, 74, 0.34)' : 'rgba(84, 56, 35, 0.32)');
        g.addColorStop(1, 'rgba(125, 87, 56, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
      }

      // Deep compacted & damp tire-rut channels at lanes u~0.34 and u~0.66
      for (const laneX of [w * 0.34, w * 0.66]) {
        const g = ctx.createLinearGradient(laneX - 62, 0, laneX + 62, 0);
        g.addColorStop(0, 'rgba(54, 34, 20, 0)');
        g.addColorStop(0.32, 'rgba(64, 41, 24, 0.45)');
        g.addColorStop(0.5, 'rgba(48, 30, 17, 0.72)');
        g.addColorStop(0.68, 'rgba(64, 41, 24, 0.45)');
        g.addColorStop(1, 'rgba(54, 34, 20, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(laneX - 62, 0, 124, h);
      }

      // Longitudinal tire-tread soil drag streaks & fine gravel grit
      for (let i = 0; i < 1650; i++) {
        const x = hash2d(i, 1) * w;
        const y = hash2d(i, 2) * h;
        const s = 1 + hash2d(i, 3) * 3.6;
        ctx.fillStyle = i % 3 === 0 ? 'rgba(168, 128, 88, 0.34)' : 'rgba(50, 32, 19, 0.38)';
        ctx.fillRect(x, y, s, s * (1.4 + hash2d(i, 4) * 4.2));
      }
      for (let i = 0; i < 560; i++) {
        const x = hash2d(i, 7) * w;
        const y = hash2d(i, 8) * h;
        const r = 1 + hash2d(i, 9) * 2.6;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = i % 3 === 0 ? 'rgba(192, 168, 138, 0.48)' : i % 3 === 1 ? 'rgba(124, 108, 92, 0.48)' : 'rgba(46, 34, 24, 0.56)';
        ctx.fill();
      }
    }, { srgb: true });

    const dirtBump = this._makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#848484';
      ctx.fillRect(0, 0, w, h);
      for (const laneX of [w * 0.34, w * 0.66]) {
        const g = ctx.createLinearGradient(laneX - 54, 0, laneX + 54, 0);
        g.addColorStop(0, 'rgba(72,72,72,0)');
        g.addColorStop(0.5, 'rgba(44,44,44,0.78)');
        g.addColorStop(1, 'rgba(72,72,72,0)');
        ctx.fillStyle = g;
        ctx.fillRect(laneX - 54, 0, 108, h);
      }
      for (let i = 0; i < 1650; i++) {
        const v = Math.floor(92 + hash2d(i, 12) * 148);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(hash2d(i, 10) * w, hash2d(i, 11) * h, 2 + hash2d(i, 13) * 3, 2 + hash2d(i, 17) * 3);
      }
    }, { srgb: false });

    const dirtRough = this._makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#e6e6e6';
      ctx.fillRect(0, 0, w, h);
      // Damp tire ruts catch subtle warm specular sheen while outer clay stays matte
      for (const laneX of [w * 0.34, w * 0.66]) {
        const g = ctx.createLinearGradient(laneX - 52, 0, laneX + 52, 0);
        g.addColorStop(0, 'rgba(120,120,120,0)');
        g.addColorStop(0.5, 'rgba(98,98,98,0.86)');
        g.addColorStop(1, 'rgba(120,120,120,0)');
        ctx.fillStyle = g;
        ctx.fillRect(laneX - 52, 0, 104, h);
      }
      for (let i = 0; i < 750; i++) {
        const v = Math.floor(175 + hash2d(i, 16) * 75);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(hash2d(i, 14) * w, hash2d(i, 15) * h, 4, 4);
      }
    }, { srgb: false });

    // 2. High-Res 512px Lush Rainforest Moss, Grass & Organic Soil Underbrush
    const grassMap = this._makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#316e2d';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 28; i++) {
        const px = hash2d(i, 310) * w;
        const py = hash2d(i, 311) * h;
        const pr = 28 + hash2d(i, 312) * 58;
        const g = ctx.createRadialGradient(px, py, 4, px, py, pr);
        g.addColorStop(0, i % 2 === 0 ? 'rgba(34, 88, 30, 0.42)' : 'rgba(74, 120, 44, 0.36)');
        g.addColorStop(1, 'rgba(49, 110, 45, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
      }
      for (let i = 0; i < 2200; i++) {
        const x = hash2d(i, 21) * w;
        const y = hash2d(i, 22) * h;
        const choice = i % 4;
        ctx.fillStyle = choice === 0 ? 'rgba(68, 138, 52, 0.44)'
          : choice === 1 ? 'rgba(26, 72, 26, 0.48)'
          : choice === 2 ? 'rgba(92, 126, 48, 0.34)'
          : 'rgba(84, 64, 40, 0.30)';
        ctx.fillRect(x, y, 2 + hash2d(i, 23) * 4.5, 2 + hash2d(i, 24) * 7);
      }
      for (let i = 0; i < 42; i++) {
        const fx = hash2d(i, 91) * w;
        const fy = hash2d(i, 92) * h;
        ctx.beginPath();
        ctx.arc(fx, fy, 1.6 + hash2d(i, 93) * 1.6, 0, Math.PI * 2);
        ctx.fillStyle = i % 2 === 0 ? 'rgba(245, 218, 108, 0.64)' : 'rgba(242, 245, 230, 0.52)';
        ctx.fill();
      }
    }, { srgb: true });

    const grassRough = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#dadada';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 400; i++) {
        const v = Math.floor(195 + hash2d(i, 27) * 55);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(hash2d(i, 25) * w, hash2d(i, 26) * h, 4, 4);
      }
    }, { srgb: false });

    // 2b. Granular Rock & Boulder Textures + Tree Bark Relief
    const rockMap = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#c2beb8';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 700; i++) {
        const v = Math.floor(135 + hash2d(i, 401) * 95);
        ctx.fillStyle = `rgba(${v},${v - 4},${v - 8},0.48)`;
        ctx.fillRect(hash2d(i, 402) * w, hash2d(i, 403) * h, 2 + hash2d(i, 404) * 7, 2 + hash2d(i, 405) * 5);
      }
      ctx.strokeStyle = 'rgba(55, 52, 48, 0.42)';
      ctx.lineWidth = 2;
      for (let i = 0; i < 18; i++) {
        const sx = hash2d(i, 410) * w;
        const sy = hash2d(i, 411) * h;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + (hash2d(i, 412) - 0.5) * 60, sy + (hash2d(i, 413) - 0.5) * 50);
        ctx.stroke();
      }
    }, { srgb: true });

    const rockBump = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 800; i++) {
        const v = Math.floor(75 + hash2d(i, 420) * 165);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(hash2d(i, 421) * w, hash2d(i, 422) * h, 3 + hash2d(i, 423) * 6, 3 + hash2d(i, 424) * 5);
      }
    }, { srgb: false });

    const barkBump = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#7c7c7c';
      ctx.fillRect(0, 0, w, h);
      for (let x = 0; x < w; x += 6) {
        const v = Math.floor(70 + hash2d(x, 450) * 140);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(x, 0, 4, h);
      }
      for (let i = 0; i < 120; i++) {
        ctx.fillStyle = i % 2 === 0 ? 'rgba(40,40,40,0.45)' : 'rgba(210,210,210,0.35)';
        ctx.fillRect(hash2d(i, 451) * w, hash2d(i, 452) * h, 3, 18 + hash2d(i, 453) * 28);
      }
    }, { srgb: false });

    const barkMap = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#5a402e';
      ctx.fillRect(0, 0, w, h);
      for (let x = 0; x < w; x += 5) {
        const shade = hash2d(x, 461);
        ctx.fillStyle = shade > 0.5 ? 'rgba(116, 86, 62, 0.42)' : 'rgba(38, 25, 16, 0.48)';
        ctx.fillRect(x, 0, 3 + (x % 3), h);
      }
      for (let i = 0; i < 90; i++) {
        ctx.fillStyle = i % 3 === 0 ? 'rgba(68, 92, 42, 0.25)' : 'rgba(28, 18, 12, 0.40)';
        ctx.fillRect(hash2d(i, 463) * w, hash2d(i, 464) * h, 4 + hash2d(i, 465) * 6, 18 + hash2d(i, 466) * 34);
      }
    }, { srgb: true });

    // Alpha-tested broadleaf foliage cluster card texture
    const leafClusterTex = this._makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      // Woody inner twig branches
      ctx.strokeStyle = '#4a3524';
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      for (let b = 0; b < 5; b++) {
        const ang = (b / 5) * Math.PI * 2 + 0.3;
        ctx.beginPath();
        ctx.moveTo(w * 0.5, h * 0.52);
        ctx.lineTo(w * 0.5 + Math.cos(ang) * w * 0.28, h * 0.5 + Math.sin(ang) * h * 0.28);
        ctx.stroke();
      }
      // Dense overlapping organic leaves concentrated in soft rounded cluster
      for (let i = 0; i < 155; i++) {
        const rad = Math.pow(hash2d(i, 501), 0.58) * (w * 0.41);
        const ang = hash2d(i, 502) * Math.PI * 2;
        const lx = w * 0.5 + Math.cos(ang) * rad;
        const ly = h * 0.5 + Math.sin(ang) * rad;
        const lw = 18 + hash2d(i, 503) * 22;
        const lh = 30 + hash2d(i, 504) * 28;
        const rot = ang + (hash2d(i, 505) - 0.5) * 1.1;
        const shade = hash2d(i, 506);
        ctx.save();
        ctx.translate(lx, ly);
        ctx.rotate(rot);
        ctx.beginPath();
        ctx.moveTo(0, -lh * 0.5);
        ctx.quadraticCurveTo(lw * 0.65, 0, 0, lh * 0.5);
        ctx.quadraticCurveTo(-lw * 0.65, 0, 0, -lh * 0.5);
        ctx.closePath();
        ctx.fillStyle = shade < 0.33 ? '#7eb35a' : shade < 0.72 ? '#a4cf7e' : '#cfe8a8';
        ctx.fill();
        ctx.strokeStyle = 'rgba(42, 68, 28, 0.35)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
    }, { srgb: true });
    leafClusterTex.wrapS = THREE.ClampToEdgeWrapping;
    leafClusterTex.wrapT = THREE.ClampToEdgeWrapping;

    // Alpha-tested evergreen conifer needle bough texture
    const pineBoughTex = this._makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      ctx.strokeStyle = '#3f2d1f';
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(w * 0.5, h * 0.94);
      ctx.lineTo(w * 0.5, h * 0.14);
      ctx.stroke();

      for (let i = 0; i < 180; i++) {
        const t = hash2d(i, 531);
        const y = h * (0.12 + t * 0.78);
        const spread = (0.14 + t * 0.36) * w;
        const side = i % 2 === 0 ? 1 : -1;
        const tipX = w * 0.5 + side * spread * (0.45 + hash2d(i, 532) * 0.55);
        const tipY = y - (14 + hash2d(i, 533) * 28);
        const shade = hash2d(i, 534);
        ctx.strokeStyle = shade < 0.35 ? '#6ea26c' : shade < 0.75 ? '#8fc088' : '#b2daaa';
        ctx.lineWidth = 5 + hash2d(i, 535) * 4;
        ctx.beginPath();
        ctx.moveTo(w * 0.5, y);
        ctx.lineTo(tipX, tipY);
        ctx.stroke();
      }
    }, { srgb: true });
    pineBoughTex.wrapS = THREE.ClampToEdgeWrapping;
    pineBoughTex.wrapT = THREE.ClampToEdgeWrapping;

    // 3. Oversized Painted Toy Props Textures (Wood grain, Lacquer, Cola Cans, Bolted Red Steel)
    const woodMap = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#c4935a';
      ctx.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 3) {
        const shade = Math.sin(y * 0.14) * 14 + (hash2d(y, 30) - 0.5) * 18;
        ctx.fillStyle = shade > 0 ? 'rgba(222, 175, 118, 0.35)' : 'rgba(118, 74, 34, 0.38)';
        ctx.fillRect(0, y, w, 2);
      }
      ctx.strokeStyle = 'rgba(84, 52, 24, 0.6)';
      ctx.lineWidth = 10;
      ctx.strokeRect(8, 8, w - 16, h - 16);
    }, { srgb: true });

    const woodBump = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#909090';
      ctx.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += 3) {
        const v = Math.floor(125 + Math.sin(y * 0.16) * 40);
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(0, y, w, 2);
      }
      ctx.strokeStyle = '#404040';
      ctx.lineWidth = 10;
      ctx.strokeRect(8, 8, w - 16, h - 16);
    }, { srgb: false });

    const makeSodaLabel = (bgHex, stripeHex, word) => this._makeCanvasTex(512, 256, (ctx, w, h) => {
      ctx.fillStyle = bgHex;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = stripeHex;
      ctx.beginPath();
      ctx.moveTo(0, h * 0.62);
      ctx.lineTo(w, h * 0.25);
      ctx.lineTo(w, h * 0.52);
      ctx.lineTo(0, h * 0.88);
      ctx.closePath();
      ctx.fill();

      // Brushed silver top/bottom can rings
      ctx.fillStyle = '#dce3e8';
      ctx.fillRect(0, 0, w, 18);
      ctx.fillRect(0, h - 18, w, 18);

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 64px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(word, w * 0.5, h * 0.45);
      for (let i = 0; i < 40; i++) {
        ctx.beginPath();
        ctx.arc(hash2d(i, 41) * w, hash2d(i, 42) * h, 2 + hash2d(i, 43) * 5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.28)';
        ctx.fill();
      }
    }, { srgb: true });

    const sodaRedMap = makeSodaLabel('#c62828', '#ffca28', 'TINY COLA');
    const sodaBlueMap = makeSodaLabel('#1565c0', '#00e5ff', 'TURBO MAX');

    const steelMap = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#b71c1c';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#8e1111';
      ctx.fillRect(0, 0, w, 18);
      ctx.fillRect(0, h - 18, w, 18);
      // Bolted girder rivets
      for (let x = 20; x < w; x += 36) {
        for (const y of [28, h - 28]) {
          ctx.beginPath();
          ctx.arc(x, y, 5, 0, Math.PI * 2);
          ctx.fillStyle = '#e0e0e0';
          ctx.fill();
        }
      }
    }, { srgb: true, repeatX: 2, repeatY: 1 });

    const steelBump = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#7a7a7a';
      ctx.fillRect(0, 0, w, h);
      for (let x = 20; x < w; x += 36) {
        for (const y of [28, h - 28]) {
          ctx.beginPath();
          ctx.arc(x, y, 6, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
        }
      }
    }, { srgb: false, repeatX: 2, repeatY: 1 });

    const hazardMap = this._makeCanvasTex(256, 64, (ctx, w, h) => {
      ctx.fillStyle = '#ffb300';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#181818';
      for (let x = -64; x < w + 64; x += 36) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + 18, 0);
        ctx.lineTo(x - 14, h);
        ctx.lineTo(x - 32, h);
        ctx.closePath();
        ctx.fill();
      }
    }, { srgb: true, repeatX: 4, repeatY: 1 });

    // 7b. Stylized high-contrast roadside billboard for Toxa Ai Studio
    const toxaSignMap = this._makeCanvasTex(512, 256, (ctx, w, h) => {
      const bg = ctx.createLinearGradient(0, 0, w, h);
      bg.addColorStop(0, '#0b1426');
      bg.addColorStop(0.55, '#132444');
      bg.addColorStop(1, '#1d1838');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // Subtle glowing grid lines
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.14)';
      ctx.lineWidth = 2;
      for (let gx = 32; gx < w; gx += 48) {
        ctx.beginPath();
        ctx.moveTo(gx, 18);
        ctx.lineTo(gx, h - 18);
        ctx.stroke();
      }
      for (let gy = 32; gy < h; gy += 48) {
        ctx.beginPath();
        ctx.moveTo(18, gy);
        ctx.lineTo(w - 18, gy);
        ctx.stroke();
      }

      // Outer neon cyan frame + amber corner accents
      ctx.strokeStyle = '#00e5ff';
      ctx.lineWidth = 10;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.strokeStyle = '#ffb300';
      ctx.lineWidth = 5;
      ctx.strokeRect(22, 22, w - 44, h - 44);

      // Brand header pill
      ctx.fillStyle = 'rgba(0, 229, 255, 0.18)';
      ctx.fillRect(w * 0.25, 34, w * 0.5, 34);
      ctx.fillStyle = '#00e5ff';
      ctx.font = 'bold 20px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('NEXT-GEN DIGITAL CREATIONS', w * 0.5, 52);

      // Main brand wordmark
      ctx.shadowColor = 'rgba(0, 229, 255, 0.85)';
      ctx.shadowBlur = 16;
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 54px Arial, sans-serif';
      ctx.fillText('Toxa Ai Studio', w * 0.5, 134);
      ctx.shadowBlur = 0;

      // Accent underline + tagline
      const bar = ctx.createLinearGradient(80, 0, w - 80, 0);
      bar.addColorStop(0, '#00e5ff');
      bar.addColorStop(0.5, '#ffb300');
      bar.addColorStop(1, '#ff4081');
      ctx.fillStyle = bar;
      ctx.fillRect(88, 174, w - 176, 6);

      ctx.fillStyle = '#ffd54f';
      ctx.font = 'bold 22px Arial, sans-serif';
      ctx.fillText('AI  •  3D GAMES  •  WEB APPS', w * 0.5, 204);
    }, { srgb: true, repeatX: 1, repeatY: 1 });
    toxaSignMap.wrapS = THREE.ClampToEdgeWrapping;
    toxaSignMap.wrapT = THREE.ClampToEdgeWrapping;

    // 8. 3D Gold Coin Engraving + Star Sparkle Glint + Realistic Jerrycan Texture
    const coinMap = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      const g = ctx.createRadialGradient(w * 0.4, h * 0.38, 12, w * 0.5, h * 0.5, w * 0.5);
      g.addColorStop(0, '#fff29c');
      g.addColorStop(0.55, '#ffd23f');
      g.addColorStop(1, '#c9880c');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(255, 248, 190, 0.7)';
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.5, w * 0.41, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(156, 98, 6, 0.55)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.5, w * 0.35, 0, Math.PI * 2);
      ctx.stroke();
    }, { srgb: true });

    const coinBump = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.5, w * 0.40, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#dcdcdc';
      ctx.beginPath();
      ctx.arc(w * 0.5, h * 0.5, w * 0.16, 0, Math.PI * 2);
      ctx.fill();
    }, { srgb: false });

    const jerryMap = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      const bg = ctx.createLinearGradient(0, 0, w, h);
      bg.addColorStop(0, '#e53935');
      bg.addColorStop(0.6, '#c62828');
      bg.addColorStop(1, '#9c1717');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // Stamped metal seam & yellow fuel band
      ctx.fillStyle = '#ffca28';
      ctx.fillRect(0, h * 0.36, w, h * 0.24);
      ctx.fillStyle = '#1d1f22';
      ctx.font = 'bold 46px Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('FUEL', w * 0.5, h * 0.48);

      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 6;
      ctx.strokeRect(12, 12, w - 24, h - 24);
    }, { srgb: true });

    const jerryBump = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#e0e0e0';
      ctx.lineWidth = 14;
      ctx.strokeRect(18, 18, w - 36, h - 36);
      ctx.beginPath();
      ctx.moveTo(40, 40); ctx.lineTo(w - 40, h - 40);
      ctx.moveTo(w - 40, 40); ctx.lineTo(40, h - 40);
      ctx.stroke();
    }, { srgb: false });

    const glintMap = this._makeCanvasTex(128, 128, (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      const rad = ctx.createRadialGradient(w * 0.5, h * 0.5, 2, w * 0.5, h * 0.5, w * 0.48);
      rad.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
      rad.addColorStop(0.35, 'rgba(255, 240, 175, 0.45)');
      rad.addColorStop(1, 'rgba(255, 220, 120, 0.0)');
      ctx.fillStyle = rad;
      ctx.fillRect(0, 0, w, h);
      // 4-point star flare
      ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.5, w * 0.44, 3.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.5, 3.5, h * 0.44, 0, 0, Math.PI * 2);
      ctx.fill();
    }, { srgb: true });
    glintMap.wrapS = THREE.ClampToEdgeWrapping;
    glintMap.wrapT = THREE.ClampToEdgeWrapping;

    return {
      dirtMap, dirtBump, dirtRough,
      grassMap, grassRough,
      rockMap, rockBump, barkBump, barkMap,
      leafClusterTex, pineBoughTex,
      woodMap, woodBump,
      sodaRedMap, sodaBlueMap,
      steelMap, steelBump, hazardMap,
      toxaSignMap,
      coinMap, coinBump, jerryMap, jerryBump, glintMap,
    };
  }

  _createMaterials() {
    const t = this._proceduralTexs;
    const grassBladeMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.76,
      side: THREE.DoubleSide,
    }));
    grassBladeMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.uTime;
      shader.uniforms.uCarPos = this.uCarPos;
      shader.uniforms.uCarVel = this.uCarVel;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform float uTime;\nuniform vec3 uCarPos;\nuniform vec3 uCarVel;\nvarying float vRootAO;'
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          float bladeH = max(0.0, position.y);
          vRootAO = mix(0.45, 1.0, smoothstep(0.0, 0.34, bladeH));
          #ifdef USE_INSTANCING
            vec3 worldRoot = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
            float instPhase = worldRoot.x * 0.45 + worldRoot.z * 0.35;
            float gust = sin(uTime * 2.4 + instPhase) * 0.14 + cos(uTime * 1.3 + instPhase * 0.5) * 0.06;
            vec3 awayW = worldRoot - uCarPos;
            float distXZ = length(awayW.xz);
            float prox = smoothstep(3.9, 0.7, distXZ) * smoothstep(2.5, 0.0, abs(awayW.y));
            float spd = length(uCarVel.xz);
            float wakeAmp = clamp(spd * 0.04, 0.12, 1.25);
            vec2 awayDir = distXZ > 0.01 ? awayW.xz / distXZ : vec2(1.0, 0.0);
            vec2 wakeDir = spd > 0.8 ? uCarVel.xz / spd : vec2(0.0);
            vec2 pushXZ = (awayDir * 0.72 + wakeDir * 0.52 * wakeAmp) * prox;
            vec3 worldDisp = vec3(gust + pushXZ.x, -prox * 0.32, gust * 0.45 + pushXZ.y);
            vec3 ax0 = normalize(instanceMatrix[0].xyz);
            vec3 ax1 = normalize(instanceMatrix[1].xyz);
            vec3 ax2 = normalize(instanceMatrix[2].xyz);
            vec3 localDisp = vec3(dot(worldDisp, ax0), dot(worldDisp, ax1), dot(worldDisp, ax2));
            transformed += localDisp * (bladeH * 1.45);
          #endif`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vRootAO;')
        .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= vRootAO;');
    };
    grassBladeMat.customProgramCacheKey = () => 'wind-grass-v2';

    const shrubMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.80,
      side: THREE.DoubleSide,
    }));
    shrubMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.uTime;
      shader.uniforms.uCarPos = this.uCarPos;
      shader.uniforms.uCarVel = this.uCarVel;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform float uTime;\nuniform vec3 uCarPos;\nuniform vec3 uCarVel;\nvarying float vRootAO;'
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          float hNorm = clamp(position.y, 0.0, 1.0);
          vRootAO = mix(0.74, 1.0, smoothstep(0.0, 0.42, hNorm));
          #ifdef USE_INSTANCING
            vec3 worldRoot = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
            float ph = worldRoot.x * 0.32 + worldRoot.z * 0.29;
            float sway = sin(uTime * 1.9 + ph) * 0.045 + cos(uTime * 1.1 + ph) * 0.025;
            vec3 awayW = worldRoot - uCarPos;
            float distXZ = length(awayW.xz);
            float prox = smoothstep(2.8, 0.6, distXZ) * smoothstep(2.2, 0.0, abs(awayW.y));
            vec2 awayDir = distXZ > 0.01 ? awayW.xz / distXZ : vec2(1.0, 0.0);
            vec3 worldDisp = vec3(sway + awayDir.x * prox * 0.48, -prox * 0.24, sway * 0.5 + awayDir.y * prox * 0.48);
            vec3 ax0 = normalize(instanceMatrix[0].xyz);
            vec3 ax1 = normalize(instanceMatrix[1].xyz);
            vec3 ax2 = normalize(instanceMatrix[2].xyz);
            transformed += vec3(dot(worldDisp, ax0), dot(worldDisp, ax1), dot(worldDisp, ax2)) * hNorm;
          #endif`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vRootAO;')
        .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= vRootAO;');
    };
    shrubMat.customProgramCacheKey = () => 'wind-shrub-v1';

    const applyCanopyShader = (mat, key) => {
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uTime = this.uTime;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying float vCanopyAO;')
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
            float crownH = max(0.0, position.y - 1.8);
            vCanopyAO = mix(0.66, 1.0, smoothstep(1.8, 5.8, position.y));
            #ifdef USE_INSTANCING
              float tPhase = instanceMatrix[3][0] * 0.18 + instanceMatrix[3][2] * 0.14;
              float w1 = sin(uTime * 1.45 + tPhase) * 0.055 + cos(uTime * 0.85 + tPhase * 1.3) * 0.030;
              transformed.x += w1 * crownH;
              transformed.z += w1 * 0.55 * crownH;
            #endif`
          );
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vCanopyAO;')
          .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= vCanopyAO;');
      };
      mat.customProgramCacheKey = () => key;
      return mat;
    };

    const treeCanopyMat = applyCanopyShader(this._trackMat(new THREE.MeshStandardMaterial({
      color: '#ffffff',
      roughness: 0.78,
      side: THREE.DoubleSide,
    })), 'wind-canopy-v1');

    const broadCanopyMat = applyCanopyShader(this._trackMat(new THREE.MeshStandardMaterial({
      map: t.leafClusterTex,
      alphaTest: 0.42,
      color: '#ffffff',
      roughness: 0.78,
      metalness: 0.02,
      side: THREE.DoubleSide,
    })), 'wind-broad-leaf-v1');

    const pineCanopyMat = applyCanopyShader(this._trackMat(new THREE.MeshStandardMaterial({
      map: t.pineBoughTex,
      alphaTest: 0.40,
      color: '#ffffff',
      roughness: 0.82,
      metalness: 0.02,
      side: THREE.DoubleSide,
    })), 'wind-pine-bough-v1');

    const treeTrunkMat = this._trackMat(new THREE.MeshStandardMaterial({
      map: t.barkMap,
      bumpMap: t.barkBump,
      bumpScale: 0.06,
      color: '#7a5c47',
      roughness: 0.94,
    }));
    treeTrunkMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying float vTrunkAO;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTrunkAO = mix(0.55, 1.0, smoothstep(0.0, 0.9, position.y));');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float vTrunkAO;')
        .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= vTrunkAO;');
    };
    treeTrunkMat.customProgramCacheKey = () => 'trunk-ao-v2';

    const waterMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#1b474f',
      emissive: '#071d22',
      emissiveIntensity: 0.14,
      roughness: 0.24,
      metalness: 0.18,
      transparent: true,
      opacity: 0.76,
      side: THREE.DoubleSide,
    }));
    waterMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.uTime;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying vec2 vWaterPos;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vWaterPos = position.xz;
          transformed.y += sin(position.x * 0.95 + position.z * 0.65 + uTime * 2.8) * 0.022 + sin(position.x * 1.6 - position.z * 1.15 - uTime * 2.1) * 0.014;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform float uTime;\nvarying vec2 vWaterPos;')
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float w1 = sin(vWaterPos.x * 1.05 + vWaterPos.y * 1.45 + uTime * 2.4);
          float w2 = sin(vWaterPos.x * 1.85 - vWaterPos.y * 0.95 - uTime * 1.9);
          float w3 = sin((vWaterPos.x - vWaterPos.y) * 2.6 + uTime * 3.1);
          float streamFoam = smoothstep(0.45, 0.95, w1 * 0.45 + w2 * 0.35 + w3 * 0.20);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.56, 0.60), streamFoam * 0.32);`
        );
    };
    waterMat.customProgramCacheKey = () => 'river-water-v2';

    return {
      coin: this._trackMat(new THREE.MeshPhysicalMaterial({
        map: t.coinMap,
        bumpMap: t.coinBump,
        bumpScale: 0.025,
        color: '#ffd54f',
        metalness: 0.92,
        roughness: 0.16,
        clearcoat: 0.65,
        clearcoatRoughness: 0.14,
        emissive: '#ff9800',
        emissiveIntensity: 0.22,
      })),
      coinRim: this._trackMat(new THREE.MeshPhysicalMaterial({
        color: '#ffca28',
        metalness: 0.96,
        roughness: 0.12,
        clearcoat: 0.7,
        emissive: '#ffa000',
        emissiveIntensity: 0.32,
      })),
      coinGlint: this._trackMat(new THREE.MeshBasicMaterial({
        map: t.glintMap,
        color: '#fff3a0',
        transparent: true,
        opacity: 0.58,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })),
      fuel: this._trackMat(new THREE.MeshStandardMaterial({
        map: t.jerryMap,
        bumpMap: t.jerryBump,
        bumpScale: 0.03,
        metalness: 0.24,
        roughness: 0.34,
        emissive: '#b71c1c',
        emissiveIntensity: 0.18,
      })),
      fuelCap: this._trackMat(new THREE.MeshStandardMaterial({ color: '#ffca28', metalness: 0.35, roughness: 0.35 })),
      fuelHandle: this._trackMat(new THREE.MeshStandardMaterial({ color: '#1e2228', metalness: 0.55, roughness: 0.45 })),
      fuelGlow: this._trackMat(new THREE.MeshBasicMaterial({
        map: t.glintMap,
        color: '#ff7043',
        transparent: true,
        opacity: 0.52,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })),
      capGold: this._trackMat(new THREE.MeshStandardMaterial({ map: t.woodMap, bumpMap: t.woodBump, bumpScale: 0.02, color: '#ffd54f', roughness: 0.55 })),
      wood: this._trackMat(new THREE.MeshStandardMaterial({ map: t.woodMap, bumpMap: t.woodBump, bumpScale: 0.02, roughness: 0.65 })),
      woodDark: this._trackMat(new THREE.MeshStandardMaterial({ map: t.woodMap, bumpMap: t.woodBump, bumpScale: 0.02, color: '#7a5842', roughness: 0.72 })),
      pencilLacquer: this._trackMat(new THREE.MeshStandardMaterial({ color: '#ff9800', roughness: 0.32, metalness: 0.1 })),
      pencilWood: this._trackMat(new THREE.MeshStandardMaterial({ color: '#e8c28d', roughness: 0.72 })),
      pencilEraser: this._trackMat(new THREE.MeshStandardMaterial({ color: '#f06292', roughness: 0.85 })),
      pencilGraphite: this._trackMat(new THREE.MeshStandardMaterial({ color: '#212121', metalness: 0.35, roughness: 0.4 })),
      sodaRed: this._trackMat(new THREE.MeshStandardMaterial({ map: t.sodaRedMap, metalness: 0.72, roughness: 0.24 })),
      sodaBlue: this._trackMat(new THREE.MeshStandardMaterial({ map: t.sodaBlueMap, metalness: 0.72, roughness: 0.24 })),
      aluminum: this._trackMat(new THREE.MeshStandardMaterial({ color: '#e2e8ed', metalness: 0.85, roughness: 0.22 })),
      cactus: this._trackMat(new THREE.MeshStandardMaterial({ color: '#2e7d32', roughness: 0.74 })),
      iceCrystal: this._trackMat(new THREE.MeshStandardMaterial({ color: '#80deea', metalness: 0.25, roughness: 0.14, transparent: true, opacity: 0.88 })),
      steelRed: this._trackMat(new THREE.MeshStandardMaterial({ map: t.steelMap, bumpMap: t.steelBump, bumpScale: 0.02, metalness: 0.62, roughness: 0.38 })),
      hazard: this._trackMat(new THREE.MeshStandardMaterial({ map: t.hazardMap, roughness: 0.5 })),
      concrete: this._trackMat(new THREE.MeshStandardMaterial({ color: '#546e7a', roughness: 0.9 })),
      grassBlade: grassBladeMat,
      rock: this._trackMat(new THREE.MeshStandardMaterial({
        map: t.rockMap,
        bumpMap: t.rockBump,
        bumpScale: 0.04,
        color: '#ffffff',
        roughness: 0.90,
        metalness: 0.05,
      })),
      boulder: this._trackMat(new THREE.MeshStandardMaterial({
        map: t.rockMap,
        bumpMap: t.rockBump,
        bumpScale: 0.055,
        color: '#ffffff',
        roughness: 0.92,
        metalness: 0.04,
      })),
      treeCanopy: treeCanopyMat,
      broadCanopy: broadCanopyMat,
      pineCanopy: pineCanopyMat,
      treeTrunk: treeTrunkMat,
      water: waterMat,
      shrub: shrubMat,
      moss: this._trackMat(new THREE.MeshStandardMaterial({
        map: t.grassMap,
        color: '#467d36',
        roughness: 0.90,
      })),
      cloud: this._trackMat(new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.96, metalness: 0.0, emissive: '#e8f4ff', emissiveIntensity: 0.12 })),
      toxaSign: this._trackMat(new THREE.MeshStandardMaterial({
        map: t.toxaSignMap,
        emissiveMap: t.toxaSignMap,
        emissive: '#ffffff',
        emissiveIntensity: 0.42,
        roughness: 0.35,
        metalness: 0.12,
      })),
      signFrame: this._trackMat(new THREE.MeshStandardMaterial({ color: '#1b263b', metalness: 0.65, roughness: 0.35 })),
      signPole: this._trackMat(new THREE.MeshStandardMaterial({ color: '#cfd8dc', metalness: 0.78, roughness: 0.28 })),
    };
  }

  _createBiomeTerrainMaterials() {
    const t = this._proceduralTexs;
    const defs = {
      valley: { roadTint: '#ce9266', shoulderTint: '#5b8f48' },
      desert: { roadTint: '#c89b6e', shoulderTint: '#e9c372' },
      arctic: { roadTint: '#a8cbe0', shoulderTint: '#eef9ff' },
    };

    const mats = {};
    for (const [id, cfg] of Object.entries(defs)) {
      const mat = this._trackMat(new THREE.MeshStandardMaterial({
        map: t.dirtMap,
        bumpMap: t.dirtBump,
        bumpScale: 0.055,
        roughnessMap: t.dirtRough,
        roughness: 0.92,
        metalness: 0.04,
        vertexColors: true,
      }));
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uGrassMap = { value: t.grassMap };
        shader.uniforms.uGrassRough = { value: t.grassRough };
        shader.uniforms.uTunnelRoadMap = { value: this.tunnelSystem.roadMap };
        shader.uniforms.uTunnelRoadRough = { value: this.tunnelSystem.roadRough };
        shader.uniforms.uRoadTint = { value: new THREE.Color(cfg.roadTint) };
        shader.uniforms.uShoulderTint = { value: new THREE.Color(cfg.shoulderTint) };
        shader.uniforms.uRain = this.uRain;

        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nattribute float aRoadMask;\nattribute float aTunnelMask;\nattribute float aMudMask;\nattribute vec2 aTunnelUv;\nvarying float vRoadMask;\nvarying float vTunnelMask;\nvarying float vMudMask;\nvarying vec2 vTunnelUv;'
          )
          .replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\nvRoadMask = aRoadMask;\nvTunnelMask = aTunnelMask;\nvMudMask = aMudMask;\nvTunnelUv = aTunnelUv;'
          );

        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            '#include <common>\nuniform sampler2D uGrassMap;\nuniform sampler2D uGrassRough;\nuniform sampler2D uTunnelRoadMap;\nuniform sampler2D uTunnelRoadRough;\nuniform vec3 uRoadTint;\nuniform vec3 uShoulderTint;\nuniform float uRain;\nvarying float vRoadMask;\nvarying float vTunnelMask;\nvarying float vMudMask;\nvarying vec2 vTunnelUv;'
          )
          .replace(
            '#include <map_fragment>',
            `#ifdef USE_MAP
              vec4 sampledDiffuseColor = texture2D( map, vMapUv );
              vec4 grassSample = texture2D( uGrassMap, vMapUv * 1.45 );
              vec3 roadCol = sampledDiffuseColor.rgb * uRoadTint;
              vec3 shoulderCol = grassSample.rgb * uShoulderTint;
              float organicMask = smoothstep(0.06, 0.94, vRoadMask + (grassSample.g - 0.5) * 0.18);
              vec3 openSurface = mix(shoulderCol, roadCol, organicMask);
              vec3 mudTone = sampledDiffuseColor.rgb * vec3(0.32, 0.22, 0.14);
              openSurface = mix(openSurface, mudTone, clamp(vMudMask, 0.0, 1.0));
              float rainDark = 1.0 - uRain * 0.24 * (1.0 - vTunnelMask);
              openSurface *= rainDark;
              vec3 tunSurface = texture2D( uTunnelRoadMap, vTunnelUv ).rgb * 1.15;
              diffuseColor.rgb *= mix(openSurface, tunSurface, vTunnelMask);
            #endif`
          )
          .replace(
            '#include <roughnessmap_fragment>',
            `float roughnessFactor = roughness;
            #ifdef USE_ROUGHNESSMAP
              vec4 texelRoughness = texture2D( roughnessMap, vRoughnessMapUv );
              float grassR = texture2D( uGrassRough, vRoughnessMapUv * 1.45 ).g;
              float tunR = texture2D( uTunnelRoadRough, vTunnelUv ).g;
              float openR = mix(grassR, texelRoughness.g, vRoadMask);
              float wetness = clamp(max(vMudMask * 0.85, uRain * 0.72 * (1.0 - vTunnelMask)), 0.0, 0.9);
              openR = mix(openR, 0.14, wetness);
              roughnessFactor *= mix(openR, tunR, vTunnelMask);
            #endif`
          );
      };
      mat.customProgramCacheKey = () => `terrain-splat-v3-${id}`;
      mats[id] = mat;
    }
    return mats;
  }

  _createSharedGeos() {
    // Tapered organic 5-blade stylized meadow grass tuft with root at y = 0
    const makeTaperedBlade = (w, h, rotY, leanX, offX, offZ) => {
      const g = new THREE.PlaneGeometry(w, h, 1, 2);
      const pos = g.attributes.position;
      for (let vi = 0; vi < pos.count; vi++) {
        const y = pos.getY(vi) + h * 0.5; // 0 .. h
        const t = y / h;
        const taper = 1.0 - t * 0.88;
        pos.setX(vi, pos.getX(vi) * taper + t * t * leanX);
        pos.setY(vi, y);
      }
      g.computeVertexNormals();
      g.rotateY(rotY);
      g.translate(offX, 0, offZ);
      return g;
    };
    const b1 = makeTaperedBlade(0.14, 0.56, 0.0, 0.04, 0.0, 0.0);
    const b2 = makeTaperedBlade(0.13, 0.48, Math.PI * 0.4, 0.06, 0.06, -0.04);
    const b3 = makeTaperedBlade(0.12, 0.44, -Math.PI * 0.4, -0.05, -0.06, 0.04);
    const b4 = makeTaperedBlade(0.11, 0.38, Math.PI * 0.78, 0.05, -0.04, -0.05);
    const b5 = makeTaperedBlade(0.11, 0.40, -Math.PI * 0.78, -0.04, 0.05, 0.05);
    const grassTuft = this._trackGeo(mergeStaticGeos([b1, b2, b3, b4, b5]));
    b1.dispose(); b2.dispose(); b3.dispose(); b4.dispose(); b5.dispose();

    // Realistic 5-tier layered evergreen bough pine canopy with alpha-tested needle sprays
    const pineCards = [];
    for (let tier = 0; tier < 4; tier++) {
      const yBase = 2.0 + tier * 1.15;
      const rad = 2.25 - tier * 0.42;
      const numBoughs = tier === 3 ? 3 : 4;
      for (let b = 0; b < numBoughs; b++) {
        const card = new THREE.PlaneGeometry(rad * 1.85, rad * 1.45, 2, 2);
        const pos = card.attributes.position;
        for (let vi = 0; vi < pos.count; vi++) {
          const py = pos.getY(vi);
          const px = pos.getX(vi);
          // Slight upward arch / conical droop
          pos.setZ(vi, (0.28 - (px * px + py * py) * 0.04));
        }
        card.computeVertexNormals();
        card.rotateX(-0.72);
        const yaw = (b / numBoughs) * Math.PI * 2 + tier * 0.55;
        card.rotateY(yaw);
        card.translate(Math.sin(yaw) * rad * 0.36, yBase, Math.cos(yaw) * rad * 0.36);
        pineCards.push(card);
      }
    }
    const pineCanopy = this._trackGeo(mergeStaticGeos(pineCards));
    pineCards.forEach((g) => g.dispose());

    // Lush layered rainforest broadleaf canopy composed of intersecting leaf-cluster cards
    const broadCards = [];
    const makeLeafCard = (w, h, rx, ry, rz, tx, ty, tz) => {
      const g = new THREE.PlaneGeometry(w, h, 2, 2);
      const pos = g.attributes.position;
      for (let vi = 0; vi < pos.count; vi++) {
        const px = pos.getX(vi);
        const py = pos.getY(vi);
        pos.setZ(vi, -(px * px + py * py) * 0.045 + 0.14);
      }
      g.computeVertexNormals();
      g.rotateX(rx);
      g.rotateY(ry);
      g.rotateZ(rz);
      g.translate(tx, ty, tz);
      return g;
    };
    const crownAnchors = [
      [0, 4.9, 0, 3.6, 3.1],
      [1.25, 4.2, 0.65, 2.9, 2.5],
      [-1.15, 4.3, -0.55, 2.8, 2.5],
      [0.45, 4.4, -1.15, 2.7, 2.4],
      [-0.65, 4.5, 1.05, 2.7, 2.4],
      [0.1, 5.75, -0.1, 2.5, 2.2],
    ];
    for (let ai = 0; ai < crownAnchors.length; ai++) {
      const [ax, ay, az, cw, ch] = crownAnchors[ai];
      const baseYaw = ai * 1.1;
      broadCards.push(makeLeafCard(cw, ch, 0.25, baseYaw, 0.12, ax, ay, az));
      broadCards.push(makeLeafCard(cw * 0.94, ch * 0.92, -0.35, baseYaw + Math.PI * 0.5, -0.1, ax, ay, az));
      broadCards.push(makeLeafCard(cw * 0.9, cw * 0.9, -Math.PI * 0.44, baseYaw + 0.4, 0, ax, ay + 0.22, az));
    }
    const broadCanopy = this._trackGeo(mergeStaticGeos(broadCards));
    broadCards.forEach((g) => g.dispose());

    const treeTrunk = this._trackGeo(new THREE.CylinderGeometry(0.18, 0.36, 4.8, 7));
    treeTrunk.translate(0, 2.4, 0);

    // Flared tapered buttress rainforest trunk with upper fork limbs
    const btMain = new THREE.CylinderGeometry(0.22, 0.42, 3.8, 7); btMain.translate(0, 1.9, 0);
    const btForkA = new THREE.CylinderGeometry(0.11, 0.18, 1.5, 6); btForkA.rotateZ(-0.55); btForkA.translate(0.45, 3.6, 0.22);
    const btForkB = new THREE.CylinderGeometry(0.11, 0.17, 1.4, 6); btForkB.rotateZ(0.52); btForkB.translate(-0.42, 3.55, -0.2);
    const btRoot1 = new THREE.ConeGeometry(0.24, 1.25, 6); btRoot1.rotateX(0.38); btRoot1.translate(0, 0.48, 0.32);
    const btRoot2 = new THREE.ConeGeometry(0.24, 1.25, 6); btRoot2.rotateZ(-0.38); btRoot2.translate(0.30, 0.48, -0.15);
    const btRoot3 = new THREE.ConeGeometry(0.24, 1.25, 6); btRoot3.rotateZ(0.38); btRoot3.translate(-0.30, 0.48, -0.15);
    const broadTrunk = this._trackGeo(mergeStaticGeos([btMain, btForkA, btForkB, btRoot1, btRoot2, btRoot3]));
    btMain.dispose(); btForkA.dispose(); btForkB.dispose(); btRoot1.dispose(); btRoot2.dispose(); btRoot3.dispose();

    // Arching segmented Tropical Palm Trunk
    const palmSegs = [];
    for (let ps = 0; ps < 5; ps++) {
      const seg = new THREE.CylinderGeometry(0.15 - ps * 0.015, 0.20 - ps * 0.015, 1.45, 7);
      const tNorm = ps / 4;
      seg.rotateZ(-0.08 - tNorm * 0.16);
      seg.translate(tNorm * tNorm * 0.72, 0.68 + ps * 1.32, 0);
      palmSegs.push(seg);
    }
    const palmTrunk = this._trackGeo(mergeStaticGeos(palmSegs));
    palmSegs.forEach((s) => s.dispose());

    // Arching feathered Tropical Palm & Fern Fronds (upward +Y normal winding, NaN-safe u clamp)
    const makeArchFrond = (len, width, yaw, pitchLift, droopScale, originX, originY) => {
      const fg = new THREE.PlaneGeometry(width, len, 2, 4);
      fg.rotateX(-Math.PI * 0.5); // flat in XZ facing +Y; Z spans [-len/2 .. +len/2]
      fg.translate(0, 0, len * 0.5);
      const pos = fg.attributes.position;
      for (let vi = 0; vi < pos.count; vi++) {
        const u = Math.max(0, Math.min(1, pos.getZ(vi) / len));
        const px = pos.getX(vi);
        const taper = Math.sin(Math.pow(u, 0.65) * Math.PI) * 1.15 + 0.12 * (1 - u);
        const droopY = u * pitchLift - u * u * len * droopScale;
        pos.setXYZ(vi, px * taper, droopY, u * len);
      }
      fg.computeVertexNormals();
      fg.rotateY(yaw);
      fg.translate(originX, originY, 0);
      return fg;
    };
    const palmFronds = [];
    for (let pf = 0; pf < 8; pf++) {
      const yaw = (pf / 8) * Math.PI * 2 + (pf % 2) * 0.18;
      palmFronds.push(makeArchFrond(2.85 + (pf % 2) * 0.45, 0.85, yaw, 0.85 + (pf % 3) * 0.25, 0.52, 0.72, 6.72));
    }
    const palmCanopy = this._trackGeo(mergeStaticGeos(palmFronds));
    palmFronds.forEach((f) => f.dispose());

    // Layered radiating Tropical Fern / Underbrush Cluster (root at y = 0)
    const fernFronds = [];
    for (let ff = 0; ff < 10; ff++) {
      const tier2 = ff >= 6;
      const yaw = (ff / (tier2 ? 4 : 6)) * Math.PI * 2 + (tier2 ? 0.35 : 0);
      const len = tier2 ? 0.92 : 1.24;
      const width = tier2 ? 0.38 : 0.46;
      const lift = tier2 ? 0.88 : 0.56;
      fernFronds.push(makeArchFrond(len, width, yaw, lift, 0.26, 0, 0.10));
    }
    const shrubBush = this._trackGeo(mergeStaticGeos(fernFronds));
    fernFronds.forEach((f) => f.dispose());

    // Multi-puff sky cloud cluster
    const cl1 = new THREE.IcosahedronGeometry(2.6, 1); cl1.scale(1.6, 0.62, 1.15); cl1.translate(0, 0, 0);
    const cl2 = new THREE.IcosahedronGeometry(2.0, 1); cl2.scale(1.3, 0.58, 1.0); cl2.translate(2.4, -0.35, 0.4);
    const cl3 = new THREE.IcosahedronGeometry(1.85, 1); cl3.scale(1.3, 0.56, 1.0); cl3.translate(-2.3, -0.3, -0.35);
    const cl4 = new THREE.IcosahedronGeometry(1.5, 1); cl4.scale(1.2, 0.65, 0.95); cl4.translate(0.4, 0.85, 0.15);
    const cloudCluster = this._trackGeo(mergeStaticGeos([cl1, cl2, cl3, cl4]));
    cl1.dispose(); cl2.dispose(); cl3.dispose(); cl4.dispose();

    const makeRockGeo = (radius, detail, seedOff, sx, sy, sz) => {
      const g = new THREE.IcosahedronGeometry(radius, detail);
      const pos = g.attributes.position;
      for (let vi = 0; vi < pos.count; vi++) {
        const px = pos.getX(vi);
        const py = pos.getY(vi);
        const pz = pos.getZ(vi);
        const qx = Math.round(px * 1000);
        const qy = Math.round(py * 1000);
        const qz = Math.round(pz * 1000);
        const n = hash2d(qx * 0.17 + qy * 0.31 + seedOff, qz * 0.23 - qy * 0.19);
        const disp = 0.78 + n * 0.46;
        pos.setXYZ(vi, px * disp * sx, py * disp * sy, pz * disp * sz);
      }
      g.computeVertexNormals();
      return this._trackGeo(g);
    };
    const rock = makeRockGeo(0.32, 1, 7.1, 1.08, 0.84, 1.04);
    const boulder = makeRockGeo(0.55, 1, 19.3, 1.18, 0.92, 1.10);
    const looseStone = makeRockGeo(0.16, 0, 31.7, 1.15, 0.72, 1.05);

    const fallenLog = new THREE.CylinderGeometry(0.42, 0.50, 4.4, 9);
    fallenLog.rotateZ(Math.PI * 0.5);
    const ruinBlock = new THREE.BoxGeometry(1.85, 3.2, 1.85);
    const ruinCap = new THREE.BoxGeometry(2.15, 0.45, 2.15);

    const coinDisc = new THREE.CylinderGeometry(0.42, 0.42, 0.08, 24);
    coinDisc.rotateX(Math.PI * 0.5);
    const coinRim = new THREE.TorusGeometry(0.43, 0.055, 10, 24);
    const coinEmblem = new THREE.OctahedronGeometry(0.18, 0);
    coinEmblem.scale(0.85, 1.15, 0.32);

    return {
      coinDisc: this._trackGeo(coinDisc),
      coinRim: this._trackGeo(coinRim),
      coinEmblem: this._trackGeo(coinEmblem),
      pickupGlow: this._trackGeo(new THREE.PlaneGeometry(1.45, 1.45)),
      jerryBody: this._trackGeo(new THREE.BoxGeometry(0.64, 0.76, 0.34)),
      jerryRib: this._trackGeo(new THREE.BoxGeometry(0.46, 0.055, 0.37)),
      jerryStripe: this._trackGeo(new THREE.BoxGeometry(0.66, 0.10, 0.36)),
      jerryHandleBar: this._trackGeo(new THREE.BoxGeometry(0.32, 0.06, 0.08)),
      jerryHandlePost: this._trackGeo(new THREE.BoxGeometry(0.06, 0.12, 0.08)),
      jerryNeck: this._trackGeo(new THREE.CylinderGeometry(0.065, 0.075, 0.14, 12)),
      jerryCap: this._trackGeo(new THREE.CylinderGeometry(0.078, 0.078, 0.06, 12)),
      jerrySpout: this._trackGeo(new THREE.CylinderGeometry(0.025, 0.045, 0.18, 10)),
      can: this._trackGeo(new THREE.CylinderGeometry(1.15, 1.15, 3.7, 20)),
      canLid: this._trackGeo(new THREE.CylinderGeometry(1.06, 1.15, 0.16, 20)),
      canRimBottom: this._trackGeo(new THREE.CylinderGeometry(1.15, 1.06, 0.16, 20)),
      canTab: this._trackGeo(new THREE.TorusGeometry(0.18, 0.04, 6, 12)),
      block: this._trackGeo(new THREE.BoxGeometry(2.6, 2.6, 2.6)),
      pencilBody: this._trackGeo(new THREE.CylinderGeometry(0.45, 0.45, 3.9, 6)),
      pencilCone: this._trackGeo(new THREE.ConeGeometry(0.45, 0.95, 6)),
      pencilLead: this._trackGeo(new THREE.ConeGeometry(0.14, 0.32, 6)),
      pencilFerrule: this._trackGeo(new THREE.CylinderGeometry(0.46, 0.46, 0.28, 12)),
      pencilEraser: this._trackGeo(new THREE.CylinderGeometry(0.44, 0.44, 0.32, 12)),
      blade: this._trackGeo(new THREE.ConeGeometry(0.42, 3.6, 5)),
      crystal: this._trackGeo(new THREE.ConeGeometry(1.2, 4.8, 6)),
      fallenLog: this._trackGeo(fallenLog),
      ruinBlock: this._trackGeo(ruinBlock),
      ruinCap: this._trackGeo(ruinCap),
      rock,
      boulder,
      looseStone,
      grassTuft,
      shrubBush,
      cloudCluster,
      pineCanopy,
      broadCanopy,
      treeTrunk,
      broadTrunk,
      palmCanopy,
      palmTrunk,
      signBoard: this._trackGeo(new THREE.BoxGeometry(4.6, 2.3, 0.22)),
      signFace: this._trackGeo(new THREE.PlaneGeometry(4.36, 2.04)),
      signPole: this._trackGeo(new THREE.CylinderGeometry(0.14, 0.18, 2.6, 10)),
      trussChord: this._trackGeo(new THREE.BoxGeometry(ROAD_HALF_WIDTH * 2.35, 0.24, 1.25)),
      trussStrut: this._trackGeo(new THREE.BoxGeometry(0.16, 1.45, 0.16)),
      trussPost: this._trackGeo(new THREE.BoxGeometry(0.66, 4.5, 0.66)),
      trussFooting: this._trackGeo(new THREE.BoxGeometry(0.82, 0.65, 0.82)),
      hazardBar: this._trackGeo(new THREE.BoxGeometry(ROAD_HALF_WIDTH * 2.15, 0.14, 1.28)),
    };
  }

  _createSkyDome() {
    const geo = this._trackGeo(new THREE.SphereGeometry(210, 24, 14));
    const mat = this._trackMat(new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTop: { value: new THREE.Color('#1c5eb0') },
        uMid: { value: new THREE.Color('#7fc2e8') },
        uHorizon: { value: new THREE.Color('#d9ece2') },
        uSunCol: { value: new THREE.Color('#fff0c2') },
        uSunDir: { value: new THREE.Vector3(0.55, 0.56, 0.62).normalize() },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uMid;
        uniform vec3 uHorizon;
        uniform vec3 uSunCol;
        uniform vec3 uSunDir;
        varying vec3 vDir;
        void main() {
          float h = clamp(vDir.y, -0.1, 1.0);
          vec3 col = mix(uHorizon, uMid, smoothstep(-0.02, 0.26, h));
          col = mix(col, uTop, smoothstep(0.22, 0.86, h));
          float sunDot = max(0.0, dot(normalize(vDir), uSunDir));
          float sunHalo = pow(sunDot, 10.0) * 0.26 + pow(sunDot, 160.0) * 0.85;
          col += uSunCol * sunHalo;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    }));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    return { mesh, mat };
  }

  updateSkyDome(biome, blendFactor, rainIntensity = 0) {
    if (!this.skyDome) return;
    const u = this.skyDome.mat.uniforms;
    const k = Math.min(1, blendFactor);
    if (biome.id === 'desert') {
      this._skyTargetTop.set('#d46a22');
      this._skyTargetMid.set('#f5a962');
      this._skyTargetHorizon.set('#ffd9a8');
      this._skyTargetSun.set('#ffe4a0');
    } else if (biome.id === 'arctic') {
      this._skyTargetTop.set('#1a3378');
      this._skyTargetMid.set('#62a8db');
      this._skyTargetHorizon.set('#c4e8fc');
      this._skyTargetSun.set('#e8f6ff');
    } else {
      this._skyTargetTop.set('#1c5eb0');
      this._skyTargetMid.set('#7fc2e8');
      this._skyTargetHorizon.set('#d9ece2');
      this._skyTargetSun.set('#fff0c2');
    }
    if (rainIntensity > 0.01) {
      const r = Math.min(1, rainIntensity);
      this._tmpColor.set('#3d4c5c');
      this._skyTargetTop.lerp(this._tmpColor, r * 0.85);
      this._tmpColor.set('#5e7082');
      this._skyTargetMid.lerp(this._tmpColor, r * 0.82);
      this._tmpColor.set('#7b8a99');
      this._skyTargetHorizon.lerp(this._tmpColor, r * 0.78);
      this._tmpColor.set('#96a8ba');
      this._skyTargetSun.lerp(this._tmpColor, r * 0.90);
    }
    u.uTop.value.lerp(this._skyTargetTop, k);
    u.uMid.value.lerp(this._skyTargetMid, k);
    u.uHorizon.value.lerp(this._skyTargetHorizon, k);
    u.uSunCol.value.lerp(this._skyTargetSun, k);
  }

  _initLooseRockPool() {
    this.looseMesh = new THREE.InstancedMesh(
      this._sharedGeos.looseStone,
      this._sharedMats.rock,
      LOOSE_ROCK_POOL
    );
    this.looseMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.looseMesh.castShadow = false;
    this.looseMesh.receiveShadow = true;
    this.looseMesh.frustumCulled = false;
    if (this.scene) this.scene.add(this.looseMesh);

    this.looseRocks = [];
    this._looseCursor = 0;
    const d = new THREE.Object3D();
    const col = new THREE.Color('#807a72');
    d.position.set(0, -999, 0);
    d.scale.set(0, 0, 0);
    d.updateMatrix();
    for (let i = 0; i < LOOSE_ROCK_POOL; i++) {
      this.looseRocks.push({
        active: false,
        chunkIdx: -999,
        x: 0, y: -999, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0,
        sx: 1, sy: 1, sz: 1,
        radius: 0.2,
        settled: true,
        hitCooldown: 0,
      });
      this.looseMesh.setMatrixAt(i, d.matrix);
      this.looseMesh.setColorAt(i, col);
    }
    this.looseMesh.instanceMatrix.needsUpdate = true;
    if (this.looseMesh.instanceColor) this.looseMesh.instanceColor.needsUpdate = true;
  }

  _createHorizonMountains() {
    const group = new THREE.Group();
    const buildRidge = (sideX, zStart, zEnd, baseW, minH, maxH, colorHex) => {
      const steps = 44;
      const positions = [];
      const indices = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const z = zStart + u * (zEnd - zStart);
        const endFade = Math.min(1, Math.min(u / 0.16, (1 - u) / 0.12));
        const wave = 0.5 + 0.34 * Math.sin(u * 13.0 + sideX * 0.25) + 0.16 * Math.cos(u * 23.0 - sideX * 0.15);
        const h = -6 + (minH + 6 + Math.max(0, Math.min(1, wave)) * (maxH - minH)) * endFade;
        const xBase = sideX;
        const xPeak = sideX + Math.sign(sideX) * baseW * 0.5;
        positions.push(xBase, -8, z);
        positions.push(xPeak, h, z);
      }
      for (let i = 0; i < steps; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        if (sideX < 0) indices.push(a, b, c, b, d, c);
        else indices.push(a, c, b, b, c, d);
      }
      const geo = this._trackGeo(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const mat = this._trackMat(new THREE.MeshStandardMaterial({
        color: colorHex,
        roughness: 0.96,
        metalness: 0.02,
        side: THREE.DoubleSide,
      }));
      this._mountainMaterials.push(mat);
      return new THREE.Mesh(geo, mat);
    };

    // Soft distant forested foothills framing a deep woodland horizon rather than canyon walls
    group.add(
      buildRidge(-76, -90, 210, 44, 9, 20, '#284a2d'),
      buildRidge(76, -90, 210, 44, 9, 20, '#284a2d'),
      buildRidge(-112, -110, 220, 58, 16, 34, '#1f3b25'),
      buildRidge(112, -110, 220, 58, 16, 34, '#1f3b25')
    );

    // Distant far-horizon rolling ridges perpendicular along +Z
    const farGeo = this._trackGeo(new THREE.BufferGeometry());
    const fPos = [];
    const fIdx = [];
    const farSteps = 36;
    for (let i = 0; i <= farSteps; i++) {
      const t = i / farSteps;
      const u = t * 2 - 1;
      const x = u * 145;
      const wave = 0.5 + 0.34 * Math.sin(t * 11.0 + 1.2) + 0.16 * Math.cos(t * 21.0);
      const h = 15 + Math.max(0, Math.min(1, wave)) * 30;
      fPos.push(x, -10, 198);
      fPos.push(x, h, 206);
    }
    for (let i = 0; i < farSteps; i++) {
      const a = i * 2;
      fIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    farGeo.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
    farGeo.setIndex(fIdx);
    farGeo.computeVertexNormals();
    const farMat = this._trackMat(new THREE.MeshStandardMaterial({ color: '#4d6f6a', roughness: 0.98 }));
    this._mountainMaterials.push(farMat);
    group.add(new THREE.Mesh(farGeo, farMat));
    return group;
  }

  _createSkyClouds() {
    const group = new THREE.Group();
    const count = 14;
    for (let i = 0; i < count; i++) {
      const r1 = hash2d(i * 19 + 3, 2.1);
      const r2 = hash2d(i * 19 + 3, 5.7);
      const r3 = hash2d(i * 19 + 3, 8.9);
      const cloud = new THREE.Mesh(this._sharedGeos.cloudCluster, this._sharedMats.cloud);
      const side = i % 2 === 0 ? -1 : 1;
      const baseX = side * (18 + r1 * 88) + (i % 5 === 0 ? -side * 12 : 0);
      const baseY = 27 + r2 * 21;
      const baseZ = -45 + (i / count) * 255;
      const sc = 1.25 + r3 * 1.45;
      cloud.position.set(baseX, baseY, baseZ);
      cloud.scale.set(sc * 1.25, sc * 0.85, sc);
      cloud.rotation.y = (r1 - 0.5) * 0.6;
      cloud.userData = { baseX, baseY, baseZ };
      group.add(cloud);
    }
    return group;
  }

  _acquireFoliageBundle() {
    if (this._foliagePool.length > 0) {
      return this._foliagePool.pop();
    }
    const group = new THREE.Group();
    const g = this._sharedGeos;
    const m = this._sharedMats;

    const grass = new THREE.InstancedMesh(g.grassTuft, m.grassBlade, GRASS_PER_CHUNK);
    grass.receiveShadow = true;
    grass.frustumCulled = false;

    const rocks = new THREE.InstancedMesh(g.rock, m.rock, ROCK_PER_CHUNK);
    rocks.castShadow = false;
    rocks.receiveShadow = true;
    rocks.frustumCulled = false;

    const boulders = new THREE.InstancedMesh(g.boulder, m.boulder, BOULDER_PER_CHUNK);
    boulders.visible = false;
    boulders.castShadow = false;
    boulders.receiveShadow = false;
    boulders.frustumCulled = false;

    const shrubs = new THREE.InstancedMesh(g.shrubBush, m.shrub, SHRUB_PER_CHUNK);
    shrubs.castShadow = false;
    shrubs.receiveShadow = true;
    shrubs.frustumCulled = false;

    const pineCanopies = new THREE.InstancedMesh(g.pineCanopy, m.pineCanopy, PINE_PER_CHUNK);
    pineCanopies.castShadow = false;
    pineCanopies.receiveShadow = true;
    pineCanopies.frustumCulled = false;

    const pineTrunks = new THREE.InstancedMesh(g.treeTrunk, m.treeTrunk, PINE_PER_CHUNK);
    pineTrunks.castShadow = true;
    pineTrunks.frustumCulled = false;

    const broadCanopies = new THREE.InstancedMesh(g.broadCanopy, m.broadCanopy, BROAD_PER_CHUNK);
    broadCanopies.castShadow = false;
    broadCanopies.receiveShadow = true;
    broadCanopies.frustumCulled = false;

    const broadTrunks = new THREE.InstancedMesh(g.broadTrunk, m.treeTrunk, BROAD_PER_CHUNK);
    broadTrunks.castShadow = true;
    broadTrunks.frustumCulled = false;

    const palmCanopies = new THREE.InstancedMesh(g.palmCanopy, m.treeCanopy, PALM_PER_CHUNK);
    palmCanopies.castShadow = false;
    palmCanopies.receiveShadow = true;
    palmCanopies.frustumCulled = false;

    const palmTrunks = new THREE.InstancedMesh(g.palmTrunk, m.treeTrunk, PALM_PER_CHUNK);
    palmTrunks.castShadow = true;
    palmTrunks.frustumCulled = false;

    group.add(grass, rocks, boulders, shrubs, pineCanopies, pineTrunks, broadCanopies, broadTrunks, palmCanopies, palmTrunks);
    return { group, grass, rocks, boulders, shrubs, pineCanopies, pineTrunks, broadCanopies, broadTrunks, palmCanopies, palmTrunks };
  }

  _releaseFoliageBundle(bundle) {
    if (!bundle) return;
    if (bundle.group.parent) bundle.group.parent.remove(bundle.group);
    this._foliagePool.push(bundle);
  }

  _populateFoliageBundle(bundle, startZ, chunkIdx, biome) {
    const endZ = startZ + CHUNK_LENGTH_METERS;
    const d = this._dummy;
    const c = this._tmpColor;

    // 1. Dense animated grass clusters & tropical wildflowers along shoulders & outer slopes
    for (let i = 0; i < GRASS_PER_CHUNK; i++) {
      const r1 = hash2d(chunkIdx * 97 + i, 1.3);
      const r2 = hash2d(chunkIdx * 97 + i, 2.7);
      const r3 = hash2d(chunkIdx * 97 + i, 3.9);
      const z = startZ + r1 * (endZ - startZ);
      if (this.isInTunnelZone(z, 12, 12)) {
        d.position.set(0, -999, z);
        d.scale.set(0, 0, 0);
        d.updateMatrix();
        bundle.grass.setMatrixAt(i, d.matrix);
        continue;
      }
      const side = i % 2 === 0 ? -1 : 1;
      const lat = side * (ROAD_HALF_WIDTH + 0.10 + Math.pow(r2, 0.85) * 5.6);
      const x = this.sampleRoadCenterX(z) + lat;
      const y = this.sampleHeight(x, z);

      d.position.set(x, y - 0.04, z);
      d.rotation.set((r3 - 0.5) * 0.22, r2 * Math.PI * 2, (r1 - 0.5) * 0.22);
      const sx = 0.65 + r3 * 0.85;
      const sy = (0.60 + r2 * 0.90) * (biome.id === 'desert' ? 0.68 : 1.08);
      const sz = 0.65 + hash2d(chunkIdx * 97 + i, 4.4) * 0.85;
      d.scale.set(sx, sy, sz);
      d.updateMatrix();
      bundle.grass.setMatrixAt(i, d.matrix);

      if (biome.id === 'valley') {
        if (i % 19 === 0) c.setHSL(0.13, 0.65, 0.44);
        else c.setHSL(0.27 + r3 * 0.07, 0.48 + r1 * 0.14, 0.19 + r2 * 0.14);
      } else if (biome.id === 'desert') {
        c.setHSL(0.11 + r3 * 0.04, 0.45, 0.42 + r2 * 0.14);
      } else {
        c.setHSL(0.54, 0.32, 0.72 + r2 * 0.16);
      }
      bundle.grass.setColorAt(i, c);
    }
    bundle.grass.instanceMatrix.needsUpdate = true;
    if (bundle.grass.instanceColor) bundle.grass.instanceColor.needsUpdate = true;

    // 2. Subtle embedded cobble stones across road lanes + shoulder gravel pebbles
    for (let i = 0; i < ROCK_PER_CHUNK; i++) {
      const r1 = hash2d(chunkIdx * 53 + i, 4.1);
      const r2 = hash2d(chunkIdx * 53 + i, 5.5);
      const r3 = hash2d(chunkIdx * 53 + i, 6.8);
      const z = startZ + r1 * (endZ - startZ);
      if (this.isInTunnelZone(z, 16, 12)) {
        d.position.set(0, -999, z);
        d.scale.set(0, 0, 0);
        d.updateMatrix();
        bundle.rocks.setMatrixAt(i, d.matrix);
        continue;
      }
      const side = i % 2 === 0 ? -1 : 1;
      const onTrack = i < ROAD_BUMPS_PER_CHUNK && z >= 28;
      const lat = onTrack
        ? (r2 * 2 - 1) * (ROAD_HALF_WIDTH - 1.4)
        : side * (ROAD_HALF_WIDTH + 0.35 + r2 * 6.5);
      const x = this.sampleRoadCenterX(z) + lat;
      const y = this.sampleHeight(x, z);

      const sx = onTrack ? 1.25 + r1 * 0.65 : 0.65 + r1 * 1.10;
      const sy = onTrack ? 0.32 + r2 * 0.20 : 0.42 + r2 * 0.68;
      const sz = onTrack ? 1.25 + r3 * 0.65 : 0.65 + r3 * 1.10;

      d.position.set(x, y + (onTrack ? 0.0 : 0.02), z);
      d.rotation.set(onTrack ? (r1 - 0.5) * 0.16 : r1 * Math.PI, r2 * Math.PI, onTrack ? (r3 - 0.5) * 0.16 : r3 * Math.PI);
      d.scale.set(sx, sy, sz);
      d.updateMatrix();
      bundle.rocks.setMatrixAt(i, d.matrix);

      if (onTrack) {
        this.wheelBumps.push({
          chunkIdx,
          x,
          z,
          baseY: y,
          radius: Math.max(sx, sz) * 0.32,
          height: sy * 0.16 + 0.01,
        });
      }

      if (biome.id === 'desert') c.setHex(0xb88655).offsetHSL(0, 0, (r3 - 0.5) * 0.08);
      else if (biome.id === 'arctic') c.setHex(0xb0bec5).offsetHSL(0, 0, (r3 - 0.5) * 0.1);
      else c.setHex(onTrack ? 0x70685e : 0x6c7270).offsetHSL(0, 0, (r3 - 0.5) * 0.12);
      bundle.rocks.setColorAt(i, c);
    }
    bundle.rocks.instanceMatrix.needsUpdate = true;
    if (bundle.rocks.instanceColor) bundle.rocks.instanceColor.needsUpdate = true;

    // 2a. Roadside colliding boulders intentionally removed so racing stays open and fluid
    d.position.set(0, -999, 0);
    d.scale.set(0, 0, 0);
    d.updateMatrix();
    bundle.boulders.setMatrixAt(0, d.matrix);
    bundle.boulders.instanceMatrix.needsUpdate = true;

    // 2b. Dense roadside tropical fern clusters & forest underbrush
    for (let i = 0; i < SHRUB_PER_CHUNK; i++) {
      const r1 = hash2d(chunkIdx * 71 + i, 13.1);
      const r2 = hash2d(chunkIdx * 71 + i, 14.5);
      const r3 = hash2d(chunkIdx * 71 + i, 15.8);
      const z = startZ + r1 * (endZ - startZ);
      if (this.isInTunnelZone(z, 12, 12)) {
        d.position.set(0, -999, z);
        d.scale.set(0, 0, 0);
        d.updateMatrix();
        bundle.shrubs.setMatrixAt(i, d.matrix);
        continue;
      }
      const side = i % 2 === 0 ? -1 : 1;
      const lat = side * (ROAD_HALF_WIDTH + 1.2 + r2 * 11.5);
      const x = this.sampleRoadCenterX(z) + lat;
      const y = this.sampleHeight(x, z);
      const sc = biome.id === 'desert' ? (0.42 + r3 * 0.42) : (0.92 + r3 * 0.95);

      d.position.set(x, y - 0.08, z);
      d.rotation.set((r1 - 0.5) * 0.12, r2 * Math.PI * 2, (r3 - 0.5) * 0.12);
      d.scale.set(sc * (0.9 + r1 * 0.25), sc * (0.85 + r2 * 0.28), sc * (0.9 + r3 * 0.25));
      d.updateMatrix();
      bundle.shrubs.setMatrixAt(i, d.matrix);

      if (Math.abs(lat) < ROAD_HALF_WIDTH + 5.0) {
        this.shrubSpots.push({ chunkIdx, x, y, z, radius: sc * 0.75, rustleCooldown: 0 });
      }

      if (biome.id === 'valley') c.setHSL(0.27 + r3 * 0.07, 0.54, 0.28 + r2 * 0.14);
      else if (biome.id === 'desert') c.setHSL(0.16 + r3 * 0.04, 0.36, 0.36 + r2 * 0.1);
      else c.setHSL(0.52, 0.30, 0.64 + r2 * 0.14);
      bundle.shrubs.setColorAt(i, c);
    }
    bundle.shrubs.instanceMatrix.needsUpdate = true;
    if (bundle.shrubs.instanceColor) bundle.shrubs.instanceColor.needsUpdate = true;

    // 3. Dense Evergreen Conifers creating a deep lush forest corridor
    for (let i = 0; i < PINE_PER_CHUNK; i++) {
      const r1 = hash2d(chunkIdx * 37 + i, 7.2);
      const r2 = hash2d(chunkIdx * 37 + i, 8.6);
      const r3 = hash2d(chunkIdx * 37 + i, 9.4);
      const z = startZ + r1 * (endZ - startZ);
      const waterAtZ = getWaterCrossingAtZ(z, this.seed);
      const inRiverSpan = waterAtZ && Math.abs(z - waterAtZ.centerZ) < waterAtZ.riverHalf + 3.0;
      if (this.isInTunnelZone(z, 10, 10)) {
        d.position.set(0, -999, z);
        d.scale.set(0, 0, 0);
        d.updateMatrix();
        bundle.pineCanopies.setMatrixAt(i, d.matrix);
        bundle.pineTrunks.setMatrixAt(i, d.matrix);
        continue;
      }
      const side = i % 2 === 0 ? -1 : 1;
      const farTier = i >= PINE_PER_CHUNK - 16;
      const minLat = inRiverSpan ? 18.2 : (ROAD_HALF_WIDTH + 2.8);
      const lat = side * (farTier ? (21.5 + r2 * 14.5) : (minLat + r2 * 10.2));
      const x = this.sampleRoadCenterX(z) + lat;
      const y = this.sampleHeight(x, z);
      const sc = biome.id === 'desert' ? 0.001 : (1.06 + r3 * 0.88) * (farTier ? 1.28 : 1.0);

      d.position.set(x, y - 0.25, z);
      d.rotation.set((r1 - 0.5) * 0.08, r2 * Math.PI * 2, (r3 - 0.5) * 0.08);
      d.scale.set(sc * (0.9 + r1 * 0.22), sc * (0.94 + r2 * 0.30), sc * (0.9 + r3 * 0.22));
      d.updateMatrix();
      bundle.pineCanopies.setMatrixAt(i, d.matrix);
      bundle.pineTrunks.setMatrixAt(i, d.matrix);

      if (biome.id === 'arctic') c.setHSL(0.49, 0.35, 0.58 + r3 * 0.18);
      else c.setHSL(0.32 + r3 * 0.05, 0.44, 0.34 + r2 * 0.14);
      bundle.pineCanopies.setColorAt(i, c);
    }
    bundle.pineCanopies.instanceMatrix.needsUpdate = true;
    bundle.pineTrunks.instanceMatrix.needsUpdate = true;
    if (bundle.pineCanopies.instanceColor) bundle.pineCanopies.instanceColor.needsUpdate = true;

    // 4. Dense Buttress-Root Forest Broadleaf Canopy flanking both sides of the widened woodland trail
    for (let i = 0; i < BROAD_PER_CHUNK; i++) {
      const r1 = hash2d(chunkIdx * 41 + i, 10.1);
      const r2 = hash2d(chunkIdx * 41 + i, 11.7);
      const r3 = hash2d(chunkIdx * 41 + i, 12.3);
      const z = startZ + r1 * (endZ - startZ);
      const waterAtZ = getWaterCrossingAtZ(z, this.seed);
      const inRiverSpan = waterAtZ && Math.abs(z - waterAtZ.centerZ) < waterAtZ.riverHalf + 3.0;
      if (this.isInTunnelZone(z, 10, 10)) {
        d.position.set(0, -999, z);
        d.scale.set(0, 0, 0);
        d.updateMatrix();
        bundle.broadCanopies.setMatrixAt(i, d.matrix);
        bundle.broadTrunks.setMatrixAt(i, d.matrix);
        continue;
      }
      const side = i % 2 === 1 ? -1 : 1;
      const nearCorridor = biome.id === 'valley' && i < 28 && !inRiverSpan;
      const farTier = i >= BROAD_PER_CHUNK - 18;
      const lat = side * (
        nearCorridor
          ? (ROAD_HALF_WIDTH + 2.4 + r2 * 5.8)
          : (farTier ? (21.5 + r2 * 15.0) : ((inRiverSpan ? 18.0 : (ROAD_HALF_WIDTH + 4.8)) + r2 * 9.5))
      );
      const x = this.sampleRoadCenterX(z) + lat;
      const y = this.sampleHeight(x, z);
      const sc = biome.id === 'desert'
        ? (0.45 + r3 * 0.35)
        : (biome.id === 'valley' ? (1.16 + r3 * 0.92) : (0.78 + r3 * 0.62));

      d.position.set(x, y - 0.25, z);
      d.rotation.set((r3 - 0.5) * 0.08, r1 * Math.PI * 2, (r2 - 0.5) * 0.08);
      d.scale.set(sc * (0.9 + r1 * 0.28), sc * (0.9 + r3 * 0.30), sc * (0.9 + r2 * 0.28));
      d.updateMatrix();
      bundle.broadCanopies.setMatrixAt(i, d.matrix);
      bundle.broadTrunks.setMatrixAt(i, d.matrix);

      if (biome.id === 'valley') c.setHSL(0.25 + r3 * 0.08, 0.44 + r1 * 0.14, 0.36 + r2 * 0.16);
      else if (biome.id === 'desert') c.setHSL(0.14, 0.40, 0.48);
      else c.setHSL(0.53, 0.30, 0.74);
      bundle.broadCanopies.setColorAt(i, c);
    }
    bundle.broadCanopies.instanceMatrix.needsUpdate = true;
    bundle.broadTrunks.instanceMatrix.needsUpdate = true;
    if (bundle.broadCanopies.instanceColor) bundle.broadCanopies.instanceColor.needsUpdate = true;

    // 5. Towering Tropical Palm Trees arching along the Jungle Sprint forest edge
    for (let i = 0; i < PALM_PER_CHUNK; i++) {
      const r1 = hash2d(chunkIdx * 47 + i, 16.2);
      const r2 = hash2d(chunkIdx * 47 + i, 17.8);
      const r3 = hash2d(chunkIdx * 47 + i, 18.4);
      const z = startZ + r1 * (endZ - startZ);
      if (biome.id !== 'valley' || this.isInTunnelZone(z, 12, 12)) {
        d.position.set(0, -999, z);
        d.scale.set(0, 0, 0);
        d.updateMatrix();
        bundle.palmCanopies.setMatrixAt(i, d.matrix);
        bundle.palmTrunks.setMatrixAt(i, d.matrix);
        continue;
      }
      const side = i % 2 === 0 ? -1 : 1;
      const lat = side * (ROAD_HALF_WIDTH + 3.2 + r2 * 13.5);
      const x = this.sampleRoadCenterX(z) + lat;
      const y = this.sampleHeight(x, z);
      const sc = 0.92 + r3 * 0.56;

      d.position.set(x, y - 0.25, z);
      d.rotation.set((r3 - 0.5) * 0.08, side > 0 ? Math.PI + (r1 - 0.5) * 0.9 : (r1 - 0.5) * 0.9, (r2 - 0.5) * 0.06);
      d.scale.set(sc, sc * (0.94 + r2 * 0.22), sc);
      d.updateMatrix();
      bundle.palmCanopies.setMatrixAt(i, d.matrix);
      bundle.palmTrunks.setMatrixAt(i, d.matrix);

      c.setHSL(0.27 + r3 * 0.05, 0.54, 0.22 + r2 * 0.09);
      bundle.palmCanopies.setColorAt(i, c);
    }
    bundle.palmCanopies.instanceMatrix.needsUpdate = true;
    bundle.palmTrunks.instanceMatrix.needsUpdate = true;
    if (bundle.palmCanopies.instanceColor) bundle.palmCanopies.instanceColor.needsUpdate = true;
  }

  _spawnLooseRocksForChunk(startZ, chunkIdx, biome) {
    if (!this.looseMesh) return;
    const endZ = startZ + CHUNK_LENGTH_METERS;
    const d = this._dummy;
    const c = this._tmpColor;

    for (let i = 0; i < LOOSE_PER_CHUNK; i++) {
      const r1 = hash2d(chunkIdx * 83 + i, 31.1);
      const r2 = hash2d(chunkIdx * 83 + i, 32.5);
      const r3 = hash2d(chunkIdx * 83 + i, 33.9);
      const z = startZ + 4 + r1 * (endZ - startZ - 6);
      if (z < 14 || this.isInTunnelZone(z, 8, 8)) continue;
      const lat = (r2 * 2 - 1) * (ROAD_HALF_WIDTH + 1.4);
      const x = this.sampleRoadCenterX(z) + lat;
      const y = this.sampleHeight(x, z);

      const idx = this._looseCursor;
      this._looseCursor = (this._looseCursor + 1) % LOOSE_ROCK_POOL;
      const s = this.looseRocks[idx];

      s.active = true;
      s.chunkIdx = chunkIdx;
      s.sx = 0.85 + r1 * 0.85;
      s.sy = 0.65 + r2 * 0.55;
      s.sz = 0.85 + r3 * 0.85;
      s.radius = Math.max(s.sx, s.sz) * 0.16;
      s.x = x;
      s.y = y + s.sy * 0.10;
      s.z = z;
      s.vx = 0; s.vy = 0; s.vz = 0;
      s.rx = r1 * Math.PI; s.ry = r2 * Math.PI * 2; s.rz = r3 * Math.PI;
      s.vrx = 0; s.vry = 0;
      s.settled = true;
      s.hitCooldown = 0;

      d.position.set(s.x, s.y, s.z);
      d.rotation.set(s.rx, s.ry, s.rz);
      d.scale.set(s.sx, s.sy, s.sz);
      d.updateMatrix();
      this.looseMesh.setMatrixAt(idx, d.matrix);

      if (biome.id === 'desert') c.setHex(0xc49565).offsetHSL(0, 0, (r3 - 0.5) * 0.1);
      else if (biome.id === 'arctic') c.setHex(0xb8cad4).offsetHSL(0, 0, (r3 - 0.5) * 0.1);
      else c.setHex(0x888178).offsetHSL(0, 0, (r3 - 0.5) * 0.14);
      this.looseMesh.setColorAt(idx, c);
    }
    this.looseMesh.instanceMatrix.needsUpdate = true;
    if (this.looseMesh.instanceColor) this.looseMesh.instanceColor.needsUpdate = true;
  }

  reset(seedVal = Math.random() * 1000) {
    this.clear();
    this.seed = seedVal;
    this.currentChunkIdx = 0;
    this.currentBiomeId = 'valley_01';
    this.nextFuelZ = FUEL_CAN_INTERVAL_METERS;
    for (let i = -1; i <= 2; i++) this._spawnChunk(i);
    if (this.mountainsGroup) {
      this.mountainsGroup.position.set(0, 0, 0);
    }
    if (this.cloudsGroup) {
      for (const cloud of this.cloudsGroup.children) {
        cloud.position.set(cloud.userData.baseX, cloud.userData.baseY, cloud.userData.baseZ);
      }
    }
    if (this.skyDome) {
      this.skyDome.mesh.position.set(0, 0, 0);
    }
  }

  clear() {
    for (const chunk of this.chunks.values()) this._disposeChunk(chunk);
    this.chunks.clear();
    this.pickups = [];
    this.overheads = [];
    this.obstacles = [];
    this.wheelBumps = [];
    this.shrubSpots = [];
    if (this.tunnelSystem) this.tunnelSystem.clear();
    if (this.looseMesh && this.looseRocks) {
      this._looseCursor = 0;
      this._dummy.position.set(0, -999, 0);
      this._dummy.scale.set(0, 0, 0);
      this._dummy.updateMatrix();
      for (let i = 0; i < this.looseRocks.length; i++) {
        this.looseRocks[i].active = false;
        this.looseMesh.setMatrixAt(i, this._dummy.matrix);
      }
      this.looseMesh.instanceMatrix.needsUpdate = true;
    }
  }

  getTunnelState(z) {
    return getTunnelState(z, this.seed);
  }

  isInTunnelZone(z, padBefore = 0, padAfter = 0) {
    return Boolean(getTunnelAtZ(z, this.seed, padBefore, padAfter));
  }

  sampleRoadCenterX(z) {
    return evalRoadCenterX(z, this.seed);
  }

  sampleRoadTangentYaw(z) {
    return evalRoadTangentYaw(z, this.seed);
  }

  getWaterState(x, z) {
    return evaluateWaterAndMud(x, z, this.seed, this.sampleRoadCenterX(z));
  }

  setRainIntensity(val) {
    this.uRain.value = Math.max(0, Math.min(1, val || 0));
  }

  sampleRoadDip(x, z, latPre = null) {
    if (z <= 24) return 0;
    const lat = latPre !== null ? latPre : (x - this.sampleRoadCenterX(z));
    const absLat = Math.abs(lat);
    if (absLat > ROAD_HALF_WIDTH + 0.8) return 0;

    const blend = Math.min(1, (z - 24) / 36);
    const roadEdge = Math.max(0, 1 - Math.max(0, absLat - (ROAD_HALF_WIDTH - 1.5)) / 2.2);

    // Subtle compacted tire-rut channels across widened lanes
    const rutL = Math.exp(-Math.pow((lat - 2.15) / 1.1, 2));
    const rutR = Math.exp(-Math.pow((lat + 2.15) / 1.1, 2));
    let dip = (rutL + rutR) * 0.048 * roadEdge;

    // Gentle periodic soil depressions
    const cell = Math.floor(z / 18);
    const cellZ = cell * 18 + 4 + hash2d(cell, 71.3) * 10;
    const dz = z - cellZ;
    const r = 1.65 + hash2d(cell, 72.9) * 0.7;
    if (Math.abs(dz) < r) {
      const cellLat = (hash2d(cell, 74.1) * 2 - 1) * (ROAD_HALF_WIDTH - 1.8);
      const dx = lat - cellLat;
      const dSq = dx * dx + dz * dz;
      const rSq = r * r;
      if (dSq < rSq) {
        const u = Math.sqrt(dSq) / r;
        const depth = 0.065 + hash2d(cell, 76.4) * 0.045;
        dip += 0.5 * (1 + Math.cos(u * Math.PI)) * depth * roadEdge;
      }
    }
    return dip * blend * (1 - this.getTunnelState(z).roadMask * 0.9);
  }

  sampleHeight(x, z) {
    if (z <= 12) return 0;
    const b = Math.min(1, (z - 12) / 73);
    const blend = b * b * (3 - 2 * b);
    const dist = Math.max(0, z);
    let amp = 0.72;
    let freq = 0.034;
    if (dist < 380) {
      const t = dist / 380;
      amp = 0.72 + t * 1.45;
      freq = 0.034 + t * 0.009;
    } else if (dist < 1000) {
      const t = (dist - 380) / 620;
      amp = 2.17 + t * 2.7;
      freq = 0.043 + t * 0.010;
    } else {
      const t = Math.min(1, (dist - 1000) / 1500);
      amp = 4.87 + t * 3.4;
      freq = 0.053 + t * 0.009;
    }

    const macro = Math.sin((z + this.seed) * freq) * amp * 0.68 + Math.cos((z + this.seed * 1.7) * freq * 1.75) * amp * 0.32;
    // Progressive smooth jumps past 220m
    let ramp = 0;
    if (dist > 220) {
      const rampScale = Math.min(1, (dist - 220) / 400);
      const phase = z % 125;
      if (phase > 68 && phase <= 88) {
        const u = (phase - 68) / 20;
        ramp = 0.5 * (1 - Math.cos(u * Math.PI)) * amp * 0.34 * rampScale;
      } else if (phase > 88 && phase < 106) {
        const u = (phase - 88) / 18;
        ramp = 0.5 * (1 + Math.cos(u * Math.PI)) * amp * 0.34 * rampScale;
      }
    }

    const cx = this.sampleRoadCenterX(z);
    const lat = x - cx;
    const tState = this.getTunnelState(z);
    const flatRamp = ramp * (1 - tState.heightFlatten * 0.85);
    // Gentle lateral camber/undulation that stays stable at high speed without tipping chassis
    const ripple = Math.sin(z * 0.20) * (lat / ROAD_HALF_WIDTH) * 0.11 * blend * (1 - tState.heightFlatten * 0.65);
    // Smooth wide road embankments gently cradle vehicle on outer shoulders
    const absLat = Math.abs(lat);
    let bank = absLat > ROAD_HALF_WIDTH ? (absLat - ROAD_HALF_WIDTH) * 0.24 : 0;
    if (tState.roadMask > 0.01 && absLat > TUNNEL_CURB_WIDTH) {
      bank *= (1 - tState.roadMask);
      if (tState.inside && z > tState.tunnel.startZ + 4 && z < tState.tunnel.endZ - 4 && absLat > TUNNEL_CURB_WIDTH + 0.9) {
        bank -= 1.65;
      }
    }
    const dip = this.sampleRoadDip(x, z, lat);
    const water = evaluateWaterAndMud(x, z, this.seed, cx);
    const waterDip = water.bedDip * (1 - tState.heightFlatten * 0.85);
    return (macro * (1 - tState.heightFlatten * 0.62) + flatRamp) * blend + ripple + bank - dip - waterDip;
  }

  sampleWheelHeight(x, z) {
    let y = this.sampleHeight(x, z);
    const bumps = this.wheelBumps;
    for (let i = 0, len = bumps.length; i < len; i++) {
      const b = bumps[i];
      const dz = z - b.z;
      if (dz < -b.radius || dz > b.radius) continue;
      const dx = x - b.x;
      if (dx < -b.radius || dx > b.radius) continue;
      const rSq = b.radius * b.radius;
      const dSq = dx * dx + dz * dz;
      if (dSq < rSq) {
        const dome = Math.sqrt(1 - dSq / rSq);
        const bumpY = b.baseY + b.height * dome;
        if (bumpY > y) y = bumpY;
      }
    }
    return y;
  }

  sampleSurfaceNormal(x, z, out = new THREE.Vector3()) {
    const e = 0.35;
    const hL = this.sampleHeight(x - e, z);
    const hR = this.sampleHeight(x + e, z);
    const hB = this.sampleHeight(x, z - e);
    const hF = this.sampleHeight(x, z + e);
    return out.set(hL - hR, 2 * e, hB - hF).normalize();
  }

  setVehicleContext(pos, vel, timeSec) {
    if (pos) {
      this.uCarPos.value.copy(pos);
      if (this.skyDome) {
        this.skyDome.mesh.position.set(pos.x, pos.y * 0.35, pos.z);
      }
    }
    if (vel) this.uCarVel.value.copy(vel);
    if (timeSec !== undefined) this.uTime.value = timeSec;
  }

  updateDynamicRocks(dt, physics, clodPool, biome) {
    if (!this.looseMesh || !this.looseRocks || !physics) return;
    const safeDt = Math.min(dt, 0.05);
    const rocks = this.looseRocks;
    const d = this._dummy;
    const px = physics.pos.x;
    const py = physics.pos.y;
    const pz = physics.pos.z;
    const halfWB = physics.spec.wheelbase * 0.5;
    const halfTW = physics.spec.trackWidth * 0.5;
    const fwdX = physics._fwd.x;
    const fwdZ = physics._fwd.z;
    const rightX = physics._right.x;
    const rightZ = physics._right.z;
    const speed = Math.abs(physics.forwardSpeed);

    // 4 wheel world XZ coordinates computed without heap allocations
    const w0x = px + rightX * halfTW + fwdX * halfWB;
    const w0z = pz + rightZ * halfTW + fwdZ * halfWB;
    const w1x = px - rightX * halfTW + fwdX * halfWB;
    const w1z = pz - rightZ * halfTW + fwdZ * halfWB;
    const w2x = px + rightX * halfTW - fwdX * halfWB;
    const w2z = pz + rightZ * halfTW - fwdZ * halfWB;
    const w3x = px - rightX * halfTW - fwdX * halfWB;
    const w3z = pz - rightZ * halfTW - fwdZ * halfWB;

    let anyDirty = false;
    for (let i = 0; i < rocks.length; i++) {
      const s = rocks[i];
      if (!s.active) continue;
      if (s.hitCooldown > 0) s.hitCooldown = Math.max(0, s.hitCooldown - safeDt);

      // Proximity check against 4 wheels and vehicle center
      if (s.hitCooldown <= 0 && Math.abs(s.z - pz) < 4.0 && Math.abs(s.x - px) < 4.0 && Math.abs(s.y - py) < 2.2) {
        let hitDx = 0;
        let hitDz = 0;
        let hitFound = false;
        const wheelReachSq = (0.68 + s.radius) * (0.68 + s.radius);
        const d0 = (s.x - w0x) * (s.x - w0x) + (s.z - w0z) * (s.z - w0z);
        const d1 = (s.x - w1x) * (s.x - w1x) + (s.z - w1z) * (s.z - w1z);
        const d2 = (s.x - w2x) * (s.x - w2x) + (s.z - w2z) * (s.z - w2z);
        const d3 = (s.x - w3x) * (s.x - w3x) + (s.z - w3z) * (s.z - w3z);
        const dc = (s.x - px) * (s.x - px) + (s.z - pz) * (s.z - pz);

        if (d0 < wheelReachSq) { hitDx = s.x - w0x; hitDz = s.z - w0z; hitFound = true; }
        else if (d1 < wheelReachSq) { hitDx = s.x - w1x; hitDz = s.z - w1z; hitFound = true; }
        else if (d2 < wheelReachSq) { hitDx = s.x - w2x; hitDz = s.z - w2z; hitFound = true; }
        else if (d3 < wheelReachSq) { hitDx = s.x - w3x; hitDz = s.z - w3z; hitFound = true; }
        else if (dc < (1.25 + s.radius) * (1.25 + s.radius)) { hitDx = s.x - px; hitDz = s.z - pz; hitFound = true; }

        if (hitFound && speed > 0.5) {
          const len = Math.max(0.05, Math.hypot(hitDx, hitDz));
          const nx = hitDx / len;
          const nz = hitDz / len;
          const kick = Math.min(15.0, 3.2 + speed * 0.42);
          s.vx = nx * kick - fwdX * speed * 0.22;
          s.vz = nz * kick - fwdZ * speed * 0.22;
          s.vy = 2.2 + Math.min(4.8, speed * 0.14);
          s.vrx = (Math.random() - 0.5) * 14;
          s.vry = (Math.random() - 0.5) * 12;
          s.settled = false;
          s.hitCooldown = 0.22;

          if (clodPool) {
            const pHex = biome?.id === 'arctic' ? '#9eb2bf' : biome?.id === 'desert' ? '#9c7148' : '#5e554d';
            clodPool.emit(s.x, s.y + 0.06, s.z, s.vx * 0.5, s.vy * 0.85, s.vz * 0.5, pHex, 0.72, 0.48);
          }
        }
      }

      if (!s.settled) {
        anyDirty = true;
        s.vy -= 20.5 * safeDt;
        s.x += s.vx * safeDt;
        s.y += s.vy * safeDt;
        s.z += s.vz * safeDt;
        s.rx += s.vrx * safeDt;
        s.ry += s.vry * safeDt;
        const gy = this.sampleHeight(s.x, s.z) + s.sy * 0.10;
        if (s.y <= gy) {
          s.y = gy;
          if (s.vy < -1.8) {
            s.vy = -s.vy * 0.34;
            s.vx *= 0.62;
            s.vz *= 0.62;
            s.vrx *= 0.6;
            s.vry *= 0.6;
          } else {
            s.vy = 0;
            s.vx *= Math.exp(-9.0 * safeDt);
            s.vz *= Math.exp(-9.0 * safeDt);
            s.vrx *= Math.exp(-8.0 * safeDt);
            s.vry *= Math.exp(-8.0 * safeDt);
            if (s.vx * s.vx + s.vz * s.vz < 0.04) {
              s.vx = 0;
              s.vz = 0;
              s.settled = true;
            }
          }
        }
        d.position.set(s.x, s.y, s.z);
        d.rotation.set(s.rx, s.ry, s.rz);
        d.scale.set(s.sx, s.sy, s.sz);
        d.updateMatrix();
        this.looseMesh.setMatrixAt(i, d.matrix);
      }
    }
    if (anyDirty) {
      this.looseMesh.instanceMatrix.needsUpdate = true;
    }

    // Reactive foliage rustle when vehicle brushes past roadside shrubs
    if (clodPool && speed > 3.5 && this.shrubSpots.length > 0) {
      const leafHex = biome?.id === 'arctic' ? '#d8eef7' : biome?.id === 'desert' ? '#9c8a48' : '#4a8f38';
      for (let i = 0; i < this.shrubSpots.length; i++) {
        const sh = this.shrubSpots[i];
        if (sh.rustleCooldown > 0) {
          sh.rustleCooldown = Math.max(0, sh.rustleCooldown - safeDt);
          continue;
        }
        const dx = sh.x - px;
        const dz = sh.z - pz;
        const rSum = 1.65 + sh.radius;
        if (dx * dx + dz * dz < rSum * rSum && Math.abs(sh.y - py) < 2.2) {
          sh.rustleCooldown = 0.75;
          for (let k = 0; k < 3; k++) {
            clodPool.emit(
              sh.x + (Math.random() - 0.5) * 0.4,
              sh.y + 0.35 + Math.random() * 0.35,
              sh.z + (Math.random() - 0.5) * 0.4,
              fwdX * speed * 0.2 + (Math.random() - 0.5) * 2.4,
              1.6 + Math.random() * 2.2,
              fwdZ * speed * 0.2 + (Math.random() - 0.5) * 2.4,
              leafHex,
              0.68,
              0.52
            );
          }
        }
      }
    }
  }

  updateAroundZ(playerZ) {
    const idx = Math.floor(playerZ / CHUNK_LENGTH_METERS);
    while (idx > this.currentChunkIdx) {
      const oldIdx = this.currentChunkIdx - 1;
      if (this.chunks.has(oldIdx)) {
        this._disposeChunk(this.chunks.get(oldIdx));
        this.chunks.delete(oldIdx);
      }
      this.currentChunkIdx += 1;
      this._spawnChunk(this.currentChunkIdx + 2);
    }

    if (this.mountainsGroup) {
      this.mountainsGroup.position.z = playerZ;
      this.mountainsGroup.position.x = this.sampleRoadCenterX(playerZ) * 0.45;
      const biome = getBiomeAtDistance(Math.max(0, playerZ));
      const mtCol = biome.id === 'desert' ? '#9e6b4d' : biome.id === 'arctic' ? '#6d8ca8' : '#39574e';
      this._tmpColor.set(mtCol);
      for (const mat of this._mountainMaterials) mat.color.lerp(this._tmpColor, 0.04);
    }

    if (this.cloudsGroup) {
      for (const cloud of this.cloudsGroup.children) {
        while (cloud.position.z < playerZ - 65) cloud.position.z += 260;
      }
    }

    this.pickups = this.pickups.filter((p) => (!p.collected || p.collecting) && p.chunkIdx >= this.currentChunkIdx - 1);
    this.overheads = this.overheads.filter((o) => o.chunkIdx >= this.currentChunkIdx - 1);
    this.obstacles = this.obstacles.filter((o) => o.chunkIdx >= this.currentChunkIdx - 1);
    this.wheelBumps = this.wheelBumps.filter((b) => b.chunkIdx >= this.currentChunkIdx - 1);
    this.shrubSpots = this.shrubSpots.filter((s) => s.chunkIdx >= this.currentChunkIdx - 1);
    if (this.tunnelSystem) this.tunnelSystem.cleanupBeforeChunk(this.currentChunkIdx - 1);
    if (this.looseMesh && this.looseRocks) {
      let hid = false;
      this._dummy.position.set(0, -999, 0);
      this._dummy.scale.set(0, 0, 0);
      this._dummy.updateMatrix();
      for (let i = 0; i < this.looseRocks.length; i++) {
        const lr = this.looseRocks[i];
        if (lr.active && lr.chunkIdx < this.currentChunkIdx - 1) {
          lr.active = false;
          this.looseMesh.setMatrixAt(i, this._dummy.matrix);
          hid = true;
        }
      }
      if (hid) this.looseMesh.instanceMatrix.needsUpdate = true;
    }
  }

  animatePickups(timeSec, dt = 0.016, carPos = null) {
    this.uTime.value = timeSec;
    if (this.cloudsGroup) {
      const clouds = this.cloudsGroup.children;
      for (let i = 0; i < clouds.length; i++) {
        const cloud = clouds[i];
        cloud.position.x = cloud.userData.baseX + Math.sin(timeSec * 0.14 + i * 0.9) * 3.8;
        cloud.position.y = cloud.userData.baseY + Math.cos(timeSec * 0.22 + i * 1.3) * 0.45;
      }
    }
    const safeDt = Math.min(dt, 0.05);
    for (let i = 0; i < this.pickups.length; i++) {
      const p = this.pickups[i];
      if (p.collecting) {
        p.collectT = Math.min(1.0, p.collectT + safeDt / 0.28);
        const t = p.collectT;
        const ease = 1 - Math.pow(1 - t, 2);
        const tx = carPos ? carPos.x : p.startX;
        const ty = carPos ? carPos.y + 0.65 : p.startY + 1.0;
        const tz = carPos ? carPos.z : p.startZ;
        p.mesh.position.set(
          p.startX + (tx - p.startX) * ease,
          p.startY + (ty - p.startY) * ease + Math.sin(t * Math.PI) * 0.95,
          p.startZ + (tz - p.startZ) * ease
        );
        p.mesh.rotation.y += safeDt * 18.0;
        const sc = Math.max(0.06, 1.0 - t * 0.92);
        p.mesh.scale.set(sc, sc, sc);
        if (t >= 1.0) {
          p.collecting = false;
          p.mesh.visible = false;
        }
        continue;
      }
      if (p.collected) continue;
      p.mesh.rotation.y = timeSec * (p.type === 'coin' ? 2.9 : 1.7);
      p.mesh.position.y = p.baseY + Math.sin(timeSec * 3.5 + p.z) * 0.14;
      if (p.glow) {
        const pulse = 0.88 + Math.sin(timeSec * 5.2 + p.z) * 0.18;
        p.glow.scale.set(pulse, pulse, 1);
      }
    }
  }

  _spawnChunk(chunkIdx) {
    const group = new THREE.Group();
    const startZ = chunkIdx * CHUNK_LENGTH_METERS;
    const endZ = startZ + CHUNK_LENGTH_METERS;
    const biome = getBiomeAtDistance(Math.max(0, startZ + CHUNK_LENGTH_METERS * 0.5));
    const mesh = this._buildChunkGeometry(startZ, endZ, biome);
    group.add(mesh);

    let foliageBundle = null;
    if (chunkIdx >= -1) {
      foliageBundle = this._acquireFoliageBundle();
      this._populateFoliageBundle(foliageBundle, startZ, chunkIdx, biome);
      group.add(foliageBundle.group);
    }
    if (chunkIdx >= 0) {
      this._spawnLooseRocksForChunk(startZ, chunkIdx, biome);
      this._populateGiantProps(group, startZ, chunkIdx, biome);
      this._populatePickupsAndArches(group, startZ, endZ, chunkIdx, biome);
      this._populateWaterCrossings(group, startZ, endZ);
      if (this.tunnelSystem) {
        this.tunnelSystem.buildForChunk(
          group, startZ, endZ, chunkIdx, this.seed,
          (z) => this.sampleRoadCenterX(z),
          (x, z) => this.sampleHeight(x, z),
          biome, this.obstacles, this.overheads
        );
      }
    }

    this.scene.add(group);
    this.chunks.set(chunkIdx, { chunkIdx, group, mesh, foliageBundle });
  }

  _populateWaterCrossings(group, startZ, endZ) {
    const midZ = (startZ + endZ) * 0.5;
    const candidates = [
      getWaterCrossingAtZ(startZ + 8, this.seed),
      getWaterCrossingAtZ(midZ, this.seed),
      getWaterCrossingAtZ(endZ - 8, this.seed),
    ];
    const seen = new Set();
    for (const c of candidates) {
      if (!c || seen.has(c.index)) continue;
      seen.add(c.index);
      if (c.centerZ < startZ || c.centerZ >= endZ) continue;

      const z0 = c.centerZ - c.riverHalf * 1.02;
      const z1 = c.centerZ + c.riverHalf * 1.02;
      const stepsZ = 14;
      const colsX = 14;
      const positions = [];
      const uvs = [];
      const indices = [];

      for (let iz = 0; iz <= stepsZ; iz++) {
        const z = z0 + (iz / stepsZ) * (z1 - z0);
        const cx = this.sampleRoadCenterX(z);
        const roadCenterWaterEval = evaluateWaterAndMud(cx, z, this.seed, cx);
        const dryRoadY = this.sampleHeight(cx, z) + roadCenterWaterEval.bedDip;
        const localWaterY = dryRoadY - 0.14;
        const edgeZ = iz === 0 || iz === stepsZ;

        for (let ix = 0; ix <= colsX; ix++) {
          const lat = ((ix / colsX) * 2 - 1) * 18.0;
          const x = cx + lat;
          const groundY = this.sampleHeight(x, z);
          const wEval = evaluateWaterAndMud(x, z, this.seed, cx);
          const edgeX = ix === 0 || ix === colsX;
          // Keep water tucked cleanly inside the carved riverbed so edges never protrude above hills
          let vy = localWaterY;
          if (edgeZ || edgeX || wEval.waterFactor < 0.04) {
            vy = Math.min(localWaterY, groundY - 0.14);
          } else {
            vy = Math.min(localWaterY, groundY + Math.max(0.06, wEval.depth * 0.92));
          }
          positions.push(x, vy, z);
          uvs.push(ix / colsX, iz / stepsZ);
        }
      }
      const stride = colsX + 1;
      for (let iz = 0; iz < stepsZ; iz++) {
        for (let ix = 0; ix < colsX; ix++) {
          const a = iz * stride + ix;
          const b = a + 1;
          const cc = a + stride;
          const d = cc + 1;
          indices.push(a, cc, b, b, cc, d);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, this._sharedMats.water);
      mesh.userData.chunkOwnedGeo = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }

  _buildChunkGeometry(startZ, endZ, biome) {
    const stepsZ = 64;
    const colsX = 18;
    const positions = [];
    const uvs = [];
    const tunnelUvs = [];
    const colors = [];
    const roadMasks = [];
    const tunnelMasks = [];
    const mudMasks = [];
    const indices = [];

    for (let iz = 0; iz <= stepsZ; iz++) {
      const z = startZ + (iz / stepsZ) * (endZ - startZ);
      const cx = this.sampleRoadCenterX(z);
      const tState = this.getTunnelState(z);
      for (let ix = 0; ix <= colsX; ix++) {
        const u = (ix / colsX) * 2 - 1;
        // Concentrate vertex density across the road & ruts while keeping wide hill shoulders
        const lat = Math.sign(u) * (Math.abs(u) * 0.45 + Math.pow(Math.abs(u), 2.15) * 0.55) * SHOULDER_HALF_WIDTH;
        const x = cx + lat;
        const y = this.sampleHeight(x, z);
        const dip = this.sampleRoadDip(x, z, lat);
        const waterEval = evaluateWaterAndMud(x, z, this.seed, cx);
        positions.push(x, y, z);
        uvs.push(lat * 0.14 + 0.5, z * 0.14);
        tunnelUvs.push(lat / (TUNNEL_CURB_WIDTH * 2.0) + 0.5, z * 0.09);

        const aLat = Math.abs(lat);
        // Smooth vertex splat weight (1 = dirt road core, 0 = outer grass/shoulder)
        const mask = Math.max(0, Math.min(1, 1 - (aLat - (ROAD_HALF_WIDTH - 1.1)) / 2.0));
        roadMasks.push(mask);
        const latFlat = aLat <= TUNNEL_CURB_WIDTH + 0.9 ? 1.0 : Math.max(0, 1 - (aLat - (TUNNEL_CURB_WIDTH + 0.9)) / 1.4);
        tunnelMasks.push(tState.roadMask * latFlat);
        mudMasks.push(Math.min(1, waterEval.mudFactor + waterEval.waterFactor * 0.65));

        // Ambient occlusion darkening inside road potholes, ruts & ditch border
        const ditchAO = Math.exp(-Math.pow((aLat - (ROAD_HALF_WIDTH + 0.8)) / 1.4, 2)) * 0.10;
        const dipAO = Math.min(0.24, dip * 0.95);
        const shade = Math.max(0.68, Math.min(1.04, 0.94 + y * 0.008 - dipAO - ditchAO));
        colors.push(shade, shade, shade);
      }
    }

    const rowStride = colsX + 1;
    for (let iz = 0; iz < stepsZ; iz++) {
      for (let ix = 0; ix < colsX; ix++) {
        const a = iz * rowStride + ix;
        const b = a + 1;
        const c = a + rowStride;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('aTunnelUv', new THREE.Float32BufferAttribute(tunnelUvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aRoadMask', new THREE.Float32BufferAttribute(roadMasks, 1));
    geo.setAttribute('aTunnelMask', new THREE.Float32BufferAttribute(tunnelMasks, 1));
    geo.setAttribute('aMudMask', new THREE.Float32BufferAttribute(mudMasks, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = this._biomeTerrainMats[biome.id] || this._biomeTerrainMats.valley;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    return mesh;
  }

  _populateGiantProps(group, startZ, chunkIdx, biome) {
    // Natural outer forest details & Toxa Ai Studio banners safely clear of widened road without fatal barriers
    for (let i = 0; i < 8; i++) {
      const z = startZ + 6 + i * 9.2;
      if (this.isInTunnelZone(z, 24, 16)) continue;
      const side = i % 2 === 0 ? -1 : 1;
      const offset = ROAD_HALF_WIDTH + 5.6 + ((chunkIdx * 7 + i * 3) % 5) * 1.6;
      const x = this.sampleRoadCenterX(z) + side * offset;
      const y = this.sampleHeight(x, z);

      let prop;

      // Prominent "Toxa Ai Studio" roadside billboards on alternating left/right forest clearings
      if (i === 2 || i === 6) {
        const signSide = (chunkIdx + (i === 2 ? 0 : 1)) % 2 === 0 ? -1 : 1;
        const signX = this.sampleRoadCenterX(z) + signSide * (ROAD_HALF_WIDTH + 5.85);
        const signY = this.sampleHeight(signX, z);
        prop = new THREE.Group();
        const pole = new THREE.Mesh(this._sharedGeos.signPole, this._sharedMats.signPole);
        pole.position.y = 1.3;
        const board = new THREE.Mesh(this._sharedGeos.signBoard, this._sharedMats.signFrame);
        board.position.y = 3.65;
        const faceFront = new THREE.Mesh(this._sharedGeos.signFace, this._sharedMats.toxaSign);
        faceFront.position.set(0, 3.65, 0.125);
        const faceBack = new THREE.Mesh(this._sharedGeos.signFace, this._sharedMats.toxaSign);
        faceBack.position.set(0, 3.65, -0.125);
        faceBack.rotation.y = Math.PI;
        prop.add(pole, board, faceFront, faceBack);
        prop.position.set(signX, signY, z);
        prop.rotation.y = Math.PI + signSide * 0.28;
        prop.traverse((c) => { if (c.isMesh) { c.castShadow = true; c.receiveShadow = true; } });
        group.add(prop);
        continue;
      }

      if (biome.id === 'valley') {
        if (i % 4 === 0) {
          prop = new THREE.Group();
          const log = new THREE.Mesh(this._sharedGeos.fallenLog, this._sharedMats.woodDark);
          log.position.y = 0.44;
          const mossPatchA = new THREE.Mesh(this._sharedGeos.boulder, this._sharedMats.moss);
          mossPatchA.scale.set(1.3, 0.45, 0.85);
          mossPatchA.position.set(-0.6, 0.78, 0);
          const mossPatchB = new THREE.Mesh(this._sharedGeos.shrubBush, this._sharedMats.moss);
          mossPatchB.scale.set(0.85, 0.85, 0.85);
          mossPatchB.position.set(0.8, 0.72, 0.12);
          prop.add(log, mossPatchA, mossPatchB);
          prop.rotation.y = side * 0.55 + (chunkIdx + i) * 0.35;
        } else if (i % 4 === 1) {
          prop = new THREE.Group();
          const rockLow = new THREE.Mesh(this._sharedGeos.boulder, this._sharedMats.woodDark);
          rockLow.scale.set(1.9, 1.5, 1.8);
          rockLow.position.y = 0.62;
          const rockMid = new THREE.Mesh(this._sharedGeos.boulder, this._sharedMats.concrete);
          rockMid.scale.set(1.45, 1.35, 1.45);
          rockMid.position.set(0.1, 1.55, -0.05);
          const capMoss = new THREE.Mesh(this._sharedGeos.shrubBush, this._sharedMats.moss);
          capMoss.scale.set(1.35, 1.25, 1.35);
          capMoss.position.set(0.05, 2.05, 0);
          prop.add(rockLow, rockMid, capMoss);
          prop.rotation.y = (i * 0.65) % Math.PI;
        } else if (i % 4 === 2) {
          prop = new THREE.Group();
          const stump = new THREE.Mesh(this._sharedGeos.broadTrunk, this._sharedMats.woodDark);
          stump.scale.set(1.35, 0.52, 1.35);
          const fernCrown = new THREE.Mesh(this._sharedGeos.shrubBush, this._sharedMats.moss);
          fernCrown.scale.set(1.65, 1.45, 1.65);
          fernCrown.position.y = 1.45;
          prop.add(stump, fernCrown);
          prop.rotation.y = (chunkIdx * 1.3 + i) % (Math.PI * 2);
        } else {
          prop = new THREE.Group();
          const rockA = new THREE.Mesh(this._sharedGeos.boulder, this._sharedMats.boulder);
          rockA.scale.set(1.85, 1.65, 1.75);
          rockA.position.y = 0.68;
          const mossTop = new THREE.Mesh(this._sharedGeos.shrubBush, this._sharedMats.moss);
          mossTop.scale.set(1.35, 1.15, 1.35);
          mossTop.position.set(0, 1.15, 0);
          prop.add(rockA, mossTop);
          prop.rotation.y = (i * 1.1) % (Math.PI * 2);
        }
      } else if (biome.id === 'desert') {
        const isCactus = i % 2 === 0;
        prop = new THREE.Mesh(isCactus ? this._sharedGeos.blade : this._sharedGeos.boulder, isCactus ? this._sharedMats.cactus : this._sharedMats.woodDark);
        prop.position.y = isCactus ? 1.6 : 0.95;
        prop.scale.set(isCactus ? 1.2 : 2.1, isCactus ? 1.35 : 1.7, isCactus ? 1.2 : 1.9);
      } else {
        prop = new THREE.Mesh(this._sharedGeos.crystal, this._sharedMats.iceCrystal);
        prop.position.y = 2.1;
        prop.rotation.z = side * 0.14;
      }

      prop.position.x = x;
      prop.position.z = z;
      prop.position.y += y;
      prop.traverse((c) => { if (c.isMesh) { c.castShadow = true; c.receiveShadow = true; } });
      group.add(prop);
    }
  }

  _createCoinMesh() {
    const g = this._sharedGeos;
    const m = this._sharedMats;
    const group = new THREE.Group();

    const disc = new THREE.Mesh(g.coinDisc, m.coin);
    disc.castShadow = true;
    const rim = new THREE.Mesh(g.coinRim, m.coinRim);
    rim.castShadow = true;
    const emblem = new THREE.Mesh(g.coinEmblem, m.coinRim);
    const glow = new THREE.Mesh(g.pickupGlow, m.coinGlint);
    glow.position.set(0, 0, 0.02);

    group.add(disc, rim, emblem, glow);
    return { group, glow };
  }

  _createFuelCanMesh() {
    const g = this._sharedGeos;
    const m = this._sharedMats;
    const group = new THREE.Group();

    const body = new THREE.Mesh(g.jerryBody, m.fuel);
    body.castShadow = true;
    body.receiveShadow = true;
    const stripe = new THREE.Mesh(g.jerryStripe, m.fuelCap);
    const ribA = new THREE.Mesh(g.jerryRib, m.fuel);
    ribA.rotation.z = 0.62;
    const ribB = new THREE.Mesh(g.jerryRib, m.fuel);
    ribB.rotation.z = -0.62;

    // Top carry handle arch
    const handleBar = new THREE.Mesh(g.jerryHandleBar, m.fuelHandle);
    handleBar.position.set(-0.08, 0.45, 0);
    const postL = new THREE.Mesh(g.jerryHandlePost, m.fuelHandle);
    postL.position.set(-0.21, 0.40, 0);
    const postR = new THREE.Mesh(g.jerryHandlePost, m.fuelHandle);
    postR.position.set(0.05, 0.40, 0);

    // Fill neck, yellow screw cap & nozzle spout
    const neck = new THREE.Mesh(g.jerryNeck, m.fuel);
    neck.position.set(0.19, 0.41, 0);
    neck.rotation.z = -0.32;
    const cap = new THREE.Mesh(g.jerryCap, m.fuelCap);
    cap.position.set(0.22, 0.48, 0);
    cap.rotation.z = -0.32;
    const spout = new THREE.Mesh(g.jerrySpout, m.fuelCap);
    spout.position.set(0.26, 0.56, 0);
    spout.rotation.z = -0.52;

    const glow = new THREE.Mesh(g.pickupGlow, m.fuelGlow);
    glow.scale.set(1.25, 1.25, 1);

    group.add(body, stripe, ribA, ribB, handleBar, postL, postR, neck, cap, spout, glow);
    return { group, glow };
  }

  _populatePickupsAndArches(group, startZ, endZ, chunkIdx, biome) {
    // Curved 3D gold coin arc across lateral road lanes
    const arcBaseZ = startZ + 22 + (chunkIdx % 2) * 14;
    for (let i = 0; i < 5; i++) {
      const z = arcBaseZ + i * 3.4;
      if (z < 18) continue;
      const lat = Math.sin(chunkIdx * 1.9 + i * 0.45) * (ROAD_HALF_WIDTH * 0.55);
      const x = this.sampleRoadCenterX(z) + lat;
      const y = this.sampleHeight(x, z) + 0.90 + (i === 2 ? 0.5 : 0);
      const { group: coin, glow } = this._createCoinMesh();
      coin.position.set(x, y, z);
      group.add(coin);
      this.pickups.push({
        type: 'coin',
        mesh: coin,
        glow,
        baseY: y,
        x,
        z,
        chunkIdx,
        collected: false,
        collecting: false,
        collectT: 0,
        startX: x,
        startY: y,
        startZ: z,
      });
    }

    // Realistic 3D Fuel Jerrycan at configured FUEL_CAN_INTERVAL_METERS intervals
    while (this.nextFuelZ >= startZ && this.nextFuelZ < endZ) {
      const fz = this.nextFuelZ;
      const fx = this.sampleRoadCenterX(fz);
      const fy = this.sampleHeight(fx, fz) + 1.0;
      const { group: can, glow } = this._createFuelCanMesh();
      can.position.set(fx, fy, fz);
      group.add(can);
      this.pickups.push({
        type: 'fuel',
        mesh: can,
        glow,
        baseY: fy,
        x: fx,
        z: fz,
        chunkIdx,
        collected: false,
        collecting: false,
        collectT: 0,
        startX: fx,
        startY: fy,
        startZ: fz,
      });
      this.nextFuelZ += FUEL_CAN_INTERVAL_METERS;
    }
  }

  _disposeChunk(chunk) {
    if (chunk.foliageBundle) {
      this._releaseFoliageBundle(chunk.foliageBundle);
    }
    chunk.group.traverse((c) => {
      if (c.isMesh && c.userData?.chunkOwnedGeo && c.geometry) {
        c.geometry.dispose();
      }
    });
    this.scene.remove(chunk.group);
    chunk.mesh.geometry.dispose();
  }

  dispose() {
    this.clear();
    if (this.tunnelSystem) this.tunnelSystem.dispose();
    if (this.skyDome?.mesh) {
      this.scene.remove(this.skyDome.mesh);
    }
    if (this.looseMesh) {
      this.scene.remove(this.looseMesh);
      this.looseMesh.dispose();
    }
    if (this.mountainsGroup) {
      this.scene.remove(this.mountainsGroup);
    }
    if (this.cloudsGroup) {
      this.scene.remove(this.cloudsGroup);
    }
    for (const bundle of this._foliagePool) {
      bundle.grass.dispose();
      bundle.rocks.dispose();
      bundle.boulders.dispose();
      bundle.shrubs.dispose();
      bundle.pineCanopies.dispose();
      bundle.pineTrunks.dispose();
      bundle.broadCanopies.dispose();
      bundle.broadTrunks.dispose();
      bundle.palmCanopies.dispose();
      bundle.palmTrunks.dispose();
    }
    this._foliagePool = [];
    for (const g of this._geos) g.dispose();
    for (const m of this._mats) m.dispose();
    for (const t of this._texs) t.dispose();
  }
}
