import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { gameServer } from '../../scripts/serve.mjs';
import { driveFrame } from '../../src/renderer.mjs';
import { newProgress, SAVE_KEY } from '../../src/save.mjs';
import { launchBrowser, openPage, poll } from './cdp.mjs';
import { legacyChapter, openChapterFixture, openLegacyBonusFixture } from './legacy-bonus-fixture.mjs';

const chapter = JSON.parse(await readFile(new URL('../../src/content/chapter1.json', import.meta.url), 'utf8'));
let browser;
let server;
let origin;
let evidence;
let historicalFixture;

before(async () => {
  const regularOrigin = process.env.GTC_CAMERA_TEST_ORIGIN;
  if (regularOrigin) {
    const url = new URL(regularOrigin);
    url.searchParams.set('observe', '1');
    origin = url.href;
  } else {
    server = gameServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${server.address().port}/?observe=1`;
  }
  if (chapter.missions.length === 25) historicalFixture = await openChapterFixture(legacyChapter(chapter), gameServer);
  browser = await launchBrowser();
  evidence = await mkdtemp(join(tmpdir(), 'gtc-speed-zoom-'));
  console.log(`Browser: ${browser.version} (${browser.executable})`);
  console.log(`Screenshots: ${evidence}`);
});

after(async () => {
  try {
    await browser?.close();
    await historicalFixture?.close();
  } finally {
    if (server?.listening) {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    }
  }
});

const snapshot = page => page.read(() => window.__getawayScene?.());
const object = (view, label) => view.scene.find(node => node.label === label);
const settledZoom = ({ width, height }) => Math.max(1.2, Math.min(2.25, Math.min(width * 1.6, height) / 365));

function zoomRatio(view) {
  return object(view, 'world-camera').zoom / settledZoom(view);
}

function leadAt(view) {
  const { width, height, drive } = view;
  const footerTop = view.controls.find(item => item.id === 'drive:brake').bounds.y - (width < 680 ? 0 : 23);
  const base = driveFrame(width, height, object(view, 'player-car').pose, drive.objective.destination,
    { hudBottom: width < 680 ? 100 : 61, footerTop });
  const camera = object(view, 'world-camera').position;
  const zoom = zoomRatio(view) * base.zoom;
  return {
    x: (width / 2 - camera.x) / zoom - base.view.x - base.view.width / 2,
    y: (height / 2 - camera.y) / zoom - base.view.y - base.view.height / 2,
    zoom,
  };
}

function phase(page, expected, timeout) {
  return poll(async () => (await snapshot(page))?.phase === expected, `phase ${expected}`, timeout);
}

async function seedProgress(page, progress) {
  const time = await page.read((key, value) => {
    localStorage.setItem(key, JSON.stringify(value));
    return performance.timeOrigin;
  }, SAVE_KEY, progress);
  await page.send('Page.reload', { ignoreCache: true });
  await poll(() => page.read(time => performance.timeOrigin !== time, time), 'the authored save to reload');
}

async function enterMission(page, index, campaign = chapter) {
  await phase(page, 'home');
  const { id } = campaign.missions[index];
  if (index > 0) {
    // Unlock the authored mission through its normal save format in this isolated profile.
    await seedProgress(page, { ...newProgress(), cleared: campaign.missions.slice(0, index).map(mission => mission.id) });
    await phase(page, 'home');
    const { controls } = await snapshot(page);
    const { bounds: map } = controls.find(control => control.id === 'story-map');
    const { bounds: pin } = controls.find(control => control.id === `mission:${id}`);
    const x = map.x + map.width / 2;
    const y = map.y + map.height / 2;
    await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: pin.y + pin.height / 2 - y });
    await poll(async () => (await snapshot(page)).controls.some(control =>
      control.id === `mission:${id}` && control.visible && control.enabled), `${id} visible on the Story map`);
  }
  await page.click(`mission:${id}`);
  await phase(page, 'briefing');
  await recordDrivingFrames(page);
  await page.click('card:start');
  await phase(page, 'driving');
}

function recordDrivingFrames(page) {
  return page.read(() => {
    const frames = [];
    window.cameraMotionFrames = frames;
    function record(time) {
      if (window.cameraMotionFrames !== frames) return;
      const view = window.__getawayScene();
      if (view.phase === 'driving') {
        const { player: simulated, pickup } = view.drive;
        const { position: camera, zoom } = view.scene.find(node => node.label === 'world-camera');
        const { pose: player } = view.scene.find(node => node.label === 'player-car');
        const marker = view.scene.find(node => node.visible && /^(world|edge)-(pickup|destination)$/.test(node.label));
        const hudBottom = Math.max(...view.scene.filter(node => node.ancestor === 'driving-hud' && node.label.startsWith('hud:'))
          .map(({ bounds }) => bounds.y + bounds.height));
        const footerTop = view.scene.find(node => node.label === 'driving-controls').bounds.y;
        const controls = view.controls.filter(control => control.id.startsWith('drive:'))
          .map(({ id, bounds, interactive }) => ({ id, bounds, interactive }));
        frames.push({ time, player, simulated, pickup, camera, marker, hudBottom, footerTop, zoom, controls });
      }
      requestAnimationFrame(record);
    }
    requestAnimationFrame(record);
  });
}

function verifyClosePullback(frames, size) {
  const steady = settledZoom(size);
  assert.equal(frames[0].simulated.speed, 0);
  assert.ok(Math.abs(frames[0].zoom / steady - 1.24) < .000001);
  const cruise = frames.findIndex(frame => Math.abs(frame.zoom / steady - 1) < .0001);
  assert.ok(cruise > 4);
  assert.ok(frames.slice(1, cruise + 1).every((frame, index) => frame.zoom <= frames[index].zoom + 1e-9));
}

function verifyMotion(t, frames, index, { width, height }, event, movingRequired = true) {
  assert.ok(index >= 4 && index + 4 < frames.length, `Record live frames on both sides of ${event}`);
  const window = frames.slice(index - 4, index + 5);
  let moving = 0;
  let largestError = 0;
  for (let step = 1; step < window.length; step += 1) {
    const { camera, player, zoom } = window[step];
    const previous = window[step - 1];
    const dx = player.x - previous.player.x;
    const dy = player.y - previous.player.y;
    if (Math.hypot(dx, dy) > 0.5) moving += 1;
    const expectedX = dx + 39 * (Math.cos(player.heading) - Math.cos(previous.player.heading));
    const expectedY = dy + 39 * (Math.sin(player.heading) - Math.sin(previous.player.heading));
    const actualX = (width / 2 - camera.x) / zoom - (width / 2 - previous.camera.x) / previous.zoom;
    const actualY = (height / 2 - camera.y) / zoom - (height / 2 - previous.camera.y) / previous.zoom;
    largestError = Math.max(largestError, zoom * Math.hypot(actualX - expectedX, actualY - expectedY));
  }
  const { time, player, camera } = frames[index];
  const previous = frames[index - 1];
  t.diagnostic(`${event}: ${Math.hypot(camera.x - previous.camera.x, camera.y - previous.camera.y).toFixed(2)}px camera, ` +
    `${Math.hypot(player.x - previous.player.x, player.y - previous.player.y).toFixed(2)} world units, ` +
    `${(time - previous.time).toFixed(1)}ms, ${largestError.toFixed(2)}px follow error`);
  if (movingRequired) assert.ok(moving >= 3, `${event} was exercised while the car moved`);
  assert.ok(largestError < 0.1, `${event}: camera deviated ${largestError.toFixed(2)}px from the moving car`);
}

function verifyMarkerClear(frame, width) {
  const { x, y, width: markerWidth, height } = frame.marker.bounds;
  assert.ok(x >= 0 && x + markerWidth <= width && y > frame.hudBottom && y + height < frame.footerTop,
    `${frame.marker.label} is fully visible between overlays`);
}

function fixedDrivingRegions({ controls, scene }) {
  return {
    controls: controls.filter(control => control.id.startsWith('drive:')).map(({ id, bounds }) => ({ id, bounds })),
    hud: scene.filter(node => node.ancestor === 'driving-hud' && node.label.startsWith('hud:'))
      .map(({ label, bounds }) => ({ label, bounds })),
  };
}

async function turnRight(page, target) {
  await page.key('ArrowDown', 'rawKeyDown');
  const car = await poll(async () => {
    const { player } = (await snapshot(page)).drive;
    return player.speed === 0 && player;
  }, 'the car to brake at the junction');
  const heading = Math.atan2(target.y - car.y, target.x - car.x);
  await page.key('ArrowRight', 'rawKeyDown');
  try {
    await page.read(heading => new Promise((resolve, reject) => {
      const deadline = performance.now() + 3500;
      function check(time) {
        const delta = window.cameraMotionFrames.at(-1).simulated.heading - heading;
        if (Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) < .065) resolve();
        else if (time >= deadline) reject(new Error('The braked car did not face the next street'));
        else requestAnimationFrame(check);
      }
      requestAnimationFrame(check);
    }), heading);
  } finally {
    await page.key('ArrowRight', 'keyUp');
    await page.key('ArrowDown', 'keyUp');
  }
}

async function pressBrake(page, mobile) {
  if (!mobile) {
    await page.key('ArrowDown', 'rawKeyDown');
    return () => page.key('ArrowDown', 'keyUp');
  }
  const point = { ...await page.center('drive:brake'), id: 1 };
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  return () => page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

for (const size of [{ width: 320, height: 568, mobile: true }, { width: 390, height: 600, mobile: true },
  { width: 1200, height: 800 }]) {
  const name = `${size.width}×${size.height}`;
  test(`${name} zooms closer with real braking and wider when the car picks up speed`, { timeout: 15000 }, async t => {
    const page = await openPage(browser.connection, origin, size);
    t.after(() => page.close());
    await enterMission(page, 0);
    const cruise = await poll(async () => {
      const view = await snapshot(page);
      return view.drive.player.speed === 116 && Math.abs(zoomRatio(view) - 1) < .0001 && view;
    }, 'steady cruise framing');
    const out = suffix => join(evidence, `${size.width}-${suffix}.png`);
    await page.screenshot(out('cruise'));
    const release = await pressBrake(page, size.mobile);
    let stopped;
    try {
      stopped = await poll(async () => {
        const view = await snapshot(page);
        return view.input.brake && view.drive.player.speed === 0 && Math.abs(zoomRatio(view) - 1.24) < .000001 && view;
      }, 'the camera to settle at the closer stopped scale', 2300);
      await page.screenshot(out('stopped'));
      assert.ok(zoomRatio(stopped) <= 1.2401);
    } finally {
      await release();
    }
    const resumed = await poll(async () => {
      const view = await snapshot(page);
      return !view.input.brake && view.drive.player.speed === 116 && Math.abs(zoomRatio(view) - 1) < .0001 && view;
    }, 'automatic acceleration to restore the wide scale', 2300);
    assert.deepEqual(fixedDrivingRegions(cruise), fixedDrivingRegions(stopped));
    assert.deepEqual(fixedDrivingRegions(stopped), fixedDrivingRegions(resumed));
    const frames = await page.read(() => window.cameraMotionFrames);
    const scale = settledZoom(size);
    const braking = frames.findIndex((frame, i) => frames[i - 1]?.simulated.speed === 116 && frame.simulated.speed < 116);
    const stop = frames.findIndex((frame, i) => i > braking && frame.simulated.speed === 0);
    const tookOff = frames.findIndex((frame, i) => i > stop && frame.simulated.speed > 0);
    const slow = frames.find((frame, i) => i > braking && i < stop && frame.simulated.speed <= 24);
    assert.ok(slow && slow.simulated.speed > 0, 'the recorder includes the moving crawl');
    assert.ok(slow.zoom / scale > 1.13 && slow.zoom / scale < 1.24);
    assert.ok(braking > 4 && stop > braking && tookOff > stop);
    const settled = frames.find((frame, i) => i >= stop && frame.zoom / scale >= 1.239);
    const wideAgain = frames.find((frame, i) => i >= tookOff && frame.zoom / scale <= 1.0001);
    assert.ok(settled && wideAgain);
    for (let i = braking; i < frames.length; i += 1) {
      const frame = frames[i];
      const change = (frame.zoom - frames[i - 1].zoom) / scale;
      assert.ok(Math.abs(change) < .045, `jump of ${change.toFixed(4)}×`);
      assert.ok(i < tookOff ? change >= -1e-8 : change <= 1e-8, `zoom reversed at frame ${i}`);
      verifyMarkerClear(frame, size.width);
    }
    verifyMotion(t, frames, braking, size, 'brake zoom with fixed follow');
    t.diagnostic(`Cruise ${zoomRatio(cruise).toFixed(3)}×, crawl ${slow.simulated.speed.toFixed(1)} at ${(slow.zoom / scale).toFixed(3)}×, ` +
      `stopped ${zoomRatio(stopped).toFixed(3)}×, close in ${(settled.time - frames[braking].time).toFixed(0)}ms, ` +
      `wide after ${(wideAgain.time - frames[tookOff].time).toFixed(0)}ms of reacceleration`);
    assert.deepEqual(page.errors, []);
  });

  test(`${name} follows C1-01 smoothly as the road marker replaces the edge cue`, { timeout: 24000 }, async t => {
    const page = await openPage(browser.connection, origin, size);
    t.after(() => page.close());
    await enterMission(page, 0);
    await page.screenshot(join(evidence, `${size.width}-launch.png`));
    await poll(async () => (await snapshot(page))?.phase === 'success', 'C1-01 to clear hands-off', 15000);
    const frames = await page.read(() => window.cameraMotionFrames);
    const steady = settledZoom(size);
    assert.ok(frames[0].zoom / steady >= 1.235 && frames[0].zoom / steady <= 1.2401, 'the first camera frame starts close');
    assert.ok(frames[0].controls.length >= 3 && frames[0].controls.every(control => control.interactive));
    const settled = frames.findIndex(frame => Math.abs(frame.zoom / steady - 1) < .0001);
    const launchTime = frames[settled].time - frames[0].time;
    assert.ok(launchTime >= 950 && launchTime <= 1550, `launch took ${launchTime.toFixed(1)}ms`);
    assert.ok(frames.slice(1, settled + 1).every((frame, index) => frame.zoom <= frames[index].zoom + 1e-9));
    assert.ok(frames.slice(0, settled + 1).every(frame => frame.zoom >= steady - 1e-9));
    assert.deepEqual(frames[settled].controls, frames[0].controls, 'the launch keeps input hit regions fixed');
    t.diagnostic(`Launch ${(frames[0].zoom / steady).toFixed(3)}× steady, settled at ${launchTime.toFixed(0)}ms`);
    assert.equal(frames[0].marker?.label, 'edge-destination');
    const reveal = frames.findIndex(frame => frame.marker?.label === 'world-destination');
    verifyMotion(t, frames, reveal, size, 'road-marker reveal');
    const marker = frames[reveal].marker;
    const previousCue = frames[reveal - 1].marker;
    const shift = Math.hypot(marker.position.x - previousCue.position.x, marker.position.y - previousCue.position.y);
    const a = frames[reveal - 1].camera;
    const b = frames[reveal].camera;
    assert.ok(shift <= Math.hypot(a.x - b.x, a.y - b.y) + .2, `The indicator moved ${shift.toFixed(2)}px at reveal`);
    verifyMarkerClear(frames[reveal], size.width);
    assert.deepEqual(page.errors, []);
  });

  test(`${name} follows the 21-job C1-12 through a real pickup and destination change`, { timeout: 39000 }, async t => {
    const campaign = historicalFixture?.chapter ?? chapter;
    const page = await openPage(browser.connection, historicalFixture?.origin ?? origin, size);
    t.after(() => page.close());
    await enterMission(page, 11, campaign);
    const { pickup, destination } = campaign.missions[11].objective;
    await poll(async () => (await snapshot(page)).drive.player.y >= pickup.y - 42, 'the authored far cross street', 18000);
    await turnRight(page, pickup);
    await poll(async () => {
      const { drive } = await snapshot(page);
      return drive.pickup && drive.player.x < pickup.x - 12;
    }, 'the package to be collected by the westbound car');
    await poll(async () => (await snapshot(page)).drive.player.x <= destination.x + 42, 'the westbound car to approach the second turn');
    await turnRight(page, destination);
    await poll(async () => (await snapshot(page))?.phase === 'success', 'C1-12 to clear after the second right turn');
    const frames = await page.read(() => window.cameraMotionFrames);
    const switched = frames.findIndex(frame => frame.pickup);
    assert.equal(frames[switched - 1]?.marker?.label, 'world-pickup');
    assert.match(frames[switched]?.marker?.label, /^(world|edge)-destination$/);
    verifyMotion(t, frames, switched, size, 'pickup-to-destination change');
    verifyMarkerClear(frames[switched], size.width);
    const reveal = frames.findIndex((frame, i) => i > switched && frame.marker?.label === 'world-destination' &&
      frames[i - 1].marker?.label === 'edge-destination');
    if (frames[switched].marker.label === 'edge-destination') {
      verifyMotion(t, frames, reveal, size, 'destination reveal after pickup', false);
      verifyMarkerClear(frames[reveal], size.width);
    }
    assert.deepEqual(page.errors, []);
  });
}

test('the speed zoom keeps the destination legible through the first braked bend', { timeout: 30000 }, async t => {
  const size = { width: 390, height: 600, mobile: true };
  const page = await openPage(browser.connection, origin, size);
  t.after(() => page.close());
  const firstBend = chapter.missions[1].spawn.x !== chapter.missions[1].objective.destination.x ? 2 : 3;
  await enterMission(page, firstBend);
  const { id, objective: { destination } } = chapter.missions[firstBend];
  await poll(async () => (await snapshot(page)).drive.player.y <= destination.y + 42,
    `${id} to reach the first bend`, 17000);
  await turnRight(page, destination);
  await page.screenshot(join(evidence, '390-first-bend.png'));
  await poll(async () => (await snapshot(page)).phase === 'success', `${id} to finish after the bend`);
  const frames = await page.read(() => window.cameraMotionFrames);
  const firstTurn = frames.findIndex(frame => frame.simulated.speed === 0 && frame.player.heading > -1.5);
  const turnEnd = frames.findIndex((frame, i) => i > firstTurn && frame.simulated.speed > 2);
  assert.ok(firstTurn > 4 && turnEnd > firstTurn + 10);
  for (const frame of frames.slice(firstTurn - 4, turnEnd + 5)) verifyMarkerClear(frame, size.width);
  const zoomAtTurn = frames[turnEnd - 1].zoom / settledZoom(size);
  assert.ok(zoomAtTurn > 1.23 && zoomAtTurn <= 1.2401);
  verifyMotion(t, frames, firstTurn + 5, size, 'first braked bend with a closer camera', false);
  t.diagnostic(`First bend reached ${(zoomAtTurn).toFixed(3)}× before accelerating and clearing ${id}`);
  assert.deepEqual(page.errors, []);
});

test('a goal near the HUD stays an edge cue through braking and reveals at its actual world point', { timeout: 27000 }, async t => {
  const size = { width: 390, height: 600, mobile: true };
  const page = await openPage(browser.connection, origin, size);
  t.after(() => page.close());
  await enterMission(page, 0);
  await poll(async () => (await snapshot(page)).drive.player.y <= 410, 'C1-01 to approach the former world marker handoff', 15000);
  const release = await pressBrake(page, true);
  let stopped;
  try {
    stopped = await poll(async () => {
      const view = await snapshot(page);
      return view.drive.player.speed === 0 && Math.abs(zoomRatio(view) - 1.24) < .000001 && view;
    }, 'the closest camera at the former handoff');
    assert.ok(stopped.drive.player.y > 355 && stopped.drive.player.y < 382);
    assert.equal(object(stopped, 'edge-destination').visible, true);
    assert.equal(object(stopped, 'world-destination').visible, false);
    await page.screenshot(join(evidence, '390-close-edge-cue.png'));
  } finally {
    await release();
  }
  const onRoad = await poll(async () => {
    const view = await snapshot(page);
    return object(view, 'world-destination').visible && view;
  }, 'the car to reach a safe world marker position');
  await page.screenshot(join(evidence, '390-true-world-marker.png'));
  const goal = chapter.missions[0].objective.destination;
  const camera = object(onRoad, 'world-camera').position;
  const zoom = zoomRatio(onRoad) * settledZoom(size);
  const mark = object(onRoad, 'world-destination');
  const offset = Math.hypot(mark.position.x - camera.x - goal.x * zoom, mark.position.y - camera.y - goal.y * zoom);
  assert.ok(offset < .03, `the world marker is ${offset.toFixed(3)}px from the authored goal`);
  const frames = await page.read(() => window.cameraMotionFrames);
  const firstWorld = frames.findIndex(frame => frame.marker?.label === 'world-destination');
  assert.ok(firstWorld > 0 && frames[firstWorld].player.y < stopped.drive.player.y);
  assert.ok(frames.slice(0, firstWorld).every(frame => frame.marker?.label === 'edge-destination'));
  assert.ok(frames.slice(firstWorld).every(frame => frame.marker?.label === 'world-destination'));
  const after = frames[firstWorld];
  const before = frames[firstWorld - 1];
  const delta = after.marker.position.y - before.marker.position.y;
  const growth = after.camera.y + goal.y * after.zoom - before.camera.y - goal.y * before.zoom;
  assert.ok(Math.abs(delta) <= Math.abs(growth) + .3, `marker handoff moved ${delta.toFixed(2)}px for ${growth.toFixed(2)}px of projection`);
  verifyMarkerClear(after, size.width);
  assert.deepEqual(page.errors, []);
  t.diagnostic(`Parked at y${stopped.drive.player.y.toFixed(2)} with the edge cue. World marker offset ${offset.toFixed(3)}px after the reveal.`);
});

test('an early launch pauses and resizes in place, then starts close on replay', { timeout: 34000 }, async t => {
  const size = { width: 390, height: 600, mobile: true };
  const page = await openPage(browser.connection, origin, size);
  t.after(() => page.close());
  await enterMission(page, 0);
  await page.press('Escape');
  await phase(page, 'pause');
  const paused = await snapshot(page);
  const firstLaunch = await page.read(() => window.cameraMotionFrames[0]);
  assert.equal(firstLaunch.simulated.speed, 0);
  assert.ok(Math.abs(firstLaunch.zoom / settledZoom(size) - 1.24) < .000001);
  const pausedZoom = zoomRatio(paused);
  assert.ok(pausedZoom > 1.20 && pausedZoom <= 1.2401);
  await delay(310);
  const held = await snapshot(page);
  assert.equal(zoomRatio(held), pausedZoom);
  assert.deepEqual(object(held, 'player-car').pose, object(paused, 'player-car').pose);
  for (const [width, height] of [[320, 568], [390, 600]]) {
    await page.send('Emulation.setDeviceMetricsOverride', {
      width, height, mobile: true, deviceScaleFactor: 1, screenWidth: width, screenHeight: height,
    });
    const resized = await poll(async () => {
      const view = await snapshot(page);
      return view.width === width && view.height === height && view;
    }, 'paused camera to resize');
    assert.equal(resized.phase, 'pause');
    assert.deepEqual(resized.drive.player, paused.drive.player);
    assert.deepEqual(object(resized, 'player-car').pose, object(paused, 'player-car').pose);
    assert.ok(Math.abs(zoomRatio(resized) - pausedZoom) < .0001);
  }
  await page.press('Escape');
  await phase(page, 'driving');
  assert.ok(zoomRatio(await snapshot(page)) <= pausedZoom + 1e-9);
  await poll(async () => Math.abs(zoomRatio(await snapshot(page)) - 1) < .0001, 'resumed launch to settle');
  await poll(async () => (await snapshot(page)).phase === 'success', 'the first mission to clear hands-off', 14000);
  await page.click('card:bank');
  await phase(page, 'home');
  await page.click('mission:C1-01');
  await phase(page, 'briefing');
  await recordDrivingFrames(page);
  await page.click('card:start');
  await phase(page, 'driving');
  const replay = await snapshot(page);
  assert.equal(replay.run.bonus, false);
  await poll(async () => Math.abs(zoomRatio(await snapshot(page)) - 1) < .0001, 'the replay to reach cruise zoom');
  const frames = await page.read(() => window.cameraMotionFrames);
  verifyClosePullback(frames, size);
  await writeFile(join(evidence, '390-replay-pose-scale.json'), JSON.stringify(frames.map(({
    time, zoom, player, simulated, camera,
  }) => ({ time, zoom, player, simulated, camera })), null, 2));
  assert.deepEqual(page.errors, []);
});

test('the isolated legacy C1-15 bonus starts close and banks on completion', { timeout: 18000 }, async t => {
  const size = { width: 390, height: 600, mobile: true };
  const fixture = await openLegacyBonusFixture(chapter, gameServer);
  t.after(() => fixture.close());
  const page = await openPage(browser.connection, fixture.origin, size);
  t.after(() => page.close());
  await phase(page, 'home');
  const { id, payout, bonus } = fixture.chapter.missions[14];
  await seedProgress(page, {
    ...newProgress('city-hatchback'), cleared: fixture.chapter.missions.slice(0, 15).map(mission => mission.id),
    pending: { missionId: id, vehicleId: 'city-hatchback', haul: payout, damage: 3, firstClear: true },
  });
  await phase(page, 'success');
  await page.click('card:bonus');
  await phase(page, 'bonus-briefing');
  await recordDrivingFrames(page);
  await page.click('card:start');
  await phase(page, 'driving');
  const started = await snapshot(page);
  assert.equal(started.run.bonus, true);
  await poll(async () => Math.abs(zoomRatio(await snapshot(page)) - 1) < .0001, 'the bonus launch to settle');
  await phase(page, 'home', 12000);
  verifyClosePullback(await page.read(() => window.cameraMotionFrames), size);
  assert.equal((await snapshot(page)).progress.bank, payout + bonus.payout);
  assert.deepEqual(page.errors, []);
});

test('pause and resize preserve an in-progress braking zoom', { timeout: 15000 }, async t => {
  const page = await openPage(browser.connection, origin, { width: 390, height: 600, mobile: true });
  t.after(() => page.close());
  await enterMission(page, 0);
  await poll(async () => {
    const view = await snapshot(page);
    return view.drive.player.speed === 116 && Math.abs(zoomRatio(view) - 1) < .0001;
  }, 'the opening to reach cruise framing');
  await page.key('ArrowDown', 'rawKeyDown');
  await poll(async () => zoomRatio(await snapshot(page)) > 1.07, 'braking zoom to begin');
  await page.press('Escape');
  await phase(page, 'pause');
  await page.key('ArrowDown', 'keyUp');
  const paused = await snapshot(page);
  const pausedZoom = zoomRatio(paused);
  assert.ok(pausedZoom > 1.07 && pausedZoom < 1.22);
  await page.send('Emulation.setDeviceMetricsOverride', {
    width: 320, height: 568, mobile: true, deviceScaleFactor: 1, screenWidth: 320, screenHeight: 568,
  });
  await poll(async () => (await snapshot(page)).width === 320, 'paused viewport to resize');
  await delay(310);
  const resized = await snapshot(page);
  assert.equal(resized.phase, 'pause');
  assert.deepEqual(resized.drive.player, paused.drive.player);
  assert.ok(Math.abs(zoomRatio(resized) - pausedZoom) < .000001);
  await page.press('Escape');
  await phase(page, 'driving');
  await poll(async () => {
    const view = await snapshot(page);
    return !view.input.brake && view.drive.player.speed === 116 && Math.abs(zoomRatio(view) - 1) < .0001;
  }, 'reacceleration to restore wide framing after pause');
  assert.deepEqual(page.errors, []);
});

test('Reduced Motion starts at settled zoom with first-frame driving input', { timeout: 16000 }, async t => {
  const page = await openPage(browser.connection, origin, { width: 390, height: 600, mobile: true });
  t.after(() => page.close());
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await enterMission(page, 0);
  const initial = await snapshot(page);
  assert.ok(Math.abs(zoomRatio(initial) - 1) < .0001);
  await page.key('ArrowDown', 'rawKeyDown');
  try {
    const braked = await poll(async () => {
      const view = await snapshot(page);
      return view.input.brake && view.drive.player.speed === 0 && view;
    }, 'the live brake to stop during the opening interval');
    assert.ok(Math.abs(zoomRatio(braked) - 1) < .0001);
  } finally {
    await page.key('ArrowDown', 'keyUp');
  }
  assert.deepEqual(page.errors, []);
});

test('a real full-speed touch slide leads toward travel and settles without a follow jump', { timeout: 15000 }, async t => {
  const page = await openPage(browser.connection, origin, { width: 390, height: 600, mobile: true });
  t.after(() => page.close());
  await enterMission(page, 0);
  await poll(async () => {
    const view = await snapshot(page);
    return view.drive.player.speed === 116 && Math.abs(zoomRatio(view) - 1) < .0001;
  }, 'opening drive to reach speed and settled zoom');
  const finger = { ...await page.center('drive:right-zone'), id: 1 };
  const touch = (type, points) => page.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  await touch('touchStart', [finger]);
  let slide;
  try {
    slide = await poll(async () => {
      const view = await snapshot(page);
      const { player } = view.drive;
      const lead = leadAt(view);
      return Math.abs(player.heading - player.travelHeading) > .24 && Math.hypot(lead.x, lead.y) >= 1 && view;
    }, 'a real touch slide to produce measurable travel lead', 1700);
  } finally {
    await touch('touchEnd', []);
  }
  const lead = leadAt(slide);
  assert.deepEqual(slide.input, { left: false, right: true, brake: false, steering: 1 });
  const { heading, travelHeading } = slide.drive.player;
  const sensible = lead.x * (Math.cos(travelHeading) - Math.cos(heading)) +
    lead.y * (Math.sin(travelHeading) - Math.sin(heading));
  assert.ok(sensible > 0);
  assert.ok(Math.hypot(lead.x, lead.y) <= 4.31);
  assert.equal(slide.drive.damage, 3);
  verifyMarkerClear({ ...slide, marker: slide.scene.find(node =>
    node.visible && /^(world|edge)-destination$/.test(node.label)), hudBottom: 100,
  footerTop: slide.controls.find(control => control.id === 'drive:brake').bounds.y }, 390);
  const recovered = await poll(async () => {
    const view = await snapshot(page);
    const lead = leadAt(view);
    return Math.hypot(lead.x, lead.y) < .04 && view;
  }, 'travel lead to damp back to neutral', 1600);
  assert.deepEqual(recovered.input, { left: false, right: false, brake: false, steering: 0 });
  assert.equal(recovered.drive.damage, 3);
  assert.ok(zoomRatio(recovered) >= 1 && zoomRatio(recovered) < 1.14);
  t.diagnostic(`Measured ${(Math.hypot(lead.x, lead.y) * lead.zoom).toFixed(2)} px of world lead during a real slide`);
  assert.deepEqual(page.errors, []);
});
