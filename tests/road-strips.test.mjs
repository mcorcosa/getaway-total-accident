import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compileRoadStrip, regionContains } from '../src/road-strips.mjs';
import { validateChapter, validateWorld } from '../src/schema.mjs';
import { startDrive, stepDrive } from '../src/simulation.mjs';
import { vehicles } from '../src/vehicles.mjs';
import { bodyFits, distance, makeMap, onRoad, physicsWalls, roadLine, sweepBody } from '../src/world.mjs';

const car = vehicles['city-hatchback'];
const point = (x, y) => ({ x, y });
const road = (id, x, y, width, height) => {
  const bounds = { x, y, width, height };
  return { id, bounds, roads: [bounds] };
};
const makePiece = (id, bounds, width, points) => ({
  id, activeOnly: true, bounds, roads: [],
  roadStrips: [{ id, width, centerline: points.map(([x, y]) => point(x, y)) }],
});

const diagonal = makePiece('diagonal', { x: 25, y: 25, width: 350, height: 350 }, 76,
  [[55, 55], [151.666667, 151.666667], [248.333333, 248.333333], [345, 345]]);
const west = road('west', 15, 15, 80, 80);
const east = road('east', 305, 305, 80, 80);
const decorative = road('decorative', 20, 180, 365, 40);
const diagonalWorld = { version: 1, pieces: [west, east, decorative, diagonal] };
const selected = ['west', 'east', diagonal.id];

test('a selected diagonal has a welded road and a traversable sidewalk with a physical seal at decorative pavement', () => {
  assert.equal(validateWorld(diagonalWorld), diagonalWorld);
  const map = makeMap(diagonalWorld, selected, { driveOnLand: true });
  const before = makeMap(diagonalWorld, selected.slice(0, 2), { driveOnLand: true });
  const { playerSurface } = map;
  assert.equal(onRoad(before, point(200, 200)), false);
  assert.ok(roadLine(map, point(55, 55), point(345, 345)));
  assert.equal(onRoad(map, point(168, 230)), false);
  const sidewalk = { x: 168, y: 230, heading: Math.PI / 4 };
  assert.ok(bodyFits(playerSurface, car, sidewalk));
  assert.equal(roadLine(playerSurface, point(200, 200), point(290, 200)), false);
  assert.ok(physicsWalls(map).some(wall => wall.from && Math.abs(wall.nx) > .6 && Math.abs(wall.ny) > .6));
  const spawn = { x: 183, y: 200, heading: 0 };
  const destination = { x: 345, y: 345, radius: 8 };
  const drive = startDrive({ spawn, objective: { kind: 'delivery', destination } }, map, car);
  for (let frame = 0; frame < 100 && !drive.impact; frame += 1) stepDrive(drive);
  assert.equal(drive.damage, 2);
  assert.ok(Math.abs(drive.impact.nx) > .6 && Math.abs(drive.impact.ny) > .6);
  assert.ok(bodyFits(map, car, drive.player));
  drive.groundPhysics.dispose();
});

test('strip-only schema validates identically with no selection and rejects malformed geometry and joins', async () => {
  const fixture = await readFile(new URL('../src/content/chapter1.json', import.meta.url), 'utf8');
  const base = JSON.parse(fixture);
  for (const change of [
    copy => { copy.activeOnly = false; },
    copy => { copy.roadStrips[0].width = 0; },
    copy => { copy.roadStrips[0].centerline.pop(); },
    copy => { copy.roadStrips[0].centerline[1] = copy.roadStrips[0].centerline[0]; },
    copy => { copy.bounds.width = 15; },
    copy => { copy.roadStrips.push(copy.roadStrips[0]); },
  ]) {
    const copy = structuredClone(diagonal);
    change(copy);
    assert.throws(() => validateWorld({ ...diagonalWorld, pieces: [west, east, decorative, copy] }), /world\.json\.pieces/);
  }
  const mission = { ...base.missions[0], mapPieceIds: ['west', diagonal.id],
    spawn: { x: 55, y: 55, heading: Math.PI / 4 },
    objective: { kind: 'delivery', destination: { x: 300, y: 300, radius: 10 } } };
  assert.throws(() => validateChapter({ ...base, missions: [mission] }, diagonalWorld), /both endpoints/);
  assert.deepEqual(makeMap(diagonalWorld, selected.slice(0, 2), { driveOnLand: true }),
    makeMap({ ...diagonalWorld, pieces: diagonalWorld.pieces.slice(0, 3) }, selected.slice(0, 2), { driveOnLand: true }));
});

test('adding an unselected reusable strip leaves all 25 native map, scene and physics shapes exact', async () => {
  const [chapter, world] = await Promise.all(['chapter1', 'world'].map(async name =>
    JSON.parse(await readFile(new URL(`../src/content/${name}.json`, import.meta.url), 'utf8'))));
  const staged = { ...world, pieces: [...world.pieces, diagonal] };
  for (const mission of chapter.missions) {
    const make = input => makeMap(input, mission.mapPieceIds, { driveOnLand: true });
    const before = make(world);
    const after = make(staged);
    assert.deepEqual(after, before, mission.id);
    assert.deepEqual(physicsWalls(after), physicsWalls(before), mission.id);
    assert.equal(bodyFits(after, car, mission.spawn), bodyFits(before, car, mission.spawn), mission.id);
    const objective = mission.objective.pickup ?? mission.objective.pickups?.[0] ?? mission.objective.destination;
    assert.equal(roadLine(after, mission.spawn, objective), roadLine(before, mission.spawn, objective), mission.id);
  }
});

test('the authored mirrored north shapes are drivable with clear tangents, bounded offset and reusable joins', () => {
  const arc = makePiece('sweep', { x: 78, y: 78, width: 200, height: 200 }, 76,
    [[128, 228], [128, 172.771525], [172.771525, 128], [228, 128]]);
  const strip = compileRoadStrip(arc.roadStrips[0]);
  const mirror = compileRoadStrip({ ...arc.roadStrips[0], centerline: arc.roadStrips[0].centerline.map(
    p => ({ x: 576 - p.x, y: p.y })) });
  assert.equal(strip.stations.length, mirror.stations.length);
  for (const [i, station] of strip.stations.entries()) {
    const { center, normal } = station;
    assert.ok(distance(point(576 - center.x, center.y), mirror.stations[i].center) < 1e-8);
    assert.ok(regionContains(strip.asphalt, point(center.x + 37.9 * normal.x, center.y + 37.9 * normal.y)));
    assert.equal(regionContains(strip.asphalt, point(center.x + 38.1 * normal.x, center.y + 38.1 * normal.y)), false);
  }
  const pieces = [road('avenue', 90, 211, 76, 222), road('north', 214, 90, 100, 76), arc];
  const map = makeMap({ pieces }, pieces.map(piece => piece.id));
  for (const [i, station] of strip.stations.entries()) {
    const { center, normal } = station;
    const pose = { ...center, heading: Math.atan2(-normal.x, normal.y) };
    assert.ok(bodyFits(map, car, pose), `fits station ${i} across both joins`);
    if (i) {
      const last = strip.stations[i - 1].center;
      assert.equal(sweepBody(map, car, { ...last, heading: pose.heading }, pose).time, 1);
    }
  }
});
