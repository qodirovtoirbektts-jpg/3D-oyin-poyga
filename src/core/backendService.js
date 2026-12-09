import { saveManager } from './saveManager.js';

const SUPABASE_URL = typeof __SUPABASE_URL__ !== 'undefined' ? __SUPABASE_URL__ : '';
const SUPABASE_ANON_KEY = typeof __SUPABASE_ANON_KEY__ !== 'undefined' ? __SUPABASE_ANON_KEY__ : '';

class BackendService {
  constructor() {
    this.remoteAdSettings = { interstitial_frequency: 3, reward_multiplier: 2 };
    this.lastTrackId = 'valley_01';
  }

  isConfigured() {
    return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
  }

  isOnline() {
    return navigator.onLine !== false;
  }

  _headers(preferMinimal = false) {
    const h = {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      'Content-Type': 'application/json',
    };
    if (preferMinimal) h.Prefer = 'return=minimal';
    return h;
  }

  async fetchRemoteConfig() {
    if (!this.isConfigured() || !this.isOnline()) return;
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/remote_config?select=key,value`, { headers: this._headers() });
      if (!r.ok) return;
      const rows = await r.json();
      for (const row of rows) {
        if (row.key === 'ad_settings' && row.value) this.remoteAdSettings = row.value;
      }
    } catch { /* offline fallback */ }
  }

  async syncProfile() {
    if (!this.isConfigured() || !this.isOnline()) return false;
    const d = saveManager.data;
    try {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/upsert_player_progress`, {
        method: 'POST',
        headers: this._headers(true),
        body: JSON.stringify({
          p_device_id: d.player_uuid,
          p_username: d.player_name,
          p_coins: d.coins,
          p_selected_vehicle: d.selected_vehicle,
          p_unlocked_vehicles: d.unlocked_vehicles,
          p_upgrades: d.upgrades,
          p_no_ads: d.no_ads,
        }),
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  async submitRunScore(distanceM, score, vehicleId, trackId = 'valley_01') {
    if (!this.isConfigured() || !this.isOnline()) return false;
    if (score < 0 || distanceM < 0 || score > Math.max(distanceM, 10) * 120 + 2500) return false;
    const d = saveManager.data;
    try {
      const r = await fetch(`${SUPABASE_URL}/functions/v1/submit-score`, {
        method: 'POST',
        headers: this._headers(),
        body: JSON.stringify({
          device_id: d.player_uuid,
          username: d.player_name,
          track_id: trackId,
          distance: Math.round(distanceM),
          score: Math.round(score),
          vehicle_used: vehicleId,
        }),
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  async fetchLeaderboard(trackId = 'valley_01') {
    this.lastTrackId = trackId || 'valley_01';
    if (this.isConfigured() && this.isOnline()) {
      try {
        const q = `${SUPABASE_URL}/rest/v1/leaderboard?select=device_id,username,track_id,best_distance,best_score,vehicle_used&track_id=eq.${encodeURIComponent(this.lastTrackId)}&order=best_score.desc,best_distance.desc&limit=50`;
        const r = await fetch(q, { headers: this._headers() });
        if (r.ok) return await r.json();
      } catch { /* fallback below */ }
    }
    const local = saveManager.data.local_leaderboard;
    if (local.length > 0) return local;
    return [{
      device_id: saveManager.data.player_uuid,
      username: saveManager.data.player_name,
      track_id: this.lastTrackId,
      best_distance: saveManager.data.best_distance,
      best_score: saveManager.data.best_score,
      vehicle_used: saveManager.data.selected_vehicle,
    }];
  }
}

export const backendService = new BackendService();
