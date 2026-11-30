import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advanceDrivePresentation, drivePresentation, driveShot, setDrivePresentationFraction } from '../src/renderer.mjs';
import { STEP, startDrive, stepDrive } from '../src/simulation.mjs';
import { vehicles } from '../src/vehicles.mjs';

const width = 1200;
const height = 800;
const overlays = { hudBottom: 61, footerTop: 709 };
const segment = {
  spawn: { x: 150, y: 150, heading: 0 }, objective: { kind: 'delivery', destination: { x: 1000, y: 200, radius: 20 } },
};
const arena = { roads: [{ x: 0, y: 0, width: 1200, height: 900 }], obstacles: [] };
const vehicle = vehicles['city-hatchback'];
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test('presentation advances between fixed steps, and a bend carries the camera with the same rendered body', () => {
  const drive = startDrive(segment, arena, vehicle);
  advanceDrivePresentation(drive);
  for (let i = 0; i < 70; i += 1) {
    stepDrive(drive);
    advanceDrivePresentation(drive);
  }
  const before = { ...drive.player };
  stepDrive(drive, { steering: .5 });
  advanceDrivePresentation(drive);
  const raw = { ...drive.player };
  const goal = segment.objective.destination;
  for (const fraction of [0, .25, .75, 1]) {
    setDrivePresentationFraction(drive, fraction);
    const current = drivePresentation(drive);
    near(current.player.x, before.x + (raw.x - before.x) * fraction);
    near(current.player.heading, before.heading + (raw.heading - before.heading) * fraction);
    const shot = driveShot(width, height, drive, goal, overlays, current.lead, false, current);
    near((current.player.x - shot.view.x) * shot.zoom,
      width / 2 - Math.cos(current.player.heading) * 39 * shot.zoom - current.lead.x * shot.zoom);
    assert.deepEqual(drive.player, raw);
  }
});

test('a wrapped heading takes the short arc and a reset clock keeps the last visible pose', () => {
  const drive = startDrive({ ...segment, spawn: { ...segment.spawn, heading: Math.PI - .012 } }, arena, vehicle);
  advanceDrivePresentation(drive);
  stepDrive(drive, { steering: 1 });
  advanceDrivePresentation(drive);
  assert.ok(drive.player.heading < -3);
  setDrivePresentationFraction(drive, .5);
  const paused = drivePresentation(drive);
  assert.ok(Math.abs(Math.PI - paused.player.heading) < .03);
  setDrivePresentationFraction(drive, 0);
  advanceDrivePresentation(drive);
  assert.deepEqual(drivePresentation(drive), paused);
  assert.equal(drive.elapsed, STEP);
  const replay = startDrive(segment, arena, vehicle);
  assert.equal(drivePresentation(replay), undefined);
  advanceDrivePresentation(replay);
  assert.deepEqual(drivePresentation(replay).player, replay.player);
});

test('hard contact interpolates solved poses and recovery uses fresh samples', () => {
  const wall = { ...arena, roads: [{ ...arena.roads[0], width: 290 }] };
  const drive = startDrive(segment, wall, vehicle);
  advanceDrivePresentation(drive);
  for (let i = 0; i < 150 && !drive.impact; i += 1) {
    stepDrive(drive);
    advanceDrivePresentation(drive);
    setDrivePresentationFraction(drive, .5);
  }
  assert.ok(drive.impact);
  assert.equal(drive.damage, vehicle.maxDamage - 1);
  const contactView = drivePresentation(drive).player;
  assert.ok(Math.abs(contactView.x - drive.player.x) < 2);
  assert.ok(contactView.x + vehicle.length / 2 <= 290.05);
  let cleared = false;
  for (let i = 0; i < 180 && !cleared; i += 1) {
    const before = { ...drive.player };
    stepDrive(drive, { steering: -1 });
    advanceDrivePresentation(drive);
    setDrivePresentationFraction(drive, .5);
    const view = drivePresentation(drive).player;
    near(view.x, (before.x + drive.player.x) / 2);
    near(view.y, (before.y + drive.player.y) / 2);
    cleared = drive.clearOfWall > 0 && drive.player.speed > 15;
  }
  assert.ok(cleared);
  assert.equal(drive.damage, vehicle.maxDamage - 1);
});
