import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gameServer } from '../../scripts/serve.mjs';
import { newProgress, SAVE_KEY } from '../../src/save.mjs';
import { launchBrowser, openPage, poll } from './cdp.mjs';

const snapshot = page => page.read(() => window.__getawayScene?.());
const phase = (page, name) => poll(async () => {
  const view = await snapshot(page);
  return view?.phase === name && view;
}, `${name} screen`);
const control = (view, id) => view.controls.find(item => item.id === id);
const item = (view, label) => view.scene.find(node => node.label === label && node.visible);
const save = page => page.read(key => JSON.parse(localStorage.getItem(key)), SAVE_KEY);
const alphaCenters = { 'city-hatchback': [354, 315.5], 'starter-coupe': [380, 357.5], 'street-coupe': [362, 341] };

async function readyArt(page, id) {
  const view = await poll(async () => {
    const view = await snapshot(page);
    return item(view, `garage-hero-art:${id}`) && item(view, `garage-thumbnail-art:${id}`) && item(view, 'garage-interior') && view;
  }, `workshop and ${id} hero art`);
  const plate = item(view, 'garage-interior');
  const hero = item(view, `garage-hero-art:${id}`);
  const scale = plate.bounds.width / 1080;
  const bay = { x: plate.position.x + (562.15 - 1080 * .52) * scale,
    y: plate.position.y + (1012.79 - 1920 * .51) * scale };
  assert.ok(Math.hypot(hero.position.x - bay.x, hero.position.y - bay.y) < .25, `${id} uses the painted bay center`);
  const button = control(view, `garage:thumbnail:${id}`).bounds;
  const thumb = item(view, `garage-thumbnail-art:${id}`).bounds;
  const [alphaX, alphaY] = alphaCenters[id];
  const dx = thumb.x + thumb.width * alphaX / 768 - button.x - button.width / 2;
  const dy = thumb.y + thumb.height * alphaY / 768 - button.y - button.height / 2;
  assert.ok(Math.hypot(dx, dy) < .5, `${id}'s visible thumbnail is centered in its button`);
  return view;
}

function assertLayout(view, tab, durability) {
  assert.equal(view.controls.filter(entry => entry.role === 'tab' && entry.selected).length, 1);
  assert.equal(control(view, `garage:tab:${tab}`).selected, true);
  assert.equal(item(view, 'garage-bank')?.type, 'Text');
  assert.equal(view.scene.filter(node => node.visible && node.label.startsWith('garage-segment:')).length, 28);
  assert.equal(view.scene.filter(node => node.visible && node.label.startsWith('garage-segment:durability:') &&
    node.label.endsWith(':filled')).length, durability);
  for (const { bounds, name } of view.controls) {
    assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= view.width &&
      bounds.y + bounds.height <= view.height && bounds.height >= 44, `${name} fits ${view.width}×${view.height}`);
  }
  const tabBounds = control(view, `garage:tab:${tab}`).bounds;
  const category = control(view, 'garage:category:previous').bounds;
  const card = item(view, 'garage-stat-card').bounds;
  const thumbnail = view.controls.find(entry => entry.id.startsWith('garage:thumbnail:')).bounds;
  const title = item(view, 'garage-title').bounds;
  const hero = view.scene.find(node => node.visible && node.label.startsWith('garage-hero-art:'));
  assert.ok(tabBounds.y - title.y - title.height >= 8, 'space between title and tabs');
  assert.ok(hero.position.y > category.y + category.height && hero.position.y < card.y, 'the workshop is stacked above the stats');
  assert.ok(Math.abs(hero.position.x - card.x - card.width / 2) < card.width * .025, 'workshop and stats share one centered column');
  assert.ok(category.y - tabBounds.y - tabBounds.height >= 12, 'space between tabs and category');
  assert.ok(thumbnail.y - card.y - card.height >= 11, 'space between stats and thumbnails');
  const segments = view.scene.filter(node => node.visible && node.label.startsWith('garage-segment:'));
  for (const { bounds } of segments) {
    assert.ok(bounds.x - card.x >= 12 && card.x + card.width - bounds.x - bounds.width >= 12 &&
      card.y + card.height - bounds.y - bounds.height >= 9, 'stat segments have outer padding');
  }
  if (tab === 'sale') {
    const buy = control(view, 'garage:buy').bounds;
    assert.ok(buy.y - thumbnail.y - thumbnail.height >= 12, 'space between thumbnails and Buy');
    assert.ok(view.height - buy.y - buy.height <= 25, 'the garage uses the full viewport height');
  }
  if (view.width <= 390) {
    const plate = item(view, 'garage-interior');
    const nearestMark = plate.position.y + (1120.34 - 1920 * .51) * plate.bounds.width / 1080;
    assert.ok(card.y - nearestMark >= 8, 'the stat card clears the lower painted bay marker');
  }
}

function assertSurround(view) {
  const background = item(view, 'garage-backdrop');
  assert.equal(background?.type, 'Sprite');
  assert.ok(background.bounds.x <= .5 && background.bounds.x + background.bounds.width >= view.width - .5 &&
    background.bounds.y <= .5 && background.bounds.y + background.bounds.height >= view.height - .5,
  'the blurred artwork covers both sides of the portrait frame');
  assert.ok(item(view, 'garage-workshop-mask'), 'the portrait artwork feathers into the surround');
}

function assertSamePortraitFrame(story, garage) {
  const storyRegion = control(story, 'story-map').bounds;
  const storyWidth = storyRegion.width + 8;
  const garageLeft = item(garage, 'garage-workshop-mask').position.x;
  const garageWidth = garage.width - 2 * garageLeft;
  const previous = control(garage, 'garage:category:previous').bounds;
  const next = control(garage, 'garage:category:next').bounds;
  assert.ok(garageWidth > 0 && garageLeft > 0);
  assert.equal(garageLeft, storyRegion.x - 4, 'the two portrait frames start at the same left edge');
  assert.equal(garageWidth, storyWidth, 'the two portrait frames use the same width');
  assert.equal(previous.x - garageLeft, garage.width - garageLeft - next.x - next.width,
    'Garage controls are padded equally inside the shared frame');
  return garageWidth;
}

test('the normal Story route opens a responsive Garage and persists one valid purchase', { timeout: 55000 }, async t => {
  let origin = process.env.GTC_GARAGE_TEST_ORIGIN;
  if (!origin) {
    const server = gameServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${server.address().port}/`;
    t.after(async () => {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    });
  }
  const regular = new URL(origin);
  const observed = new URL(regular);
  observed.searchParams.set('observe', '1');
  for (const filename of ['interior.webp', 'city-hatchback.png', 'starter-coupe.png', 'street-coupe.png']) {
    const path = `assets/ui/garage/${filename}`;
    const response = await fetch(new URL(path, regular));
    assert.equal(response.status, 200, path);
    assert.equal(response.headers.get('content-type'), filename.endsWith('.webp') ? 'image/webp' : 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(new URL(`../../${path}`, import.meta.url)));
  }
  assert.equal((await fetch(new URL('assets/ui/garage/street-sedan.png', regular))).status, 404);
  assert.equal((await fetch(new URL('assets/ui/garage/reference.png', regular))).status, 404);

  const evidence = await mkdtemp(join(tmpdir(), 'gtc-garage-'));
  t.diagnostic(`Screenshots: ${evidence}`);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  t.diagnostic(browser.version);
  const normal = await openPage(browser.connection, regular.href);
  const workers = new Set();
  const workerResponses = new Map();
  const networkSetup = [];
  const workerErrors = [];
  const unsubscribe = browser.connection.subscribe(event => {
    if (event.method === 'Target.attachedToTarget' && event.params.targetInfo.type === 'worker') {
      const { sessionId } = event.params;
      workers.add(sessionId);
      networkSetup.push(browser.connection.send('Network.enable', {}, sessionId)
        .then(() => browser.connection.send('Runtime.runIfWaitingForDebugger', {}, sessionId))
        .catch(error => workerErrors.push(error.message)));
    }
    if (event.method === 'Network.responseReceived' && workers.has(event.sessionId)) {
      const { url, status } = event.params.response;
      workerResponses.set(new URL(url).pathname, status);
    }
  });
  try {
    await poll(() => normal.read(() => document.activeElement?.id === 'stage'), 'normal Story canvas');
    assert.equal(await normal.read(() => typeof window.__getawayScene), 'undefined');
    // Pixi fetches textures in dedicated workers, outside the page's network session.
    await normal.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true,
      filter: [{ type: 'worker' }, { exclude: true }] });
    await Promise.all(networkSetup);
    // The first bottom-navigation tile is Garage on the normal 1200×800 Story layout.
    const point = { x: 335, y: 767, button: 'left', clickCount: 1 };
    await normal.send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed' });
    await normal.send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased' });
    await poll(() => normal.read(() => document.querySelector('#stage').getAttribute('aria-label').startsWith('Garage.')),
      'flagless Garage canvas');
    await poll(() => ['interior.webp', 'city-hatchback.png'].every(file => {
      const path = new URL(`assets/ui/garage/${file}`, regular).pathname;
      return (workerResponses.get(path) ?? normal.responses.get(path)) === 200;
    }), 'flagless workshop and hatchback requests');
    assert.deepEqual(workerErrors, []);
    assert.deepEqual(normal.errors, []);
    assert.equal(await save(normal), null);
  } finally {
    unsubscribe();
    await normal.close();
  }
  for (const [width, height] of [[320, 568], [390, 600], [1200, 800], [1920, 1080]]) {
    const page = await openPage(browser.connection, observed.href, { width, height, mobile: width <= 390 });
    try {
      const story = await phase(page, 'home');
      if (width === 390) {
        const seeded = { ...newProgress('city-hatchback'), bank: 700, ownedVehicleIds: ['city-hatchback', 'starter-coupe'] };
        await page.read((key, value) => localStorage.setItem(key, JSON.stringify(value)), SAVE_KEY, seeded);
        await page.send('Page.reload');
        await poll(async () => (await snapshot(page))?.progress.bank === 700, 'seeded isolated banking balance');
      }
      await page.click('nav:garage');
      let view = await phase(page, 'garage');
      assert.equal(view.focus, 'garage:story');
      view = await readyArt(page, 'city-hatchback');
      const bayPosition = item(view, 'garage-interior').position;
      if (width <= 390) assert.ok(item(view, 'garage-interior').bounds.width >= width - 1);
      if (width > height) {
        assertSurround(view);
        t.diagnostic(`${width}×${height}: Story and Garage both use a ${assertSamePortraitFrame(story, view)} px frame`);
      }
      assertLayout(view, 'owned', 3);
      assert.equal(control(view, 'garage:buy'), undefined);
      assert.ok(!view.scene.some(node => /Browse vehicles/i.test(node.text ?? '')));
      assert.equal(control(view, 'garage:vehicle:next').enabled, width === 390);
      await page.screenshot(join(evidence, `owned-${width}.png`));

      if (width === 390) {
        await page.click('garage:vehicle:next');
        view = await readyArt(page, 'starter-coupe');
        assert.equal(item(view, 'garage-category').text, 'All');
        await page.screenshot(join(evidence, 'starter-390.png'));
        await page.click('garage:category:next');
        view = await readyArt(page, 'city-hatchback');
        assert.equal(item(view, 'garage-category').text, 'Hatchback');
        assert.equal(control(view, 'garage:vehicle:next').enabled, false);
        await page.click('garage:category:previous');
        await readyArt(page, 'starter-coupe');
      }
      await page.press('Tab');
      assert.equal((await snapshot(page)).focus, 'garage:tab:owned');
      await page.press('ArrowRight');
      view = await readyArt(page, 'street-coupe');
      assert.deepEqual(item(view, 'garage-interior').position, bayPosition);
      assert.equal(view.focus, 'garage:tab:sale');
      assertLayout(view, 'sale', 5);
      assert.equal(control(view, 'garage:buy').enabled, width === 390);
      assert.match(control(view, 'garage:buy').name, /^Buy for \$450/);
      assert.equal(control(view, 'garage:vehicle:next').enabled, false);
      assert.ok(!view.scene.some(node => node.label.includes('street-sedan')));
      await page.screenshot(join(evidence, `sale-${width}.png`));

      if (width === 390) {
        await page.click('garage:category:next');
        const empty = await snapshot(page);
        assert.equal(item(empty, 'garage-category').text, 'Hatchback');
        assert.equal(item(empty, 'garage-empty').text, 'No hatchbacks for sale');
        assert.equal(control(empty, 'garage:vehicle:next').enabled, false);
        assert.equal(control(empty, 'garage:buy'), undefined);
        await page.click('garage:category:previous');
        await page.click('garage:buy');
        await poll(async () => item(await snapshot(page), 'garage-empty'), 'purchased listing leaves sale');
        assert.deepEqual(await save(page), { ...newProgress('city-hatchback'), bank: 250,
          ownedVehicleIds: ['city-hatchback', 'starter-coupe', 'street-coupe'] });
        assert.equal(control(await snapshot(page), 'garage:buy'), undefined);
        await page.press('Escape');
        assert.equal(item(await phase(page, 'home'), 'bank-balance').text, '$250');
        await page.send('Page.reload');
        await poll(async () => (await snapshot(page))?.progress.bank === 250, 'purchased save after refresh');
        await page.click('nav:garage');
        await phase(page, 'garage');
        await page.click('garage:tab:sale');
        assert.ok(item(await snapshot(page), 'garage-empty'));
      } else {
        assert.equal(await save(page), null);
        await page.click('garage:story');
        await phase(page, 'home');
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await page.close();
    }
  }

  const landscape = await openPage(browser.connection, observed.href, { width: 844, height: 390, mobile: true });
  try {
    const story = await phase(landscape, 'home');
    const seeded = { ...newProgress('city-hatchback'), bank: 700 };
    await landscape.read((key, value) => localStorage.setItem(key, JSON.stringify(value)), SAVE_KEY, seeded);
    await landscape.send('Page.reload');
    await poll(async () => (await snapshot(landscape))?.progress.bank === 700, 'isolated landscape balance');
    await landscape.click('nav:garage');
    await phase(landscape, 'garage');
    await landscape.click('garage:tab:sale');
    let view = await readyArt(landscape, 'street-coupe');
    assertSurround(view);
    t.diagnostic(`844×390: Story and Garage both use a ${assertSamePortraitFrame(story, view)} px frame`);
    const surroundPosition = item(view, 'garage-backdrop').position;
    assert.equal(control(view, 'garage:buy').interactive, false);
    await landscape.screenshot(join(evidence, 'sale-844-top.png'));
    for (const id of [1, 2]) {
      for (const [type, y] of [['touchStart', 340], ['touchMove', 210], ['touchMove', 70], ['touchEnd', null]]) {
        await landscape.send('Input.dispatchTouchEvent', { type, touchPoints: y === null ? [] : [{ x: 420, y, id }] });
      }
    }
    view = await poll(async () => {
      const current = await snapshot(landscape);
      return control(current, 'garage:buy').interactive && current;
    }, 'swiping to the landscape Buy control');
    assert.ok(control(view, 'garage:buy').bounds.y + 44 <= view.height);
    assert.deepEqual(item(view, 'garage-backdrop').position, surroundPosition);
    await landscape.screenshot(join(evidence, 'sale-844-bottom.png'));
    await landscape.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 420, y: 210, deltaX: 0, deltaY: -400 });
    await poll(async () => control(await snapshot(landscape), 'garage:story').interactive, 'wheel-scrolling back to the top');
    await landscape.press('Tab');
    assert.equal((await snapshot(landscape)).focus, 'garage:tab:owned');
    await landscape.press('ArrowRight');
    for (let i = 0; i < 4; i++) await landscape.press('Tab');
    view = await snapshot(landscape);
    assert.equal(view.focus, 'garage:buy');
    assert.equal(control(view, 'garage:buy').interactive, true);
    assert.deepEqual(landscape.errors, []);
  } finally {
    await landscape.close();
  }
});
