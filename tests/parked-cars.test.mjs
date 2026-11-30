import test from 'node:test';
import assert from 'node:assert/strict';
import { NEUTRAL_INPUT, startDrive, stepDrive } from '../src/simulation.mjs';
import { vehicles } from '../src/vehicles.mjs';
import { bodyFits, makeMap, onRoad, roadLine, sweepBody, withParkedCars } from '../src/world.mjs';

const bounds = { x: 0, y: 0, width: 300, height: 150 };
const tree = { id: 'tree', kind: 'tree', x: 170, y: 45 };
const start = { id: 'start', x: 30, y: 75 };
const end = { id: 'end', x: 260, y: 75 };
const world = { pieces: [{
  id: 'street', bounds, roads: [bounds], props: [tree], navNodes: [start, end], navLinks: [['start', 'end']],
}] };
const coupe = { id: 'parked-coupe', vehicleId: 'street-coupe', x: 105, y: 75, heading: Math.PI };
const hatchback = vehicles['city-hatchback'];

test('parked cars use exact cardinal footprints in a mission-local body surface', () => {
  for (const driveOnLand of [false, true]) {
    const base = makeMap(world, ['street'], { driveOnLand });
    const cars = [coupe, ...[Math.PI / 2, -Math.PI / 2, 0].map((heading, index) => ({
      id: `parked-hatch-${index}`, vehicleId: 'city-hatchback', x: 190 + index * 28, y: 75, heading,
    }))];
    const parked = withParkedCars(base, cars);
    const otherMission = withParkedCars(base, [cars[1]]);
    assert.equal(withParkedCars(base, []), base);
    assert.equal(base.parkedCars, undefined);
    assert.deepEqual(parked.parkedCars.map(car => car.footprint), [
      { x: 92.5, y: 68.5, width: 25, height: 13 },
      { x: 184, y: 64.5, width: 12, height: 21 },
      { x: 212, y: 64.5, width: 12, height: 21 },
      { x: 235.5, y: 69, width: 21, height: 12 },
    ]);
    assert.equal(Object.hasOwn(coupe, 'footprint'), false);
    assert.equal(parked.bodySurface.roads, base.bodySurface.roads);
    assert.deepEqual(parked.bodySurface.obstacles, [...base.bodySurface.obstacles, ...parked.parkedCars.map(car => car.footprint)]);
    assert.equal(parked.bodySurface.obstacles.at(-4), parked.parkedCars[0].footprint);
    assert.equal(parked.bodySurface.obstacles.includes(base.treeTrunks[0]), true);
    assert.equal(parked.obstacles, base.obstacles);
    assert.equal(parked.playerSurface, base.playerSurface);
    assert.equal(parked.neighbors, base.neighbors);
    assert.equal(onRoad(parked, coupe), true);
    assert.equal(roadLine(parked.playerSurface ?? parked, start, end), true);
    assert.equal(bodyFits(base, hatchback, coupe), true);
    assert.equal(bodyFits(otherMission, hatchback, coupe), true);
    assert.equal(bodyFits(parked, hatchback, coupe), false);
    const clearLane = y => sweepBody(parked, hatchback, { x: 50, y, heading: 0 }, { x: 145, y, heading: 0 });
    assert.equal(clearLane(60).contact, undefined);
    assert.equal(clearLane(75).contact.x, 92.5);
  }
});

test('a parked rigid body moves on impact and lets the driver steer away without braking', () => {
  const base = makeMap(world, ['street'], { driveOnLand: true });
  const map = withParkedCars(base, [coupe]);
  const segment = { spawn: { x: 30, y: 75, heading: 0 }, objective: { kind: 'delivery', destination: { ...end, radius: 5 } } };
  const drive = startDrive(segment, map, hatchback);
  for (let i = 0; i < 150 && !drive.impact; i += 1) stepDrive(drive);
  assert.ok(drive.impact?.x >= 92.4 && drive.impact.x < 96);
  assert.ok(drive.impact.nx < -.98);
  assert.equal(drive.damage, hatchback.maxDamage - 1);
  assert.ok(drive.parkedPoses.get(coupe.id).x > coupe.x + .1);
  for (let i = 0; i < 15; i += 1) stepDrive(drive);
  assert.equal(drive.damage, hatchback.maxDamage - 1);

  const input = { ...NEUTRAL_INPUT, steering: -1, touchSteering: true };
  for (let i = 0; i < 120 && drive.player.y > 52; i += 1) {
    stepDrive(drive, input);
    assert.ok(bodyFits(base, hatchback, drive.player));
  }
  assert.ok(drive.player.y <= 52 && drive.player.speed >= 35);
  assert.equal(drive.damage, hatchback.maxDamage - 1);
  assert.deepEqual(map.parkedCars[0], { ...coupe, footprint: { x: 92.5, y: 68.5, width: 25, height: 13 } });
  assert.equal(startDrive(segment, map, hatchback).damage, hatchback.maxDamage);
});
