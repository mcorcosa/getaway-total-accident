import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gameServer } from '../../scripts/serve.mjs';
import { newProgress, SAVE_KEY } from '../../src/save.mjs';
import { vehicles } from '../../src/vehicles.mjs';
import { bodyFits, distance, makeMap, onRoad } from '../../src/world.mjs';
import { launchBrowser, openPage, poll } from './cdp.mjs';

const hatchback = vehicles['city-hatchback'];
const read = file => readFile(new URL(`../../src/content/${file}.json`, import.meta.url), 'utf8').then(JSON.parse);
const scene = page => page.read(() => window.__getawayScene?.());
const phase = (page, name) => poll(async () => {
  const view = await scene(page);
  return view?.phase === name && view;
}, name);

function sweep(west) {
  const id = west ? 'canal-northwest-sweep' : 'canal-northeast-sweep';
  return {
    id, activeOnly: true, bounds: { x: west ? 78 : 298, y: 78, width: 200, height: 200 }, roads: [],
    roadStrips: [{ id: `${id}-road`, width: 76, centerline: [[128, 228], [128, 172.771525], [172.771525, 128], [228, 128]]
      .map(([x, y]) => ({ x: west ? x : 576 - x, y })) }],
  };
}

function innerGuide(mission, strip, side) {
  const stations = strip.stations.filter((_, i) => i % 8 === 0);
  const points = [mission.spawn, ...stations.map(({ center, normal }, index) => {
    const inward = side * 20 * Math.sin(Math.PI * index / (stations.length - 1));
    return { x: center.x + inward * normal.x, y: center.y + inward * normal.y };
  }), mission.objective.destination];
  let length = 0;
  const legs = points.slice(1).map((b, i) => {
    const a = points[i];
    const span = distance(a, b);
    const leg = { a, x: (b.x - a.x) / span, y: (b.y - a.y) / span, start: length, span };
    length += span;
    return leg;
  });
  let covered;
  const at = (leg, along) => ({ x: leg.a.x + leg.x * along, y: leg.a.y + leg.y * along });
  return player => {
    const first = legs[0];
    covered ??= Math.max(0, Math.min(first.span, (player.x - first.a.x) * first.x + (player.y - first.a.y) * first.y));
    let best = Infinity;
    let next = covered;
    for (const leg of legs) {
      const along = Math.max(0, Math.min(leg.span, (player.x - leg.a.x) * leg.x + (player.y - leg.a.y) * leg.y));
      const gap = distance(at(leg, along), player);
      if (gap < best && leg.start + along >= covered - 15 && leg.start + along <= covered + 64) {
        best = gap;
        next = leg.start + along;
      }
    }
    covered = Math.max(covered, next);
    const ahead = Math.min(length, covered + 32);
    const leg = legs.find(leg => leg.start + leg.span >= ahead) ?? legs.at(-1);
    const target = at(leg, ahead - leg.start);
    const angle = Math.atan2(target.y - player.y, target.x - player.x) - player.heading;
    const turn = Math.atan2(Math.sin(angle), Math.cos(angle));
    const bending = covered > legs[0].span - 62 && covered < legs.at(-1).start + 18;
    return { turn: turn < -.04 ? -1 : turn > .04 ? 1 : 0, brake: bending && player.speed > 80 };
  };
}

async function driveInput(page, mobile) {
  const buttons = mobile ? await Promise.all(['left-zone', 'right-zone', 'brake'].map(async (name, i) =>
    ({ ...await page.center(`drive:${name}`), id: i + 1 }))) : null;
  let held = [];
  return async ({ turn, brake }) => {
    const next = [turn === -1, turn === 1, brake];
    if (next.every((value, i) => held[i] === value)) return;
    if (buttons) {
      if (held.some(Boolean)) await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      if (next.some(Boolean)) await page.send('Input.dispatchTouchEvent', {
        type: 'touchStart', touchPoints: buttons.filter((_, i) => next[i]),
      });
    } else {
      for (const [i, key] of ['ArrowLeft', 'ArrowRight', 'ArrowDown'].entries()) {
        if (Boolean(held[i]) !== next[i]) await page.key(key, next[i] ? 'rawKeyDown' : 'keyUp');
      }
    }
    held = next;
  };
}

test('the north sweeps paint the new inside lane and carry real touch and keyboard drives to North Garage', { timeout: 95000 }, async t => {
  const liveOrigin = process.env.GTC_ROAD_STRIPS_ORIGIN;
  const readLive = async file => {
    const url = new URL(`src/content/${file}.json`, liveOrigin);
    const response = await fetch(url);
    assert.equal(response.status, 200, url.href);
    return response.json();
  };
  const [chapter, world] = await Promise.all(['chapter1', 'world'].map(liveOrigin ? readLive : read));
  const baseWorld = structuredClone(world);
  const baseline = structuredClone(chapter);
  for (const [index, piece] of [[2, sweep(true)], [3, sweep(false)]]) {
    if (liveOrigin) {
      assert.ok(world.pieces.some(loaded => loaded.id === piece.id), `${piece.id} is served by ${liveOrigin}`);
      assert.ok(chapter.missions[index].mapPieceIds.includes(piece.id), `${chapter.missions[index].id} actually selects ${piece.id}`);
    } else {
      if (!world.pieces.some(old => old.id === piece.id)) world.pieces.push(piece);
      if (!chapter.missions[index].mapPieceIds.includes(piece.id)) chapter.missions[index].mapPieceIds.push(piece.id);
    }
  }
  let origin = liveOrigin;
  if (!origin) {
    const [serve] = gameServer().listeners('request');
    const server = createServer((request, response) => {
      const value = request.url === '/src/content/world.json' ? world :
        request.url === '/src/content/chapter1.json' ? chapter : null;
      if (value) response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
      else serve(request, response);
    });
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
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const evidence = await mkdtemp(join(tmpdir(), 'gtc-road-strip-chrome-'));
  t.diagnostic(`${browser.version}. Screenshots ${evidence}`);
  const url = new URL(origin);
  url.searchParams.set('observe', '1');
  for (const [width, height, index, side] of [[320, 568, 2, 1], [390, 600, 3, -1], [1200, 800, 2, 1]]) {
    const mobile = width < 680;
    const mission = chapter.missions[index];
    const selection = baseline.missions[index].mapPieceIds.filter(id => id !== sweep(side === 1).id);
    const original = makeMap(baseWorld, selection);
    const selected = makeMap(world, mission.mapPieceIds, { driveOnLand: true });
    const asphalt = { roads: selected.roads, obstacles: selected.obstacles, regions: selected.regions };
    const stripId = world.pieces.find(piece => piece.id === sweep(side === 1).id).roadStrips[0].id;
    const strip = selected.scenery.roadStrips.find(entry => entry.id === stripId);
    const input = innerGuide(mission, strip, side);
    const page = await openPage(browser.connection, url.href, { width, height, mobile });
    try {
      await phase(page, 'home');
      const save = { ...newProgress('city-hatchback'), cleared: chapter.missions.slice(0, index).map(({ id }) => id) };
      await page.read((key, save) => localStorage.setItem(key, JSON.stringify(save)), SAVE_KEY, save);
      await page.send('Page.reload', {});
      await poll(async () => (await scene(page))?.progress.cleared.length === index, 'unlocked north turn');
      for (let i = 0; i < index + 2; i += 1) await page.press('Tab');
      assert.equal((await scene(page)).focus, `mission:${mission.id}`);
      await page.press('Enter');
      await phase(page, 'briefing');
      await page.click('card:start');
      const started = await phase(page, 'driving');
      assert.ok(started.scene.some(node => node.label === `road-strip:${strip.id}` && node.visible));
      const markings = started.scene.find(node => node.label === 'road-strip-lane-markings');
      assert.ok(markings.bounds.width > 20 && markings.bounds.height > 20);
      const transmit = await driveInput(page, mobile);
      await poll(async () => (await scene(page)).drive.player.y < 310, 'draw the north turn ahead', 17000);
      await page.screenshot(join(evidence, `${width}-${mission.id}-before.png`));
      await poll(async () => (await scene(page)).drive.player.y < 282, 'approach the north sweep', 17000);
      let curved = 0;
      let oldHull = 0;
      let current;
      const start = performance.now();
      while (performance.now() - start < 8000) {
        current = await page.read(() => new Promise(resolve => requestAnimationFrame(() => resolve(window.__getawayScene()))));
        if (current.phase !== 'driving') break;
        const { player, damage } = current.drive;
        assert.equal(damage, hatchback.maxDamage, JSON.stringify({ player, width, input: current.input }));
        if (onRoad(selected, player) && !onRoad(original, player)) {
          curved += 1;
          if (curved === 1) await page.screenshot(join(evidence, `${width}-${mission.id}.png`));
        }
        if (bodyFits(asphalt, hatchback, player) && !bodyFits(original, hatchback, player)) oldHull += 1;
        await transmit(input(player));
      }
      assert.equal(current?.phase, 'success', mission.id);
      assert.ok(curved > 0 && oldHull > 2, `drove the added strip, center frames ${curved}, hull frames ${oldHull}`);
      assert.equal(current.drive.damage, hatchback.maxDamage);
      assert.deepEqual(page.errors, []);
      t.diagnostic(`${width} px ${mission.id} cleared at ${current.drive.elapsed.toFixed(2)}s, ${curved} added-pavement center frames and ${oldHull} full-hull frames`);
    } finally {
      await page.close();
    }
  }
});
