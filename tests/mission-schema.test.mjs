import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { validateChapter, validateChapterOneProgression, validateWorld } from '../src/schema.mjs';

const bounds = { x: 0, y: 0, width: 600, height: 280 };
const world = { version: 1, pieces: [{
  id: 'street',
  bounds,
  roads: [bounds],
  obstacles: [{ x: 260, y: 48, width: 44, height: 62 }],
}] };
const chapter = { version: 1, id: 'chapter-1', title: 'Canal Ward', missions: [{
  id: 'C1-11', title: 'Test delivery', flavour: 'Two packages await.', instructions: 'Collect both packages.',
  minTier: 1, defaultVehicleId: 'city-hatchback', allowVehicleSelection: false, mapPieceIds: ['street'],
  spawn: { x: 54, y: 140, heading: 0 }, payout: 150,
  objective: {
    kind: 'pickup-delivery', destination: { x: 420, y: 140, radius: 12 },
    pickups: [{ id: 'late', x: 350, y: 170, radius: 8 }, { id: 'early', x: 90, y: 95, radius: 8 }],
    wrench: { id: 'repair', x: 193, y: 190, radius: 7 },
  },
  bonus: {
    resumeFrom: 'main-finish', flavour: 'One more package.', instructions: 'Pick it up and return.',
    payout: 75, pickup: { id: 'extra', x: 470, y: 170, radius: 8 },
  },
  parkedCars: [
    { id: 'parked-coupe', vehicleId: 'street-coupe', x: 148, y: 170, heading: Math.PI / 2 },
    { id: 'parked-hatch', vehicleId: 'city-hatchback', x: 230, y: 50, heading: 0 },
  ],
}] };

function invalid(update, reason) {
  const candidate = structuredClone(chapter);
  update(candidate.missions[0]);
  assert.throws(() => validateChapter(candidate, world), reason);
}

test('the additive mission shape accepts staged packages, repair, continuation and parked cars', () => {
  const candidate = structuredClone(chapter);
  assert.equal(validateWorld(world), world);
  assert.equal(validateChapter(candidate, world), candidate);
  assert.deepEqual(candidate, chapter, 'validation preserves authored display order and placement');
  const old = structuredClone(chapter);
  const mission = old.missions[0];
  mission.objective.pickup = { x: 90, y: 95, radius: 8 };
  delete mission.objective.pickups;
  delete mission.objective.wrench;
  delete mission.parkedCars;
  mission.bonus = {
    flavour: 'One more drop.', instructions: 'Drive to the marker.', payout: 75,
    spawn: { x: 80, y: 110, heading: 0 }, objective: { kind: 'delivery', destination: { x: 510, y: 110, radius: 8 } },
  };
  assert.equal(validateChapter(old, world), old);
});

test('package and wrench targets require unambiguous fields, local IDs and drivable centers', () => {
  invalid(m => { m.objective.pickup = m.objective.pickups[0]; }, /objective\.pickups: use pickup or pickups/);
  invalid(m => { m.objective.pickups = []; }, /objective\.pickups: expected an array with at least 1 entries/);
  invalid(m => { m.objective.kind = 'delivery'; }, /objective\.pickups: only pickup-delivery/);
  invalid(m => { m.objective.pickups[1].id = 'late'; }, /pickups\[1\]\.id: duplicate ID/);
  invalid(m => { m.objective.wrench.id = 'early'; }, /objective\.wrench\.id: duplicate ID/);
  invalid(m => { m.objective.wrench.radius = 0; }, /objective\.wrench\.radius: expected a positive number/);
  invalid(m => { m.objective.pickups[1].x = Infinity; }, /pickups\[1\]\.x: expected a finite number/);
  invalid(m => { m.objective.wrench.x = -8; }, /objective\.wrench: place the target center on drivable road/);
});

test('the C1-11 continuation has one extra pickup and reuses the main route geometry', () => {
  invalid(m => { m.id = 'C1-12'; }, /bonus\.resumeFrom: main-finish is available only for the C1-11/);
  invalid(m => { m.bonus.resumeFrom = 'somewhere'; }, /bonus\.resumeFrom: expected "main-finish"/);
  for (const key of ['spawn', 'mapPieceIds', 'destination', 'objective', 'patrol']) {
    invalid(m => { m.bonus[key] = {}; }, new RegExp(`bonus\\.${key}: field is outside`));
  }
  invalid(m => { delete m.bonus.pickup.id; }, /bonus\.pickup\.id: expected an ID/);
  invalid(m => { m.bonus.pickup.y = -1; }, /bonus\.pickup: place the target center/);
  invalid(m => { m.bonus.payout = Number.MAX_SAFE_INTEGER; }, /combined payout: expected a whole number/);
});

test('parked cars require unique known cardinal bodies with clear geometry and actionable markers', () => {
  invalid(m => { m.parkedCars[1].id = m.parkedCars[0].id; }, /parkedCars\[1\]\.id: duplicate ID/);
  invalid(m => { m.parkedCars[0].vehicleId = 'unknown'; }, /parkedCars\[0\]\.vehicleId: unknown vehicle ID/);
  invalid(m => { m.parkedCars[0].heading = Infinity; }, /parkedCars\[0\]\.heading: expected a finite number/);
  invalid(m => { m.parkedCars[0].heading = .2; }, /parkedCars\[0\]\.heading: expected cardinal heading/);
  invalid(m => { m.parkedCars[1].x = 252; }, /parkedCars\[1\]: place the whole parked car/);
  invalid(m => { Object.assign(m.parkedCars[1], { x: 150, y: 170 }); }, /parkedCars\[1\]: leave clearance between parked cars/);
  invalid(m => { Object.assign(m.parkedCars[1], m.spawn); }, /spawn: leave the whole spawning car clear/);
  invalid(m => { Object.assign(m.parkedCars[1], m.bonus.pickup); }, /bonus\.pickup: leave the marker center clear/);
});

test('the installed chapter passes the regular campaign gate', async () => {
  const read = async path => JSON.parse(await readFile(new URL(path, import.meta.url)));
  const installed = await read('../src/content/chapter1.json');
  const installedWorld = await read('../src/content/world.json');
  assert.equal(validateChapter(installed, installedWorld), installed);
  assert.equal(validateChapterOneProgression(installed, installedWorld), installed);

  if (installed.missions.length === 25) {
    const wrongPayout = structuredClone(installed);
    wrongPayout.missions[24].payout += 1;
    assert.equal(validateChapter(wrongPayout, installedWorld), wrongPayout);
    assert.throws(() => validateChapterOneProgression(wrongPayout, installedWorld), /\(C1-25\)\.payout: use the approved payout/);

    const tuned = structuredClone(installed);
    const patrolJobs = tuned.missions.filter(mission => mission.patrol);
    const speeds = [108, 114, 118, 122, 126];
    assert.equal(patrolJobs.length, speeds.length);
    for (const [index, mission] of patrolJobs.entries()) mission.patrol.speed = speeds[index];
    assert.equal(validateChapter(tuned, installedWorld), tuned);
    assert.equal(validateChapterOneProgression(tuned, installedWorld), tuned);

    const patrol = patrolJobs[0].patrol;
    for (const speed of [0, Infinity, NaN]) {
      patrol.speed = speed;
      assert.throws(() => validateChapter(tuned, installedWorld), /patrol\.speed: expected a (positive|finite) number/);
    }
    patrol.speed = speeds[0];
    for (const [key, value] of [['captureRadius', 30], ['captureSeconds', 1.5]]) {
      const approved = patrol[key];
      patrol[key] = value;
      assert.equal(validateChapter(tuned, installedWorld), tuned);
      assert.throws(() => validateChapterOneProgression(tuned, installedWorld), /use the approved parked northbound pass patrol/);
      patrol[key] = approved;
    }
    patrol.activation.span[0] = 239;
    assert.equal(validateChapter(tuned, installedWorld), tuned);
    assert.throws(() => validateChapterOneProgression(tuned, installedWorld), /use the approved parked northbound pass patrol/);
  }
});

function legacyCampaign() {
  const missions = Array.from({ length: 21 }, (_, index) => {
    const number = index + 1;
    const hasPickup = (number >= 9 && number <= 13) || number >= 20;
    const hasPatrol = (number >= 14 && number <= 18) || number === 21;
    return {
      id: `C1-${String(number).padStart(2, '0')}`,
      title: 'Test delivery', flavour: 'Canal Ward job.', instructions: 'Drive to the marker.',
      minTier: 1, defaultVehicleId: 'city-hatchback', allowVehicleSelection: false, mapPieceIds: ['street'],
      spawn: { x: 54, y: 140, heading: 0 }, payout: 100,
      objective: {
        kind: hasPickup ? 'pickup-delivery' : 'delivery',
        destination: { x: 180, y: number === 3 ? 160 : 140, radius: 12 },
        ...(hasPickup && { pickup: { x: 90, y: 140, radius: 8 } }),
      },
      ...(hasPatrol && { patrol: { startGap: 24, speed: 54.4, captureRadius: 12, captureSeconds: 1.4 } }),
    };
  });
  return { ...chapter, missions };
}

test('the legacy campaign gate accepts 21 jobs and rejects a partial rollout', () => {
  const legacy = legacyCampaign();
  assert.equal(validateChapter(legacy, world), legacy);
  assert.equal(validateChapterOneProgression(legacy, world), legacy);
  const ninth = legacy.missions[8];
  ninth.objective.pickups = [{ id: 'first', ...ninth.objective.pickup }];
  delete ninth.objective.pickup;
  assert.equal(validateChapter(legacy, world), legacy);
  assert.throws(() => validateChapterOneProgression(legacy, world), /\(C1-09\)\.objective\.pickups: requires the redesigned Chapter 1 campaign/);
});

test('the redesigned campaign gate rejects an otherwise schema-valid length-only expansion', () => {
  const expansion = legacyCampaign();
  for (const [index, mission] of expansion.missions.slice(0, 4).entries()) {
    expansion.missions.push({ ...structuredClone(mission), id: `C1-${index + 22}` });
  }
  assert.equal(validateChapter(expansion, world), expansion);
  assert.throws(() => validateChapterOneProgression(expansion, world), /\(C1-07\)\.objective\.destination: place the finish inside an active garage/);
});
