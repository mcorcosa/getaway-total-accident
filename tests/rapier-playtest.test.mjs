import assert from 'node:assert/strict';
import test from 'node:test';
import { createGame } from '../src/game-state.mjs';
import { fixtureChapter, fixtureWorld } from '../src/fixture.mjs';
import { PHYSICS_STEP } from '../src/rapier-physics.mjs';
import { newProgress } from '../src/save.mjs';
import { NEUTRAL_INPUT, STEP } from '../src/simulation.mjs';

const content = { world: fixtureWorld, chapter: fixtureChapter, fixture: true };
const mission = fixtureChapter.missions[0];

test('the fixture uses the fixed Rapier attempt, freezes on pause, and creates a fresh world on replay', () => {
  const game = createGame(content, { read: () => newProgress(), write: progress => progress });
  assert.equal(STEP, 1 / 60);
  assert.equal(PHYSICS_STEP, STEP);
  assert.equal(game.dispatch('open', mission.id), true);
  assert.equal(game.dispatch('start'), true);
  const { drive } = game.state.run;
  const initial = drive.groundPhysics.snapshot();
  assert.equal(drive.elapsed, 0);
  for (let i = 0; i < 30; i += 1) game.tick(NEUTRAL_INPUT);
  const moving = drive.groundPhysics.snapshot();
  assert.ok(Math.abs(drive.elapsed - .5) < 1e-10);
  assert.ok(drive.player.speed > 30);
  assert.deepEqual(moving.player.pose, { x: drive.player.x, y: drive.player.y, heading: drive.player.heading });
  assert.equal(game.dispatch('pause'), true);
  for (let i = 0; i < 60; i += 1) game.tick({ right: true });
  assert.deepEqual(drive.groundPhysics.snapshot(), moving);
  assert.equal(game.dispatch('home'), true);
  assert.deepEqual(drive.groundPhysics.snapshot(), moving);
  assert.equal(game.dispatch('open', mission.id), true);
  assert.equal(game.dispatch('start'), true);
  const replay = game.state.run.drive;
  assert.notEqual(replay.groundPhysics, drive.groundPhysics);
  assert.deepEqual(replay.groundPhysics.snapshot(), initial);
  assert.equal(replay.damage, replay.vehicle.maxDamage);
  game.dispatch('pause');
  game.dispatch('home');
});
