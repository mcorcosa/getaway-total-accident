import test from 'node:test';
import assert from 'node:assert/strict';
import { loadContent } from '../src/content-loader.mjs';
import { fixtureChapter, fixtureWorld } from '../src/fixture.mjs';
import { createGame } from '../src/game-state.mjs';
import { SAVE_KEY, newProgress, progressStore } from '../src/save.mjs';
import { validateChapter, validateChapterOneProgression, validateWorld } from '../src/schema.mjs';
import { NEUTRAL_INPUT, STEP, startDrive, stepDrive } from '../src/simulation.mjs';
import { chooseVehicle, eligibleVehicles, STARTER_VEHICLE_ID, vehicles } from '../src/vehicles.mjs';
import { bodyFits, distance, inside, makeMap, onRoad, roadLine, sweepBody, sweepsProp } from '../src/world.mjs';

const fixture = { chapter: fixtureChapter, world: fixtureWorld };
const [first, second, third] = fixtureChapter.missions;
const vehicle = vehicles[STARTER_VEHICLE_ID];
const map = makeMap(fixtureWorld, first.mapPieceIds);
const brake = { ...NEUTRAL_INPUT, brake: true };
const left = { ...NEUTRAL_INPUT, left: true };

test('prop IDs and kinds validate globally, and the rotated mailbox footprint changes contact', () => {
  const bounds = { x: 0, y: 0, width: 160, height: 95 };
  const mailbox = { id: 'east-box', kind: 'mailbox', x: 60, y: 50 };
  const piece = { id: 'active', bounds, roads: [bounds], props: [mailbox] };
  const world = { version: 1, pieces: [piece] };
  assert.equal(validateWorld(world), world);
  assert.throws(() => validateWorld({ ...world, pieces: [piece, { ...piece, id: 'nearby' }] }), /duplicate ID/);
  for (const bad of [{ ...mailbox, id: 'EAST_BOX' }, { ...mailbox, kind: 'sign' }, { ...mailbox, heading: NaN }]) {
    assert.throws(() => validateWorld({ ...world, pieces: [{ ...piece, props: [bad] }] }), /props\[0\]/);
  }
  const car = { length: 12, width: 6 };
  const from = { x: 30, y: 45.3, heading: 0 };
  const to = { x: 85, y: 45.3, heading: 0 };
  const grazing = { ...mailbox, y: 50.6 };
  assert.equal(sweepsProp(car, from, to, grazing), false);
  assert.equal(sweepsProp(car, from, to, { ...grazing, heading: Math.PI / 2 }), true);
  assert.equal(sweepsProp(car, from, from, mailbox), false);
});

test('light roadside props move with little loss of speed while a solid tree removes a pip', () => {
  const bounds = { x: 0, y: 0, width: 520, height: 100 };
  const tree = { id: 'tree-a', kind: 'tree', x: 310, y: 45 };
  const soft = ['mailbox', 'bush', 'trash-can'].map((kind, i) => ({ id: kind, kind, x: 93 + i * 55, y: [50, 40, 45][i] }));
  const piece = { id: 'main', bounds, roads: [bounds] };
  const segment = { ...first, spawn: { x: 25, y: 45, heading: 0 },
    objective: { kind: 'delivery', destination: { x: 490, y: 45, radius: 8 } } };
  for (const prop of [...soft, tree]) {
    const world = { pieces: [piece, { ...piece, id: 'props', props: [prop] }] };
    const baseline = makeMap(world, ['main']);
    const active = makeMap(world, ['main', 'props']);
    const unimpeded = startDrive(segment, baseline, vehicle);
    const drive = startDrive(segment, active, vehicle);
    assert.deepEqual(baseline.scenery.props, [prop]);
    assert.equal(roadLine(active, segment.spawn, segment.objective.destination), true);
    for (let i = 0; i < 240 && !drive.propHits.has(prop.id); i += 1) {
      stepDrive(unimpeded);
      stepDrive(drive);
      if (prop.kind === 'tree') continue;
      assert.ok(Math.abs(drive.player.speed - unimpeded.player.speed) < 7);
      assert.equal(drive.damage, vehicle.maxDamage);
    }
    const firstHit = drive.propHits.get(prop.id);
    assert.ok(firstHit, prop.id);
    assert.equal(unimpeded.propHits.size, 0);
    for (let i = 0; i < 20; i += 1) stepDrive(drive);
    assert.equal(drive.propHits.get(prop.id), firstHit);
    assert.equal(drive.damage, vehicle.maxDamage - Number(prop.kind === 'tree'));
    if (prop.kind !== 'tree') assert.ok(drive.propPoses.get(prop.id).x > prop.x + 1);
    assert.equal(startDrive(segment, active, vehicle).propHits.size, 0);
  }
});

test('neighboring pavement adds scenery and closure markings without adding a patrol or driving route', () => {
  const piece = (id, road, navNodes = [], navLinks = []) => ({ id, bounds: road, roads: [road], navNodes, navLinks });
  const approach = piece('approach', { x: 40, y: 0, width: 40, height: 102 }, [{ id: 'start', x: 60, y: 15 }]);
  const extension = piece('extension', { x: 40, y: 90, width: 40, height: 100 }, [{ id: 'finish', x: 60, y: 170 }],
    [['start', 'finish']]);
  const cross = piece('cross', { x: 0, y: 80, width: 160, height: 30 }, [{ id: 'side', x: 135, y: 95 }],
    [['start', 'side']]);
  const inactiveObstacles = [
    { x: 50, y: 102, width: 10, height: 7 },
    { x: 135, y: 102, width: 10, height: 7 },
  ];
  cross.obstacles = inactiveObstacles;
  const exit = piece('exit', { x: 65, y: 80, width: 95, height: 15 });
  const remote = piece('remote', { x: 0, y: 900, width: 160, height: 30 });
  const streetMap = { pieces: [approach, extension, cross, exit, remote] };
  const selected = makeMap(streetMap, ['approach', 'extension', 'exit']);
  assert.deepEqual(selected.pieces, [approach, extension, exit]);
  assert.deepEqual(selected.scenery.surroundings, cross.roads);
  assert.deepEqual(selected.scenery.roads, [...approach.roads, ...extension.roads, ...cross.roads, ...exit.roads]);
  assert.deepEqual(selected.scenery.obstacles, [inactiveObstacles[1]]);
  assert.deepEqual(selected.obstacles, []);
  assert.deepEqual(selected.nodes.map(node => node.id), ['start', 'finish']);
  assert.deepEqual([...selected.neighbors.get('start')], ['finish']);

  const intersection = { x: 60, y: 100 };
  const closed = { x: 135, y: 100 };
  assert.equal(roadLine(selected, approach.navNodes[0], extension.navNodes[0]), true);
  assert.equal(onRoad(selected, closed), false);
  assert.equal(roadLine(selected, intersection, closed), false);
  assert.equal(roadLine(selected, { x: 60, y: 88 }, { x: 135, y: 88 }), true);
  assert.deepEqual(selected.scenery.closures, [
    { x: 28, y: 80, width: 12, height: 30, axis: 'x' },
    { x: 80, y: 95, width: 12, height: 15, axis: 'x' },
  ]);
  for (const closure of selected.scenery.closures) {
    const center = { x: closure.x + closure.width / 2, y: closure.y + closure.height / 2 };
    assert.ok(inside(cross.roads[0], center));
    assert.equal(onRoad(selected, center), false);
  }
  const opened = makeMap(streetMap, ['approach', 'extension', 'cross', 'exit']);
  assert.equal(roadLine(opened, intersection, closed), true);
  assert.deepEqual(opened.scenery.closures, []);
  assert.ok(opened.neighbors.get('start').has('side'));
});

function memoryStorage() {
  const records = new Map();
  return {
    getItem: key => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
    records,
  };
}

function makeGame(storage = memoryStorage(), content = fixture, settings = {}) {
  const store = progressStore(content.chapter, {
    getStorage: () => storage,
    ...settings,
  });
  return createGame(content, store);
}

function driveUntilResult(game, input = NEUTRAL_INPUT) {
  for (let i = 0; i < 900 && game.state.phase === 'driving'; i += 1) game.tick(input);
}

function startMission(game, id = first.id) {
  assert.equal(game.dispatch('open', id), true);
  assert.equal(game.state.phase, 'briefing');
  assert.equal(game.dispatch('start'), true);
}

function chapterOneWithDefault(defaultVehicleId) {
  return {
    ...fixture,
    chapter: {
      ...fixtureChapter,
      id: 'chapter-1',
      missions: fixtureChapter.missions.map((mission, index) => ({
        ...mission, id: `C1-0${index + 1}`, defaultVehicleId,
      })),
    },
  };
}

function clearedSave(mission, overrides = {}) {
  return {
    ...newProgress(),
    bank: 350,
    cleared: [mission.id],
    pending: {
      missionId: mission.id, vehicleId: STARTER_VEHICLE_ID, haul: mission.payout, damage: 4, firstClear: true,
    },
    ...overrides,
  };
}

test('normal mode requires authored JSON and fixture mode is explicit', async () => {
  const loaded = await loadContent({ fixture: true, fetcher: () => assert.fail('fixture requested authored files') });
  assert.deepEqual(loaded.chapter, fixtureChapter);
  assert.equal(loaded.fixture, true);
  await assert.rejects(loadContent({ fetcher: () => new Response(null, { status: 404 }) }),
    /src\/content\/world\.json.*404/);
  await assert.rejects(loadContent({ fetcher: () => new Response('{ invalid') }),
    /src\/content\/world\.json contains invalid JSON/);
  await assert.rejects(loadContent({
    fetcher: url => Response.json(url.pathname.endsWith('world.json') ? fixtureWorld : fixtureChapter),
  }), /requires exactly 21 missions/);
});

test('schema validates IDs, selected road pieces, targets, payouts, and patrol spawn gaps', () => {
  assert.equal(validateWorld(fixtureWorld), fixtureWorld);
  assert.equal(validateChapter(fixtureChapter, fixtureWorld), fixtureChapter);
  assert.throws(() => validateChapterOneProgression(fixtureChapter, fixtureWorld), /21 missions/);
  const cases = [
    [chapter => { chapter.missions[1].id = first.id; }, /duplicate ID/],
    [chapter => { chapter.missions[0].mapPieceIds = ['missing']; }, /unknown piece/],
    [chapter => { chapter.missions[0].defaultVehicleId = 'missing'; }, /unknown vehicle/],
    [chapter => { chapter.missions[0].objective.destination.y = 210; }, /target center on drivable road/],
    [chapter => { chapter.missions[0].bonus.payout = 0; }, /whole number of at least 1/],
    [chapter => { chapter.missions[2].patrol.startGap = 300; }, /continuous drivable road behind/],
    [chapter => { chapter.missions[0].bonus.spawn.x = -100; }, /spawn on drivable road/],
  ];
  for (const [change, error] of cases) {
    const chapter = structuredClone(fixtureChapter);
    change(chapter);
    assert.throws(() => validateChapter(chapter, fixtureWorld), error);
  }
});

test('road union admits cross-piece navigation links and obstacles subtract exact drivable area', () => {
  const world = {
    version: 1,
    pieces: [
      {
        id: 'a', bounds: { x: -10, y: -10, width: 50, height: 40 },
        roads: [{ x: 0, y: 0, width: 50, height: 20 }],
        navNodes: [{ id: 'a-end', x: 15, y: 10 }],
        navLinks: [['a-end', 'b-start']],
      },
      {
        id: 'b', bounds: { x: 40, y: -10, width: 60, height: 40 },
        roads: [{ x: 50, y: 0, width: 50, height: 20 }],
        navNodes: [{ id: 'b-start', x: 80, y: 10 }],
      },
    ],
  };
  assert.equal(validateWorld(world), world);
  let shared = makeMap(world, ['a', 'b']);
  assert.equal(roadLine(shared, shared.nodes[0], shared.nodes[1]), true);
  assert.deepEqual([...shared.neighbors.get('b-start')], ['a-end']);
  world.pieces[1].obstacles = [{ x: 59.99, y: 8, width: .02, height: 4 }];
  shared = makeMap(world, ['a', 'b']);
  assert.equal(onRoad(shared, { x: 60, y: 10 }), false);
  assert.equal(roadLine(shared, shared.nodes[0], shared.nodes[1]), false);
  assert.throws(() => validateWorld(world), /leaves drivable road/);
});

test('a segment can only finish after the package, even when a marker is narrower than one step', () => {
  const segment = structuredClone(first);
  segment.objective = {
    kind: 'pickup-delivery',
    pickup: { x: 190.23, y: 82, radius: .03 },
    destination: { x: 150, y: 82, radius: 5 },
  };
  const drive = startDrive(segment, map, vehicle);
  while (drive.player.x < 170) stepDrive(drive);
  assert.equal(drive.outcome, null);
  assert.equal(drive.pickedUp, false);
  while (drive.player.x < 210) stepDrive(drive);
  assert.equal(drive.pickedUp, true);
  assert.equal(drive.outcome, null);
  const ordered = startDrive({
    ...segment,
    objective: { ...segment.objective, destination: { x: 210, y: 82, radius: 5 } },
  }, map, vehicle);
  for (let i = 0; i < 180 && !ordered.outcome; i += 1) stepDrive(ordered);
  assert.equal(ordered.outcome?.kind, 'success');
});

function movingDrive(segment, map, car, speed = car.speed) {
  const { spawn } = segment;
  return startDrive(segment, map, car, car.maxDamage, {
    player: { ...spawn, travelHeading: spawn.heading, speed },
  });
}

test('steering, grip and braking affect motion, while one continuous wall contact costs one pip', () => {
  const drive = startDrive(second, map, vehicle);
  for (let i = 0; i < 32; i += 1) stepDrive(drive);
  const speed = drive.player.speed;
  for (let i = 0; i < 13; i += 1) stepDrive(drive, left);
  assert.ok(drive.player.heading < 0);
  assert.ok(drive.player.travelHeading > drive.player.heading);
  assert.ok(drive.skidMarks.length > 0);
  for (let i = 0; i < 18; i += 1) stepDrive(drive, brake);
  assert.ok(drive.player.speed < speed);

  const wallRun = startDrive({ ...first, spawn: { x: 700, y: 82, heading: 0 } }, map, vehicle);
  for (let i = 0; i < 180; i += 1) stepDrive(wallRun);
  assert.equal(wallRun.damage, vehicle.maxDamage - 1);
  assert.equal(wallRun.outcome, null);
  assert.ok(onRoad(map, wallRun.player));
  const fragile = startDrive(wallRun.segment, map, vehicle, 1);
  for (let i = 0; i < 180 && !fragile.outcome; i += 1) stepDrive(fragile);
  assert.deepEqual(fragile.outcome, { kind: 'failure', reason: 'wrecked' });
});

test('a small touch pull stays gentle while full lock leaves paired rear marks and recovers after release', () => {
  const hatchback = vehicles['city-hatchback'];
  const arena = { roads: [{ x: 0, y: 0, width: 1000, height: 1000 }], obstacles: [] };
  const segment = {
    spawn: { x: 500, y: 500, heading: 0 },
    objective: { kind: 'delivery', destination: { x: 50, y: 50, radius: 1 } },
  };
  const cruise = () => {
    const drive = startDrive(segment, arena, hatchback);
    for (let i = 0; i < 45; i += 1) stepDrive(drive);
    assert.equal(drive.player.speed, hatchback.speed);
    return drive;
  };
  const slip = ({ player }) => Math.abs(player.heading - player.travelHeading);
  const gentle = cruise();
  for (let i = 0; i < 12; i += 1) stepDrive(gentle, { steering: .166, touchSteering: true });
  assert.ok(gentle.player.heading > .07 && gentle.player.heading < .085);
  assert.ok(slip(gentle) < .04);
  assert.equal(gentle.skidMarks.length, 0);

  const hard = cruise();
  for (let i = 0; i < 11; i += 1) stepDrive(hard, { steering: 1, touchSteering: true });
  const { heading } = hard.player;
  assert.ok(slip(hard) > .25 && slip(hard) < .34);
  for (let i = 0; i < 6; i += 1) stepDrive(hard);
  assert.equal(hard.player.heading, heading, 'releasing steering must stop all new body yaw');
  assert.ok(slip(hard) > .10 && slip(hard) < .17, 'the path should retain brief, bounded momentum');
  const [{ tracks }] = hard.skidMarks;
  const [leftTire, rightTire] = tracks;
  assert.ok(Math.abs(Math.hypot(leftTire.start.x - rightTire.start.x,
    leftTire.start.y - rightTire.start.y) - hatchback.width * .68) < 1e-8);
  assert.ok(tracks.every(({ start, end }) => roadLine(arena, start, end)));
  for (let i = 0; i < 15; i += 1) stepDrive(hard);
  assert.equal(hard.player.heading, heading);
  assert.ok(slip(hard) < .025, 'grip should recover promptly after release');
  assert.equal(hard.player.speed, hatchback.speed);
});

test('a glancing scrape retains forward speed while a broadside head-on impact sends sparks away from the wall', () => {
  const car = vehicles['city-hatchback'];
  const lane = { roads: [{ x: 0, y: 0, width: 500, height: 220 }], obstacles: [] };
  const approach = (spawn, hard) => {
    const drive = movingDrive({ spawn, objective: { kind: 'delivery', destination: { x: 50, y: 50, radius: 1 } } }, lane, car);
    for (let i = 0; i < 90 && (hard ? !drive.impact : drive.clearOfWall > 0); i++) stepDrive(drive);
    return drive;
  };
  const scrape = approach({ x: 200, y: 195, heading: Math.PI / 9 }, false);
  assert.equal(scrape.clearOfWall, 0);
  const scrapeX = scrape.player.x;
  assert.equal(scrape.damage, car.maxDamage);
  assert.ok(scrape.player.speed > 80 && scrape.impact === null);
  for (let i = 0; i < 24; i++) stepDrive(scrape);
  assert.ok(scrape.player.x > scrapeX + 30 && onRoad(lane, scrape.player));
  assert.equal(scrape.damage, car.maxDamage);

  const headOn = { x: 467, y: 90, heading: 0 };
  const hit = approach(headOn, true);
  assert.equal(hit.damage, car.maxDamage - 1);
  assert.ok(hit.player.speed < 25 && onRoad(lane, hit.player));
  assert.deepEqual(hit.impact, approach(headOn, true).impact);
  assert.equal(hit.impact.x, 500);
  assert.ok(hit.impact.nx < -.99 && hit.impact.force > 100);
  assert.equal(hit.impact.sparks.length, 6);
  assert.ok(hit.impact.sparks.every(({ vx }) => vx < 0));
  for (let i = 0; i < 60; i++) stepDrive(hit);
  assert.equal(hit.impact, null);
  assert.equal(hit.damage, car.maxDamage - 1, 'continued contact must not retrigger damage');
});

test('body sweeps cross joined roads and catch a thin island, a diagonal curb, and a rotation between clear endpoints', () => {
  const car = vehicles['city-hatchback'];
  const seam = {
    roads: [{ x: 0, y: 0, width: 90, height: 18 }, { x: 90, y: 0, width: 90, height: 18 }],
    obstacles: [],
  };
  const from = { x: 45, y: 9, heading: -.07 };
  const to = { x: 135, y: 9, heading: .07 };
  assert.deepEqual(sweepBody(seam, car, from, to), { pose: to, time: 1 });

  const island = { roads: [{ x: 0, y: 0, width: 200, height: 100 }], obstacles: [{ x: 80, y: 49.95, width: .08, height: .10 }] };
  const left = { x: 30, y: 50, heading: 0 };
  const right = { x: 130, y: 50, heading: 0 };
  const hit = sweepBody(island, car, left, right);
  assert.ok(hit.time > .38 && hit.time < .40);
  assert.deepEqual(hit.contact, { x: 80, y: 50, nx: -1, ny: 0, fullFace: false });
  assert.ok(bodyFits(island, car, hit.pose));
  const islandInBody = { x: 75, y: 50, heading: Math.PI / 6 };
  assert.ok(onRoad(island, islandInBody), 'the car center alone misses the island');
  assert.equal(bodyFits(island, car, islandInBody), false);

  const preTurn = { x: 70, y: 50, heading: -.8 };
  const postTurn = { ...preTurn, heading: .8 };
  assert.ok(bodyFits(island, car, preTurn) && bodyFits(island, car, postTurn));
  const turn = sweepBody(island, car, preTurn, postTurn);
  assert.ok(turn.contact && turn.time > 0 && turn.time < .5);
  assert.ok(bodyFits(island, car, turn.pose));

  const bend = {
    roads: [{ x: 0, y: 0, width: 100, height: 35 }, { x: 65, y: 0, width: 35, height: 100 }],
    obstacles: [],
  };
  const beforeBend = { x: 30, y: 16, heading: 0 };
  const afterBend = { x: 83, y: 75, heading: Math.PI / 2 };
  assert.ok(bodyFits(bend, car, beforeBend) && bodyFits(bend, car, afterBend));
  const corner = sweepBody(bend, car, beforeBend, afterBend);
  assert.ok(corner.contact && corner.time < .4);
  assert.ok(bodyFits(bend, car, corner.pose));
});

test('a square impact stays nearly square and held brake can turn away in either direction', () => {
  const car = vehicles['city-hatchback'];
  const lane = { roads: [{ x: 0, y: 0, width: 500, height: 220 }], obstacles: [] };
  const segment = { spawn: { x: 467, y: 110, heading: 0 },
    objective: { kind: 'delivery', destination: { x: 50, y: 50, radius: 1 } } };
  for (const steering of [-1, 1]) {
    const drive = movingDrive(segment, lane, car);
    for (let i = 0; i < 40 && !drive.impact; i++) stepDrive(drive);
    assert.equal(drive.damage, 2);
    assert.ok(Math.abs(drive.player.heading) < .02);
    assert.ok(Math.abs(drive.impact.x - 500) < .01);
    for (let i = 0; i < 110 && Math.abs(drive.player.heading) < Math.PI / 2; i++) stepDrive(drive, { brake: true, steering });
    assert.ok(steering * drive.player.heading > 1.5);
    const y = drive.player.y;
    for (let i = 0; i < 36; i++) {
      stepDrive(drive);
      assert.ok(bodyFits(lane, car, drive.player));
    }
    assert.ok(steering * (drive.player.y - y) > 20);
    assert.equal(drive.damage, 2);
  }
});

test('mirrored nose-corner impacts turn away in opposite directions and retain one pip loss', () => {
  const car = vehicles['city-hatchback'];
  const lane = { roads: [{ x: 0, y: 0, width: 500, height: 220 }], obstacles: [] };
  for (const side of [-1, 1]) {
    const heading = .22 * side;
    const drive = movingDrive({ spawn: { x: 467, y: 110, heading },
      objective: { kind: 'delivery', destination: { x: 50, y: 50, radius: 1 } } }, lane, car);
    for (let i = 0; i < 40 && !drive.impact; i++) stepDrive(drive);
    assert.equal(drive.damage, 2);
    assert.equal(drive.impact.x, 500);
    assert.ok(drive.impact.sparks.every(spark => spark.vx < 0));
    const collisionYaw = drive.groundPhysics.snapshot().player.motion.angular;
    assert.ok(side * collisionYaw < -.15);
    for (let i = 0; i < 30; i++) stepDrive(drive, brake);
    const settled = drive.player.heading;
    for (let i = 0; i < 12; i++) stepDrive(drive, brake);
    assert.ok(Math.abs(drive.player.heading - settled) < .005);
    assert.equal(drive.damage, 2);
  }
});

test('a thin offset post has a real nose contact and turns the car', () => {
  const car = vehicles['city-hatchback'];
  const arena = { roads: [{ x: 0, y: 0, width: 500, height: 220 }],
    obstacles: [{ x: 480, y: 105, width: 1, height: 1 }] };
  const drive = movingDrive({ spawn: { x: 446, y: 110, heading: 0 },
    objective: { kind: 'delivery', destination: { x: 50, y: 50, radius: 1 } } }, arena, car);
  for (let i = 0; i < 40 && !drive.impact; i++) stepDrive(drive);
  assert.equal(drive.damage, 2);
  assert.ok(Math.abs(drive.impact.x - 480) < .05);
  assert.ok(Math.abs(drive.impact.y - 105.5) < 1);
  assert.ok(Math.abs(drive.groundPhysics.snapshot().player.motion.angular) > .15);
});

test('steering alone pulls away from a square or mirrored corner hit at moderate and full input', () => {
  const car = vehicles['city-hatchback'];
  const lane = { roads: [{ x: 0, y: 0, width: 166, height: 1400 }], obstacles: [] };
  for (const heading of [0, -.22, .22]) {
    for (const steering of [-1, -.41, -.30, .30, .41, 1]) {
      const drive = movingDrive({
        spawn: { x: 140, y: 700, heading },
        objective: { kind: 'delivery', destination: { x: 60, y: 70, radius: 1 } },
      }, lane, car);
      for (let i = 0; i < 16 && !drive.impact; i += 1) stepDrive(drive);
      assert.equal(drive.damage, 2);
      const curbX = drive.player.x;
      const input = { ...NEUTRAL_INPUT, steering, touchSteering: true };
      let escaped = false;
      for (let i = 0; i < 216; i += 1) {
        stepDrive(drive, input);
        assert.ok(bodyFits(lane, car, drive.player));
        if (curbX - drive.player.x >= 8 && drive.player.speed >= 35) {
          escaped = true;
          break;
        }
      }
      assert.ok(escaped, `heading ${heading}, steering ${steering}: stayed at curb after 3.6s`);
      assert.equal(drive.damage, 2, 'one pip for the original contact');
    }
  }
});

test('a barely overlapping spawn recovers the same legal body without moving its patrol or charging damage', () => {
  const car = vehicles['city-hatchback'];
  const lane = { roads: [{ x: 0, y: 0, width: 500, height: 220 }], obstacles: [] };
  const spawn = { x: 490, y: 110, heading: 0 };
  const segment = {
    spawn, objective: { kind: 'delivery', destination: { x: 50, y: 50, radius: 1 } },
    patrol: { startGap: 80, speed: 45, captureRadius: 18, captureSeconds: .8 },
  };
  const recovered = startDrive(segment, lane, car, 2);
  assert.equal(bodyFits(lane, car, spawn), false);
  assert.ok(bodyFits(lane, car, recovered.player));
  assert.deepEqual(recovered.player, startDrive(segment, lane, car, 2).player);
  assert.ok(Math.hypot(recovered.player.x - spawn.x, recovered.player.y - spawn.y) < 1);
  assert.deepEqual(recovered.patrol, { x: 410, y: 110, heading: 0 });
  assert.equal(recovered.damage, 2);
  assert.equal(recovered.impact, null);
});

test('a brief brake tap feathers speed while a held brake keeps the car stopped', () => {
  function atCruisingSpeed() {
    const drive = startDrive(first, map, vehicle);
    for (let step = 0; step < 60; step += 1) stepDrive(drive);
    assert.equal(drive.player.speed, 120);
    return drive;
  }

  const tap = atCruisingSpeed();
  for (let step = 0; step < 6; step += 1) stepDrive(tap, brake, STEP);
  assert.ok(Math.abs(tap.player.speed - 98) < .001);
  stepDrive(tap, NEUTRAL_INPUT, STEP);
  assert.ok(Math.abs(tap.player.speed - (98 + vehicle.acceleration * STEP)) < .001);

  const hold = atCruisingSpeed();
  const brakeStart = hold.player.x;
  for (let step = 0; step < 32; step += 1) stepDrive(hold, brake, STEP);
  assert.ok(Math.abs(hold.player.speed - 8 / 3) < .001);
  stepDrive(hold, brake, STEP);
  assert.equal(hold.player.speed, 0);
  assert.ok(Math.abs(hold.player.x - brakeStart - 31.733333333) < .003);
  const stopped = { ...hold.player };
  for (let frame = 0; frame < 180; frame += 1) stepDrive(hold, brake, STEP);
  assert.deepEqual(hold.player, stopped, 'holding the brake after stopping keeps the car stationary');
  stepDrive(hold, NEUTRAL_INPUT, STEP);
  assert.ok(Math.abs(hold.player.speed - vehicle.acceleration * STEP) < .001);
  assert.ok(hold.player.x > stopped.x);
});

test('holding the brake from rest permits steering at a fixed position until release', () => {
  const drive = startDrive(first, map, vehicle);
  const parked = { ...drive.player };
  for (let frame = 0; frame < 180; frame += 1) stepDrive(drive, brake, STEP);
  assert.ok(distance(drive.player, parked) < .001 && drive.player.speed === 0);
  const input = { ...brake, steering: .5, touchSteering: true };
  for (let frame = 0; frame < 10; frame += 1) stepDrive(drive, input, STEP);
  assert.ok(drive.player.heading > parked.heading);
  assert.ok(distance(drive.player, parked) < .001 && drive.player.speed === 0);
  stepDrive(drive, NEUTRAL_INPUT, STEP);
  assert.ok(Math.abs(drive.player.speed - vehicle.acceleration * STEP) < .001);
  assert.ok(drive.player.x > parked.x);
});

test('partial steering produces a proportional turn and a gentler speed cap', () => {
  const halfSteerSpeed = vehicle.speed * .835;
  function advance(input) {
    const drive = movingDrive(first, map, vehicle, halfSteerSpeed);
    stepDrive(drive, { ...NEUTRAL_INPUT, ...input }, STEP);
    return { turn: drive.player.heading - first.spawn.heading, speed: drive.player.speed };
  }

  const full = advance({ right: true });
  const light = advance({ right: true, steering: .08 });
  const half = advance({ right: true, steering: .5 });
  const halfLeft = advance({ left: true, steering: -.5 });
  assert.ok(full.turn > 0);
  assert.ok(Math.abs(light.turn / full.turn - .08) < .001);
  assert.ok(Math.abs(half.turn / full.turn - .5) < .001);
  assert.ok(Math.abs(halfLeft.turn + half.turn) < .001);
  assert.ok(full.speed < half.speed && half.speed < light.speed);
  assert.ok(Math.abs(half.speed - halfSteerSpeed) < .001);
  assert.equal(halfLeft.speed, half.speed);

  const straight = advance({});
  assert.deepEqual(advance({ left: true, right: true }), straight);
  assert.deepEqual(advance({ right: true, steering: 0 }), straight);
  assert.deepEqual(advance({ steering: 1 }), full);
  assert.deepEqual(advance({ steering: 4 }), full);
  assert.deepEqual(advance({ steering: -4 }), advance({ left: true }));
  for (const invalid of [NaN, Infinity, -Infinity, '0.5', null]) {
    assert.deepEqual(advance({ steering: invalid }), straight);
    assert.deepEqual(advance({ steering: invalid, right: true }), full);
  }
});

test('touch steering keeps full turning authority at low speed and eases yaw at cruise', () => {
  function turnFrom(speed, input) {
    const drive = movingDrive(first, map, vehicle, speed);
    stepDrive(drive, { ...NEUTRAL_INPUT, ...input }, STEP);
    return drive.player;
  }

  const full = { steering: 1 };
  const touch = { ...full, touchSteering: true };
  const cruiseDigital = turnFrom(vehicle.speed, { right: true });
  assert.deepEqual(turnFrom(vehicle.speed, full), cruiseDigital);
  const cruiseTouch = turnFrom(vehicle.speed, touch);
  const neutralHeading = first.spawn.heading;
  assert.ok(Math.abs((cruiseTouch.heading - neutralHeading) / (cruiseDigital.heading - neutralHeading) - .8) < .001);
  assert.ok(Math.abs(cruiseTouch.speed - cruiseDigital.speed) < .001);
  for (const speed of [0, vehicle.speed * .30]) {
    assert.deepEqual(turnFrom(speed, touch), turnFrom(speed, full));
  }
  const mid = vehicle.speed * .675;
  const middleTouch = turnFrom(mid, touch);
  const middleDigital = turnFrom(mid, full);
  assert.ok(Math.abs((middleTouch.heading - neutralHeading) / (middleDigital.heading - neutralHeading) - .90) < .001);
});

test('patrol starts behind the car, follows drivable corners, and needs sustained proximity to capture', () => {
  const segment = {
    ...third, spawn: { x: 444, y: 310, heading: -Math.PI / 2 },
    patrol: { ...third.patrol, startGap: 60 },
  };
  const ordinary = startDrive(segment, map, vehicle);
  assert.ok(Math.abs(ordinary.patrol.x - 444) < .0001);
  assert.equal(ordinary.patrol.y, 370);
  const drive = startDrive(segment, map, vehicle, vehicle.maxDamage, {
    player: { ...segment.spawn, travelHeading: segment.spawn.heading, speed: 0 },
    physics: { actors: [{ id: 'police', pose: { x: 180, y: 82, heading: 0 } }] },
  });
  assert.equal(roadLine(map, drive.patrol, drive.player), false);
  let rounded = false;
  for (let i = 0; i < 600 && !drive.outcome; i += 1) {
    stepDrive(drive, brake);
    assert.ok(onRoad(map, drive.patrol));
    if (drive.patrol.y > 140) rounded = true;
  }
  assert.equal(rounded, true);
  assert.deepEqual(drive.outcome, { kind: 'failure', reason: 'busted' });
  assert.ok(drive.capture >= third.patrol.captureSeconds);
});

test('tier and category filter owned alternatives while a theft locks its authored car', () => {
  const owned = [STARTER_VEHICLE_ID, 'street-coupe', 'city-hatchback'];
  assert.deepEqual(eligibleVehicles(first, owned), [STARTER_VEHICLE_ID, 'street-coupe']);
  assert.deepEqual(eligibleVehicles({ ...first, minTier: 2 }, owned), ['street-coupe']);
  assert.equal(chooseVehicle({ ...first, defaultVehicleId: 'street-coupe' }, owned), 'street-coupe');
  assert.equal(chooseVehicle({ ...first, allowVehicleSelection: false }, ['city-hatchback']), null);
  assert.deepEqual(eligibleVehicles({ ...first, stolenVehicleId: 'city-hatchback' }, [STARTER_VEHICLE_ID]), ['city-hatchback']);
});

test('main clear and pending haul persist before banking, bank once after a reload, and replays pay', () => {
  const storage = memoryStorage();
  let game = makeGame(storage);
  assert.equal(game.dispatch('open', second.id), false);
  startMission(game);
  driveUntilResult(game);
  assert.equal(game.state.phase, 'success');
  assert.deepEqual(game.state.progress.cleared, [first.id]);
  assert.equal(game.state.progress.bank, 0);
  assert.equal(game.state.progress.pending.haul, 100);
  game = makeGame(storage);
  assert.equal(game.state.phase, 'success');
  assert.equal(game.state.run.haul, 100);
  assert.equal(game.state.run.firstClear, true);
  assert.equal(game.dispatch('bank'), true);
  assert.equal(game.dispatch('bank'), false);
  assert.equal(game.state.progress.bank, 100);
  assert.equal(game.state.progress.pending, null);
  game = makeGame(storage);
  assert.equal(game.state.phase, 'home');
  assert.equal(game.state.progress.bank, 100);
  startMission(game);
  driveUntilResult(game);
  assert.equal(makeGame(storage).state.run.firstClear, false);
  game.dispatch('bank');
  assert.equal(makeGame(storage).state.progress.bank, 200);
  assert.deepEqual(game.state.progress.cleared, [first.id]);
  assert.equal(game.dispatch('open', second.id), true);
});

test('bonus briefing cancellation preserves the reward and bonus auto-banks once with carryover', () => {
  const storage = memoryStorage();
  const game = makeGame(storage);
  startMission(game);
  game.state.run.drive.damage = 2;
  driveUntilResult(game);
  const main = game.state.run;
  assert.equal(game.dispatch('bonus'), true);
  assert.equal(game.state.phase, 'bonus-briefing');
  assert.equal(game.dispatch('cancel-bonus'), true);
  assert.equal(game.state.phase, 'success');
  assert.equal(game.state.run, main);
  assert.equal(game.state.run.haul, first.payout);
  assert.equal(game.state.run.damage, 2);
  assert.equal(makeGame(storage).state.phase, 'success');
  game.dispatch('bonus');
  game.dispatch('start');
  assert.equal(game.state.run.vehicleId, STARTER_VEHICLE_ID);
  assert.equal(game.state.run.drive.damage, 2);
  assert.equal(game.state.run.haul, 100);
  assert.equal(makeGame(storage).state.phase, 'home');
  driveUntilResult(game);
  assert.equal(game.state.phase, 'home');
  assert.equal(game.state.progress.bank, 175);
  assert.equal(makeGame(storage).state.progress.bank, 175);
  assert.equal(game.dispatch('bonus'), false);
});

test('failed bonus loses only its stake and replay starts the main with full condition', () => {
  const content = structuredClone(fixture);
  const mission = content.chapter.missions[0];
  mission.bonus.spawn = { x: 700, y: 82, heading: 0 };
  const storage = memoryStorage();
  storage.setItem(SAVE_KEY, JSON.stringify({ ...newProgress(), bank: 50 }));
  const game = makeGame(storage, content);
  startMission(game);
  game.state.run.drive.damage = 1;
  driveUntilResult(game);
  game.dispatch('bonus');
  game.dispatch('start');
  driveUntilResult(game);
  assert.equal(game.state.phase, 'failure');
  assert.deepEqual(game.state.failure, { reason: 'wrecked', lost: 100, bonus: true });
  assert.equal(game.state.run.haul, 0);
  assert.equal(makeGame(storage, content).state.progress.bank, 50);
  assert.deepEqual(makeGame(storage, content).state.progress.cleared, [mission.id]);
  assert.equal(game.dispatch('replay'), true);
  assert.equal(game.state.phase, 'briefing');
  assert.equal(game.dispatch('start'), true);
  assert.equal(game.state.run.drive.damage, 4);
  assert.equal(game.state.run.bonus, false);
});

test('pause leaves all simulation state frozen and resumes the same attempt', () => {
  const game = makeGame();
  startMission(game);
  for (let i = 0; i < 30; i += 1) game.tick(NEUTRAL_INPUT);
  assert.equal(game.dispatch('pause'), true);
  const capture = ({ groundPhysics, ...drive }) => structuredClone({ ...drive, physics: groundPhysics.snapshot() });
  const snapshot = capture(game.state.run.drive);
  for (let i = 0; i < 180; i += 1) assert.equal(game.tick(left), false);
  assert.deepEqual(capture(game.state.run.drive), snapshot);
  assert.equal(game.dispatch('resume'), true);
  game.tick(NEUTRAL_INPUT);
  assert.ok(game.state.run.drive.player.x > snapshot.player.x);
  assert.equal(game.state.run.drive.player.heading, snapshot.player.heading);
});

test('malformed progress and fixture saves leave legacy storage alone', () => {
  const storage = memoryStorage();
  const legacyKey = 'getaway-totally-accidental-prototype-v1';
  storage.setItem(legacyKey, 'legacy data');
  storage.setItem(SAVE_KEY, '{bad');
  const notices = [];
  const game = makeGame(storage, fixture, { onNotice: message => notices.push(message) });
  assert.deepEqual(game.state.progress, newProgress());
  assert.match(notices[0], /could not be read/);
  assert.equal(storage.getItem(SAVE_KEY), '{bad');
  const fixtureGame = makeGame(storage, fixture, { fixture: true });
  startMission(fixtureGame);
  driveUntilResult(fixtureGame);
  fixtureGame.dispatch('bank');
  assert.equal(storage.getItem(SAVE_KEY), '{bad');
  assert.equal(storage.getItem(legacyKey), 'legacy data');
  assert.equal(JSON.parse(storage.getItem(`${SAVE_KEY}-fixture`)).bank, 100);
});

test('storage write errors preserve one in-memory bank and allow a durable retry after reload', () => {
  const storage = memoryStorage();
  const notices = [];
  const game = makeGame(storage, fixture, { onNotice: message => notices.push(message) });
  startMission(game);
  driveUntilResult(game);
  const setItem = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  assert.equal(game.dispatch('bank'), true);
  assert.equal(game.dispatch('bank'), false);
  assert.equal(game.state.progress.bank, 100);
  assert.match(notices.at(-1), /could not save progress/);
  const reloaded = makeGame(storage);
  assert.equal(reloaded.state.phase, 'success');
  assert.equal(reloaded.state.progress.bank, 0);
  storage.setItem = setItem;
  reloaded.dispatch('bank');
  assert.equal(makeGame(storage).state.progress.bank, 100);

  const unavailable = makeGame(undefined, fixture, {
    getStorage() { throw new Error('storage disabled'); },
    onNotice: message => notices.push(message),
  });
  assert.match(notices.at(-1), /storage is unavailable/);
  startMission(unavailable);
  driveUntilResult(unavailable);
  unavailable.dispatch('bank');
  assert.equal(unavailable.state.progress.bank, 100);
});

test('fresh Chapter 1 owns the authored Hatchback and restores its pending clear on reload', () => {
  const storage = memoryStorage();
  const content = chapterOneWithDefault('city-hatchback');
  const [mission] = content.chapter.missions;
  const game = makeGame(storage, content);
  assert.deepEqual(game.state.progress.ownedVehicleIds, ['city-hatchback']);
  assert.equal(storage.getItem(SAVE_KEY), null);
  startMission(game, mission.id);
  assert.equal(game.state.run.vehicleId, 'city-hatchback');
  driveUntilResult(game);
  const pending = { missionId: mission.id, vehicleId: 'city-hatchback', haul: mission.payout, damage: 3, firstClear: true };
  assert.deepEqual(game.state.progress.pending, pending);
  const reloaded = makeGame(storage, content);
  assert.equal(reloaded.state.phase, 'success');
  assert.deepEqual(reloaded.state.progress.pending, pending);
  assert.deepEqual(reloaded.state.progress.ownedVehicleIds, ['city-hatchback']);
  assert.equal(reloaded.dispatch('bank'), true);
  assert.equal(makeGame(storage, content).state.progress.bank, mission.payout);
});

test('a legacy Starter Coupe clear banks once and replays start in the Hatchback', () => {
  const storage = memoryStorage();
  const content = chapterOneWithDefault('city-hatchback');
  const [mission, next] = content.chapter.missions;
  const saved = clearedSave(mission, { cleared: [mission.id, next.id] });
  saved.pending.firstClear = false;
  const raw = JSON.stringify(saved);
  storage.setItem(SAVE_KEY, raw);

  const game = makeGame(storage, content);
  assert.equal(game.state.phase, 'success');
  assert.equal(game.state.run.vehicleId, STARTER_VEHICLE_ID);
  assert.equal(game.state.run.damage, 4);
  assert.equal(game.state.run.firstClear, false);
  assert.deepEqual(game.state.progress, { ...saved, ownedVehicleIds: [STARTER_VEHICLE_ID, 'city-hatchback'] });
  assert.equal(storage.getItem(SAVE_KEY), raw);
  assert.equal(game.dispatch('bank'), true);
  assert.equal(game.dispatch('bank'), false);

  const reloaded = makeGame(storage, content);
  assert.equal(reloaded.state.phase, 'home');
  assert.equal(reloaded.state.progress.bank, saved.bank + mission.payout);
  assert.deepEqual(reloaded.state.progress.cleared, saved.cleared);
  assert.deepEqual(reloaded.state.progress.ownedVehicleIds, [STARTER_VEHICLE_ID, 'city-hatchback']);
  assert.equal(reloaded.dispatch('open', mission.id), true);
  assert.equal(reloaded.dispatch('vehicle', STARTER_VEHICLE_ID), false);
  assert.equal(reloaded.dispatch('start'), true);
  assert.equal(reloaded.state.run.vehicleId, 'city-hatchback');
  assert.equal(reloaded.state.run.damage, 3);
});

test('removing a bonus preserves an installed pending clear and only Continue can bank it', () => {
  const storage = memoryStorage();
  const content = chapterOneWithDefault('city-hatchback');
  const [mission, next] = content.chapter.missions;
  const saved = clearedSave(mission, { cleared: [mission.id, next.id] });
  saved.pending.firstClear = false;
  saved.pending.damage = 2;
  const raw = JSON.stringify(saved);
  storage.setItem(SAVE_KEY, raw);
  delete mission.bonus;
  assert.equal(validateChapter(content.chapter, content.world), content.chapter);

  const installed = makeGame(storage, content);
  assert.equal(installed.state.phase, 'success');
  assert.equal(installed.state.run.vehicleId, saved.pending.vehicleId);
  assert.equal(installed.state.run.damage, 2);
  for (const action of ['bonus', 'start', 'cancel-bonus', 'home']) assert.equal(installed.dispatch(action), false);
  assert.deepEqual(installed.state.progress.pending, saved.pending);
  assert.equal(storage.getItem(SAVE_KEY), raw);
  assert.equal(installed.dispatch('bank'), true);
  assert.equal(installed.dispatch('bank'), false);

  const reloaded = makeGame(storage, content);
  assert.equal(reloaded.state.phase, 'home');
  assert.equal(reloaded.state.progress.bank, saved.bank + saved.pending.haul);
  assert.deepEqual(reloaded.state.progress.cleared, saved.cleared);
  assert.equal(reloaded.state.progress.pending, null);
  startMission(reloaded, mission.id);
  driveUntilResult(reloaded);
  assert.equal(reloaded.state.run.vehicleId, 'city-hatchback');
  assert.equal(reloaded.dispatch('bonus'), false);
  assert.equal(reloaded.dispatch('bank'), true);
  assert.equal(makeGame(storage, content).state.progress.bank, saved.bank + 2 * mission.payout);
});

test('a legacy owned Street Coupe carries into the bonus with its original condition', () => {
  const storage = memoryStorage();
  const content = chapterOneWithDefault('city-hatchback');
  const [mission] = content.chapter.missions;
  const owned = [STARTER_VEHICLE_ID, 'street-coupe'];
  const saved = clearedSave(mission, { ownedVehicleIds: owned });
  saved.pending.vehicleId = 'street-coupe';
  saved.pending.damage = 5;
  delete saved.pending.firstClear;
  storage.setItem(SAVE_KEY, JSON.stringify(saved));

  const game = makeGame(storage, content);
  assert.equal(game.state.phase, 'success');
  assert.deepEqual(game.state.progress.pending, saved.pending);
  assert.equal(game.dispatch('bonus'), true);
  assert.equal(game.dispatch('cancel-bonus'), true);
  assert.deepEqual(game.state.progress.pending, saved.pending);
  assert.equal(game.dispatch('bonus'), true);
  assert.equal(game.dispatch('start'), true);
  assert.equal(game.state.run.vehicleId, 'street-coupe');
  assert.equal(game.state.run.drive.damage, 5);
  assert.equal(game.state.run.haul, mission.payout);
  assert.equal(makeGame(storage, content).state.progress.bank, saved.bank);
  driveUntilResult(game);
  const reloaded = makeGame(storage, content);
  assert.equal(reloaded.state.phase, 'home');
  assert.equal(reloaded.state.progress.pending, null);
  assert.equal(reloaded.state.progress.bank, saved.bank + mission.payout + mission.bonus.payout);
  assert.deepEqual(reloaded.state.progress.ownedVehicleIds, [...owned, 'city-hatchback']);
  assert.deepEqual(reloaded.state.progress.cleared, saved.cleared);
});

test('Chapter 1 migration checks original save ownership, payout, condition, tier and theft restrictions', () => {
  const changes = [
    ['unowned Coupe', saved => { saved.pending.vehicleId = 'street-coupe'; }],
    ['unowned Hatchback', saved => { saved.pending.vehicleId = 'city-hatchback'; saved.pending.damage = 3; }],
    ['missing legacy starter', saved => { saved.ownedVehicleIds = ['street-coupe', 'city-hatchback']; saved.pending.vehicleId = 'street-coupe'; }],
    ['incorrect payout', saved => { saved.pending.haul += 1; }],
    ['invalid condition', saved => { saved.pending.damage = 5; }],
    ['invalid first clear', saved => { saved.pending.firstClear = 'yes'; }],
    ['invalid bank', saved => { saved.bank = -1; }],
    ['duplicate owned car', saved => { saved.ownedVehicleIds.push(STARTER_VEHICLE_ID); }],
    ['unordered clears', saved => { saved.cleared.unshift('C1-02'); }],
    ['higher required tier', (saved, mission) => { mission.minTier = 2; }],
    ['fixed default with alternative', (saved, mission) => {
      mission.allowVehicleSelection = false;
      saved.ownedVehicleIds.push('street-coupe');
      saved.pending.vehicleId = 'street-coupe';
    }],
    ['different theft target', (saved, mission) => { mission.stolenVehicleId = 'city-hatchback'; }],
    ['mission outside original authored set', (saved, mission) => {
      mission.id = 'C1-22';
      saved.cleared = [mission.id];
      saved.pending.missionId = mission.id;
    }],
  ];
  for (const [reason, change] of changes) {
    const content = chapterOneWithDefault('city-hatchback');
    const [mission] = content.chapter.missions;
    const saved = clearedSave(mission);
    change(saved, mission);
    const storage = memoryStorage();
    const raw = JSON.stringify(saved);
    storage.setItem(SAVE_KEY, raw);
    const notices = [];
    const game = makeGame(storage, content, { onNotice: message => notices.push(message) });
    assert.equal(game.state.phase, 'home', reason);
    assert.equal(game.state.progress.pending, null, reason);
    assert.match(notices[0], /could not be read/, reason);
    assert.equal(storage.getItem(SAVE_KEY), raw, reason);
  }
});

test('unchanged Chapter 1 data, other chapters, and the fixture keep the Coupe starter and save isolation', () => {
  const storage = memoryStorage();
  const legacyChapter = chapterOneWithDefault(STARTER_VEHICLE_ID);
  const [oldMission] = legacyChapter.chapter.missions;
  assert.deepEqual(newProgress().ownedVehicleIds, [STARTER_VEHICLE_ID]);
  assert.deepEqual(makeGame(storage, legacyChapter).state.progress, newProgress());
  const otherChapter = chapterOneWithDefault('city-hatchback');
  otherChapter.chapter.id = 'chapter-2';
  assert.deepEqual(makeGame(storage, otherChapter).state.progress, newProgress());
  const hatchbackChapter = chapterOneWithDefault('city-hatchback');
  assert.deepEqual(makeGame(storage, hatchbackChapter, { fixture: true }).state.progress, newProgress());

  const oldSave = clearedSave(oldMission);
  const fixtureSave = clearedSave(first, { bank: 125 });
  storage.setItem(SAVE_KEY, JSON.stringify(oldSave));
  storage.setItem(`${SAVE_KEY}-fixture`, JSON.stringify(fixtureSave));
  assert.deepEqual(makeGame(storage, legacyChapter).state.progress, oldSave);
  const fixtureGame = makeGame(storage, fixture, { fixture: true });
  assert.deepEqual(fixtureGame.state.progress, fixtureSave);
  assert.equal(fixtureGame.dispatch('bank'), true);
  assert.equal(makeGame(storage, fixture, { fixture: true }).state.progress.bank, fixtureSave.bank + first.payout);
  assert.deepEqual(JSON.parse(storage.getItem(SAVE_KEY)), oldSave);
});

test('a failing storage write leaves the installed Coupe save recoverable until banking can persist', () => {
  const storage = memoryStorage();
  const content = chapterOneWithDefault('city-hatchback');
  const [mission] = content.chapter.missions;
  const saved = clearedSave(mission);
  const raw = JSON.stringify(saved);
  storage.setItem(SAVE_KEY, raw);
  const write = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  const notices = [];
  const game = makeGame(storage, content, { onNotice: message => notices.push(message) });
  assert.equal(game.dispatch('bank'), true);
  assert.equal(game.dispatch('bank'), false);
  assert.equal(game.state.progress.bank, saved.bank + mission.payout);
  assert.match(notices.at(-1), /could not save progress/);
  assert.equal(storage.getItem(SAVE_KEY), raw);

  const reloaded = makeGame(storage, content);
  assert.equal(reloaded.state.phase, 'success');
  assert.deepEqual(reloaded.state.progress.pending, saved.pending);
  storage.setItem = write;
  assert.equal(reloaded.dispatch('bank'), true);
  assert.equal(makeGame(storage, content).state.progress.bank, saved.bank + mission.payout);
  assert.deepEqual(makeGame(storage, content).state.progress.ownedVehicleIds, [STARTER_VEHICLE_ID, 'city-hatchback']);
});
