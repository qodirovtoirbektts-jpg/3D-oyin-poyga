export const MAX_UPGRADE_LEVEL = 20;
export const BASE_FUEL_SECONDS = 65.0;
export const FUEL_SECONDS_PER_LEVEL = 3.0;
export const FUEL_CAN_INTERVAL_METERS = 150.0;
export const CHUNK_LENGTH_METERS = 80.0;
export const STUCK_WAIT_SECONDS = 5.0;
export const CAMERA_MODES = ['3D CHASE', 'COCKPIT', 'HOOD CAM'];

export const UPGRADE_KEYS = ['engine', 'suspension', 'tires', 'fuel'];

export const UPGRADE_META = {
  engine: { title: 'ENGINE', color: '#FF7043' },
  suspension: { title: 'SUSPENSION', color: '#42A5F5' },
  tires: { title: 'TIRES', color: '#66BB6A' },
  fuel: { title: 'FUEL TANK', color: '#FFCA28' },
};

export const VEHICLE_ORDER = ['landcruiser', 'trophy', 'buggy', 'rally', 'monster', 'cyber', 'formula'];

export const VEHICLES = {
  landcruiser: {
    id: 'landcruiser', name: 'Land Cruiser 550HP', cost: 0, bodyType: 'suv', hp: 550,
    topSpeed: 39.5, mass: 1.45, torque: 28.5, airPitchPower: 7.8,
    springStiffness: 690.0, damping: 29.0, baseFriction: 1.72,
    wheelRadius: 0.54, wheelbase: 2.74, trackWidth: 2.02, chassisLength: 4.10, chassisWidth: 1.84,
    restLength: 0.52, primaryColor: '#20262e', accentColor: '#cfd8dc', plateText: 'TOXA AI STUDIO',
    feature: '550HP Twin-Turbo Off-Road SUV',
  },
  trophy: {
    id: 'trophy', name: 'Unlimited Trophy', cost: 4500, bodyType: 'trophy', hp: 650,
    topSpeed: 41.0, mass: 1.32, torque: 29.5, airPitchPower: 8.8,
    springStiffness: 740.0, damping: 31.0, baseFriction: 1.80,
    wheelRadius: 0.58, wheelbase: 2.84, trackWidth: 2.12, chassisLength: 4.05, chassisWidth: 1.88,
    restLength: 0.58, primaryColor: '#e8edf2', accentColor: '#ff5722', plateText: 'TOXA AI STUDIO',
    feature: 'Unlimited Offroad Baja Trophy Truck',
  },
  buggy: {
    id: 'buggy', name: 'Starter Buggy', cost: 0, bodyType: 'convertible', hp: 320,
    topSpeed: 28.0, mass: 1.0, torque: 19.5, airPitchPower: 8.6,
    springStiffness: 560.0, damping: 24.0, baseFriction: 1.45,
    wheelRadius: 0.48, wheelbase: 2.35, trackWidth: 1.82, chassisLength: 3.15, chassisWidth: 1.56,
    restLength: 0.48, primaryColor: '#FF7043', accentColor: '#FFD54F', plateText: 'TOXA AI STUDIO',
    feature: 'Balanced open-top roadster',
  },
  rally: {
    id: 'rally', name: 'Rally Roadster', cost: 2500, bodyType: 'convertible', hp: 410,
    topSpeed: 34.0, mass: 0.92, torque: 23.0, airPitchPower: 10.2,
    springStiffness: 620.0, damping: 25.0, baseFriction: 1.55,
    wheelRadius: 0.45, wheelbase: 2.48, trackWidth: 1.86, chassisLength: 3.35, chassisWidth: 1.62,
    restLength: 0.46, primaryColor: '#29B6F6', accentColor: '#FFFFFF', plateText: 'TOXA AI STUDIO',
    feature: 'Agile airtime & quick steering',
  },
  monster: {
    id: 'monster', name: 'Monster Convertible', cost: 7500, bodyType: 'convertible', hp: 580,
    topSpeed: 31.0, mass: 1.55, torque: 29.0, airPitchPower: 7.4,
    springStiffness: 760.0, damping: 32.0, baseFriction: 1.85,
    wheelRadius: 0.72, wheelbase: 2.65, trackWidth: 2.15, chassisLength: 3.55, chassisWidth: 1.82,
    restLength: 0.62, primaryColor: '#AB47BC', accentColor: '#FFEB3B', plateText: 'TOXA AI STUDIO',
    feature: 'Giant wheels & tall travel',
  },
  cyber: {
    id: 'cyber', name: 'Cyber Spyder', cost: 15000, bodyType: 'convertible', hp: 640,
    topSpeed: 37.5, mass: 1.12, torque: 26.5, airPitchPower: 11.4,
    springStiffness: 690.0, damping: 28.0, baseFriction: 1.75,
    wheelRadius: 0.54, wheelbase: 2.82, trackWidth: 2.04, chassisLength: 3.75, chassisWidth: 1.74,
    restLength: 0.50, primaryColor: '#26C6DA', accentColor: '#00E676', plateText: 'TOXA AI STUDIO',
    feature: 'Wide stance resists rollover',
  },
  formula: {
    id: 'formula', name: 'Hyper Spider', cost: 30000, bodyType: 'convertible', hp: 780,
    topSpeed: 44.0, mass: 0.88, torque: 30.0, airPitchPower: 9.2,
    springStiffness: 800.0, damping: 34.0, baseFriction: 1.95,
    wheelRadius: 0.42, wheelbase: 2.75, trackWidth: 1.96, chassisLength: 3.72, chassisWidth: 1.68,
    restLength: 0.38, primaryColor: '#EF5350', accentColor: '#FFD740', plateText: 'TOXA AI STUDIO',
    feature: 'Extreme velocity & low center',
  },
};

export const BIOMES = [
  {
    id: 'valley', name: 'Jungle Sprint', friction: 1.35,
    roadColor: '#754e33', shoulderColor: '#2d5c28', curbColor: '#4a3525',
    skyTop: '#1f64b5', skyBottom: '#cfe6de', fogColor: '#a2c2b6',
  },
  {
    id: 'desert', name: 'Desert Canyon', friction: 1.05,
    roadColor: '#7a5c43', shoulderColor: '#fbc02d', curbColor: '#ffab91',
    skyTop: '#f57c00', skyBottom: '#ffe0b2', fogColor: '#ffcc80',
  },
  {
    id: 'arctic', name: 'Arctic Glacier', friction: 0.65,
    roadColor: '#7ec8e3', shoulderColor: '#e0f7fa', curbColor: '#4fc3f7',
    skyTop: '#1a237e', skyBottom: '#81d4fa', fogColor: '#90caf9',
  },
];

export const SHOP_FREE_AD_COINS = 500;
export const SHOP_NO_ADS_PRICE = '$1.99';
export const SHOP_PACKS = [
  { coins: 2500, price: '$0.99', title: 'STARTER PACK' },
  { coins: 10000, price: '$2.99', title: 'PRO PACK' },
  { coins: 35000, price: '$6.99', title: 'MEGA PACK' },
];

export function getUpgradeCost(level) {
  const c = Math.max(1, Math.min(MAX_UPGRADE_LEVEL, level));
  return Math.round(150 * Math.pow(1.38, c - 1));
}

export function getFuelCapacity(fuelLevel) {
  const c = Math.max(1, Math.min(MAX_UPGRADE_LEVEL, fuelLevel));
  return BASE_FUEL_SECONDS + (c - 1) * FUEL_SECONDS_PER_LEVEL;
}

export function getEffectiveStats(vehicleId, upgrades = {}) {
  const spec = VEHICLES[vehicleId] || VEHICLES.landcruiser;
  const eR = (Math.max(1, Math.min(MAX_UPGRADE_LEVEL, upgrades.engine || 1)) - 1) / 19;
  const sR = (Math.max(1, Math.min(MAX_UPGRADE_LEVEL, upgrades.suspension || 1)) - 1) / 19;
  const tR = (Math.max(1, Math.min(MAX_UPGRADE_LEVEL, upgrades.tires || 1)) - 1) / 19;
  return {
    ...spec,
    topSpeed: spec.topSpeed * (1 + eR * 0.45),
    torque: spec.torque * (1 + eR * 0.62),
    airPitchPower: spec.airPitchPower * (1 + sR * 0.16),
    springStiffness: Math.min(800, Math.max(550, spec.springStiffness * (0.9 + sR * 0.30))),
    damping: Math.min(35, Math.max(18, spec.damping * (0.88 + sR * 0.32))),
    friction: Math.min(2.0, Math.max(1.2, spec.baseFriction * (0.86 + tR * 0.34))),
    fuelSeconds: getFuelCapacity(upgrades.fuel || 1),
  };
}

export function getBiomeAtDistance(distanceMeters) {
  const m = ((Math.max(0, distanceMeters)) % 1900);
  if (m < 600) return BIOMES[0];
  if (m < 1250) return BIOMES[1];
  return BIOMES[2];
}
