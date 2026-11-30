import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createGame } from '../src/game-state.mjs';
import { newProgress, progressStore } from '../src/save.mjs';
import { NEUTRAL_INPUT, startDrive, stepDrive } from '../src/simulation.mjs';
import { vehicles } from '../src/vehicles.mjs';
import { bodyFits, makeMap } from '../src/world.mjs';

const hatchbackId = 'city-hatchback';
const hatchback = vehicles[hatchbackId];
const road = { x: 0, y: 0, width: 450, height: 300 };
const world = { pieces: [{ id: 'street', bounds: road, roads: [road] }] };
const map = makeMap(world, ['street']);
const driveTo = (x, y) => ({ kind: 'delivery', destination: { x, y, radius: 4 } });
const traffic = [{ id: 'moving', vehicleId: hatchbackId, speed: 42, startOffset: 42, route: [
  { x: 360, y: 80 }, { x: 90, y: 80 }, { x: 90, y: 190 }, { x: 360, y: 190 },
] }];

test('opposing moving bodies collide once, while a clear neighboring lane remains open', () => {
  const lane = y => startDrive({ spawn: { x: 65, y, heading: 0 }, traffic, objective: driveTo(380, y) }, map, hatchback);
  const opposing = lane(80);
  const clear = lane(103);
  for (let frame = 0; frame < 240 && !opposing.trafficContact; frame++) {
    stepDrive(opposing);
    stepDrive(clear);
  }
  assert.equal(opposing.trafficContact, 'moving');
  assert.equal(opposing.damage, 2);
  assert.ok(opposing.impact?.force > hatchback.speed, 'impact includes the other car’s closing speed');
  assert.equal(clear.damage, 3);
  assert.equal(clear.trafficContact, null);
  for (let frame = 0; frame < 10; frame++) stepDrive(opposing);
  assert.equal(opposing.damage, 2, 'continuous contact does not consume another pip');
  assert.ok(bodyFits(map, hatchback, opposing.player));
});

test('traffic starts at its authored phase, pauses with the run and resets on a fresh attempt', () => {
  const mission = { id: 'test', mapPieceIds: ['street'], defaultVehicleId: hatchbackId, minTier: 1,
    spawn: { x: 65, y: 103, heading: 0 }, traffic, objective: driveTo(380, 103) };
  const chapter = { id: 'chapter-1', missions: [mission] };
  const getStorage = () => ({ getItem: () => null, setItem: () => {} });
  const boot = () => createGame({ world, chapter, fixture: false }, progressStore(chapter, { getStorage }));
  const begin = game => {
    assert.ok(game.dispatch('open', mission.id));
    assert.ok(game.dispatch('start'));
    return game.state.run.drive;
  };
  const game = boot();
  const drive = begin(game);
  const initial = structuredClone(drive.traffic);
  game.tick(NEUTRAL_INPUT);
  assert.notDeepEqual(drive.traffic, initial);
  assert.ok(game.dispatch('pause'));
  const paused = structuredClone(drive.traffic);
  for (let frame = 0; frame < 60; frame++) assert.equal(game.tick(NEUTRAL_INPUT), false);
  assert.deepEqual(drive.traffic, paused);
  assert.ok(game.dispatch('resume'));
  game.tick(NEUTRAL_INPUT);
  assert.notDeepEqual(drive.traffic, paused);
  assert.deepEqual(begin(boot()).traffic, initial);
});

test('a missed pass stays dormant, while the correct pass enables heat until paint', () => {
  const patrol = { speed: 20, captureRadius: 4, captureSeconds: 1.4, activation: {
    kind: 'pass', axis: 'x', coordinate: 180, direction: 1, span: [95, 122],
    spawn: { x: 180, y: 118, heading: 0 },
  } };
  const spawnAt = y => startDrive({ spawn: { x: 90, y, heading: 0 }, patrol,
    objective: { ...driveTo(355, y), paintShop: { x: 290, y: 100, radius: 6 } } }, map, hatchback);
  const missed = spawnAt(138);
  const correct = spawnAt(100);
  for (let frame = 0; frame < 110; frame++) {
    stepDrive(missed);
    stepDrive(correct);
    if (correct.player.x <= 180) {
      assert.ok(Math.hypot(correct.patrol.x - 180, correct.patrol.y - 118) < .001);
      assert.equal(correct.heat, 0);
    }
  }
  assert.equal(missed.patrolActive, false);
  assert.ok(Math.hypot(missed.patrol.x - 180, missed.patrol.y - 118) < .001);
  for (let frame = 0; frame < 80 && missed.player.x <= 360; frame++) stepDrive(missed);
  assert.ok(missed.player.x > 360);
  assert.equal(missed.outcome, null, 'destination requires the paint visit');
  assert.equal(correct.patrolActive, true);
  assert.equal(correct.heat, 1);
  for (let frame = 0; frame < 120 && !correct.outcome; frame++) stepDrive(correct);
  assert.deepEqual(correct.outcome, { kind: 'success' });
  assert.equal(correct.paintVisited, true);
  assert.equal(correct.capture, 0);
  assert.equal(correct.heat, 0);
  assert.equal(correct.patrol, null);
});

test('the same canal mouth launches a fast approach but sinks a slow approach', async () => {
  const world = JSON.parse(await readFile(new URL('../src/content/world.json', import.meta.url)));
  const canal = makeMap(world, ['canal-near-bank-runways', 'canal-far-bank-runways'], { driveOnLand: true });
  const start = (vehicle, y = 1160) => startDrive({ spawn: { x: 620, y, heading: 0 },
    objective: driveTo(925, 1160) }, canal, vehicle);
  const slow = start({ ...hatchback, speed: 80 });
  const fast = start(hatchback);
  const solid = start(hatchback, 1220);
  for (let frame = 0; frame < 240; frame++) {
    stepDrive(slow);
    stepDrive(fast);
    stepDrive(solid);
  }
  assert.deepEqual(slow.outcome, { kind: 'failure', reason: 'water' });
  assert.equal(fast.flightEvent, 'landed');
  assert.deepEqual(fast.outcome, { kind: 'success' });
  assert.equal(solid.flightEvent, null);
  assert.equal(solid.outcome, null);
  assert.ok(solid.player.x < 716);
  assert.ok(solid.damage < hatchback.maxDamage, 'a solid shore retains impact damage');
});

test('a temporary Sedan payout requires the matching parked-car provenance', () => {
  const mission = { id: 'C1-23', defaultVehicleId: hatchbackId, payout: 250, minTier: 1,
    parkedCars: [{ id: 'named-sedan', vehicleId: 'street-sedan', x: 200, y: 200, heading: 0 }],
    objective: { ...driveTo(355, 200), takeover: { parkedCarId: 'named-sedan', radius: 18 } } };
  const chapter = { id: 'chapter-1', missions: [{ id: 'C1-01', defaultVehicleId: hatchbackId }, mission] };
  const progress = { ...newProgress(hatchbackId), cleared: ['C1-01', 'C1-23'],
    pending: { missionId: mission.id, vehicleId: 'street-sedan', haul: 250, damage: 4, takeoverParkedCarId: 'named-sedan' } };
  const load = raw => progressStore(chapter, { getStorage: () => ({ getItem: () => JSON.stringify(raw), setItem: () => {} }) }).read();
  assert.deepEqual(load(progress), progress);
  for (const pending of [{ ...progress.pending, takeoverParkedCarId: 'wrong' },
    { ...progress.pending, takeoverParkedCarId: undefined }, { ...progress.pending, vehicleId: hatchbackId, damage: 3 }]) {
    assert.deepEqual(load({ ...progress, pending }), newProgress(hatchbackId));
  }
});
