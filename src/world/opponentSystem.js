import * as THREE from 'three';
import { ConvertibleCarModel } from '../vehicle/convertibleModel.js';
import { stepRivalLongitudinalSpeed } from './trackCurves.js';

const RIVAL_DEFS = [
  {
    id: 'rival_trophy_white',
    name: 'Baja Trophy #77',
    vehicleId: 'trophy',
    colorOverride: '#e6ebf0',
    accentOverride: '#ff5722',
    plateText: 'TOXA 77',
    dotColor: '#ff5252',
    startZ: 14,
    laneOffset: -2.6,
    basePace: 0.68,
  },
  {
    id: 'rival_trophy_red',
    name: 'Redline Truck #14',
    vehicleId: 'trophy',
    colorOverride: '#c62828',
    accentOverride: '#ffd54f',
    plateText: 'TOXA 14',
    dotColor: '#ff9800',
    startZ: 28,
    laneOffset: 2.5,
    basePace: 0.73,
  },
  {
    id: 'rival_buggy_cyan',
    name: 'Apex Buggy #09',
    vehicleId: 'rally',
    colorOverride: '#0097a7',
    accentOverride: '#ffffff',
    plateText: 'TOXA 09',
    dotColor: '#00e5ff',
    startZ: 42,
    laneOffset: -2.2,
    basePace: 0.78,
  },
  {
    id: 'rival_suv_olive',
    name: 'Trail Cruiser #42',
    vehicleId: 'landcruiser',
    colorOverride: '#3a4a35',
    accentOverride: '#cfd8dc',
    plateText: 'TOXA 42',
    dotColor: '#76ff03',
    startZ: 58,
    laneOffset: 2.3,
    basePace: 0.83,
  },
];

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

/**
 * Manages AI Unlimited Offroad rivals racing alongside the player on the dirt sprint track.
 * Handles terrain-following suspension animation, shared water/mud physics, lane weaving, soft bumper collisions, and spray/dust.
 */
export class OpponentSystem {
  constructor(scene) {
    this.scene = scene;
    this.opponents = [];
    this.enabled = true;
    this._normal = new THREE.Vector3(0, 1, 0);
    this._fwd = new THREE.Vector3();
    this._right = new THREE.Vector3();
  }

  spawn(terrain, startZ = 2) {
    this.clear();
    if (!this.enabled) return;

    for (let i = 0; i < RIVAL_DEFS.length; i++) {
      const def = RIVAL_DEFS[i];
      const model = new ConvertibleCarModel(def.vehicleId, { engine: 6, suspension: 6, tires: 6 }, {
        lightweight: true,
        colorOverride: def.colorOverride,
        accentOverride: def.accentOverride,
        plateText: def.plateText,
      });
      this.scene.add(model.root);

      const z = startZ + def.startZ;
      const roadX = terrain ? terrain.sampleRoadCenterX(z) : 0;
      const x = roadX + def.laneOffset;
      const y = (terrain ? terrain.sampleHeight(x, z) : 0) + model.spec.wheelRadius + model.spec.restLength * 0.72;

      const op = {
        id: def.id,
        name: def.name,
        color: def.dotColor,
        model,
        spec: model.spec,
        pos: new THREE.Vector3(x, y, z),
        vel: new THREE.Vector3(0, 0, 0),
        yaw: 0,
        pitch: 0,
        roll: 0,
        steerAngle: 0,
        forwardSpeed: 0,
        wheelComp: [0.1, 0.1, 0.1, 0.1],
        wheelSpinAngles: [0, 0, 0, 0],
        laneOffset: def.laneOffset,
        basePace: def.basePace,
        accelFwd: 0,
        accelLat: 0,
        accelVert: 0,
        isBraking: false,
        isDriverDead: false,
        nitroActive: false,
        nitroTimer: 0,
        inWater: false,
        inMud: false,
        waterDepth: 0,
        _dustTimer: 0,
        _wavePhase: i * 1.7,
      };
      this._syncVisual(op, terrain, 0.016, false);
      this.opponents.push(op);
    }
  }

  clear() {
    for (let i = 0; i < this.opponents.length; i++) {
      const op = this.opponents[i];
      this.scene.remove(op.model.root);
      op.model.dispose();
    }
    this.opponents.length = 0;
  }

  update(dt, playerPhysics, terrain, dust, headlightsOn = false, active = true, clodPool = null) {
    if (!this.enabled || !this.opponents.length) return;
    const safeDt = Math.min(dt, 0.05);
    const playerBaseSpeed = Math.max(26, playerPhysics.spec.topSpeed);

    for (let i = 0; i < this.opponents.length; i++) {
      const op = this.opponents[i];

      if (active) {
        const deltaZ = op.pos.z - playerPhysics.pos.z;
        const waterState = terrain?.getWaterState ? terrain.getWaterState(op.pos.x, op.pos.z) : null;
        op.inWater = Boolean(waterState?.inWater);
        op.inMud = Boolean(waterState?.inMud);
        op.waterDepth = waterState ? waterState.depth : 0;

        let slopeFwd = 0;
        if (terrain) {
          const fy = terrain.sampleHeight(op.pos.x + Math.sin(op.yaw) * 1.5, op.pos.z + Math.cos(op.yaw) * 1.5);
          const by = terrain.sampleHeight(op.pos.x - Math.sin(op.yaw) * 1.5, op.pos.z - Math.cos(op.yaw) * 1.5);
          slopeFwd = clamp((by - fy) / 3.0, -0.35, 0.35);
        }

        const speedStep = stepRivalLongitudinalSpeed({
          forwardSpeed: op.forwardSpeed,
          playerTopSpeed: playerBaseSpeed,
          basePace: op.basePace,
          deltaZ,
          waterState,
          slopeFwd,
          dt: safeDt,
        });
        op.forwardSpeed = speedStep.forwardSpeed;
        op.isBraking = speedStep.isBraking;

        const weave = Math.sin(op.pos.z * 0.032 + op._wavePhase) * 1.45;
        const targetOffset = clamp(op.laneOffset + weave, -5.8, 5.8);
        const lookZ = op.pos.z + 9.0;
        const targetX = (terrain ? terrain.sampleRoadCenterX(lookZ) : 0) + targetOffset;
        const desiredYaw = Math.atan2(targetX - op.pos.x, 9.0);
        let yawErr = desiredYaw - op.yaw;
        while (yawErr > Math.PI) yawErr -= Math.PI * 2;
        while (yawErr < -Math.PI) yawErr += Math.PI * 2;

        const gripTurn = waterState ? waterState.gripMult : 1.0;
        op.steerAngle = clamp(yawErr * 1.4, -0.38, 0.38);
        op.yaw += yawErr * Math.min(1, safeDt * 6.5 * gripTurn);

        const vx = Math.sin(op.yaw) * op.forwardSpeed;
        const vz = Math.cos(op.yaw) * op.forwardSpeed;
        op.pos.x += vx * safeDt;
        op.pos.z += vz * safeDt;

        const spinDelta = (op.forwardSpeed / Math.max(0.3, op.spec.wheelRadius)) * safeDt;
        for (let w = 0; w < 4; w++) op.wheelSpinAngles[w] += spinDelta;

        // Soft car-to-car bump with player SUV/buggy
        const dx = playerPhysics.pos.x - op.pos.x;
        const dz = playerPhysics.pos.z - op.pos.z;
        const minSepX = 1.75;
        const minSepZ = 3.55;
        if (Math.abs(dx) < minSepX && Math.abs(dz) < minSepZ && Math.abs(playerPhysics.pos.y - op.pos.y) < 1.8) {
          const pushSign = dx >= 0 ? 1 : -1;
          const overlapX = minSepX - Math.abs(dx);
          if (overlapX > 0 && Math.abs(dx) > Math.abs(dz) * 0.4) {
            playerPhysics.pos.x += pushSign * overlapX * 0.45;
            op.pos.x -= pushSign * overlapX * 0.45;
            playerPhysics.vel.x += pushSign * 3.2;
          } else if (dz < 0) {
            op.pos.z += 0.28;
            op.forwardSpeed += 2.0;
            playerPhysics.vel.z *= 0.94;
          }
        }

        // Rear tire dust & river/mud spray wake
        if (op.forwardSpeed > 4.5 && Math.abs(deltaZ) < 115) {
          op._dustTimer -= safeDt;
          if (op._dustTimer <= 0) {
            op._dustTimer = op.inWater ? 0.055 : 0.09;
            const gy = terrain ? terrain.sampleHeight(op.pos.x, op.pos.z) : op.pos.y;
            const splashColor = op.inWater ? '#d4f1f9' : op.inMud ? '#4a321f' : '#7a5a42';
            const sprayLift = op.inWater ? 2.1 : 0.9;
            if (dust) {
              dust.emit(op.pos.x - 0.72, gy + (op.inWater ? 0.24 : 0.14), op.pos.z - 1.4, -vx * 0.16, sprayLift, -vz * 0.16, splashColor, op.inWater ? 0.65 : 0.45);
              dust.emit(op.pos.x + 0.72, gy + (op.inWater ? 0.24 : 0.14), op.pos.z - 1.4, -vx * 0.16, sprayLift, -vz * 0.16, splashColor, op.inWater ? 0.65 : 0.45);
            }
            if (clodPool && (op.inWater || op.inMud)) {
              const kick = Math.max(2.5, op.forwardSpeed * 0.42);
              for (const sx of [-0.75, 0.75]) {
                clodPool.emit(
                  op.pos.x + sx, gy + (op.inWater ? 0.25 : 0.10), op.pos.z - 1.4,
                  -Math.sin(op.yaw) * kick + (Math.random() - 0.5) * 2.8,
                  (op.inWater ? 2.8 : 1.8) + Math.random() * 2.0,
                  -Math.cos(op.yaw) * kick + (Math.random() - 0.5) * 2.8,
                  op.inWater ? '#cbeff9' : '#3d2817',
                  op.inWater ? 0.85 : 0.68,
                  0.45
                );
              }
            }
          }
        }
      }

      this._syncVisual(op, terrain, safeDt, headlightsOn);
    }
  }

  _syncVisual(op, terrain, dt, headlightsOn) {
    const rideH = op.spec.wheelRadius + op.spec.restLength * 0.68;
    const gy = terrain ? terrain.sampleHeight(op.pos.x, op.pos.z) : 0;
    const aheadY = terrain ? terrain.sampleHeight(op.pos.x + Math.sin(op.yaw) * 2.2, op.pos.z + Math.cos(op.yaw) * 2.2) : gy;
    const targetPitch = -Math.atan2(aheadY - gy, 2.2);

    if (terrain) {
      terrain.sampleSurfaceNormal(op.pos.x, op.pos.z, this._normal);
      const targetRoll = clamp(-this._normal.x * 0.65 - op.steerAngle * 0.18, -0.35, 0.35);
      op.roll = THREE.MathUtils.lerp(op.roll, targetRoll, Math.min(1, dt * 8));
    }
    op.pitch = THREE.MathUtils.lerp(op.pitch, targetPitch, Math.min(1, dt * 10));
    const bounce = Math.sin(op.pos.z * 0.9 + op._wavePhase) * 0.04;
    op.pos.y = THREE.MathUtils.lerp(op.pos.y, gy + rideH + bounce, Math.min(1, dt * 14));

    const comp = clamp(0.10 - bounce * 1.4, 0.02, 0.22);
    op.wheelComp[0] = comp;
    op.wheelComp[1] = comp;
    op.wheelComp[2] = comp + 0.02;
    op.wheelComp[3] = comp + 0.02;

    op.model.syncFromPhysics(op, dt, headlightsOn);
    if (terrain) {
      terrain.sampleSurfaceNormal(op.pos.x, op.pos.z, this._normal);
      op.model.updateContactShadow(gy, this._normal, op.yaw);
    }
  }

  dispose() {
    this.clear();
  }
}
