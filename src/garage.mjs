import { vehicles } from './vehicles.mjs';

const listings = Object.freeze({ 'street-coupe': 450 });
const categories = Object.freeze(['all', 'hatchback', 'coupe', 'sedan', 'supercar', 'van', 'truck']);
const displayStats = {
  'city-hatchback': [3, 5, 1],
  'starter-coupe': [3, 4, 2],
  'street-coupe': [5, 4, 2],
  'street-sedan': [5, 5, 2],
};
export const garageGaugeSlots = 7;

function priceOf(id) {
  return Object.hasOwn(listings, id) && Object.hasOwn(vehicles, id) ? listings[id] : null;
}

export function purchaseGarageVehicle(progress, id) {
  if (typeof id !== 'string' || !Number.isSafeInteger(progress?.bank) || !Array.isArray(progress.ownedVehicleIds)) return null;
  if (!progress.ownedVehicleIds.every(owned => typeof owned === 'string' && Object.hasOwn(vehicles, owned))) return null;
  const price = priceOf(id);
  if (price === null || progress.bank < price || progress.ownedVehicleIds.includes(id)) return null;
  return { ...progress, bank: progress.bank - price, ownedVehicleIds: [...progress.ownedVehicleIds, id] };
}

export function newGarageSelection() {
  return { tab: 'owned', categories: { owned: 'all', sale: 'all' }, vehicles: { owned: {}, sale: {} } };
}

function nextIn(list, current, direction) {
  return list[(list.indexOf(current) + direction + list.length) % list.length];
}

function describeVehicle(id) {
  const vehicle = vehicles[id];
  // These are presentation ratings. Durability is the actual condition-pip limit.
  const [speed, handling, cargo] = displayStats[id] ?? [0, 0, 0];
  return { id, vehicle, stats: { Speed: speed, Handling: handling, Durability: vehicle.maxDamage, Cargo: cargo } };
}

export function garageView(progress, selection) {
  const { tab } = selection;
  const owned = progress.ownedVehicleIds;
  const inventory = tab === 'owned' ? owned.filter(id => Object.hasOwn(vehicles, id)) :
    Object.keys(listings).filter(id => priceOf(id) !== null && !owned.includes(id));
  const rememberedCategory = selection.categories[tab];
  const category = categories.includes(rememberedCategory) ? rememberedCategory : 'all';
  const choices = inventory.filter(id => category === 'all' || vehicles[id].category === category);
  const remembered = selection.vehicles[tab][category];
  const selected = choices.includes(remembered) ? remembered : choices[0];
  const thumbnails = selected ? [selected] : [];
  if (choices.length > 1) thumbnails.push(nextIn(choices, selected, 1));
  const price = selected && tab === 'sale' ? priceOf(selected) : null;
  return {
    tab, bank: progress.bank, categories, category, choices, selected,
    car: selected ? describeVehicle(selected) : null,
    thumbnails: thumbnails.map(describeVehicle), price,
    canBuy: price !== null && Number.isSafeInteger(progress.bank) && progress.bank >= price,
  };
}

export function browseGarage(progress, selection, action, value) {
  if (action === 'tab') {
    return (value === 'owned' || value === 'sale') && value !== selection.tab ? { ...selection, tab: value } : selection;
  }
  const { tab, categories, category, choices, selected } = garageView(progress, selection);
  const direction = value === -1 || value === 1 ? value : 0;
  if (action === 'category' && direction && categories.length > 1) {
    return { ...selection, categories: { ...selection.categories, [tab]: nextIn(categories, category, direction) } };
  }
  const id = action === 'vehicle' && direction && choices.length > 1 ? nextIn(choices, selected, direction) :
    action === 'select' && choices.includes(value) ? value : selected;
  if (id === selected) return selection;
  return { ...selection, vehicles: { ...selection.vehicles, [tab]: { ...selection.vehicles[tab], [category]: id } } };
}
