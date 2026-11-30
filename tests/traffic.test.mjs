import assert from 'node:assert/strict';
import test from 'node:test';
import { STEP } from '../src/simulation.mjs';
import { prepareTraffic, trafficFrame, trafficPoseAt } from '../src/traffic.mjs';
import { vehicles } from '../src/vehicles.mjs';
import { bodyFits, distance, makeMap, onRoad, withParkedCars } from '../src/world.mjs';

const road = { x: 0, y: 0, width: 400, height: 260 };
const world = { pieces: [{ id: 'street', bounds: road, roads: [road] }] };
const waypoints = [{ x: 40, y: 40 }, { x: 340, y: 40 }, { x: 340, y: 220 }, { x: 40, y: 220 }];
const northLoop = { id: 'north-loop', vehicleId: 'city-hatchback', speed: 42, route: waypoints };
const map = makeMap(world, ['street']);
const angleBetween = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const close = (a, b, tolerance = 1e-8) => assert.ok(Math.abs(a - b) <= tolerance, `${a} differs from ${b}`);

test('the loop repeats, preserves fixed distance on the straights and has a continuous tangent at turns', () => {
  const [loop] = prepareTraffic([northLoop], map);
  const start = trafficPoseAt(loop, 0);
  const radius = vehicles[loop.vehicleId].width / 2;
  close(loop.length, 960 + (2 * Math.PI - 8) * radius);
  close(start.x, 40 + radius - radius / Math.SQRT2);
  close(start.y, start.x);
  close(start.heading, -Math.PI / 4);
  const sample = elapsed => trafficPoseAt(loop, elapsed);
  const straight = sample(1);
  const later = sample(1 + STEP);
  close(later.x - straight.x, loop.speed * STEP);
  assert.deepEqual([straight.y, straight.heading, later.y, later.heading], [40, 0, 40, 0]);
  for (const turns of [1, 4, 200]) {
    const again = sample(turns * loop.period);
    close(distance(start, again), 0);
    close(angleBetween(start.heading, again.heading), 0);
  }
  let current = start;
  let turns = 0;
  for (let i = 1; i <= Math.ceil(2 * loop.period / STEP); i += 1) {
    const next = sample(i * STEP);
    const travel = distance(current, next);
    const yaw = Math.abs(angleBetween(next.heading, current.heading));
    assert.ok(travel <= loop.speed * STEP + 1e-8 && travel >= loop.speed * STEP * .999);
    assert.ok(yaw <= loop.speed / radius * STEP + 1e-8);
    const before = sample(i * STEP - .00001);
    const after = sample(i * STEP + .00001);
    const tangent = Math.atan2(after.y - before.y, after.x - before.x);
    assert.ok(Math.abs(angleBetween(next.heading, tangent)) < .00002);
    if (yaw > .01) turns += 1;
    assert.ok(onRoad(map, next) && bodyFits(map, vehicles[loop.vehicleId], next));
    current = next;
  }
  assert.ok(turns > 75);
  close(distance(sample(loop.period - STEP), sample(loop.period + STEP)), 2 * radius * Math.sin(loop.speed * STEP / radius));
});

test('phase offsets use world distance, and attempts share plans without sharing mutable poses', () => {
  const source = [northLoop, { ...northLoop, id: 'north-late', startOffset: 64 }];
  const before = structuredClone(source);
  const plans = prepareTraffic(source, map);
  assert.deepEqual(source, before);
  assert.equal(Object.hasOwn(map, 'traffic'), false);
  assert.ok(Object.isFrozen(plans) && Object.isFrozen(plans[0]) && Object.isFrozen(plans[0].parts));
  const starts = trafficFrame(plans, 0);
  for (const actor of starts) {
    assert.deepEqual(actor.previous, actor.current);
    assert.notEqual(actor.previous, actor.current);
  }
  close(distance(starts[1].current, trafficPoseAt(plans[0], 64 / northLoop.speed)), 0);
  const time = 230 * STEP;
  const a = trafficFrame(plans, time, time - STEP);
  const b = trafficFrame(plans, time, time - STEP);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a[0].current, a[0].previous);
  assert.deepEqual(a[0].previous, trafficPoseAt(plans[0], time - STEP));
  a[0].current.x = -999;
  assert.deepEqual(trafficFrame(plans, time, time - STEP), b);
  assert.deepEqual(trafficFrame(plans, 0), starts);
  assert.throws(() => trafficFrame(plans, time, time + STEP), /cannot follow/);
  assert.throws(() => trafficPoseAt(plans[0], Infinity), /finite nonnegative/);
});

test('an omitted list has no traffic, and malformed records fail before attempts start', () => {
  assert.equal(prepareTraffic(), prepareTraffic([], map));
  assert.equal(trafficFrame(prepareTraffic(), STEP, 0), prepareTraffic());
  const invalid = (patch, expression) => assert.throws(() => prepareTraffic([{ ...northLoop, ...patch }], map), expression);
  invalid({ id: 'bad actor' }, /traffic\[0\]\.id: expected a stable ID/);
  invalid({ vehicleId: 'missing' }, /vehicleId: unknown vehicle ID/);
  invalid({ speed: 0 }, /speed: expected a finite positive speed/);
  invalid({ speed: Infinity }, /speed: expected a finite positive speed/);
  invalid({ route: waypoints.slice(0, 2) }, /route: expected at least three waypoints/);
  invalid({ route: [waypoints[0], { x: NaN, y: 40 }, waypoints[2]] }, /route\[1\]: expected finite x and y/);
  invalid({ route: [...waypoints, waypoints[0]] }, /closing leg/);
  invalid({ route: [waypoints[0], waypoints[1], { x: 250, y: 40 }, waypoints[2]] }, /reversing along the same edge/);
  invalid({ startOffset: -1 }, /startOffset: expected a distance/);
  invalid({ startOffset: 960 }, /startOffset: expected a distance/);
  invalid({ startOffset: null }, /startOffset: expected a distance/);
  assert.throws(() => prepareTraffic([northLoop, northLoop], map), /duplicate traffic ID/);
});

test('route validation checks the closing leg and the whole vehicle against active solids', () => {
  const expectBad = (obstacles, reason) =>
    assert.throws(() => prepareTraffic([northLoop], { ...map, obstacles }), reason);
  expectBad([{ x: 38, y: 100, width: 4, height: 2 }], /route\[3\]: leg leaves the selected roads/);
  expectBad([{ x: 170, y: 43, width: 1, height: 2 }], /route\[0\]: vehicle footprint/);
  const parked = withParkedCars(map, [{ id: 'on-lane', vehicleId: 'starter-coupe', x: 140, y: 40, heading: 0 }]);
  assert.throws(() => prepareTraffic([northLoop], parked), /leg leaves the selected roads/);
  assert.doesNotThrow(() => prepareTraffic([northLoop], map));
});
