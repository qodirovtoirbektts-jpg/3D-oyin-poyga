import { getTunnelAtZ } from './tunnelSchedule.js';

function hash2d(a, b) {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes road centerline X(z) with challenging tight S-curves & hairpins after a flat spawn zone.
 * Smooth C1-continuous blend from z=18 upward, easing slightly inside tunnel interiors.
 */
export function sampleRoadCenterX(z, seed = 0) {
  if (z <= 18) return 0;
  const startBlend = smoothstep(18, 48, z);
  const diffScale = 1.0 + clamp((z - 120) / 900, 0, 0.55);

  const primaryBend = Math.sin((z + seed) * 0.0155) * 10.5 * diffScale;
  const sweepingCurve = Math.cos((z + seed * 0.5) * 0.0072) * 7.8;
  // Tight technical S-bends that kick in past z=75m
  const sCurveBlend = smoothstep(65, 130, z);
  const tightSBend = Math.sin((z + seed * 1.3) * 0.036) * 5.6 * sCurveBlend * diffScale;

  // Damp high-frequency wiggle slightly inside tunnels while keeping gentle tunnel arcs smooth
  const tun = getTunnelAtZ(z, seed, 24, 24);
  let highFreqScale = 1.0;
  if (tun) {
    const enter = smoothstep(tun.startZ - 24, tun.startZ + 12, z);
    const exit = 1 - smoothstep(tun.endZ - 12, tun.endZ + 24, z);
    highFreqScale = 1.0 - 0.65 * Math.min(enter, exit);
  }

  return (primaryBend + sweepingCurve + tightSBend * highFreqScale) * startBlend;
}

/**
 * Returns local road heading angle (radians around +Y, 0 = +Z) at world Z.
 */
export function sampleRoadTangentYaw(z, seed = 0) {
  const eps = 1.25;
  const dx = sampleRoadCenterX(z + eps, seed) - sampleRoadCenterX(z - eps, seed);
  return Math.atan2(dx, eps * 2);
}

export const WATER_CROSSING_INTERVAL = 230;
export const WATER_FIRST_Z = 140;

/**
 * Deterministic River Ford & Muddy Swamp Crossing schedule along the track.
 * Automatically shifts clear of underground tunnel zones.
 */
export function getWaterCrossingAtZ(z, seed = 0) {
  if (z < WATER_FIRST_Z - 30) return null;
  const idx = Math.max(0, Math.round((z - WATER_FIRST_Z) / WATER_CROSSING_INTERVAL));
  for (let i = Math.max(0, idx - 1); i <= idx + 1; i++) {
    const jitter = Math.round((hash2d(seed * 0.19 + i, 41.7) - 0.5) * 28);
    let centerZ = WATER_FIRST_Z + i * WATER_CROSSING_INTERVAL + jitter;
    const len = 30 + Math.round(hash2d(seed * 0.27 + i, 53.3) * 10); // 30..40m total mud+water zone
    const halfSpan = len * 0.5;

    // Never overlap a tunnel zone; nudge outside if needed
    const tun = getTunnelAtZ(centerZ, seed, 36, 36);
    if (tun) {
      centerZ = tun.endZ + 44;
    }

    if (z >= centerZ - halfSpan - 6 && z <= centerZ + halfSpan + 6) {
      const riverHalf = halfSpan * 0.52;
      const mudHalf = halfSpan;
      const waterDepthMax = 0.52 + hash2d(seed * 0.11 + i, 61.9) * 0.22;
      return {
        index: i,
        centerZ,
        halfSpan,
        riverHalf,
        mudHalf,
        waterDepthMax,
      };
    }
  }
  return null;
}

/**
 * Evaluates mud/water immersion, riverbed height depression, drag, and tire grip at (x, z).
 * @param {number} x
 * @param {number} z
 * @param {number} [seed]
 * @param {number | null} [roadCenterX]
 */
export function evaluateWaterAndMud(x, z, seed = 0, roadCenterX = null) {
  const c = getWaterCrossingAtZ(z, seed);
  if (!c) {
    return {
      crossing: null,
      inMud: false,
      inWater: false,
      mudFactor: 0,
      waterFactor: 0,
      bedDip: 0,
      depth: 0,
      drag: 0,
      gripMult: 1.0,
    };
  }

  const dz = Math.abs(z - c.centerZ);
  const cx = roadCenterX !== null ? roadCenterX : sampleRoadCenterX(z, seed);
  const lat = Math.abs(x - cx);
  // Muddy bog extends across road & immediate shoulders; river basin spans across widened corridor
  const latEnvelope = 1.0 - smoothstep(8.8, 17.5, lat);
  const mudFactor = (1.0 - smoothstep(c.riverHalf * 0.55, c.mudHalf, dz)) * (1.0 - smoothstep(8.0, 12.8, lat));
  const waterFactor = (1.0 - smoothstep(c.riverHalf * 0.58, c.riverHalf, dz)) * latEnvelope;

  const bedDip = waterFactor * c.waterDepthMax + mudFactor * 0.14;
  const depth = Math.max(0, waterFactor * c.waterDepthMax);
  const inWater = depth > 0.09;
  const inMud = mudFactor > 0.18;

  const gripMult = clamp(1.0 - mudFactor * 0.30 - (inWater ? 0.15 : 0), 0.56, 1.0);
  const drag = mudFactor * 1.55 + Math.min(2.1, depth * 3.35);

  return {
    crossing: c,
    inMud,
    inWater,
    mudFactor,
    waterFactor,
    bedDip,
    depth,
    drag,
    gripMult,
  };
}

/**
 * Shared hydrodynamic mud & water drag acceleration factor used identically by player and AI opponents.
 * @param {ReturnType<typeof evaluateWaterAndMud> | null} waterState
 * @param {number} forwardSpeed
 */
export function computeWaterMudDrag(waterState, forwardSpeed) {
  if (!waterState || waterState.drag <= 0) return 0;
  return waterState.drag * (0.68 + Math.abs(forwardSpeed) * 0.028);
}

/**
 * Shared force-based AI rival longitudinal speed step so AI opponents suffer identical
 * water/mud hydrodynamic drag, traction loss, and hill slopes as the player.
 */
export function stepRivalLongitudinalSpeed({
  forwardSpeed,
  playerTopSpeed,
  basePace,
  deltaZ,
  waterState,
  slopeFwd = 0,
  dt,
}) {
  let rubber = 1.0;
  if (deltaZ < -32) rubber = 1.12;
  else if (deltaZ < -12) rubber = 1.05;
  else if (deltaZ > 70) rubber = 0.78;
  else if (deltaZ > 40) rubber = 0.88;

  const gripMult = waterState ? waterState.gripMult : 1.0;
  const targetDrySpeed = clamp(playerTopSpeed * basePace * rubber, 11.5, 36.5);
  const mudWaterDrag = computeWaterMudDrag(waterState, forwardSpeed);

  // Realistic engine drive limited by mud/water tire grip vs hydrodynamic & rolling drag
  const speedDeficit = targetDrySpeed - forwardSpeed;
  let driveAccel = 0;
  if (speedDeficit > 0) {
    driveAccel = clamp(speedDeficit * 1.45, 0, 14.5) * gripMult;
  } else {
    // Gentle throttle lift / braking only when significantly above target pace
    driveAccel = clamp(speedDeficit * 0.9, -10.0, 0);
  }

  const slopeAccel = slopeFwd * 20.5 * 0.45;
  const dragAccel = forwardSpeed * (0.14 + mudWaterDrag + Math.abs(forwardSpeed) * 0.0045);
  const nextSpeed = clamp(forwardSpeed + (driveAccel + slopeAccel - dragAccel) * dt, 0, 42);
  const isBraking = speedDeficit < -3.5;

  return {
    forwardSpeed: nextSpeed,
    isBraking,
  };
}

/**
 * Periodic weather rain intensity [0..1] over total elapsed seconds.
 * Starts sunny so initial showcase/spawn is crisp daylight, then occasional rain showers roll in.
 */
export function getRainCycleIntensity(timeSec) {
  // 52s full weather cycle: 0..26s clear, 26..30s storm builds, 30..44s steady rain, 44..50s clearing
  const phase = ((timeSec % 52) + 52) % 52;
  if (phase < 24) return 0;
  if (phase < 29) return smoothstep(24, 29, phase);
  if (phase < 43) return 1.0;
  if (phase < 49) return 1.0 - smoothstep(43, 49, phase);
  return 0;
}

/**
 * Airborne gyro stabilization: prevents involuntary bump/crest spins and accidental rollovers.
 */
export function stepAirborneStabilization({
  pitch,
  roll,
  pitchVel,
  rollVel,
  yawRate,
  velY,
  forwardSpeed,
  airtime,
  airPitchPower,
  throttle,
  brake,
  steerTarget,
  isDriverDead,
  dt,
}) {
  let nextPitchVel = pitchVel;
  let nextRollVel = rollVel;
  let nextYawRate = yawRate;

  const airCtrl = airPitchPower * (isDriverDead ? 0.1 : 1.0);
  const allowManualFlip = !isDriverDead && airtime > 0.34;

  if (allowManualFlip && throttle > 0) {
    nextPitchVel -= airCtrl * 0.42 * dt;
  } else if (allowManualFlip && brake > 0) {
    nextPitchVel += airCtrl * 0.42 * dt;
  } else if (!isDriverDead) {
    // Auto-level pitch gently toward natural jump arc tangent so small hops/crests land flat
    const speedMag = Math.max(9.0, Math.abs(forwardSpeed));
    const targetPitch = clamp(-Math.atan2(velY, speedMag) * 0.55, -0.32, 0.32);
    const pitchErr = targetPitch - pitch;
    nextPitchVel += (pitchErr * 7.8 - nextPitchVel * 2.8) * dt;
  }

  // Strong roll gyro stabilization prevents unwanted barrel-rolls off uneven crests/bumps
  const targetRoll = !isDriverDead && airtime > 0.25 ? -steerTarget * 0.14 : 0;
  const rollErr = targetRoll - roll;
  nextRollVel += (rollErr * 15.0 - nextRollVel * 6.0) * dt;

  // Damp airborne spin rates smoothly
  nextPitchVel *= Math.exp(-2.4 * dt);
  nextRollVel *= Math.exp(-5.8 * dt);
  nextYawRate *= Math.exp(-5.2 * dt);

  return {
    pitchVel: clamp(nextPitchVel, -4.8, 4.8),
    rollVel: clamp(nextRollVel, -2.2, 2.2),
    yawRate: nextYawRate,
  };
}
