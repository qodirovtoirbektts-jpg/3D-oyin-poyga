import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WATER_FIRST_Z,
  computeWaterMudDrag,
  evaluateWaterAndMud,
  getRainCycleIntensity,
  sampleRoadCenterX,
  sampleRoadTangentYaw,
  stepAirborneStabilization,
  stepRivalLongitudinalSpeed,
} from './trackCurves';
import { TUNNEL_CEILING_HEIGHT, TUNNEL_HALF_WIDTH } from './tunnelSchedule';
import { VEHICLE_ORDER, VEHICLES } from '../config/catalog';

test('sampleRoadCenterX stays straight at spawn and develops tight curves further along track', () => {
  assert.equal(sampleRoadCenterX(0, 42), 0);
  assert.equal(sampleRoadCenterX(18, 42), 0);

  let maxSwing = 0;
  for (let z = 60; z <= 420; z += 5) {
    maxSwing = Math.max(maxSwing, Math.abs(sampleRoadCenterX(z, 42)));
  }
  assert.ok(maxSwing > 12, `expected challenging curves (>12m swing), got ${maxSwing}`);
  assert.ok(Math.abs(sampleRoadTangentYaw(140, 42)) >= 0);
});

test('evaluateWaterAndMud returns depressed riverbed, mud drag, and reduced grip at crossings', () => {
  const dry = evaluateWaterAndMud(0, 10, 0, 0);
  assert.equal(dry.inWater, false);
  assert.equal(dry.inMud, false);
  assert.equal(dry.gripMult, 1.0);

  // Sample around WATER_FIRST_Z to find the exact deterministic river center
  let wetSample = null;
  for (let z = WATER_FIRST_Z - 20; z <= WATER_FIRST_Z + 20; z += 1) {
    const cx = sampleRoadCenterX(z, 0);
    const s = evaluateWaterAndMud(cx, z, 0, cx);
    if (s.inWater) {
      wetSample = s;
      break;
    }
  }
  assert.ok(wetSample, 'expected a river crossing near WATER_FIRST_Z');
  assert.ok(wetSample.depth > 0.2);
  assert.ok(wetSample.drag > 1.0);
  assert.ok(wetSample.gripMult < 0.85);
});

test('stepRivalLongitudinalSpeed suffers identical water/mud drag slowdown as player', () => {
  let wetSample = null;
  for (let z = WATER_FIRST_Z - 20; z <= WATER_FIRST_Z + 20; z += 1) {
    const cx = sampleRoadCenterX(z, 0);
    const s = evaluateWaterAndMud(cx, z, 0, cx);
    if (s.inWater) {
      wetSample = s;
      break;
    }
  }
  assert.ok(wetSample);
  assert.ok(computeWaterMudDrag(wetSample, 26) > 2.0);

  let drySpd = 26;
  let wetSpd = 26;
  for (let k = 0; k < 45; k++) {
    drySpd = stepRivalLongitudinalSpeed({
      forwardSpeed: drySpd,
      playerTopSpeed: 39.5,
      basePace: 0.78,
      deltaZ: 20,
      waterState: null,
      slopeFwd: 0,
      dt: 1 / 60,
    }).forwardSpeed;
    wetSpd = stepRivalLongitudinalSpeed({
      forwardSpeed: wetSpd,
      playerTopSpeed: 39.5,
      basePace: 0.78,
      deltaZ: 20,
      waterState: wetSample,
      slopeFwd: 0,
      dt: 1 / 60,
    }).forwardSpeed;
  }
  assert.ok(wetSpd < drySpd - 6.0, `AI speed should bog down in deep water (dry=${drySpd.toFixed(1)}, wet=${wetSpd.toFixed(1)})`);
});

test('wide tunnel clearances and TOXA AI STUDIO plates configured on all vehicles', () => {
  assert.ok(TUNNEL_HALF_WIDTH >= 8.0);
  assert.ok(TUNNEL_CEILING_HEIGHT >= 7.0);
  assert.equal(Object.keys(VEHICLES).length, VEHICLE_ORDER.length);
  for (const spec of Object.values(VEHICLES)) {
    assert.equal(spec.plateText, 'TOXA AI STUDIO');
  }
});

test('stepAirborneStabilization damps unwanted pitch/roll kicks on normal jumps', () => {
  const res = stepAirborneStabilization({
    pitch: 0.35,
    roll: 0.45,
    pitchVel: 3.2,
    rollVel: 2.8,
    yawRate: 1.5,
    velY: 2.0,
    forwardSpeed: 26,
    airtime: 0.12,
    airPitchPower: 8.5,
    throttle: 1,
    brake: 0,
    steerTarget: 0,
    isDriverDead: false,
    dt: 1 / 60,
  });
  assert.ok(res.pitchVel < 3.2, 'pitchVel should damp instead of accelerating on short hop');
  assert.ok(res.rollVel < 2.8, 'rollVel should strongly self-stabilize');
  assert.ok(res.yawRate < 1.5, 'yawRate should damp in mid-air');
});

test('getRainCycleIntensity starts dry and cycles smoothly between 0 and 1', () => {
  assert.equal(getRainCycleIntensity(0), 0);
  assert.equal(getRainCycleIntensity(10), 0);
  assert.equal(getRainCycleIntensity(35), 1);
  assert.ok(getRainCycleIntensity(26.5) > 0 && getRainCycleIntensity(26.5) < 1);
  assert.equal(getRainCycleIntensity(52), 0);
});
