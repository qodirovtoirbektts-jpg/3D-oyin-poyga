import { MAX_UPGRADE_LEVEL, UPGRADE_KEYS, VEHICLE_ORDER, VEHICLES, getUpgradeCost } from '../config/catalog.js';

const SAVE_STORAGE_KEY = 'tiny_ride_3d_save_v2';
const UUID_STORAGE_KEY = 'tiny_ride_player_uuid';

function createUuid() {
  if (crypto?.randomUUID) return crypto.randomUUID();
  return 'player-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
}

function defaultUpgrades() {
  const out = {};
  for (const v of VEHICLE_ORDER) {
    out[v] = { engine: 1, suspension: 1, tires: 1, fuel: 1 };
  }
  return out;
}

function defaultState() {
  let uuid = localStorage.getItem(UUID_STORAGE_KEY);
  if (!uuid) {
    uuid = createUuid();
    localStorage.setItem(UUID_STORAGE_KEY, uuid);
  }
  return {
    player_uuid: uuid,
    player_name: `Racer_${Math.floor(100 + Math.random() * 899)}`,
    coins: 0,
    selected_vehicle: 'landcruiser',
    unlocked_vehicles: ['landcruiser', 'buggy'],
    upgrades: defaultUpgrades(),
    best_distance: 0,
    best_score: 0,
    total_runs: 0,
    total_flips: 0,
    no_ads: false,
    losses_since_ad: 0,
    settings: {
      sfx: true,
      music: true,
      vibration: true,
      raceMode: 'vs',
      showSteeringWheel: true,
    },
    local_leaderboard: [],
  };
}

function encodeSave(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const masked = bytes.map((b, i) => b ^ ((73 + i * 17) & 0xff));
  return btoa(String.fromCharCode(...masked));
}

function decodeSave(raw) {
  const bin = atob(raw);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i) ^ ((73 + i * 17) & 0xff);
  return JSON.parse(new TextDecoder().decode(bytes));
}

class SaveManager {
  constructor() {
    this.data = this._load();
  }

  _load() {
    const base = defaultState();
    try {
      const raw = localStorage.getItem(SAVE_STORAGE_KEY) || localStorage.getItem('tiny_ride_3d_save_v1');
      if (!raw) return base;
      const parsed = decodeSave(raw);
      const unlocked = Array.from(new Set([...(parsed.unlocked_vehicles || []), 'landcruiser', 'buggy']));
      const selected = VEHICLES[parsed.selected_vehicle] ? parsed.selected_vehicle : 'landcruiser';
      return {
        ...base,
        ...parsed,
        selected_vehicle: selected,
        unlocked_vehicles: unlocked,
        upgrades: { ...base.upgrades, ...(parsed.upgrades || {}) },
        settings: { ...base.settings, ...(parsed.settings || {}) },
      };
    } catch {
      return base;
    }
  }

  save() {
    localStorage.setItem(SAVE_STORAGE_KEY, encodeSave(this.data));
  }

  addCoins(n) {
    if (n <= 0) return;
    this.data.coins += Math.round(n);
    this.save();
  }

  spendCoins(n) {
    if (n < 0 || this.data.coins < n) return false;
    this.data.coins -= n;
    this.save();
    return true;
  }

  unlockVehicle(id) {
    const spec = VEHICLES[id];
    if (!spec) return false;
    if (this.data.unlocked_vehicles.includes(id)) return true;
    if (!this.spendCoins(spec.cost)) return false;
    this.data.unlocked_vehicles.push(id);
    this.data.selected_vehicle = id;
    this.save();
    return true;
  }

  upgradeStat(vid, key) {
    if (!this.data.unlocked_vehicles.includes(vid) || !UPGRADE_KEYS.includes(key)) return false;
    const lvl = this.data.upgrades[vid]?.[key] || 1;
    if (lvl >= MAX_UPGRADE_LEVEL) return false;
    const cost = getUpgradeCost(lvl);
    if (!this.spendCoins(cost)) return false;
    this.data.upgrades[vid][key] = lvl + 1;
    this.save();
    return true;
  }

  recordRun(distanceM, score, flips) {
    this.data.total_runs += 1;
    this.data.total_flips += flips;
    if (distanceM > this.data.best_distance) this.data.best_distance = Number(distanceM.toFixed(1));
    if (score > this.data.best_score) this.data.best_score = Math.round(score);
    const board = this.data.local_leaderboard;
    const idx = board.findIndex((r) => r.device_id === this.data.player_uuid);
    const entry = {
      device_id: this.data.player_uuid,
      username: this.data.player_name,
      track_id: 'valley_01',
      best_distance: Math.max(board[idx]?.best_distance || 0, Number(distanceM.toFixed(1))),
      best_score: Math.max(board[idx]?.best_score || 0, Math.round(score)),
      vehicle_used: this.data.selected_vehicle,
    };
    if (idx >= 0) board[idx] = entry;
    else board.push(entry);
    board.sort((a, b) => b.best_distance - a.best_distance);
    this.data.local_leaderboard = board.slice(0, 20);
    this.save();
  }
}

export const saveManager = new SaveManager();
