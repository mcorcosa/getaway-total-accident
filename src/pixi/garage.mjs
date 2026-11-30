import { Assets, Rectangle, Sprite } from '../../vendor/pixi.mjs';
import { garageGaugeSlots } from '../garage.mjs';
import { car } from './world-view.mjs';
import { clamp, colors, drawPortraitBackdrop, fade, featherPortraitArt, graphics, group, icon, money, panel, target, text } from './primitives.mjs';

const surface = 0x1c232c;
const rim = 0x7c8d9e;
const deep = 0x12171e;
const workshopArt = { file: 'interior.webp', width: 1080, height: 1920, pivot: [.52, .51], bay: [562.15, 1012.79] };
// The featured car uses its ground-plane center, while thumbnails use the visible alpha bounds.
const heroArt = {
  'city-hatchback': { file: 'city-hatchback.png', pivot: [.482, .565], thumbnailCenter: [354, 315.5] },
  'starter-coupe': { file: 'starter-coupe.png', pivot: [.484, .574], thumbnailCenter: [380, 357.5] },
  'street-coupe': { file: 'street-coupe.png', pivot: [.477, .554], thumbnailCenter: [362, 341] },
};
const textures = new Map();
const garageOffsets = new WeakMap();
const capitalize = value => value[0].toUpperCase() + value.slice(1);

function optionalArt(layer, file, width, height, invalidate, paint) {
  if (!file) return;
  let entry = textures.get(file);
  if (!entry) {
    entry = {};
    textures.set(file, entry);
    entry.pending = Assets.load(new URL(`../../assets/ui/garage/${file}`, import.meta.url).href)
      .then(texture => {
        if (texture.width === width && texture.height === height) entry.texture = texture;
      }, () => {});
  }
  if (entry.texture) paint(entry.texture);
  else entry.pending.then(() => {
    if (entry.texture && !layer.destroyed) {
      paint(entry.texture);
      invalidate();
    }
  });
}

function layout({ height, w: paneWidth, left }) {
  const inset = clamp(paneWidth * .045, 12, 24);
  const x = left + inset;
  const w = paneWidth - 2 * inset;
  const minimumHeight = Math.max(568, Math.ceil(paneWidth * .40 + 440));
  const contentHeight = Math.max(height, minimumHeight);
  const compact = paneWidth < 360;
  const rowHeight = compact ? 48 : 52;
  const cardHeight = compact ? 106 : 116;
  const gap = compact ? 12 : 14;
  const buy = contentHeight - inset - 44;
  const row = buy - gap - rowHeight;
  const card = row - gap - cardHeight;
  const stageY = 210;
  return {
    x, w, tabs: 104, category: compact ? 160 : 162, card, cardHeight, row, rowHeight, buy,
    stage: { x, y: stageY, w, h: card - gap - stageY },
    artFrame: { left, w: paneWidth, height: contentHeight },
  };
}

function scrollGarage(viewport, content, controls, width, height, frame, invalidate) {
  const contentHeight = frame.height;
  const max = contentHeight - height;
  if (max <= 0) {
    garageOffsets.delete(invalidate);
    return;
  }
  viewport.eventMode = 'static';
  viewport.hitArea = new Rectangle(0, 0, width, height);
  let offset = clamp(garageOffsets.get(invalidate) ?? 0, 0, max);
  let drag;
  let swipeId;
  const railX = frame.left + frame.w - 7;
  const railHeight = height - 24;
  const thumbHeight = railHeight * height / contentHeight;
  graphics(viewport).roundRect(railX, 12, 3, railHeight, 1.5).fill({ color: rim, alpha: .26 });
  const thumb = graphics(viewport, 'garage-scroll-thumb').roundRect(railX, 12, 3, thumbHeight, 1.5)
    .fill({ color: colors.faded, alpha: .63 });

  function position(next) {
    offset = clamp(next, 0, max);
    garageOffsets.set(invalidate, offset);
    content.y = -offset;
    thumb.y = (railHeight - thumbHeight) * offset / max;
    for (const { node, enabled } of controls) {
      const y = node.y - offset;
      node.eventMode = enabled && y >= 0 && y + node.hitArea.height <= height ? 'static' : 'none';
    }
    invalidate();
  }

  function scrollByPointer(next) {
    if (clamp(next, 0, max) === offset) return;
    position(next);
    // Canvas Tab navigation draws the outline again at the next focused control.
    viewport.parent.getChildByLabel('keyboard-focus')?.clear();
  }

  for (const control of controls) {
    control.reveal = () => {
      const { y, hitArea } = control.node;
      if (y < offset) position(y - 8);
      else if (y + hitArea.height > offset + height) position(y + hitArea.height - height + 8);
    };
  }
  viewport.on('wheel', event => {
    if (event.ctrlKey) return;
    const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
    scrollByPointer(offset + event.deltaY * multiplier);
  });
  viewport.on('pointerdowncapture', event => {
    if (event.button !== 0) return;
    swipeId = undefined;
    drag = { id: event.pointerId, y: event.global.y, offset };
  });
  viewport.on('globalpointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const distance = drag.y - event.global.y;
    if (swipeId !== drag.id && Math.abs(distance) < 8) return;
    swipeId = drag.id;
    scrollByPointer(drag.offset + distance);
  });
  for (const name of ['pointerupcapture', 'pointerupoutside', 'pointercancel']) {
    viewport.on(name, event => { if (drag?.id === event.pointerId) drag = undefined; });
  }
  viewport.on('pointertapcapture', event => {
    if (event.pointerId === swipeId) event.stopPropagation();
  });
  position(offset);
}

function chrome(parent, controls, spec) {
  const { node } = target(parent, controls, spec);
  const { w, h, tint, caption, glyph, enabled = true, size = 16 } = spec;
  const inactiveBuy = !enabled && tint === colors.gold;
  const ink = inactiveBuy ? 0xf4cf83 : tint === undefined ? colors.paper : deep;
  const face = inactiveBuy ? 0x3b3328 : tint ?? 0x252e39;
  const outline = inactiveBuy ? 0x937543 : tint ?? spec.edge ?? rim;
  panel(node, 0, 4, w, h, 0x080b10, undefined, 13, .72);
  graphics(node).roundRect(0, 0, w, h, 13).fill(face).stroke({ color: outline, width: 2 });
  if (tint === undefined) graphics(node).roundRect(2.5, 2.5, w - 5, h - 5, 11)
    .stroke({ color: 0xd7e6f4, width: 1, alpha: .10 });
  if (glyph) {
    const x = caption ? 17 : w / 2;
    const y = h / 2;
    const span = caption ? 4.5 : 8.5;
    const direction = glyph === 'left' ? -1 : 1;
    graphics(node).moveTo(x - direction * span * .55, y - span).lineTo(x + direction * span * .45, y)
      .lineTo(x - direction * span * .55, y + span).stroke({ color: ink, width: caption ? 2.8 : 4.1, cap: 'round', join: 'round' });
  }
  if (caption) text(node, caption, w / 2 + (glyph ? 8 : 0), h / 2, { size, color: ink, center: true });
  if (!enabled && !inactiveBuy) node.alpha = .50;
  return node;
}

function arrow(parent, controls, x, y, w, h, kind, direction, enabled, browse) {
  const previous = direction === -1;
  const label = previous ? 'Previous' : 'Next';
  chrome(parent, controls, {
    id: `garage:${kind}:${previous ? 'previous' : 'next'}`, name: `${label} ${kind}`, x, y, w, h,
    glyph: previous ? 'left' : 'right', enabled, enter: () => browse(kind, direction),
  });
}

function workshop(parent, stage, frame, invalidate) {
  const { file, width, height, pivot, bay } = workshopArt;
  const platePosition = { x: frame.left + frame.w * pivot[0], y: stage.y + stage.h * .59 };
  const scale = Math.max(frame.w / width, platePosition.y / (height * pivot[1]),
    (frame.height - platePosition.y) / (height * (1 - pivot[1])));
  const ground = {
    x: platePosition.x + (bay[0] - width * pivot[0]) * scale,
    y: platePosition.y + (bay[1] - height * pivot[1]) * scale,
  };
  const wall = stage.y + stage.h * .12;
  const fallback = group(parent, 'garage-workshop-fallback');
  panel(fallback, stage.x, stage.y, stage.w, stage.h, 0x292221, 0x5e4938, 13);
  fade(fallback, stage.x + 1, stage.y + 1, stage.w - 2, stage.h - 2, 0xa97442, [[0, .55], [.52, .37], [1, .07]]);
  const shutter = graphics(fallback, 'garage-shutter');
  shutter.roundRect(stage.x + stage.w * .26, wall, stage.w * .57, stage.h * .41, 5).fill(0x382f2b)
    .stroke({ color: 0x63452d, width: 2 });
  for (let i = 1; i < 7; i++) {
    const y = wall + stage.h * .054 * i;
    shutter.moveTo(stage.x + stage.w * .27, y).lineTo(stage.x + stage.w * .82, y);
  }
  shutter.stroke({ color: 0x74583b, width: 1, alpha: .7 });
  graphics(fallback).ellipse(ground.x, ground.y + stage.h * .08, stage.w * .38, stage.h * .24)
    .fill({ color: 0xa0693c, alpha: .26 });

  const backing = group(parent, 'garage-workshop');
  const artLayer = group(backing, 'garage-workshop-image');
  if (frame.left) featherPortraitArt(parent, backing, frame, 'garage-workshop-mask');
  else backing.mask = graphics(parent).rect(frame.left, 0, frame.w, frame.height).fill(0xffffff);
  fade(backing, frame.left, 0, frame.w, frame.height, deep, [[0, .65], [.30, .16], [.58, 0], [1, .79]]);
  optionalArt(artLayer, file, width, height, invalidate, texture => {
    const art = artLayer.addChild(new Sprite({ texture, label: 'garage-interior', eventMode: 'none' }));
    art.anchor.set(...pivot);
    art.position.set(platePosition.x, platePosition.y);
    art.scale.set(scale);
    fallback.visible = false;
  });
  return ground;
}

function vehicleImage(parent, model, x, y, size, kind, invalidate) {
  const { id, vehicle } = model;
  const layer = group(parent, `garage-${kind}:${id}`, x, y);
  const shadow = kind === 'hero' ? graphics(layer, 'garage-contact-shadow') : null;
  if (shadow) {
    shadow.position.set(-size * .02, size * .055);
    shadow.rotation = -.52;
    for (const [spread, alpha] of [[1, .045], [.85, .075], [.70, .13], [.56, .18]]) {
      shadow.ellipse(0, 0, size * .28 * spread, size * .095 * spread).fill({ color: 0x0e0c0c, alpha });
    }
  }
  const fallback = car(layer, vehicle, `garage-${kind}-fallback`);
  fallback.rotation = 2.63;
  fallback.scale.set(size * .59 / 25);
  const reference = heroArt[id];
  optionalArt(layer, reference?.file, 768, 768, invalidate, texture => {
    const art = layer.addChild(new Sprite({ texture, label: `garage-${kind}-art:${id}`, eventMode: 'none' }));
    const pivot = kind === 'hero' ? reference.pivot : reference.thumbnailCenter.map(value => value / texture.width);
    art.anchor.set(...pivot);
    art.scale.set(size / texture.width);
    if (shadow) shadow.alpha = .68;
    fallback.visible = false;
  });
}

function gaugeIcon(parent, name, x, y, size) {
  const g = graphics(parent, `garage-icon:${name}`);
  g.position.set(x, y);
  g.scale.set(size / 16);
  if (name === 'Speed') g.arc(8, 9, 6, Math.PI, 2 * Math.PI).moveTo(8, 9).lineTo(12, 6).circle(8, 9, .7);
  if (name === 'Handling') g.circle(8, 8, 6).circle(8, 8, 1.5).moveTo(3, 7).lineTo(6, 8)
    .moveTo(10, 8).lineTo(13, 7).moveTo(8, 10).lineTo(8, 14);
  if (name === 'Durability') g.poly([8, 2, 13, 4, 12, 10, 8, 14, 4, 10, 3, 4]).moveTo(6, 8).lineTo(7.5, 10).lineTo(10, 6);
  if (name === 'Cargo') g.poly([2, 5, 8, 2, 14, 5, 14, 11, 8, 14, 2, 11]).moveTo(2, 5).lineTo(8, 8)
    .lineTo(14, 5).moveTo(8, 8).lineTo(8, 14);
  g.stroke({ color: colors.aqua, width: 1.25, join: 'round', cap: 'round' });
}

function details(parent, view, x, y, w, h) {
  panel(parent, x, y, w, h, surface, rim, 13, .97).label = 'garage-stat-card';
  const { vehicle, stats } = view.car;
  const compact = w < 330;
  const padding = compact ? 14 : 18;
  const divider = compact ? 55 : 58;
  text(parent, vehicle.name, x + padding, y + 11, { label: 'garage-vehicle-name', size: compact ? 21 : 24 });
  text(parent, `${capitalize(vehicle.category)} · Tier ${vehicle.tier}`, x + padding, y + divider - 19,
    { label: 'garage-vehicle-class', size: 13, color: colors.faded, weight: '600' });
  graphics(parent).moveTo(x + padding, y + divider).lineTo(x + w - padding, y + divider)
    .stroke({ color: rim, width: 1, alpha: .65 });
  const gutter = compact ? 8 : 12;
  const cell = (w - 2 * padding - 3 * gutter) / 4;
  for (const [index, [name, rating]] of Object.entries(stats).entries()) {
    const left = x + padding + index * (cell + gutter);
    const gauge = group(parent, `garage-gauge:${name.toLowerCase()}`, left, y + divider + 10);
    const iconSize = compact ? 12 : 15;
    gaugeIcon(gauge, name, 0, 1, iconSize);
    text(gauge, name, iconSize + 3, 1, { size: compact ? 10 : 12 });
    const gap = 2;
    const slot = (cell - (garageGaugeSlots - 1) * gap) / garageGaugeSlots;
    for (let i = 0; i < garageGaugeSlots; i++) {
      const filled = i < rating;
      graphics(gauge, `garage-segment:${name.toLowerCase()}:${i + 1}:${filled ? 'filled' : 'empty'}`)
        .roundRect(i * (slot + gap), compact ? 23 : 26, slot, 8, 2).fill(filled ? colors.aqua : 0x455968);
    }
  }
}

export function showGarage(viewport, frame, controls, view, { browse, invalidate = () => {} }) {
  const { width, height } = frame;
  const sale = view.tab === 'sale';
  const place = layout(frame);
  const { x, w, stage, artFrame } = place;
  graphics(viewport, 'garage-background').rect(0, 0, width, height).fill(deep);
  if (frame.left) {
    const backdrop = group(viewport, 'garage-surround');
    optionalArt(backdrop, workshopArt.file, workshopArt.width, workshopArt.height, invalidate, texture => {
      drawPortraitBackdrop(backdrop, texture, frame, { label: 'garage-backdrop', tint: 0x81726b });
    });
  }
  const parent = group(viewport, 'garage-stack');
  const ground = workshop(parent, stage, artFrame, invalidate);
  if (view.car) vehicleImage(parent, view.car, ground.x, ground.y, Math.min(stage.w * .45, stage.h * 1.38), 'hero', invalidate);

  chrome(parent, controls, { id: 'garage:story', name: 'Back to Story', action: 'home', x, y: 10,
    w: 88, h: 44, caption: 'Story', glyph: 'left' });
  text(parent, 'GARAGE', x, 54, { label: 'garage-title', size: 31, weight: '900', spacing: .4 });
  graphics(parent).roundRect(x, 91, 39, 2.5, 1.25).fill(colors.aqua)
    .roundRect(x + 44, 91, 22, 2.5, 1.25).fill(colors.pink);
  const cash = money.format(view.bank);
  const cashFont = cash.length < 10 ? 19 : 12;
  const badgeWidth = Math.max(90, cash.length * cashFont * .60 + 38);
  const right = x + w;
  panel(parent, right - badgeWidth, 10, badgeWidth, 44, surface, colors.gold, 12);
  icon(parent, 'cash', right - badgeWidth + 16, 32, 17, colors.gold);
  text(parent, cash, right - (badgeWidth - 25) / 2, 32, { label: 'garage-bank', size: cashFont, color: colors.gold, center: true });

  const tabW = Math.min(156, (w - 8) / 2);
  for (const [index, [tab, caption, tint]] of [['owned', 'Owned', colors.aqua], ['sale', 'For sale', colors.pink]].entries()) {
    const selected = tab === view.tab;
    chrome(parent, controls, { id: `garage:tab:${tab}`, role: 'tab', selected, name: caption, caption,
      x: x + index * (tabW + 8), y: place.tabs, w: tabW, h: 44, tint: selected ? tint : undefined,
      edge: tint, enter: () => browse('tab', tab) });
  }
  const edge = width < 360 ? 44 : 48;
  const gap = width < 360 ? 8 : 10;
  const category = place.category;
  arrow(parent, controls, x, category, edge, 44, 'category', -1, view.categories.length > 1, browse);
  graphics(parent).roundRect(x + edge + gap, category, w - (edge + gap) * 2, 44, 12)
    .fill(surface).stroke({ color: colors.aqua, width: 2.2 });
  text(parent, 'CATEGORY', x + w / 2, category + 10, { size: 9, color: colors.aqua, center: true, spacing: 1 });
  text(parent, capitalize(view.category), x + w / 2, category + 27,
    { label: 'garage-category', size: 19, center: true });
  arrow(parent, controls, x + w - edge, category, edge, 44, 'category', 1, view.categories.length > 1, browse);

  if (view.car) details(parent, view, x, place.card, w, place.cardHeight);
  else {
    const stock = view.category === 'all' ? 'vehicles' : `${view.category}s`;
    text(parent, `No ${stock} ${sale ? 'for sale' : 'owned'}`, x + w / 2, place.card + 42,
      { label: 'garage-empty', size: 18, center: true });
  }
  const { row, rowHeight } = place;
  const arrowY = row + (rowHeight - 44) / 2;
  arrow(parent, controls, x, arrowY, edge, 44, 'vehicle', -1, view.choices.length > 1, browse);
  const tileW = (w - (edge + gap) * 2 - gap) / 2;
  for (const [i, model] of view.thumbnails.entries()) {
    const picked = model.id === view.selected;
    const tileX = x + edge + gap + (view.thumbnails.length === 1 ? (tileW + gap) / 2 : i * (tileW + gap));
    const { node } = target(parent, controls, { id: `garage:thumbnail:${model.id}`, name: model.vehicle.name,
      selected: picked, x: tileX, y: row, w: tileW, h: rowHeight, enter: () => browse('select', model.id) });
    panel(node, 0, 0, tileW, rowHeight, surface, picked ? colors.aqua : rim, 11);
    if (picked) graphics(node).roundRect(1, 1, tileW - 2, rowHeight - 2, 10).stroke({ color: colors.aqua, width: 2 });
    const artClip = graphics(node).roundRect(3, 3, tileW - 6, rowHeight - 6, 8).fill(0xffffff);
    const artLayer = group(node, 'garage-thumbnail-image');
    artLayer.mask = artClip;
    vehicleImage(artLayer, model, tileW / 2, rowHeight / 2, Math.min(tileW * .75, rowHeight * 1.08), 'thumbnail', invalidate);
  }
  arrow(parent, controls, x + w - edge, arrowY, edge, 44, 'vehicle', 1, view.choices.length > 1, browse);

  if (view.price !== null) {
    const price = money.format(view.price);
    const caption = `Buy for ${price}`;
    const buyWidth = Math.min(w, 300);
    chrome(parent, controls, { id: 'garage:buy', name: view.canBuy ? caption : `${caption}, not enough cash`,
      action: 'buy-vehicle', value: view.selected, x: x + (w - buyWidth) / 2, y: place.buy,
      w: buyWidth, h: 44, caption, tint: colors.gold, enabled: view.canBuy });
  }
  scrollGarage(viewport, parent, controls, width, height, artFrame, invalidate);
}
