import * as THREE from 'three';
import {
  FUEL_CAN_INTERVAL_METERS,
  STUCK_WAIT_SECONDS,
  getBiomeAtDistance,
  getEffectiveStats,
} from '../config/catalog.js';
import { TUNNEL_CEILING_HEIGHT, TUNNEL_CURB_WIDTH } from '../world/tunnelSchedule.js';
import { computeWaterMudDrag, stepAirborneStabilization } from '../world/trackCurves.js';

const FIXED_DT = 1 / 120;
const GRAVITY = 20.5;

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * 120 Hz fixed-timestep 3D arcade-realistic suspension & chassis solver.
 * Handles 4-wheel spring-damper travel, dynamic squat/dive/roll weight transfer,
 * mid-air flip stunts, overhead arch & inverted head collision neck-snaps.
 */
export class VehiclePhysics {
  constructor() {
    this.spec = getEffectiveStats('buggy', {});
    this.pos = new THREE.Vector3(0, 0.85, 0);
    this.vel = new THREE.Vector3(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.yawRate = 0;
    this.steerAngle = 0;

    this.wheelComp = [0, 0, 0, 0];     // FL, FR, RL, RR upward travel inside arches
    this.prevWheelComp = [0, 0, 0, 0];
    this.wheelGround = [false, false, false, false];
    this.wheelSpinAngles = [0, 0, 0, 0];
    this.wheelAngVel = [0, 0, 0, 0];

    this.forwardSpeed = 0;
    this.latSpeed = 0;
    this.accelFwd = 0;
    this.accelLat = 0;
    this.accelVert = 0;
    this.isBraking = false;
    this.isAccelerating = false;
    this.inWater = false;
    this.inMud = false;
    this.waterDepth = 0;

    this.isDriverDead = false;
    this.deathReason = '';
    this.fuelSeconds = 65;
    this.maxFuelSeconds = 65;
    this.engineStopped = false;
    this._outOfFuelTimer = 0;
    this.nitroTimer = 0;
    this.stuckTimer = 0;
    this.canNudge = false;

    this.distanceMeters = 0;
    this.score = 0;
    this.flips = 0;
    this.combo = 0;
    this.airtime = 0;
    this.wasAirborne = false;
    this.airPitchAccum = 0;
    this.lowFuelWarned = false;

    this._accumulator = 0;
    this._dustTimer = 0;
    this._impactCooldown = 0;
    this._bumpCooldown = 0;
    this._prevSpeedFwd = 0;
    this._prevSpeedLat = 0;
    this._prevVelY = 0;

    // Preallocated scratch objects (zero per-frame GC churn)
    this._euler = new THREE.Euler(0, 0, 0, 'YXZ');
    this._quat = new THREE.Quaternion();
    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._mountPos = new THREE.Vector3();
    this._normal = new THREE.Vector3();
    this._headPos = new THREE.Vector3();
    this._supPt = new THREE.Vector3();
    this._relPt = new THREE.Vector3();
    this._supportPoints = [];
    this._cornerSpecs = [
      [0, 0, +1, +1],
      [0, 0, -1, +1],
      [0, 0, +1, -1],
      [0, 0, -1, -1],
    ];
    this._spineOffsets = [-0.62, 0.0, 0.62];
    this._rebuildGeometryCache();
  }

  _rebuildGeometryCache() {
    const s = this.spec;
    const halfWB = s.wheelbase * 0.5;
    const halfTW = s.trackWidth * 0.5;
    this._cornerSpecs[0][0] = +halfTW; this._cornerSpecs[0][1] = +halfWB;
    this._cornerSpecs[1][0] = -halfTW; this._cornerSpecs[1][1] = +halfWB;
    this._cornerSpecs[2][0] = +halfTW; this._cornerSpecs[2][1] = -halfWB;
    this._cornerSpecs[3][0] = -halfTW; this._cornerSpecs[3][1] = -halfWB;

    const L = s.chassisLength;
    const W = s.chassisWidth;
    const isFormula = s.id === 'formula';
    const seatX = isFormula ? 0.0 : W * 0.21;
    const cabinCenterZ = -0.0616 * L;
    const wsTopZ = 0.1232 * L - 0.15;

    this._supportPoints = [
      [+W * 0.44, 0.72, wsTopZ],
      [-W * 0.44, 0.72, wsTopZ],
      [seatX, 0.60, cabinCenterZ - 0.34],
      [+W * 0.44, 0.34, L * 0.44],
      [-W * 0.44, 0.34, L * 0.44],
      [+W * 0.44, 0.41, -L * 0.44],
      [-W * 0.44, 0.41, -L * 0.44],
    ];
    if (!isFormula) {
      this._supportPoints.push([-seatX, 0.60, cabinCenterZ - 0.34]);
    }
  }

  reset(vehicleId, upgrades, terrain) {
    this.spec = getEffectiveStats(vehicleId, upgrades);
    this._rebuildGeometryCache();
    const startZ = 2.0;
    const startX = terrain ? terrain.sampleRoadCenterX(startZ) : 0;
    const startY = (terrain ? terrain.sampleHeight(startX, startZ) : 0) + this.spec.wheelRadius + this.spec.restLength;

    this.pos.set(startX, startY, startZ);
    this.vel.set(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.yawRate = 0;
    this.steerAngle = 0;

    this.wheelComp.fill(0.08);
    this.prevWheelComp.fill(0.08);
    this.wheelGround.fill(true);
    this.wheelSpinAngles.fill(0);
    this.wheelAngVel.fill(0);

    this.forwardSpeed = 0;
    this.latSpeed = 0;
    this.accelFwd = 0;
    this.accelLat = 0;
    this.accelVert = 0;
    this.isBraking = false;
    this.isAccelerating = false;
    this.inWater = false;
    this.inMud = false;
    this.waterDepth = 0;

    this.isDriverDead = false;
    this.deathReason = '';
    this.maxFuelSeconds = this.spec.fuelSeconds;
    this.fuelSeconds = this.spec.fuelSeconds;
    this.engineStopped = false;
    this._outOfFuelTimer = 0;
    this.nitroTimer = 0;
    this.stuckTimer = 0;
    this.canNudge = false;

    this.distanceMeters = 0;
    this.score = 0;
    this.flips = 0;
    this.combo = 0;
    this.airtime = 0;
    this.wasAirborne = false;
    this.airPitchAccum = 0;
    this.lowFuelWarned = false;

    this._accumulator = 0;
    this._dustTimer = 0;
    this._impactCooldown = 0;
    this._bumpCooldown = 0;
    this._prevSpeedFwd = 0;
    this._prevSpeedLat = 0;
    this._prevVelY = 0;
  }

  revive(terrain) {
    const safeZ = Math.max(2.0, this.pos.z);
    const safeX = terrain ? terrain.sampleRoadCenterX(safeZ) : this.pos.x;
    const groundY = terrain ? terrain.sampleHeight(safeX, safeZ) : 0;

    this.isDriverDead = false;
    this.deathReason = '';
    this.fuelSeconds = Math.max(this.fuelSeconds, this.maxFuelSeconds * 0.65);
    this.engineStopped = false;
    this._outOfFuelTimer = 0;
    this.pos.set(safeX, groundY + this.spec.wheelRadius + this.spec.restLength + 0.5, safeZ);
    this.vel.set(0, 0, 0);
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.yawRate = 0;
    this.stuckTimer = 0;
    this._impactCooldown = 0;
    this._bumpCooldown = 0;
    this.canNudge = false;
    this.inWater = false;
    this.inMud = false;
    this.waterDepth = 0;
  }

  nudge(terrain) {
    if (this.isDriverDead) return;
    const centerX = terrain ? terrain.sampleRoadCenterX(this.pos.z) : this.pos.x;
    const groundY = terrain ? terrain.sampleHeight(this.pos.x, this.pos.z) : this.pos.y;
    this.pos.y = Math.max(this.pos.y + 0.75, groundY + this.spec.wheelRadius + this.spec.restLength + 0.35);
    this.pos.x = THREE.MathUtils.lerp(this.pos.x, centerX, 0.35);
    this.vel.y = Math.max(this.vel.y, 4.2);
    this.pitch = 0;
    this.roll = 0;
    this.pitchVel = 0;
    this.rollVel = 0;
    this.stuckTimer = 0;
    this.canNudge = false;
  }

  _updateBasis() {
    this._euler.set(this.pitch, this.yaw, this.roll, 'YXZ');
    this._quat.setFromEuler(this._euler);
    this._right.set(1, 0, 0).applyQuaternion(this._quat).normalize();
    this._up.set(0, 1, 0).applyQuaternion(this._quat).normalize();
    this._fwd.set(0, 0, 1).applyQuaternion(this._quat).normalize();
  }

  step(dt, input, terrain, dust, callbacks = {}) {
    const safeDt = Math.min(dt, 0.05);
    this._accumulator += safeDt;

    // Fuel consumption & nitro decay outside fixed loop (extended tank autonomy)
    if (!this.isDriverDead) {
      const burnRate = input.gas ? 0.80 : 0.24;
      this.fuelSeconds = Math.max(0, this.fuelSeconds - safeDt * burnRate);
      if (this.fuelSeconds <= 0) {
        if (!this.engineStopped) {
          this.engineStopped = true;
          this.nitroTimer = 0;
          if (callbacks.onEngineStop) callbacks.onEngineStop();
        }
        this._outOfFuelTimer += safeDt;
      } else {
        this.engineStopped = false;
        this._outOfFuelTimer = 0;
        if (this.fuelSeconds <= this.maxFuelSeconds * 0.2 && !this.lowFuelWarned) {
          this.lowFuelWarned = true;
          if (callbacks.onLowFuel) callbacks.onLowFuel();
        } else if (this.fuelSeconds > this.maxFuelSeconds * 0.25) {
          this.lowFuelWarned = false;
        }
      }
      if (this.nitroTimer > 0) this.nitroTimer = Math.max(0, this.nitroTimer - safeDt);
    }

    while (this._accumulator >= FIXED_DT) {
      this._substep(FIXED_DT, input, terrain, dust, callbacks);
      this._accumulator -= FIXED_DT;
    }

    // Smooth G-force accelerations for driver ragdoll animation
    const invDt = safeDt > 0.001 ? 1 / safeDt : 60;
    this.accelFwd = THREE.MathUtils.lerp(this.accelFwd, (this.forwardSpeed - this._prevSpeedFwd) * invDt, 0.25);
    this.accelLat = THREE.MathUtils.lerp(this.accelLat, (this.latSpeed - this._prevSpeedLat) * invDt, 0.25);
    this.accelVert = THREE.MathUtils.lerp(this.accelVert, (this.vel.y - this._prevVelY) * invDt, 0.25);
    this._prevSpeedFwd = this.forwardSpeed;
    this._prevSpeedLat = this.latSpeed;
    this._prevVelY = this.vel.y;

    // Update pickups in world space
    if (terrain && !this.isDriverDead) {
      this._checkPickups(terrain, callbacks);
    }

    // Distance & score progression (+Z forward track)
    const distNow = Math.max(0, Math.floor(this.pos.z - 2.0));
    if (distNow > this.distanceMeters) {
      this.score += (distNow - this.distanceMeters) * 5;
      this.distanceMeters = distNow;
    }

    // Stuck detection
    if (!this.isDriverDead && Math.abs(this.forwardSpeed) < 1.1 && this.fuelSeconds > 0 && (input.gas || input.brake || this._up.y < 0.72)) {
      this.stuckTimer += safeDt;
      if (this.stuckTimer >= STUCK_WAIT_SECONDS) this.canNudge = true;
    } else if (Math.abs(this.forwardSpeed) > 2.2) {
      this.stuckTimer = 0;
      this.canNudge = false;
    }

    if (!this.isDriverDead && this.fuelSeconds <= 0 && (Math.abs(this.forwardSpeed) < 0.55 || this._outOfFuelTimer >= 3.5)) {
      if (callbacks.onOutOfFuel) callbacks.onOutOfFuel();
    }
  }

  _substep(dt, input, terrain, dust, callbacks) {
    const s = this.spec;
    this._updateBasis();

    const biome = getBiomeAtDistance(this.distanceMeters);
    const halfWB = s.wheelbase * 0.5;
    const halfTW = s.trackWidth * 0.5;
    const mountY = 0.12;
    const maxComp = s.restLength + 0.18;
    const minDroop = -s.restLength * 0.14;

    const kWheel = s.springStiffness * 0.056;
    const dWheel = s.damping * 0.165;

    if (this._impactCooldown > 0) {
      this._impactCooldown = Math.max(0, this._impactCooldown - dt);
    }
    if (this._bumpCooldown > 0) {
      this._bumpCooldown = Math.max(0, this._bumpCooldown - dt);
    }

    let totalNormalY = 0;
    let pitchTorque = 0;
    let rollTorque = 0;
    let groundedCount = 0;

    // 4 Independent corners: FL(+X,+Z), FR(-X,+Z), RL(+X,-Z), RR(-X,-Z) using preallocated cache
    for (let i = 0; i < 4; i++) {
      const corner = this._cornerSpecs[i];
      const lx = corner[0];
      const lz = corner[1];
      const xSign = corner[2];
      const zSign = corner[3];
      this._mountPos.copy(this.pos)
        .addScaledVector(this._right, lx)
        .addScaledVector(this._up, mountY)
        .addScaledVector(this._fwd, lz);

      const gy = terrain.sampleWheelHeight
        ? terrain.sampleWheelHeight(this._mountPos.x, this._mountPos.z)
        : terrain.sampleHeight(this._mountPos.x, this._mountPos.z);
      // Full-droop bottom of tire relative to mountY
      const droopReach = s.restLength + s.wheelRadius;
      const rayHeight = this._mountPos.y - gy;
      const penetration = droopReach - rayHeight;

      this.prevWheelComp[i] = this.wheelComp[i];
      if (penetration > 0 && this._up.y > 0.15) {
        const clampedComp = clamp(penetration, 0, maxComp);
        this.wheelComp[i] = clampedComp;
        this.wheelGround[i] = true;
        groundedCount++;

        const compVel = clamp((clampedComp - this.prevWheelComp[i]) / dt, -16, 16);
        let springForce = clampedComp * kWheel + compVel * dWheel;

        // Progressive bump-stop if heavy landing exceeds full arch travel
        if (penetration > maxComp) {
          springForce += (penetration - maxComp) * kWheel * 2.8;
        }
        springForce = Math.max(0, springForce);

        if (compVel > 4.2 && this._bumpCooldown <= 0 && !this.isDriverDead) {
          this._bumpCooldown = 0.16;
          if (callbacks.onLanding) callbacks.onLanding(4.8);
        }

        totalNormalY += springForce;
        // Clamp suspension velocity spike used for rotational torque so crest/bump hits stay stable
        const torqueCompVel = clamp(compVel, -6.5, 6.5);
        const torqueForce = Math.max(0, clampedComp * kWheel + torqueCompVel * dWheel);
        // Front (+Z) pushing up pitches nose UP (negative pitch angle in YXZ)
        pitchTorque -= torqueForce * zSign * 0.56;
        // Left (+X) pushing up leans body RIGHT (positive roll angle in YXZ)
        rollTorque += torqueForce * xSign * 0.62;
      } else {
        // Unloaded wheel extends smoothly down into negative droop over crests/jumps
        this.wheelComp[i] = THREE.MathUtils.lerp(this.wheelComp[i], minDroop, dt * 14);
        this.wheelGround[i] = false;
      }
    }

    if (groundedCount > 0 && groundedCount < 4) {
      // Soften asymmetrical crest launch torque kicks when front/back wheels unweight unevenly
      const asymScale = groundedCount === 1 ? 0.25 : 0.48;
      pitchTorque *= asymScale;
      rollTorque *= asymScale;
    }
    pitchTorque = clamp(pitchTorque, -16.0, 16.0);
    rollTorque = clamp(rollTorque, -14.0, 14.0);

    // Gravity vs integrated suspension support
    const netAccelY = (totalNormalY / s.mass) - GRAVITY;
    this.vel.y += netAccelY * dt;

    // Ground road slope alignment + unit horizontal longitudinal/lateral decomposition
    // (Must normalize in XZ so pitched _fwd never shrinks velocity by cos^2(pitch) per 120Hz substep)
    const fxz = Math.hypot(this._fwd.x, this._fwd.z);
    const hFwdX = fxz > 0.05 ? this._fwd.x / fxz : Math.sin(this.yaw);
    const hFwdZ = fxz > 0.05 ? this._fwd.z / fxz : Math.cos(this.yaw);
    const hRightX = hFwdZ;
    const hRightZ = -hFwdX;
    this.forwardSpeed = this.vel.x * hFwdX + this.vel.z * hFwdZ;
    this.latSpeed = this.vel.x * hRightX + this.vel.z * hRightZ;

    const canPower = !this.isDriverDead && this.fuelSeconds > 0;
    const throttle = canPower && input.gas ? 1 : 0;
    const brake = !this.isDriverDead && input.brake ? 1 : 0;
    this.isBraking = brake > 0;
    this.isAccelerating = throttle > 0;

    // Smooth steering input (+1 left -> +X, -1 right -> -X)
    const steerTarget = !this.isDriverDead ? (input.steerLeft ? 1 : 0) - (input.steerRight ? 1 : 0) : 0;
    const speedSteerScale = clamp(1.0 - Math.abs(this.forwardSpeed) / 72, 0.38, 1.0);
    this.steerAngle = THREE.MathUtils.lerp(this.steerAngle, steerTarget * 0.42 * speedSteerScale, dt * 11);

    if (groundedCount > 0) {
      // Landing shock detection + multi-bounce pitch settling impulse + stunt resolution
      if (this.wasAirborne && this.airtime > 0.35) {
        const impact = Math.abs(Math.min(0, this.vel.y));
        if (callbacks.onLanding) callbacks.onLanding(impact);
        if (impact > 4.0) {
          this.pitchVel += clamp(impact * 0.14, 0, 1.4) * (this.pitch >= 0 ? 1 : -1);
        }
        if (Math.abs(this.airPitchAccum) >= Math.PI * 1.45) {
          const completed = Math.max(1, Math.round(Math.abs(this.airPitchAccum) / (Math.PI * 1.8)));
          this.flips += completed;
          this.combo += completed;
          const pts = 450 * completed * Math.min(4, this.combo);
          this.score += pts;
          if (callbacks.onStunt) callbacks.onStunt(`FLIP x${completed}! +${pts}`, this.combo);
        } else if (this.airtime > 0.85 && Math.abs(this.roll) < 0.25 && Math.abs(this.pitch) < 0.38) {
          this.score += 180;
          if (callbacks.onStunt) callbacks.onStunt('BIG AIR! +180', 1);
        }
      }
      this.wasAirborne = false;
      this.airtime = 0;
      this.airPitchAccum = 0;

      // Sample center ground normal & water/mud crossing state
      terrain.sampleSurfaceNormal(this.pos.x, this.pos.z, this._normal);
      const slopeFwd = this._normal.x * this._fwd.x + this._normal.z * this._fwd.z;
      const waterState = terrain.getWaterState ? terrain.getWaterState(this.pos.x, this.pos.z) : null;
      this.inWater = Boolean(waterState?.inWater);
      this.inMud = Boolean(waterState?.inMud);
      this.waterDepth = waterState ? waterState.depth : 0;

      const waterGripMult = waterState ? waterState.gripMult : 1.0;
      const grip = clamp(s.friction * biome.friction * waterGripMult * (groundedCount / 4), 0.35, 2.6);

      // Drive force (Nitro boost multiplies top speed & acceleration; strong hill-climbing torque!)
      const nitroMult = this.nitroTimer > 0 ? 1.42 : 1.0;
      const topSpd = s.topSpeed * nitroMult;

      let longAccel = slopeFwd * GRAVITY * 0.45;
      if (throttle > 0) {
        const headroom = clamp(1.0 - Math.max(0, this.forwardSpeed) / topSpd, 0.28, 1.0);
        const lowEndBoost = this.forwardSpeed < topSpd * 0.55 ? 1.25 : 1.0;
        const drive = (s.torque / s.mass) * grip * 1.28 * headroom * lowEndBoost * nitroMult;
        longAccel += drive;
        // Dynamic Acceleration Rear Squat (compresses rear, lifts nose slightly!)
        pitchTorque -= (drive * 0.28) / s.mass;
      }

      if (brake > 0) {
        if (this.forwardSpeed > 1.2) {
          const brkForce = 28.0 * grip;
          longAccel -= brkForce;
          // Dynamic Braking Front Dive (dives nose forward into front suspension!)
          pitchTorque += (brkForce * 0.34) / s.mass;
        } else if (canPower) {
          // Reverse gear
          longAccel -= 12.0 * grip * clamp(1.0 - Math.max(0, -this.forwardSpeed) / 11, 0, 1);
        }
      }

      // Rolling resistance + aero drag + water/mud bog hydrodynamic drag
      const engineOffDrag = this.fuelSeconds <= 0 ? 0.95 : 0.0;
      const mudWaterDrag = computeWaterMudDrag(waterState, this.forwardSpeed);
      longAccel -= this.forwardSpeed * (0.14 + engineOffDrag + mudWaterDrag + Math.abs(this.forwardSpeed) * 0.0045);
      this.forwardSpeed += longAccel * dt;

      // Smooth, predictable steering kinematics & cornering body roll
      const speedTurnFactor = clamp(Math.abs(this.forwardSpeed) / 4.2, 0, 1) * (this.forwardSpeed >= -0.2 ? 1 : -1);
      const steerGrip = clamp(0.85 + (grip - 1.0) * 0.18, 0.68, 1.18);
      const desiredYawRate = this.steerAngle * 2.1 * speedTurnFactor * steerGrip;
      this.yawRate = THREE.MathUtils.lerp(this.yawRate, desiredYawRate, dt * 11.5);
      this.yaw += this.yawRate * dt;

      // High-confidence lateral tire recovery & active anti-roll stabilizer bar
      const centLatAccel = this.forwardSpeed * this.yawRate;
      this.latSpeed = THREE.MathUtils.lerp(this.latSpeed, 0, Math.min(1, dt * 9.5 * clamp(grip, 0.75, 1.75)));
      rollTorque += clamp(centLatAccel * 0.20, -4.8, 4.8);
      const targetCamRoll = clamp(-this._normal.x * 0.45, -0.25, 0.25);
      rollTorque += (targetCamRoll - this.roll) * 28.0 - this.rollVel * 4.2;

      // Subtle track-following assist only when hands-off so tight curves truly demand steering
      if (steerTarget === 0 && Math.abs(this.forwardSpeed) > 4.0) {
        const aheadX = terrain.sampleRoadCenterX(this.pos.z + 10.0);
        const targetHeading = Math.atan2(aheadX - this.pos.x, 10.0) * 0.25;
        this.yaw += wrapAngle(targetHeading - this.yaw) * dt * 0.22;
      }

      // Reconstruct horizontal world velocity along unit XZ heading vectors
      this._updateBasis();
      const fxz2 = Math.hypot(this._fwd.x, this._fwd.z);
      const outFwdX = fxz2 > 0.05 ? this._fwd.x / fxz2 : Math.sin(this.yaw);
      const outFwdZ = fxz2 > 0.05 ? this._fwd.z / fxz2 : Math.cos(this.yaw);
      const outRightX = outFwdZ;
      const outRightZ = -outFwdX;
      this.vel.x = outFwdX * this.forwardSpeed + outRightX * this.latSpeed;
      this.vel.z = outFwdZ * this.forwardSpeed + outRightZ * this.latSpeed;

      // Integrate suspension pitch & roll with active anti-rollover clamps
      this.pitchVel = (this.pitchVel + (pitchTorque / Math.max(0.65, s.mass)) * dt) * Math.exp(-6.2 * dt);
      this.rollVel = (this.rollVel + (rollTorque / Math.max(0.65, s.mass)) * dt) * Math.exp(-8.5 * dt);
      this.pitch = clamp(this.pitch + this.pitchVel * dt, -0.85, 0.85);
      this.roll = clamp(this.roll + this.rollVel * dt, -0.38, 0.38);
    } else {
      // Airborne state: clamp initial crest launch spin and run gyro stabilization
      if (!this.wasAirborne) {
        this.pitchVel = clamp(this.pitchVel, -1.6, 1.6);
        this.rollVel = clamp(this.rollVel, -1.2, 1.2);
      }
      this.wasAirborne = true;
      this.airtime += dt;
      this.inWater = false;
      this.inMud = false;
      this.waterDepth = 0;

      const stab = stepAirborneStabilization({
        pitch: this.pitch,
        roll: this.roll,
        pitchVel: this.pitchVel,
        rollVel: this.rollVel,
        yawRate: this.yawRate,
        velY: this.vel.y,
        forwardSpeed: this.forwardSpeed,
        airtime: this.airtime,
        airPitchPower: s.airPitchPower,
        throttle,
        brake,
        steerTarget,
        isDriverDead: this.isDriverDead,
        dt,
      });
      this.pitchVel = stab.pitchVel;
      this.rollVel = stab.rollVel;
      this.yawRate = stab.yawRate;

      if (steerTarget !== 0) {
        this.yawRate = THREE.MathUtils.lerp(this.yawRate, steerTarget * 0.72, dt * 3.0);
        this.yaw += this.yawRate * dt;
      }

      const dPitch = this.pitchVel * dt;
      this.pitch = wrapAngle(this.pitch + dPitch);
      const nextRoll = wrapAngle(this.roll + this.rollVel * dt);
      this.roll = !this.isDriverDead ? clamp(nextRoll, -0.42, 0.42) : nextRoll;
      this.airPitchAccum += dPitch;

      this.vel.x *= Math.exp(-0.08 * dt);
      this.vel.z *= Math.exp(-0.08 * dt);
    }

    // Per-wheel independent angular velocity (ground traction, corner diff, brake slowdown, air spin)
    const invR = 1 / Math.max(0.28, s.wheelRadius);
    for (let i = 0; i < 4; i++) {
      const xSign = this._cornerSpecs[i][2];
      const diffMult = 1.0 - this.steerAngle * 0.24 * xSign;
      if (this.wheelGround[i]) {
        const groundW = this.forwardSpeed * invR * diffMult;
        if (brake > 0 && Math.abs(this.forwardSpeed) > 0.8) {
          this.wheelAngVel[i] = THREE.MathUtils.lerp(this.wheelAngVel[i], groundW * 0.25, dt * 22);
        } else if (throttle > 0 && i >= 2) {
          const slipBonus = 1.0 + Math.max(0, 1.2 - biome.friction) * 0.22;
          this.wheelAngVel[i] = THREE.MathUtils.lerp(this.wheelAngVel[i], groundW * slipBonus + 3.5, dt * 18);
        } else {
          this.wheelAngVel[i] = THREE.MathUtils.lerp(this.wheelAngVel[i], groundW, dt * 26);
        }
      } else {
        if (brake > 0) {
          this.wheelAngVel[i] = THREE.MathUtils.lerp(this.wheelAngVel[i], 0, dt * 16);
        } else if (throttle > 0 && i >= 2) {
          this.wheelAngVel[i] = clamp(this.wheelAngVel[i] + 28.0 * dt, -40, s.topSpeed * invR * 1.25);
        } else {
          this.wheelAngVel[i] *= Math.exp(-1.4 * dt);
        }
      }
      this.wheelSpinAngles[i] += this.wheelAngVel[i] * dt;
    }

    // Advance position & prevent driving behind start barrier or off-track void
    this.pos.addScaledVector(this.vel, dt);
    if (this.pos.z < -2.0) {
      this.pos.z = -2.0;
      this.vel.z = Math.max(0, this.vel.z);
    }

    // Inside tunnel: solid concrete jersey wall & ceiling collisions; outside: soft track berm
    const roadX = terrain.sampleRoadCenterX(this.pos.z);
    const latOffset = this.pos.x - roadX;
    const tunState = terrain.getTunnelState ? terrain.getTunnelState(this.pos.z) : null;
    if (tunState?.inside) {
      const wallMaxLat = TUNNEL_CURB_WIDTH - Math.max(s.chassisWidth, s.trackWidth) * 0.48;
      if (Math.abs(latOffset) > wallMaxLat) {
        const sign = Math.sign(latOffset);
        const latHit = Math.abs(this.vel.x);
        this.pos.x = roadX + sign * wallMaxLat;
        if (this.vel.x * sign > 0) {
          this.vel.x = -this.vel.x * 0.36;
          this.vel.z *= Math.max(0.75, 1 - dt * 1.8);
          this.yawRate = THREE.MathUtils.lerp(this.yawRate, -sign * 0.55, 0.45);
          this.rollVel += sign * Math.min(2.2, latHit * 0.35);
          if (latHit > 2.4 && this._impactCooldown <= 0) {
            this._impactCooldown = 0.22;
            if (callbacks.onImpact) callbacks.onImpact(latHit);
          }
        }
        this.yaw = THREE.MathUtils.lerp(this.yaw, -sign * 0.14, dt * 8);
      }
    } else if (Math.abs(latOffset) > 18.5) {
      const sign = Math.sign(latOffset);
      this.pos.x = roadX + sign * 18.5;
      this.vel.x = -sign * Math.abs(this.vel.x) * 0.35;
      this.yaw = THREE.MathUtils.lerp(this.yaw, -sign * 0.25, dt * 8);
    }

    // Continuous-CD floor clamp: chassis pan never tunnels beneath ground (plus tunnel roof clamp)
    const centerGroundY = terrain.sampleHeight(this.pos.x, this.pos.z);
    const minPanY = centerGroundY + 0.28;
    if (this.pos.y < minPanY) {
      const impact = Math.abs(Math.min(0, this.vel.y));
      this.pos.y = minPanY;
      this.vel.y = Math.max(0, -this.vel.y * 0.14);
      if (impact > 11.5) this.pitchVel *= 0.6;
    }
    if (tunState?.inside) {
      const maxCeilY = centerGroundY + TUNNEL_CEILING_HEIGHT - 1.15;
      if (this.pos.y > maxCeilY) {
        this.pos.y = maxCeilY;
        this.vel.y = Math.min(0, -this.vel.y * 0.25);
      }
    }

    // Recompute basis after position/angle integration
    this._updateBasis();

    // Rigid upper-body support (windshield frame, roll hoops, helmet crown) when inverted/rolled
    if (this._up.y < 0.25) {
      this._resolveInvertedSupport(dt, terrain);
      this._updateBasis();
    }

    // Solid horizontal collisions against roadside props & bridge support pillars
    this._resolveObstacleCollisions(dt, terrain, callbacks);
    this._updateBasis();

    // Check exposed driver head vs overhead bridge beams & ground rollover
    if (!this.isDriverDead) {
      this._checkHeadCollision(terrain, callbacks);
    }

    // Emit 3D rear-wheel dirt/dust/snow particles when driving fast or accelerating
    if (dust && !this.isDriverDead && (groundedCount > 0)) {
      this._dustTimer += dt;
      const emitInterval = throttle > 0 ? 0.022 : (Math.abs(this.forwardSpeed) > 8 ? 0.055 : 999);
      if (this._dustTimer >= emitInterval && (throttle > 0 || Math.abs(this.forwardSpeed) > 6)) {
        this._dustTimer = 0;
        const dustColor = biome.id === 'arctic' ? 0xe0f7fa : biome.id === 'desert' ? 0xe6a15c : 0x795548;
        for (let r = 2; r <= 3; r++) {
          if (!this.wheelGround[r]) continue;
          const signX = r === 2 ? 1 : -1;
          const wx = this.pos.x + this._right.x * signX * halfTW - this._fwd.x * halfWB;
          const wz = this.pos.z + this._right.z * signX * halfTW - this._fwd.z * halfWB;
          const wy = terrain.sampleHeight(wx, wz) + 0.12;
          dust.emit(
            wx + (Math.random() - 0.5) * 0.25,
            wy,
            wz + (Math.random() - 0.5) * 0.25,
            -this._fwd.x * 3.5 + (Math.random() - 0.5) * 1.4,
            1.4 + Math.random() * 1.8,
            -this._fwd.z * 3.5 + (Math.random() - 0.5) * 1.4,
            this.nitroTimer > 0 ? 0x00e5ff : dustColor,
            this.nitroTimer > 0 ? 0.42 : 0.34,
            0.48
          );
        }
      }
    }
  }

  _resolveInvertedSupport(dt, terrain) {
    let maxPen = 0;
    let pitchTau = 0;
    let rollTau = 0;
    let contactCount = 0;

    // Local pitch X-axis in Three.js YXZ order: (cos(yaw), 0, -sin(yaw))
    const cosY = Math.cos(this.yaw);
    const sinY = -Math.sin(this.yaw);

    for (let k = 0; k < this._supportPoints.length; k++) {
      const pt = this._supportPoints[k];
      const lx = pt[0];
      const ly = pt[1];
      const lz = pt[2];

      const rx = this._right.x * lx + this._up.x * ly + this._fwd.x * lz;
      const ry = this._right.y * lx + this._up.y * ly + this._fwd.y * lz;
      const rz = this._right.z * lx + this._up.z * ly + this._fwd.z * lz;

      const wx = this.pos.x + rx;
      const wy = this.pos.y + ry;
      const wz = this.pos.z + rz;
      const gy = terrain.sampleHeight(wx, wz) + 0.04;

      if (wy < gy) {
        const pen = gy - wy;
        if (pen > maxPen) maxPen = pen;
        const normalForce = clamp(pen * 46, 0, 62);
        // Torque r x F_up projected onto YXZ pitch axis & roll (_fwd) axis
        pitchTau += (-rz * cosY + rx * sinY) * normalForce;
        rollTau += (-rz * this._fwd.x + rx * this._fwd.z) * normalForce;
        contactCount++;
      }
    }

    if (contactCount > 0) {
      this.pos.y += maxPen * 0.88;
      if (this.vel.y < 0) {
        this.vel.y = Math.max(-0.4, -this.vel.y * 0.08);
      }
      const invMass = 1 / Math.max(0.65, this.spec.mass);
      this.pitchVel = (this.pitchVel + (pitchTau * 0.14 * invMass) * dt) * Math.exp(-7.5 * dt);
      this.rollVel = (this.rollVel + (rollTau * 0.14 * invMass) * dt) * Math.exp(-7.5 * dt);
      this.pitch = wrapAngle(this.pitch + this.pitchVel * dt);
      this.roll = wrapAngle(this.roll + this.rollVel * dt);
      // Heavy metal/frame ground scraping friction during crash slide
      const scrape = Math.exp(-3.4 * dt);
      this.vel.x *= scrape;
      this.vel.z *= scrape;
      this.yawRate *= Math.exp(-4.0 * dt);
    }
  }

  _resolveObstacleCollisions(dt, terrain, callbacks) {
    const obstacles = terrain?.obstacles;
    if (!obstacles || obstacles.length === 0) return;

    const s = this.spec;
    const halfL = s.chassisLength * 0.5;
    const carRadius = Math.max(s.trackWidth * 0.48, s.chassisWidth * 0.5);
    const carMinY = this.pos.y - s.wheelRadius;
    const carMaxY = this.pos.y + 0.95;

    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      if (Math.abs(obs.z - this.pos.z) > halfL + obs.radius + 1.5) continue;
      if (Math.abs(obs.x - this.pos.x) > halfL + obs.radius + 1.5) continue;
      if (carMaxY < obs.minY || carMinY > obs.maxY) continue;

      let bestPen = 0;
      let bestNx = 0;
      let bestNz = 0;
      let bestFrac = 0;

      for (let k = 0; k < 3; k++) {
        const frac = this._spineOffsets[k];
        const sx = this.pos.x + this._fwd.x * (frac * halfL);
        const sz = this.pos.z + this._fwd.z * (frac * halfL);

        let nx = 0;
        let nz = 0;
        let pen = 0;

        if (obs.kind === 'box') {
          const cx = clamp(sx, obs.x - obs.halfW, obs.x + obs.halfW);
          const cz = clamp(sz, obs.z - obs.halfD, obs.z + obs.halfD);
          const dx = sx - cx;
          const dz = sz - cz;
          const dSq = dx * dx + dz * dz;
          if (dSq < 1e-8) {
            const ox = obs.halfW - Math.abs(sx - obs.x);
            const oz = obs.halfD - Math.abs(sz - obs.z);
            if (ox < oz) {
              nx = sx >= obs.x ? 1 : -1;
              pen = carRadius + ox;
            } else {
              nz = sz >= obs.z ? 1 : -1;
              pen = carRadius + oz;
            }
          } else if (dSq < carRadius * carRadius) {
            const d = Math.sqrt(dSq);
            nx = dx / d;
            nz = dz / d;
            pen = carRadius - d;
          }
        } else {
          const dx = sx - obs.x;
          const dz = sz - obs.z;
          const minR = carRadius + obs.radius;
          const dSq = dx * dx + dz * dz;
          if (dSq < minR * minR) {
            const d = Math.sqrt(Math.max(1e-6, dSq));
            nx = dx / d;
            nz = dz / d;
            pen = minR - d;
          }
        }

        if (pen > bestPen) {
          bestPen = pen;
          bestNx = nx;
          bestNz = nz;
          bestFrac = frac;
        }
      }

      if (bestPen > 0) {
        this.pos.x += bestNx * bestPen;
        this.pos.z += bestNz * bestPen;

        const vn = this.vel.x * bestNx + this.vel.z * bestNz;
        if (vn < 0) {
          const impactSpeed = -vn;
          // Restitution impulse along collision normal
          this.vel.x -= 1.24 * vn * bestNx;
          this.vel.z -= 1.24 * vn * bestNz;

          // Bleed tangential speed proportionally when scraping past obstacle
          const tx = -bestNz;
          const tz = bestNx;
          const vt = this.vel.x * tx + this.vel.z * tz;
          this.vel.x -= vt * 0.22 * tx;
          this.vel.z -= vt * 0.22 * tz;

          // Glancing angular deflection & pitch shock
          const crossY = bestNx * this._fwd.z - bestNz * this._fwd.x;
          this.yawRate += crossY * impactSpeed * 0.35 * (bestFrac === 0 ? 0.25 : Math.sign(bestFrac));
          this.pitchVel += bestFrac * (this._fwd.x * bestNx + this._fwd.z * bestNz) * impactSpeed * 0.16;

          this.forwardSpeed = this.vel.x * this._fwd.x + this.vel.z * this._fwd.z;
          this.latSpeed = this.vel.x * this._right.x + this.vel.z * this._right.z;

          if (impactSpeed > 4.2 && this._impactCooldown <= 0) {
            this._impactCooldown = 0.20;
            if (callbacks.onImpact) callbacks.onImpact(impactSpeed);
            if (callbacks.onLanding) callbacks.onLanding(Math.min(18, impactSpeed * 0.9));
          }
        }
      }
    }
  }

  _checkHeadCollision(terrain, callbacks) {
    const isFormula = this.spec.id === 'formula';
    const seatX = isFormula ? 0.0 : this.spec.chassisWidth * 0.21;
    // Exact world coordinates matching DriverRagdoll helmet center inside convertibleModel
    this._headPos.copy(this.pos)
      .addScaledVector(this._right, seatX)
      .addScaledVector(this._up, 0.92)
      .addScaledVector(this._fwd, -0.16);

    const hx = this._headPos.x;
    const hy = this._headPos.y;
    const hz = this._headPos.z;
    const groundY = terrain.sampleHeight(hx, hz);

    // 1. Overhead arch / low toy bridge impact while airborne or on Monster truck
    for (let i = 0; i < terrain.overheads.length; i++) {
      const ov = terrain.overheads[i];
      if (hz >= ov.minZ - 0.25 && hz <= ov.maxZ + 0.25 && hx >= ov.minX && hx <= ov.maxX) {
        if (hy + 0.22 >= ov.minY && hy - 0.18 <= ov.maxY) {
          this._triggerNeckSnap('OVERHEAD BEAM IMPACT!', Math.sign(this.latSpeed || 1), -1, 1.35, callbacks);
          this.vel.multiplyScalar(0.32);
          return;
        }
      }
    }

    // 2. Rolled / flipped upside-down open convertible -> helmet slams ground!
    if (this._up.y < -0.25 && hy <= groundY + 0.32) {
      this.pos.y += (groundY + 0.24 - hy) * 0.5;
      this.vel.multiplyScalar(0.45);
      this.vel.y = Math.max(this.vel.y, 2.2);
      const latSign = Math.abs(this.roll) > 0.2 ? Math.sign(this.roll) : (Math.random() > 0.5 ? 1 : -1);
      this._triggerNeckSnap('ROLLOVER NECK SNAP!', latSign, this.forwardSpeed >= 0 ? 1 : -1, 1.15, callbacks);
    }
  }

  _triggerNeckSnap(reason, latDir, fwdDir, strength, callbacks) {
    if (this.isDriverDead) return;
    this.isDriverDead = true;
    this.deathReason = reason;
    this.isBraking = false;
    if (callbacks.onNeckSnap) callbacks.onNeckSnap(reason, latDir, fwdDir, strength);
  }

  _checkPickups(terrain, callbacks) {
    const px = this.pos.x;
    const py = this.pos.y;
    const pz = this.pos.z;
    const coinReachSq = 2.45 * 2.45;
    const fuelReachSq = 2.60 * 2.60;

    for (let i = 0; i < terrain.pickups.length; i++) {
      const p = terrain.pickups[i];
      if (p.collected) continue;
      const dx = p.x - px;
      const dy = p.baseY - py;
      const dz = p.z - pz;
      const reachSq = p.type === 'fuel' ? fuelReachSq : coinReachSq;
      if (dx * dx + dy * dy + dz * dz <= reachSq) {
        p.collected = true;
        p.collecting = true;
        p.collectT = 0;
        p.startX = p.mesh.position.x;
        p.startY = p.mesh.position.y;
        p.startZ = p.mesh.position.z;
        if (p.type === 'coin') {
          this.score += 100;
          if (callbacks.onCoin) callbacks.onCoin(5, p.x, p.baseY, p.z);
        } else if (p.type === 'fuel') {
          this.fuelSeconds = this.maxFuelSeconds;
          this.nitroTimer = 3.0;
          this.score += 250;
          if (callbacks.onFuel) callbacks.onFuel(p.x, p.baseY, p.z);
        }
      }
    }
  }
}
