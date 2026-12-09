import * as THREE from 'three';
import { getEffectiveStats } from '../config/catalog.js';
import { DriverRagdoll } from './driverRagdoll.js';

function hash1d(n) {
  const s = Math.sin(n * 127.1 + 31.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Builds and animates an open-top 3D off-road convertible/buggy with:
 * - Tubular steel roll cage & mud-splattered painted body panels
 * - Exposed rear engine bay (cylinder heads, air filter, braided hoses, glowing exhaust cores)
 * - Turning 3D steering wheel, live speedometer, seats, shifter, and DriverRagdoll
 * - Knobby off-road tires with deep-dish beadlock rims & zero-gap telescoping dampers
 * - Volumetric gradient-alpha headlight beams + unshadowed forward SpotLight
 */
export class ConvertibleCarModel {
  constructor(vehicleId = 'landcruiser', upgrades = {}, options = {}) {
    this.spec = {
      ...getEffectiveStats(vehicleId, upgrades),
      ...(options.colorOverride ? { primaryColor: options.colorOverride } : {}),
      ...(options.accentOverride ? { accentColor: options.accentOverride } : {}),
      ...(options.plateText ? { plateText: options.plateText } : {}),
    };
    this.lightweight = Boolean(options.lightweight);
    this.root = new THREE.Group();
    this.chassisGroup = new THREE.Group();
    this.root.add(this.chassisGroup);

    this._geos = [];
    this._mats = [];
    this._texs = [];
    this.wheels = []; // [FL, FR, RL, RR]
    this.exhaustFlames = [];
    this.exhaustCoreMat = null;
    this.headlightCones = [];
    this.headlightBeamMat = null;
    this.headlightMat = null;
    this.headlightSpot = null;
    this.headlightBounce = null;
    this.headlightLevel = 0;
    this.wheelSpinAngle = 0;
    this._flameTime = 0;

    // Cockpit anchor relative to chassis
    this.hoodCamAnchor = new THREE.Object3D();

    // Scratch vectors for ground contact AO shadow decal
    this._aoNormal = new THREE.Vector3(0, 1, 0);
    this._aoFwd = new THREE.Vector3(0, 0, 1);
    this._aoRight = new THREE.Vector3(1, 0, 0);
    this._aoRotMat = new THREE.Matrix4();

    this._buildConvertible();
    this._buildContactShadow();
  }

  _trackGeo(g) { this._geos.push(g); return g; }
  _trackMat(m) { this._mats.push(m); return m; }
  _trackTex(t) { this._texs.push(t); return t; }

  _makeCanvasTex(w, h, drawFn, { srgb = true, repeatX = 1, repeatY = 1 } = {}) {
    if (typeof document === 'undefined' || !document.createElement) {
      const dt = new THREE.DataTexture(new Uint8Array([190, 190, 190, 255]), 1, 1);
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
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return this._trackTex(tex);
  }

  _createBodyPaintTextures(baseHex, bodyType = 'convertible') {
    const cleanFinish = bodyType === 'suv' || bodyType === 'trophy';
    const paintMap = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = baseHex;
      ctx.fillRect(0, 0, w, h);

      // Subtle metallic flake speckle
      for (let i = 0; i < 280; i++) {
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)';
        ctx.fillRect(hash1d(i * 3) * w, hash1d(i * 5) * h, 2, 2);
      }

      if (!cleanFinish) {
        // Worn metallic edge scratches for classic open buggies
        ctx.strokeStyle = 'rgba(220, 230, 238, 0.32)';
        ctx.lineWidth = 3;
        ctx.strokeRect(4, 4, w - 8, h - 8);
        for (let i = 0; i < 16; i++) {
          const sx = hash1d(i * 11) * w;
          const sy = hash1d(i * 13) * h;
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx + (hash1d(i * 17) - 0.5) * 28, sy + (hash1d(i * 19) - 0.5) * 14);
          ctx.stroke();
        }
        // Mud splatter concentrations for off-road buggies
        for (let i = 0; i < 120; i++) {
          const x = hash1d(i * 7 + 2) * w;
          const y = h * 0.58 + hash1d(i * 9 + 4) * (h * 0.42);
          const r = 2 + hash1d(i * 13 + 1) * 8;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = i % 3 === 0 ? 'rgba(92, 62, 36, 0.62)' : 'rgba(122, 84, 50, 0.48)';
          ctx.fill();
        }
      } else {
        // Sleek satin clearcoat + very light micro trail dust on lower edge only
        for (let i = 0; i < 45; i++) {
          const x = hash1d(i * 7 + 2) * w;
          const y = h * 0.85 + hash1d(i * 9 + 4) * (h * 0.15);
          const r = 1.5 + hash1d(i * 13 + 1) * 3.5;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(115, 84, 54, 0.28)';
          ctx.fill();
        }
      }
    }, { srgb: true });

    const paintRough = this._makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = cleanFinish ? '#5a5a5a' : '#4c4c4c';
      ctx.fillRect(0, 0, w, h);
      if (!cleanFinish) {
        for (let i = 0; i < 120; i++) {
          const x = hash1d(i * 7 + 2) * w;
          const y = h * 0.58 + hash1d(i * 9 + 4) * (h * 0.42);
          const r = 2 + hash1d(i * 13 + 1) * 8;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fillStyle = '#e0e0e0';
          ctx.fill();
        }
      }
    }, { srgb: false });

    const rubberBump = this._makeCanvasTex(128, 128, (ctx, w, h) => {
      ctx.fillStyle = '#606060';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#e8e8e8';
      for (let y = 0; y < h; y += 16) {
        ctx.fillRect(6, y, w * 0.36, 9);
        ctx.fillRect(w * 0.58, y + 8, w * 0.36, 9);
      }
    }, { srgb: false, repeatX: 3, repeatY: 2 });

    return { paintMap, paintRough, rubberBump };
  }

  _createDashTexture() {
    return this._makeCanvasTex(256, 96, (ctx) => {
      ctx.fillStyle = '#11161d';
      ctx.fillRect(0, 0, 256, 96);

      const drawDial = (cx, cy, r, label, accent) => {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = '#070b10';
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = accent;
        ctx.stroke();

        ctx.strokeStyle = '#90a4ae';
        ctx.lineWidth = 2;
        for (let i = 0; i <= 8; i++) {
          const a = Math.PI * 0.78 + (i / 8) * Math.PI * 1.44;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a) * (r - 9), cy + Math.sin(a) * (r - 9));
          ctx.lineTo(cx + Math.cos(a) * (r - 3), cy + Math.sin(a) * (r - 3));
          ctx.stroke();
        }
        ctx.fillStyle = '#cfd8dc';
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(label, cx, cy + 16);
      };

      drawDial(54, 48, 34, 'KM/H', '#4fc3f7');
      drawDial(202, 48, 34, 'RPM', '#ff7043');

      ctx.fillStyle = '#0d2229';
      ctx.fillRect(98, 22, 60, 52);
      ctx.strokeStyle = '#00e5ff';
      ctx.lineWidth = 2;
      ctx.strokeRect(98, 22, 60, 52);
      ctx.fillStyle = '#00e676';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('TURBO', 128, 44);
      ctx.fillStyle = '#ffca28';
      ctx.fillText('ACTIVE', 128, 60);
    }, { srgb: true });
  }

  _addTubeSegment(points, radius, mat, radialSegs = 8) {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2])));
    const geo = this._trackGeo(new THREE.TubeGeometry(curve, Math.max(8, points.length * 6), radius, radialSegs, false));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.chassisGroup.add(mesh);
    return mesh;
  }

  _buildConvertible() {
    const s = this.spec;
    const isFormula = s.id === 'formula';
    const seatX = isFormula ? 0.0 : s.chassisWidth * 0.21;
    const tex = this._createBodyPaintTextures(s.primaryColor, s.bodyType);
    const isSuv = s.bodyType === 'suv';
    const isTrophy = s.bodyType === 'trophy';

    const useSimplePbr = Boolean(this.lightweight);
    const paintMat = this._trackMat((!useSimplePbr && (isSuv || isTrophy))
      ? new THREE.MeshPhysicalMaterial({
          map: tex.paintMap,
          roughnessMap: tex.paintRough,
          metalness: isSuv ? 0.62 : 0.45,
          roughness: isSuv ? 0.34 : 0.42,
          clearcoat: 0.92,
          clearcoatRoughness: 0.14,
        })
      : new THREE.MeshStandardMaterial({
          map: tex.paintMap,
          roughnessMap: tex.paintRough,
          metalness: isSuv ? 0.56 : 0.45,
          roughness: isSuv ? 0.38 : 0.65,
        }));
    const accentMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: s.accentColor, metalness: 0.42, roughness: 0.28,
    }));
    const satinCageMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#1b1f24', metalness: 0.72, roughness: 0.38,
    }));
    const darkMetalMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#1e242b', metalness: 0.65, roughness: 0.42,
    }));
    const castBlockMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#4f5861', metalness: 0.78, roughness: 0.42,
    }));
    const interiorMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#26292e', roughness: 0.85,
    }));
    const seatMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#373b42', roughness: 0.72,
    }));
    const chromeMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#e0e6ed', metalness: 0.92, roughness: 0.14,
    }));
    const filterMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#b71c1c', roughness: 0.78, metalness: 0.15,
    }));
    const glassMat = this._trackMat(useSimplePbr
      ? new THREE.MeshStandardMaterial({
          color: isSuv ? '#18242e' : '#9ed4f0',
          transparent: true,
          opacity: isSuv ? 0.62 : 0.28,
          roughness: 0.12,
          metalness: 0.25,
          side: THREE.DoubleSide,
        })
      : new THREE.MeshPhysicalMaterial({
          color: isSuv ? '#18242e' : '#b3e5fc',
          transparent: true,
          opacity: isSuv ? 0.56 : 0.24,
          roughness: 0.08,
          metalness: 0.18,
          clearcoat: 0.9,
          side: THREE.DoubleSide,
        }));
    this.headlightMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#fffde7', emissive: '#fff59d', emissiveIntensity: 1.4, roughness: 0.15,
    }));
    this.brakeMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: isSuv ? '#8e0000' : '#ff1744',
      emissive: isSuv ? '#b71c1c' : '#ff1744',
      emissiveIntensity: isSuv ? 0.85 : 1.5,
      roughness: 0.18,
    }));
    this.exhaustCoreMat = this._trackMat(new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.4, 0.32, 0.04),
      toneMapped: false,
    }));

    const L = s.chassisLength;
    const W = s.chassisWidth;
    const halfWB = s.wheelbase * 0.5;
    const halfTW = s.trackWidth * 0.5;
    const r = s.wheelRadius;
    const tireWidth = Math.max(0.28, r * 0.62);
    // Strict inward wheel clearance at 0.44 rad max steer + full bump
    const minSteerInnerX = halfTW - (r * Math.sin(0.44) + tireWidth * 0.5 * Math.cos(0.44)) - 0.06;
    const coreW = Math.max(0.48, Math.min(W * 0.48, minSteerInnerX * 2.0));

    const noseZ = L * 0.5;
    const tailZ = -L * 0.5;
    const frontBayBack = halfWB - r - 0.14;
    const rearBayFront = -halfWB + r + 0.14;
    const midSpanLen = Math.max(0.44, frontBayBack - rearBayFront);
    const midSpanZ = (frontBayBack + rearBayFront) * 0.5;

    // 1. Structural Steel Frame Spine + Mid-Bay Floor Pan + Inner Wheel-Well Mudguards
    const floorSpine = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(coreW * 0.96, 0.14, L * 0.94)), darkMetalMat);
    floorSpine.position.set(0, -0.04, 0);
    floorSpine.castShadow = true;
    floorSpine.receiveShadow = true;
    this.chassisGroup.add(floorSpine);

    const midTubFloor = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(W * 0.92, 0.12, midSpanLen)), darkMetalMat);
    midTubFloor.position.set(0, -0.03, midSpanZ);
    midTubFloor.castShadow = true;
    midTubFloor.receiveShadow = true;
    this.chassisGroup.add(midTubFloor);

    const wellPlateGeo = this._trackGeo(new THREE.BoxGeometry(0.04, 0.28, r * 1.65));
    for (const wz of [halfWB, -halfWB]) {
      const wpL = new THREE.Mesh(wellPlateGeo, satinCageMat);
      wpL.position.set(coreW * 0.5, 0.10, wz);
      const wpR = new THREE.Mesh(wellPlateGeo, satinCageMat);
      wpR.position.set(-coreW * 0.5, 0.10, wz);
      this.chassisGroup.add(wpL, wpR);
    }

    // 2. Sculpted Sloped Central Hood (+Z front section inside front wheel wells for open buggies/trophy)
    const hoodLen = L * 0.36;
    const hoodZ = noseZ - hoodLen * 0.5 - 0.04;
    if (!isSuv) {
      const hShape = new THREE.Shape();
      const hz0 = hoodZ - hoodLen * 0.5;
      const hz1 = hoodZ + hoodLen * 0.5;
      hShape.moveTo(hz0, 0.04);
      hShape.lineTo(hz1 - 0.08, 0.04);
      hShape.quadraticCurveTo(hz1 + 0.02, 0.10, hz1 - 0.02, 0.25);
      hShape.quadraticCurveTo(hz0 + hoodLen * 0.5, 0.34, hz0, 0.36);
      hShape.closePath();
      const hoodGeo = this._trackGeo(new THREE.ExtrudeGeometry(hShape, {
        depth: coreW * 0.90,
        bevelEnabled: true,
        bevelThickness: 0.032,
        bevelSize: 0.028,
        bevelSegments: 2,
      }));
      hoodGeo.translate(0, 0, -coreW * 0.45);
      hoodGeo.rotateY(-Math.PI * 0.5);
      const hood = new THREE.Mesh(hoodGeo, paintMat);
      hood.castShadow = true;
      hood.receiveShadow = true;
      this.chassisGroup.add(hood);

      const hoodStripe = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(coreW * 0.32, 0.02, hoodLen * 0.88)), accentMat);
      hoodStripe.position.set(0, 0.355, hoodZ - 0.01);
      hoodStripe.rotation.x = 0.09;
      const hoodScoop = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(coreW * 0.36, 0.075, hoodLen * 0.34)), satinCageMat);
      hoodScoop.position.set(0, 0.385, hoodZ - hoodLen * 0.10);
      hoodScoop.rotation.x = 0.08;
      this.chassisGroup.add(hoodStripe, hoodScoop);

      const bumper = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(coreW * 0.98, 0.15, 0.19)), satinCageMat);
      bumper.position.set(0, 0.05, noseZ + 0.02);
      bumper.castShadow = true;
      this.chassisGroup.add(bumper);
      this._addTubeSegment([
        [-coreW * 0.44, 0.12, noseZ + 0.08],
        [-coreW * 0.28, 0.28, noseZ + 0.08],
        [coreW * 0.28, 0.28, noseZ + 0.08],
        [coreW * 0.44, 0.12, noseZ + 0.08],
      ], 0.022, satinCageMat);

      const grilleBack = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(coreW * 0.62, 0.12, 0.07)), darkMetalMat);
      grilleBack.position.set(0, 0.17, noseZ - 0.02);
      const grilleRim = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(coreW * 0.66, 0.14, 0.04)), chromeMat);
      grilleRim.position.set(0, 0.17, noseZ - 0.035);
      this.chassisGroup.add(grilleRim, grilleBack);
    }

    // 3. Multi-Element Projector Headlights + LED DRL Halo Rings + Light Cones
    const hlX = isSuv ? Math.min(W * 0.34, halfTW * 0.58) : coreW * 0.33;
    const hlY = isSuv ? 0.39 : 0.22;
    const hlZ = isSuv ? noseZ + 0.01 : noseZ - 0.015;
    const hlBackGeo = this._trackGeo(isSuv
      ? new THREE.BoxGeometry(0.32, 0.14, 0.07)
      : new THREE.CylinderGeometry(0.105, 0.105, 0.07, 16));
    if (!isSuv) hlBackGeo.rotateX(Math.PI * 0.5);
    const hlProjGeo = this._trackGeo(new THREE.CylinderGeometry(0.048, 0.048, 0.05, 14));
    hlProjGeo.rotateX(Math.PI * 0.5);
    const hlHaloGeo = this._trackGeo(new THREE.TorusGeometry(0.056, 0.011, 8, 18));

    const buildHeadlampCluster = (sideX) => {
      const hg = new THREE.Mesh(hlBackGeo, darkMetalMat);
      hg.position.set(sideX, hlY, hlZ);
      const proj = new THREE.Mesh(hlProjGeo, this.headlightMat);
      proj.position.set(sideX, hlY, hlZ + 0.025);
      const halo = new THREE.Mesh(hlHaloGeo, this.headlightMat);
      halo.position.set(sideX, hlY, hlZ + 0.048);
      this.chassisGroup.add(hg, proj, halo);
      if (isSuv) {
        const outerProj = new THREE.Mesh(hlProjGeo, this.headlightMat);
        outerProj.scale.set(0.85, 0.85, 1);
        outerProj.position.set(sideX + Math.sign(sideX) * 0.095, hlY, hlZ + 0.02);
        this.chassisGroup.add(outerProj);
      }
    };

    if (!this.lightweight) {
      const beamConeGeo = this._trackGeo(new THREE.ConeGeometry(1.15, 6.4, 20, 1, true));
      beamConeGeo.translate(0, -3.2, 0);
      beamConeGeo.rotateX(-Math.PI * 0.5);

      this.headlightBeamMat = this._trackMat(new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uColor: { value: new THREE.Color('#fff5bf') },
          uOpacity: { value: 0.22 },
        },
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vNormalV;
          varying vec3 vViewDir;
          void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vNormalV = normalize(normalMatrix * normal);
            vViewDir = normalize(-mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: `
          uniform vec3 uColor;
          uniform float uOpacity;
          varying vec2 vUv;
          varying vec3 vNormalV;
          varying vec3 vViewDir;
          void main() {
            float axialFade = smoothstep(0.0, 0.85, vUv.y) * vUv.y;
            float fresnel = pow(abs(dot(normalize(vNormalV), normalize(vViewDir))), 1.35);
            float alpha = axialFade * fresnel * uOpacity;
            gl_FragColor = vec4(uColor, alpha);
          }
        `,
      }));

      for (const sideX of [hlX, -hlX]) {
        buildHeadlampCluster(sideX);
        const cone = new THREE.Mesh(beamConeGeo, this.headlightBeamMat);
        cone.position.set(sideX, hlY, noseZ + 0.04);
        cone.rotation.x = 0.085;
        this.chassisGroup.add(cone);
        this.headlightCones.push(cone);
      }

      // Long-throw unshadowed SpotLight + close bumper bounce light for tunnel floor & walls
      this.headlightSpot = new THREE.SpotLight('#fff4d0', 2.4, 58, 0.68, 0.58, 1.15);
      this.headlightSpot.position.set(0, hlY + 0.18, noseZ + 0.08);
      this.headlightSpot.target.position.set(0, -0.25, noseZ + 18.0);
      this.headlightBounce = new THREE.PointLight('#ffeec2', 0.0, 16, 1.5);
      this.headlightBounce.position.set(0, 0.52, noseZ + 1.8);
      this.chassisGroup.add(this.headlightSpot, this.headlightSpot.target, this.headlightBounce);
    } else {
      for (const sideX of [hlX, -hlX]) {
        buildHeadlampCluster(sideX);
      }
    }

    // 4. Open Exposed Rear Engine Bay (for open buggies/Trophy) or Enclosed Floor for SUV
    const rearLen = L * 0.28;
    const engineCenterZ = tailZ + rearLen * 0.5 + 0.04;

    if (!isSuv) {
      const sideQtrW = Math.max(0.08, coreW * 0.16);
      const qtrGeo = this._trackGeo(new THREE.BoxGeometry(sideQtrW, 0.26, rearLen * 0.92));
      const qtrL = new THREE.Mesh(qtrGeo, paintMat);
      qtrL.position.set(coreW * 0.5 - sideQtrW * 0.5, 0.21, engineCenterZ);
      qtrL.castShadow = true;
      const qtrR = new THREE.Mesh(qtrGeo, paintMat);
      qtrR.position.set(-(coreW * 0.5 - sideQtrW * 0.5), 0.21, engineCenterZ);
      qtrR.castShadow = true;
      this.chassisGroup.add(qtrL, qtrR);

      const engineTray = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(coreW * 0.72, 0.08, rearLen * 0.88)), darkMetalMat);
      engineTray.position.set(0, 0.06, engineCenterZ);
      this.chassisGroup.add(engineTray);

      const crankBlock = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(coreW * 0.38, 0.20, rearLen * 0.52)), castBlockMat);
      crankBlock.position.set(0, 0.17, engineCenterZ);
      crankBlock.castShadow = true;
      this.chassisGroup.add(crankBlock);

      const cylBankGeo = this._trackGeo(new THREE.BoxGeometry(0.14, 0.16, rearLen * 0.44));
      const headCoverGeo = this._trackGeo(new THREE.BoxGeometry(0.155, 0.055, rearLen * 0.46));
      for (const bx of [0.11, -0.11]) {
        const bank = new THREE.Mesh(cylBankGeo, castBlockMat);
        bank.position.set(bx, 0.27, engineCenterZ);
        bank.rotation.z = bx > 0 ? -0.38 : 0.38;
        bank.castShadow = true;
        const head = new THREE.Mesh(headCoverGeo, chromeMat);
        head.position.set(bx * 1.28, 0.35, engineCenterZ);
        head.rotation.z = bx > 0 ? -0.38 : 0.38;
        this.chassisGroup.add(bank, head);
      }

      const filterBodyGeo = this._trackGeo(new THREE.CylinderGeometry(0.082, 0.082, 0.24, 14));
      filterBodyGeo.rotateX(Math.PI * 0.5);
      const filterMesh = new THREE.Mesh(filterBodyGeo, filterMat);
      filterMesh.position.set(0, 0.41, engineCenterZ + 0.04);
      filterMesh.castShadow = true;
      const filterCapGeo = this._trackGeo(new THREE.CylinderGeometry(0.088, 0.088, 0.03, 14));
      filterCapGeo.rotateX(Math.PI * 0.5);
      const fCapF = new THREE.Mesh(filterCapGeo, chromeMat);
      fCapF.position.set(0, 0.41, engineCenterZ + 0.16);
      const fCapB = new THREE.Mesh(filterCapGeo, chromeMat);
      fCapB.position.set(0, 0.41, engineCenterZ - 0.08);
      this.chassisGroup.add(filterMesh, fCapF, fCapB);

      this._addTubeSegment([
        [0.14, 0.32, engineCenterZ + 0.12],
        [coreW * 0.28, 0.34, engineCenterZ + 0.02],
        [0.12, 0.20, engineCenterZ - 0.14],
      ], 0.016, chromeMat, 6);
      this._addTubeSegment([
        [-0.14, 0.32, engineCenterZ + 0.12],
        [-coreW * 0.28, 0.34, engineCenterZ + 0.02],
        [-0.12, 0.20, engineCenterZ - 0.14],
      ], 0.016, chromeMat, 6);
    }

    // Sporty rear wing elevated safely above max rear tire travel on rally, cyber, formula
    if (s.id === 'rally' || s.id === 'cyber' || s.id === 'formula') {
      const wingY = Math.max(0.62, 0.28 + r + 0.08);
      const pylonH = Math.max(0.22, wingY - 0.38);
      const pylonGeo = this._trackGeo(new THREE.BoxGeometry(0.055, pylonH, 0.14));
      const pL = new THREE.Mesh(pylonGeo, satinCageMat);
      pL.position.set(coreW * 0.34, 0.38 + pylonH * 0.5, tailZ + 0.16);
      const pR = new THREE.Mesh(pylonGeo, satinCageMat);
      pR.position.set(-coreW * 0.34, 0.38 + pylonH * 0.5, tailZ + 0.16);
      const wing = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(W * 0.96, 0.05, 0.28)), accentMat);
      wing.position.set(0, wingY, tailZ + 0.12);
      wing.rotation.x = 0.08;
      wing.castShadow = true;
      this.chassisGroup.add(pL, pR, wing);
    }

    // Rear Bumper + Glowing LED Brake Taillights + TOXA AI STUDIO Plate (for buggies/Trophy; SUV builds its own full-width rear)
    if (!isSuv) {
      const rBumper = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(coreW * 0.96, 0.14, 0.18)), satinCageMat);
      rBumper.position.set(0, 0.06, tailZ - 0.01);
      this.chassisGroup.add(rBumper);

      const blGeo = this._trackGeo(new THREE.BoxGeometry(coreW * 0.26, 0.085, 0.06));
      const blL = new THREE.Mesh(blGeo, this.brakeMat);
      blL.position.set(coreW * 0.34, 0.28, tailZ + 0.03);
      const blR = new THREE.Mesh(blGeo, this.brakeMat);
      blR.position.set(-coreW * 0.34, 0.28, tailZ + 0.03);
      this.chassisGroup.add(blL, blR);

      if (s.bodyType === 'trophy') {
        this._buildRearPlate(0.64, 0.145, 0, 0.36, tailZ - 0.02, darkMetalMat);
      } else {
        this._buildRearPlate(0.58, 0.135, 0, 0.24, tailZ - 0.02, darkMetalMat);
      }
    }

    const exGeo = this._trackGeo(new THREE.CylinderGeometry(0.052, 0.052, 0.18, 12));
    exGeo.rotateX(Math.PI * 0.5);
    const coreGlowGeo = this._trackGeo(new THREE.CylinderGeometry(0.035, 0.035, 0.06, 10));
    coreGlowGeo.rotateX(Math.PI * 0.5);

    const flameOuterGeo = this._trackGeo(new THREE.ConeGeometry(0.072, 0.58, 10));
    flameOuterGeo.translate(0, 0.29, 0);
    flameOuterGeo.rotateX(-Math.PI * 0.5);
    const flameOuterMat = this._trackMat(new THREE.MeshBasicMaterial({
      color: '#00e5ff', transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    const flameInnerGeo = this._trackGeo(new THREE.ConeGeometry(0.038, 0.34, 8));
    flameInnerGeo.translate(0, 0.17, 0);
    flameInnerGeo.rotateX(-Math.PI * 0.5);
    const flameInnerMat = this._trackMat(new THREE.MeshBasicMaterial({
      color: '#fff59d', transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false,
    }));

    for (const exSide of [coreW * 0.22, -coreW * 0.22]) {
      // Swept tubular exhaust header connecting engine bank -> rear pipe
      this._addTubeSegment([
        [exSide * 0.6, 0.24, engineCenterZ],
        [exSide, 0.14, tailZ + 0.16],
        [exSide, 0.09, tailZ - 0.06],
      ], 0.026, chromeMat, 8);

      const ex = new THREE.Mesh(exGeo, chromeMat);
      ex.position.set(exSide, 0.09, tailZ - 0.11);
      const innerCore = new THREE.Mesh(coreGlowGeo, this.exhaustCoreMat);
      innerCore.position.set(exSide, 0.09, tailZ - 0.18);

      const flameGroup = new THREE.Group();
      flameGroup.position.set(exSide, 0.09, tailZ - 0.20);
      const fOut = new THREE.Mesh(flameOuterGeo, flameOuterMat);
      const fIn = new THREE.Mesh(flameInnerGeo, flameInnerMat);
      flameGroup.add(fOut, fIn);
      flameGroup.visible = false;

      this.chassisGroup.add(ex, innerCore, flameGroup);
      this.exhaustFlames.push(flameGroup);
    }

    // 5. Open Cabin Weathered Side Doors (for open buggies/Trophy; SUV uses full-width lower body flanks)
    const cabinLen = L * 0.42;
    const cabinCenterZ = noseZ - hoodLen - cabinLen * 0.48;
    if (!isSuv) {
      const doorGeo = this._trackGeo(new THREE.BoxGeometry(0.11, 0.34, midSpanLen));
      const leftDoor = new THREE.Mesh(doorGeo, paintMat);
      leftDoor.position.set(W * 0.45, 0.18, midSpanZ);
      leftDoor.castShadow = true;
      const rightDoor = new THREE.Mesh(doorGeo, paintMat);
      rightDoor.position.set(-W * 0.45, 0.18, midSpanZ);
      rightDoor.castShadow = true;
      this.chassisGroup.add(leftDoor, rightDoor);
    }

    // Interior Cabin Floor & Transmission Tunnel + Gear Shifter
    const tunnel = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.18, 0.15, cabinLen * 0.92)), interiorMat);
    tunnel.position.set(0, 0.06, cabinCenterZ);
    this.chassisGroup.add(tunnel);

    const shifterBoot = new THREE.Mesh(this._trackGeo(new THREE.CylinderGeometry(0.035, 0.05, 0.08, 10)), interiorMat);
    shifterBoot.position.set(0, 0.16, cabinCenterZ + 0.12);
    const shifterStick = new THREE.Mesh(this._trackGeo(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 8)), chromeMat);
    shifterStick.position.set(0, 0.24, cabinCenterZ + 0.11);
    shifterStick.rotation.x = -0.15;
    const shifterKnob = new THREE.Mesh(this._trackGeo(new THREE.SphereGeometry(0.032, 10, 8)), accentMat);
    shifterKnob.position.set(0, 0.32, cabinCenterZ + 0.10);
    this.chassisGroup.add(shifterBoot, shifterStick, shifterKnob);

    // Bucket Seats (Driver + Passenger, or Single Center for Formula)
    const buildSeat = (xPos) => {
      const sg = new THREE.Group();
      sg.position.set(xPos, 0.06, cabinCenterZ - 0.12);
      const cushion = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.42, 0.09, 0.44)), seatMat);
      cushion.position.set(0, 0.04, 0.04);
      const back = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.40, 0.48, 0.09)), seatMat);
      back.position.set(0, 0.26, -0.15);
      back.rotation.x = -0.18;
      back.castShadow = true;
      const bolsterL = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.06, 0.38, 0.14)), accentMat);
      bolsterL.position.set(0.20, 0.23, -0.10);
      bolsterL.rotation.x = -0.18;
      const bolsterR = bolsterL.clone();
      bolsterR.position.x = -0.20;
      sg.add(cushion, back, bolsterL, bolsterR);
      this.chassisGroup.add(sg);
    };
    buildSeat(seatX);
    if (!isFormula) buildSeat(-seatX);

    // Dashboard, Glowing Telemetry Screen, Speedometer Needle & Steering Wheel
    const dashZ = cabinCenterZ + cabinLen * 0.44;
    const dash = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(W * 0.84, 0.28, 0.26)), interiorMat);
    dash.position.set(0, 0.28, dashZ);
    dash.castShadow = true;
    this.chassisGroup.add(dash);

    const dashScreenMat = this._trackMat(new THREE.MeshBasicMaterial({ map: this._createDashTexture() }));
    const dashPanel = new THREE.Mesh(this._trackGeo(new THREE.PlaneGeometry(0.62, 0.21)), dashScreenMat);
    dashPanel.position.set(seatX, 0.33, dashZ - 0.135);
    dashPanel.rotation.y = Math.PI;
    dashPanel.rotation.x = -0.15;
    this.chassisGroup.add(dashPanel);

    // Live analog speedometer needle
    this.speedNeedlePivot = new THREE.Group();
    this.speedNeedlePivot.position.set(seatX + 0.18, 0.33, dashZ - 0.14);
    this.speedNeedlePivot.rotation.y = Math.PI;
    const needleMesh = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.012, 0.065, 0.008)),
      this._trackMat(new THREE.MeshBasicMaterial({ color: '#ff1744' }))
    );
    needleMesh.position.y = 0.028;
    this.speedNeedlePivot.add(needleMesh);
    this.chassisGroup.add(this.speedNeedlePivot);

    // Steering Column & Rotating 3D Sport Steering Wheel
    this.steeringPivot = new THREE.Group();
    this.steeringPivot.position.set(seatX, 0.38, dashZ - 0.22);
    this.steeringPivot.rotation.x = -0.38;

    const column = new THREE.Mesh(this._trackGeo(new THREE.CylinderGeometry(0.032, 0.038, 0.22, 10)), darkMetalMat);
    column.rotation.x = Math.PI * 0.5;
    column.position.z = 0.10;
    this.steeringPivot.add(column);

    this.steeringWheel = new THREE.Group();
    const wheelRim = new THREE.Mesh(this._trackGeo(new THREE.TorusGeometry(0.155, 0.022, 10, 24)), darkMetalMat);
    const wheelHub = new THREE.Mesh(this._trackGeo(new THREE.CylinderGeometry(0.042, 0.042, 0.03, 12)), chromeMat);
    wheelHub.rotation.x = Math.PI * 0.5;
    const spokeH = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.28, 0.026, 0.016)), chromeMat);
    const spokeV = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.026, 0.14, 0.016)), chromeMat);
    spokeV.position.y = -0.07;
    const topMarker = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.028, 0.048, 0.05)), accentMat);
    topMarker.position.y = 0.155;
    this.steeringWheel.add(wheelRim, wheelHub, spokeH, spokeV, topMarker);
    this.steeringPivot.add(this.steeringWheel);
    this.chassisGroup.add(this.steeringPivot);

    // 6. Open-Top Tubular Steel Roll Cage (for buggies/Trophy) or SUV Glass Windshield Frame
    const wsZ = dashZ + 0.06;
    const topBarZ = wsZ - 0.21;
    const hoopZ = cabinCenterZ - 0.34;
    if (!isSuv) {
      this._addTubeSegment([
        [W * 0.44, 0.36, wsZ + 0.01],
        [W * 0.44, 0.72, topBarZ],
        [-W * 0.44, 0.72, topBarZ],
        [-W * 0.44, 0.36, wsZ + 0.01],
      ], 0.028, satinCageMat);

      const glass = new THREE.Mesh(this._trackGeo(new THREE.PlaneGeometry(W * 0.82, 0.40)), glassMat);
      glass.position.set(0, 0.54, wsZ - 0.10);
      glass.rotation.x = -0.52;
      this.chassisGroup.add(glass);

      this._addTubeSegment([
        [W * 0.44, 0.24, hoopZ],
        [W * 0.38, 0.62, hoopZ],
        [0, 0.65, hoopZ],
        [-W * 0.38, 0.62, hoopZ],
        [-W * 0.44, 0.24, hoopZ],
      ], 0.031, satinCageMat);

      for (const sideS of [1, -1]) {
        this._addTubeSegment([
          [sideS * W * 0.44, 0.38, wsZ - 0.02],
          [sideS * W * 0.46, 0.38, midSpanZ],
          [sideS * W * 0.44, 0.42, hoopZ],
        ], 0.024, satinCageMat);

        this._addTubeSegment([
          [sideS * W * 0.34, 0.61, hoopZ],
          [sideS * coreW * 0.42, 0.29, engineCenterZ - rearLen * 0.26],
          [sideS * coreW * 0.42, 0.16, tailZ + 0.10],
        ], 0.026, satinCageMat);
      }

      this._addTubeSegment([
        [-coreW * 0.42, 0.29, engineCenterZ - rearLen * 0.26],
        [coreW * 0.42, 0.29, engineCenterZ - rearLen * 0.26],
      ], 0.022, satinCageMat);

      const rollHoopGeo = this._trackGeo(new THREE.TorusGeometry(0.17, 0.024, 10, 18, Math.PI));
      const hoopL = new THREE.Mesh(rollHoopGeo, chromeMat);
      hoopL.position.set(seatX, 0.42, hoopZ + 0.03);
      this.chassisGroup.add(hoopL);
      if (!isFormula) {
        const hoopR = new THREE.Mesh(rollHoopGeo, chromeMat);
        hoopR.position.set(-seatX, 0.42, hoopZ + 0.03);
        this.chassisGroup.add(hoopR);
      }
    }

    // Side mirrors (offset cleanly for SUV width vs open buggy width)
    const mirrorGeo = this._trackGeo(new THREE.BoxGeometry(0.16, 0.10, 0.10));
    const mirX = isSuv ? Math.min(W * 0.94, halfTW * 1.48) * 0.54 : W * 0.54;
    const mirY = isSuv ? 0.66 : 0.42;
    const mirL = new THREE.Mesh(mirrorGeo, paintMat);
    mirL.position.set(mirX, mirY, wsZ - 0.06);
    const mirR = new THREE.Mesh(mirrorGeo, paintMat);
    mirR.position.set(-mirX, mirY, wsZ - 0.06);
    this.chassisGroup.add(mirL, mirR);

    // Exposed Driver with protruding helmet sitting high in convertible seat (lowered inside closed SUV cabin)
    const drvY = s.bodyType === 'suv' ? 0.03 : 0.12;
    this.driver = new DriverRagdoll(s.accentColor);
    this.driver.root.position.set(seatX, drvY, cabinCenterZ - 0.06);
    this.driver.setSteeringTarget(0, 0.38 - (drvY + 0.14), (dashZ - 0.22) - (cabinCenterZ - 0.06));
    this.chassisGroup.add(this.driver.root);

    // Close Hood / Action Cam mounted just behind/above helmet looking over hood & front suspension
    this.hoodCamAnchor.position.set(seatX * 0.3, s.bodyType === 'suv' ? 1.56 : 1.38, cabinCenterZ - 0.85);
    this.chassisGroup.add(this.hoodCamAnchor);

    // Optional Closed SUV (Land Cruiser 550HP) or Unlimited Offroad Trophy Truck bodywork
    if (s.bodyType === 'suv') {
      this._buildSuvBody(paintMat, accentMat, satinCageMat, darkMetalMat, chromeMat, glassMat, L, W, coreW, noseZ, tailZ, wsZ, hoopZ, halfWB, halfTW, r);
    } else if (s.bodyType === 'trophy') {
      this._buildTrophyBody(paintMat, accentMat, satinCageMat, darkMetalMat, chromeMat, L, W, coreW, noseZ, tailZ, wsZ, hoopZ, engineCenterZ, halfWB, halfTW, r, tex.rubberBump);
    }

    // 7. Independent 4-Wheel Spring-Damper + Knobby Tire + Deep-Dish Beadlock Assemblies
    const mountY = 0.12;
    this._buildWheelAssembly(+halfTW, mountY, +halfWB, true, accentMat, darkMetalMat, chromeMat, tex.rubberBump);
    this._buildWheelAssembly(-halfTW, mountY, +halfWB, true, accentMat, darkMetalMat, chromeMat, tex.rubberBump);
    this._buildWheelAssembly(+halfTW, mountY, -halfWB, false, accentMat, darkMetalMat, chromeMat, tex.rubberBump);
    this._buildWheelAssembly(-halfTW, mountY, -halfWB, false, accentMat, darkMetalMat, chromeMat, tex.rubberBump);
  }

  _createLicensePlateTex(text = 'TOXA AI STUDIO') {
    const label = String(text || 'TOXA AI STUDIO').toUpperCase();
    return this._makeCanvasTex(512, 128, (ctx, w, h) => {
      ctx.fillStyle = '#f5c518';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#0d47a1';
      ctx.fillRect(0, 0, 50, h);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 20px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('UZ', 25, h * 0.56);

      ctx.strokeStyle = '#181818';
      ctx.lineWidth = 7;
      ctx.strokeRect(3.5, 3.5, w - 7, h - 7);

      const maxTextW = w - 76;
      let fontSize = 52;
      while (fontSize > 24) {
        ctx.font = `900 ${fontSize}px sans-serif`;
        if (ctx.measureText(label).width <= maxTextW) break;
        fontSize -= 2;
      }
      ctx.fillStyle = '#111111';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 50 + (w - 50) * 0.5, h * 0.54);
    }, { srgb: true });
  }

  _buildRearPlate(width, height, x, y, z, frameMat) {
    const frame = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(width + 0.035, height + 0.03, 0.025)),
      frameMat
    );
    frame.position.set(x, y, z + 0.014);
    const plateMat = this._trackMat(new THREE.MeshStandardMaterial({
      map: this._createLicensePlateTex(this.spec.plateText || 'TOXA AI STUDIO'),
      roughness: 0.34,
      metalness: 0.14,
    }));
    const plate = new THREE.Mesh(this._trackGeo(new THREE.PlaneGeometry(width, height)), plateMat);
    plate.position.set(x, y, z - 0.001);
    plate.rotation.y = Math.PI;
    this.chassisGroup.add(frame, plate);
  }

  _buildSuvBody(paintMat, accentMat, satinCageMat, darkMetalMat, chromeMat, glassMat, L, W, coreW, noseZ, tailZ, wsZ, hoopZ, halfWB, halfTW, r) {
    const suvW = Math.min(W * 0.98, halfTW * 1.60);
    const roofY = 1.32;
    const hoodLen = L * 0.36;
    const wsTopZ = wsZ - 0.32;
    const hoodFrontZ = noseZ - 0.02;
    const hoodRearZ = wsZ + 0.04;

    // Arch cutout sits strictly below the fender shoulder line (0.54..0.62) so flares hug the cutout flush
    const archR = r + 0.09;
    const archCenterY = -0.10;
    const fMinZ = halfWB - archR;
    const rMinZ = Math.max(tailZ + 0.08, -halfWB - archR);

    const rearGlassMat = this._trackMat(this.lightweight
      ? new THREE.MeshStandardMaterial({
          color: '#0a1017',
          roughness: 0.16,
          metalness: 0.38,
        })
      : new THREE.MeshPhysicalMaterial({
          color: '#0a1017',
          roughness: 0.10,
          metalness: 0.45,
          clearcoat: 1.0,
          clearcoatRoughness: 0.05,
        }));
    const whiteLampMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#f5f7fa', emissive: '#cfd8dc', emissiveIntensity: 0.55, roughness: 0.15,
    }));
    const amberLampMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#ff9800', emissive: '#ff6d00', emissiveIntensity: 0.65, roughness: 0.2,
    }));

    // 1. Sculpted Beveled SUV Core Body (narrower than wheel steer envelope so front tires turn cleanly)
    const coreW_suv = Math.min(1.18, coreW * 1.24);
    const coreShape = new THREE.Shape();
    coreShape.moveTo(tailZ + 0.06, 0.06);
    coreShape.lineTo(hoodFrontZ, 0.06);
    coreShape.quadraticCurveTo(hoodFrontZ + 0.05, 0.34, hoodFrontZ - 0.04, 0.53);
    coreShape.quadraticCurveTo(hoodRearZ + 0.18, 0.59, hoodRearZ, 0.62);
    coreShape.lineTo(wsTopZ, roofY);
    coreShape.quadraticCurveTo((wsTopZ + tailZ) * 0.5, roofY + 0.03, tailZ + 0.22, roofY - 0.01);
    coreShape.quadraticCurveTo(tailZ + 0.06, roofY - 0.06, tailZ + 0.03, 0.64);
    coreShape.closePath();

    const coreBodyGeo = this._trackGeo(new THREE.ExtrudeGeometry(coreShape, {
      depth: coreW_suv,
      bevelEnabled: true,
      bevelThickness: 0.035,
      bevelSize: 0.03,
      bevelSegments: 2,
    }));
    coreBodyGeo.translate(0, 0, -coreW_suv * 0.5);
    coreBodyGeo.rotateY(-Math.PI * 0.5);
    const coreBody = new THREE.Mesh(coreBodyGeo, paintMat);
    coreBody.castShadow = true;
    coreBody.receiveShadow = true;
    this.chassisGroup.add(coreBody);

    // Sculpted Outer Side Flanks with circular wheel-arch cutouts fully under the beltline
    const flankShape = new THREE.Shape();
    flankShape.moveTo(tailZ + 0.06, -0.06);
    flankShape.lineTo(rMinZ, -0.06);
    flankShape.absarc(-halfWB, archCenterY, archR, Math.PI, 0, true);
    flankShape.lineTo(fMinZ, -0.06);
    flankShape.absarc(halfWB, archCenterY, archR, Math.PI, 0, true);
    flankShape.lineTo(hoodFrontZ, -0.04);
    flankShape.quadraticCurveTo(hoodFrontZ + 0.04, 0.32, hoodFrontZ - 0.04, 0.53);
    flankShape.quadraticCurveTo(hoodRearZ + 0.18, 0.58, hoodRearZ, 0.61);
    flankShape.lineTo(wsTopZ, roofY - 0.03);
    flankShape.lineTo(tailZ + 0.22, roofY - 0.03);
    flankShape.lineTo(tailZ + 0.04, 0.63);
    flankShape.closePath();

    const flankDepth = 0.22;
    const flankGeo = this._trackGeo(new THREE.ExtrudeGeometry(flankShape, {
      depth: flankDepth,
      bevelEnabled: true,
      bevelThickness: 0.025,
      bevelSize: 0.022,
      bevelSegments: 2,
    }));
    flankGeo.translate(0, 0, -flankDepth * 0.5);
    flankGeo.rotateY(-Math.PI * 0.5);

    const archFlareGeo = this._trackGeo(new THREE.TorusGeometry(archR + 0.012, 0.046, 8, 24, Math.PI));
    archFlareGeo.rotateY(Math.PI * 0.5);
    const handleGeo = this._trackGeo(new THREE.BoxGeometry(0.036, 0.034, 0.15));

    const flankCenterX = coreW_suv * 0.5 + flankDepth * 0.42;
    const outerSideX = flankCenterX + flankDepth * 0.52;

    for (const sgn of [1, -1]) {
      const flank = new THREE.Mesh(flankGeo, paintMat);
      flank.position.x = sgn * flankCenterX;
      flank.castShadow = true;
      flank.receiveShadow = true;
      this.chassisGroup.add(flank);

      // Matte-black wheel-arch flare lip hugging the cutout rim cleanly
      for (const wz of [halfWB, -halfWB]) {
        const flare = new THREE.Mesh(archFlareGeo, satinCageMat);
        flare.position.set(sgn * (outerSideX + 0.015), archCenterY, wz);
        this.chassisGroup.add(flare);
      }

      // Sculpted lower rocker sill trim + side running board between wheel arches
      const stepLen = Math.max(0.55, (halfWB - archR - 0.08) * 2.0);
      const stepBoard = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.20, 0.055, stepLen)), darkMetalMat);
      stepBoard.position.set(sgn * (outerSideX + 0.06), -0.08, 0);
      const rockerTrim = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.05, 0.10, stepLen * 0.98)), satinCageMat);
      rockerTrim.position.set(sgn * (outerSideX + 0.01), 0.03, 0);
      this.chassisGroup.add(stepBoard, rockerTrim);

      // Flush dark window greenhouse band + B/C gloss black pillars
      const sideWindowLen = wsTopZ - tailZ - 0.48;
      const sideWindowZ = (wsTopZ + tailZ + 0.14) * 0.5;
      const sideGlass = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.04, 0.48, sideWindowLen)), glassMat);
      sideGlass.position.set(sgn * (outerSideX + 0.012), 0.94, sideWindowZ);
      this.chassisGroup.add(sideGlass);

      for (const pz of [hoopZ + 0.04, hoopZ - 0.44]) {
        const pillar = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.055, 0.52, 0.11)), satinCageMat);
        pillar.position.set(sgn * (outerSideX + 0.016), 0.94, pz);
        this.chassisGroup.add(pillar);
      }

      // Chrome door pull handles (front + rear doors)
      for (const hz of [0.24, -0.34]) {
        const handle = new THREE.Mesh(handleGeo, chromeMat);
        handle.position.set(sgn * (outerSideX + 0.025), 0.48, hz);
        this.chassisGroup.add(handle);
      }

      // Mudflaps + stainless corner bumper guards
      const flap = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(r * 0.64, 0.30, 0.04)), darkMetalMat);
      flap.position.set(sgn * halfTW, -0.14, -halfWB - r * 0.88);
      flap.rotation.x = 0.12;
      this.chassisGroup.add(flap);

      for (const barY of [0.06, 0.14]) {
        this._addTubeSegment([
          [sgn * outerSideX * 0.95, barY, tailZ - 0.02],
          [sgn * outerSideX * 0.92, barY, tailZ - 0.10],
          [sgn * outerSideX * 0.44, barY, tailZ - 0.10],
        ], 0.020, chromeMat, 8);
      }
    }

    // Dual hood power bulges + sculpted aerodynamic front bumper + recessed chrome grille
    const bulgeGeo = this._trackGeo(new THREE.BoxGeometry(suvW * 0.22, 0.045, hoodLen * 0.78));
    for (const sgn of [1, -1]) {
      const bulge = new THREE.Mesh(bulgeGeo, paintMat);
      bulge.position.set(sgn * suvW * 0.23, 0.59, (hoodFrontZ + hoodRearZ) * 0.5);
      bulge.rotation.x = 0.06;
      this.chassisGroup.add(bulge);
    }

    const grilleFrame = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(suvW * 0.50, 0.24, 0.06)), chromeMat);
    grilleFrame.position.set(0, 0.38, noseZ + 0.02);
    const grilleBacking = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(suvW * 0.46, 0.20, 0.07)), darkMetalMat);
    grilleBacking.position.set(0, 0.38, noseZ + 0.026);
    this.chassisGroup.add(grilleFrame, grilleBacking);
    for (let g = -1; g <= 1; g++) {
      const hBar = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(suvW * 0.44, 0.024, 0.08)), chromeMat);
      hBar.position.set(0, 0.38 + g * 0.06, noseZ + 0.032);
      this.chassisGroup.add(hBar);
    }
    const frontEmblem = new THREE.Mesh(this._trackGeo(new THREE.TorusGeometry(0.054, 0.012, 8, 16)), chromeMat);
    frontEmblem.position.set(0, 0.38, noseZ + 0.078);
    this.chassisGroup.add(frontEmblem);

    const frontBumper = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(outerSideX * 1.94, 0.18, 0.20)), satinCageMat);
    frontBumper.position.set(0, 0.08, noseZ + 0.05);
    frontBumper.castShadow = true;
    const skidPlate = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(suvW * 0.54, 0.14, 0.18)), chromeMat);
    skidPlate.position.set(0, 0.00, noseZ + 0.065);
    skidPlate.rotation.x = -0.35;
    this.chassisGroup.add(frontBumper, skidPlate);

    for (const sgn of [1, -1]) {
      const fogHousing = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.15, 0.085, 0.05)), darkMetalMat);
      fogHousing.position.set(sgn * suvW * 0.34, 0.09, noseZ + 0.145);
      const fogLens = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.11, 0.05, 0.03)), this.headlightMat);
      fogLens.position.set(sgn * suvW * 0.34, 0.09, noseZ + 0.17);
      this.chassisGroup.add(fogHousing, fogLens);
    }

    // Front Raked Windshield + Panoramic Sunroof + Matte Roof Rails + Rear Spoiler
    const frontGlass = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(outerSideX * 1.62, 0.74, 0.04)), glassMat);
    frontGlass.position.set(0, 0.96, (wsZ + wsTopZ) * 0.5 + 0.03);
    frontGlass.rotation.x = -0.58;
    const roofLen = wsTopZ - tailZ - 0.20;
    const roofZ = (wsTopZ + tailZ) * 0.5 + 0.06;
    const sunroof = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(suvW * 0.56, 0.025, roofLen * 0.44)), rearGlassMat);
    sunroof.position.set(0, roofY + 0.045, roofZ + 0.22);
    this.chassisGroup.add(frontGlass, sunroof);

    const roofSpoiler = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(outerSideX * 1.78, 0.065, 0.24)), paintMat);
    roofSpoiler.position.set(0, roofY + 0.015, tailZ + 0.14);
    const thirdBrake = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.42, 0.025, 0.04)), this.brakeMat);
    thirdBrake.position.set(0, roofY + 0.015, tailZ + 0.02);
    this.chassisGroup.add(roofSpoiler, thirdBrake);

    for (const sgn of [1, -1]) {
      const rail = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.05, 0.055, roofLen * 0.84)), satinCageMat);
      rail.position.set(sgn * suvW * 0.34, roofY + 0.055, roofZ);
      this.chassisGroup.add(rail);
    }

    // Rear Hatch Glass, Chrome Garnish, Plate, Wraparound Multi-Element Taillights & Tow Hitch
    const rearBumper = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(outerSideX * 1.94, 0.18, 0.20)), satinCageMat);
    rearBumper.position.set(0, 0.09, tailZ + 0.01);
    rearBumper.castShadow = true;
    this.chassisGroup.add(rearBumper);

    const rearWindow = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(outerSideX * 1.56, 0.50, 0.05)), rearGlassMat);
    rearWindow.position.set(0, 0.96, tailZ + 0.12);
    rearWindow.rotation.x = 0.22;
    const rearWiperArm = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.30, 0.02, 0.02)), darkMetalMat);
    rearWiperArm.position.set(-0.08, 0.74, tailZ + 0.07);
    rearWiperArm.rotation.z = 0.08;
    this.chassisGroup.add(rearWindow, rearWiperArm);

    const chromeTrim = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(suvW * 0.58, 0.065, 0.04)), chromeMat);
    chromeTrim.position.set(0, 0.60, tailZ - 0.015);
    const badgeOval = new THREE.Mesh(this._trackGeo(new THREE.TorusGeometry(0.048, 0.011, 8, 16)), chromeMat);
    badgeOval.scale.set(1.25, 0.88, 1);
    badgeOval.position.set(0, 0.68, tailZ - 0.012);
    this.chassisGroup.add(chromeTrim, badgeOval);

    this._buildRearPlate(0.68, 0.155, 0, 0.44, tailZ - 0.024, darkMetalMat);

    for (const sgn of [1, -1]) {
      const tx = sgn * outerSideX * 0.78;
      const housing = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.24, 0.24, 0.10)), this.brakeMat);
      housing.position.set(tx, 0.56, tailZ + 0.03);
      const revStrip = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.16, 0.05, 0.11)), whiteLampMat);
      revStrip.position.set(tx - sgn * 0.02, 0.55, tailZ + 0.025);
      const amberStrip = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.08, 0.05, 0.11)), amberLampMat);
      amberStrip.position.set(tx + sgn * 0.07, 0.49, tailZ + 0.025);
      const bumperReflector = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.18, 0.04, 0.04)), this.brakeMat);
      bumperReflector.position.set(sgn * outerSideX * 0.68, 0.12, tailZ - 0.09);
      this.chassisGroup.add(housing, revStrip, amberStrip, bumperReflector);
    }

    const hitchDrop = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.08, 0.16, 0.12)), darkMetalMat);
    hitchDrop.position.set(0, -0.02, tailZ - 0.08);
    const hitchBar = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.08, 0.07, 0.18)), darkMetalMat);
    hitchBar.position.set(0, -0.07, tailZ - 0.13);
    const hitchBall = new THREE.Mesh(this._trackGeo(new THREE.SphereGeometry(0.045, 10, 8)), chromeMat);
    hitchBall.position.set(0, -0.01, tailZ - 0.19);
    this.chassisGroup.add(hitchDrop, hitchBar, hitchBall);
  }

  _buildTrophyBody(paintMat, accentMat, satinCageMat, darkMetalMat, chromeMat, L, W, coreW, noseZ, tailZ, wsZ, hoopZ, engineCenterZ, halfWB, halfTW, r, rubberBump) {
    const cabW = Math.min(W * 0.92, halfTW * 1.44);
    // Pickup cab roof + roof scoop + LED off-road light bar
    const cabRoof = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(cabW, 0.07, 1.08)), paintMat);
    cabRoof.position.set(0, 0.96, (wsZ + hoopZ) * 0.5 - 0.06);
    cabRoof.castShadow = true;
    const ledBar = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(cabW * 0.80, 0.07, 0.10)), this.headlightMat);
    ledBar.position.set(0, 1.03, wsZ - 0.12);
    this.chassisGroup.add(cabRoof, ledBar);

    // Sculpted Baja Trophy Truck beveled rear bed fenders with rounded arch profiles
    const bedShape = new THREE.Shape();
    const bz0 = tailZ + 0.04;
    const bz1 = engineCenterZ + L * 0.18;
    bedShape.moveTo(bz0, 0.24);
    bedShape.lineTo(bz1, 0.24);
    bedShape.quadraticCurveTo(bz1 + 0.04, 0.50, bz1 - 0.06, 0.58);
    bedShape.lineTo(bz0 + 0.08, 0.56);
    bedShape.closePath();
    const bedSideGeo = this._trackGeo(new THREE.ExtrudeGeometry(bedShape, {
      depth: 0.12,
      bevelEnabled: true,
      bevelThickness: 0.025,
      bevelSize: 0.02,
      bevelSegments: 2,
    }));
    bedSideGeo.translate(0, 0, -0.06);
    bedSideGeo.rotateY(-Math.PI * 0.5);

    for (const sgn of [1, -1]) {
      const rearBedSide = new THREE.Mesh(bedSideGeo, paintMat);
      rearBedSide.position.set(sgn * cabW * 0.45, 0, 0);
      rearBedSide.castShadow = true;
      const frontFender = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.15, 0.22, L * 0.30)), paintMat);
      frontFender.position.set(sgn * cabW * 0.44, 0.36, noseZ - L * 0.18);
      frontFender.rotation.x = 0.06;
      this.chassisGroup.add(rearBedSide, frontFender);
    }

    // Twin slanted spare tires in open tubular Trophy Truck rear bed
    const spareMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#171a1f',
      bumpMap: rubberBump,
      bumpScale: 0.025,
      roughness: 0.90,
    }));
    const spareTireGeo = this._trackGeo(new THREE.CylinderGeometry(r * 0.68, r * 0.68, 0.24, 18));
    spareTireGeo.rotateZ(Math.PI * 0.5);
    for (const sgn of [1, -1]) {
      const spare = new THREE.Mesh(spareTireGeo, spareMat);
      spare.position.set(sgn * 0.16, 0.44, engineCenterZ - 0.14);
      spare.rotation.y = Math.PI * 0.5;
      spare.rotation.x = 0.55;
      spare.castShadow = true;
      this.chassisGroup.add(spare);
    }

    // Tubular desert bed cage rails + rear Baja taillight bar
    for (const sgn of [1, -1]) {
      this._addTubeSegment([
        [sgn * cabW * 0.44, 0.94, hoopZ],
        [sgn * cabW * 0.46, 0.56, engineCenterZ - 0.1],
        [sgn * cabW * 0.44, 0.32, tailZ + 0.10],
      ], 0.028, satinCageMat, 8);
    }
    const bajaBar = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(cabW * 0.72, 0.055, 0.05)), this.brakeMat);
    bajaBar.position.set(0, 0.54, tailZ + 0.04);
    this.chassisGroup.add(bajaBar);
  }

  _buildWheelAssembly(mountX, mountY, mountZ, isFront, accentMat, darkMetalMat, chromeMat, rubberBump) {
    const s = this.spec;
    const sign = mountX >= 0 ? 1 : -1;
    const innerX = sign * Math.min(s.chassisWidth * 0.24, s.trackWidth * 0.32);
    const armLen = Math.abs(mountX - innerX);
    const r = s.wheelRadius;
    const tireWidth = Math.max(0.28, r * 0.62);

    // Chassis upper strut mount
    const topAnchor = new THREE.Group();
    topAnchor.position.set(innerX, mountY + 0.28, mountZ);
    this.chassisGroup.add(topAnchor);

    // Swing A-arm pivoted at chassis inner rail
    const armPivot = new THREE.Group();
    armPivot.position.set(innerX, mountY - 0.08, mountZ);
    const armBar = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(armLen, 0.055, 0.16)),
      darkMetalMat
    );
    armBar.position.set(sign * armLen * 0.5, 0, 0);
    armBar.castShadow = true;
    armPivot.add(armBar);
    this.chassisGroup.add(armPivot);

    // Visible Hydraulic Damper + Continuous Telescoping Piston + Coil Spring
    const strutPivot = new THREE.Group();
    strutPivot.position.copy(topAnchor.position);
    const springGroup = new THREE.Group();

    const upperTube = new THREE.Mesh(this._trackGeo(new THREE.CylinderGeometry(0.044, 0.044, 0.32, 10)), chromeMat);
    upperTube.position.y = -0.16;
    const lowerPiston = new THREE.Mesh(this._trackGeo(new THREE.CylinderGeometry(0.026, 0.026, 1.0, 10)), darkMetalMat);
    lowerPiston.position.y = -0.5;

    for (let i = 0; i < 4; i++) {
      const ring = new THREE.Mesh(this._trackGeo(new THREE.TorusGeometry(0.064, 0.015, 7, 14)), accentMat);
      ring.rotation.x = Math.PI * 0.5;
      ring.position.y = -0.12 - i * 0.085;
      springGroup.add(ring);
    }
    strutPivot.add(upperTube, lowerPiston, springGroup);
    this.chassisGroup.add(strutPivot);

    // Hub assembly moved vertically by suspension compression
    const hubPivot = new THREE.Group();
    hubPivot.position.set(mountX, mountY - s.restLength, mountZ);
    this.chassisGroup.add(hubPivot);

    const steerPivot = new THREE.Group();
    hubPivot.add(steerPivot);

    // Stationary brake caliper inside hub
    const caliper = new THREE.Mesh(
      this._trackGeo(new THREE.BoxGeometry(0.06, r * 0.34, r * 0.24)),
      this._trackMat(new THREE.MeshStandardMaterial({ color: '#d32f2f', roughness: 0.4 }))
    );
    caliper.position.set(-sign * tireWidth * 0.22, r * 0.25, -r * 0.16);
    steerPivot.add(caliper);

    const spinGroup = new THREE.Group();
    steerPivot.add(spinGroup);

    // Knobby Mud Tire Carcass (open-ended tread + hollow sidewall rings so rim cavity & spokes show cleanly!)
    const tireMat = this._trackMat(new THREE.MeshStandardMaterial({
      color: '#181b20',
      bumpMap: rubberBump,
      bumpScale: 0.025,
      roughness: 0.90,
      metalness: 0.04,
      side: THREE.DoubleSide,
    }));
    const lugH = Math.min(0.056, r * 0.08);
    const tireGeo = this._trackGeo(new THREE.CylinderGeometry(r * 0.955, r * 0.955, tireWidth, 24, 1, true));
    tireGeo.rotateZ(Math.PI * 0.5);
    const tire = new THREE.Mesh(tireGeo, tireMat);
    tire.castShadow = true;
    tire.receiveShadow = true;
    spinGroup.add(tire);

    const swRingGeo = this._trackGeo(new THREE.RingGeometry(r * 0.58, r * 0.955, 24));
    swRingGeo.rotateY(Math.PI * 0.5);
    const swFaceOut = new THREE.Mesh(swRingGeo, tireMat);
    swFaceOut.position.x = sign * tireWidth * 0.5;
    const swFaceIn = new THREE.Mesh(swRingGeo, tireMat);
    swFaceIn.position.x = -sign * tireWidth * 0.5;
    spinGroup.add(swFaceOut, swFaceIn);

    // 24 Staggered 3D Knobby Mud Lugs around circumference (outer envelope strictly <= r)
    const lugShoulderGeo = this._trackGeo(new THREE.BoxGeometry(tireWidth * 0.36, lugH, r * 0.16));
    const lugCenterGeo = this._trackGeo(new THREE.BoxGeometry(tireWidth * 0.32, lugH, r * 0.18));
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      const latSign = k % 2 === 0 ? 1 : -1;
      const lugSh = new THREE.Mesh(lugShoulderGeo, tireMat);
      lugSh.position.set(latSign * tireWidth * 0.28, Math.cos(a) * (r * 0.955), Math.sin(a) * (r * 0.955));
      lugSh.rotation.x = a;
      lugSh.castShadow = true;

      const a2 = a + Math.PI / 12;
      const lugMid = new THREE.Mesh(lugCenterGeo, tireMat);
      lugMid.position.set(0, Math.cos(a2) * (r * 0.955), Math.sin(a2) * (r * 0.955));
      lugMid.rotation.x = a2;
      spinGroup.add(lugSh, lugMid);
    }

    // Contoured Tire Sidewall Bulge Rings + Drilled Steel Brake Rotor
    const sidewallGeo = this._trackGeo(new THREE.TorusGeometry(r * 0.76, tireWidth * 0.13, 8, 22));
    sidewallGeo.rotateY(Math.PI * 0.5);
    const swOut = new THREE.Mesh(sidewallGeo, tireMat);
    swOut.position.x = sign * tireWidth * 0.42;
    const swIn = new THREE.Mesh(sidewallGeo, tireMat);
    swIn.position.x = -sign * tireWidth * 0.42;
    spinGroup.add(swOut, swIn);

    const rotorGeo = this._trackGeo(new THREE.CylinderGeometry(r * 0.46, r * 0.46, 0.036, 18));
    rotorGeo.rotateZ(Math.PI * 0.5);
    const rotorMat = this._trackMat(new THREE.MeshStandardMaterial({ color: '#b0b8c0', metalness: 0.88, roughness: 0.28 }));
    const rotor = new THREE.Mesh(rotorGeo, rotorMat);
    rotor.position.x = -sign * tireWidth * 0.14;
    spinGroup.add(rotor);

    // Deep-Dish Concave Alloy Rim + Beadlock Ring + Outer Lug Bolts
    const barrelGeo = this._trackGeo(new THREE.CylinderGeometry(r * 0.58, r * 0.58, tireWidth + 0.015, 18, 1, true));
    barrelGeo.rotateZ(Math.PI * 0.5);
    const barrel = new THREE.Mesh(barrelGeo, chromeMat);
    spinGroup.add(barrel);

    const innerDiskGeo = this._trackGeo(new THREE.CylinderGeometry(r * 0.52, r * 0.52, tireWidth * 0.16, 16));
    innerDiskGeo.rotateZ(Math.PI * 0.5);
    const innerDisk = new THREE.Mesh(innerDiskGeo, darkMetalMat);
    innerDisk.position.x = -sign * tireWidth * 0.28;
    spinGroup.add(innerDisk);

    // Beadlock outer ring + 10 perimeter lug bolts on outer wheel face
    const outerX = sign * (tireWidth * 0.5 + 0.012);
    const beadRing = new THREE.Mesh(this._trackGeo(new THREE.TorusGeometry(r * 0.56, 0.024, 8, 22)), accentMat);
    beadRing.rotation.y = Math.PI * 0.5;
    beadRing.position.x = outerX;
    spinGroup.add(beadRing);

    const boltGeo = this._trackGeo(new THREE.CylinderGeometry(0.015, 0.015, 0.026, 6));
    boltGeo.rotateZ(Math.PI * 0.5);
    for (let b = 0; b < 10; b++) {
      const ba = (b / 10) * Math.PI * 2;
      const bolt = new THREE.Mesh(boltGeo, chromeMat);
      bolt.position.set(outerX + sign * 0.014, Math.cos(ba) * r * 0.54, Math.sin(ba) * r * 0.54);
      spinGroup.add(bolt);
    }

    // 5 Twin Y-Split Concave Alloy Spokes sweeping cleanly from recessed hub to outer barrel
    const ySpokeGeo = this._trackGeo(new THREE.BoxGeometry(tireWidth * 0.16, r * 0.42, 0.040));
    for (let sp = 0; sp < 5; sp++) {
      const baseAngle = (sp / 5) * Math.PI * 2;
      for (const fork of [-0.18, 0.18]) {
        const a = baseAngle + fork;
        const spoke = new THREE.Mesh(ySpokeGeo, chromeMat);
        spoke.position.set(sign * tireWidth * 0.28, Math.cos(a) * r * 0.34, Math.sin(a) * r * 0.34);
        spoke.rotation.x = a;
        spoke.rotation.z = sign * 0.24;
        spinGroup.add(spoke);
      }
    }

    const centerCap = new THREE.Mesh(this._trackGeo(new THREE.CylinderGeometry(r * 0.16, r * 0.18, 0.09, 12)), chromeMat);
    centerCap.rotation.z = Math.PI * 0.5;
    centerCap.position.x = outerX - sign * 0.08;
    spinGroup.add(centerCap);

    this.wheels.push({
      isFront,
      sign,
      mountX,
      mountY,
      mountZ,
      innerX,
      armLen,
      topY: mountY + 0.28,
      armPivot,
      strutPivot,
      lowerPiston,
      springGroup,
      hubPivot,
      steerPivot,
      spinGroup,
    });
  }

  updateVisuals(state, dt = 0.016, headlightsActive = false) {
    this.syncFromPhysics(state, dt, headlightsActive);
  }

  /**
   * Synchronizes chassis pose, independent 4-wheel travel into arches, continuous struts,
   * steering wheel, brake lights, glowing exhaust cores, nitro flames, headlights, and ragdoll.
   */
  syncFromPhysics(state, dt = 0.016, headlightsActive = false) {
    this._flameTime += dt;
    this.root.position.copy(state.pos);
    this.chassisGroup.rotation.order = 'YXZ';
    this.chassisGroup.rotation.set(state.pitch, state.yaw, state.roll);

    const wheelComp = state.wheelComp;
    const spinAngles = state.wheelSpinAngles;
    this.wheelSpinAngle += (state.forwardSpeed / Math.max(0.3, this.spec.wheelRadius)) * dt;

    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const comp = wheelComp[i] || 0;
      const hubY = w.mountY - this.spec.restLength + comp;
      w.hubPivot.position.y = hubY;

      const dy = hubY - (w.mountY - 0.08);
      w.armPivot.rotation.z = Math.atan2(dy, w.armLen) * w.sign;

      const strutDx = w.mountX - w.innerX;
      const strutDy = hubY - w.topY;
      const strutLen = Math.max(0.20, Math.hypot(strutDx, strutDy));
      w.strutPivot.rotation.z = Math.atan2(strutDx, -strutDy);

      const pistonStart = 0.16;
      const pistonLen = Math.max(0.08, strutLen - pistonStart);
      w.lowerPiston.scale.y = pistonLen;
      w.lowerPiston.position.y = -(pistonStart + pistonLen * 0.5);
      w.springGroup.scale.y = THREE.MathUtils.clamp(strutLen / 0.52, 0.36, 2.05);

      if (w.isFront) w.steerPivot.rotation.y = state.steerAngle;
      w.spinGroup.rotation.x = spinAngles ? spinAngles[i] : this.wheelSpinAngle;
    }

    this.steeringWheel.rotation.z = -state.steerAngle * 2.1;

    const spdNorm = Math.min(1.0, Math.abs(state.forwardSpeed) / Math.max(10, this.spec.topSpeed));
    this.speedNeedlePivot.rotation.z = 1.9 - spdNorm * 3.8;

    // Glowing LED brake taillights (SUV stays deep ruby-red at rest and flares when braking)
    if (this.brakeMat) {
      const isSuv = this.spec.bodyType === 'suv';
      this.brakeMat.emissiveIntensity = isSuv
        ? (state.isBraking ? 2.6 : 0.72)
        : (state.isBraking ? 3.4 : 1.65);
    }

    // Glowing inner exhaust cores + Nitro flames
    const nitroOn = !state.isDriverDead && Boolean(state.nitroActive || state.nitroTimer > 0);
    if (this.exhaustCoreMat) {
      const heat = state.isDriverDead ? 0.15 : (nitroOn ? 3.2 : 1.0 + spdNorm * 1.4);
      this.exhaustCoreMat.color.setRGB(1.1 * heat, 0.28 * heat, 0.04 * heat);
    }

    for (let i = 0; i < this.exhaustFlames.length; i++) {
      const f = this.exhaustFlames[i];
      f.visible = nitroOn;
      if (nitroOn) {
        const flicker = 0.85 + Math.sin(this._flameTime * 48 + i * 2.1) * 0.25 + Math.random() * 0.2;
        f.scale.set(0.9 + flicker * 0.18, 0.9 + flicker * 0.18, flicker);
      }
    }

    // Auto High-Beam Headlights (subtle DRL in daylight, bright projection cones inside tunnels)
    const targetHL = state.isDriverDead ? 0.05 : (headlightsActive ? 1.0 : 0.0);
    this.headlightLevel = THREE.MathUtils.lerp(this.headlightLevel, targetHL, Math.min(1, dt * 6.5));
    const hl = this.headlightLevel;
    if (this.headlightMat) {
      this.headlightMat.emissiveIntensity = state.isDriverDead ? 0.25 : THREE.MathUtils.lerp(0.95, 3.8, hl);
    }
    if (this.headlightBeamMat) {
      this.headlightBeamMat.uniforms.uOpacity.value = state.isDriverDead ? 0.02 : THREE.MathUtils.lerp(0.06, 0.34, hl);
    }
    for (let i = 0; i < this.headlightCones.length; i++) {
      this.headlightCones[i].scale.set(1 + hl * 0.35, 1 + hl * 0.35, 1 + hl * 0.90);
    }
    if (this.headlightSpot) {
      this.headlightSpot.intensity = state.isDriverDead ? 0.15 : THREE.MathUtils.lerp(0.55, 24.0, hl);
    }
    if (this.headlightBounce) {
      this.headlightBounce.intensity = state.isDriverDead ? 0.0 : hl * 3.8;
    }

    this.chassisGroup.updateMatrixWorld(false);
    this.driver.updateDynamics(
      dt,
      state.accelFwd,
      state.accelLat,
      state.accelVert,
      state.steerAngle,
      this.chassisGroup.quaternion
    );
  }

  _buildContactShadow() {
    const s = this.spec;
    const shadowTex = this._makeCanvasTex(128, 128, (ctx, w, h) => {
      ctx.clearRect(0, 0, w, h);
      const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, 10, w * 0.5, h * 0.5, w * 0.48);
      grad.addColorStop(0.0, 'rgba(8, 10, 14, 0.72)');
      grad.addColorStop(0.55, 'rgba(10, 12, 16, 0.36)');
      grad.addColorStop(1.0, 'rgba(10, 12, 16, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);
    }, { srgb: true });
    shadowTex.wrapS = THREE.ClampToEdgeWrapping;
    shadowTex.wrapT = THREE.ClampToEdgeWrapping;

    const aoGeo = this._trackGeo(new THREE.PlaneGeometry(s.trackWidth * 1.45, s.chassisLength * 1.18));
    aoGeo.rotateX(-Math.PI * 0.5);
    this.contactShadowMat = this._trackMat(new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }));
    this.contactShadow = new THREE.Mesh(aoGeo, this.contactShadowMat);
    this.root.add(this.contactShadow);
  }

  updateContactShadow(groundY, normal, yaw) {
    if (!this.contactShadow || !this.contactShadowMat) return;
    const clearance = Math.max(0, this.root.position.y - groundY - (this.spec.wheelRadius + this.spec.restLength * 0.4));
    const fade = Math.max(0.0, 1.0 - clearance / 3.4);
    this.contactShadow.visible = fade > 0.02;
    if (!this.contactShadow.visible) return;

    this.contactShadowMat.opacity = 0.62 * fade;
    this._aoNormal.copy(normal).normalize();
    this._aoFwd.set(Math.sin(yaw), 0, Math.cos(yaw));
    const dot = this._aoFwd.dot(this._aoNormal);
    this._aoFwd.addScaledVector(this._aoNormal, -dot);
    if (this._aoFwd.lengthSq() < 1e-4) this._aoFwd.set(0, 0, 1);
    else this._aoFwd.normalize();
    this._aoRight.crossVectors(this._aoNormal, this._aoFwd).normalize();
    this._aoFwd.crossVectors(this._aoRight, this._aoNormal).normalize();

    this._aoRotMat.makeBasis(this._aoRight, this._aoNormal, this._aoFwd);
    this.contactShadow.quaternion.setFromRotationMatrix(this._aoRotMat);
    this.contactShadow.position.set(0, (groundY - this.root.position.y) + 0.06, 0);
    const stretch = 1.0 + clearance * 0.14;
    this.contactShadow.scale.set(stretch, 1, stretch);
  }

  dispose() {
    this.driver.dispose();
    for (const g of this._geos) g.dispose();
    for (const m of this._mats) m.dispose();
    for (const t of this._texs) t.dispose();
  }
}
