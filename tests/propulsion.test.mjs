import assert from 'node:assert/strict';
import test from 'node:test';
import { STEP, startDrive, stepDrive } from '../src/simulation.mjs';
import { vehicles } from '../src/vehicles.mjs';

const map = { roads: [{ x: 0, y: 0, width: 4000, height: 4000 }], obstacles: [] };
const segment = {
  spawn: { x: 1000, y: 1000, heading: 0 },
  objective: { kind: 'delivery', destination: { x: 3900, y: 3900, radius: 4 } },
};
const hatchback = vehicles['city-hatchback'];
const nearlyEqual = (actual, expected) => assert.ok(Math.abs(actual - expected) < .002, `${actual} ≠ ${expected}`);

function trace(drive, steps, input) {
  const samples = [{ tick: 0, speed: drive.player.speed, ...drive.powertrain }];
  for (let tick = 1; tick <= steps; tick += 1) {
    stepDrive(drive, input);
    samples.push({ tick, speed: drive.player.speed, ...drive.powertrain });
  }
  return samples;
}

for (const [vehicleId, shiftTicks, cruiseTick, stopTick] of [
  ['city-hatchback', [11, 23], 36, 32],
  ['starter-coupe', [13, 25], 40, 33],
  ['street-coupe', [13, 26], 42, 38],
]) {
  test(`${vehicleId} launches, shifts twice, brakes at the fixed rate, and relaunches in first`, () => {
    const vehicle = vehicles[vehicleId];
    const { idleRpm, cruiseRpm, maxRpm, upshiftPace, downshiftPace } = vehicle.powertrain;
    const drive = startDrive(segment, map, vehicle);
    const launch = trace(drive, 60);
    assert.deepEqual(launch[0], { tick: 0, speed: 0, gear: 1, rpm: idleRpm, shiftRemaining: 0 });
    nearlyEqual(launch[1].speed, vehicle.acceleration * STEP);
    assert.ok(launch[1].rpm > idleRpm);
    assert.deepEqual(launch.filter((sample, tick) => tick && sample.gear !== launch[tick - 1].gear)
      .map(sample => sample.tick), shiftTicks);
    assert.equal(launch.find(sample => sample.speed === vehicle.speed).tick, cruiseTick);
    assert.equal(launch.at(-1).rpm, cruiseRpm);
    for (let tick = 1; tick <= cruiseTick; tick += 1) {
      assert.ok(launch[tick].speed > launch[tick - 1].speed, `positive pull on tick ${tick}`);
      assert.ok(launch[tick].rpm >= idleRpm && launch[tick].rpm <= maxRpm);
    }
    for (const [index, onset] of shiftTicks.entries()) {
      const before = launch[onset - 1];
      assert.ok(before.speed / vehicle.speed >= upshiftPace[index]);
      assert.ok(launch[onset - 2].speed / vehicle.speed < upshiftPace[index]);
      for (let tick = onset; tick < onset + 4; tick += 1) {
        assert.ok(launch[tick].speed - launch[tick - 1].speed < vehicle.acceleration * STEP * .6);
      }
      assert.ok(before.rpm - launch[onset + 3].rpm > 1400);
      assert.ok(launch[onset + 4].speed - launch[onset + 3].speed >= vehicle.acceleration * STEP - .002);
    }

    const braking = trace(drive, 60, { brake: true });
    for (const sample of braking) nearlyEqual(sample.speed, Math.max(0, vehicle.speed - 220 * STEP * sample.tick));
    assert.equal(braking.find(sample => sample.speed === 0).tick, stopTick);
    for (const sample of braking.slice(1).filter(sample => sample.gear !== braking[sample.tick - 1].gear)) {
      assert.ok(sample.speed > 0 && sample.speed / vehicle.speed <= downshiftPace[sample.gear - 1]);
      assert.ok(braking[sample.tick - 1].speed / vehicle.speed > downshiftPace[sample.gear - 1]);
      assert.equal(sample.shiftRemaining, 0);
    }
    assert.deepEqual(braking.filter(sample => sample.tick && sample.gear !== braking[sample.tick - 1].gear)
      .map(sample => sample.gear), [2, 1]);
    const parked = { ...drive.player };
    const held = trace(drive, 30, { brake: true });
    assert.deepEqual(drive.player, parked);
    assert.ok(held.every(sample => sample.gear === 1 && sample.rpm === idleRpm && sample.speed === 0));
    for (const [index, sample] of trace(drive, 60).entries()) {
      assert.equal(sample.gear, launch[index].gear);
      assert.equal(sample.shiftRemaining, launch[index].shiftRemaining);
      nearlyEqual(sample.speed, launch[index].speed);
      nearlyEqual(sample.rpm, launch[index].rpm);
    }
    assert.deepEqual(startDrive(segment, map, vehicle).powertrain, { gear: 1, rpm: idleRpm, shiftRemaining: 0 });
  });
}

test('an active shift finishes while steering caps speed and braking cancels a new cut', () => {
  const drive = startDrive(segment, map, hatchback);
  trace(drive, 23);
  assert.equal(drive.powertrain.gear, 3);
  assert.ok(drive.powertrain.shiftRemaining > 0);
  const capped = trace(drive, 10, { steering: 1, touchSteering: true });
  assert.ok(capped.every(sample => sample.gear === 3));
  assert.ok(capped[2].shiftRemaining > 0);
  assert.equal(capped[3].shiftRemaining, 0);
  nearlyEqual(drive.player.speed, hatchback.speed * .67);
  stepDrive(drive);
  nearlyEqual(drive.player.speed, hatchback.speed * .67 + hatchback.acceleration * STEP);

  const first = startDrive(segment, map, hatchback);
  const before = trace(first, 11).at(-1);
  assert.ok(before.shiftRemaining > 0);
  stepDrive(first, { brake: true });
  nearlyEqual(first.player.speed, before.speed - 220 * STEP);
  assert.equal(first.powertrain.shiftRemaining, 0);
});

test('an impact during an upshift returns to first with no repeated wall shifts or damage', () => {
  const wall = { ...map, roads: [{ ...map.roads[0], width: 1034 }] };
  const drive = startDrive(segment, wall, hatchback);
  trace(drive, 23);
  assert.equal(drive.powertrain.gear, 3);
  assert.ok(drive.powertrain.shiftRemaining > 0);
  const wallTrace = trace(drive, 60);
  assert.equal(drive.damage, hatchback.maxDamage - 1);
  const stop = wallTrace.findIndex(sample => sample.speed === 0);
  assert.ok(stop > 0);
  assert.ok(wallTrace.slice(stop).every(sample => sample.gear === 1 && sample.shiftRemaining === 0));
  assert.deepEqual(drive.powertrain, { gear: 1, rpm: hatchback.powertrain.idleRpm, shiftRemaining: 0 });
});

test('synthetic electric direct drive pulls smoothly while vehicles without a profile keep their custom pace', () => {
  const custom = { ...hatchback, speed: 92, acceleration: 140 };
  const electric = startDrive(segment, map, { ...custom, powertrain: { kind: 'electric' } });
  const legacy = startDrive(segment, map, { ...custom, powertrain: undefined });
  assert.equal(electric.powertrain, null);
  assert.equal(legacy.powertrain, null);
  const pull = trace(electric, 60);
  const old = trace(legacy, 60);
  const cruise = pull.find(sample => sample.speed === custom.speed).tick;
  assert.ok(cruise > old.find(sample => sample.speed === custom.speed).tick);
  assert.ok(pull.every(sample => sample.gear === undefined));
  for (let tick = 1; tick < cruise; tick += 1) {
    const before = pull[tick - 1].speed;
    nearlyEqual(pull[tick].speed - before, custom.acceleration * STEP * (1 - .25 * (before / custom.speed) ** 2));
    assert.ok(pull[tick].speed > before);
  }
  nearlyEqual(old[9].speed, custom.acceleration * STEP * 9);
  assert.equal(old.at(-1).speed, custom.speed);
  stepDrive(electric, { brake: true });
  nearlyEqual(electric.player.speed, custom.speed - 220 * STEP);
});
