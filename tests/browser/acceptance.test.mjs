import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { gameServer } from '../../scripts/serve.mjs';
import { driveFrame } from '../../src/renderer.mjs';
import { SAVE_KEY } from '../../src/save.mjs';
import { STEP } from '../../src/simulation.mjs';
import { STARTER_VEHICLE_ID, vehicles } from '../../src/vehicles.mjs';
import { bodyFits, makeMap } from '../../src/world.mjs';
import { launchBrowser, openPage, poll } from './cdp.mjs';
import { openLegacyBonusFixture } from './legacy-bonus-fixture.mjs';

const mainPayout = 100;
const hatchbackId = 'city-hatchback';
const hatchback = vehicles[hatchbackId];
const damagedCondition = hatchback.maxDamage - 1;
const pendingMain = { missionId: 'C1-01', vehicleId: hatchbackId, haul: mainPayout, damage: hatchback.maxDamage };
const neutral = { left: false, right: false, brake: false, steering: 0 };
const chapterUrl = new URL('../../src/content/chapter1.json', import.meta.url);
const mission = id => `mission:${id}`;
const action = id => `card:${id}`;
const money = value => new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 0,
}).format(value);

let browser;
let server;
let origin;
let evidence;
let chapter;

before(async () => {
  chapter = JSON.parse(await readFile(chapterUrl, 'utf8'));
  evidence = await mkdtemp(join(await realpath(tmpdir()), 'gtc-pixi-browser-evidence-'));
  console.log(`Screenshots: ${evidence}`);
  server = gameServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}/`;
  browser = await launchBrowser();
  console.log(`Browser: ${browser.version} (${browser.executable})`);
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    if (server?.listening) {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    }
  }
});

function snapshot(page) {
  return page.read(() => window.__getawayScene?.());
}
const object = (view, label) => view.scene.find(node => node.label === label);
const control = (view, id) => view.controls.find(item => item.id === id);

async function phase(page, expected, timeout) {
  try {
    return await poll(async () => {
      const view = await snapshot(page);
      return view?.phase === expected && view;
    }, `phase ${expected}`, timeout);
  } catch (error) {
    const observed = await page.read(() => ({
      phase: window.__getawayScene?.()?.phase, title: document.title, canvas: document.querySelector('canvas')?.ariaLabel,
    }));
    throw new Error(`${error.message}; observed ${JSON.stringify(observed)}; browser errors ${JSON.stringify(page.errors)}`);
  }
}

function straightDriveTimeout({ spawn, objective: { destination } }, vehicle = hatchback) {
  const distance = Math.hypot(destination.x - spawn.x, destination.y - spawn.y);
  return Math.ceil(distance * 1000 / vehicle.speed + 4000);
}

async function settle(page) {
  await page.read(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function shot(page, name) {
  await settle(page);
  await page.screenshot(join(evidence, `${name}.png`));
}

async function inBrowser(name, options, check, parameters = 'observe=1', base = origin) {
  const url = new URL(base);
  url.search = parameters;
  const page = await openPage(browser.connection, url.href, options);
  try {
    await phase(page, 'home');
    await check(page);
    assert.deepEqual(page.errors, [], 'Unexpected browser exceptions, console errors or failed requests');
  } catch (error) {
    await shot(page, `${name}-failure`).catch(() => {});
    throw error;
  } finally {
    await page.close();
  }
}

async function inLegacyBonusBrowser(name, options, check) {
  const fixture = await openLegacyBonusFixture(chapter, gameServer);
  try {
    await inBrowser(name, options, page => check(page, fixture.chapter), 'observe=1', fixture.origin);
  } finally {
    await fixture.close();
  }
}

test('legacy bonus test routes are isolated from the ordinary chapter response', async () => {
  const fixture = await openLegacyBonusFixture(chapter, gameServer);
  try {
    const bonusesAt = async base => {
      const response = await fetch(new URL('/src/content/chapter1.json', base));
      assert.equal(response.status, 200);
      const { missions } = await response.json();
      return missions.filter(entry => Object.hasOwn(entry, 'bonus')).map(({ id }) => id);
    };
    assert.deepEqual(await bonusesAt(fixture.origin), ['C1-10', 'C1-15']);
    assert.deepEqual(await bonusesAt(origin), chapter.missions.length === 25 ? ['C1-11'] : []);
    for (const base of [origin, fixture.origin]) {
      for (const path of ['/tests/browser/legacy-bonus-fixture.mjs', '/tests/fixtures/chapter1-legacy.json']) {
        assert.equal((await fetch(new URL(path, base))).status, 404);
      }
    }
  } finally {
    await fixture.close();
  }
});

async function openMission(page, id) {
  await page.click(mission(id));
  return phase(page, 'briefing');
}

async function start(page) {
  await page.click(action('start'));
  return phase(page, 'driving');
}

async function bank(page, count = 1) {
  await page.click(action('bank'), count);
  return phase(page, 'home');
}

async function storage(page, key = SAVE_KEY) {
  return page.read(key => JSON.parse(localStorage.getItem(key)), key);
}

async function assertClear(page, banked, pending, cleared = ['C1-01']) {
  const save = await storage(page);
  const view = await snapshot(page);
  assert.deepEqual(view.progress, save);
  assert.equal(save.bank, banked);
  assert.deepEqual(save.cleared, cleared);
  if (pending) {
    for (const [key, value] of Object.entries(pending)) assert.equal(save.pending?.[key], value, `Pending haul ${key}`);
  } else {
    assert.equal(save.pending, null);
  }
}

function verifyMainSuccess(view) {
  verifyDialog(view, ['Continue to Story']);
  assert.doesNotMatch(object(view, 'card-copy').text, /bonus/i);
}

function openingRoutes() {
  const revised = chapter.missions[1].spawn.x !== chapter.missions[1].objective.destination.x;
  const straightAndHouse = chapter.missions.slice(0, revised ? 2 : 3);
  return { straightAndHouse, house: straightAndHouse.at(-1), bends: chapter.missions.slice(revised ? 2 : 3, revised ? 4 : 5) };
}

async function revealMission(page, id) {
  const view = await snapshot(page);
  const pin = control(view, mission(id));
  if (!pin.interactive || !pin.visible) {
    const map = control(view, 'story-map').bounds;
    const x = map.x + map.width / 2;
    const y = map.y + map.height / 2;
    await page.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel', x, y, deltaX: 0, deltaY: pin.bounds.y + pin.bounds.height / 2 - y,
    });
  }
  await poll(async () => {
    const pin = control(await snapshot(page), mission(id));
    return pin.interactive && pin.visible;
  }, `${id} to be accessible on Story`);
}

async function installSave(page, save) {
  await page.read((key, value) => localStorage.setItem(key, JSON.stringify(value)), SAVE_KEY, save);
  return reload(page, save.pending ? 'success' : 'home');
}

function assertNextMission(view, banked) {
  assert.equal(object(view, 'bank-balance').text, money(banked));
  for (const [id, status, enabled] of [['C1-01', 'replay', true], ['C1-02', 'play', true], ['C1-03', 'locked', false]]) {
    const pin = control(view, mission(id));
    assert.equal(pin.status, status);
    assert.equal(pin.enabled, enabled);
    assert.equal(pin.selected, status === 'play');
  }
}

async function reload(page, expected) {
  const timestamp = await page.read(() => performance.timeOrigin);
  await page.send('Page.reload', { ignoreCache: true });
  await poll(async () => {
    try {
      return (await page.read(() => performance.timeOrigin)) > timestamp;
    } catch (error) {
      if (/execution context|navigat/i.test(error.message)) return false;
      throw error;
    }
  }, 'a replacement document after reload');
  return phase(page, expected);
}

function verifyHud(view) {
  const hud = view.scene.filter(row => row.ancestor === 'driving-hud' && row.label?.startsWith('hud:'));
  assert.deepEqual(hud.map(row => row.label), ['hud:Objective', 'hud:Car damage', 'hud:Heat']);
  assert.ok(hud.every(item => item.type === 'Container' && item.visible &&
    view.scene.some(icon => icon.ancestor === item.label && icon.label.startsWith('icon:') && icon.visible)));
  assert.equal(view.scene.filter(item => item.label.startsWith('heat-star:') && item.type === 'Graphics' && item.visible).length, 5);
  assert.equal(object(view, 'world-geometry').type, 'Container');
  assert.equal(object(view, 'roads-and-lighting').type, 'Graphics');
  assert.equal(object(view, 'canal-buildings').type, 'Graphics');
  assert.equal(object(view, 'player-car').type, 'Container');
  return hud;
}

function verifyDialog(view, actions) {
  assert.equal(object(view, `dialog:${view.phase}`).type, 'Container');
  assert.equal(view.modal, view.phase);
  assert.deepEqual(view.controls.filter(item => item.id.startsWith('card:')).map(item => item.name), actions);
}

function verifyOpeningArt(view) {
  const { bounds: portrait } = object(view, 'postcard-art:first-job');
  const { bounds: bubble } = object(view, 'speech-bubble');
  assert.ok(Math.abs(portrait.width / portrait.height - 1260 / 836) < .015, 'The full Nina illustration must fit the panel');
  assert.ok(portrait.y + portrait.height <= bubble.y + 1, 'The speech bubble must leave the artwork clear');
  for (const id of ['vehicle-picker', action('start'), action('home')]) {
    const { bounds } = control(view, id);
    assert.ok(bounds.y > bubble.y + bubble.height && bounds.y + bounds.height < view.height);
    assert.ok(bounds.height >= 39, `The ${id} hit target must remain usable`);
  }
}

function verifyBonusArt(view) {
  const faceFrame = object(view, 'postcard-illustration-frame');
  const portrait = object(view, 'postcard-art:bonus');
  const inset = portrait.position.y - faceFrame.bounds.y;
  assert.ok(inset > 0 && inset < 2.7, `The top edge must retain both faces and their headroom, inset ${inset}`);
}

async function pixelSamples(page, image, request) {
  return page.read(async (image, request) => {
    async function decode(base64) {
      const pixels = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([pixels], { type: 'image/png' }));
      const samples = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      samples.drawImage(bitmap, 0, 0);
      bitmap.close();
      return samples;
    }
    const samples = await decode(image);
    const { kind, x, y } = request;
    if (kind === 'vertical-joins') {
      return request.columns.map(join => {
        const columns = 17;
        const size = request.height;
        const pixels = samples.getImageData(join - 8, y, columns, size).data;
        const changes = [];
        for (let col = 1; col < columns; col += 1) {
          let total = 0;
          for (let row = 0; row < size; row += 1) {
            const at = (row * columns + col) * 4;
            for (let component = 0; component < 3; component += 1) {
              total += Math.abs(pixels[at + component] - pixels[at - 4 + component]);
            }
          }
          changes.push(total / (size * 3));
        }
        const joinChange = changes.splice(7, 1)[0];
        return { join, joinChange, nearbyMean: changes.reduce((sum, value) => sum + value, 0) / changes.length };
      });
    }
    if (kind === 'backdrop-coverage') {
      return request.wings.map(({ x, width }) => {
        const pixels = samples.getImageData(x, y, width, request.height).data;
        const middle = request.middle - y;
        const low = [Infinity, Infinity];
        const high = [0, 0];
        let midline = 0;
        for (let row = 0; row < request.height; row += 1) {
          const half = Number(row >= middle);
          for (let col = 0; col < width; col += 1) {
            const at = (row * width + col) * 4;
            const level = pixels[at] + pixels[at + 1] + pixels[at + 2];
            low[half] = Math.min(low[half], level);
            high[half] = Math.max(high[half], level);
            if (row === middle) {
              for (let channel = 0; channel < 3; channel += 1) {
                midline += Math.abs(pixels[at + channel] - pixels[at - width * 4 + channel]);
              }
            }
          }
        }
        return { range: high.map((value, half) => value - low[half]), midline: midline / (width * 3) };
      });
    }
    if (kind === 'shift') {
      const next = await decode(request.next);
      const width = request.width ?? samples.canvas.width;
      const first = samples.getImageData(x ?? 0, y, width, request.height).data;
      const second = next.getImageData(x ?? 0, y - request.dy, width, request.height).data;
      let different = 0;
      let changed = 0;
      let max = 0;
      let channels = 0;
      let absolute = 0;
      for (let offset = 0; offset < first.length; offset += 4) {
        for (let component = 0; component < 3; component += 1) {
          const diff = Math.abs(first[offset + component] - second[offset + component]);
          if (diff > 4) different += 1;
          if (diff > 0) changed += 1;
          max = Math.max(max, diff);
          absolute += diff;
          channels += 1;
        }
      }
      return { mismatch: different / channels, mean: absolute / channels, changed: changed / channels, max };
    }
    if (kind === 'neighborhood') {
      const { width, height, closure } = request;
      const pixels = samples.getImageData(x, y, width, height).data;
      let buildings = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const red = pixels[i];
        const green = pixels[i + 1];
        const blue = pixels[i + 2];
        const slateRoof = green >= 76 && green <= 122 && green - red >= 12 && blue - green >= 8 && blue - green <= 19;
        const warmRoof = red >= 95 && red <= 153 && red - green >= 10 && green >= 61 && green - blue <= 25 && blue >= 52;
        if (slateRoof || warmRoof) buildings += 1;
      }
      const upright = closure.height > closure.width;
      const centerX = Math.round(closure.x + closure.width / 2);
      const centerY = Math.round(closure.y + closure.height / 2);
      const vergeX = Math.max(0, centerX - (upright ? 32 : 12));
      const vergeY = Math.max(y, centerY - (upright ? 12 : 32));
      const pavement = samples.getImageData(vergeX, vergeY, Math.min(upright ? 64 : 24, width - vergeX),
        Math.min(upright ? 24 : 64, samples.canvas.height - vergeY)).data;
      let streets = 0;
      for (let i = 0; i < pavement.length; i += 4) {
        const red = pavement[i];
        const green = pavement[i + 1];
        const blue = pavement[i + 2];
        if (red >= 32 && red <= 43 && green >= 44 && green <= 55 && green - red >= 9 &&
            green - red <= 15 && blue - green >= 8 && blue - green <= 13) streets += 1;
      }
      const stripes = samples.getImageData(closure.x, closure.y, closure.width, closure.height).data;
      let barricade = 0;
      for (let i = 0; i < stripes.length; i += 4) {
        if (stripes[i] > 210 && stripes[i + 1] >= 145 && stripes[i + 2] < 130) barricade += 1;
      }
      return { buildings, streets, barricade };
    }
    return Math.max(...(request.centers ?? [{ x, y }]).map(({ x, y }) => {
      const swatch = samples.getImageData(Math.round(x) - 9, Math.round(y) - 9, 19, 19).data;
      let match = 0;
      for (let i = 0; i < swatch.length; i += 4) {
        const [red, green, blue] = swatch.subarray(i, i + 3);
        const painted = kind === 'orange' ? red > 150 && red - green > 45 && green - blue > 20 && blue < 90 :
          green > 168 && blue > 114 && red < 143;
        if (painted) match += 1;
      }
      return match;
    }));
  }, image.toString('base64'), request);
}

function contact(page, kind, touchPoints = []) {
  return page.send('Input.dispatchTouchEvent', { type: kind, touchPoints });
}

async function moveContacts(page, ...touchPoints) {
  await contact(page, 'touchMove', touchPoints);
  // Chromium may deliver coalesced touch moves on the next frame.
  await settle(page);
}

async function holdPoint(page, id, contactId) {
  return { ...await page.center(`drive:${id}`), id: contactId };
}

async function waitForHatchbackBody(page) {
  const view = await poll(async () => {
    const current = await snapshot(page);
    return current.phase === 'driving' && object(current, 'city-hatchback-body')?.visible && current;
  }, 'the orange City Hatchback sprite to appear');
  const body = object(view, 'city-hatchback-body');
  assert.equal(view.run.vehicleId, hatchbackId);
  assert.equal(body.type, 'Sprite');
  assert.equal(body.ancestor, 'player-car');
  assert.equal(object(view, 'procedural-car-body'), undefined);
  return view;
}

async function assertOrangeBody(page, pixels, car) {
  assert.ok(await pixelSamples(page, pixels, { kind: 'orange', ...car.position }) > 25, 'The live Pixi car body is orange');
}

function verifyTouchControls(view) {
  const brake = control(view, 'drive:brake');
  const { hudBottom } = playfield(view);
  const { x, y, width, height } = brake.bounds;
  assert.ok(brake.interactive && width >= 108 && height >= 64 && y > hudBottom && y + height < view.height);
  assert.equal(x + width / 2, view.width / 2);
  for (const [direction, offset] of [['left', 0], ['right', view.width / 2]]) {
    const zone = control(view, `drive:${direction}-zone`);
    assert.ok(zone.interactive && object(view, `steer-cue:${direction}`).visible);
    assert.deepEqual(zone.bounds, { x: offset, y: 0, width: view.width / 2, height: view.height });
  }
  assert.equal(control(view, 'drive:left'), undefined);
  assert.equal(control(view, 'drive:right'), undefined);
}

function verifySteeringCues(view, left = false, right = false) {
  assert.equal(object(view, 'held:left').visible, left);
  assert.equal(object(view, 'held:right').visible, right);
}

async function holdBrake(page, mobile) {
  const brake = mobile ? await holdPoint(page, 'brake', 1) : null;
  if (brake) await contact(page, 'touchStart', [brake]);
  else await page.key('ArrowDown', 'rawKeyDown');
  await poll(async () => (await snapshot(page)).input.brake, 'a real brake input');
  return () => brake ? contact(page, 'touchEnd', [brake]) : page.key('ArrowDown', 'keyUp');
}

function playfield(view) {
  const hudBottom = Math.max(...verifyHud(view).map(item => item.bounds.y + item.bounds.height));
  const footerTop = object(view, 'driving-controls').bounds.y;
  return { hudBottom, footerTop };
}

function fitsPlayfield({ x, y, width, height }, viewportWidth, { hudBottom, footerTop }) {
  return y > hudBottom && y + height < footerTop && x >= 0 && x + width <= viewportWidth;
}

function visibleObjective(view, { allowGlowOverlap = false } = {}) {
  const mark = object(view, 'world-destination');
  const edge = object(view, 'edge-destination');
  assert.notEqual(mark.visible, edge.visible, 'Show one destination indicator at a time');
  const visible = mark.visible ? mark : edge;
  const { hudBottom, footerTop } = playfield(view);
  let bounds = visible.bounds;
  if (mark.visible && allowGlowOverlap) {
    const { player, objective: { destination } } = view.drive;
    const { zoom } = driveFrame(view.width, view.height, player, destination, { hudBottom, footerTop });
    const radius = (destination.radius + 1) * zoom;
    bounds = { x: mark.position.x - radius, y: mark.position.y - radius, width: 2 * radius, height: 2 * radius };
  }
  assert.ok(fitsPlayfield(bounds, view.width, { hudBottom, footerTop }),
    `The destination overlaps an overlay or viewport edge: ${JSON.stringify({ label: visible.label, bounds, hudBottom, footerTop })}`);
  return visible;
}

function cameraDisplacement(view) {
  const { width, height, drive } = view;
  const touch = control(view, 'drive:left-zone');
  const footerTop = control(view, 'drive:brake').bounds.y - (touch ? 0 : 23);
  const goal = drive.objective.pickup && !drive.pickup ? drive.objective.pickup : drive.objective.destination;
  const car = object(view, 'player-car');
  const { position: camera, zoom } = object(view, 'world-camera');
  const base = driveFrame(width, height, car.pose, goal, { hudBottom: width < 680 ? 100 : 61, footerTop });
  assert.ok(Math.hypot((car.position.x - camera.x) / zoom - car.pose.x,
    (car.position.y - camera.y) / zoom - car.pose.y) < .01);
  assert.ok(Math.hypot(car.pose.x - drive.player.x, car.pose.y - drive.player.y) <= hatchback.speed / 60 + .01);
  return {
    x: camera.x + (base.view.x + base.view.width / 2) * zoom - width / 2,
    y: camera.y + (base.view.y + base.view.height / 2) * zoom - height / 2,
  };
}

function fixedDrivingRegions(view) {
  return {
    hud: verifyHud(view).map(node => node.position),
    inputs: view.controls.filter(control => control.id.startsWith('drive:')).map(({ id, bounds }) => ({ id, bounds })),
  };
}

function traceImpact(page) {
  return page.read(() => {
    const frames = [];
    window.impactFrames = frames;
    const beforeImpact = [];
    window.beforeImpact = beforeImpact;
    const labels = new Set(['world-camera', 'world-geometry', 'roads-and-lighting', 'canal-buildings', 'player-car',
      'impact-sparks', 'impact-body-chips', 'world-destination', 'edge-destination', 'driving-controls']);
    function collect(time) {
      const view = window.__getawayScene();
      const scene = view.scene.filter(node => labels.has(node.label) || /^(hud|icon|heat-star):/.test(node.label));
      if (view.phase === 'driving' && view.drive.damage < 3) frames.push({ ...view, scene, time });
      if (view.phase === 'driving' && view.drive.damage === 3 && view.drive.player.x > 148) {
        beforeImpact.push({ player: view.drive.player, sparks: scene.find(node => node.label === 'impact-sparks').visible });
      }
      if (frames.length < 24) requestAnimationFrame(collect);
    }
    requestAnimationFrame(collect);
  });
}

async function checkImpactTrace(t, page, before, reduce = false) {
  const frames = await poll(async () => {
    const samples = await page.read(() => window.impactFrames);
    return samples.length >= 24 && samples;
  }, 'the impact and settled camera to be recorded');
  const baseline = fixedDrivingRegions(before);
  const biases = frames.map(view => {
    assert.deepEqual(fixedDrivingRegions(view), baseline, 'world effects keep HUD and hit regions fixed');
    visibleObjective(view);
    return cameraDisplacement(view);
  });
  const peak = Math.max(...biases.map(({ x, y }) => Math.hypot(x, y)));
  const lastChip = frames.findLastIndex(view => object(view, 'impact-body-chips').visible);
  assert.ok(biases.slice(-4).every(({ x, y }) => Math.hypot(x, y) < .015), 'camera returns to base follow');
  assert.ok(lastChip >= 3 && lastChip < frames.length - 1, 'body chips last a short bounded burst');
  assert.ok(frames[lastChip].time - frames[0].time <= 265);
  assert.equal(object(frames.at(-1), 'impact-sparks').visible, false);
  if (reduce) assert.ok(peak < .015, 'reduced motion suppresses world shake');
  else {
    assert.ok(peak >= 1.8 && peak <= (before.width < 500 ? 5.1 : 7), `measured peak ${peak}`);
    assert.ok(biases.some(({ x }) => x < -1.5), 'east-wall impact starts with an inward offset');
  }
  t.diagnostic(`Measured ${peak.toFixed(2)} CSS px world offset and ${(frames[lastChip].time - frames[0].time).toFixed(0)} ms of visible chip frames`);
}

function waitForWorldDestination(page, id, timeout, { fullBounds = false } = {}) {
  return poll(async () => {
    const view = await snapshot(page);
    if (view.phase !== 'driving') return false;
    const mark = object(view, 'world-destination');
    if (!mark.visible) return false;
    return (!fullBounds || fitsPlayfield(mark.bounds, view.width, playfield(view))) && view;
  }, fullBounds ? `${id} marker and glow to move clear of the HUD` :
    `${id} hands off naturally from the edge cue to the on-road marker`, timeout);
}

async function assertWorldMarkerPixels(page, mark) {
  // Bracket the PNG with live positions, since capturing it spans several driving frames.
  const screen = await page.pixels();
  const after = object(await snapshot(page), mark.label);
  assert.ok(after?.visible, 'The road marker is visible across screenshot capture');
  const { x, y } = mark.position;
  const dx = after.position.x - x;
  const dy = after.position.y - y;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 6));
  const centers = Array.from({ length: steps + 1 }, (_, index) => ({ x: x + dx * index / steps, y: y + dy * index / steps }));
  assert.ok(await pixelSamples(page, screen, { kind: 'aqua', centers }) > 70);
}

async function verifyNeighborhood(page, view) {
  const { hudBottom, footerTop } = playfield(view);
  const overlays = view.scene.filter(node => node.visible && node.ancestor === 'driving-controls').map(node => node.bounds);
  assert.equal(object(view, 'context-streets').ancestor, 'world-geometry');
  assert.equal(object(view, 'canal-buildings').ancestor, 'world-geometry');
  const closures = view.scene.filter(node => {
    if (node.ancestor !== 'road-closures' || !node.visible) return false;
    const { x, y, width, height } = node.bounds;
    if (x <= 1 || x + width >= view.width - 1 || y <= hudBottom + 1 || y + height >= view.height - 1) return false;
    return overlays.every(box => x + width < box.x - 1 || x > box.x + box.width + 1 ||
      y + height < box.y - 1 || y > box.y + box.height + 1);
  });
  const centerDistance = ({ bounds }) => Math.abs(bounds.x + bounds.width / 2 - view.width / 2);
  const [closure] = closures.sort((a, b) => centerDistance(a) - centerDistance(b));
  assert.ok(closure, 'The playable view contains an unobstructed barricade on a nearby closed street');
  const integerBounds = Object.fromEntries(Object.entries(closure.bounds).map(([key, value]) => [key, Math.round(value)]));
  const screen = await page.pixels();
  const pixels = await pixelSamples(page, screen, { kind: 'neighborhood', x: 0, y: Math.ceil(hudBottom), width: view.width,
    height: Math.floor(footerTop) - Math.ceil(hudBottom), closure: integerBounds });
  assert.ok(pixels.buildings > 250 && pixels.streets > 250 && pixels.barricade > 20,
    `The frame shows roofs, closed pavement and a striped barricade: ${JSON.stringify({ pixels, closure })}`);
}

async function captureFirstBend(page, name, mobile, segment, turnDirection = 1) {
  const prefix = `${name}-${segment.id.toLowerCase()}`;
  const briefing = await openMission(page, segment.id);
  assert.equal(object(briefing, 'teaching-inset')?.visible ?? false, turnDirection === 1,
    `${segment.id} should teach only the first bend`);
  if (turnDirection === 1) {
    assert.ok(object(briefing, 'context-streets').visible);
  }
  await start(page);
  let releaseBrake = await holdBrake(page, mobile);
  await poll(async () => (await snapshot(page)).drive.player.speed === 0, 'brake to stop before sampling the closed junction');
  await settle(page);
  await verifyNeighborhood(page, await snapshot(page));
  await shot(page, `${prefix}-closed-junction`);
  await releaseBrake();
  const approach = await poll(async () => {
    const view = await snapshot(page);
    const { player, objective } = view.drive;
    return player.y - objective.destination.y < 48 && view;
  }, 'approach the first bend under normal driving', straightDriveTimeout(segment));
  assert.ok(approach.drive.player.speed >= .90 * hatchback.speed, `${segment.id} entry speed was ${approach.drive.player.speed}`);
  assert.equal(approach.drive.damage, hatchback.maxDamage);
  releaseBrake = await holdBrake(page, mobile);
  await poll(async () => (await snapshot(page)).drive.player.speed < 1, 'brake naturally at the first bend');
  const corner = await snapshot(page);
  assert.equal(corner.phase, 'driving');
  assert.equal(corner.drive.damage, hatchback.maxDamage);
  await shot(page, `${prefix}-approach`);
  const { player, objective } = corner.drive;
  const turnTo = Math.atan2(objective.destination.y - player.y, objective.destination.x - player.x);
  const direction = Math.sign(headingDelta(turnTo, player.heading));
  assert.equal(direction, turnDirection);
  const key = direction > 0 ? 'ArrowRight' : 'ArrowLeft';
  const finger = mobile ? await holdPoint(page, direction > 0 ? 'right-zone' : 'left-zone', 2) : null;
  if (finger) await contact(page, 'touchStart', [finger]);
  else await page.key(key, 'rawKeyDown');
  await poll(async () => {
    const view = await snapshot(page);
    return view.input.brake && view.input.steering === direction && !view.input.touchSteering &&
      angleDifference(view.drive.player.heading, turnTo) < .10;
  }, 'turn toward the open street using the real steering control');
  if (finger) await contact(page, 'touchEnd', [finger]);
  else await page.key(key, 'keyUp');
  if (!mobile) {
    await settle(page);
    await poll(async () => (await snapshot(page)).drive.player.speed === 0, 'stop before sampling the water');
    const clip = { x: 12, y: 68, width: 135, height: 50, scale: 1 };
    const sampleWater = async () => {
      const result = await page.send('Page.captureScreenshot', { format: 'png', fromSurface: true, clip });
      return Buffer.from(result.data, 'base64');
    };
    const { x, y } = (await snapshot(page)).drive.player;
    const first = await sampleWater();
    await delay(160);
    const second = await sampleWater();
    const stationary = (await snapshot(page)).drive.player;
    assert.deepEqual([stationary.x, stationary.y, stationary.speed], [x, y, 0], 'The camera stays still between water samples');
    await Promise.all([writeFile(join(evidence, `${prefix}-water-shimmer-a.png`), first),
      writeFile(join(evidence, `${prefix}-water-shimmer-b.png`), second)]);
    const motion = await pixelSamples(page, first, { kind: 'shift', x: 0, y: 0, width: clip.width, height: clip.height,
      next: second.toString('base64'), dy: 0 });
    assert.ok(motion.changed > .035 && motion.mean < 3, `Stationary viewing shows subtle moving water: ${JSON.stringify(motion)}`);
  }
  await releaseBrake();
  const turned = await snapshot(page);
  assert.ok(angleDifference(turned.drive.player.heading, turnTo) < .22);
  visibleObjective(turned);
  const onRoad = await waitForWorldDestination(page, segment.id, 1600, { fullBounds: true });
  assert.equal(visibleObjective(onRoad).label, 'world-destination');
  await shot(page, `${prefix}-corner`);
  const finished = await phase(page, 'success');
  assert.equal(finished.drive.damage, hatchback.maxDamage, `${segment.id} clears in full condition`);
}

function headingDelta(a, b) {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

function angleDifference(a, b) {
  return Math.abs(headingDelta(a, b));
}

for (const options of [{ width: 390, height: 600, mobile: true }, { width: 1200, height: 800 }]) {
  test(`${options.width}×${options.height} throws letters and moves the authored mailbox on a real C1-01 brush`, { timeout: 20000 }, async t => {
    const name = `mailbox-contact-${options.width}`;
    await inBrowser(name, options, async page => {
      const world = JSON.parse(await readFile(new URL('../../src/content/world.json', import.meta.url), 'utf8'));
      const props = world.pieces.find(piece => piece.id === 'canal-west-run').props;
      const mailbox = props.find(prop => prop.kind === 'mailbox');
      const displacement = view => {
        const { position: camera, zoom } = object(view, 'world-camera');
        const point = object(view, `roadside-prop:${mailbox.id}`).position;
        return Math.hypot((point.x - camera.x) / zoom - mailbox.x, (point.y - camera.y) / zoom - mailbox.y);
      };
      await openMission(page, 'C1-01');
      await start(page);
      const release = await holdBrake(page, options.mobile);
      const ready = await poll(async () => {
        const view = await snapshot(page);
        return props.every(prop => object(view, `roadside-art:${prop.kind}`)?.visible) && view.drive.player.speed === 0 && view;
      }, 'all four authored textures and the stopped Hatchback');
      assert.ok(displacement(ready) < .01);
      const { player } = ready.drive;
      // Approach along the curb with the passenger-side corner so the nose clears the building.
      const aim = Math.atan2(mailbox.y - .5 - player.y, mailbox.x - 4.5 - player.x) - .025;
      await page.key('ArrowRight', 'rawKeyDown');
      await page.read(aim => new Promise((resolve, reject) => {
        const deadline = performance.now() + 3000;
        function watch(time) {
          if (window.__getawayScene().drive.player.heading >= aim) resolve();
          else if (time >= deadline) reject(new Error('The Hatchback did not turn toward the mailbox'));
          else requestAnimationFrame(watch);
        }
        requestAnimationFrame(watch);
      }), aim);
      await page.key('ArrowRight', 'keyUp');
      const approach = (await snapshot(page)).drive.player;
      await release();
      await poll(async () => {
        const { player } = (await snapshot(page)).drive;
        return Math.hypot(player.x - mailbox.x, player.y - mailbox.y) < 33;
      }, 'approach the mailbox before braking');
      const lift = await holdBrake(page, options.mobile);
      const hit = await poll(async () => {
        const view = await snapshot(page);
        return object(view, 'roadside-impact-particles')?.visible && view;
      }, 'the mailbox to emit particles on first contact');
      assert.equal(hit.drive.damage, ready.drive.damage);
      const brushing = await poll(async () => {
        const view = await snapshot(page);
        return object(view, 'roadside-impact-particles')?.visible && displacement(view) > 3 && view;
      }, 'visible letters and more than three units of mailbox movement');
      assert.equal(brushing.drive.damage, ready.drive.damage);
      await shot(page, `${name}-letters`);
      const settled = await poll(async () => {
        const view = await snapshot(page);
        return !object(view, 'roadside-impact-particles')?.visible && displacement(view) > 12 && view;
      }, 'letters expire and the mailbox stays displaced');
      assert.equal(settled.drive.damage, ready.drive.damage);
      t.diagnostic(`Mailbox moved ${displacement(settled).toFixed(2)} units at approach heading ${approach.heading.toFixed(3)} and the Hatchback kept three pips`);
      await shot(page, `${name}-rest`);
      await lift();
    });
  });
}

async function clearHouseMarker(page, opener, name, mobile) {
  const { spawn, objective: { destination } } = opener;
  const prefix = `${name}-${opener.id.toLowerCase()}`;
  const clearMarker = await waitForWorldDestination(page, opener.id, 3000, { fullBounds: true });
  assert.equal(visibleObjective(clearMarker).label, 'world-destination');
  const finger = mobile ? await holdPoint(page, 'right-zone', 2) : null;
  const approach = await poll(async () => {
    const view = await snapshot(page);
    return view.phase === 'driving' && view.drive.player.y <= destination.y + 93 && view;
  }, 'reach the house block under neutral input', straightDriveTimeout(opener));
  const { player } = approach.drive;
  assert.deepEqual(approach.input, neutral);
  assert.ok(Math.abs(player.x - spawn.x) < 2 && angleDifference(player.heading, spawn.heading) < .01);
  assert.ok(spawn.y - player.y > .9 * (spawn.y - destination.y), 'The car drives most of the route straight north');
  assert.ok(player.y - destination.y > 55 && player.speed >= .90 * hatchback.speed);
  assert.equal(approach.drive.damage, hatchback.maxDamage);

  if (finger) await contact(page, 'touchStart', [finger]);
  else await page.key('ArrowRight', 'rawKeyDown');
  try {
    const corrected = await poll(async () => {
      const view = await snapshot(page);
      return view.phase === 'driving' && view.input.right &&
        headingDelta(view.drive.player.heading, spawn.heading) >= .19 && view;
    }, 'make a small right correction toward the house marker', 1800);
    assert.deepEqual(corrected.input, { ...neutral, right: true, steering: 1 });
    assert.ok(headingDelta(corrected.drive.player.heading, spawn.heading) < .40);
  } finally {
    if (finger) await contact(page, 'touchEnd', [finger]);
    else await page.key('ArrowRight', 'keyUp');
  }

  assert.deepEqual((await snapshot(page)).input, neutral);
  await shot(page, `${prefix}-house-correction`);
  const finished = await phase(page, 'success');
  assert.equal(finished.drive.damage, hatchback.maxDamage);
  const finish = finished.drive.player;
  assert.ok(finish.x > spawn.x && finish.x >= destination.x - destination.radius && finish.y < player.y,
    'The car moved north and right to reach the offset marker');
  await shot(page, `${prefix}-house-clear`);
  return finished;
}

function controlPatch(bounds) {
  return { kind: 'shift', x: Math.ceil(bounds.x + 5), y: Math.ceil(bounds.y + 5),
    width: Math.floor(bounds.width - 10), height: Math.floor(bounds.height - 10), dy: 0 };
}

async function expectPressed(page, id, touch, evidenceName) {
  const initial = await snapshot(page);
  const bounds = control(initial, id).bounds;
  const point = await page.center(id);
  const before = await page.pixels();
  if (evidenceName) await writeFile(join(evidence, evidenceName + '-before.png'), before);
  if (touch) await contact(page, 'touchStart', [{ ...point, id: 1 }]);
  else await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
  await settle(page);
  const held = await snapshot(page);
  assert.equal(held.phase, initial.phase, id + ' must activate on release');
  assert.equal(object(held, 'keyboard-focus').visible, false);
  assert.deepEqual(control(held, id).bounds, bounds, id + ' must keep its hit area');
  const pixels = await page.pixels();
  const diff = await pixelSamples(page, before, { ...controlPatch(bounds), next: pixels.toString('base64') });
  assert.ok(diff.mean > 1 && diff.mismatch > .08, id + ' must visibly tint on pointer down: ' + JSON.stringify(diff));
  if (evidenceName) await writeFile(join(evidence, evidenceName + '-held.png'), pixels);
  return {
    point, before, bounds,
    async release(at = point) {
      if (touch) await contact(page, 'touchEnd');
      else await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 });
    },
  };
}

test('Pointer button faces tint while held and keyboard focus stays keyboard-only', { timeout: 65000 }, async () => {
  const regular = process.env.GTC_UI_TEST_ORIGIN ?? origin;
  const noRing = view => assert.equal(object(view, 'keyboard-focus').visible, false);
  await inBrowser('mobile-pressed', { width: 390, height: 600, mobile: true }, async page => {
    const garage = await expectPressed(page, 'nav:garage', true);
    await garage.release();
    noRing(await phase(page, 'garage'));
    const category = await expectPressed(page, 'garage:category:next', true, 'phone-garage-category');
    await category.release();
    const changed = await snapshot(page);
    assert.equal(object(changed, 'garage-category').text, 'Hatchback');
    noRing(changed);
    await shot(page, 'phone-garage-category-after');
    const thumbnail = await expectPressed(page, 'garage:thumbnail:city-hatchback', true);
    await contact(page, 'touchCancel');
    await settle(page);
    const restored = await pixelSamples(page, thumbnail.before,
      { ...controlPatch(thumbnail.bounds), next: (await page.pixels()).toString('base64') });
    assert.equal(restored.mismatch, 0, 'Touch cancellation must restore the thumbnail face');
    const sale = await expectPressed(page, 'garage:tab:sale', true);
    await sale.release();
    const forSale = await snapshot(page);
    assert.equal(control(forSale, 'garage:tab:sale').selected, true);
    assert.equal(control(forSale, 'garage:buy').enabled, false);
    noRing(forSale);
    const back = await expectPressed(page, 'garage:story', true);
    await back.release();
    noRing(await phase(page, 'home'));

    const job = await expectPressed(page, mission('C1-01'), true, 'phone-story-mission');
    await moveContacts(page, { ...job.point, y: job.point.y - 20, id: 1 });
    await job.release();
    noRing(await phase(page, 'home'));
    await pressStoryKey(page, 'End');
    await page.press('Tab');
    assert.ok(object(await snapshot(page), 'keyboard-focus').visible, 'Tab must visibly focus the Story control');
    const next = await expectPressed(page, mission('C1-01'), true);
    await next.release();
    noRing(await phase(page, 'briefing'));
    const play = await expectPressed(page, action('start'), true);
    await play.release();
    await phase(page, 'driving');
    const brake = await holdPoint(page, 'brake', 7);
    const pause = { ...await page.center('drive:pause'), id: 8 };
    await contact(page, 'touchStart', [brake]);
    await settle(page);
    assert.equal((await snapshot(page)).input.brake, true);
    const beforePause = await page.pixels();
    await contact(page, 'touchStart', [pause]);
    await settle(page);
    const heldPause = await snapshot(page);
    assert.equal(heldPause.phase, 'driving');
    assert.equal(heldPause.input.brake, true);
    const patch = controlPatch(control(heldPause, 'drive:pause').bounds);
    const pauseTint = await pixelSamples(page, beforePause,
      { ...patch, next: (await page.pixels()).toString('base64') });
    assert.ok(pauseTint.mean > 1 && pauseTint.mismatch > .08, 'A second touch must tint Pause while Brake is held');
    await contact(page, 'touchEnd', [pause]);
    noRing(await phase(page, 'pause'));
    await contact(page, 'touchEnd', [brake]);
  }, 'observe=1', regular);

  await inBrowser('garage-purchase-pressed', { width: 390, height: 568, mobile: true }, async page => {
    const seeded = { ...(await snapshot(page)).progress, bank: 700 };
    await page.read((key, value) => localStorage.setItem(key, JSON.stringify(value)), SAVE_KEY, seeded);
    await reload(page, 'home');
    await page.click('nav:garage');
    await phase(page, 'garage');
    await page.click('garage:tab:sale');
    for (let i = 0; i < 12 && !control(await snapshot(page), 'garage:buy').interactive; i += 1) await page.press('Tab');
    assert.ok(object(await snapshot(page), 'garage-scroll-thumb').visible, 'Use a genuinely scrollable Garage');
    const buy = await expectPressed(page, 'garage:buy', true);
    await moveContacts(page, { ...buy.point, y: buy.point.y - 15, id: 1 });
    await buy.release();
    const safe = await snapshot(page);
    assert.equal(safe.progress.bank, 700);
    assert.equal(safe.progress.ownedVehicleIds.includes('street-coupe'), false);
    const confirm = await expectPressed(page, 'garage:buy', true);
    await confirm.release();
    const purchased = await snapshot(page);
    assert.equal(purchased.progress.bank, 250);
    assert.equal(purchased.progress.ownedVehicleIds.filter(id => id === 'street-coupe').length, 1);
    noRing(purchased);
  }, 'observe=1', regular);

  await inBrowser('desktop-pressed', { width: 1200, height: 800 }, async page => {
    const garage = await expectPressed(page, 'nav:garage', false);
    await garage.release();
    noRing(await phase(page, 'garage'));
    const category = await expectPressed(page, 'garage:category:next', false, 'desktop-garage-category');
    const outside = { x: 10, y: category.point.y };
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...outside, button: 'left', buttons: 1 });
    await settle(page);
    const returned = await pixelSamples(page, category.before,
      { ...controlPatch(category.bounds), next: (await page.pixels()).toString('base64') });
    assert.equal(returned.mismatch, 0, 'Dragging outside must immediately restore the control face');
    await category.release(outside);
    assert.equal(object(await snapshot(page), 'garage-category').text, 'All');
    await shot(page, 'desktop-garage-category-after');
    await page.press('Tab');
    assert.ok(object(await snapshot(page), 'keyboard-focus').visible);
    await page.press('Tab');
    assert.equal((await snapshot(page)).focus, 'garage:tab:sale');
    await page.press('Space');
    assert.equal(control(await snapshot(page), 'garage:tab:sale').selected, true);
    const back = await expectPressed(page, 'garage:story', false);
    await back.release();
    noRing(await phase(page, 'home'));
    const job = await expectPressed(page, mission('C1-01'), false);
    await job.release();
    noRing(await phase(page, 'briefing'));
    const play = await expectPressed(page, action('start'), false, 'desktop-briefing-play');
    const drift = { x: play.point.x + 12, y: play.point.y + 5 };
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...drift, button: 'left', buttons: 1 });
    await settle(page);
    const driftTint = await pixelSamples(page, play.before,
      { ...controlPatch(play.bounds), next: (await page.pixels()).toString('base64') });
    assert.ok(driftTint.mean > 1 && driftTint.mismatch > .08, 'An in-button drift must keep the held face');
    await play.release(drift);
    await phase(page, 'driving');
    const pause = await expectPressed(page, 'drive:pause', false);
    await pause.release();
    noRing(await phase(page, 'pause'));
    await page.press('Tab');
    assert.equal((await snapshot(page)).focus, action('resume'));
    assert.ok(object(await snapshot(page), 'keyboard-focus').visible);
    await page.press('Enter');
    await phase(page, 'driving');
    await phase(page, 'success', straightDriveTimeout(chapter.missions[0]));
    const bank = await expectPressed(page, action('bank'), false, 'desktop-result-bank');
    await bank.release();
    const home = await phase(page, 'home');
    noRing(home);
    assert.equal(home.progress.bank, mainPayout);
  }, 'observe=1', regular);
});

test('Authored Home, briefing, paused driving, hands-off clear and single bank', { timeout: 70000 }, async () => {
  await inBrowser('desktop', {}, async page => {
    const { straightAndHouse: [first, ...otherOpeners], house, bends } = openingRoutes();
    const home = await snapshot(page);
    assert.deepEqual(home.progress.ownedVehicleIds, [hatchbackId]);
    assert.equal(object(home, 'menu-title').text, 'PALMERA BAY');
    assert.equal(object(home, 'bank-balance').text, money(0));
    assert.equal(page.responses.get('/src/content/world.json'), 200);
    assert.equal(page.responses.get('/src/content/chapter1.json'), 200);
    assert.equal(page.responses.has('/src/fixture.mjs'), false);
    const nodes = home.controls.filter(item => item.action === 'open');
    assert.deepEqual(nodes.map(({ value, enabled }) => [value, enabled]),
      chapter.missions.map(({ id }, index) => [id, index === 0]));
    assert.equal(object(home, 'route-road').type, 'Graphics');
    assert.ok(home.scene.some(node => node.label === 'map-tile' && node.type === 'Sprite' && node.visible));
    assert.ok(control(home, mission('C1-01')).interactive);
    await shot(page, 'desktop-story');
    await page.click(mission('C1-02'));
    assert.equal((await snapshot(page)).phase, 'home');

    const briefing = await openMission(page, 'C1-01');
    verifyDialog(briefing, ['Play', 'Story']);
    assert.equal(object(briefing, 'card-title').text, 'Reach the Marker');
    assert.match(object(briefing, 'card-instruction').text, /accelerates on its own.*straight.*marker/i);
    assert.equal(object(briefing, 'postcard-art:first-job').type, 'Sprite');
    verifyOpeningArt(briefing);
    const inset = object(briefing, 'teaching-inset');
    assert.equal(inset.type, 'Container');
    assert.ok(inset.visible && inset.bounds.width >= 55 && Math.abs(inset.bounds.width - inset.bounds.height) < 1);
    assert.equal(object(briefing, 'lesson-goal').type, 'Container');
    assert.equal(briefing.run.vehicleId, hatchbackId);
    assert.match(control(briefing, 'vehicle-picker').name, /City Hatchback · Tier 1/);
    await shot(page, 'desktop-briefing');

    await start(page);
    const releaseBrake = await holdBrake(page, false);
    const launch = await waitForHatchbackBody(page);
    assert.equal(launch.drive.damage, hatchback.maxDamage);
    assert.equal(launch.scene.filter(node => /^condition:\d+$/.test(node.label) && node.visible).length, hatchback.maxDamage);
    await assertOrangeBody(page, await page.pixels(), object(launch, 'player-car'));
    assert.equal(visibleObjective(launch).label, 'edge-destination');
    await verifyNeighborhood(page, launch);
    await shot(page, 'desktop-c1-01-closed-junction');
    await releaseBrake();
    await page.press('Escape');
    const paused = await phase(page, 'pause');
    verifyHud(paused);
    verifyDialog(paused, ['Resume', 'Back to menu']);
    assert.equal(paused.focus, null);
    assert.equal(paused.activeHost, true);
    await page.press('Tab', 8);
    assert.equal((await snapshot(page)).focus, action('home'));
    await page.press('Tab');
    assert.equal((await snapshot(page)).focus, action('resume'));
    assert.ok(object(await snapshot(page), 'keyboard-focus').bounds.width > 30);
    await page.press('Tab', 8);
    assert.equal((await snapshot(page)).focus, action('home'));
    await settle(page);
    const stopped = await page.pixels();
    await delay(350);
    assert.deepEqual((await snapshot(page)).drive, paused.drive);
    assert.ok(stopped.equals(await page.pixels()), 'Pause must freeze the rendered world and real game state');
    await shot(page, 'desktop-pause');

    await page.click(action('resume'));
    const active = await phase(page, 'driving');
    assert.equal(active.activeHost, true);
    assert.equal(active.modal, null);
    await shot(page, 'desktop-drive');
    const onRoad = await waitForWorldDestination(page, first.id, straightDriveTimeout(first));
    assert.deepEqual(onRoad.input, neutral);
    const mark = visibleObjective(onRoad);
    assert.equal(mark.label, 'world-destination');
    await assertWorldMarkerPixels(page, mark);
    await shot(page, 'desktop-c1-01-world-marker');
    const success = await phase(page, 'success');
    verifyMainSuccess(success);
    const haul = object(success, 'card-copy').text;
    assert.match(haul, /\$100/);
    await assertClear(page, 0, pendingMain);
    await shot(page, 'desktop-success');

    await reload(page, 'success');
    await assertClear(page, 0, pendingMain);
    await bank(page, 2);
    await assertClear(page, mainPayout, null);
    assertNextMission(await reload(page, 'home'), mainPayout);
    for (const opener of otherOpeners) {
      await openMission(page, opener.id);
      const active = await start(page);
      if (opener === house) {
        assert.equal(visibleObjective(active).label, 'edge-destination');
        const onRoad = await waitForWorldDestination(page, opener.id, straightDriveTimeout(opener));
        const mark = visibleObjective(onRoad, { allowGlowOverlap: true });
        assert.equal(mark.label, 'world-destination');
        assert.ok(mark.position.x > object(onRoad, 'player-car').position.x + 4);
        await clearHouseMarker(page, opener, 'desktop', false);
      } else {
        await phase(page, 'success', straightDriveTimeout(opener));
      }
      await bank(page);
    }
    await captureFirstBend(page, 'desktop', false, bends[0]);
  });
});

test('Isolated legacy C1-10 bonus cancels safely, carries condition and banks both payouts', { timeout: 36000 }, async () => {
  await inLegacyBonusBrowser('bonus-success', {}, async (page, staged) => {
    const entry = staged.missions[9];
    const earlier = staged.missions.slice(0, 9).map(({ id }) => id);
    const cleared = [...earlier, entry.id];
    await installSave(page, { version: 1, bank: 0, cleared: earlier, ownedVehicleIds: [hatchbackId], pending: null });
    await revealMission(page, entry.id);
    await openMission(page, entry.id);
    await start(page);
    const completed = await phase(page, 'success', straightDriveTimeout(entry));
    assert.equal(completed.drive.pickup, true);
    const pending = { ...pendingMain, missionId: entry.id, haul: entry.payout, firstClear: true };
    await assertClear(page, 0, pending, cleared);

    await page.click(action('bonus'));
    const bonus = await phase(page, 'bonus-briefing');
    verifyDialog(bonus, ['Start Bonus', 'Back to Success']);
    assert.equal(object(bonus, 'payout:Bonus payout').text, `+${money(entry.bonus.payout)}`);
    verifyBonusArt(bonus);
    await shot(page, 'desktop-bonus');
    await page.press('Escape');
    assert.equal(object(await phase(page, 'success'), 'card-copy').text, object(completed, 'card-copy').text);
    await assertClear(page, 0, pending, cleared);

    await page.click(action('bonus'));
    await phase(page, 'bonus-briefing');
    const active = await start(page);
    assert.equal(active.run.vehicleId, hatchbackId);
    assert.equal(active.drive.damage, hatchback.maxDamage);
    assert.equal(active.run.bonus, true);
    assert.equal(active.progress.pending, null);
    const { destination } = entry.bonus.objective;
    await parkAt(page, destination.y + 42, -1);
    const { player } = (await snapshot(page)).drive;
    await turnAcrossStreet(page, Math.atan2(destination.y - player.y, destination.x - player.x), .055);
    await phase(page, 'home', straightDriveTimeout(entry.bonus));
    await assertClear(page, entry.payout + entry.bonus.payout, null, cleared);
    await reload(page, 'home');
    await assertClear(page, entry.payout + entry.bonus.payout, null, cleared);
  });
});

test('An installed Coupe can bank the original C1-01 haul exactly once', { timeout: 15000 }, async () => {
  await inBrowser('released-opening-continue-only', {}, async page => {
    const { payout } = chapter.missions[0];
    const priorSave = {
      version: 1, bank: 275, cleared: ['C1-01', 'C1-02'], ownedVehicleIds: [STARTER_VEHICLE_ID],
      pending: { ...pendingMain, vehicleId: STARTER_VEHICLE_ID, damage: 2, firstClear: false },
    };
    const restored = await installSave(page, priorSave);
    verifyMainSuccess(restored);
    assert.deepEqual(restored.progress.pending, priorSave.pending);
    assert.equal(restored.run.vehicleId, STARTER_VEHICLE_ID);
    assert.equal(control(restored, action('bonus')), undefined);
    await shot(page, 'released-opening-continue-only');
    await bank(page, 2);
    await reload(page, 'home');
    await assertClear(page, priorSave.bank + payout, null, priorSave.cleared);
  });
});

test('An installed Coupe resumes the isolated legacy C1-15 bonus after reload', { timeout: 24000 }, async () => {
  await inLegacyBonusBrowser('legacy-coupe-save', {}, async (page, staged) => {
    const entry = staged.missions[14];
    const legacyVehicleId = 'street-coupe';
    const priorSave = {
      version: 1, bank: 275, cleared: staged.missions.slice(0, 15).map(({ id }) => id),
      ownedVehicleIds: [STARTER_VEHICLE_ID, legacyVehicleId],
      pending: { missionId: entry.id, haul: entry.payout, vehicleId: legacyVehicleId, damage: 4, firstClear: false },
    };
    const restored = await installSave(page, priorSave);
    const ownedVehicleIds = [...priorSave.ownedVehicleIds, hatchbackId];
    assert.deepEqual(restored.progress, { ...priorSave, ownedVehicleIds });
    assert.equal(restored.run.vehicleId, legacyVehicleId);
    await page.click(action('bonus'));
    const briefing = await phase(page, 'bonus-briefing');
    assert.equal(briefing.run.vehicleId, legacyVehicleId);
    const active = await start(page);
    assert.equal(active.run.vehicleId, legacyVehicleId);
    assert.equal(active.run.bonus, true);
    assert.equal(active.drive.damage, priorSave.pending.damage);
    verifyDamageStage(active, 'damaged', true);
    await shot(page, 'legacy-coupe-resumed-bonus');
    const home = await phase(page, 'home', straightDriveTimeout(entry.bonus, vehicles[legacyVehicleId]));
    assert.deepEqual(home.progress, {
      ...priorSave, ownedVehicleIds, pending: null, bank: priorSave.bank + entry.payout + entry.bonus.payout,
    });
    assert.deepEqual(await storage(page), home.progress);
    await revealMission(page, entry.id);
    assert.equal((await openMission(page, entry.id)).run.vehicleId, hatchbackId);
  });
});

test('390×600 short and sustained screen holds match keyboard steering at cruise', { timeout: 26000 }, async t => {
  async function pulse(inputType, tickTarget) {
    let result;
    await inBrowser(`mobile-digital-${inputType}-${tickTarget}`, { width: 390, height: 600, mobile: true }, async page => {
      await openMission(page, 'C1-01');
      await start(page);
      await poll(async () => (await snapshot(page)).drive.player.speed === hatchback.speed,
        'the City Hatchback to reach cruise speed');
      const finger = await holdPoint(page, 'right-zone', 1);
      const touch = inputType === 'touch';
      await page.read((eventType, tickTarget, step) => {
        const read = () => {
          const { drive, input } = window.__getawayScene();
          return { input, elapsed: drive.elapsed, player: drive.player };
        };
        window.digitalPulse = new Promise((resolve, reject) => {
          window.addEventListener(eventType, () => {
            const before = read();
            const samples = {};
            function sample() {
              const frame = read();
              const ticks = Math.round((frame.elapsed - before.elapsed) / step);
              if (frame.input.right && ticks > 0) samples[ticks] = frame;
              if (ticks >= tickTarget) {
                if (frame.input.right) resolve({ before, samples });
                else reject(new Error('Steering was released during the matched pulse'));
              } else requestAnimationFrame(sample);
            }
            requestAnimationFrame(sample);
          }, { capture: true, once: true });
        });
      }, touch ? 'pointerdown' : 'keydown', tickTarget, STEP);
      if (touch) await contact(page, 'touchStart', [finger]);
      else await page.key('ArrowRight', 'rawKeyDown');
      result = await page.read(() => window.digitalPulse);
      if (touch) await contact(page, 'touchEnd', [finger]);
      else await page.key('ArrowRight', 'keyUp');
      assert.equal(result.before.player.speed, hatchback.speed);
      assert.deepEqual(result.before.input, neutral);
      for (const { input } of Object.values(result.samples)) {
        assert.deepEqual(input, { ...neutral, right: true, steering: 1 });
      }
      const lifted = await snapshot(page);
      assert.deepEqual(lifted.input, neutral);
      verifySteeringCues(lifted);
      await settle(page);
      const settled = await snapshot(page);
      assert.ok(angleDifference(lifted.drive.player.heading, settled.drive.player.heading) < 1e-6);
    });
    return result;
  }

  for (const [label, minimum, target] of [['tap', 2, 4], ['hold', 10, 14]]) {
    const touch = await pulse('touch', target);
    const keyboard = await pulse('key', target);
    const ticks = Math.max(...Object.keys(touch.samples).map(Number).filter(tick => keyboard.samples[tick]));
    assert.ok(ticks >= minimum, `Both controls sampled matching ${label} ticks, saw ${ticks}`);
    const measure = ({ before, samples }) => {
      const { player } = samples[ticks];
      return { yaw: headingDelta(player.heading, before.player.heading), speed: player.speed };
    };
    const actual = measure(touch);
    const expected = measure(keyboard);
    assert.ok(actual.yaw > .035);
    assert.ok(Math.abs(actual.yaw - expected.yaw) < 1e-6);
    assert.ok(Math.abs(actual.speed - expected.speed) < 1e-6);
    t.diagnostic(`${label}: ${ticks} matching ticks, ${(actual.yaw * 180 / Math.PI).toFixed(2)}° yaw and ${actual.speed.toFixed(2)} speed for touch and key`);
  }
});

for (const [width, height] of [[390, 600], [320, 568], [720, 390]]) {
  test(`${width}×${height} screen sides steer from touch-down and the center brake wins on both edges`, { timeout: 18000 }, async () => {
    await inBrowser(`mobile-split-sides-${width}`, { width, height, mobile: true }, async page => {
      await openMission(page, 'C1-01');
      const view = await start(page);
      verifyTouchControls(view);
      visibleObjective(view);
      verifySteeringCues(view);
      await shot(page, `mobile-${width}-split-neutral`);
      const { bounds: brake } = control(view, 'drive:brake');
      for (const x of [brake.x + 2, brake.x + brake.width - 2]) {
        const finger = { x, y: brake.y + brake.height / 2, id: 1 };
        await contact(page, 'touchStart', [finger]);
        const pressed = await snapshot(page);
        assert.deepEqual(pressed.input, { ...neutral, brake: true });
        assert.equal(object(pressed, 'held:brake').visible, true);
        verifySteeringCues(pressed);
        await contact(page, 'touchEnd', [finger]);
        assert.deepEqual((await snapshot(page)).input, neutral);
      }

      const releaseBrake = await holdBrake(page, true);
      await poll(async () => (await snapshot(page)).drive.player.speed === 0, 'the brake to park the car');
      const stopped = { ...neutral, brake: true };
      for (const direction of [-1, 1]) {
        const key = direction < 0 ? 'left' : 'right';
        const finger = { x: direction < 0 ? 4 : width - 4, y: height - 8, id: 2 };
        const expected = { ...stopped, [key]: true, steering: direction };
        const downHeading = (await snapshot(page)).drive.player.heading;
        await contact(page, 'touchStart', [finger]);
        const pressed = await snapshot(page);
        assert.deepEqual(pressed.input, expected);
        verifySteeringCues(pressed, direction < 0, direction > 0);
        const across = { ...finger, x: width - finger.x, y: Math.floor(height / 2) };
        await moveContacts(page, across);
        assert.deepEqual((await snapshot(page)).input, expected, 'moving across the screen keeps the original side');
        await poll(async () => {
          const active = await snapshot(page);
          return direction * headingDelta(active.drive.player.heading, downHeading) >= .10;
        }, `the held ${key} side to rotate the car`);
        await contact(page, 'touchEnd', [across]);
        const released = await snapshot(page);
        assert.deepEqual(released.input, stopped);
        verifySteeringCues(released);
      }
      await releaseBrake();
      assert.deepEqual((await snapshot(page)).input, neutral);
      const pause = { ...await page.center('drive:pause'), id: 1 };
      await contact(page, 'touchStart', [pause]);
      assert.deepEqual((await snapshot(page)).input, neutral);
      await contact(page, 'touchEnd', [pause]);
      const paused = await phase(page, 'pause');
      assert.deepEqual(paused.input, neutral);
      assert.equal(control(paused, 'drive:left-zone'), undefined);
      assert.equal(control(paused, 'drive:right-zone'), undefined);
      assert.equal(control(paused, 'drive:brake'), undefined);
    });
  });
}

test('The canvas scopes selection and cancels the trusted context menu on the game surface', { timeout: 18000 }, async () => {
  await inBrowser('canvas-selection', { width: 390, height: 600, mobile: true }, async page => {
    const contract = await page.read(() => {
      const canvas = document.querySelector('canvas');
      document.addEventListener('contextmenu', event => {
        if (event.target === canvas && event.isTrusted) setTimeout(() => {
          window.observedCanvasMenu = { trusted: event.isTrusted, cancelable: event.cancelable, prevented: event.defaultPrevented };
        }, 0);
      }, { capture: true });
      const fire = (target, type) => target.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
      const style = getComputedStyle(canvas);
      return {
        select: style.userSelect,
        webkitSelect: style.webkitUserSelect,
        touch: style.touchAction,
        bodySelect: getComputedStyle(document.body).userSelect,
        canvasSelectAllowed: fire(canvas, 'selectstart'),
        bodySelectAllowed: fire(document.body, 'selectstart'),
        bodyMenuAllowed: fire(document.body, 'contextmenu'),
      };
    });
    const pointer = { x: 145, y: 314, button: 'right', clickCount: 1 };
    await page.send('Input.dispatchMouseEvent', { ...pointer, type: 'mousePressed', buttons: 2 });
    await page.send('Input.dispatchMouseEvent', { ...pointer, type: 'mouseReleased', buttons: 0 });
    const menu = await poll(() => page.read(() => window.observedCanvasMenu), 'trusted canvas contextmenu');
    assert.deepEqual({ ...contract, menu }, {
      select: 'none', webkitSelect: 'none', touch: 'none', bodySelect: 'auto',
      canvasSelectAllowed: false, bodySelectAllowed: true, bodyMenuAllowed: true,
      menu: { trusted: true, cancelable: true, prevented: true },
    });
    // Blink does not expose Safari's callout property through computed styles.
    const styleSource = await readFile(new URL('../../src/styles.css', import.meta.url), 'utf8');
    assert.match(styleSource, /#stage\s*\{[^}]*-webkit-touch-callout:\s*none\s*;/);
  });
});

for (const [width, height] of [[390, 600], [320, 568]]) {
  test(`${width}×${height} held brake stays stopped and allows a second steering finger`, { timeout: 18000 }, async () => {
    await inBrowser(`mobile-brake-hold-${width}`, { width, height, mobile: true }, async page => {
      await openMission(page, 'C1-01');
      await start(page);
      const brake = await holdPoint(page, 'brake', 1);
      await poll(async () => (await snapshot(page)).drive.player.speed >= 90, 'forward speed before braking');
      await contact(page, 'touchStart', [brake]);
      const stopped = await poll(async () => {
        const view = await snapshot(page);
        return view.input.brake && view.drive.player.speed === 0 && view.drive.player;
      }, 'the mobile brake to reach a stop');
      await delay(1450);
      let view = await snapshot(page);
      assert.deepEqual(view.input, { ...neutral, brake: true });
      assert.deepEqual(view.drive.player, stopped, 'the held pedal keeps the car parked');
      assert.equal(await page.read(() => getSelection().toString()), '');
      await shot(page, `mobile-${width}-long-brake-hold`);

      const finger = await holdPoint(page, 'right-zone', 2);
      await contact(page, 'touchStart', [finger]);
      view = await poll(async () => {
        const scene = await snapshot(page);
        return scene.input.brake && scene.input.steering === 1 && !scene.input.touchSteering &&
          headingDelta(scene.drive.player.heading, stopped.heading) > .09 && scene;
      }, 'the second finger to pivot the nose right while keeping the brake held');
      assert.deepEqual([view.drive.player.x, view.drive.player.y, view.drive.player.speed], [stopped.x, stopped.y, 0]);

      if (width === 320) await contact(page, 'touchCancel');
      else {
        await contact(page, 'touchEnd', [finger]);
        assert.deepEqual((await snapshot(page)).input, { ...neutral, brake: true });
        await contact(page, 'touchEnd', [brake]);
      }
      await poll(async () => {
        const scene = await snapshot(page);
        return !scene.input.brake && scene.drive.player.speed > 0;
      }, 'normal forward acceleration after release');
      view = await snapshot(page);
      assert.deepEqual(view.input, neutral);
      verifySteeringCues(view);
    });
  });
}

test('390×600 opposite screen holds cancel and release independently of the brake', { timeout: 23000 }, async () => {
  await inBrowser('mobile-controls', { width: 390, height: 600, mobile: true }, async page => {
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 3 });
    await openMission(page, 'C1-01');
    const idle = await start(page);
    verifyTouchControls(idle);
    verifySteeringCues(idle);
    assert.equal(object(idle, 'held:brake').visible, false);
    const brake = await holdPoint(page, 'brake', 1);
    const right = await holdPoint(page, 'right-zone', 2);
    const left = await holdPoint(page, 'left-zone', 3);
    const parked = { ...neutral, brake: true };
    await contact(page, 'touchStart', [brake]);
    await poll(async () => (await snapshot(page)).drive.player.speed === 0, 'the touch brake to bring the car to a full stop');
    await contact(page, 'touchStart', [right]);
    await poll(async () => object(await snapshot(page), 'held:right').visible, 'right-side held feedback');
    assert.deepEqual((await snapshot(page)).input, { ...parked, right: true, steering: 1 });
    await shot(page, 'mobile-390-controls-steering-and-brake');

    await contact(page, 'touchStart', [left]);
    const combined = await snapshot(page);
    assert.deepEqual(combined.input, { ...parked, left: true, right: true });
    verifySteeringCues(combined, true, true);
    assert.equal(object(combined, 'held:brake').visible, true);
    await settle(page);
    const { heading, x, y } = combined.drive.player;
    const stationary = (await snapshot(page)).drive.player;
    assert.deepEqual([stationary.heading, stationary.x, stationary.y, stationary.speed], [heading, x, y, 0],
      'opposite contacts hold the heading and position');
    await shot(page, 'mobile-390-controls-three-contacts');

    await contact(page, 'touchEnd', [right]);
    const leftOnly = { ...neutral, left: true, steering: -1 };
    assert.deepEqual((await snapshot(page)).input, { ...leftOnly, brake: true });
    verifySteeringCues(await snapshot(page), true, false);
    await contact(page, 'touchEnd', [brake]);
    assert.deepEqual((await snapshot(page)).input, leftOnly);
    assert.equal(object(await snapshot(page), 'held:brake').visible, false);
    await contact(page, 'touchStart', [right]);
    assert.deepEqual((await snapshot(page)).input, { ...neutral, left: true, right: true });
    await contact(page, 'touchEnd', [left]);
    assert.deepEqual((await snapshot(page)).input, { ...neutral, right: true, steering: 1 });

    const sameSide = { ...right, id: 3, y: right.y + 40 };
    await contact(page, 'touchStart', [sameSide]);
    await contact(page, 'touchEnd', [right]);
    assert.deepEqual((await snapshot(page)).input, { ...neutral, right: true, steering: 1 });
    await contact(page, 'touchStart', [brake]);
    await contact(page, 'touchCancel');
    const canceled = await snapshot(page);
    assert.deepEqual(canceled.input, neutral);
    verifySteeringCues(canceled);
    assert.equal(object(canceled, 'held:brake').visible, false);
    const released = canceled.drive.player;
    await poll(async () => {
      const player = (await snapshot(page)).drive?.player;
      return player && Math.hypot(player.x - released.x, player.y - released.y) > 4;
    }, 'vehicle to move again after cancellation');
  });
});

test('Mobile driving releases captured controls on lost capture, pause, resize, and backgrounding', { timeout: 26000 }, async () => {
  await inBrowser('mobile-controls-lifecycle', { width: 390, height: 600, mobile: true }, async page => {
    await openMission(page, 'C1-01');
    await start(page);

    async function engage(observeSteer = false) {
      const brake = await holdPoint(page, 'brake', 1);
      const right = await holdPoint(page, 'right-zone', 2);
      await contact(page, 'touchStart', [brake]);
      if (observeSteer) await page.read(() => {
        const canvas = document.querySelector('canvas');
        const observed = window.steerCapture = {};
        canvas.addEventListener('pointerdown', event => { observed.id = event.pointerId; }, { once: true });
        canvas.addEventListener('gotpointercapture', event => {
          if (event.pointerId === observed.id) observed.got = event.isTrusted;
        });
        canvas.addEventListener('lostpointercapture', event => {
          if (event.pointerId === observed.id) observed.lost = event.isTrusted;
        });
      });
      await contact(page, 'touchStart', [right]);
      if (observeSteer) {
        await moveContacts(page, { ...right, x: right.x + 5 });
        assert.equal(await page.read(() => window.steerCapture.got), true);
      }
      assert.deepEqual((await snapshot(page)).input, { ...neutral, brake: true, right: true, steering: 1 });
      return { brake, right };
    }

    function verifyReset(view) {
      assert.deepEqual(view.input, neutral);
      verifySteeringCues(view);
      assert.equal(object(view, 'held:brake').visible, false);
    }

    async function verifyLift({ brake, right }) {
      await moveContacts(page, { ...brake, x: brake.x + 8 }, { ...right, x: right.x - 130 });
      verifyReset(await snapshot(page));
      await contact(page, 'touchEnd');
      verifyReset(await snapshot(page));
    }

    const { right } = await engage(true);
    assert.equal(await page.read(() => {
      const canvas = document.querySelector('canvas');
      const { id } = window.steerCapture;
      if (!canvas.hasPointerCapture(id)) return false;
      canvas.releasePointerCapture(id);
      return true;
    }), true);
    await moveContacts(page, { ...right, x: right.x - 70 });
    assert.equal(await page.read(() => window.steerCapture.lost), true);
    let view = await snapshot(page);
    assert.deepEqual(view.input, { ...neutral, brake: true });
    verifySteeringCues(view);
    await contact(page, 'touchEnd');
    verifyReset(await snapshot(page));

    const paused = await engage();
    await page.press('Escape');
    view = await phase(page, 'pause');
    assert.deepEqual(view.input, neutral);
    assert.equal(object(view, 'drive:right-zone'), undefined);
    assert.equal(object(view, 'drive:brake'), undefined);
    await page.press('Escape');
    verifyReset(await phase(page, 'driving'));
    await verifyLift(paused);

    const resized = await engage();
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 360, height: 620, deviceScaleFactor: 1, mobile: true, screenWidth: 360, screenHeight: 620,
    });
    view = await poll(async () => {
      const scene = await snapshot(page);
      return scene.width === 360 && scene.height === 620 && scene;
    }, 'active Pixi drive to resize');
    assert.equal(view.phase, 'driving');
    verifyTouchControls(view);
    verifyReset(view);
    await verifyLift(resized);

    const backgrounded = await engage();
    const foreground = await page.background();
    try {
      assert.deepEqual((await phase(page, 'pause')).input, neutral);
    } finally {
      await foreground();
    }
    await page.press('Escape');
    verifyReset(await phase(page, 'driving'));
    await verifyLift(backgrounded);
  });
});

test('Wider touch-capable driving offers screen sides and keeps keyboard input available', { timeout: 18000 }, async () => {
  await inBrowser('wide-touch-controls', { width: 900, height: 640 }, async page => {
    await openMission(page, 'C1-01');
    const desktop = await start(page);
    for (const id of ['drive:left', 'drive:brake', 'drive:right']) assert.ok(control(desktop, id).interactive);
    assert.ok(object(desktop, 'drive-help').visible);
    assert.equal(control(desktop, 'drive:left-zone'), undefined);
    const existingBrake = await page.center('drive:brake');
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...existingBrake, button: 'left', buttons: 1 });
    assert.deepEqual((await snapshot(page)).input, { ...neutral, brake: true });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...existingBrake, button: 'left' });
    assert.deepEqual((await snapshot(page)).input, neutral);
    await shot(page, 'desktop-900-controls');

    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    const hybrid = await poll(async () => {
      const view = await snapshot(page);
      return view.width === 900 && control(view, 'drive:left-zone') && view;
    }, 'the same wide canvas to expose touch controls');
    verifyTouchControls(hybrid);
    const finger = await holdPoint(page, 'left-zone', 1);
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: finger.x, y: finger.y, button: 'left', buttons: 1 });
    assert.deepEqual((await snapshot(page)).input, neutral);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: finger.x, y: finger.y, button: 'left' });
    await page.key('ArrowDown', 'rawKeyDown');
    await contact(page, 'touchStart', [finger]);
    const touch = (await snapshot(page)).input;
    assert.deepEqual(touch, { ...neutral, brake: true, left: true, steering: -1 });
    await page.key('ArrowRight', 'rawKeyDown');
    assert.deepEqual((await snapshot(page)).input, { ...neutral, brake: true, left: true, right: true });
    await page.key('ArrowLeft', 'rawKeyDown');
    assert.deepEqual((await snapshot(page)).input, { ...neutral, brake: true, left: true, right: true });
    await page.key('ArrowRight', 'keyUp');
    assert.deepEqual((await snapshot(page)).input, { ...neutral, brake: true, left: true, steering: -1 });
    await page.key('ArrowLeft', 'keyUp');
    assert.deepEqual((await snapshot(page)).input, touch);
    await contact(page, 'touchEnd');
    assert.deepEqual((await snapshot(page)).input, { ...neutral, brake: true });
    await page.key('ArrowDown', 'keyUp');
    assert.deepEqual((await snapshot(page)).input, neutral);
  });
});

for (const [width, height] of [[390, 600], [320, 568]]) {
  test(`${width}×${height} leads the opening drives to the target and clears both bends`, { timeout: 85000 }, async () => {
    await inBrowser(`mobile-markers-${width}`, { width, height, mobile: true }, async page => {
      await shot(page, `mobile-${width}-story`);
      const { straightAndHouse: opening, house, bends } = openingRoutes();
      for (const opener of opening) {
        const { id, spawn, objective } = opener;
        const houseMarker = opener === house;
        const preview = await openMission(page, id);
        assert.equal(Boolean(object(preview, 'teaching-inset')), id === 'C1-01');
        assert.equal(object(preview, 'drive:left-zone'), undefined);
        if (id === 'C1-01') {
          verifyOpeningArt(preview);
          await shot(page, `mobile-${width}-briefing`);
        }
        const active = await start(page);
        verifyTouchControls(active);
        assert.ok(angleDifference(active.drive.player.heading, spawn.heading) < 1e-6);
        assert.ok(Math.hypot(active.drive.player.x - spawn.x, active.drive.player.y - spawn.y) < 6);
        const releaseBrake = await holdBrake(page, true);
        await settle(page);
        const view = await waitForHatchbackBody(page);
        assert.deepEqual([view.width, view.height], [width, height]);
        assert.match(object(view, 'objective-text').text, /reach the marker/i);
        assert.deepEqual(view.drive.objective, objective);
        const cue = visibleObjective(view);
        assert.equal(cue.label, 'edge-destination', `${id} starts with the longer target outside the playfield`);
        const car = object(view, 'player-car');
        assert.ok(Math.abs(cue.position.x - car.position.x) < (houseMarker ? 8 : 4) && cue.position.y < car.position.y,
          `${id} cue points down the street`);
        const screen = await page.pixels();
        assert.ok(await pixelSamples(page, screen, { kind: 'aqua', ...cue.position }) > 70);
        await assertOrangeBody(page, screen, car);
        if (id === 'C1-01') await verifyNeighborhood(page, view);
        if (id === 'C1-01' || houseMarker) await shot(page, `mobile-${width}-${id.toLowerCase()}-edge-cue`);
        await releaseBrake();
        if (id === 'C1-01' && width === 320) await shot(page, 'mobile-320-controls-neutral');
        if (id === 'C1-01' && width === 390) {
          await page.click('drive:pause');
          await phase(page, 'pause');
          await shot(page, 'mobile-390-pause');
          await page.click(action('resume'));
        }
        const onRoad = await waitForWorldDestination(page, id, straightDriveTimeout(opener));
        assert.deepEqual(onRoad.input, neutral);
        const mark = visibleObjective(onRoad, { allowGlowOverlap: houseMarker });
        assert.equal(mark.label, 'world-destination');
        const markerOffset = mark.position.x - object(onRoad, 'player-car').position.x;
        if (houseMarker) {
          assert.ok(markerOffset > 4, 'The on-road marker is to the right of the lane center');
        } else {
          assert.ok(Math.abs(markerOffset) < 4);
          await assertWorldMarkerPixels(page, mark);
          if (id === 'C1-01') await shot(page, `mobile-${width}-${id.toLowerCase()}-drive`);
        }
        const success = houseMarker ? await clearHouseMarker(page, opener, `mobile-${width}`, true) : await phase(page, 'success');
        assert.equal(object(success, 'drive:right-zone'), undefined);
        assert.equal(object(success, 'drive:brake'), undefined);
        if (id === 'C1-01') {
          verifyMainSuccess(success);
          if (width === 390) await shot(page, 'mobile-390-success');
        }
        await bank(page);
      }
      assert.deepEqual((await storage(page)).cleared, opening.map(({ id }) => id));
      await captureFirstBend(page, `mobile-${width}`, true, bends[0]);
      await bank(page);
      await captureFirstBend(page, `mobile-${width}`, true, bends[1], -1);
    });
  });
}

async function turnAcrossStreet(page, target, tolerance = .105) {
  const liftBrake = await holdBrake(page, false);
  await delay(110);
  const initial = (await snapshot(page)).drive.player.heading;
  const turn = Math.atan2(Math.sin(target - initial), Math.cos(target - initial));
  if (Math.abs(turn) < tolerance) {
    await liftBrake();
    return;
  }
  const direction = turn < 0 ? 'ArrowLeft' : 'ArrowRight';
  await page.key(direction, 'rawKeyDown');
  try {
    await page.read(({ target, tolerance }) => new Promise((resolve, reject) => {
      const deadline = performance.now() + 4200;
      function sample(time) {
        const view = window.__getawayScene();
        if (view.phase === 'driving') {
          const delta = view.drive.player.heading - target;
          if (Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) < tolerance) {
            resolve(true);
            return;
          }
        }
        if (time >= deadline) reject(new Error(`Keyboard steering did not reach ${target.toFixed(2)} radians`));
        else requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    }), { target, tolerance });
  } finally {
    await page.key(direction, 'keyUp');
    await liftBrake();
  }
}

function waitForCondition(page, amount) {
  return poll(async () => (await snapshot(page)).drive?.damage === amount, `${amount} condition pips`, 3500);
}

async function parkAt(page, targetY, direction) {
  await poll(async () => direction * ((await snapshot(page)).drive.player.y - targetY) >= 0,
    `reach the frontage near y${targetY}`, 6500);
  const liftBrake = await holdBrake(page, false);
  try {
    await poll(async () => (await snapshot(page)).drive.player.speed === 0, 'stop before aiming across the street');
  } finally {
    await liftBrake();
  }
}

async function aimAtOpeningFacade(page, target = 0, approach = 1) {
  await parkAt(page, 1352, -1);
  await turnAcrossStreet(page, (approach > 0 ? 0 : Math.PI) + target, .045);
}

function eastSupport(player) {
  return player.x + (Math.abs(Math.cos(player.heading)) * hatchback.length +
    Math.abs(Math.sin(player.heading)) * hatchback.width) / 2;
}

function verifyEastFacade(hit, lane) {
  const { player, damage } = hit.drive;
  assert.equal(damage, damagedCondition);
  assert.ok(bodyFits(lane, hatchback, player), 'the hull stays outside the painted facade');
  assert.ok(player.y > 1297 && player.y < 1352, JSON.stringify(player));
  assert.ok(eastSupport(player) > 177.15 && eastSupport(player) < 178, JSON.stringify(player));
}

test('an opening drive meets the visible closure and the seawall on separate runs', { timeout: 22000 }, async () => {
  await inBrowser('physical-street-boundaries', { width: 390, height: 600, mobile: true }, async page => {
    await openMission(page, 'C1-01');
    await start(page);
    await turnAcrossStreet(page, 0, .045);
    await waitForCondition(page, damagedCondition);
    const gate = await snapshot(page);
    const edge = eastSupport(gate.drive.player);
    assert.ok(edge > 168.39 && edge < 169.24, JSON.stringify(gate.drive.player));
    assert.ok(object(gate, 'closure-sidewalk-fences').visible);
    await shot(page, 'physical-closure-390');

    await reload(page, 'home');
    await openMission(page, 'C1-01');
    await start(page);
    await turnAcrossStreet(page, Math.PI / 2, .036);
    await poll(async () => (await snapshot(page)).drive.damage === damagedCondition, 'the seawall hard contact', 8000);
    const shore = (await snapshot(page)).drive.player;
    const south = shore.y + (Math.abs(Math.sin(shore.heading)) * hatchback.length +
      Math.abs(Math.cos(shore.heading)) * hatchback.width) / 2;
    assert.ok(south > 1974.55 && south < 1975.4, JSON.stringify(shore));
    await shot(page, 'physical-seawall-390');
  });
});

for (const [width, height, target, direction, wait, approach = 1] of [
  [320, 568, 0, -1, 450], [320, 568, .22, 1, 0, -1],
  [320, 568, .22, -1, 0], [320, 568, 0, 1, 0],
  [390, 600, 0, 1, 450], [390, 600, -.22, -1, 0],
  [390, 600, -.22, 1, 0], [390, 600, 0, -1, 0],
  [1200, 800, .22, -1, 0], [1200, 800, -.22, 1, 250],
]) {
  const mobile = width < 680;
  const mode = mobile ? 'screen-side' : 'keyboard';
  const name = `facade-${width}-${target ? 'corner' : 'frontal'}-${direction < 0 ? 'left' : 'right'}-${mode}`;
  test(`${name} steers away with the brake released`, { timeout: 16000 }, async t => {
    await inBrowser(name, { width, height, mobile }, async page => {
      const world = JSON.parse(await readFile(new URL('../../src/content/world.json', import.meta.url), 'utf8'));
      const lane = makeMap(world, chapter.missions[0].mapPieceIds, { driveOnLand: true });
      await openMission(page, 'C1-01');
      await start(page);
      await aimAtOpeningFacade(page, target, approach);
      await waitForCondition(page, damagedCondition);
      if (!target && approach > 0) verifyEastFacade(await snapshot(page), lane);
      if (wait) await delay(wait);
      const impact = await snapshot(page);
      assert.equal(impact.input.brake, false);
      const wallX = impact.drive.player.x;
      assert.ok(approach > 0 ? wallX > 163 : wallX < 93, 'the car has crossed the curb into the facade');
      assert.ok(bodyFits(lane, hatchback, impact.drive.player), JSON.stringify(impact.drive.player));
      let lift;
      if (mobile) {
        const finger = await holdPoint(page, direction < 0 ? 'left-zone' : 'right-zone', 3);
        await contact(page, 'touchStart', [finger]);
        lift = () => contact(page, 'touchEnd', [finger]);
      } else {
        const key = direction < 0 ? 'ArrowLeft' : 'ArrowRight';
        await page.key(key, 'rawKeyDown');
        lift = () => page.key(key, 'keyUp');
      }
      const startedAt = performance.now();
      let cleared;
      try {
        cleared = await poll(async () => {
          const view = await snapshot(page);
          assert.equal(view.phase, 'driving');
          assert.equal(view.input.brake, false);
          assert.equal(view.drive.damage, damagedCondition);
          assert.ok(bodyFits(lane, hatchback, view.drive.player), JSON.stringify(view.drive.player));
          assert.deepEqual(view.input, { ...neutral, [direction < 0 ? 'left' : 'right']: true, steering: direction });
          return approach * (wallX - view.drive.player.x) >= 8 && view.drive.player.speed >= 35 && view;
        }, 'the car to pull eight units clear under its own power', 4800);
      } finally {
        await lift();
      }
      const elapsed = performance.now() - startedAt;
      await poll(async () => {
        const view = await snapshot(page);
        assert.deepEqual(view.input, neutral);
        assert.equal(view.drive.damage, damagedCondition);
        return approach * (cleared.drive.player.x - view.drive.player.x) > 3 && view.drive.player.speed >= 35;
      }, 'release to keep driving away from the facade', 1100);
      await shot(page, name);
      t.diagnostic(`${Math.abs(cleared.input.steering).toFixed(3)} steering cleared in ${(elapsed / 1000).toFixed(2)}s with two pips`);
    });
  });
}

const damageArtPaths = ['damaged', 'critical'].map(stage => `/assets/gameplay/canal-ward/cars/city-hatchback-${stage}.png`);
const smokePuffs = view => view.scene.filter(node => node.label?.startsWith('engine-smoke:') && node.visible);

function verifyDamageStage(view, stage, procedural = false) {
  const prefix = procedural ? 'procedural-car-body' : 'city-hatchback';
  const label = stage === 'healthy' ? (procedural ? prefix : `${prefix}-body`) :
    (procedural ? `${prefix}-${stage}` : `${prefix}-${stage}-body`);
  assert.equal(object(view, label)?.type, procedural ? 'Graphics' : 'Sprite', label);
  assert.equal(object(view, label).ancestor, 'player-car');
  assert.equal(object(view, 'engine-smoke').visible, stage !== 'healthy');
  if (stage !== 'healthy') {
    const labels = view.scene.map(node => node.label);
    assert.ok(labels.indexOf('engine-smoke') < labels.indexOf('world-destination'));
    assert.ok(smokePuffs(view).length >= 2, 'visible hood smoke');
  }
}

async function waitForDamageStage(page, stage, procedural = false) {
  const label = procedural ? `procedural-car-body-${stage}` : `city-hatchback-${stage}-body`;
  const view = await poll(async () => {
    const scene = await snapshot(page);
    return object(scene, label)?.visible && scene;
  }, `${stage} ${procedural ? 'procedural body' : 'hatchback texture'}`, 3500);
  verifyDamageStage(view, stage, procedural);
  return view;
}

test('A real high-speed turn leaves tire traces that stay fixed through pause and resize', { timeout: 16000 }, async () => {
  await inBrowser('driving-tire-traces', { width: 960, height: 700 }, async page => {
    await openMission(page, 'C1-01');
    await start(page);
    await poll(async () => (await snapshot(page)).drive.player.speed === hatchback.speed, 'cruise');
    await page.key('ArrowRight', 'rawKeyDown');
    try {
      await poll(async () => {
        const view = await snapshot(page);
        return object(view, 'skid-marks').bounds.height > 16 &&
          angleDifference(view.drive.player.heading, view.drive.player.travelHeading) > .24;
      }, 'separate tire traces from committed steering', 1600);
    } finally {
      await page.key('ArrowRight', 'keyUp');
    }
    await page.press('Escape');
    const paused = await phase(page, 'pause');
    const tracks = object(paused, 'skid-marks').bounds;
    assert.ok(tracks.width > 10 && tracks.height > 16);
    await delay(140);
    const held = await snapshot(page);
    assert.deepEqual(held.drive.player, paused.drive.player);
    assert.deepEqual(object(held, 'skid-marks').bounds, tracks);
    for (const [width, height] of [[720, 640], [960, 700]]) {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      const resized = await poll(async () => {
        const view = await snapshot(page);
        return view.width === width && view.height === height && view;
      }, 'paused world to rebuild at the new viewport');
      assert.equal(resized.phase, 'pause');
      assert.deepEqual(resized.drive.player, paused.drive.player);
      assert.ok(object(resized, 'skid-marks').bounds.height > 12);
    }
    assert.deepEqual(object(await snapshot(page), 'skid-marks').bounds, tracks);
    await shot(page, 'desktop-tire-traces-paused');
  });
});

for (const [width, height, mobile] of [[320, 568, true], [390, 600, true], [1200, 800, false]]) {
  test(`${width}×${height} contains live impact feedback and shows repeat-hit damage stages`, { timeout: 30000 }, async t => {
    await inBrowser(`impact-${width}`, { width, height, mobile }, async page => {
      const world = JSON.parse(await readFile(new URL('../../src/content/world.json', import.meta.url), 'utf8'));
      const lane = makeMap(world, chapter.missions[0].mapPieceIds, { driveOnLand: true });
      await openMission(page, 'C1-01');
      await start(page);
      verifyDamageStage(await waitForHatchbackBody(page), 'healthy');
      await shot(page, `damage-${width}-healthy`);
      const before = await snapshot(page);
      assert.equal(object(before, 'impact-body-chips').visible, false);
      await traceImpact(page);
      await aimAtOpeningFacade(page);
      const hit = await poll(async () => {
        const view = await snapshot(page);
        return view.drive?.damage === damagedCondition && object(view, 'objective-incident')?.visible &&
          object(view, 'impact-sparks')?.visible && view;
      }, 'a real facade impact to show live condition feedback');
      verifyEastFacade(hit, lane);
      const crossing = (await page.read(() => window.beforeImpact)).filter(({ player }) => eastSupport(player) > 166.4);
      assert.ok(crossing.length > 0 && crossing.every(({ sparks }) => !sparks),
        'the car crosses the open curb before the one-pip facade hit');
      assert.ok(object(hit, 'impact-body-chips').visible);
      await page.screenshot(join(evidence, `impact-${width}-body-chips.png`));
      const { bounds: sparkBounds } = object(hit, 'impact-sparks');
      assert.ok(sparkBounds.width > 3 && sparkBounds.height > 3, 'The facade impact paints a compact burst');
      const panel = object(hit, 'hud-panel:Objective');
      assert.equal(panel.type, 'Graphics');
      assert.equal(object(hit, 'objective-text').text, 'Reach the marker');
      assert.equal(object(hit, 'objective-incident').text, 'Hard impact. Car condition dropped.');
      const goal = object(hit, 'objective-text').bounds;
      const incident = object(hit, 'objective-incident').bounds;
      assert.ok(goal.y + goal.height <= incident.y, `The objective and feedback must occupy separate lines: ${JSON.stringify({ goal, incident })}`);
      const { bounds: rect } = panel;
      for (const bounds of [goal, incident]) {
        assert.ok(bounds.x >= rect.x && bounds.y >= rect.y && bounds.x + bounds.width <= rect.x + rect.width &&
          bounds.y + bounds.height <= rect.y + rect.height, JSON.stringify({ bounds, rect }));
      }
      verifyHud(hit);
      await shot(page, `compact-${width}-impact-hud`);
      await poll(async () => !object(await snapshot(page), 'impact-sparks').visible, 'the spark burst to expire', 1100);
      await checkImpactTrace(t, page, before);
      assert.equal((await snapshot(page)).drive.damage, damagedCondition);
      const damaged = await waitForDamageStage(page, 'damaged');
      await shot(page, `damage-${width}-damaged`);
      await turnAcrossStreet(page, Math.PI - .10);
      await poll(async () => {
        const view = await snapshot(page);
        const { player } = view.drive;
        if (player.speed < hatchback.speed * .60 || view.drive.damage !== damagedCondition) return false;
        const { x, y } = object(view, 'player-car').position;
        return smokePuffs(view).some(({ position }) =>
          (position.x - x) * Math.cos(player.travelHeading) + (position.y - y) * Math.sin(player.travelHeading) < -5);
      }, 'moving smoke to trail behind the hatchback');
      await shot(page, `damage-${width}-moving-smoke`);
      await waitForCondition(page, 1);
      const releaseBrake = await holdBrake(page, mobile);
      try {
        const critical = await waitForDamageStage(page, 'critical');
        assert.ok(smokePuffs(critical).length > smokePuffs(damaged).length);
        const pose = ({ drive: { player } }) => [player.x, player.y, player.heading, player.speed];
        let lastPose;
        const stationary = await poll(async () => {
          const view = await snapshot(page);
          const current = pose(view);
          const settled = current[3] === 0 && lastPose?.every((value, index) => value === current[index]);
          lastPose = current;
          return settled && view;
        }, 'critically damaged car and impact yaw to settle with the brake held');
        assert.ok(bodyFits(lane, hatchback, stationary.drive.player), 'the recovered body stays clear of the opposite facade');
        t.diagnostic(`Two pips at ${JSON.stringify(pose(hit))}; one pip settled at ${JSON.stringify(pose(stationary))}`);
        await poll(async () => {
          const view = await snapshot(page);
          assert.deepEqual(pose(view), pose(stationary));
          return JSON.stringify(smokePuffs(view)) !== JSON.stringify(smokePuffs(stationary));
        }, 'hood smoke to move while the car is stopped');
        await shot(page, `damage-${width}-critical-idle`);
        await page.press('Escape');
        const paused = await phase(page, 'pause');
        const frozenPuffs = smokePuffs(paused);
        assert.ok(frozenPuffs.length >= 5);
        await delay(180);
        assert.deepEqual(smokePuffs(await snapshot(page)), frozenPuffs);
        await shot(page, `damage-${width}-paused`);
      } finally {
        await releaseBrake();
      }
    });
  });
}

test('reduced motion leaves the camera on its base follow while impact fragments still draw', { timeout: 18000 }, async t => {
  await inBrowser('impact-reduced-motion', { width: 390, height: 600, mobile: true }, async page => {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    assert.equal(await page.read(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
    await openMission(page, 'C1-01');
    const before = await start(page);
    await traceImpact(page);
    await aimAtOpeningFacade(page);
    const hit = await waitForCondition(page, 2);
    assert.ok(hit);
    await page.screenshot(join(evidence, 'impact-reduced-motion-body-chips.png'));
    await checkImpactTrace(t, page, before, true);
  });
});

test('pausing and resizing an active impact keeps its exact world particle frame', { timeout: 18000 }, async () => {
  await inBrowser('paused-impact', { width: 390, height: 600, mobile: true }, async page => {
    await openMission(page, 'C1-01');
    await start(page);
    await aimAtOpeningFacade(page);
    await poll(async () => object(await snapshot(page), 'impact-body-chips').visible, 'the first body chips');
    await page.press('Escape');
    const paused = await phase(page, 'pause');
    function geometry(view) {
      const nodes = ['world-camera', 'impact-sparks', 'impact-body-chips'].map(label => object(view, label));
      assert.ok(nodes[1].visible && nodes[2].visible);
      return nodes.map(({ position, bounds }) => ({ position, bounds }));
    }
    const frame = geometry(paused);
    await delay(220);
    assert.deepEqual(geometry(await snapshot(page)), frame);
    for (const [width, height] of [[320, 568], [390, 600]]) {
      await page.send('Emulation.setDeviceMetricsOverride', {
        width, height, deviceScaleFactor: 1, mobile: true, screenWidth: width, screenHeight: height,
      });
      const resized = await poll(async () => {
        const view = await snapshot(page);
        return view.width === width && view.height === height && view;
      }, 'paused impact to rebuild for the viewport');
      assert.equal(resized.phase, 'pause');
      assert.deepEqual(resized.drive.player, paused.drive.player);
      geometry(resized);
    }
    assert.deepEqual(geometry(await snapshot(page)), frame);
    await page.press('Escape');
    await phase(page, 'driving');
    await poll(async () => !object(await snapshot(page), 'impact-body-chips').visible, 'the resumed burst to expire');
  });
});

test('Missing optional damage textures preserve boot and use two crumpled Hatchback bodies', { timeout: 26000 }, async () => {
  const withoutArt = gameServer();
  const [serve] = withoutArt.listeners('request');
  withoutArt.removeListener('request', serve);
  const requested = new Set();
  withoutArt.on('request', (request, response) => {
    if (damageArtPaths.includes(request.url)) {
      requested.add(request.url);
      response.writeHead(404).end();
    } else serve(request, response);
  });
  withoutArt.listen(0, '127.0.0.1');
  await once(withoutArt, 'listening');
  const base = `http://127.0.0.1:${withoutArt.address().port}`;
  let page;
  try {
    page = await openPage(browser.connection, base + '/?observe=1');
    await phase(page, 'home');
    await openMission(page, 'C1-01');
    await start(page);
    verifyDamageStage(await waitForHatchbackBody(page), 'healthy');
    await aimAtOpeningFacade(page);
    await waitForCondition(page, 2);
    await turnAcrossStreet(page, Math.PI - .10);
    const damaged = await waitForDamageStage(page, 'damaged', true);
    await shot(page, 'damage-missing-art-damaged');
    await waitForCondition(page, 1);
    const critical = await waitForDamageStage(page, 'critical', true);
    const damagedNose = object(damaged, 'procedural-car-body-damaged').bounds;
    const criticalNose = object(critical, 'procedural-car-body-critical').bounds;
    assert.ok(criticalNose.width < damagedNose.width, 'the crumpled nose shortens at critical condition');
    await shot(page, 'damage-missing-art-critical');
    assert.deepEqual(requested, new Set(damageArtPaths));
    const expectedErrors = new Set(damageArtPaths.map(path => `HTTP 404 ${base}${path}`));
    assert.deepEqual(page.errors.filter(error => !expectedErrors.has(error)), []);
  } finally {
    try {
      await page?.close();
    } finally {
      const closed = once(withoutArt, 'close');
      withoutArt.close();
      withoutArt.closeAllConnections();
      await closed;
    }
  }
});

test('An isolated legacy C1-10 bonus wreck loses the haul, preserves the main clear, and supports keyboard replay', { timeout: 26000 }, async () => {
  await inLegacyBonusBrowser('bonus-wreck', { width: 720, height: 640 }, async (page, staged) => {
    const entry = staged.missions[9];
    const cleared = staged.missions.slice(0, 10).map(({ id }) => id);
    const pending = { ...pendingMain, missionId: entry.id, haul: entry.payout, damage: damagedCondition, firstClear: true };
    await installSave(page, { version: 1, bank: 0, cleared, ownedVehicleIds: [hatchbackId], pending });
    await assertClear(page, 0, pending, cleared);
    await page.click(action('bonus'));
    await phase(page, 'bonus-briefing');
    const active = await start(page);
    assert.equal(active.run.vehicleId, hatchbackId);
    assert.equal(active.drive.damage, damagedCondition);
    verifyDamageStage(await waitForDamageStage(page, 'damaged'), 'damaged');
    await shot(page, 'damage-authored-bonus-carry');
    await assertClear(page, 0, null, cleared);
    await parkAt(page, 1352, -1);
    for (let remaining = damagedCondition - 1; remaining >= 0; remaining -= 1) {
      const heading = (damagedCondition - remaining) % 2 ? .14 : Math.PI - .14;
      await turnAcrossStreet(page, heading);
      await waitForCondition(page, remaining);
    }
    await phase(page, 'failure');
    const failed = await poll(async () => {
      const view = await snapshot(page);
      return view.modal === 'failure' && view;
    }, 'the failure postcard to appear after the loss shot');
    verifyDialog(failed, ['Replay', 'Back to menu']);
    assert.deepEqual(failed.failure, { reason: 'wrecked', lost: entry.payout, bonus: true });
    assert.ok(object(failed, 'card-copy').text.includes(`You lost ${money(entry.payout)}. Your main job is still complete.`));
    assert.ok(object(failed, 'failure-art:wrecked').visible);
    await shot(page, 'bonus-wrecked');
    await page.press('Tab');
    assert.equal((await snapshot(page)).focus, action('replay'));
    await page.press('Enter');
    assert.equal((await phase(page, 'briefing')).run.missionId, entry.id);
    const replay = await start(page);
    assert.equal(replay.run.vehicleId, hatchbackId);
    assert.equal(replay.drive.damage, hatchback.maxDamage);
    verifyDamageStage(await waitForHatchbackBody(page), 'healthy');
    await page.press('Escape');
    await phase(page, 'pause');
    await page.click(action('home'));
    await phase(page, 'home');
    await reload(page, 'home');
    await assertClear(page, 0, null, cleared);
  });
});

async function wheel(page, deltaY) {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 194, y: 290, deltaX: 0, deltaY });
}

async function atOffset(page, goal) {
  await poll(async () => {
    const at = (await snapshot(page)).scroll;
    return Math.abs(at.offset - goal) < .1;
  }, `Story offset ${goal}`);
  await settle(page);
}

async function moveMap(page, goal) {
  const { offset } = (await snapshot(page)).scroll;
  await wheel(page, goal - offset);
  await atOffset(page, goal);
}

async function pressStoryKey(page, code) {
  const virtualKey = { PageUp: 33, PageDown: 34, End: 35, Home: 36 }[code];
  for (const type of ['rawKeyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', { type, code, key: code, windowsVirtualKeyCode: virtualKey });
  }
}

function assertStoryBottom(view) {
  assert.equal(view.scroll.offset, view.scroll.max);
  const first = control(view, mission('C1-01'));
  const story = control(view, 'story-map').bounds;
  assert.ok(first.interactive && first.visible);
  assert.equal(first.alpha, 1);
  assert.ok(first.bounds.y >= story.y && first.bounds.y + first.bounds.height < story.y + story.height);
  assert.equal(control(view, mission(chapter.missions.at(-1).id)).visible, false);
  assert.equal(object(view, 'district:neon-strip').visible, false);
  const roads = view.scene.filter(node => node.label === 'route-road');
  const dots = view.scene.filter(node => node.label === 'route-dots');
  assert.equal(roads.length, 1);
  assert.equal(dots.length, 1);
  const approachEnd = first.bounds.y + first.bounds.height / 2 + 10;
  for (const { bounds } of [...roads, ...dots]) {
    assert.ok(bounds.y + bounds.height < approachEnd, 'The route must end at Mission 1 after its final approach');
  }
}

function assertStoryTop(view) {
  assert.equal(view.scroll.offset, view.scroll.min);
  assert.ok(object(view, 'district:neon-strip').visible);
  assert.ok(view.scene.some(entry => entry.text === 'District locked · Unavailable' && entry.visible));
  const plaque = object(view, 'district-status').bounds;
  assert.ok(plaque.x >= 0 && plaque.x + plaque.width <= view.width);
  assert.ok(control(view, mission(chapter.missions.at(-1).id)).visible);
  assert.equal(control(view, mission('C1-01')).visible, false);
}

test('Story clamps real wheel, touch, and keyboard input at Mission 1 and reaches the upper district', { timeout: 38000 }, async () => {
  await inBrowser('story-endpoints', { width: 390, height: 600, mobile: true }, async page => {
    const startView = await snapshot(page);
    const { min, max } = startView.scroll;
    assertStoryBottom(startView);
    const missions = startView.controls.filter(item => item.action === 'open');
    assert.equal(missions.length, chapter.missions.length);
    assert.equal(new Set(missions.map(item => item.id)).size, chapter.missions.length);
    assert.equal(missions.filter(item => item.enabled).length, 1);
    assert.equal(object(startView, 'district:neon-strip').type, 'Container');
    assert.equal(startView.controls.some(item => item.id === 'district:neon-strip'), false);
    assert.equal((await fetch(origin + 'assets/ui/palmera-bay.jpg', { method: 'HEAD' })).headers.get('content-type'), 'image/jpeg');

    await shot(page, 'mobile-390-story-bottom');
    const initial = await page.pixels();
    for (const delta of [460, 9999, 9999]) {
      await wheel(page, delta);
      assertStoryBottom(await snapshot(page));
    }
    await wheel(page, -37);
    await atOffset(page, max - 37);
    await wheel(page, 9999);
    await atOffset(page, max);
    const endpointDiff = await pixelSamples(page, initial, {
      kind: 'shift', y: 0, height: startView.height, dy: 0, next: (await page.pixels()).toString('base64'),
    });
    assert.ok(endpointDiff.max <= 1 && endpointDiff.changed <= .0001, 'Returning to the bottom must restore its picture');
    await page.press('Tab');
    assert.equal((await snapshot(page)).focus, 'story-map');
    for (const code of ['PageDown', 'PageDown', 'End']) {
      await pressStoryKey(page, code);
      assertStoryBottom(await snapshot(page));
    }
    await page.press('ArrowDown');
    assertStoryBottom(await snapshot(page));
    await page.press('ArrowUp');
    await atOffset(page, max - 65);
    await page.press('ArrowDown');
    await atOffset(page, max);
    await pressStoryKey(page, 'PageUp');
    await atOffset(page, max - startView.height * .7);
    await pressStoryKey(page, 'PageDown');
    await atOffset(page, max);
    await pressStoryKey(page, 'Home');
    assertStoryTop(await snapshot(page));
    await shot(page, 'mobile-390-story-top');
    await wheel(page, -9999);
    assertStoryTop(await snapshot(page));
    await wheel(page, 36);
    await atOffset(page, min + 36);
    await pressStoryKey(page, 'End');
    await atOffset(page, max);

    const pointer = { ...await page.center(mission('C1-01')), id: 1 };
    await contact(page, 'touchStart', [pointer]);
    await contact(page, 'touchMove', [{ ...pointer, y: pointer.y - 15 }]);
    await contact(page, 'touchEnd');
    const clamped = await snapshot(page);
    assert.equal(clamped.phase, 'home', 'Swipe over Play must not launch the mission');
    assertStoryBottom(clamped);
    await contact(page, 'touchStart', [pointer]);
    for (const distance of [135, 270]) {
      await contact(page, 'touchMove', [{ ...pointer, y: pointer.y - distance }]);
      assertStoryBottom(await snapshot(page));
    }
    await contact(page, 'touchMove', [{ ...pointer, y: pointer.y - 233 }]);
    await atOffset(page, max - 37);
    await contact(page, 'touchEnd');
    await pressStoryKey(page, 'End');
    const tap = { ...await page.center(mission('C1-01')), id: 1 };
    await contact(page, 'touchStart', [tap]);
    await contact(page, 'touchEnd');
    await phase(page, 'briefing');
    await page.press('Escape');
    const returned = await phase(page, 'home');
    assert.equal(returned.focus, mission('C1-01'));
    assertStoryBottom(returned);
    await page.press('Enter');
    await phase(page, 'briefing');
    await start(page);
    await phase(page, 'success', straightDriveTimeout(chapter.missions[0]));
    const advanced = await bank(page);
    assert.equal(advanced.focus, mission('C1-02'));
    assert.ok(control(advanced, advanced.focus).interactive);
    const reloaded = await reload(page, 'home');
    assertNextMission(reloaded, mainPayout);
    assert.ok(control(reloaded, mission('C1-02')).interactive);
    await shot(page, 'story-390-after-clear-reload');

    await page.press('Tab');
    assert.equal((await snapshot(page)).focus, 'story-map');
    await page.press('Tab');
    const focused = await snapshot(page);
    assert.equal(focused.focus, mission('C1-01'));
    assert.match(control(focused, focused.focus).name, /Reach the Marker, Replay/);
    assert.ok(object(focused, 'keyboard-focus').bounds.width > 40);
    await shot(page, 'story-390-keyboard-replay');
    await page.press('Enter');
    await phase(page, 'briefing');
    await page.press('Escape');
    assert.equal((await phase(page, 'home')).focus, mission('C1-01'));

    await page.click('nav:garage');
    const garage = await phase(page, 'garage');
    assert.equal(object(garage, 'garage-title').text, 'GARAGE');
    assert.match(object(garage, 'garage-vehicle-name').text, /City Hatchback/);
    assert.ok(control(garage, 'garage:story').interactive);
    await shot(page, 'mobile-390-garage');
    await page.click('garage:story');
    await phase(page, 'home');

    for (const [slug, title] of [
      ['shop', 'Shop'],
      ['daily', 'Daily Missions'],
    ]) {
      await page.click(`nav:${slug}`);
      const view = await phase(page, slug);
      assert.equal(object(view, 'menu-title').text, title);
      assert.match(object(view, 'unavailable').text, /unavailable/i);
      assert.ok(control(view, `nav:${slug}`).selected && control(view, `nav:${slug}`).role === 'tab');
      await shot(page, `mobile-390-${slug}`);
    }
    await page.click('nav:home');
    assert.equal(object(await phase(page, 'home'), 'menu-title').text, 'PALMERA BAY');
  });
});

test('Widescreen Story keeps its backdrop stationary, art joins smooth, and finite endpoints through resize', { timeout: 36000 }, async () => {
  await inBrowser('widescreen-story', {}, async page => {
    const home = await snapshot(page);
    assert.deepEqual([home.width, home.height], [1200, 800]);
    assertStoryBottom(home);
    const { min, max } = home.scroll;
    const { tiles: guide } = await page.read(async () => {
      const response = await fetch('/assets/ui/story/canal-ward-route.json');
      return response.json();
    });
    assert.equal(guide.length, 4);
    const sourceAspect = await page.read(async () => {
      const response = await fetch('/assets/ui/palmera-bay.jpg');
      const bitmap = await createImageBitmap(await response.blob());
      const aspect = bitmap.width / bitmap.height;
      bitmap.close();
      return aspect;
    });
    const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < .01, `${message}: ${actual} ≈ ${expected}`);
    function checkRegistration(view) {
      const w = Math.min(view.width, 720);
      const left = (view.width - w) / 2;
      const scale = w / guide[0].width;
      const tiles = view.scene.filter(node => node.label === 'map-tile');
      assert.equal(tiles.length, guide.length);
      let y = 0;
      const stops = [];
      for (const [index, tile] of guide.entries()) {
        const sprite = tiles[index];
        assert.equal(sprite.ancestor, 'story-tile:' + tile.id);
        assert.equal(sprite.type, 'Sprite');
        near(sprite.bounds.x, left, 'Foreground art stays centered');
        near(sprite.bounds.y, y * scale - view.scroll.offset, 'Tile uses its cumulative native Y');
        near(sprite.bounds.width, tile.width * scale, 'Foreground art uses native width');
        near(sprite.bounds.height, tile.height * scale, 'Foreground art keeps its aspect ratio');
        for (const point of tile.road) if (point.stop === 'mission') stops.push({ x: point.x, y: y + point.y });
        y += tile.height;
      }
      for (const [index, { id }] of chapter.missions.entries()) {
        const fraction = index / Math.max(1, chapter.missions.length - 1);
        const stop = stops[Math.round((1 - fraction) * (stops.length - 1))];
        const pin = view.scene.find(node => node.label === 'mission-pin' && node.ancestor === mission(id));
        near(pin.position.x, left + stop.x * scale, `${id} pin on road X`);
        near(pin.position.y, stop.y * scale - view.scroll.offset, `${id} pin on road Y`);
      }
    }
    async function checkLayout(view) {
      checkRegistration(view);
      const background = object(view, 'story-background');
      const mask = object(view, 'story-map-mask');
      const dragBounds = control(view, 'story-map').bounds;
      const left = dragBounds.x - 4;
      const mapWidth = dragBounds.width + 8;
      assert.equal(background.type, 'Sprite');
      assert.ok(background.visible);
      assert.equal(mask.type, 'Sprite');
      near(mask.position.x, left, 'Mask starts at the map edge');
      near(mask.position.x + mapWidth / 2, view.width / 2, 'Map mask stays centered');
      near(background.bounds.width / background.bounds.height, sourceAspect, 'Backdrop keeps the source aspect');
      assert.ok(background.bounds.x <= 0 && background.bounds.y <= 0);
      assert.ok(background.bounds.x + background.bounds.width >= view.width);
      assert.ok(background.bounds.y + background.bounds.height >= view.height);
      if (left >= 40) {
        const request = { kind: 'vertical-joins', columns: [left, left + mapWidth], y: 222, height: 455 };
        const pixels = await page.pixels();
        for (const sample of await pixelSamples(page, pixels, request)) {
          assert.ok(sample.joinChange < sample.nearbyMean * 1.5 + 2, `Hard desktop join: ${JSON.stringify(sample)}`);
        }
        const wings = [16, left + mapWidth + 16].map(x => ({ x, width: left - 32 }));
        for (const sample of await pixelSamples(page, pixels, { kind: 'backdrop-coverage', wings, y: 225, height: 385, middle: 400 })) {
          assert.ok(sample.range.every(range => range >= 8), `Missing backdrop art in a wing: ${JSON.stringify(sample)}`);
          assert.ok(sample.midline < 1, `Hard horizontal backdrop join: ${JSON.stringify(sample)}`);
        }
      }
      return { x: left, width: mapWidth };
    }
    async function resize(width, height) {
      await page.send('Emulation.setDeviceMetricsOverride', {
        width, height, deviceScaleFactor: 1, mobile: false, screenWidth: width, screenHeight: height,
      });
      await poll(async () => {
        const view = await snapshot(page);
        return view.width === width && view.height === height;
      }, `Story to resize to ${width} × ${height}`);
      await settle(page);
      const view = await snapshot(page);
      checkRegistration(view);
      return view;
    }
    await settle(page);
    const mask = await checkLayout(home);
    const still = await page.pixels();
    await shot(page, 'desktop-1200-story-bottom');
    await wheel(page, 9999);
    assertStoryBottom(await snapshot(page));
    assert.ok(still.equals(await page.pixels()), 'A clamped desktop wheel keeps the bottom picture fixed');

    let seamY = 0;
    for (const [index, tile] of guide.slice(0, -1).entries()) {
      seamY += tile.height * mask.width / tile.width;
      const internalJoin = seamY - 360;
      await moveMap(page, internalJoin);
      const before = await page.pixels();
      for (const [x, width] of [[0, mask.x], [mask.x + mask.width, mask.x]]) {
        const wing = await pixelSamples(page, still, { kind: 'shift', x, width, y: 160, height: 480, dy: 0, next: before.toString('base64') });
        assert.equal(wing.mean, 0, 'Artwork outside the mask stays stationary while the map scrolls');
      }
      await wheel(page, 2);
      await atOffset(page, internalJoin + 2);
      const adjacent = await pixelSamples(page, before, {
        kind: 'shift', x: mask.x + 100, width: mask.width - 200, y: 295, height: 190, dy: 2,
        next: (await page.pixels()).toString('base64'),
      });
      assert.ok(adjacent.mismatch < .009 && adjacent.mean < 1.05, `Visible reset at art join ${index + 1}: ${JSON.stringify(adjacent)}`);
      await shot(page, `desktop-story-internal-join-${index + 1}`);
    }

    await wheel(page, -9999);
    await atOffset(page, min);
    const district = await snapshot(page);
    assertStoryTop(district);
    assert.deepEqual(object(district, 'menu-header').position, object(home, 'menu-header').position);
    assert.deepEqual(control(district, 'nav:home').bounds, control(home, 'nav:home').bounds);
    await checkLayout(district);
    await shot(page, 'desktop-1200-story-top');

    for (const [width, height] of [[1920, 800], [720, 800], [721, 800], [320, 568], [390, 600]]) {
      const resized = await resize(width, height);
      assertStoryTop(resized);
      if (width === 1920 || width === 320) await shot(page, `${width}-story-top`);
    }

    await pressStoryKey(page, 'End');
    assertStoryBottom(await snapshot(page));
    for (const [width, height] of [[320, 568], [390, 600], [720, 800], [721, 800], [1920, 800], [1200, 800]]) {
      const resized = await resize(width, height);
      assertStoryBottom(resized);
      await shot(page, `${width}-story-bottom-after-resize`);
    }
    await atOffset(page, max);
    assert.ok(still.equals(await page.pixels()), 'Resizing through the breakpoint must restore the same desktop bottom picture');

    const wide = await resize(1920, 800);
    assert.deepEqual(wide.scroll, home.scroll);
    await checkLayout(wide);
    const wideMission = control(wide, mission('C1-01'));
    const homeMission = control(home, mission('C1-01'));
    assert.ok(wideMission.interactive);
    assert.deepEqual(wideMission.bounds, { ...homeMission.bounds, x: homeMission.bounds.x + 360 });
    const fullWidth = await resize(720, 800);
    assert.deepEqual(fullWidth.scroll, home.scroll);
    assert.equal(object(fullWidth, 'story-background'), undefined);
    const justWider = await resize(721, 800);
    assert.deepEqual(justWider.scroll, fullWidth.scroll);
    const fullWidthMission = control(fullWidth, mission('C1-01'));
    const justWiderMission = control(justWider, mission('C1-01'));
    assert.ok(justWiderMission.interactive);
    assert.deepEqual(justWiderMission.bounds, { ...fullWidthMission.bounds, x: fullWidthMission.bounds.x + .5 });
    await checkLayout(justWider);
    const marker = mission('C1-10');
    const pinY = control(justWider, marker).bounds.y + max;
    await moveMap(page, pinY - 360);
    assert.ok(control(await snapshot(page), marker).visible);
    const compact = await resize(390, 600);
    assert.ok(control(compact, marker).visible);
    assert.equal(object(compact, 'story-background'), undefined);
    assert.equal(object(compact, 'story-map-mask'), undefined);
    await resize(721, 800);
    await pressStoryKey(page, 'End');
    const pointer = await page.center(mission('C1-01'));
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...pointer, button: 'left', buttons: 1, clickCount: 1 });
    const end = { x: pointer.x, y: pointer.y - 29 };
    await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...end, buttons: 1 });
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left', clickCount: 1 });
    const clamped = await snapshot(page);
    assert.equal(clamped.phase, 'home', 'A drag over the mission must remain on Story');
    assertStoryBottom(clamped);
    await page.press('Tab');
    await page.press('Tab');
    assert.equal((await snapshot(page)).focus, mission('C1-01'));
    await pressStoryKey(page, 'Home');
    const focusedTop = await resize(320, 568);
    assert.equal(focusedTop.focus, mission('C1-01'));
    assertStoryTop(focusedTop);
    await pressStoryKey(page, 'End');
    await settle(page);
    assertStoryBottom(await snapshot(page));
    assert.equal((await openMission(page, 'C1-01')).run.missionId, 'C1-01');
  });
});

test('The engineering fixture uses its missions and never modifies the authored save', { timeout: 25000 }, async () => {
  await inBrowser('fixture', { width: 390, height: 600, mobile: true }, async page => {
    const home = await snapshot(page);
    assert.equal(object(home, 'menu-title').text, 'Canal Ward · Engineering Fixture');
    assert.equal(page.responses.has('/src/content/chapter1.json'), false);
    assert.equal(home.controls.filter(item => item.action === 'open').length, 3);
    assert.equal(object(home, 'district:neon-strip'), undefined);
    assert.equal(object(await openMission(page, 'straight-delivery'), 'card-title').text, 'A Short Drive');
    await page.press('Escape');
    assert.equal((await phase(page, 'home')).focus, mission('straight-delivery'));
    await openMission(page, 'straight-delivery');
    assert.equal((await start(page)).run.vehicleId, STARTER_VEHICLE_ID);
    await phase(page, 'success');
    await bank(page);
    assert.equal(await storage(page), null);
    assert.equal((await storage(page, SAVE_KEY + '-fixture')).bank, 100);
    await page.send('Page.navigate', { url: origin + '?observe=1' });
    const normal = await poll(async () => {
      const view = await snapshot(page);
      return object(view ?? { scene: [] }, 'menu-title')?.text === 'PALMERA BAY' && view;
    }, 'authored page to replace the fixture');
    assert.equal(normal.progress.bank, 0);
    assert.equal((await storage(page, SAVE_KEY + '-fixture')).bank, 100);
  }, 'fixture=1&observe=1');
});

test('Single canvas owns rendering and input, local Pixi is pinned, and the read bridge is opt-in', { timeout: 25000 }, async () => {
  await inBrowser('renderer-compliance', { width: 390, height: 600 }, async page => {
    const view = await snapshot(page);
    assert.equal(view.pixi, '8.23.0');
    assert.equal(view.renderer, 'webgl');
    assert.ok(view.activeHost);
    assert.equal(page.responses.get('/vendor/pixi.mjs'), 200);
    for (const requested of page.requests.values()) {
      const url = new URL(requested);
      assert.ok(['data:', 'blob:'].includes(url.protocol) || url.origin === new URL(origin).origin, requested);
    }
    assert.equal((await fetch(origin + 'node_modules/pixi.js/dist/pixi.min.mjs')).status, 404);
    assert.equal((await fetch(origin + 'vendor/pixi.mjs.map')).status, 404);
    const order = ['story-map', mission('C1-01'), 'nav:garage', 'nav:shop', 'nav:daily', 'nav:home'];
    for (const id of order) {
      await page.press('Tab');
      assert.equal((await snapshot(page)).focus, id);
    }
    await page.press('Tab');
    assert.equal((await snapshot(page)).focus, null, 'Forward Tab leaves the Pixi traversal at its end');
    assert.equal((await snapshot(page)).activeHost, false, 'Native Tab can leave the canvas');
    await page.press('Tab');
    assert.equal((await snapshot(page)).activeHost, true, 'Native keyboard Tab can enter the canvas again');
    await page.press('Tab');
    assert.equal((await snapshot(page)).focus, 'story-map');
    await page.press('Tab', 8);
    assert.equal((await snapshot(page)).focus, null, 'Reverse Tab leaves the Pixi traversal at its start');
    assert.equal((await snapshot(page)).activeHost, false);
    await page.press('Tab');
    for (const id of ['story-map', mission('C1-01')]) {
      await page.press('Tab');
      assert.equal((await snapshot(page)).focus, id);
    }
    await page.press('Enter');
    await phase(page, 'briefing');
    const documentState = await page.read(() => ({
      tags: [...document.body.children].map(node => node.tagName),
      name: document.querySelector('canvas').getAttribute('aria-label'),
      focus: document.activeElement?.tagName,
    }));
    assert.deepEqual(documentState.tags, ['CANVAS']);
    assert.match(documentState.name, /^Getaway Total Accident game\./);
    assert.equal(documentState.focus, 'CANVAS');
    const assets = ['first-job', 'canal-ward', 'success', 'bonus'];
    for (const id of assets) {
      assert.equal((await fetch(origin + `assets/ui/postcards/${id}.jpg`, { method: 'HEAD' })).status, 200);
    }
  });
  const clean = await openPage(browser.connection, origin);
  try {
    await poll(() => clean.read(() => document.activeElement?.tagName === 'CANVAS'), 'ordinary app to focus the canvas');
    assert.equal(await clean.read(() => Object.hasOwn(window, '__getawayScene')), false);
    assert.equal(clean.responses.has('/src/pixi/observe.mjs'), false);
    assert.deepEqual(clean.errors, []);
  } finally {
    await clean.close();
  }
});

test('Vehicle picker, viewport resize, and window focus release use real scene controls', { timeout: 32000 }, async () => {
  await inBrowser('scene-lifecycle', { width: 390, height: 600 }, async page => {
    await openMission(page, 'C1-01');
    await page.click('vehicle-picker');
    let view = await snapshot(page);
    assert.equal(control(view, 'vehicle-picker').expanded, true);
    assert.equal(view.focus, `vehicle:${hatchbackId}`);
    assert.equal(control(view, `vehicle:${hatchbackId}`).role, 'option');
    await page.press('Enter');
    assert.equal(control(await snapshot(page), 'vehicle-picker').expanded, false);
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 320, height: 568, deviceScaleFactor: 1, mobile: false, screenWidth: 320, screenHeight: 568,
    });
    const narrow = await poll(async () => {
      const scene = await snapshot(page);
      return scene.width === 320 && scene.height === 568 && scene;
    }, 'Pixi to resize');
    assert.equal(narrow.phase, 'briefing');
    assert.deepEqual(await page.read(() => {
      const canvas = document.querySelector('canvas');
      return [canvas.clientWidth, canvas.clientHeight, canvas.style.width, canvas.style.height];
    }), [320, 568, '', '']);
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 600, deviceScaleFactor: 1, mobile: false, screenWidth: 390, screenHeight: 600,
    });
    const wide = await poll(async () => {
      const scene = await snapshot(page);
      return scene.width === 390 && scene.height === 600 && scene;
    }, 'Pixi to resize a second time');
    assert.equal(wide.phase, 'briefing');
    assert.deepEqual(await page.read(() => {
      const canvas = document.querySelector('canvas');
      return [canvas.clientWidth, canvas.clientHeight, canvas.style.width, canvas.style.height];
    }), [390, 600, '', '']);
    const active = await start(page);
    verifyTouchControls(active);
    await page.key('ArrowDown', 'rawKeyDown');
    assert.equal((await snapshot(page)).input.brake, true);
    const foreground = await page.background();
    try {
      view = await phase(page, 'pause');
      assert.deepEqual(view.input, neutral);
      assert.equal(view.activeHost, true);
    } finally {
      await foreground();
    }
    await page.press('Escape');
    view = await phase(page, 'driving');
    assert.deepEqual(view.input, neutral);
    await phase(page, 'success', straightDriveTimeout(chapter.missions[0]));
  });
});

test('Authored loading errors stay in Pixi and the keyboard fixture action survives unrelated keys and resize', { timeout: 20000 }, async () => {
  const page = await openPage(browser.connection, 'about:blank', { width: 390, height: 600 });
  try {
    await page.send('Network.setBlockedURLs', { urls: [origin + 'src/content/chapter1.json'] });
    await page.send('Page.navigate', { url: origin + '?observe=1' });
    await poll(() => page.read(() => document.activeElement?.tagName === 'CANVAS'), 'the error scene to focus the host');
    assert.deepEqual(await page.read(() => [...document.body.children].map(node => node.tagName)), ['CANVAS']);
    assert.equal(await page.read(() => new URLSearchParams(location.search).has('fixture')), false);
    await shot(page, 'pixi-loading-error');
    const point = { x: 90, y: 538, button: 'left', clickCount: 1 };
    const sample = { kind: 'shift', x: 25, y: 525, width: 238, height: 30, dy: 0 };
    const idle = await page.pixels();
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point });
    await settle(page);
    assert.equal(await page.read(() => location.search.includes('fixture')), false);
    const held = await page.pixels();
    const tint = await pixelSamples(page, idle, { ...sample, next: held.toString('base64') });
    assert.ok(tint.mean > 1 && tint.mismatch > .08);
    await writeFile(join(evidence, 'fixture-error-pointer-held.png'), held);
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, y: 400 });
    await settle(page);
    assert.equal(await page.read(() => location.search.includes('fixture')), false);
    const released = await pixelSamples(page, idle, { ...sample, next: (await page.pixels()).toString('base64') });
    assert.equal(released.mismatch, 0);
    await page.press('ArrowDown');
    await page.press('Tab');
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: 320, height: 568, deviceScaleFactor: 1, mobile: false, screenWidth: 320, screenHeight: 568,
    });
    await settle(page);
    await page.press('ArrowUp');
    await page.press('Enter');
    await poll(() => page.read(() => new URLSearchParams(location.search).get('fixture') === '1'), 'the real fixture URL');
    await poll(() => page.read(() => document.activeElement?.tagName === 'CANVAS'), 'the fixture to focus the host');
    assert.equal(await page.read(() => Object.hasOwn(window, '__getawayScene')), false);
  } finally {
    await page.close();
  }
});
