import * as THREE from 'three';

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

/**
 * Articulated open-cockpit 3D driver with protruding helmet, live G-force head sway,
 * steering arm kinematics, eye camera anchor, and ragdoll neck-snap failure state.
 */
export class DriverRagdoll {
  constructor(accentColor = '#FFD54F') {
    this.root = new THREE.Group();
    this.upperBody = new THREE.Group();
    this.upperBody.position.set(0, 0.14, 0);
    this.root.add(this.upperBody);

    this.neckPivot = new THREE.Group();
    this.neckPivot.position.set(0, 0.44, 0.01);
    this.upperBody.add(this.neckPivot);

    this.headGroup = new THREE.Group();
    this.headGroup.position.set(0, 0.16, 0.01);
    this.neckPivot.add(this.headGroup);

    // Camera anchor inside helmet at driver eye level
    this.eyeAnchor = new THREE.Object3D();
    this.eyeAnchor.position.set(0, 0.05, 0.16);
    this.headGroup.add(this.eyeAnchor);

    // Hitbox center of exposed helmet
    this.headHitAnchor = new THREE.Object3D();
    this.headHitAnchor.position.set(0, 0.06, 0.0);
    this.headGroup.add(this.headHitAnchor);

    this._mats = [];
    this._geos = [];
    this._buildMeshes(accentColor);

    this.broken = false;
    this.neckAngles = new THREE.Vector3(); // x = pitch, y = yaw, z = roll
    this.neckVel = new THREE.Vector3();
    this.bodyAngles = new THREE.Vector3();
    this.bodyVel = new THREE.Vector3();
    this.snapDir = new THREE.Vector2(1, 0.25);

    // Relative position of steering wheel center in upperBody space
    this._wheelRel = new THREE.Vector3(0, 0.12, 0.36);

    // Scratch vectors (no per-frame new() allocations)
    this._tmpDown = new THREE.Vector3();
    this._tmpQuat = new THREE.Quaternion();
  }

  _trackGeo(g) { this._geos.push(g); return g; }
  _trackMat(m) { this._mats.push(m); return m; }

  setSteeringTarget(relX, relY, relZ) {
    this._wheelRel.set(relX, relY, relZ);
  }

  setHelmetVisible(visible) {
    const show = Boolean(visible);
    if (this._helmetMeshes) {
      for (let i = 0; i < this._helmetMeshes.length; i++) {
        this._helmetMeshes[i].visible = show;
      }
    }
  }

  _buildMeshes(accentColor) {
    const suitMat = this._trackMat(new THREE.MeshStandardMaterial({ color: '#263238', roughness: 0.78 }));
    const stripeMat = this._trackMat(new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.42 }));
    const skinMat = this._trackMat(new THREE.MeshStandardMaterial({ color: '#f1c27d', roughness: 0.65 }));
    const gloveMat = this._trackMat(new THREE.MeshStandardMaterial({ color: '#c62828', roughness: 0.55 }));
    const helmetMat = this._trackMat(new THREE.MeshStandardMaterial({ color: '#f5f5f5', metalness: 0.35, roughness: 0.22 }));
    const visorMat = this._trackMat(new THREE.MeshStandardMaterial({ color: '#101820', metalness: 0.85, roughness: 0.12 }));

    // Pelvis / seated hips
    const hips = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.38, 0.18, 0.30)), suitMat);
    hips.position.set(0, 0.08, 0.02);
    hips.castShadow = true;
    this.root.add(hips);

    // Torso chest
    const chest = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.40, 0.42, 0.24)), suitMat);
    chest.position.set(0, 0.21, 0.0);
    chest.castShadow = true;
    chest.receiveShadow = true;
    this.upperBody.add(chest);

    // Racing suit chest stripe & harness belts
    const stripe = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.11, 0.43, 0.25)), stripeMat);
    stripe.position.set(0, 0.21, 0.0);
    this.upperBody.add(stripe);

    const strapGeo = this._trackGeo(new THREE.BoxGeometry(0.055, 0.43, 0.255));
    const strapL = new THREE.Mesh(strapGeo, gloveMat);
    strapL.position.set(0.11, 0.215, 0.0);
    const strapR = new THREE.Mesh(strapGeo, gloveMat);
    strapR.position.set(-0.11, 0.215, 0.0);
    this.upperBody.add(strapL, strapR);

    // Left & Right articulated arms reaching steering wheel rim dynamically
    this.leftArmPivot = new THREE.Group();
    this.leftArmPivot.rotation.order = 'YXZ';
    this.leftArmPivot.position.set(0.22, 0.36, 0.04);
    this.rightArmPivot = new THREE.Group();
    this.rightArmPivot.rotation.order = 'YXZ';
    this.rightArmPivot.position.set(-0.22, 0.36, 0.04);

    // Unit-length arm oriented along +Z (0..1) for exact IK reach scaling
    const armGeo = this._trackGeo(new THREE.CylinderGeometry(0.052, 0.046, 1.0, 10));
    armGeo.rotateX(Math.PI * 0.5);
    armGeo.translate(0, 0, 0.5);
    const handGeo = this._trackGeo(new THREE.SphereGeometry(0.055, 10, 8));

    this.leftArmMesh = new THREE.Mesh(armGeo, suitMat);
    this.leftArmMesh.castShadow = true;
    this.leftHandMesh = new THREE.Mesh(handGeo, gloveMat);
    this.leftArmPivot.add(this.leftArmMesh, this.leftHandMesh);

    this.rightArmMesh = new THREE.Mesh(armGeo, suitMat);
    this.rightArmMesh.castShadow = true;
    this.rightHandMesh = new THREE.Mesh(handGeo, gloveMat);
    this.rightArmPivot.add(this.rightArmMesh, this.rightHandMesh);

    this.upperBody.add(this.leftArmPivot, this.rightArmPivot);

    // Exposed neck column + collar
    const collar = new THREE.Mesh(this._trackGeo(new THREE.CylinderGeometry(0.11, 0.13, 0.07, 12)), suitMat);
    collar.position.set(0, 0.43, 0.01);
    this.upperBody.add(collar);

    const neck = new THREE.Mesh(this._trackGeo(new THREE.CylinderGeometry(0.068, 0.078, 0.18, 12)), skinMat);
    neck.position.set(0, 0.08, 0);
    neck.castShadow = true;
    this.neckPivot.add(neck);

    // Helmet shell + face + visor (high visibility silhouette)
    const helmet = new THREE.Mesh(this._trackGeo(new THREE.SphereGeometry(0.20, 18, 14)), helmetMat);
    helmet.scale.set(0.95, 1.04, 1.08);
    helmet.position.set(0, 0.06, 0);
    helmet.castShadow = true;
    helmet.receiveShadow = true;
    this.headGroup.add(helmet);

    const crest = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.075, 0.19, 0.34)), stripeMat);
    crest.position.set(0, 0.17, -0.02);
    this.headGroup.add(crest);

    // Chin/jaw visible under open-face visor
    const jaw = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.18, 0.12, 0.14)), skinMat);
    jaw.position.set(0, -0.03, 0.14);
    this.headGroup.add(jaw);

    // Tinted racing visor across front
    const visor = new THREE.Mesh(this._trackGeo(new THREE.BoxGeometry(0.31, 0.11, 0.16)), visorMat);
    visor.position.set(0, 0.07, 0.13);
    this.headGroup.add(visor);

    this._helmetMeshes = [helmet, crest, jaw, visor];
  }

  reset() {
    this.broken = false;
    this.neckAngles.set(0, 0, 0);
    this.neckVel.set(0, 0, 0);
    this.bodyAngles.set(0, 0, 0);
    this.bodyVel.set(0, 0, 0);
    this.neckPivot.position.set(0, 0.44, 0.01);
    this.upperBody.rotation.set(0, 0, 0);
    this.neckPivot.rotation.set(0, 0, 0);
  }

  snapNeck(latImpulse = 1.0, fwdImpulse = -0.6, strength = 1.0) {
    if (this.broken) return;
    this.broken = true;
    const signX = latImpulse >= 0 ? 1 : -1;
    this.snapDir.set(signX, fwdImpulse >= 0 ? 1 : -1);
    // Violent bone-snap whip impulse
    this.neckVel.set(
      (fwdImpulse >= 0 ? 14 : -16) * strength,
      signX * 10.5 * strength,
      -signX * 22.0 * strength
    );
    this.bodyVel.set(4.5 * strength, signX * 2.0, -signX * 5.0 * strength);
    // Slight sudden axial neck compression offset on snap
    this.neckPivot.position.set(signX * 0.03, 0.40, -0.02);
  }

  updateDynamics(dt, accelFwd, accelLat, accelVert, steerAngle, carQuaternion) {
    const safeDt = Math.min(dt, 0.033);

    if (!this.broken) {
      // Live G-force spring-damper for torso and helmet
      const targetBodyPitch = clamp(accelFwd * 0.012, -0.22, 0.24);
      const targetBodyRoll = clamp(accelLat * 0.014, -0.24, 0.24);
      const kBody = 85.0;
      const dBody = 12.0;

      this.bodyVel.x += ((targetBodyPitch - this.bodyAngles.x) * kBody - this.bodyVel.x * dBody) * safeDt;
      this.bodyVel.z += ((targetBodyRoll - this.bodyAngles.z) * kBody - this.bodyVel.z * dBody) * safeDt;
      this.bodyAngles.addScaledVector(this.bodyVel, safeDt);

      const targetHeadPitch = clamp(accelFwd * 0.018 + accelVert * 0.008, -0.34, 0.36);
      const targetHeadRoll = clamp(accelLat * 0.019, -0.32, 0.32);
      const targetHeadYaw = clamp(steerAngle * 0.45, -0.35, 0.35);
      const kHead = 115.0;
      const dHead = 13.5;

      this.neckVel.x += ((targetHeadPitch - this.neckAngles.x) * kHead - this.neckVel.x * dHead) * safeDt;
      this.neckVel.y += ((targetHeadYaw - this.neckAngles.y) * kHead - this.neckVel.y * dHead) * safeDt;
      this.neckVel.z += ((targetHeadRoll - this.neckAngles.z) * kHead - this.neckVel.z * dHead) * safeDt;
      this.neckAngles.addScaledVector(this.neckVel, safeDt);

      // Circular steering-wheel rim tracking kinematics (wheelR = 0.155, angle = -steerAngle * 2.1)
      const wheelR = 0.155;
      const wheelAngle = -steerAngle * 2.1;
      const cosA = Math.cos(wheelAngle);
      const sinA = Math.sin(wheelAngle);
      const cosTilt = Math.cos(-0.38);
      const sinTilt = Math.sin(-0.38);

      const gxL = this._wheelRel.x + wheelR * cosA;
      const gyL = this._wheelRel.y + wheelR * sinA * cosTilt;
      const gzL = this._wheelRel.z + wheelR * sinA * sinTilt;
      this._aimArm(this.leftArmPivot, this.leftArmMesh, this.leftHandMesh, gxL, gyL, gzL);

      const gxR = this._wheelRel.x - wheelR * cosA;
      const gyR = this._wheelRel.y - wheelR * sinA * cosTilt;
      const gzR = this._wheelRel.z - wheelR * sinA * sinTilt;
      this._aimArm(this.rightArmPivot, this.rightArmMesh, this.rightHandMesh, gxR, gyR, gzR);
    } else {
      // Ragdoll broken neck gravity slump in car-local space
      this._tmpDown.set(0, -1, 0);
      if (carQuaternion) {
        this._tmpQuat.copy(carQuaternion).invert();
        this._tmpDown.applyQuaternion(this._tmpQuat);
      }
      // Pull head strongly sideways + forward/back along snap direction & world gravity
      const slumpPitch = clamp(this._tmpDown.z * 1.15 + this.snapDir.y * 0.85, -1.25, 1.35);
      const slumpRoll = clamp(-this._tmpDown.x * 1.35 - this.snapDir.x * 1.15, -1.55, 1.55);
      const slumpYaw = this.snapDir.x * 0.65;

      this.neckVel.x += ((slumpPitch - this.neckAngles.x) * 28.0 - this.neckVel.x * 3.8) * safeDt;
      this.neckVel.y += ((slumpYaw - this.neckAngles.y) * 22.0 - this.neckVel.y * 4.2) * safeDt;
      this.neckVel.z += ((slumpRoll - this.neckAngles.z) * 32.0 - this.neckVel.z * 3.5) * safeDt;
      this.neckAngles.x = clamp(this.neckAngles.x + this.neckVel.x * safeDt, -1.35, 1.45);
      this.neckAngles.y = clamp(this.neckAngles.y + this.neckVel.y * safeDt, -1.1, 1.1);
      this.neckAngles.z = clamp(this.neckAngles.z + this.neckVel.z * safeDt, -1.65, 1.65);

      const bodySlumpX = clamp(0.32 + this._tmpDown.z * 0.25, -0.35, 0.55);
      const bodySlumpZ = clamp(-this.snapDir.x * 0.34, -0.5, 0.5);
      this.bodyVel.x += ((bodySlumpX - this.bodyAngles.x) * 18.0 - this.bodyVel.x * 5.0) * safeDt;
      this.bodyVel.z += ((bodySlumpZ - this.bodyAngles.z) * 18.0 - this.bodyVel.z * 5.0) * safeDt;
      this.bodyAngles.x = clamp(this.bodyAngles.x + this.bodyVel.x * safeDt, -0.45, 0.65);
      this.bodyAngles.z = clamp(this.bodyAngles.z + this.bodyVel.z * safeDt, -0.55, 0.55);

      // Arms drop limply off steering wheel under ragdoll slump
      this.leftArmPivot.rotation.x = THREE.MathUtils.lerp(this.leftArmPivot.rotation.x, 0.92, safeDt * 6);
      this.rightArmPivot.rotation.x = THREE.MathUtils.lerp(this.rightArmPivot.rotation.x, 0.85, safeDt * 6);
      this.leftArmPivot.rotation.y = THREE.MathUtils.lerp(this.leftArmPivot.rotation.y, 0.28, safeDt * 5);
      this.rightArmPivot.rotation.y = THREE.MathUtils.lerp(this.rightArmPivot.rotation.y, -0.28, safeDt * 5);
      this.leftArmMesh.scale.z = THREE.MathUtils.lerp(this.leftArmMesh.scale.z, 0.36, safeDt * 6);
      this.rightArmMesh.scale.z = THREE.MathUtils.lerp(this.rightArmMesh.scale.z, 0.36, safeDt * 6);
      this.leftHandMesh.position.z = this.leftArmMesh.scale.z;
      this.rightHandMesh.position.z = this.rightArmMesh.scale.z;
    }

    this.upperBody.rotation.set(this.bodyAngles.x, 0, this.bodyAngles.z);
    this.neckPivot.rotation.set(this.neckAngles.x, this.neckAngles.y, this.neckAngles.z);
  }

  _aimArm(pivot, armMesh, handMesh, tx, ty, tz) {
    const dx = tx - pivot.position.x;
    const dy = ty - pivot.position.y;
    const dz = tz - pivot.position.z;
    const horiz = Math.max(0.01, Math.hypot(dx, dz));
    const len = clamp(Math.hypot(horiz, dy), 0.22, 0.66);
    pivot.rotation.y = Math.atan2(dx, dz);
    pivot.rotation.x = -Math.atan2(dy, horiz);
    armMesh.scale.z = len;
    handMesh.position.z = len;
  }

  dispose() {
    for (const g of this._geos) g.dispose();
    for (const m of this._mats) m.dispose();
  }
}
