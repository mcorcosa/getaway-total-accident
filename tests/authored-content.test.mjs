import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadContent } from '../src/content-loader.mjs';
import { createGame } from '../src/game-state.mjs';
import { driveFrame } from '../src/renderer.mjs';
import { newProgress, progressStore, SAVE_KEY } from '../src/save.mjs';
import { validateChapter, validateChapterOneProgression } from '../src/schema.mjs';
import { NEUTRAL_INPUT, STEP, startDrive, stepDrive } from '../src/simulation.mjs';
import { vehicles } from '../src/vehicles.mjs';
import { bodyFits, cityGeometry, closureBody, distance, makeMap, onRoad, propFootprints, roadLine, sweepBody, sweepsProp } from '../src/world.mjs';
import { legacyBonusChapter, legacyChapter } from './browser/legacy-bonus-fixture.mjs';

const hatchbackId = 'city-hatchback';
const hatchback = vehicles[hatchbackId];
const legacyCoupeId = 'starter-coupe';
const authoredContent = ({ historical = false } = {}) => loadContent({
  fetcher: async url => {
    const data = await readFile(url);
    return historical && url.pathname.endsWith('/chapter1.json')
      ? Response.json(legacyChapter(JSON.parse(data))) : new Response(data);
  },
});

test('C1-01 roadside props can be hit deliberately and their footprints clear the pavement', async () => {
  const { chapter, world } = await authoredContent();
  const mission = chapter.missions[0];
  const map = makeMap(world, mission.mapPieceIds, { driveOnLand: true });
  const normal = startDrive(mission, map, hatchback);
  for (let i = 0; i < 850 && !normal.outcome; i += 1) stepDrive(normal);
  assert.equal(normal.outcome?.kind, 'success');
  assert.equal(normal.propHits.size, 0);

  const { props, roads: [lane] } = world.pieces.find(piece => piece.id === 'canal-west-run');
  assert.deepEqual(props.map(prop => prop.kind).sort(), ['bush', 'mailbox', 'trash-can', 'tree']);
  for (const prop of props) {
    const [width, height] = propFootprints[prop.kind];
    const angle = prop.heading ?? 0;
    const halfWidth = (Math.abs(Math.cos(angle)) * width + Math.abs(Math.sin(angle)) * height) / 2;
    const halfHeight = (Math.abs(Math.sin(angle)) * width + Math.abs(Math.cos(angle)) * height) / 2;
    assert.ok(map.roads.every(road => prop.x + halfWidth <= road.x || prop.x - halfWidth >= road.x + road.width ||
      prop.y + halfHeight <= road.y || prop.y - halfHeight >= road.y + road.height), `${prop.id} overlaps the pavement`);
    const inset = hatchback.width / 2 + .05;
    for (const x of [lane.x + inset, lane.x + lane.width - inset]) {
      const from = { x, y: prop.y + 32, heading: -Math.PI / 2 };
      const to = { ...from, y: prop.y - 32 };
      assert.equal(sweepBody(map, hatchback, from, to).time, 1, `${prop.id} blocks a lane edge`);
      assert.equal(sweepsProp(hatchback, from, to, prop), false, `${prop.id} touches an in-lane car`);
    }
    const condition = hatchback.maxDamage - Number(prop.kind === 'tree');
    const spawn = { x: mission.spawn.x, y: prop.y, heading: prop.x > mission.spawn.x ? 0 : Math.PI };
    assert.ok(onRoad(map, spawn) && bodyFits(map, hatchback, spawn, .05), `${prop.id} has a legal approach`);
    const drive = startDrive({ ...mission, spawn }, map, hatchback);
    for (let i = 0; i < 100 && drive.damage >= condition && !drive.propHits.has(prop.id); i += 1) stepDrive(drive);
    assert.ok(drive.propHits.has(prop.id) && bodyFits(map, hatchback, drive.player), `${prop.id} can be reached deliberately`);
    assert.equal(drive.damage, condition, prop.id);
  }
});

test('the player crosses open curbs and stops at the painted facade, barricade, fence and seawall', async () => {
  const { world, chapter } = await authoredContent();
  const mission = chapter.missions[0];
  const map = makeMap(world, mission.mapPieceIds, { driveOnLand: true });
  const east = (x, y) => ({ x, y, heading: 0 });
  const road = east(128, 1322);
  const sidewalk = east(167, 1322);
  assert.equal(onRoad(map, sidewalk), false);
  assert.equal(roadLine(map, road, sidewalk), false);
  assert.equal(bodyFits(map, hatchback, sidewalk), true);
  assert.equal(sweepBody(map, hatchback, road, sidewalk).time, 1);
  const facade = { x: 178, y: 1297, width: 39, height: 55 };
  assert.ok(cityGeometry(map.scenery).blocks.some(block =>
    Object.keys(facade).every(key => facade[key] === block[key])));
  const cast = (from, x, y) => sweepBody(map, hatchback, from, { ...from, x, y });
  const hit = cast(road, 230, 1322);
  assert.deepEqual(hit.contact, { x: facade.x, y: 1322, nx: -1, ny: 0, fullFace: true });
  assert.ok(bodyFits(map, hatchback, hit.pose));
  assert.ok(hit.pose.x + hatchback.length / 2 < facade.x);
  const closure = map.scenery.closures.find(rect => rect.x === 166 && rect.y === 1232);
  assert.equal(cast(east(128, 1250), 230, 1250).contact.x, closureBody(closure).x);
  const west = { x: 128, y: 1365, heading: Math.PI };
  assert.equal(cast(west, 34.5, west.y).contact.x, 28);
  assert.ok(map.scenery.fences.some(fence => fence.x + fence.width === 28 &&
    fence.y < west.y && fence.y + fence.height > west.y));
  assert.equal(bodyFits(map, hatchback, { ...west, x: 0 }), false);
  const south = { x: 128, y: 1830, heading: Math.PI / 2 };
  assert.equal(cast(south, 128, 2060).contact.y, 1975.4);
});

test('steering alone clears the formerly pinned facade and barricade corner', async () => {
  const { world, chapter } = await authoredContent();
  const mission = chapter.missions[0];
  const map = makeMap(world, mission.mapPieceIds, { driveOnLand: true });
  for (const [y, heading, steering] of [[1308, 0, -1], [1312, -.03, -1], [1312, 0, -.326], [1314, .03, -1]]) {
    const drive = startDrive({ ...mission, spawn: { x: 128, y, heading } }, map, hatchback);
    while (!drive.impact && drive.elapsed < 2) stepDrive(drive, NEUTRAL_INPUT);
    assert.equal(drive.impact?.x, 178);
    assert.equal(drive.damage, 2);
    const hitX = drive.player.x;
    for (let i = 0; i < 24; i += 1) stepDrive(drive, NEUTRAL_INPUT);
    let cleared = false;
    const escapeLimit = Math.abs(steering) === 1 ? 240 : 288;
    for (let i = 0; i < escapeLimit && !cleared; i += 1) {
      stepDrive(drive, { steering, touchSteering: true });
      assert.ok(bodyFits(map, hatchback, drive.player));
      assert.equal(drive.damage, 2);
      cleared = hitX - drive.player.x >= 8 && drive.player.speed >= 35;
    }
    assert.ok(cleared, `steering ${steering} cannot escape at y${y} and heading ${heading}`);
  }
});

test('the 21-job patrol can capture across open sidewalk while a facade blocks line of sight', async () => {
  const { world, chapter } = await authoredContent({ historical: true });
  const mission = chapter.missions[13];
  const map = makeMap(world, mission.mapPieceIds, { driveOnLand: true });
  const originalPatrol = { x: mission.spawn.x, y: mission.spawn.y + mission.patrol.startGap, heading: mission.spawn.heading };
  const resume = (position, patrol) => startDrive(mission, map, hatchback, hatchback.maxDamage, {
    player: { ...position, travelHeading: position.heading, speed: 0 },
    physics: { actors: [{ id: 'police', pose: patrol }] },
  });
  const open = resume({ ...mission.spawn, x: 488 }, originalPatrol);
  assert.equal(onRoad(map, open.player), false);
  assert.ok(bodyFits(map, hatchback, open.player));
  while (!open.outcome && open.elapsed < 4) {
    const before = { ...open.patrol };
    stepDrive(open, { brake: true });
    assert.ok(onRoad(map, open.patrol));
    assert.ok(distance(before, open.patrol) <= mission.patrol.speed * STEP + .001);
    if (open.outcome) assert.ok(open.capture >= mission.patrol.captureSeconds);
  }
  assert.deepEqual(open.outcome, { kind: 'failure', reason: 'busted' });
  assert.ok(open.elapsed > 2.5 && open.elapsed < 3.4);

  const hidden = resume({ x: 504, y: 1093, heading: 0 }, { x: 486, y: 1070.5, heading: 0 });
  assert.ok(bodyFits(map, hatchback, hidden.player));
  assert.ok(distance(hidden.player, hidden.patrol) < mission.patrol.captureRadius);
  assert.equal(roadLine(map.playerSurface, hidden.patrol, hidden.player), false);
  stepDrive(hidden, { brake: true });
  assert.equal(hidden.capture, 0);
});

// These are the Level Design author's validated routes for the authored map.
const [northwest, northeast, southwest, southeast, junction] =
  [[128, 128], [448, 128], [128, 448], [448, 448], [288, 448]].map(([x, y]) => ({ x, y }));
const farWest = { x: 128, y: 1660 };
const farEast = { x: 448, y: 1660 };
const westBranch = [junction, southwest, northwest];
const eastBranch = [junction, southeast, northeast];
const mainTurns = new Map([
  [4, [northwest]], [5, [northeast]], [6, [northeast]], [7, westBranch],
  [9, [northwest]], [11, [northwest]], [12, [farEast, farWest]], [13, [farWest]],
  [14, [northeast]], [15, [northeast]], [16, westBranch], [18, [northwest]],
  [19, [farEast]], [20, [northeast, northwest]], [21, [northeast, northwest]],
]);
const revisedTurns = new Map([
  [3, [northwest]], [4, [northeast]], [5, [northeast]],
  [6, [{ x: 128, y: 1160 }, { x: 448, y: 1160 }]],
  [7, [farWest, farEast, { x: 448, y: 920 }]],
  [8, westBranch],
]);
const revisedOpening = ({ missions }) => missions[1].spawn.x !== missions[1].objective.destination.x;

function guide(path) {
  const legs = [];
  let length = 0;
  for (let index = 1; index < path.length; index += 1) {
    const from = path[index - 1];
    const to = path[index];
    const span = distance(from, to);
    if (span > 1e-8) legs.push({ from, start: length, span, x: to.x - from.x, y: to.y - from.y });
    length += span;
  }
  const turns = legs.slice(1).map(leg => leg.start);
  const pointAlong = (leg, fraction) => ({ x: leg.from.x + fraction * leg.x, y: leg.from.y + fraction * leg.y });
  let covered = 0;
  return player => {
    let nearest = covered;
    let error = Infinity;
    for (const leg of legs) {
      const dot = (player.x - leg.from.x) * leg.x + (player.y - leg.from.y) * leg.y;
      const fraction = Math.max(0, Math.min(1, dot / leg.span ** 2));
      const offset = leg.start + fraction * leg.span;
      const gap = distance(player, pointAlong(leg, fraction));
      if (offset >= covered - 15 && offset <= covered + 64 && gap < error) {
        nearest = offset;
        error = gap;
      }
    }
    covered = Math.max(covered, nearest);
    const lookAhead = Math.min(length, covered + 32);
    const leg = legs.find(leg => leg.start + leg.span >= lookAhead) ?? legs.at(-1);
    const target = pointAlong(leg, (lookAhead - leg.start) / leg.span);
    const angle = Math.atan2(target.y - player.y, target.x - player.x) - player.heading;
    const turn = Math.atan2(Math.sin(angle), Math.cos(angle));
    const nearBend = turns.some(offset => offset - covered < 63 && offset - covered > -18);
    return { left: turn < -.035, right: turn > .035, brake: nearBend && player.speed > 80 };
  };
}

function houseApproach({ spawn, objective: { destination } }) {
  return player => player.y <= destination.y + 87 && player.heading - spawn.heading < .20
    ? { ...NEUTRAL_INPUT, right: true }
    : NEUTRAL_INPUT;
}

function followRoute(game, turns, label, input) {
  const { drive } = game.state.run;
  const path = [drive.segment.spawn, ...turns, drive.segment.objective.destination];
  const nextInput = input ?? guide(path);
  let length = 0;
  for (let index = 1; index < path.length; index += 1) length += distance(path[index - 1], path[index]);
  const stepLimit = Math.ceil((length / drive.vehicle.speed + 2 + turns.length) / STEP);
  let steps = 0;
  while (steps < stepLimit && game.state.phase === 'driving') {
    game.tick(nextInput(drive.player));
    assert.ok(bodyFits(drive.map, drive.vehicle, drive.player), `${label} body at step ${steps + 1}`);
    steps += 1;
  }
  const seconds = steps * STEP;
  assert.equal(drive.outcome?.kind, 'success', `${label} did not clear after ${seconds.toFixed(2)}s`);
  assert.equal(drive.pickedUp, Boolean(drive.segment.objective.pickup), `${label} pickup`);
  assert.equal(drive.damage, drive.vehicle.maxDamage, `${label} damage`);
  return seconds;
}

test('the authored straight opening clears without steering or braking', async () => {
  const content = await authoredContent();
  const storage = { getItem: () => null, setItem: () => {} };
  const store = progressStore(content.chapter, { getStorage: () => storage });
  const game = createGame(content, store);
  const clearSteps = [];
  let bank = 0;
  const expectedSteps = revisedOpening(content.chapter) ? [618] : [618, 675];
  const first = content.chapter.missions[0];
  assert.deepEqual(first.spawn, { x: 128, y: 1410, heading: -Math.PI / 2 });
  assert.deepEqual(first.objective, { kind: 'delivery', destination: { x: 128, y: 224, radius: 24 } });
  for (const mission of content.chapter.missions.slice(0, expectedSteps.length)) {
    assert.equal(game.dispatch('open', mission.id), true);
    assert.equal(game.dispatch('start'), true, `${mission.id} does not have a usable starter car`);
    const target = mission.objective.destination;
    const { drive } = game.state.run;
    assert.ok(roadLine(drive.map, mission.spawn, target), `${mission.id} has a clear path toward the target`);
    const sizes = [[320, 568], [390, 600]];
    const reachedWorldMarker = new Set();
    const stepLimit = Math.ceil((distance(mission.spawn, target) / drive.vehicle.speed + 2) / STEP);
    let steps = 0;
    while (steps < stepLimit && game.state.phase === 'driving') {
      for (const [width, height] of sizes) {
        const { view, zoom, safe } = driveFrame(width, height, drive.player, target, { hudBottom: 100, footerTop: height - 60 });
        const x = (target.x - view.x) * zoom;
        const y = (target.y - view.y) * zoom;
        if (x >= safe.left - .01 && x <= safe.right + .01 && y >= safe.top - .01 && y <= safe.bottom + .01) {
          reachedWorldMarker.add(width);
        }
      }
      game.tick(NEUTRAL_INPUT);
      steps += 1;
    }
    assert.equal(reachedWorldMarker.size, sizes.length, `${mission.id} shows the on-road target before completion`);
    assert.equal(game.state.phase, 'success', `${mission.id} did not finish with neutral input`);
    assert.equal(game.state.run.damage, game.state.run.drive.vehicle.maxDamage);
    clearSteps.push(steps);
    game.dispatch('bank');
    bank += mission.payout;
    assert.equal(game.state.progress.bank, bank);
  }
  assert.deepEqual(clearSteps, expectedSteps, 'The Hatchback clears the straight jobs on their expected simulation steps');
});

test('Chapter 1 requires a straight opener and preserves the house correction and first bend', async () => {
  const { chapter, world } = await authoredContent();
  const revised = revisedOpening(chapter);
  for (const index of [0, 1, 2]) {
    const altered = structuredClone(chapter);
    const { spawn, objective: { destination } } = altered.missions[index];
    if (index === 0 || (!revised && index === 1)) destination.x = spawn.x + destination.radius + 1;
    else if (index === 1) destination.x = spawn.x - destination.radius - 1;
    else destination.x = spawn.x;
    const expected = chapter.missions.length === 25
      ? [/hands-off opener/, /small right correction/, /right turn onto a connecting street/][index]
      : /must (?:be reachable|require)/;
    assert.throws(() => validateChapterOneProgression(altered, world), expected);
  }
  const altered = structuredClone(chapter);
  const third = altered.missions[2];
  third.objective.destination.y = third.spawn.y + 40;
  assert.throws(() => validateChapterOneProgression(altered, world),
    chapter.missions.length === 25 ? /right turn onto a connecting street/ : /put the target ahead/);
});

test('the Chapter loader accepts legacy bonuses and a bonus-free chapter without losing pending pay', async () => {
  const { chapter, world } = await authoredContent({ historical: true });
  const promoted = (await authoredContent()).chapter;
  const revised = revisedOpening(chapter);
  const [house, bend] = chapter.missions.slice(revised ? 1 : 2, revised ? 3 : 4);
  const route = ({ mapPieceIds, spawn, objective }) => structuredClone({ mapPieceIds, spawn, objective });
  const installed = legacyBonusChapter(chapter);
  Object.assign(installed.missions[1], {
    mapPieceIds: ['canal-east', 'canal-east-approach', 'canal-east-run'],
    spawn: { x: 448, y: 1518, heading: -Math.PI / 2 },
    objective: { kind: 'delivery', destination: { x: 448, y: 222, radius: 24 } },
  });
  Object.assign(installed.missions[2], route(house));
  const revisedChapter = structuredClone(chapter);
  Object.assign(revisedChapter.missions[1], route(house));
  Object.assign(revisedChapter.missions[2], route(bend));
  for (const mission of revisedChapter.missions) delete mission.bonus;
  for (const candidate of [installed, revisedChapter]) {
    const loaded = await loadContent({ fetcher: url => Response.json(url.pathname.endsWith('world.json') ? world : candidate) });
    assert.deepEqual(loaded.chapter, candidate);
  }
  const store = { read: () => newProgress(hatchbackId), write: value => value };
  const game = createGame({ world, chapter: revisedChapter, fixture: false }, store);
  for (const [index, entry] of revisedChapter.missions.slice(0, 3).entries()) {
    assert.equal(game.dispatch('open', entry.id), true);
    assert.equal(game.dispatch('start'), true);
    const input = index === 0 ? () => NEUTRAL_INPUT : index === 1 ? houseApproach(entry) : undefined;
    followRoute(game, index === 2 ? [northwest] : [], entry.id, input);
    assert.equal(game.dispatch('bonus'), false);
    assert.equal(game.dispatch('bank'), true);
  }
  assert.deepEqual(game.state.progress.cleared, ['C1-01', 'C1-02', 'C1-03']);
  assert.equal(game.state.progress.bank, revisedChapter.missions.slice(0, 3).reduce((sum, entry) => sum + entry.payout, 0));
  assert.deepEqual(revisedChapter.missions.map(({ id, payout }) => ({ id, payout })),
    chapter.missions.map(({ id, payout }) => ({ id, payout })));

  const currentChapter = promoted.missions.length === 25 ? promoted : revisedChapter;
  const entry = installed.missions[14];
  const pending = { missionId: entry.id, vehicleId: legacyCoupeId, haul: entry.payout, damage: 2, firstClear: false };
  const saved = { ...newProgress(), bank: 275, cleared: installed.missions.slice(0, 15).map(({ id }) => id), pending };
  let persisted = JSON.stringify(saved);
  const getStorage = () => ({ getItem: () => persisted, setItem: (_key, value) => { persisted = value; } });
  const restore = chapter => createGame({ world, chapter, fixture: false }, progressStore(chapter, { getStorage }));
  const legacy = restore(installed);
  assert.equal(legacy.dispatch('bonus'), true);
  assert.equal(legacy.dispatch('cancel-bonus'), true);
  const current = restore(currentChapter);
  assert.equal(current.state.phase, 'success');
  assert.deepEqual(current.state.progress.pending, pending);
  assert.equal(current.dispatch('bonus'), false);
  assert.deepEqual(JSON.parse(persisted), saved);
  assert.equal(current.dispatch('bank'), true);
  assert.equal(current.dispatch('bank'), false);
  const reloaded = restore(currentChapter).state.progress;
  assert.equal(reloaded.bank, saved.bank + entry.payout);
  assert.deepEqual(reloaded.cleared, saved.cleared);
  assert.equal(reloaded.pending, null);

  const legacyClearIndices = Array.from({ length: 8 }, (_, index) => index);
  if (promoted.missions.length === 25) legacyClearIndices.push(10);
  for (const index of legacyClearIndices) {
    const mission = installed.missions[index];
    const pending = { missionId: mission.id, vehicleId: legacyCoupeId, haul: mission.payout, damage: 2, firstClear: true };
    const saved = { ...newProgress(), bank: 275, cleared: installed.missions.slice(0, index + 1).map(({ id }) => id), pending };
    persisted = JSON.stringify(saved);
    const reopened = restore(currentChapter);
    assert.equal(reopened.state.phase, 'success', mission.id);
    assert.deepEqual(reopened.state.progress.pending, pending, mission.id);
    assert.equal(reopened.dispatch('bonus'), false, mission.id);
    assert.equal(reopened.dispatch('bank'), true, mission.id);
    assert.equal(reopened.dispatch('bank'), false, mission.id);
    const progress = restore(currentChapter).state.progress;
    assert.deepEqual(progress.cleared, saved.cleared, mission.id);
    assert.equal(progress.bank, saved.bank + mission.payout, mission.id);
    assert.equal(progress.pending, null, mission.id);
  }

  revisedChapter.missions[0].bonus = null;
  assert.throws(() => validateChapter(revisedChapter, world), /bonus: expected an object/);
});

test('the house approach passes at lane center with no input and clears after a late right correction', async () => {
  const content = await authoredContent();
  const houseIndex = revisedOpening(content.chapter) ? 1 : 2;
  const mission = content.chapter.missions[houseIndex];
  const progress = { ...newProgress(hatchbackId), cleared: content.chapter.missions.slice(0, houseIndex).map(({ id }) => id) };
  const game = createGame(content, { read: () => progress, write: value => value });
  const start = () => {
    assert.equal(game.dispatch('open', mission.id), true);
    assert.equal(game.dispatch('start'), true);
    return game.state.run.drive;
  };
  const { spawn, objective: { destination } } = mission;
  assert.deepEqual(spawn, { x: 128, y: 1732, heading: -Math.PI / 2 });
  assert.deepEqual(destination, { x: 150, y: 253, radius: 15 });
  const neutralDrive = start();
  assert.equal(neutralDrive.vehicle, hatchback);
  const stepLimit = Math.ceil((distance(spawn, destination) / neutralDrive.vehicle.speed + 2) / STEP);
  for (let step = 0; step < stepLimit && game.state.phase === 'driving'; step += 1) {
    if (neutralDrive.player.y < destination.y - destination.radius - 5) break;
    game.tick(NEUTRAL_INPUT);
  }
  assert.equal(game.state.phase, 'driving');
  assert.ok(neutralDrive.player.y < destination.y - destination.radius - 5);
  assert.ok(Math.abs(neutralDrive.player.x - spawn.x) < .01);
  assert.equal(neutralDrive.damage, neutralDrive.vehicle.maxDamage);
  assert.deepEqual(game.state.progress.cleared, progress.cleared);

  assert.equal(game.dispatch('pause'), true);
  assert.equal(game.dispatch('home'), true);
  const drive = start();
  const steer = houseApproach(mission);
  const seconds = followRoute(game, [], `${mission.id} house marker`, steer);
  assert.ok(seconds >= 12 && seconds < 14, `${mission.id} should keep its long approach, took ${seconds.toFixed(2)}s`);
  assert.ok(drive.player.x > spawn.x + 8);
  assert.ok(drive.player.heading - spawn.heading >= .20 && drive.player.heading - spawn.heading < .30);
});

test('vehicle pace comes from the catalog in both the authored chapter and the fixture', async () => {
  const catalogPaces = [
    [legacyCoupeId, 120, 194],
    ['street-coupe', 136, 209],
    ['city-hatchback', 116, 213],
  ];
  for (const [vehicleId, speed, acceleration] of catalogPaces) {
    const vehicle = vehicles[vehicleId];
    assert.deepEqual([vehicle.speed, vehicle.acceleration], [speed, acceleration], vehicleId);
  }

  const storage = { getItem: () => null, setItem: () => {} };
  for (const fixture of [false, true]) {
    const content = fixture ? await loadContent({ fixture }) : await authoredContent();
    const { chapter } = content;
    const game = createGame(content, progressStore(chapter, { getStorage: () => storage, fixture }));
    assert.equal(game.dispatch('open', chapter.missions[0].id), true);
    assert.equal(game.dispatch('start'), true);
    assert.equal(game.state.run.drive.vehicle, fixture ? vehicles[legacyCoupeId] : hatchback);
  }
});

test('the 21-job patrol travels at its fixed speed, captures a stopped player and resets on replay', async () => {
  const content = await authoredContent({ historical: true });
  const { chapter } = content;
  const mission = chapter.missions[13];
  const cleared = chapter.missions.slice(0, 13).map(({ id }) => id);
  const storage = { getItem: () => JSON.stringify({ ...newProgress(hatchbackId), cleared }), setItem: () => {} };
  const game = createGame(content, progressStore(chapter, { getStorage: () => storage }));
  assert.equal(game.dispatch('open', mission.id), true);
  assert.equal(game.dispatch('start'), true);
  const { drive } = game.state.run;
  const patrol = { ...drive.patrol };
  const originalRule = { startGap: 84, speed: 54.4, captureRadius: 29, captureSeconds: 1.4 };
  assert.deepEqual(mission.patrol, originalRule);
  assert.equal(drive.segment, mission);
  assert.equal(distance(drive.player, patrol), mission.patrol.startGap);

  game.tick(NEUTRAL_INPUT);
  assert.ok(Math.abs(drive.player.speed - hatchback.acceleration * STEP) < .001);
  assert.ok(distance(patrol, drive.patrol) > 0 && distance(patrol, drive.patrol) < originalRule.speed * STEP);
  for (let step = 0; step < 40; step += 1) game.tick(NEUTRAL_INPUT);
  assert.equal(drive.player.speed, hatchback.speed);

  const brake = { ...NEUTRAL_INPUT, brake: true };
  game.tick(brake);
  assert.ok(drive.player.speed < hatchback.speed);
  for (let step = 0; step < 600 && game.state.phase === 'driving'; step += 1) game.tick(brake);
  assert.equal(game.state.phase, 'failure');
  assert.equal(drive.player.speed, 0);
  assert.deepEqual(drive.outcome, { kind: 'failure', reason: 'busted' });
  assert.ok(drive.capture >= originalRule.captureSeconds);
  assert.deepEqual(mission.patrol, originalRule);

  assert.equal(game.dispatch('replay'), true);
  assert.equal(game.dispatch('start'), true);
  assert.equal(game.state.run.drive.vehicle, hatchback);
  assert.equal(game.state.run.drive.segment, mission);
  assert.deepEqual(game.state.run.drive.patrol, patrol);
});

test('the authored Canal Ward shows closed cross streets without covering active pavement', async () => {
  const { chapter, world } = await authoredContent();
  const nearSpawnClosure = revisedOpening(chapter) ? [0, 1, 2] : [0, 1, 2, 3, 7];
  for (const [index, mission] of chapter.missions.entries()) {
    const map = makeMap(world, mission.mapPieceIds);
    if (nearSpawnClosure.includes(index)) {
      assert.ok(map.scenery.closures.some(closure => Math.abs(closure.y - mission.spawn.y) < 150), mission.id);
    }
    for (const { x, y, width, height } of map.scenery.closures) {
      assert.ok(map.roads.every(road => x >= road.x + road.width || x + width <= road.x ||
        y >= road.y + road.height || y + height <= road.y), `${mission.id} has a barricade on open pavement at ${x},${y}`);
    }
  }
});

test('the City Hatchback clears and banks the 21-job campaign from a fresh save', async t => {
  const content = await authoredContent({ historical: true });
  const revised = revisedOpening(content.chapter);
  const house = revised ? 2 : 3;
  const mainPayouts = [100, 100, 100, 125, 125, 125, 125, 125, 150, 150, 150, 150, 150,
    175, 175, 175, 175, 175, 150, 150, 200];
  assert.deepEqual(content.chapter.missions.map(({ id, payout }) => [id, payout]),
    mainPayouts.map((payout, index) => [`C1-${String(index + 1).padStart(2, '0')}`, payout]));
  assert.deepEqual([...new Set(content.chapter.missions.map(mission => mission.defaultVehicleId))], [hatchbackId]);
  const records = new Map();
  const storage = { getItem: key => records.get(key) ?? null, setItem: (key, value) => records.set(key, value) };
  const getStorage = () => storage;
  const store = progressStore(content.chapter, { getStorage });
  const game = createGame(content, store);
  let bank = 0;
  const mainTimes = [];

  for (const [index, mission] of content.chapter.missions.entries()) {
    const order = index + 1;
    assert.equal(Object.hasOwn(mission, 'bonus'), false, `${mission.id} must omit bonus`);
    assert.equal(game.dispatch('open', mission.id), true, mission.id);
    assert.equal(game.dispatch('start'), true, mission.id);
    assert.equal(game.state.run.vehicleId, hatchbackId);
    assert.equal(game.state.run.drive.vehicle, hatchback);
    assert.equal(game.state.run.drive.segment, mission);
    const input = order < house ? () => NEUTRAL_INPUT : order === house ? houseApproach(mission) : undefined;
    const turns = (revised && revisedTurns.get(order)) || mainTurns.get(order) || [];
    mainTimes.push(followRoute(game, turns, `${mission.id} main`, input));
    if (revised && order === 7) {
      const { drive } = game.state.run;
      const { x, y, heading } = drive.player;
      const floor = drive.map.scenery.garages.find(({ floor }) => {
        const target = mission.objective.destination;
        return target.x > floor.x && target.x < floor.x + floor.width &&
          target.y > floor.y && target.y < floor.y + floor.height;
      })?.floor;
      assert.ok(floor, `${mission.id} has an authored indoor target`);
      const cos = Math.abs(Math.cos(heading));
      const sin = Math.abs(Math.sin(heading));
      const halfX = (hatchback.length * cos + hatchback.width * sin) / 2;
      const halfY = (hatchback.length * sin + hatchback.width * cos) / 2;
      assert.ok(x - halfX >= floor.x && x + halfX <= floor.x + floor.width &&
        y - halfY >= floor.y && y + halfY <= floor.y + floor.height, `${mission.id} clears with the whole car indoors`);
    }
    assert.equal(game.state.phase, 'success');
    assert.equal(game.state.progress.cleared.at(-1), mission.id);
    assert.equal(game.state.progress.bank, bank);
    assert.equal(game.state.run.haul, mission.payout);

    bank += mission.payout;
    assert.equal(game.dispatch('bonus'), false);
    assert.equal(game.dispatch('bank'), true);
    assert.equal(game.dispatch('bank'), false);
    assert.equal(game.state.phase, 'home');
    assert.equal(game.state.progress.bank, bank);
  }

  const reloaded = createGame(content, progressStore(content.chapter, { getStorage }));
  assert.equal(reloaded.state.phase, 'home');
  assert.equal(reloaded.state.progress.pending, null);
  assert.equal(reloaded.state.progress.bank, bank);
  assert.equal(bank, 3050);
  assert.deepEqual(reloaded.state.progress.cleared, content.chapter.missions.map(mission => mission.id));
  t.diagnostic(`Main seconds in mission order: ${mainTimes.map(time => time.toFixed(3)).join(', ')}`);
});

test('the City Hatchback can also take the eastern branch in both 21-job branch routes', async () => {
  const content = await authoredContent({ historical: true });
  for (const index of [revisedOpening(content.chapter) ? 7 : 6, 15]) {
    const mission = content.chapter.missions[index];
    const cleared = content.chapter.missions.slice(0, index).map(({ id }) => id);
    const game = createGame(content, {
      read: () => ({ ...newProgress(hatchbackId), cleared }),
      write: progress => progress,
    });
    assert.equal(game.dispatch('open', mission.id), true);
    assert.equal(game.dispatch('start'), true);
    assert.equal(game.state.run.drive.vehicle, hatchback);
    followRoute(game, eastBranch, `${mission.id} east branch`);
  }
});

// Level Design route handoff B94C464D, expressed as driving stages and expected outcomes.
const redesignedRoutes = {
  'C1-01': [
    {
      label: "Hands off",
      stages: [
        {points: [[128, 224]]},
      ],
    },
  ],
  'C1-02': [
    {
      label: "House-front correction",
      stages: [
        {points: [[150, 253]]},
      ],
    },
  ],
  'C1-03': [
    {
      label: "Wide right",
      stages: [
        {points: [[128, 128], [288, 128]]},
      ],
    },
  ],
  'C1-04': [
    {
      label: "Wide left",
      stages: [
        {points: [[448, 128], [288, 128]]},
      ],
    },
  ],
  'C1-05': [
    {
      label: "Tight right",
      stages: [
        {points: [[448, 128], [448, 290]]},
      ],
    },
  ],
  'C1-06': [
    {
      label: "Right then left",
      stages: [
        {points: [[128, 1160], [448, 1160], [448, 540]]},
      ],
    },
  ],
  'C1-07': [
    {
      label: "Garage",
      stages: [
        {points: [[128, 1660], [448, 1660], [448, 920], [676, 920]]},
      ],
      garageThresholdX: 610,
    },
  ],
  'C1-08': [
    {
      label: "West fork",
      stages: [
        {points: [[288, 448], [128, 448], [128, 128], [288, 128]]},
      ],
    },
    {
      label: "East fork",
      stages: [
        {points: [[288, 448], [448, 448], [448, 128], [288, 128]]},
      ],
    },
  ],
  'C1-09': [
    {
      label: "Original route",
      stages: [
        {points: [[128, 128], [128, 1520]]},
      ],
      pickups: ["c1-09-package"],
    },
  ],
  'C1-10': [
    {
      label: "Central crossing",
      stages: [
        {points: [[448, 1160], [128, 1160], [128, 920], [676, 920]]},
      ],
      pickups: ["c1-10-cross-package", "c1-10-west-package"],
    },
    {
      label: "Upper loop",
      stages: [
        {points: [[448, 1160], [128, 1160], [128, 448], [448, 448], [448, 920], [676, 920]]},
      ],
      pickups: ["c1-10-cross-package", "c1-10-west-package"],
    },
    {
      label: "West package first",
      stages: [
        {points: [[448, 920], [128, 920], [128, 1160], [448, 1160], [448, 920], [676, 920]]},
      ],
      pickups: ["c1-10-west-package", "c1-10-cross-package"],
    },
  ],
  'C1-11': [
    {
      label: "Main",
      stages: [
        {points: [[448, 1160], [128, 1160], [128, 610]]},
      ],
      pickups: ["c1-11-east-package", "c1-11-west-package"],
    },
    {
      label: "Same-drive continuation",
      stages: [
        {points: [[128, 128], [448, 128], [448, 448], [128, 448], [128, 610]]},
      ],
      pickups: ["c1-11-extra-package"],
    },
  ],
  'C1-12': [
    {
      label: "West package first",
      stages: [
        {points: [[288, 448], [128, 448], [128, 128], [448, 128], [448, 448], [128, 448], [128, 128], [288, 128]]},
      ],
      pickups: ["c1-12-west-package", "c1-12-east-package"],
    },
    {
      label: "East package first",
      stages: [
        {points: [[288, 448], [448, 448], [448, 128], [128, 128], [128, 448], [448, 448], [448, 128], [288, 128]]},
      ],
      pickups: ["c1-12-east-package", "c1-12-west-package"],
    },
  ],
  'C1-13': [
    {
      label: "West T",
      stages: [
        {points: [[288, 448], [128, 448], [128, 1160], [0, 1160], [0, 1050], [-130, 1050], [-130, 1145]]},
      ],
    },
    {
      label: "East T",
      stages: [
        {points: [[288, 448], [448, 448], [448, 1160], [0, 1160], [0, 1050], [-130, 1050], [-130, 1145]]},
      ],
    },
    {
      label: "Turnaround to lower crossing",
      stages: [
        {points: [[288, 1160], [0, 1160], [0, 1050], [-130, 1050], [-130, 1145]]},
      ],
      initialHeading: 1.5707963267948966,
    },
    {
      label: "West T with wrench nudge",
      stages: [
        {points: [[288, 448], [128, 448], [128, 1160], [0, 1160], [0, 1050], [-130, 1050], [-140, 1119], [-130, 1145]]},
      ],
    },
    {
      label: "East T with wrench nudge",
      stages: [
        {points: [[288, 448], [448, 448], [448, 1160], [0, 1160], [0, 1050], [-130, 1050], [-140, 1119], [-130, 1145]]},
      ],
    },
  ],
  'C1-14': [
    {
      label: "east first",
      stages: [
        {points: [[288, 448], [448, 448], [448, 1160], [0, 1160], [0, 1050], [-130, 1050], [-130, 1120]], until: "pickup", pickup: "c1-14-alley-package"},
        {points: [[-130, 1050], [-130, 1272], [128, 1272], [128, 920], [676, 920]]},
      ],
      pickups: ["c1-14-east-package", "c1-14-alley-package"],
    },
    {
      label: "east first with wrench nudge",
      stages: [
        {points: [[288, 448], [448, 448], [448, 1160], [0, 1160], [0, 1050], [-130, 1050], [-130, 1120]], until: "pickup", pickup: "c1-14-alley-package"},
        {points: [[-130, 1050], [-140, 1119], [-130, 1272], [128, 1272], [128, 920], [676, 920]]},
      ],
      pickups: ["c1-14-east-package", "c1-14-alley-package"],
    },
    {
      label: "west first",
      stages: [
        {points: [[288, 448], [128, 448], [128, 1160], [0, 1160], [0, 1050], [-130, 1050], [-130, 1120]], until: "pickup", pickup: "c1-14-alley-package"},
        {points: [[-130, 1050], [-130, 1272], [128, 1272], [128, 448], [448, 448], [448, 760]], until: "pickup", pickup: "c1-14-east-package"},
        {points: [[448, 920], [676, 920]]},
      ],
      pickups: ["c1-14-alley-package", "c1-14-east-package"],
    },
    {
      label: "west first with wrench nudge",
      stages: [
        {points: [[288, 448], [128, 448], [128, 1160], [0, 1160], [0, 1050], [-130, 1050], [-130, 1120]], until: "pickup", pickup: "c1-14-alley-package"},
        {points: [[-130, 1050], [-140, 1119], [-130, 1272], [128, 1272], [128, 448], [448, 448], [448, 760]], until: "pickup", pickup: "c1-14-east-package"},
        {points: [[448, 920], [676, 920]]},
      ],
      pickups: ["c1-14-alley-package", "c1-14-east-package"],
    },
  ],
  'C1-15': [
    {
      label: "East avenue",
      stages: [
        {points: [[448, 128], [448, 1390]]},
      ],
    },
    {
      label: "West avenue and central crossing",
      stages: [
        {points: [[128, 128], [128, 920], [448, 920], [448, 1390]]},
      ],
    },
  ],
  'C1-16': [
    {
      label: "West package first",
      stages: [
        {points: [[128, 1660], [448, 1660], [448, 920], [288, 920]]},
      ],
      pickups: ["c1-16-west-package", "c1-16-east-package"],
    },
    {
      label: "East package first via lower crossing",
      stages: [
        {points: [[128, 1160], [448, 1160], [448, 1660], [128, 1660], [128, 920], [288, 920]]},
      ],
      pickups: ["c1-16-east-package", "c1-16-west-package"],
    },
    {
      label: "East package first via central crossing",
      stages: [
        {points: [[128, 920], [448, 920], [448, 1660], [128, 1660], [128, 920], [288, 920]]},
      ],
      pickups: ["c1-16-east-package", "c1-16-west-package"],
      lockedFinish: true,
    },
  ],
  'C1-17': [
    {
      label: "West outlet",
      stages: [
        {points: [[288, 1160], [128, 1160], [128, 128], [288, 128]]},
      ],
    },
    {
      label: "East outlet",
      stages: [
        {points: [[288, 1160], [448, 1160], [448, 128], [288, 128]]},
      ],
    },
  ],
  'C1-18': [
    {
      label: "West outlet",
      stages: [
        {points: [[288, 1160], [128, 1160], [128, 260]]},
      ],
    },
    {
      label: "East outlet via central crossing",
      stages: [
        {points: [[288, 1160], [448, 1160], [448, 920], [128, 920], [128, 260]]},
      ],
    },
  ],
  'C1-19': [
    {
      label: "Upper eastbound ramp",
      stages: [
        {points: [[128, 1160], [750, 1160]], until: "landed"},
        {points: [[1000, 1160], [1000, 1420]]},
      ],
      jump: true,
    },
    {
      label: "Lower eastbound ramp",
      stages: [
        {points: [[128, 1160], [448, 1160], [448, 1660], [750, 1660]], until: "landed"},
        {points: [[1000, 1660], [1000, 1420]]},
      ],
      jump: true,
    },
  ],
  'C1-20': [
    {
      label: "Upper eastbound ramp",
      stages: [
        {points: [[448, 1160], [750, 1160]], until: "landed"},
        {points: [[1000, 1160], [1000, 1496], [1116, 1496], [1116, 1436]]},
      ],
      pickups: ["c1-20-near-package", "c1-20-far-package"],
      jump: true,
    },
    {
      label: "Lower eastbound ramp",
      stages: [
        {points: [[448, 1660], [750, 1660]], until: "landed"},
        {points: [[1000, 1660], [1000, 1376], [1116, 1376], [1116, 1436]]},
      ],
      pickups: ["c1-20-near-package", "c1-20-far-package"],
      jump: true,
    },
  ],
  'C1-21': [
    {
      label: "Upper eastbound ramp",
      stages: [
        {points: [[288, 1160], [750, 1160]], until: "landed"},
        {points: [[1000, 1160], [1000, 1410]]},
      ],
      jump: true,
    },
    {
      label: "Lower eastbound ramp",
      stages: [
        {points: [[288, 1160], [576, 1160], [576, 1660], [750, 1660]], until: "landed"},
        {points: [[1000, 1660], [1000, 1410]]},
      ],
      jump: true,
    },
  ],
  'C1-22': [
    {
      label: "Upper eastbound ramp",
      stages: [
        {points: [[288, 1160], [750, 1160]], until: "landed"},
        {points: [[1000, 1160], [1000, 1376], [1116, 1376], [1116, 1496], [1000, 1496], [1000, 1550]]},
      ],
      jump: true,
      paint: true,
    },
    {
      label: "Lower eastbound ramp",
      stages: [
        {points: [[288, 1160], [576, 1160], [576, 1660], [750, 1660]], until: "landed"},
        {points: [[1000, 1660], [1000, 1496], [1116, 1496], [1116, 1376], [1000, 1376], [1000, 1550]]},
      ],
      jump: true,
      paint: true,
      lockedFinish: true,
    },
  ],
  'C1-23': [
    {
      label: "Upper eastbound ramp",
      stages: [
        {points: [[288, 1160], [576, 1160], [582, 1305], [576, 1370]], until: "takeover"},
        {points: [[576, 1410], [576, 1660], [448, 1660], [448, 1160], [750, 1160]], until: "landed"},
        {points: [[1000, 1160], [1000, 1376], [1116, 1376], [1116, 1436]]},
      ],
      jump: true,
      takeover: "c1-23-street-sedan",
    },
    {
      label: "Lower eastbound ramp",
      stages: [
        {points: [[288, 1160], [576, 1160], [582, 1305], [576, 1370]], until: "takeover"},
        {points: [[576, 1410], [576, 1660], [750, 1660]], until: "landed"},
        {points: [[1000, 1660], [1000, 1496], [1116, 1496], [1116, 1436]]},
      ],
      jump: true,
      takeover: "c1-23-street-sedan",
    },
  ],
  'C1-24': [
    {
      label: "Far crossing first",
      stages: [
        {points: [[128, 1660], [448, 1660], [448, 1160], [128, 1160], [128, 448], [448, 448], [448, 128], [128, 128], [128, 920], [288, 920]]},
      ],
      pickups: ["c1-24-far-cross", "c1-24-east-avenue", "c1-24-lower-cross", "c1-24-west-avenue", "c1-24-south-block", "c1-24-north-block"],
    },
    {
      label: "North block first",
      stages: [
        {points: [[128, 128], [448, 128], [448, 448], [128, 448], [128, 1160], [448, 1160], [448, 1660], [128, 1660], [128, 920], [288, 920]]},
      ],
      initialHeading: -1.5707963267948966,
      pickups: ["c1-24-west-avenue", "c1-24-north-block", "c1-24-south-block", "c1-24-lower-cross", "c1-24-east-avenue", "c1-24-far-cross"],
    },
  ],
  'C1-25': [
    {
      label: "Training garage",
      stages: [
        {points: [[128, 920], [676, 920]]},
      ],
      garageThresholdX: 610,
    },
  ],
};

function playRedesignedRoute(game, mission, route) {
  const { drive } = game.state.run;
  const { stages, initialHeading } = route;
  if (initialHeading !== undefined) {
    for (let step = 0; step < 160 && angleDifference(initialHeading, drive.player.heading) > .02; step += 1) {
      game.tick({ brake: true, right: true });
    }
    assert.ok(angleDifference(initialHeading, drive.player.heading) <= .02, 'the starting turn follows player input');
  }
  let stageIndex = 0;
  const inputFor = stage => guide([{ x: drive.player.x, y: drive.player.y }, ...stage.points.map(([x, y]) => ({ x, y }))]);
  let input = inputFor(stages[stageIndex]);
  if (mission.id === 'C1-01') input = () => NEUTRAL_INPUT;
  if (mission.id === 'C1-02') input = houseApproach(mission);

  let steps = 0;
  let airborneSteps = 0;
  let heatSeen = false;
  let checkedTakeover = false;
  let reachedLockedFinish = false;
  while (game.state.phase === 'driving' && steps < 5000) {
    const { until, pickup } = stages[stageIndex];
    const priorFlight = drive.flight;
    const priorTakeover = drive.takeover;
    game.tick(drive.flight ? NEUTRAL_INPUT : input(drive.player));
    steps += 1;
    heatSeen ||= drive.heat === 1;
    if (drive.flight) {
      airborneSteps += 1;
      assert.equal(drive.capture, 0, 'the patrol cannot make a capture during flight');
      if (mission.patrol) assert.equal(drive.heat, 1);
    }
    const landed = priorFlight && !drive.flight && !drive.outcome;
    if (landed) assert.equal(drive.flightEvent, 'landed');
    const takeover = !priorTakeover && drive.takeover;
    if (takeover) {
      assert.equal(game.state.run.vehicleId, 'street-sedan');
      assert.ok(distance(drive.player, drive.parkedPoses.get(route.takeover) ?? { x: 596, y: 1305 }) < .002);
      assert.ok(angleDifference(drive.player.heading, Math.PI / 2) < .001);
      assert.equal(drive.player.speed, 0);
      assert.equal(drive.damage, drive.vehicle.maxDamage);
      assert.ok(!drive.map.parkedCars.some(car => car.id === route.takeover));
      assert.ok(game.mapFor(mission.id).parkedCars.some(car => car.id === route.takeover));
      checkedTakeover = true;
    }
    const { objective } = drive.segment;
    if (!drive.outcome && distance(drive.player, objective.destination) <= objective.destination.radius &&
        ((objective.paintShop && !drive.paintVisited) || (objective.pickups && !drive.pickedUp))) reachedLockedFinish = true;
    if (drive.patrolActive) assert.ok(onRoad(drive.map, drive.patrol),
      `${mission.id} ${route.label} step ${steps}: patrol ${JSON.stringify(drive.patrol)}, target ${JSON.stringify(drive.patrolWaypoint)}, player ${JSON.stringify(drive.player)}`);
    if ((until === 'pickup' && drive.collectedPickupIds.has(pickup)) ||
        (until === 'takeover' && takeover) || (until === 'landed' && landed)) {
      stageIndex += 1;
      input = inputFor(stages[stageIndex]);
    }
  }

  const label = mission.id + ' ' + route.label;
  assert.equal(drive.outcome?.kind, 'success', label + ' after ' + (steps * STEP).toFixed(2) + 's');
  assert.ok(bodyFits(drive.map, drive.vehicle, drive.player), label);
  assert.equal(drive.damage, drive.vehicle.maxDamage, label + ' condition');
  assert.equal(stageIndex, stages.length - 1, label + ' completed each stage');
  assert.deepEqual([...drive.collectedPickupIds ?? []], route.pickups ?? [], label + ' pickup order');
  if (route.jump) assert.equal(airborneSteps, 87, label + ' airborne steps');
  if (mission.patrol) assert.ok(heatSeen, label + ' activated the patrol');
  if (route.paint) assert.ok(drive.paintVisited && !drive.patrol && drive.heat === 0 && drive.capture === 0, label);
  if (route.lockedFinish) assert.ok(reachedLockedFinish, label + ' reaches the finish before unlocking it');
  if (route.takeover) assert.ok(checkedTakeover, label + ' switched to the parked sedan');
  if (route.garageThresholdX) {
    assert.ok(drive.player.x - drive.vehicle.length / 2 > route.garageThresholdX, label + ' fully crossed the garage entry');
  }
  if (mission.awardVehicleId) assert.ok(bodyFits(drive.awardSurface, drive.vehicle, drive.player), label + ' fits the award bay');
  return steps * STEP;
}

function angleDifference(a, b) {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

function installedCampaign(content, cleared = []) {
  let saved = cleared.length ? JSON.stringify({ ...newProgress(hatchbackId), cleared }) : null;
  const storage = {
    getItem: key => key === SAVE_KEY ? saved : null,
    setItem: (key, value) => { assert.equal(key, SAVE_KEY); saved = value; },
  };
  return () => createGame(content, progressStore(content.chapter, { getStorage: () => storage }));
}

function startAuthoredMission(game, mission) {
  assert.equal(game.dispatch('open', mission.id), true, mission.id);
  assert.equal(game.dispatch('start'), true, mission.id);
  assert.equal(game.state.run.vehicleId, hatchbackId, mission.id);
}

test('C1-13 and C1-15 produce reciprocal collisions from their actual spawns', async t => {
  const content = await authoredContent();
  if (content.chapter.missions.length !== 25) return t.skip('Requires the redesigned traffic missions');
  for (const [index, id, points, moving] of [
    [12, 'c1-13-park-north', [[288, 448], [128, 448], [128, 1143], [77, 1143]], false],
    [14, 'c1-15-civilian-north-avenue-car', [[-532, 112], [-235, 112]], true],
  ]) {
    const mission = content.chapter.missions[index];
    const game = installedCampaign(content, content.chapter.missions.slice(0, index).map(entry => entry.id))();
    startAuthoredMission(game, mission);
    const { drive } = game.state.run;
    const input = guide([mission.spawn, ...points.map(([x, y]) => ({ x, y }))]);
    const actor = () => moving ? drive.traffic.find(car => car.id === id).current : drive.parkedPoses.get(id);
    let hit;
    for (let i = 0; i < 1300 && !drive.outcome && !hit; i += 1) {
      const before = { ...actor() };
      const speed = drive.player.speed;
      game.tick(input(drive.player));
      if (drive.damage === hatchback.maxDamage) continue;
      const solved = drive.groundPhysics.snapshot().actors.find(actor => actor.id === id);
      hit = { before, speed, motion: solved.motion, step: i + 1 };
    }
    assert.ok(hit, mission.id + ' collided using driving input');
    assert.equal(drive.damage, hatchback.maxDamage - 1);
    assert.match(drive.incident, /civilian impact/i);
    assert.ok(drive.player.speed < hit.speed * .8, mission.id + ' player lost speed');
    if (moving) {
      assert.equal(drive.trafficContact, id);
      assert.ok(hit.motion.x > 5, mission.id + ' oncoming actor was redirected');
    } else {
      assert.ok(Math.hypot(hit.motion.x, hit.motion.y) > 15, mission.id + ' parked actor received momentum');
    }
    const collisionPose = { ...actor() };
    for (let i = 0; i < 15; i += 1) {
      const previous = actor();
      game.tick({ brake: true });
      assert.ok(distance(actor(), previous) < 3, mission.id + ' actor moved continuously');
      if (i === 5) assert.ok(distance(actor(), collisionPose) > .5, mission.id + ' actor displaced soon after impact');
    }
    assert.equal(drive.damage, hatchback.maxDamage - 1, mission.id + ' sustained contact costs one pip');
    assert.ok(distance(actor(), collisionPose) > 3, mission.id + ' actor continued after the impulse');
    t.diagnostic(mission.id + ' tick ' + hit.step + ', actor displaced ' +
      distance(actor(), hit.before).toFixed(2) + ' units over 16 steps');
    game.dispatch('pause');
    game.dispatch('home');
  }
});

test('the 25-job campaign clears, resumes its only bonus, and awards the sedan once', async t => {
  const content = await authoredContent();
  const { missions } = content.chapter;
  if (missions.length === 21) return t.skip('The installed 21-job campaign is covered separately.');
  const payoutSchedule = [100, 100, 100, 125, 125, 125, 125, 125, 150, 150, 150, 150, 150,
    175, 175, 175, 175, 175, 150, 150, 200, 225, 250, 250, 200];
  assert.deepEqual(missions.map(mission => mission.payout), payoutSchedule);
  assert.deepEqual(missions.filter(mission => mission.bonus).map(mission => [mission.id, mission.bonus.payout]),
    [['C1-11', 75]]);
  const boot = installedCampaign(content);
  let game = boot();
  let bank = 0;
  const times = [];
  for (const mission of missions) {
    const [route, continuation] = redesignedRoutes[mission.id];
    startAuthoredMission(game, mission);
    times.push(playRedesignedRoute(game, mission, route).toFixed(2));
    assert.equal(game.state.phase, 'success', mission.id);
    assert.equal(game.state.progress.cleared.at(-1), mission.id);
    assert.equal(game.state.run.haul, mission.payout);
    assert.equal(game.state.progress.bank, bank);
    assert.equal(game.canBonus(), Boolean(mission.bonus), mission.id);
    bank += mission.payout;
    if (mission.bonus) {
      const { player, damage, powertrain } = game.state.run.drive;
      assert.deepEqual(game.state.progress.pending.continuation.player, player);
      game = boot();
      assert.equal(game.state.phase, 'success');
      assert.ok(game.canBonus() && game.dispatch('bonus') && game.dispatch('start'));
      assert.deepEqual(game.state.run.drive.player, player);
      assert.deepEqual(game.state.run.drive.powertrain, powertrain);
      assert.equal(game.state.run.drive.damage, damage);
      playRedesignedRoute(game, mission, continuation);
      bank += 75;
    } else {
      if (mission.id === 'C1-23') {
        assert.equal(game.state.run.vehicleId, 'street-sedan');
        assert.deepEqual(game.state.progress.ownedVehicleIds, [hatchbackId]);
        game = boot();
        assert.equal(game.state.run.vehicleId, 'street-sedan');
        assert.equal(game.state.progress.pending.takeoverParkedCarId, 'c1-23-street-sedan');
        assert.deepEqual(game.state.progress.ownedVehicleIds, [hatchbackId]);
      }
      if (mission.id === 'C1-25') {
        game = boot();
        assert.deepEqual(game.state.progress.ownedVehicleIds, [hatchbackId, 'street-sedan']);
      }
      assert.equal(game.dispatch('bank'), true, mission.id);
    }
    assert.equal(game.state.phase, 'home', mission.id);
    assert.equal(game.state.progress.bank, bank, mission.id);
    assert.equal(game.state.progress.pending, null);
    assert.equal(game.dispatch('bank'), false, mission.id);
  }
  assert.equal(bank, 4050);
  assert.equal(game.state.progress.bank, 4050);
  assert.deepEqual(game.state.progress.cleared, missions.map(({ id }) => id));

  const last = missions.at(-1);
  startAuthoredMission(game, last);
  playRedesignedRoute(game, last, redesignedRoutes[last.id][0]);
  game = boot();
  assert.deepEqual(game.state.progress.ownedVehicleIds, [hatchbackId, 'street-sedan']);
  assert.equal(game.dispatch('bank'), true);
  assert.equal(game.dispatch('bank'), false);
  assert.equal(boot().state.progress.bank, 4250);
  t.diagnostic('Main seconds in mission order: ' + times.join(', '));
});

test('the 25-job campaign clears all 22 alternate main routes with actual driving inputs', async t => {
  const content = await authoredContent();
  const { missions } = content.chapter;
  if (missions.length === 21) return t.skip('The installed 21-job branch routes are covered separately.');
  let completed = 0;
  for (const [index, mission] of missions.entries()) {
    if (mission.bonus) continue;
    const alternatives = redesignedRoutes[mission.id].slice(1);
    if (!alternatives.length) continue;
    const cleared = missions.slice(0, index).map(({ id }) => id);
    for (const route of alternatives) {
      const game = installedCampaign(content, cleared)();
      startAuthoredMission(game, mission);
      playRedesignedRoute(game, mission, route);
      completed += 1;
    }
  }
  assert.equal(completed, 22);
});

test('the 25-job patrol stays parked until C1-17 passes its gate, moves to capture, and resets on replay', async t => {
  const content = await authoredContent();
  const { missions } = content.chapter;
  if (missions.length === 21) return t.skip('The installed immediate patrol is covered separately.');
  const index = missions.findIndex(mission => mission.patrol);
  const mission = missions[index];
  assert.equal(mission.id, 'C1-17');
  const { activation, speed, captureSeconds } = mission.patrol;
  const game = installedCampaign(content, missions.slice(0, index).map(({ id }) => id))();
  startAuthoredMission(game, mission);
  const { drive } = game.state.run;
  assert.equal(drive.patrolActive, false);
  assert.equal(drive.heat, 0);
  const parked = { ...drive.patrol };
  assert.deepEqual(parked, activation.spawn);
  for (let step = 0; step < 200 && !drive.patrolActive; step += 1) {
    assert.ok(distance(drive.patrol, parked) < .001);
    assert.ok(angleDifference(drive.patrol.heading, parked.heading) < .001);
    assert.equal(drive.capture, 0);
    assert.ok(drive.player.y >= activation.coordinate);
    game.tick(NEUTRAL_INPUT);
  }
  assert.equal(drive.patrolActive, true);
  assert.equal(drive.heat, 1);
  assert.ok(drive.player.y < activation.coordinate);
  let movedAtPursuitSpeed = false;
  for (let step = 0; step < 500 && game.state.phase === 'driving'; step += 1) {
    const before = { ...drive.patrol };
    game.tick({ brake: true });
    const motion = distance(drive.patrol, before);
    assert.ok(motion <= speed * STEP + .001);
    movedAtPursuitSpeed ||= motion > speed * STEP * .75;
  }
  assert.ok(movedAtPursuitSpeed);
  assert.equal(drive.player.speed, 0);
  assert.deepEqual(drive.outcome, { kind: 'failure', reason: 'busted' });
  assert.ok(drive.capture >= captureSeconds);
  assert.equal(game.dispatch('replay'), true);
  assert.equal(game.dispatch('start'), true);
  assert.deepEqual(game.state.run.drive.patrol, parked);
  assert.equal(game.state.run.drive.patrolActive, false);
  assert.equal(game.state.run.drive.heat, 0);
});
