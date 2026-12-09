export const TUNNEL_CYCLE_METERS = 1000;
export const TUNNEL_MIN_LENGTH = 200;
export const TUNNEL_MAX_LENGTH = 250;
export const TUNNEL_HALF_WIDTH = 8.8;
export const TUNNEL_CURB_WIDTH = 7.75;
export const TUNNEL_CEILING_HEIGHT = 7.4;
export const TUNNEL_PORTAL_CLEARANCE = 6.9;

export const TUNNEL_VARIANTS = [
  {
    id: 0,
    name: 'Concrete Mountain Vault',
    lampColor: '#ffcb77',
    nicheColor: '#ff8a3d',
    wallTint: '#7a7e85',
    fogColor: '#0c1017',
    lightIntensity: 2.35,
  },
  {
    id: 1,
    name: 'Granite Mine Bore',
    lampColor: '#c9ecff',
    nicheColor: '#ffab40',
    wallTint: '#6a625c',
    fogColor: '#0d0f14',
    lightIntensity: 2.15,
  },
  {
    id: 2,
    name: 'Expressway Concrete Bore',
    lampColor: '#eef7ff',
    nicheColor: '#40c4ff',
    wallTint: '#8e969e',
    fogColor: '#0f151e',
    lightIntensity: 2.65,
  },
];

function hash2d(a, b) {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic underground tunnel schedule per ~1000 m cycle.
 * Length is randomized per cycle & seed strictly in 200..250 meters.
 */
export function getTunnelForCycle(cycleIdx, seed = 0) {
  if (cycleIdx < 1) return null;
  const jitter = Math.round((hash2d(seed * 0.13 + cycleIdx, 7.3) - 0.5) * 30);
  const startZ = cycleIdx * TUNNEL_CYCLE_METERS + jitter;
  const length = TUNNEL_MIN_LENGTH + Math.round(hash2d(seed * 0.17 + cycleIdx, 19.7) * (TUNNEL_MAX_LENGTH - TUNNEL_MIN_LENGTH));
  const endZ = startZ + length;
  const variantOffset = Math.floor(hash2d(seed * 0.23, 31.1) * TUNNEL_VARIANTS.length);
  const variant = (variantOffset + cycleIdx - 1) % TUNNEL_VARIANTS.length;
  return { cycleIdx, startZ, endZ, length, variant };
}

/**
 * Finds the tunnel span intersecting z (optionally padded on entry/exit ends).
 */
export function getTunnelAtZ(z, seed = 0, padBefore = 0, padAfter = 0) {
  const approx = Math.max(1, Math.round(z / TUNNEL_CYCLE_METERS));
  for (let c = Math.max(1, approx - 1); c <= approx + 1; c++) {
    const t = getTunnelForCycle(c, seed);
    if (z >= t.startZ - padBefore && z <= t.endZ + padAfter) {
      return t;
    }
  }
  return null;
}

/**
 * Computes continuous transition factors (road blend, interior darkness, daylight exit anticipation)
 * so approaching, driving through, stopping inside, or exiting any tunnel is always C1-smooth.
 */
export function getTunnelState(z, seed = 0) {
  const t = getTunnelAtZ(z, seed, 80, 60);
  if (!t) {
    return {
      tunnel: null,
      inZone: false,
      inside: false,
      nearPortal: false,
      roadMask: 0,
      heightFlatten: 0,
      darkness: 0,
      exitGlare: 0,
      headlightsOn: false,
      covered: 0,
      length: 0,
      remaining: 0,
      variant: TUNNEL_VARIANTS[0],
    };
  }

  const inside = z >= t.startZ && z <= t.endZ;
  const inEntry = smoothstep(t.startZ - 14, t.startZ - 1, z);
  const outExit = 1 - smoothstep(t.endZ + 1, t.endZ + 14, z);
  const roadMask = Math.min(inEntry, outExit);

  const flatIn = smoothstep(t.startZ - 26, t.startZ - 2, z);
  const flatOut = 1 - smoothstep(t.endZ + 2, t.endZ + 26, z);
  const heightFlatten = Math.min(flatIn, flatOut);

  const darkIn = smoothstep(t.startZ - 5, t.startZ + 9, z);
  const darkOut = 1 - smoothstep(t.endZ - 12, t.endZ + 5, z);
  const darkness = Math.min(darkIn, darkOut);

  const covered = inside ? Math.max(0, Math.min(t.length, z - t.startZ)) : (z > t.endZ ? t.length : 0);
  const remaining = inside ? Math.max(0, t.endZ - z) : 0;

  // Approaching portal (within 24 m before entrance) or anywhere inside -> auto headlights
  const headlightsOn = z >= t.startZ - 24 && z <= t.endZ + 6;
  const nearPortal = z >= t.startZ - 75 && z <= t.startZ + 12;

  // Brief bright eye-adaptation pulse right as the car breaks back out into daylight
  const exitDist = z - t.endZ;
  const exitGlare = exitDist >= -2 && exitDist <= 18
    ? Math.sin(Math.max(0, Math.min(1, (exitDist + 2) / 20)) * Math.PI)
    : 0;

  return {
    tunnel: t,
    inZone: z >= t.startZ - 26 && z <= t.endZ + 26,
    inside,
    nearPortal,
    roadMask,
    heightFlatten,
    darkness,
    exitGlare,
    headlightsOn,
    covered,
    length: t.length,
    remaining,
    variant: TUNNEL_VARIANTS[t.variant] || TUNNEL_VARIANTS[0],
  };
}
