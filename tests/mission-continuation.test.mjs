import assert from 'node:assert/strict';
import test from 'node:test';
import { createGame } from '../src/game-state.mjs';
import { newProgress, progressStore } from '../src/save.mjs';
import { startDrive, stepDrive } from '../src/simulation.mjs';
import { vehicles } from '../src/vehicles.mjs';
import { bodyFits, onRoad, roadLine } from '../src/world.mjs';

const road = { x: 0, y: 0, width: 1800, height: 500 };
const simpleMap = { roads: [road], obstacles: [] };
const world = { pieces: [{ id: 'test-road', bounds: road, roads: [road],
  props: [{ id: 'test-mailbox', kind: 'mailbox', x: 220, y: 250 }] }] };
const hatchbackId = 'city-hatchback';
const car = vehicles[hatchbackId];
const point = (x, y = 250, radius = 2) => ({ x, y, radius });
const mission = {
  id: 'C1-11', mapPieceIds: ['test-road'], spawn: { x: 80, y: 250, heading: 0 },
  minTier: 1, defaultVehicleId: hatchbackId, allowVehicleSelection: true, payout: 150,
  objective: { kind: 'pickup-delivery', destination: point(375), pickups: [
    { id: 'far', ...point(300) }, { id: 'near', ...point(190) },
  ] },
  bonus: { resumeFrom: 'main-finish', payout: 75, pickup: { id: 'extra', ...point(470) } },
};
const chapter = { id: 'chapter-1', missions: [mission] };
const content = { world, chapter, fixture: false };

function memory(seed) {
  let raw = seed ? JSON.stringify(seed) : null;
  const getStorage = () => ({ getItem: () => raw, setItem: (_key, value) => { raw = value; } });
  return {
    boot: () => createGame(content, progressStore(chapter, { getStorage })),
    saved: () => JSON.parse(raw),
  };
}

test('multi-pickup collects out of authored order and waits for the last marker even in a single swept tick', () => {
  const quick = { ...car, powertrain: undefined, speed: 600, acceleration: 36000 };
  const drive = startDrive({
    ...mission, objective: { kind: 'pickup-delivery', destination: point(94, 250, .1), pickups: [
      { id: 'far', ...point(99, 250, .1) }, { id: 'near', ...point(83, 250, .1) },
    ] },
  }, simpleMap, quick);
  stepDrive(drive);
  assert.deepEqual([...drive.collectedPickupIds], ['near']);
  assert.equal(drive.pickedUp, false);
  stepDrive(drive);
  assert.deepEqual([...drive.collectedPickupIds], ['near', 'far']);
  assert.equal(drive.pickedUp, true);
  assert.equal(drive.outcome, null, 'the goal crossed before the final pickup cannot finish the job');
});

test('wrench remains at full condition, fixes one pip once, and is optional', () => {
  const segment = { ...mission, objective: { kind: 'delivery', destination: point(120),
    wrench: { id: 'repair', ...point(80) } } };
  const drive = startDrive(segment, simpleMap, car);
  stepDrive(drive, { brake: true });
  assert.equal(drive.wrenchUsed, false);
  drive.damage = 1;
  stepDrive(drive, { brake: true });
  assert.equal(drive.damage, 2);
  assert.equal(drive.wrenchUsed, true);
  stepDrive(drive, { brake: true });
  assert.equal(drive.damage, 2);
  const another = startDrive(segment, simpleMap, car);
  for (let i = 0; i < 100 && !another.outcome; i += 1) stepDrive(another);
  assert.deepEqual(another.outcome, { kind: 'success' });
  assert.equal(another.wrenchUsed, false);
});

test('continuation restores exact moving pose and mechanical state after reload, then banks both hauls once', () => {
  const storage = memory();
  const game = storage.boot();
  assert.ok(game.dispatch('open', mission.id) && game.dispatch('start'));
  game.state.run.drive.damage = 2;
  for (let i = 0; i < 240 && game.state.phase === 'driving'; i += 1) game.tick({});
  assert.equal(game.state.phase, 'success');
  const original = game.state.run.drive;
  const pending = storage.saved().pending;
  assert.deepEqual(pending.continuation.player, original.player);
  assert.deepEqual(pending.continuation.propHits.map(([id]) => id), ['test-mailbox']);
  assert.ok(original.player.speed > 0);
  assert.equal(pending.damage, 2);
  assert.equal(pending.haul, 150);
  const reloaded = storage.boot();
  assert.ok(reloaded.canBonus());
  assert.ok(reloaded.dispatch('bonus'));
  assert.ok(reloaded.dispatch('cancel-bonus'));
  assert.deepEqual(storage.saved().pending, pending);
  assert.ok(reloaded.dispatch('bonus') && reloaded.dispatch('start'));
  const resumed = reloaded.state.run.drive;
  assert.deepEqual(resumed.player, original.player);
  assert.deepEqual(resumed.powertrain, original.powertrain);
  for (const field of ['elapsed', 'gripLoss', 'impactTurn', 'contact', 'clearOfWall', 'propHits']) {
    assert.deepEqual(resumed[field], original[field]);
  }
  assert.deepEqual(resumed.groundPhysics.snapshot(), pending.continuation.physics);
  assert.equal(resumed.damage, 2);
  assert.deepEqual(resumed.segment.objective.destination, mission.objective.destination);
  assert.equal(resumed.segment.objective.pickups[0].id, 'extra');
  assert.equal(resumed.pickedUp, false);
  assert.equal(storage.saved().pending, null);
  for (let i = 0; i < 95 && !resumed.pickedUp; i += 1) reloaded.tick({});
  assert.ok(resumed.pickedUp);
  assert.equal(reloaded.state.phase, 'driving');
  for (let i = 0; i < 45 && resumed.player.speed > 0; i += 1) reloaded.tick({ brake: true });
  for (let i = 0; i < 200 && Math.abs(Math.PI - Math.abs(resumed.player.heading)) > .025; i += 1) {
    reloaded.tick({ brake: true, right: true });
  }
  for (let i = 0; i < 240 && reloaded.state.phase === 'driving'; i += 1) {
    const goal = mission.objective.destination;
    const aim = Math.atan2(goal.y - resumed.player.y, goal.x - resumed.player.x);
    const delta = Math.atan2(Math.sin(aim - resumed.player.heading), Math.cos(aim - resumed.player.heading));
    reloaded.tick({ steering: Math.abs(delta) < .004 ? 0 : Math.max(-1, Math.min(1, delta * 9)) });
  }
  assert.equal(reloaded.state.phase, 'home');
  assert.equal(storage.saved().bank, 225);
  assert.equal(reloaded.dispatch('bank'), false);
  assert.equal(storage.boot().state.progress.bank, 225);

  for (const [x, y] of [[80, 250], [375, -20]]) {
    const badPose = { ...pending.continuation.player, x, y };
    const bad = memory({ ...newProgress(hatchbackId), cleared: [mission.id],
      pending: { ...pending, continuation: { ...pending.continuation, player: badPose } } });
    const game = bad.boot();
    assert.equal(game.canBonus(), false);
    assert.equal(game.dispatch('bank'), true);
    assert.equal(bad.saved().bank, 150);
  }
});

test('legacy and malformed continuation records retain the earned haul and hide the unavailable bonus', () => {
  for (const continuation of [undefined, { version: 99 }, { version: 1, player: { x: null } }]) {
    const pending = { missionId: mission.id, vehicleId: 'starter-coupe', haul: 150, damage: 2, firstClear: true, continuation };
    const saved = { ...newProgress(), bank: 200, cleared: [mission.id], pending };
    const storage = memory(saved);
    const game = storage.boot();
    assert.equal(game.state.phase, 'success');
    assert.equal(game.canBonus(), false);
    assert.equal(game.dispatch('bonus'), false);
    assert.equal(game.dispatch('bank'), true);
    assert.equal(game.dispatch('bank'), false);
    assert.equal(storage.saved().bank, 350);
    assert.deepEqual(storage.saved().cleared, [mission.id]);
    assert.deepEqual(storage.saved().ownedVehicleIds, ['starter-coupe', hatchbackId]);
  }
});

test('parked footprints attach only to the selecting mission when geometry is reused', () => {
  const carParked = { id: 'roadside-model', vehicleId: 'starter-coupe', x: 180, y: 315, heading: 0 };
  const parked = { ...mission, parkedCars: [carParked] };
  const neighbors = [{ ...mission, id: 'C1-12' }, { ...mission, id: 'C1-13', parkedCars: [] }];
  const game = createGame({ ...content, chapter: { ...chapter, missions: [parked, ...neighbors] } },
    { read: () => newProgress(hatchbackId), write: value => value });
  const bodyBlocked = game.mapFor(parked.id);
  const ordinary = game.mapFor(neighbors[0].id);
  const empty = game.mapFor(neighbors[1].id);
  assert.equal(empty, ordinary);
  assert.equal(ordinary.parkedCars, undefined);
  assert.equal(bodyBlocked.parkedCars[0].id, carParked.id);
  assert.equal(onRoad(bodyBlocked, carParked), true);
  assert.equal(roadLine(bodyBlocked, { x: 150, y: 315 }, { x: 210, y: 315 }), true);
  assert.equal(bodyFits(bodyBlocked, car, carParked), false);
  assert.equal(bodyFits(ordinary, car, carParked), true);
  assert.ok(game.dispatch('open', parked.id) && game.dispatch('start'));
  assert.equal(game.state.run.drive.map, bodyBlocked);
});
