import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { launchBrowser, openPage, poll } from './cdp.mjs';
import { gameServer } from '../../scripts/serve.mjs';
import { SAVE_KEY } from '../../src/save.mjs';

const vendor = '/vendor/rapier2d-compat-0.21.0.mjs';
const license = '/vendor/rapier2d-compat-0.21.0.LICENSE';

async function listen(server, t) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  return 'http://127.0.0.1:' + server.address().port;
}

const keyboardFocus = page => page.read(() => document.activeElement?.id === 'stage');
const physicsUnavailable = page => page.read(() => document.querySelector('canvas')?.ariaLabel.startsWith('Physics unavailable'));

test('the normal root loads the pinned vendor by default and offers Retry when it is unavailable', { timeout: 40000 }, async t => {
  const local = gameServer();
  const [serve] = local.listeners('request');
  let blockPhysics = true;
  let refused = 0;
  local.removeListener('request', serve);
  local.on('request', (request, response) => {
    if (blockPhysics && request.url === vendor) {
      refused += 1;
      response.writeHead(503, { 'Cache-Control': 'no-store' }).end();
    } else serve(request, response);
  });
  const origin = await listen(local, t);
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await openPage(browser.connection, process.env.GTC_RAPIER_ORIGIN ?? origin, { width: 390, height: 600, mobile: true });
  try {
    if (!process.env.GTC_RAPIER_ORIGIN) {
      await poll(() => physicsUnavailable(page), 'the normal page to show the physics error');
      assert.equal(refused, 1, 'there is no alternate physics loader');
      assert.ok(await keyboardFocus(page));
      assert.equal(await page.read(key => localStorage.getItem(key), SAVE_KEY), null);
      blockPhysics = false;
      await page.press('Tab');
      await page.press('Enter');
    }
    const gameOrigin = new URL(process.env.GTC_RAPIER_ORIGIN ?? origin).origin;
    await poll(async () => page.responses.get(vendor) === 200 && await keyboardFocus(page), 'the root game to load Rapier');
    assert.equal(await page.read(() => typeof window.__getawayScene), 'undefined');
    assert.equal(await physicsUnavailable(page), false);
    for (const [url, installed, mime] of [[vendor, 'dist/rapier.mjs', 'javascript'], [license, 'LICENSE', 'text/plain']]) {
      const response = await fetch(gameOrigin + url);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), new RegExp(mime));
      assert.deepEqual(Buffer.from(await response.arrayBuffer()),
        await readFile(new URL('../../node_modules/@dimforge/rapier2d-compat/' + installed, import.meta.url)));
    }
    assert.equal((await fetch(gameOrigin + '/src/rapier-playtest.mjs')).status, 404);
    await page.press('Tab');
    await page.press('Tab');
    await page.press('Enter');
    await page.press('Tab');
    await page.press('Tab');
    await page.press('Enter');
    const clear = await poll(async () => {
      const saved = await page.read(key => JSON.parse(localStorage.getItem(key)), SAVE_KEY);
      return saved?.pending && saved;
    }, 'a standard Mission 1 drive and pending haul using the default solver', 16000);
    assert.deepEqual(clear.cleared, ['C1-01']);
    assert.equal(clear.pending.haul, 100);
    assert.equal(clear.bank, 0);
    const errors = page.errors.filter(value => !value.startsWith('HTTP 503 ') || !value.endsWith(vendor));
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
