import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { gameServer } from '../../scripts/serve.mjs';
import { SAVE_KEY, newProgress } from '../../src/save.mjs';
import { launchBrowser, openPage, poll } from './cdp.mjs';
import { openLegacyBonusFixture } from './legacy-bonus-fixture.mjs';

const chapter = JSON.parse(await readFile(new URL('../../src/content/chapter1.json', import.meta.url), 'utf8'));
const liveOrigin = process.env.GTC_LOSS_TEST_ORIGIN;
const origin = liveOrigin && new URL(liveOrigin);
if (origin) origin.searchParams.set('observe', '1');
const skip = !origin && 'Set GTC_LOSS_TEST_ORIGIN to the running game origin';
const vehicleId = 'city-hatchback';
let browser;
let evidence;

before(async () => {
  if (skip) return;
  browser = await launchBrowser();
  evidence = await mkdtemp(join(tmpdir(), 'gtc-loss-cinematic-'));
  console.log(`Browser: ${browser.version}. Screenshots: ${evidence}`);
});

after(async () => browser?.close());

const scene = page => page.read(() => window.__getawayScene?.());
const object = (view, label) => view.scene.find(row => row.label === label);
const visible = (view, label) => Boolean(object(view, label)?.visible);
const phase = (page, expected, timeout) => poll(async () => {
  const view = await scene(page);
  return view?.phase === expected && view;
}, `phase ${expected}`, timeout);

async function installProgress(page, index, pending = null, bank = 0, campaign = chapter) {
  await phase(page, 'home');
  const cleared = campaign.missions.slice(0, index + (pending ? 1 : 0)).map(({ id }) => id);
  const progress = { ...newProgress(vehicleId), bank, cleared, pending };
  const start = await page.read((key, progress) => {
    localStorage.setItem(key, JSON.stringify(progress));
    return performance.timeOrigin;
  }, SAVE_KEY, progress);
  await page.send('Page.reload', { ignoreCache: true });
  await poll(() => page.read(time => performance.timeOrigin !== time, start), 'the installed save to reload');
  return phase(page, pending ? 'success' : 'home');
}

async function openMission(page, index) {
  const view = await installProgress(page, index);
  const id = `mission:${chapter.missions[index].id}`;
  const pin = view.controls.find(row => row.id === id);
  if (!pin.visible || !pin.interactive) {
    const { bounds } = view.controls.find(row => row.id === 'story-map');
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x, y, deltaX: 0, deltaY: pin.bounds.y + pin.bounds.height / 2 - y,
    });
  }
  await poll(async () => (await scene(page)).controls.some(row => row.id === id && row.visible && row.interactive), id);
  await page.click(id);
  await phase(page, 'briefing');
}

async function bonusBriefing(page, campaign, index, damage, bank) {
  const { id, payout } = campaign.missions[index];
  await installProgress(page, index, { missionId: id, vehicleId, haul: payout, damage, firstClear: true }, bank, campaign);
  await page.click('card:bonus');
  await phase(page, 'bonus-briefing');
}

async function brake(page, mobile) {
  if (!mobile) {
    await page.key('ArrowDown', 'rawKeyDown');
    return () => page.key('ArrowDown', 'keyUp');
  }
  const point = { ...await page.center('drive:brake'), id: 1 };
  await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  return () => page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function aimAtFacade(page, mobile, heading) {
  const release = await brake(page, mobile);
  const player = await poll(async () => {
    const { drive } = await scene(page);
    return drive.player.speed === 0 && drive.player;
  }, 'the car to stop before turning toward the façade');
  const delta = value => Math.atan2(Math.sin(heading - value), Math.cos(heading - value));
  const key = delta(player.heading) < 0 ? 'ArrowLeft' : 'ArrowRight';
  await page.key(key, 'rawKeyDown');
  try {
    await page.read(expected => new Promise((resolve, reject) => {
      const deadline = performance.now() + 4300;
      function sample(time) {
        const { player } = window.__getawayScene().drive;
        const delta = expected - player.heading;
        if (Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) < .065) resolve();
        else if (time >= deadline) reject(new Error(`Could not aim at the façade: heading ${player.heading}, target ${expected}`));
        else requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    }), heading);
  } finally {
    await page.key(key, 'keyUp');
  }
  return release;
}

function recordLoss(page) {
  return page.read(() => {
    const frames = [];
    const visibility = [];
    window.lossRecording = { frames, visibility };
    document.addEventListener('visibilitychange', () => visibility.push({ time: performance.now(), hidden: document.hidden }));
    function frame() {
      const view = window.__getawayScene();
      if (view.phase === 'failure') {
        const node = label => view.scene.find(row => row.label === label);
        const camera = node('world-camera').position;
        const car = node('player-car').position;
        const headline = node('loss-headline');
        const zoom = (car.y - camera.y) / view.drive.player.y;
        frames.push({ time: performance.now(), drive: view.drive, car, zoom, width: view.width, height: view.height, modal: view.modal,
          headline: headline?.visible && headline.text, controls: view.controls.length, hud: Boolean(node('driving-hud')) });
        if (view.modal === 'failure') return;
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
}

function chroma(page, image) {
  return page.read(async base64 => {
    const response = await fetch(`data:image/png;base64,${base64}`);
    const bitmap = await createImageBitmap(await response.blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(Math.floor(bitmap.width * .14), Math.floor(bitmap.height * .42),
      Math.floor(bitmap.width * .72), Math.floor(bitmap.height * .29));
    let total = 0;
    let samples = 0;
    for (let i = 0; i < data.length; i += 16) {
      total += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
      samples += 1;
    }
    return total / samples;
  }, image.toString('base64'));
}

const cruiseZoom = ({ width, height }) => Math.max(1.2, Math.min(2.25, Math.min(width * 1.6, height) / 365));

async function verifyLoss(t, page, name, reason, title, colored, { reduced = false, background = false, outcomeTimeout } = {}) {
  const frozen = await phase(page, 'failure', outcomeTimeout);
  assert.equal(frozen.failure.reason, reason);
  assert.equal(frozen.modal, null);
  assert.deepEqual(frozen.controls, []);
  assert.equal(visible(frozen, 'driving-hud'), false);
  for (const key of ['Escape', 'Tab', 'Enter', 'Space']) await page.press(key);
  const locked = await scene(page);
  assert.equal(locked.phase, 'failure');
  assert.equal(locked.modal, null);
  assert.equal(locked.focus, null);
  assert.deepEqual(locked.drive, frozen.drive);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: frozen.width * .35, y: frozen.height * .7, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: frozen.width * .35, y: frozen.height * .7, button: 'left', clickCount: 1 });
  const heldTouch = frozen.width === 320;
  if (heldTouch) await page.send('Input.dispatchTouchEvent', { type: 'touchStart',
    touchPoints: [{ id: 2, x: frozen.width * .35, y: frozen.height * .7 }] });

  const headline = await poll(async () => {
    const view = await scene(page);
    return visible(view, 'loss-headline') && view;
  }, 'the settled loss headline');
  assert.equal(object(headline, 'loss-headline').text, title);
  const body = object(headline, 'player-car');
  if (reason === 'busted') {
    const labels = headline.scene.map(row => row.label);
    assert.ok(labels.indexOf('patrol-car') >= 0 && labels.indexOf('patrol-car') < labels.indexOf('player-car'));
  }
  const copy = object(headline, 'loss-headline').bounds;
  assert.ok(copy.x >= 12 && copy.x + copy.width <= headline.width - 12);
  assert.ok(copy.y > 0 && copy.y + copy.height < body.position.y - 18);
  assert.equal(headline.modal, null);
  const gray = await page.pixels();
  await writeFile(join(evidence, `${name}-headline.png`), gray);
  if (colored) await writeFile(join(evidence, `${name}-color.png`), colored);

  if (background) {
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 320, height: 568, deviceScaleFactor: 1, mobile: true, screenWidth: 320, screenHeight: 568,
    });
    const resized = await poll(async () => {
      const view = await scene(page);
      return view.width === 320 && visible(view, 'loss-headline') && view;
    }, 'the loss shot to resize while locked');
    assert.deepEqual(resized.drive, frozen.drive);
    const foreground = await page.background();
    try {
      await poll(() => page.read(() => document.hidden), 'the loss page to become hidden');
      await delay(1150);
    } finally {
      await foreground();
    }
    const resumed = await scene(page);
    assert.equal(resumed.modal, null);
    assert.equal(visible(resumed, 'loss-headline'), true);
  }

  const popup = await poll(async () => {
    const view = await scene(page);
    return view.modal === 'failure' && view;
  }, 'the failure card to appear after the headline hold');
  const { frames, visibility } = await page.read(() => window.lossRecording);
  const start = frames[0];
  const cue = frames.find(frame => frame.headline);
  const end = frames.at(-1);
  const hidden = visibility.length ? visibility.at(-1).time - visibility[0].time : 0;
  const push = cue.time - start.time;
  const hold = end.time - cue.time - hidden;
  assert.ok(reduced ? push === 0 : push >= 350 && push <= 560, `recorded push ${push}ms`);
  assert.ok(hold >= 980 && hold <= 1230, `recorded visible hold ${hold}ms`);
  assert.ok(frames.slice(0, -1).every(frame => frame.modal === null && frame.controls === 0 && !frame.hud));
  assert.ok(frames.every(frame => JSON.stringify(frame.drive) === JSON.stringify(frozen.drive)));
  assert.ok(Math.abs(cue.zoom / cruiseZoom(cue) - 1.8) < .00001);
  assert.ok(Math.hypot(cue.car.x - cue.width / 2, cue.car.y - cue.height / 2) < .01);
  if (!reduced) assert.ok(start.zoom < cue.zoom * .8);
  assert.deepEqual(popup.controls.map(row => row.name), ['Replay', 'Back to menu']);
  assert.equal(visible(popup, 'loss-headline'), false);
  assert.equal(popup.activeHost, true);
  assert.deepEqual(popup.drive, frozen.drive);
  if (heldTouch) {
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.equal((await scene(page)).modal, 'failure');
  }

  const grayChroma = await chroma(page, gray);
  assert.ok(grayChroma < 1.25, `settled raw RGB spread was ${grayChroma}`);
  if (colored) {
    const colorChroma = await chroma(page, colored);
    assert.ok(colorChroma > 6 && colorChroma > grayChroma + 5, `before/final RGB spread ${colorChroma}/${grayChroma}`);
  }
  await page.screenshot(join(evidence, `${name}-result.png`));
  await page.press('Tab');
  assert.equal((await scene(page)).focus, 'card:replay');
  await page.press('Enter');
  await phase(page, 'briefing');
  await page.click('card:start');
  const replay = await phase(page, 'driving');
  assert.equal(visible(replay, 'loss-headline'), false);
  assert.equal(visible(replay, 'driving-hud'), true);
  assert.equal(replay.drive.damage, 3);
  assert.deepEqual(page.errors, []);
  t.diagnostic(`${title} ${push.toFixed(0)}ms push, ${hold.toFixed(0)}ms visible hold, ${grayChroma.toFixed(3)} mean RGB spread`);
  return popup;
}

for (const size of [{ width: 320, height: 568, mobile: true }, { width: 390, height: 600, mobile: true },
  { width: 1200, height: 800 }]) {
  test(`${size.width} shows a real wreck, locks input and restores the existing result card`, { skip, timeout: 22000 }, async t => {
    const page = await openPage(browser.connection, origin.href, size);
    t.after(() => page.close());
    await phase(page, 'home');
    await page.click('mission:C1-01');
    await phase(page, 'briefing');
    await page.click('card:start');
    await phase(page, 'driving');
    await poll(async () => (await scene(page)).drive.player.y <= 1352, 'the car to reach the façade approach');
    for (const condition of [2, 1]) {
      const release = await aimAtFacade(page, size.mobile, condition === 2 ? 0 : Math.PI);
      await release();
      await poll(async () => (await scene(page)).drive.damage === condition, `the car to reach ${condition} condition pips`);
    }
    const release = await aimAtFacade(page, size.mobile, 0);
    const color = await page.pixels();
    await recordLoss(page);
    await release();
    const result = await verifyLoss(t, page, `wrecked-${size.width}`, 'wrecked', 'WRECKED', color);
    assert.equal(result.drive.damage, 0);
    assert.deepEqual(result.failure, { reason: 'wrecked', lost: 0, bonus: false });
    assert.equal(result.progress.pending, null);
    assert.deepEqual(result.progress.cleared, []);
  });

  test(`${size.width} shows a real patrol capture and centered BUSTED headline`, { skip, timeout: 23000 }, async t => {
    const page = await openPage(browser.connection, origin.href, size);
    t.after(() => page.close());
    const pursuitIndex = chapter.missions.findIndex(mission => mission.patrol);
    const { activation } = chapter.missions[pursuitIndex].patrol;
    await openMission(page, pursuitIndex);
    await recordLoss(page);
    await page.click('card:start');
    await phase(page, 'driving');
    if (activation) {
      assert.equal(activation.kind, 'pass');
      await poll(async () => (await scene(page)).drive.player.y < activation.coordinate, 'the car to pass the parked patrol');
    }
    const release = await brake(page, size.mobile);
    const color = await page.pixels();
    await phase(page, 'failure');
    await release();
    const result = await verifyLoss(t, page, `busted-${size.width}`, 'busted', 'BUSTED', color, { background: size.width === 390 });
    assert.equal(result.drive.damage, 3);
    assert.equal(result.progress.cleared.at(-1), chapter.missions[pursuitIndex - 1].id);
  });
}

test('Reduced Motion shows the balance-limit headline immediately and preserves the installed balance', { skip, timeout: 22000 }, async t => {
  const fixture = await openLegacyBonusFixture(chapter, gameServer);
  t.after(() => fixture.close());
  const page = await openPage(browser.connection, fixture.origin, { width: 390, height: 600, mobile: true });
  t.after(() => page.close());
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const bank = Number.MAX_SAFE_INTEGER;
  await bonusBriefing(page, fixture.chapter, 14, 3, bank);
  await recordLoss(page);
  await page.click('card:start');
  const result = await verifyLoss(t, page, 'balance-limit-reduced', 'balance-limit', 'BALANCE LIMIT', null,
    { reduced: true, outcomeTimeout: 12000 });
  assert.equal(result.drive.damage, 3);
  assert.equal(result.progress.bank, bank);
  assert.match(object(result, 'card-copy').text, /balance reached the save limit/);
  assert.equal(await page.read(async () => {
    const { failureHeadline } = await import('/src/pixi/card.mjs');
    return failureHeadline('constructor');
  }), 'JOB ENDED');
});

test('a real C1-01 success opens its result immediately and banks once', { skip, timeout: 20000 }, async t => {
  const page = await openPage(browser.connection, origin.href, { width: 390, height: 600, mobile: true });
  t.after(() => page.close());
  await phase(page, 'home');
  await page.click('mission:C1-01');
  await phase(page, 'briefing');
  await page.click('card:start');
  const clear = await phase(page, 'success', 14000);
  assert.equal(clear.modal, 'success');
  assert.equal(visible(clear, 'loss-headline'), false);
  assert.deepEqual(clear.controls.map(control => control.name), ['Continue to Story']);
  assert.equal(clear.progress.pending.haul, chapter.missions[0].payout);
  await page.click('card:bank');
  const home = await phase(page, 'home');
  assert.equal(home.progress.pending, null);
  assert.equal(home.progress.bank, chapter.missions[0].payout);
  assert.deepEqual(page.errors, []);
});
