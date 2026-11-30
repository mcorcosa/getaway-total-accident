import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceCanalFlight, CANAL_FLIGHT_TICKS, canalGroundEvent } from '../src/canal-flight.mjs';
import { STEP } from '../src/simulation.mjs';
import { vehicles } from '../src/vehicles.mjs';
import { bodyFits, canalContact, makeMap, sweepBody } from '../src/world.mjs';

const axes = [1160, 1660];
const rect = (x, y, width, height) => ({ x, y, width, height });
const pilot = vehicles['street-sedan'];
const maxAngle = Math.PI / 18;
const eastbound = { plane: 702, sign: 1, forward: 0, side: 'west', bank: 716 };
const westbound = { plane: 834, sign: -1, forward: Math.PI, side: 'east', bank: 820 };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const angle = value => Math.atan2(Math.sin(value), Math.cos(value));

function terrain({ obstacles = [], eastLandingHeight = 124, eastLandingWidth = 140 } = {}) {
  const piece = {
    id: 'canal-runways', activeOnly: true, bounds: rect(558, -60, 420, 2050),
    roads: [rect(580, -60, 76, 2050), rect(880, -60, 76, 2050), ...axes.flatMap(y => [
      rect(576, y - 72, 140, 144), rect(820, y - 72, 140, 144),
    ])],
    obstacles,
    canals: [{ id: 'canal-main', ...rect(716, -120, 104, 2170), crossings: axes.map(y => ({
      id: `crossing-${y}`, y, approachHalfWidth: 16,
      west: { takeoffX: 702, landing: rect(820, y - eastLandingHeight / 2, eastLandingWidth, eastLandingHeight) },
      east: { takeoffX: 834, landing: rect(576, y - 62, 140, 124) },
    })) }],
  };
  return makeMap({ pieces: [piece] }, [piece.id], { driveOnLand: true });
}

function ground(map, vehicle, from, to, motion) {
  const sweep = sweepBody(map, vehicle, from, to);
  return { sweep, event: canalGroundEvent(map, vehicle, from, to, sweep, motion) };
}

function crossPlane(map, direction, y, speed, turn = 0, offset = 0, vehicle = pilot) {
  const { plane, sign, forward } = direction;
  const travelHeading = forward + turn;
  const dx = Math.cos(travelHeading) * speed * STEP;
  const dy = Math.sin(travelHeading) * speed * STEP;
  const from = { x: plane - sign * .6, y: y + offset - dy * (.6 / Math.abs(dx)), heading: travelHeading };
  const to = { x: from.x + dx, y: from.y + dy, heading: travelHeading };
  return ground(map, vehicle, from, to, { speed, travelHeading });
}

function fly(map, vehicle, flight, afterStep = () => {}) {
  for (let expected = 1; expected <= CANAL_FLIGHT_TICKS; expected += 1) {
    const result = advanceCanalFlight(map, vehicle, flight);
    afterStep(result, expected);
    if (expected === CANAL_FLIGHT_TICKS) {
      assert.equal(result.flight, null, 'touchdown clears the airborne state');
      assert.equal(result.height, 0);
      return result;
    }
    assert.equal(result.kind, 'airborne', `step ${expected}`);
    assert.equal(result.flight.tick, expected);
    assert.ok(result.height > 0 && result.height <= 16);
    flight = result.flight;
  }
}

test('exactly 87 carried steps land bidirectionally on both production axes across the approved pace envelope', () => {
  const map = terrain();
  assert.equal(CANAL_FLIGHT_TICKS, 87);
  close(CANAL_FLIGHT_TICKS * STEP, 1.45);
  assert.deepEqual([pilot.length, pilot.width], [25, 13]);
  for (const y of axes) {
    for (const direction of [eastbound, westbound]) {
      for (const speed of [96, 116, 136, 142]) {
        for (const slope of [-1, 0, 1]) {
          const turn = slope * maxAngle;
          const launch = crossPlane(map, direction, y, speed, turn, slope * 16).event;
          assert.equal(launch?.kind, 'launch', `${direction.side} ${y} ${speed} ${turn}`);
          assert.equal(launch.flight.crossingId, `crossing-${y}`);
          assert.equal(launch.pose.x, direction.plane);
          close(launch.pose.y, y + slope * 16);
          assert.equal(launch.flight.tick, 0);
          assert.equal(launch.height, 0);
          const result = fly(map, pilot, launch.flight, (sample, step) => {
            close(sample.pose.x, launch.pose.x + launch.flight.vx * step * STEP);
            close(sample.pose.y, launch.pose.y + launch.flight.vy * step * STEP);
            close(angle(sample.pose.heading - launch.pose.heading), 0);
            assert.equal(sample.speed, speed);
            assert.equal(sample.travelHeading, direction.forward + turn);
          });
          assert.equal(result.kind, 'landed');
          assert.ok(bodyFits(map, pilot, result.pose));
        }
      }
    }
  }
});

test('speed, swept nose angle, travel direction and approach-center limits are independent', () => {
  const map = terrain();
  const { plane, forward, sign } = eastbound;
  const crossing = axes[0];
  for (const badSpeed of [0, 95.999, Infinity, NaN]) {
    const from = { x: plane - sign, y: crossing, heading: forward };
    const to = { x: plane + sign, y: crossing, heading: forward };
    assert.equal(ground(map, pilot, from, to, { speed: badSpeed, travelHeading: forward }).event, null);
  }
  assert.equal(crossPlane(map, eastbound, crossing, 96, 0, 16).event.kind, 'launch');
  assert.equal(crossPlane(map, eastbound, crossing, 96, 0, 16.001).event, null);
  assert.equal(crossPlane(map, eastbound, crossing, 116, maxAngle + .001).event.kind, 'water');
  const from = { x: 701, y: crossing, heading: maxAngle + .01 };
  const to = { ...from, x: 702.1 };
  assert.equal(ground(map, pilot, from, to, { speed: 116, travelHeading: 0 }).event, null, 'reject nose alone');
  const straight = { ...from, heading: 0 };
  assert.equal(ground(map, pilot, straight, { ...straight, x: 703 },
    { speed: 116, travelHeading: maxAngle + .01 }).event, null, 'reject travel alone');
  assert.equal(ground(map, pilot, straight, { ...straight, x: 703 },
    { speed: 116, travelHeading: NaN }).event, null);
  assert.equal(ground(map, pilot, { ...straight, x: 703 }, straight,
    { speed: 116, travelHeading: 0 }).event, null, 'reject crossing in the wrong direction');
  assert.equal(ground(map, pilot, { ...straight, x: 702.2 }, { ...straight, x: 702.7 },
    { speed: 116, travelHeading: 0 }).event, null, 'reject late eligibility after the takeoff plane');
  const swept = ground(map, pilot, { ...straight, heading: 0 }, { ...straight, x: 704, heading: .36 },
    { speed: 116, travelHeading: 0 }).event;
  close(swept.pose.heading, .12);
  const wrap = ground(map, pilot, { x: 835, y: crossing, heading: Math.PI - .02 },
    { x: 833, y: crossing, heading: -Math.PI + .02 }, { speed: 116, travelHeading: -Math.PI }).event;
  close(Math.abs(wrap.pose.heading), Math.PI);
});

test('the first solid hit stays grounded while an earlier valid plane wins over a later matching wet edge', () => {
  for (const direction of [eastbound, westbound]) {
    const { plane, bank, sign, forward, side } = direction;
    const y = axes[0];
    const from = { x: plane - sign * 18, y, heading: forward };
    const to = { ...from, x: plane + sign * 20 };
    const speed = 116;
    const map = terrain();
    const valid = ground(map, pilot, from, to, { speed, travelHeading: forward });
    assert.equal(canalContact(map, valid.sweep.contact).kind, 'mouth');
    assert.equal(valid.event.kind, 'launch');
    assert.ok(valid.event.time < valid.sweep.time);
    assert.equal(valid.event.pose.x, plane);
    const longCar = { ...pilot, length: 32 };
    const earlyWet = ground(map, longCar, from, to, { speed, travelHeading: forward });
    assert.ok(earlyWet.sweep.time < valid.event.time);
    assert.equal(earlyWet.event.kind, 'water');
    for (const [offset, order] of [[6, -1], [13.2, 1]]) {
      const obstacleX = plane + sign * offset;
      const blocked = terrain({ obstacles: [rect(obstacleX - .12, y - 4, .24, 8)] });
      const hit = ground(blocked, pilot, from, to, { speed, travelHeading: forward });
      assert.ok(hit.sweep.contact);
      assert.equal(Math.sign(hit.sweep.time - valid.event.time), order);
      assert.equal(canalContact(blocked, hit.sweep.contact), null);
      assert.equal(hit.event, null);
    }
    const slow = ground(map, pilot, from, to, { speed: 95.999, travelHeading: forward });
    assert.equal(slow.sweep.contact.x, bank);
    assert.deepEqual(slow.event, {
      kind: 'water', reason: 'water', source: 'mouth', time: slow.sweep.time, pose: slow.sweep.pose,
      canalId: 'canal-main', crossingId: 'crossing-1160', side,
    });
    for (const [yOffset, expected] of [[31, 'mouth'], [65, 'shore']]) {
      const hit = ground(map, pilot, { ...from, y: y + yOffset }, { ...to, y: y + yOffset }, { speed, travelHeading: forward });
      assert.equal(canalContact(map, hit.sweep.contact).kind, expected);
      assert.equal(hit.event?.kind, expected === 'mouth' ? 'water' : undefined);
    }
    const angled = ground(map, pilot, from, to, { speed, travelHeading: forward + .2 });
    assert.equal(angled.event.kind, 'water');
  }
  const dry = ground({ roads: [rect(650, 1100, 100, 100)], obstacles: [] }, pilot,
    { x: 690, y: 1160, heading: 0 }, { x: 710, y: 1160, heading: 0 }, { speed: 116, travelHeading: 0 });
  assert.equal(dry.event, null);
});

test('airborne travel crosses real water without ground checks, then tests both the full landing box and dry hull', () => {
  const y = axes[0];
  const car = vehicles['city-hatchback'];
  const map = terrain();
  const launch = crossPlane(map, eastbound, y, 116, 0, 0, car).event;
  const initial = structuredClone(launch.flight);
  let overWater = false;
  const heights = [launch.height];
  const baseline = fly(map, car, launch.flight, sample => {
    heights.push(sample.height);
    if (sample.pose.x > 750 && sample.pose.x < 790) {
      assert.equal(sample.kind, 'airborne');
      assert.equal(bodyFits(map, car, sample.pose), false);
      overWater = true;
    }
  });
  assert.ok(overWater);
  close(heights[1], heights[86]);
  close(heights[43], heights[44]);
  assert.ok(heights[43] > 15.9);
  assert.ok(heights.slice(1, 44).every((height, index) => height > heights[index]));
  assert.ok(heights.slice(45).every((height, index) => height < heights[index + 44]));
  assert.deepEqual(launch.flight, initial, 'advancing does not mutate the launch state');
  assert.equal(baseline.kind, 'landed');
  const insideButTooNarrow = terrain({ eastLandingHeight: 10 });
  const beyondBox = terrain({ eastLandingWidth: 34 });
  const insideBoxButBlocked = terrain({ obstacles: [rect(baseline.pose.x, baseline.pose.y + 2, 1, 1)] });
  for (const alternative of [insideButTooNarrow, beyondBox, insideBoxButBlocked]) {
    const attempt = crossPlane(alternative, eastbound, y, 116, 0, 0, car).event;
    assert.equal(attempt.kind, 'launch');
    const failure = fly(alternative, car, attempt.flight);
    assert.equal(failure.kind, 'water');
    assert.equal(failure.reason, 'water');
    assert.equal(failure.source, 'landing');
    assert.deepEqual(failure.pose, baseline.pose, 'an invalid finish never snaps to a safer pose');
  }
  assert.ok(bodyFits(insideButTooNarrow, car, baseline.pose));
  assert.ok(bodyFits(beyondBox, car, baseline.pose));
  assert.equal(bodyFits(insideBoxButBlocked, car, baseline.pose), false);
  assert.deepEqual(crossPlane(map, eastbound, y, 116, 0, 0, car).event.flight, initial);
});
