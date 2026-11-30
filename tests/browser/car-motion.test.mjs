import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { advanceCarMotion, readCarMotion } from '../../src/car-motion.mjs';
import { STEP, startDrive, stepDrive } from '../../src/simulation.mjs';
import { vehicles } from '../../src/vehicles.mjs';
import { makeMap } from '../../src/world.mjs';
import { launchBrowser, openPage, poll } from './cdp.mjs';

const liveOrigin = process.env.GTC_LIVE_MOTION_ORIGIN;
const car = vehicles['city-hatchback'];
const closeTo = (a, b, tolerance = .002) => assert.ok(Math.abs(a - b) <= tolerance, `${a} vs ${b}`);

test('Car motion samples each real skid contact once and recovers while holding the turn', async t => {
  const [chapter, world] = await Promise.all(['chapter1', 'world'].map(async file =>
    JSON.parse(await readFile(new URL(`../../src/content/${file}.json`, import.meta.url)))));
  const mission = chapter.missions[0];
  const map = makeMap(world, mission.mapPieceIds, { driveOnLand: true });
  for (const steering of [-1, 1]) {
    const drive = startDrive(mission, map, car);
    function step(input) {
      const previous = drive.skidMarks.at(-1);
      stepDrive(drive, input, STEP);
      advanceCarMotion(drive, input, previous, STEP);
      const frame = readCarMotion(drive);
      advanceCarMotion(drive, input, previous, STEP);
      assert.deepEqual(readCarMotion(drive), frame, 'a repeated tick cannot age or add smoke');
      return frame;
    }
    let buzz = 0;
    for (let i = 0; i < 60; i += 1) {
      const frame = step({ steering: 0 });
      assert.deepEqual([frame.lean, frame.puffs.length], [0, 0]);
      buzz = Math.max(buzz, Math.hypot(frame.x, frame.y));
    }
    assert.ok(buzz > .15 && buzz < .24);
    let onset;
    let peak;
    let recovery;
    let firstPuffs;
    for (let i = 1; i <= 27; i += 1) {
      const frame = step({ steering, touchSteering: true });
      if (frame.lean !== 0) {
        onset ??= i * STEP;
        if (!peak || frame.scaleY < peak.scaleY) peak = { ...frame, at: i * STEP, pace: drive.player.speed / car.speed };
        const outside = -steering * car.width * .34;
        closeTo(frame.y + frame.scaleY * outside, outside);
      } else if (onset) recovery ??= i * STEP;
      if (firstPuffs === undefined && frame.puffs.length) {
        firstPuffs = i * STEP;
        const { tracks } = drive.skidMarks.at(-1);
        assert.equal(tracks.length, 2);
        assert.deepEqual(frame.puffs.map(({ x, y }) => ({ x, y })), tracks.map(({ end }) => end));
        const reduced = readCarMotion(drive, true);
        assert.deepEqual([reduced.x, reduced.y, reduced.scaleY, reduced.lean], [0, 0, 1, 0]);
        assert.ok(reduced.puffs.every((puff, index) => puff.alpha < frame.puffs[index].alpha));
      }
    }
    assert.ok(onset >= .04 && onset <= .07 && peak?.scaleY <= .86 && recovery <= .34 && firstPuffs < .14);
    for (let i = 0; i < 24; i += 1) step({ brake: true });
    assert.equal(readCarMotion(drive).puffs.length, 0);
    assert.deepEqual(readCarMotion(startDrive(mission, map, car)), { x: 0, y: 0, scaleY: 1, lean: 0, puffs: [] });
    t.diagnostic(`${steering < 0 ? 'left' : 'right'}: first lean ${Math.round(onset * 1000)}ms, peak ${Math.round(peak.at * 1000)}ms at ${peak.pace.toFixed(3)} pace, ` +
      `Y ${peak.y.toFixed(4)}u, scale ${peak.scaleY.toFixed(2)}, level ${Math.round(recovery * 1000)}ms, first rear pair ${Math.round(firstPuffs * 1000)}ms, buzz ${buzz.toFixed(4)}u`);
  }
});

const scene = page => page.read(() => {
  const view = window.__getawayScene?.();
  if (!view) return undefined;
  const labels = new Set(['world-camera', 'player-car', 'car-lean-underside', 'tire-smoke', 'engine-smoke']);
  view.scene = view.scene.filter(item => labels.has(item.label) || item.label.startsWith('city-hatchback') ||
    item.ancestor === 'tire-smoke' || item.ancestor === 'engine-smoke');
  return view;
});
const node = (view, label) => view.scene.find(item => item.label === label);
const phase = (page, name) => poll(async () => {
  const view = await scene(page);
  return view?.phase === name && view;
}, name);
const contact = (page, type, touchPoints = []) => page.send('Input.dispatchTouchEvent', { type, touchPoints });

async function drive(page) {
  await phase(page, 'home');
  await page.click('mission:C1-01');
  await phase(page, 'briefing');
  await page.click('card:start');
  await phase(page, 'driving');
  return poll(async () => {
    const view = await scene(page);
    return node(view, 'city-hatchback-body')?.visible && view;
  }, 'the clean City Hatchback');
}

function geometry(view) {
  const { player, damage } = view.drive;
  const { position: camera, zoom } = node(view, 'world-camera');
  const { position: root, pose: rendered, ancestor } = node(view, 'player-car');
  const body = node(view, 'city-hatchback-body');
  assert.equal(body?.ancestor, 'player-car', `Expected the healthy live texture in ${view.phase} at ${damage} pips, ` +
    `pose ${JSON.stringify(player)}, scene ${view.scene.filter(item => item.label.startsWith('city-hatchback')).map(item => item.label)}`);
  assert.equal(ancestor, 'world-camera');
  closeTo(root.x, camera.x + rendered.x * zoom);
  closeTo(root.y, camera.y + rendered.y * zoom);
  const distance = Math.hypot(rendered.x - player.x, rendered.y - player.y);
  assert.ok(distance <= player.speed * STEP + .002, `Rendered car trails the simulation by ${distance} world units`);
  const turn = rendered.heading - player.heading;
  assert.ok(Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) <= car.turn * STEP + .002);
  const sin = Math.sin(rendered.heading);
  const cos = Math.cos(rendered.heading);
  const x = (body.position.x - root.x) / zoom;
  const y = (body.position.y - root.y) / zoom;
  const scale = Math.abs(sin) > Math.abs(cos)
    ? (body.bounds.width / zoom - 22.5 * Math.abs(cos)) / (13.5 * Math.abs(sin))
    : (body.bounds.height / zoom - 22.5 * Math.abs(sin)) / (13.5 * Math.abs(cos));
  const tires = view.scene.filter(item => item.visible && item.ancestor === 'tire-smoke').map(item => ({
    x: (item.position.x - camera.x) / zoom, y: (item.position.y - camera.y) / zoom,
  }));
  return { scale, x: x * cos + y * sin, y: -x * sin + y * cos, underside: node(view, 'car-lean-underside').visible,
    engineSmoke: node(view, 'engine-smoke').visible,
    tires, zoom, damage, heading: rendered.heading, pace: player.speed / car.speed };
}

async function steer(page, mobile, direction) {
  if (!mobile) {
    const key = direction > 0 ? 'ArrowRight' : 'ArrowLeft';
    await page.key(key, 'rawKeyDown');
    return () => page.key(key, 'keyUp');
  }
  const side = direction > 0 ? 'right' : 'left';
  const finger = { ...await page.center(`drive:${side}-zone`), id: 1 };
  await contact(page, 'touchStart', [finger]);
  assert.deepEqual((await scene(page)).input, { left: direction < 0, right: direction > 0, brake: false, steering: direction });
  return () => contact(page, 'touchEnd', [finger]);
}

const sample = async page => geometry(await scene(page));
const fullSpeed = page => poll(async () => (await scene(page)).drive.player.speed >= car.speed * .99, 'native highway pace');

async function pauseResizeReplay(page, width, height) {
  const paused = await phase(page, 'pause');
  const frame = geometry(paused);
  assert.ok(frame.tires.length > 0);
  await delay(360);
  assert.deepEqual(await sample(page), frame);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 960, height: 720, deviceScaleFactor: 1, mobile: false });
  const resized = await poll(async () => {
    const view = await scene(page);
    return view.width === 960 && view.height === 720 && view;
  }, 'a resized paused scene');
  assert.deepEqual(resized.drive.player, paused.drive.player);
  const afterResize = geometry(resized);
  assert.equal(afterResize.tires.length, frame.tires.length);
  for (const [i, puff] of afterResize.tires.entries()) {
    closeTo(puff.x, frame.tires[i].x);
    closeTo(puff.y, frame.tires[i].y);
  }
  closeTo(afterResize.scale, frame.scale);
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await poll(async () => {
    const view = await scene(page);
    return view.phase === 'pause' && view.width === width && view.height === height;
  }, 'the restored paused viewport');
  await page.press('Escape');
  await phase(page, 'driving');
  await poll(async () => (await sample(page)).tires.length === 0, 'the resumed trail to dissipate');
  await page.press('Escape');
  await phase(page, 'pause');
  await page.click('card:home');
  const fresh = geometry(await drive(page));
  closeTo(fresh.scale, 1);
  assert.equal(fresh.underside, false);
  assert.deepEqual(fresh.tires, []);
}

async function faceWhileBraked(page, heading) {
  await page.key('ArrowDown', 'rawKeyDown');
  await poll(async () => (await scene(page)).drive.player.speed === 0, 'a complete brake stop');
  await page.key('ArrowRight', 'rawKeyDown');
  try {
    await page.read(target => new Promise((resolve, reject) => {
      const deadline = performance.now() + 4000;
      function sample(time) {
        const delta = window.__getawayScene().drive.player.heading - target;
        if (Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) < .045) resolve(true);
        else if (time > deadline) reject(new Error(`Stopped steering missed ${target} radians`));
        else requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    }), heading);
    const stopped = await scene(page);
    assert.equal(stopped.drive.player.speed, 0);
    assert.equal(node(stopped, 'car-lean-underside').visible, false);
    assert.equal(node(stopped, 'tire-smoke').visible, false);
  } finally {
    await page.key('ArrowRight', 'keyUp');
    await page.key('ArrowDown', 'keyUp');
  }
}

async function verifyDamageSmoke(page, evidence) {
  await poll(async () => (await scene(page)).drive.player.y <= 1352, 'the opening frontage');
  await faceWhileBraked(page, 0);
  let previousPuffs = 0;
  for (const [damage, stage] of [[2, 'damaged'], [1, 'critical']]) {
    const hit = await poll(async () => {
      const view = await scene(page);
      return view.drive.damage === damage && node(view, `city-hatchback-${stage}-body`)?.visible && view;
    }, `the real ${stage} impact`);
    assert.equal(node(hit, 'tire-smoke').visible, false);
    assert.equal(node(hit, 'engine-smoke').visible, true);
    const engine = hit.scene.filter(item => item.visible && item.ancestor === 'engine-smoke');
    assert.ok(engine.length > previousPuffs);
    previousPuffs = engine.length;
    await page.screenshot(join(evidence, `hood-smoke-${stage}-1200x800.png`));
    if (damage === 2) await faceWhileBraked(page, Math.PI - .10);
  }
}

test('Live Canal Ward car motion follows real steering and honors Reduced Motion', { skip: !liveOrigin, timeout: 90000 }, async t => {
  const url = new URL('?observe=1', liveOrigin).href;
  const evidence = await mkdtemp(join(await realpath(tmpdir()), 'gtc-car-motion-evidence-'));
  const browser = await launchBrowser();
  t.after(() => browser.close());
  t.diagnostic(`Screenshots: ${evidence}`);
  for (const [width, height, direction, reduced, freeze] of [[320, 568, -1, false], [320, 568, 1, false],
    [390, 600, 1, false], [1200, 800, 1, false], [1200, 800, -1, false], [1200, 800, 1, false, true], [390, 600, -1, true]]) {
    const mobile = width < 680;
    const page = await openPage(browser.connection, url, { width, height, mobile });
    const key = `${width}x${height}-${direction < 0 ? 'left' : 'right'}${reduced ? '-reduced' : ''}${freeze ? '-pause' : ''}`;
    try {
      if (reduced) await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await drive(page);
      await fullSpeed(page);
      const flat = await poll(async () => {
        const frame = await sample(page);
        return (reduced || Math.hypot(frame.x, frame.y) > .13) && frame;
      }, 'native-speed body response');
      assert.ok(Math.hypot(flat.x, flat.y) < .24);
      closeTo(flat.scale, 1);
      assert.equal(flat.underside, false);
      assert.deepEqual(flat.tires, []);
      if (!reduced) await page.screenshot(join(evidence, `flat-${key}.png`));
      const brake = mobile ? { ...await page.center('drive:brake'), id: 2 } : undefined;
      const lift = await steer(page, mobile, direction);
      const turn = await poll(async () => {
        const frame = await sample(page);
        return frame.tires.length >= 2 && (reduced || frame.scale < .88) && frame;
      }, 'the rear smoke and turn pose');
      assert.equal(turn.damage, car.maxDamage);
      if (freeze) {
        await page.press('Escape');
        await page.screenshot(join(evidence, `turn-${key}.png`));
      } else {
        const capture = page.screenshot(join(evidence, `turn-${key}.png`));
        await lift();
        assert.deepEqual((await scene(page)).input, { left: false, right: false, brake: false, steering: 0 });
        if (mobile) await contact(page, 'touchStart', [brake]);
        else await page.key('ArrowDown', 'rawKeyDown');
        await capture;
      }
      assert.equal(turn.engineSmoke, false);
      const liftedGap = (car.width * .48 * (1 - turn.scale) + Math.abs(turn.y)) * turn.zoom;
      if (reduced) {
        closeTo(turn.scale, 1);
        closeTo(Math.hypot(turn.x, turn.y), 0);
        assert.equal(turn.underside, false);
      } else {
        assert.ok(turn.scale >= .829 && turn.scale <= .88 && direction * turn.y < -.4);
        assert.equal(turn.underside, true);
        assert.ok(liftedGap >= 1 && liftedGap < 4, `Unexpected lifted-side clearance ${liftedGap} CSS px`);
      }
      if (freeze) {
        // Freeze the same fixed-step particle frame through a viewport rebuild, then replay.
        await pauseResizeReplay(page, width, height);
        await lift();
        await verifyDamageSmoke(page, evidence);
      } else {
        const recovered = await poll(async () => {
          const frame = await sample(page);
          return !frame.underside && !frame.tires.length && Math.abs(frame.scale - 1) < .002 && frame;
        }, 'the body to recover and its tire smoke to fade');
        assert.equal(recovered.damage, car.maxDamage);
        if (mobile) await contact(page, 'touchEnd');
        else await page.key('ArrowDown', 'keyUp');
      }
      assert.deepEqual(page.errors, []);
      t.diagnostic(`${key}: body Y ${turn.y.toFixed(4)}u, width scale ${turn.scale.toFixed(3)}, ` +
        `clearance ${liftedGap.toFixed(2)} CSS px, pace ${turn.pace.toFixed(3)}, puffs ${turn.tires.length}`);
    } finally {
      await page.close();
    }
  }
});
