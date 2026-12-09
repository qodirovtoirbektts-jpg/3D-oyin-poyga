import * as THREE from 'three';
import { CAMERA_MODES } from '../config/catalog.js';
import { TUNNEL_CEILING_HEIGHT, TUNNEL_PORTAL_CLEARANCE } from '../world/tunnelSchedule.js';

/**
 * Multi-Camera Controller supporting seamless live switching (`CAM` button or `C` key):
 *  0: 3D CHASE — dynamic angled rear/side 3D perspective with speed & jump pullback
 *  1: COCKPIT — 1st-person driver POV inside open convertible over turning steering wheel;
 *               attached directly to driver eyeAnchor so neck-snap violently drops/tilts POV!
 *  2: HOOD CAM — close action camera mounted above/behind helmet watching front suspension
 */
export class CameraController {
  constructor(camera) {
    this.camera = camera;
    this.mode = 0; // 0: 3D CHASE, 1: COCKPIT, 2: HOOD CAM
    this.smoothPos = new THREE.Vector3(0, 4, -8);
    this.smoothLook = new THREE.Vector3(0, 1, 10);
    this.shakeTime = 0;
    this.shakeStrength = 0;
    this._crashZoom = 0;
    this._lastDriver = null;
    this._chaseYaw = 0;
    this._chaseY = 1.1;
    this._speedSurge = 0;

    // Preallocated scratch vectors & quaternions
    this._desiredPos = new THREE.Vector3();
    this._desiredLook = new THREE.Vector3();
    this._eyePos = new THREE.Vector3();
    this._eyeQuat = new THREE.Quaternion();
    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._quat = new THREE.Quaternion();
    this._axisY = new THREE.Vector3(0, 1, 0);
    this._headWorld = new THREE.Vector3();
  }

  getModeName() {
    return CAMERA_MODES[this.mode] || CAMERA_MODES[0];
  }

  cycleMode() {
    this.mode = (this.mode + 1) % CAMERA_MODES.length;
    return this.getModeName();
  }

  setMode(modeIndex) {
    this.mode = ((modeIndex % CAMERA_MODES.length) + CAMERA_MODES.length) % CAMERA_MODES.length;
    return this.getModeName();
  }

  addShake(strength = 0.35, duration = 0.25) {
    this.shakeStrength = Math.max(this.shakeStrength, strength);
    this.shakeTime = Math.max(this.shakeTime, duration);
  }

  _wrapAngle(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }

  snapImmediate(physics, model, terrain = null) {
    this._crashZoom = physics.isDriverDead ? 1 : 0;
    this._chaseYaw = physics.yaw;
    this._chaseY = physics.pos.y;
    this._speedSurge = 0;
    if (model && model.driver) {
      this._lastDriver = model.driver;
      model.driver.setHelmetVisible(this.mode !== 1);
    }
    this._updateTargetVectors(physics, model, terrain, 1.0);
    if (this.mode === 1 && model && model.driver) {
      this.camera.position.copy(this._eyePos);
      this.camera.quaternion.copy(this._eyeQuat);
    } else {
      this.smoothPos.copy(this._desiredPos);
      this.smoothLook.copy(this._desiredLook);
      this.camera.position.copy(this.smoothPos);
      this.camera.lookAt(this.smoothLook);
    }
  }

  _updateTargetVectors(physics, model, terrain = null, safeDt = 0.016) {
    this._euler.set(physics.pitch, physics.yaw, physics.roll, 'YXZ');
    this._quat.setFromEuler(this._euler);
    this._fwd.set(0, 0, 1).applyQuaternion(this._quat).normalize();
    this._right.set(1, 0, 0).applyQuaternion(this._quat).normalize();
    this._up.set(0, 1, 0).applyQuaternion(this._quat).normalize();

    const speedAbs = Math.abs(physics.forwardSpeed);
    const speedRatio = Math.min(1.0, speedAbs / 38.0);
    const tunState = terrain?.getTunnelState ? terrain.getTunnelState(physics.pos.z) : null;
    const tunBlend = tunState ? Math.max(tunState.darkness, tunState.roadMask * 0.85) : 0;

    if (this.mode === 0) {
      // Smooth heading yaw & vertical suspension tracking while anchoring XZ directly to the car
      // so the vehicle never outruns the camera under full throttle or nitro acceleration.
      const yawErr = this._wrapAngle(physics.yaw - this._chaseYaw);
      this._chaseYaw = this._wrapAngle(this._chaseYaw + yawErr * (1 - Math.exp(-10.5 * safeDt)));
      this._chaseY = THREE.MathUtils.lerp(this._chaseY, physics.pos.y, 1 - Math.exp(-13.5 * safeDt));
      const targetSurge = speedRatio * 0.65 + (physics.nitroTimer > 0 ? 0.35 : 0);
      this._speedSurge = THREE.MathUtils.lerp(this._speedSurge, targetSurge, 1 - Math.exp(-7.5 * safeDt));

      const chaseFwdX = Math.sin(this._chaseYaw);
      const chaseFwdZ = Math.cos(this._chaseYaw);
      const chaseRightX = chaseFwdZ;
      const chaseRightZ = -chaseFwdX;

      const isSuvOrTruck = model?.spec?.bodyType === 'suv' || model?.spec?.bodyType === 'trophy';
      const backBase = isSuvOrTruck ? 6.15 : 5.45;
      const heightBase = isSuvOrTruck ? 3.42 : 2.92;
      const baseBack = THREE.MathUtils.lerp(backBase + this._speedSurge + Math.min(1.25, physics.airtime * 0.65), 4.95, tunBlend);
      const baseHeight = THREE.MathUtils.lerp(heightBase + speedRatio * 0.35 + Math.min(0.85, physics.airtime * 0.45), 2.75, tunBlend);

      const backDist = THREE.MathUtils.lerp(baseBack, 3.6, this._crashZoom);
      const heightOff = THREE.MathUtils.lerp(baseHeight, 1.9, this._crashZoom);
      const sideAngleOffset = THREE.MathUtils.lerp(0.0, 1.45, this._crashZoom);
      const lookFwd = THREE.MathUtils.lerp(16.5 + speedRatio * 5.0, 0.4, this._crashZoom);

      this._desiredPos.set(
        physics.pos.x - chaseFwdX * backDist - chaseRightX * sideAngleOffset,
        this._chaseY + heightOff,
        physics.pos.z - chaseFwdZ * backDist - chaseRightZ * sideAngleOffset
      );

      // Aim well ahead of the hood/roof over upcoming road curve
      let lookX = physics.pos.x + chaseFwdX * lookFwd;
      const lookZ = physics.pos.z + chaseFwdZ * lookFwd;
      let lookGroundY = this._chaseY + (isSuvOrTruck ? 0.65 : 0.55);
      if (terrain && this._crashZoom < 0.5) {
        const curvePreviewX = terrain.sampleRoadCenterX(lookZ);
        lookX = THREE.MathUtils.lerp(lookX, curvePreviewX, 0.24 * (1 - this._crashZoom));
        lookGroundY = THREE.MathUtils.lerp(
          lookGroundY,
          terrain.sampleHeight(lookX, lookZ) + 0.85,
          0.45
        );
      }
      this._desiredLook.set(lookX, lookGroundY, lookZ);
    } else if (this.mode === 1 && model && model.driver) {
      // Mode 1: True 1st-Person Cockpit POV attached to driver helmet eyeAnchor!
      model.chassisGroup.updateMatrixWorld(true);
      model.driver.eyeAnchor.getWorldPosition(this._eyePos);

      model.driver.headGroup.getWorldQuaternion(this._eyeQuat);
      this._quat.setFromAxisAngle(this._axisY, Math.PI);
      this._eyeQuat.multiply(this._quat);

      if (!physics.isDriverDead) {
        this._eyePos.addScaledVector(this._fwd, 0.22).addScaledVector(this._up, -0.02);
        this._euler.setFromQuaternion(this._eyeQuat, 'YXZ');
        this._euler.x = THREE.MathUtils.clamp(this._euler.x - 0.08, -0.50, 0.38);
        this._euler.z = THREE.MathUtils.clamp(this._euler.z * 0.72, -0.55, 0.55);
        this._eyeQuat.setFromEuler(this._euler);
      }
    } else {
      // Mode 2: Close Hood / Action Cam mounted forward/above roofline watching trail ahead
      if (model && model.hoodCamAnchor) {
        model.chassisGroup.updateMatrixWorld(true);
        model.hoodCamAnchor.getWorldPosition(this._desiredPos);
      } else {
        this._desiredPos.copy(physics.pos)
          .addScaledVector(this._fwd, -0.95)
          .addScaledVector(this._up, 1.58);
      }
      this._desiredLook.copy(physics.pos)
        .addScaledVector(this._fwd, 14.0)
        .addScaledVector(this._up, 0.35);
    }
  }

  update(dt, physics, model, terrain) {
    const safeDt = Math.min(dt, 0.05);
    this._crashZoom = THREE.MathUtils.lerp(this._crashZoom, physics.isDriverDead ? 1 : 0, safeDt * 4.5);

    if (model && model.driver) {
      this._lastDriver = model.driver;
      model.driver.setHelmetVisible(this.mode !== 1);
    }

    this._updateTargetVectors(physics, model, terrain, safeDt);

    // Subtle dynamic speed FOV without distorting horizon or shrinking road
    const targetFov = this.mode === 1 ? 80 : (64 + Math.min(11, Math.abs(physics.forwardSpeed) * 0.24));
    if (Math.abs(this.camera.fov - targetFov) > 0.1) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, safeDt * 6);
      this.camera.updateProjectionMatrix();
    }

    if (this.mode === 1 && model && model.driver) {
      this.camera.position.copy(this._eyePos);
      this.camera.quaternion.copy(this._eyeQuat);
    } else if (this.mode === 0) {
      this.smoothPos.copy(this._desiredPos);
      this.smoothLook.copy(this._desiredLook);

      if (terrain) {
        const minCamY = terrain.sampleHeight(this.smoothPos.x, this.smoothPos.z) + 1.35;
        if (this.smoothPos.y < minCamY) this.smoothPos.y = minCamY;
        const camTun = terrain.getTunnelState ? terrain.getTunnelState(this.smoothPos.z) : null;
        if (camTun && (camTun.inside || camTun.roadMask > 0.35)) {
          const cx = terrain.sampleRoadCenterX(this.smoothPos.z);
          const roadY = terrain.sampleHeight(cx, this.smoothPos.z);
          const ceilingCap = roadY + Math.min(TUNNEL_CEILING_HEIGHT - 1.15, TUNNEL_PORTAL_CLEARANCE - 0.65);
          if (this.smoothPos.y > ceilingCap) this.smoothPos.y = ceilingCap;
        }
      }

      this.camera.position.copy(this.smoothPos);
      this.camera.lookAt(this.smoothLook);
    } else {
      const followRate = 28.0;
      const lerpAmt = 1 - Math.exp(-followRate * safeDt);
      this.smoothPos.lerp(this._desiredPos, lerpAmt);
      this.smoothLook.lerp(this._desiredLook, lerpAmt);
      this.camera.position.copy(this.smoothPos);
      this.camera.lookAt(this.smoothLook);
    }

    // Apply impact camera shake cleanly
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - safeDt);
      const decay = this.shakeTime > 0 ? this.shakeStrength * (this.shakeTime / 0.28) : 0;
      this.camera.position.x += (Math.random() - 0.5) * decay;
      this.camera.position.y += (Math.random() - 0.5) * decay;
      if (this.shakeTime <= 0) this.shakeStrength = 0;
    }
  }

  /**
   * Orbit showroom camera around selected vehicle in Main Menu garage.
   */
  updateMenuOrbit(timeSec, modelPos, model) {
    const drv = model?.driver || this._lastDriver;
    if (drv) drv.setHelmetVisible(true);
    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 780;
    const r = isNarrow ? 5.6 : 5.8;
    const angle = timeSec * 0.38 + 0.62;
    if (Math.abs(this.camera.fov - 50) > 0.1) {
      this.camera.fov = 50;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.set(
      modelPos.x + Math.sin(angle) * r,
      modelPos.y + (isNarrow ? 2.1 : 1.95),
      modelPos.z + Math.cos(angle) * r
    );
    // Shift camera aim slightly right on desktop so car renders cleanly in open left/center showcase next to info card
    const aimOffsetX = isNarrow ? 0 : 1.05;
    this.camera.lookAt(modelPos.x + aimOffsetX, modelPos.y + 0.55, modelPos.z + 0.10);
  }
}
