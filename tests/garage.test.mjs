import assert from 'node:assert/strict';
import test from 'node:test';
import { browseGarage, garageGaugeSlots, garageView, newGarageSelection, purchaseGarageVehicle } from '../src/garage.mjs';
import { fixtureChapter, fixtureWorld } from '../src/fixture.mjs';
import { createGame } from '../src/game-state.mjs';
import { newProgress, progressStore } from '../src/save.mjs';

const hatch = 'city-hatchback';
const starter = 'starter-coupe';
const street = 'street-coupe';
const sedan = 'street-sedan';

test('garage browsing remembers the selected model independently for each tab and category', () => {
  const progress = { ...newProgress(hatch), ownedVehicleIds: [hatch, starter, sedan] };
  let selection = newGarageSelection();
  const view = () => garageView(progress, selection);
  const browse = (action, value) => { selection = browseGarage(progress, selection, action, value); };

  assert.equal(view().selected, hatch);
  assert.deepEqual(view().categories, ['all', 'hatchback', 'coupe', 'sedan', 'supercar', 'van', 'truck']);
  assert.deepEqual(view().thumbnails.map(model => model.id), [hatch, starter]);
  assert.equal(view().price, null);
  assert.equal(view().car.stats.Durability, 3);
  assert.equal(garageGaugeSlots, 7);
  browse('vehicle', 1);
  assert.equal(view().selected, starter);
  assert.deepEqual(view().thumbnails.map(model => model.id), [starter, sedan]);
  browse('category', 1);
  assert.equal(view().selected, hatch);
  browse('vehicle', 1);
  assert.equal(view().selected, hatch, 'vehicle arrows cannot change categories');

  browse('tab', 'sale');
  assert.deepEqual(view().categories, ['all', 'hatchback', 'coupe', 'sedan', 'supercar', 'van', 'truck']);
  assert.deepEqual(view().choices, [street]);
  assert.equal(view().price, 450);
  browse('category', 1);
  assert.equal(view().category, 'hatchback');
  assert.deepEqual(view().choices, []);
  assert.equal(view().canBuy, false);
  browse('category', 1);
  assert.equal(view().category, 'coupe');
  browse('tab', 'owned');
  assert.equal(view().category, 'hatchback');
  browse('category', -1);
  assert.equal(view().selected, starter);
  browse('select', sedan);
  assert.equal(view().selected, sedan);
  browse('tab', 'sale');
  assert.equal(view().category, 'coupe');
  assert.equal(view().selected, street);
});

test('the garage charges its fixed price once and removes the paid car from sale', () => {
  const initial = { ...newProgress(hatch), bank: 500, cleared: ['C1-01'] };
  const sale = browseGarage(initial, newGarageSelection(), 'tab', 'sale');
  assert.equal(garageView(initial, sale).canBuy, true);
  for (const id of [starter, sedan, hatch, 'missing', { id: street, price: 1 }, 'constructor']) {
    assert.equal(purchaseGarageVehicle(initial, id), null);
  }
  assert.equal(purchaseGarageVehicle({ ...initial, bank: 449 }, street), null);
  assert.equal(purchaseGarageVehicle({ ...initial, bank: NaN }, street), null);
  assert.equal(purchaseGarageVehicle({ ...initial, ownedVehicleIds: ['invalid'] }, street), null);

  const next = purchaseGarageVehicle(initial, street);
  assert.deepEqual(next, { ...initial, bank: 50, ownedVehicleIds: [hatch, street] });
  assert.deepEqual(initial.ownedVehicleIds, [hatch]);
  assert.equal(initial.bank, 500);
  assert.equal(purchaseGarageVehicle(next, street), null);
  assert.deepEqual(garageView(next, sale).choices, []);
  assert.equal(garageView(next, sale).canBuy, false);
  assert.deepEqual(garageView(next, newGarageSelection()).choices, [hatch, street]);
});

test('the game only buys in Garage and saves the new balance and owner together', () => {
  const initial = { ...newProgress(), bank: 500 };
  let data = JSON.stringify(initial);
  let writes = 0;
  const storage = { getItem: () => data, setItem: (_key, value) => { data = value; writes += 1; } };
  const readGame = () => createGame({ world: fixtureWorld, chapter: fixtureChapter, fixture: true },
    progressStore(fixtureChapter, { getStorage: () => storage, fixture: true }));
  const game = readGame();

  assert.equal(game.dispatch('buy-vehicle', street), false);
  assert.equal(game.dispatch('garage'), true);
  assert.equal(game.dispatch('buy-vehicle', sedan), false);
  assert.equal(game.dispatch('buy-vehicle', { id: street, price: 1 }), false);
  assert.equal(writes, 0);
  assert.equal(game.dispatch('buy-vehicle', street), true);
  assert.equal(game.dispatch('buy-vehicle', street), false);
  assert.equal(writes, 1);
  const expected = { ...initial, bank: 50, ownedVehicleIds: [starter, street] };
  assert.deepEqual(game.state.progress, expected);
  assert.deepEqual(readGame().state.progress, expected);
});
