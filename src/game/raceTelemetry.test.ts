import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGearAndRpm, computeRaceStandings, projectMinimapData } from './raceTelemetry';

test('computeGearAndRpm shifts smoothly from neutral to top gear and redline', () => {
  const idle = computeGearAndRpm(0, 40, false, false);
  assert.equal(idle.gear, 'N');
  assert.equal(idle.speedKmh, 0);

  const first = computeGearAndRpm(5, 40, true, false);
  assert.equal(first.gear, '1');
  assert.ok(first.rpm > 0.2 && first.rpm < 1.0);

  const high = computeGearAndRpm(40, 40, true, false);
  assert.equal(high.gear, '6');
  assert.equal(high.isRedline, true);

  const rev = computeGearAndRpm(-5, 40, false, false);
  assert.equal(rev.gear, 'R');
});

test('computeRaceStandings ranks player accurately among AI rivals', () => {
  const opponents = [
    { id: 'op1', name: 'Trophy 1', z: 120 },
    { id: 'op2', name: 'Trophy 2', z: 80 },
    { id: 'op3', name: 'Baja 3', z: 45 },
  ];
  const res = computeRaceStandings(95, opponents);
  assert.equal(res.rank, 2);
  assert.equal(res.total, 4);
  assert.equal(res.aheadGapM, 25);
  assert.equal(res.behindGapM, 15);
});

test('projectMinimapData centers player at origin and maps ahead road upward (-y)', () => {
  const data = projectMinimapData({
    playerX: 0,
    playerZ: 100,
    playerYaw: 0,
    sampleRoadCenterX: () => 0,
    opponents: [{ pos: { x: 0, z: 150 }, color: '#00e5ff' }],
    rangeMeters: 100,
  });
  assert.ok(data.roadPoints.length > 5);
  assert.equal(data.rivalDots.length, 1);
  assert.ok(data.rivalDots[0].y < 0); // ahead is upward (-Y on canvas)
  assert.equal(data.rivalDots[0].ahead, true);
});
