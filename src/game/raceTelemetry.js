const GEAR_TOP_RATIOS = [0, 0.20, 0.37, 0.54, 0.70, 0.85, 1.00];

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

/**
 * Computes realistic 6-speed automatic gearbox gear and normalized RPM [0..1]
 * for the Forza-style tachometer and engine telemetry.
 */
export function computeGearAndRpm(speedMps, topSpeedMps, gasPressed = false, engineStopped = false) {
  const safeTop = Math.max(12, topSpeedMps || 30);
  if (engineStopped) {
    return {
      gear: 'N',
      rpm: 0,
      rpmDisplay: 0,
      speedKmh: Math.round(Math.abs(speedMps) * 3.6),
      isRedline: false,
    };
  }

  if (speedMps < -0.6) {
    const revNorm = clamp(Math.abs(speedMps) / (safeTop * 0.35), 0.16, 0.94);
    return {
      gear: 'R',
      rpm: revNorm,
      rpmDisplay: Math.round(1000 + revNorm * 6800),
      speedKmh: Math.round(Math.abs(speedMps) * 3.6),
      isRedline: revNorm >= 0.84,
    };
  }

  const ratio = clamp(Math.abs(speedMps) / safeTop, 0, 1.15);
  if (ratio < 0.015 && !gasPressed) {
    return {
      gear: 'N',
      rpm: 0.14,
      rpmDisplay: 1100,
      speedKmh: 0,
      isRedline: false,
    };
  }

  let gearIdx = 1;
  for (let g = 1; g <= 6; g++) {
    if (ratio <= GEAR_TOP_RATIOS[g] || g === 6) {
      gearIdx = g;
      break;
    }
  }

  const low = GEAR_TOP_RATIOS[gearIdx - 1] * 0.78;
  const high = GEAR_TOP_RATIOS[gearIdx];
  const inGear = clamp((ratio - low) / Math.max(0.08, high - low), 0, 1);
  const gasBoost = gasPressed ? 0.12 : 0.0;
  const rpm = clamp(0.22 + inGear * 0.72 + gasBoost, 0.14, 0.98);

  return {
    gear: String(gearIdx),
    rpm,
    rpmDisplay: Math.round(900 + rpm * 7100),
    speedKmh: Math.round(Math.abs(speedMps) * 3.6),
    isRedline: rpm >= 0.84,
  };
}

/**
 * Computes sorted race standings between player and AI opponents by forward Z progress.
 * @param {number} playerZ
 * @param {Array<any>} [opponents]
 */
export function computeRaceStandings(playerZ, opponents = []) {
  const racers = [{ id: 'player', name: 'YOU', z: playerZ, isPlayer: true }];
  for (let i = 0; i < opponents.length; i++) {
    const op = opponents[i];
    racers.push({
      id: op.id || `ai_${i}`,
      name: op.name || `Rival ${i + 1}`,
      z: op.pos ? op.pos.z : (op.z ?? 0),
      isPlayer: false,
    });
  }
  racers.sort((a, b) => b.z - a.z);
  const idx = racers.findIndex((r) => r.isPlayer);
  const rank = idx >= 0 ? idx + 1 : 1;
  const ahead = idx > 0 ? Math.max(0, racers[idx - 1].z - playerZ) : 0;
  const behind = idx >= 0 && idx < racers.length - 1 ? Math.max(0, playerZ - racers[idx + 1].z) : 0;

  return {
    rank,
    total: racers.length,
    aheadGapM: Math.round(ahead),
    behindGapM: Math.round(behind),
    standings: racers,
  };
}

/**
 * Projects upcoming road polyline, opponent positions, and fuel pickups
 * into heading-up normalized minimap space [-1..1], centered around the player.
 * @param {{
 *   playerX: number,
 *   playerZ: number,
 *   playerYaw: number,
 *   sampleRoadCenterX?: (z: number) => number,
 *   opponents?: Array<any>,
 *   pickups?: Array<any>,
 *   rangeMeters?: number,
 * }} params
 */
export function projectMinimapData({
  playerX,
  playerZ,
  playerYaw,
  sampleRoadCenterX,
  opponents = [],
  pickups = [],
  rangeMeters = 115,
}) {
  const cosY = Math.cos(-playerYaw);
  const sinY = Math.sin(-playerYaw);

  const toLocal = (wx, wz) => {
    const dx = wx - playerX;
    const dz = wz - playerZ;
    // Rotate relative to player heading (+Z is forward = up on minimap = -Y canvas)
    const rx = dx * cosY - dz * sinY;
    const rz = dx * sinY + dz * cosY;
    return {
      x: clamp(rx / rangeMeters, -1.25, 1.25),
      y: clamp(-rz / rangeMeters, -1.25, 1.25),
    };
  };

  const roadPoints = [];
  const startZ = playerZ - 32;
  const endZ = playerZ + rangeMeters * 1.15;
  const stepZ = 8;
  for (let z = startZ; z <= endZ; z += stepZ) {
    const rx = typeof sampleRoadCenterX === 'function' ? sampleRoadCenterX(z) : 0;
    roadPoints.push(toLocal(rx, z));
  }

  const rivalDots = [];
  for (let i = 0; i < opponents.length; i++) {
    const op = opponents[i];
    const ox = op.pos ? op.pos.x : (op.x ?? 0);
    const oz = op.pos ? op.pos.z : (op.z ?? 0);
    const pt = toLocal(ox, oz);
    rivalDots.push({
      x: pt.x,
      y: pt.y,
      color: op.color || '#ff5252',
      ahead: oz >= playerZ,
    });
  }

  const fuelDots = [];
  for (let i = 0; i < pickups.length; i++) {
    const pk = pickups[i];
    if (!pk || pk.collected || pk.type !== 'fuel') continue;
    const pz = pk.z ?? 0;
    if (pz < playerZ - 15 || pz > playerZ + rangeMeters) continue;
    const px = pk.x ?? (typeof sampleRoadCenterX === 'function' ? sampleRoadCenterX(pz) : 0);
    const pt = toLocal(px, pz);
    fuelDots.push(pt);
  }

  return { roadPoints, rivalDots, fuelDots };
}
