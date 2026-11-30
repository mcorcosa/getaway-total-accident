import { button, clamp, colors, graphics, group, icon, panel, target, text } from './primitives.mjs';
import { liveWorld, markerTints, primaryGuidance } from './world-view.mjs';

function frameCounter(parent, width, top, touch, safeRight) {
  const height = touch ? 9 : 15;
  const badge = group(parent, 'frame-counter', width - Math.max(12, safeRight + 6) - 50, top);
  badge.eventMode = 'none';
  panel(badge, 0, 0, 50, height, 0x101c36, undefined, 4, .84);
  const label = text(badge, '— FPS', 25, height / 2, {
    label: 'frame-rate', size: touch ? 9 : 10, color: 0xd7e4ef, center: true,
  });
  let start;
  let frames = 0;
  let last;
  return now => {
    if (now === undefined) {
      start = last = undefined;
      frames = 0;
      if (label.text !== '— FPS') label.text = '— FPS';
      return;
    }
    if (start === undefined) {
      start = now;
      return;
    }
    frames += 1;
    const elapsed = now - start;
    if (elapsed < 500) return;
    const fps = Math.round(frames * 1000 / elapsed);
    if (fps !== last) label.text = `${fps} FPS`;
    last = fps;
    start = now;
    frames = 0;
  };
}

function hudBlock(root, label, x, y, w, h, tint, symbol, headingLabel) {
  const box = group(root, `hud:${label}`, x, y);
  panel(box, 0, 0, w, h, 0x101c36, 0x507496, 9, .97).label = `hud-panel:${label}`;
  panel(box, 7, 8, 27, 26, 0x182d48, 0x395574, 7);
  icon(box, symbol, 20.5, 21, 16, tint);
  text(box, label.toUpperCase(), 42, 5, { label: headingLabel, size: 9, color: tint, spacing: .5, weight: '800' });
  return box;
}

function pedalPad(shape) {
  return shape.moveTo(-13, -20).lineTo(13, -20).quadraticCurveTo(19, -20, 19, -14)
    .lineTo(17, 13).quadraticCurveTo(17, 18, 12, 19).lineTo(-11, 19)
    .quadraticCurveTo(-16, 19, -17, 13).lineTo(-19, -13)
    .quadraticCurveTo(-20, -20, -13, -20).closePath();
}

function showBrakePedal(pedal, width, height) {
  const center = width / 2;
  const faceY = height / 2 - 8;
  panel(pedal, 0, 0, width, height, 0x101c36, 0x7893a4, 12, .76);
  graphics(pedal).roundRect(center - 5, faceY + 15, 10, 15, 3)
    .fill({ color: 0x081019, alpha: .86 });
  const face = group(pedal, 'brake-face', center, faceY);
  face.rotation = .15;
  face.scale.set(1.28, 1.12);
  pedalPad(graphics(face)).fill({ color: 0x050e15, alpha: .72 }).y = 3;
  pedalPad(graphics(face)).fill({ color: 0x1c2c37, alpha: .91 })
    .stroke({ color: 0xa5b6c1, alpha: .76, width: 1.25 });
  const pressed = pedalPad(graphics(face, 'held:brake')).fill(0x583921)
    .stroke({ color: colors.gold, width: 1.6 });
  const treads = graphics(face, 'brake-treads');
  for (const y of [-12, -3, 6]) {
    treads.roundRect(-12, y, 10, 4, 1.5).roundRect(2, y, 10, 4, 1.5);
  }
  treads.fill(0xffffff);
  const caption = text(pedal, 'BRAKE', center, height - 10, {
    size: 11, color: 0xffffff, center: true, spacing: 1.1, weight: '800',
  });
  return held => {
    pressed.visible = held;
    face.y = faceY + (held ? 2 : 0);
    treads.tint = held ? 0xffcb85 : 0x90a9b7;
    caption.tint = held ? colors.gold : colors.faded;
  };
}

function touchSteeringZones(parent, controls, width, height) {
  const half = width / 2;
  for (const [direction, x] of [['left', 0], ['right', half]]) {
    const control = target(parent, controls, {
      id: `drive:${direction}-zone`, name: `Hold screen side to steer ${direction}`,
      drive: direction, x, y: 0, w: half, h: height,
    });
    control.touchOnly = true;
    control.node.cursor = 'default';
  }
}

function touchControls(parent, controls, width, bottom, height, safeArea) {
  const footer = group(parent, 'driving-controls');
  const pedalWidth = clamp(width * .30, 108, 130);
  const top = bottom - height;
  const { node: pedal } = target(footer, controls, {
    id: 'drive:brake', name: 'Brake', drive: 'brake', x: (width - pedalWidth) / 2, y: top, w: pedalWidth, h: height,
  });
  const drawBrake = showBrakePedal(pedal, pedalWidth, height);
  const cueX = [Math.max(40, safeArea.left + 23), width - Math.max(40, safeArea.right + 23)];
  const cues = ['left', 'right'].map((direction, index) => {
    const cue = group(footer, `steer-cue:${direction}`, cueX[index], top + height / 2);
    cue.eventMode = 'none';
    graphics(cue).circle(0, 0, 17).fill({ color: 0x101c36, alpha: .56 });
    const active = graphics(cue, `held:${direction}`).circle(0, 0, 17)
      .fill({ color: 0x1b5960, alpha: .8 }).stroke({ color: colors.aqua, alpha: .85, width: 1 });
    const arrow = icon(cue, direction, 0, 0, 23, 0xffffff);
    return { direction, active, arrow };
  });
  return held => {
    drawBrake(held.brake);
    for (const { direction, active, arrow } of cues) {
      active.visible = held[direction];
      arrow.tint = held[direction] ? colors.aqua : colors.faded;
    }
  };
}

function desktopControls(parent, controls, width, top, keyY) {
  const footer = group(parent, 'driving-controls');
  panel(footer, width / 2 - 228, top - 2, 456, 18, 0x0e1a32, undefined, 6, .9);
  text(footer, 'Steer with ← / → or A / D. Brake with Space, ↓ or S. Esc pauses.',
    width / 2, top + 7, { size: 12, center: true, color: colors.faded, label: 'drive-help' });
  const w = clamp((width - 38) / 3, 64, 110);
  const xPositions = [21, (width - w) / 2, width - w - 21];
  const holds = ['left', 'brake', 'right'].map((id, i) => {
    const names = { left: 'Steer left', brake: 'Brake', right: 'Steer right' };
    const control = button(footer, controls, {
      id: `drive:${id}`, name: names[id], caption: id === 'brake' ? 'Brake' : undefined,
      drive: id, glyph: id === 'brake' ? undefined : id, x: xPositions[i], y: keyY, w, h: 48,
    });
    const active = graphics(control.node, `held:${id}`).roundRect(1, 1, w - 2, 46, 9)
      .fill({ color: colors.aqua, alpha: .27 }).stroke({ color: colors.aqua, width: 2 });
    active.visible = false;
    return { id, active };
  });
  return held => {
    for (const { id, active } of holds) active.visible = held[id];
  };
}

export function showDrive(parent, drive, { width, height }, controls, { touch, safeArea, loss }) {
  const world = group(parent, 'driving-world');
  const compact = width < 680;
  const gutter = compact ? 8 : 18;
  const gap = 6;
  const usable = width - gutter * 2;
  const row = 43;
  const barWidth = Math.min(usable, 840);
  const left = (width - barWidth) / 2;
  const pauseW = 47;
  const objectiveW = compact ? barWidth - pauseW - gap : Math.floor(barWidth * .5);
  const meterW = compact ? (barWidth - gap) / 2 : (barWidth - objectiveW - pauseW - gap * 3) / 2;
  const meterY = gutter + (compact ? row + gap : 0);
  const meterX = left + (compact ? 0 : objectiveW + gap);
  const keyY = height - 20 - 48;
  const touchControlHeight = height < 450 ? 64 : 72;
  const touchBottom = height - Math.max(14, (safeArea?.bottom ?? 0) + 13);
  const footerTop = touch ? touchBottom - touchControlHeight : keyY - 23;
  const drawScene = liveWorld(world, drive, width, height, { hudBottom: meterY + row, footerTop }, Boolean(loss));
  if (loss) {
    const banner = group(parent, 'loss-banner', width / 2, height * .32);
    const label = text(banner, loss.title, 0, 0, {
      label: 'loss-headline', center: true, size: Math.min(66, width * .13, height * .12),
      color: 0xffffff, weight: '900', spacing: 2,
    });
    label.scale.set(Math.min(1, (width - 52) / label.width));
    const backing = panel(banner, -label.width / 2 - 15, -label.height / 2 - 6,
      label.width + 30, label.height + 12, 0x08090a, 0xadaeb0, 8, .86);
    banner.setChildIndex(backing, 0);
    return { draw() {
      const { progress, headline } = loss.frame();
      drawScene(progress);
      banner.visible = headline;
    } };
  }

  const targets = controls ?? [];
  // Hit-tested behind the HUD and brake so those controls keep priority.
  if (touch && controls) touchSteeringZones(parent, targets, width, height);
  const hud = group(parent, 'driving-hud');
  const objective = hudBlock(hud, 'Objective', left, gutter, objectiveW, row, markerTints.destination,
    'destination', 'objective-heading');
  const objectiveHeading = objective.getChildByLabel('objective-heading');
  const segmentObjective = drive.segment.objective;
  const objectiveIcons = {
    destination: objective.getChildByLabel('icon:destination'),
    pickup: icon(objective, 'pickup', 20.5, 21, 16, markerTints.pickup),
    paint: segmentObjective.paintShop && icon(objective, 'garage', 20.5, 21, 16, markerTints.paint),
    takeover: segmentObjective.takeover && icon(objective, 'damage', 20.5, 21, 16, markerTints.takeover),
  };
  const objectiveText = text(objective, '', 42, 19, {
    size: compact ? 13 : 15, width: objectiveW - 48, label: 'objective-text',
  });
  const incidentText = text(objective, '', 42, 30, {
    size: compact ? 10 : 11, color: 0xffca9a, label: 'objective-incident',
  });
  incidentText.visible = false;
  const damage = hudBlock(hud, 'Car damage', meterX, meterY, meterW, row, colors.aqua, 'damage');
  const heat = hudBlock(hud, 'Heat', meterX + meterW + gap, meterY, meterW, row, 0xff9cd0, 'heat');
  const pips = [];
  const stars = Array.from({ length: 5 }, (_, i) => {
    const span = Math.min(18, (meterW - 47) / 5);
    return graphics(heat, `heat-star:${i}`).star(48 + i * span, 26, 5, Math.min(6, span * .45), Math.min(3, span * .23));
  });
  button(hud, targets, {
    id: 'drive:pause', name: 'Pause', action: 'pause', glyph: 'pause', x: left + barWidth - pauseW, y: gutter, w: pauseW, h: row,
  });

  let drawControls;
  if (touch && controls) {
    drawControls = touchControls(parent, targets, width, touchBottom, touchControlHeight, safeArea);
  } else if (!touch) {
    drawControls = desktopControls(parent, targets, width, footerTop, keyY);
  }
  const presented = controls && frameCounter(parent, width, touch ? touchBottom + 2 : height - 18, touch, safeArea?.right ?? 0);
  let lastDamage;
  let lastHeat;
  let lastObjective;
  let lastGuidance;
  let lastIncident;
  function draw(held) {
    drawScene();
    const remaining = segmentObjective.pickups && segmentObjective.pickups.length - drive.collectedPickupIds.size;
    const guidance = primaryGuidance(drive);
    if (guidance !== lastGuidance) {
      for (const [kind, glyph] of Object.entries(objectiveIcons)) {
        if (glyph) glyph.visible = kind === guidance;
      }
      objectiveHeading.style.fill = markerTints[guidance];
      objectiveText.style.fill = markerTints[guidance];
      lastGuidance = guidance;
    }
    let goal = 'Reach the marker';
    if (guidance === 'pickup') goal = remaining === undefined ? 'Pick up the package' : `${remaining} package${remaining === 1 ? '' : 's'} left`;
    else if (guidance === 'paint') goal = 'Visit the paint shop';
    else if (guidance === 'takeover') goal = 'Take the marked car';
    else if (drive.segment.awardVehicleId) goal = 'Drive fully into the garage';
    if (goal !== lastObjective) {
      objectiveText.text = goal;
      lastObjective = goal;
    }
    const incident = drive.incidentTime > 0 ? drive.incident :
      segmentObjective.wrench && !drive.wrenchUsed ? 'Optional repair available' : '';
    if (incident !== lastIncident) {
      incidentText.text = incident;
      incidentText.visible = Boolean(incident);
      objectiveText.y = incident ? 14 : 19;
      objectiveText.style.fontSize = incident ? (compact ? 12 : 13) : (compact ? 13 : 15);
      objectiveText.style.lineHeight = incident ? 15 : compact ? 16 : 18;
      if (incident) {
        incidentText.scale.x = 1;
        incidentText.scale.x = Math.min(1, (objectiveW - 48) / incidentText.width);
      }
      lastIncident = incident;
    }
    if (pips.length !== drive.vehicle.maxDamage) {
      while (pips.length > drive.vehicle.maxDamage) pips.pop().destroy();
      while (pips.length < drive.vehicle.maxDamage) pips.push(graphics(damage, `condition:${pips.length}`));
      lastDamage = undefined;
    }
    if (lastDamage !== drive.damage) {
      // Reapply paths when the fill changes so there is one real pip object per condition point.
      for (const [i, shape] of pips.entries()) {
        const span = Math.min(15, (meterW - 49) / pips.length);
        shape.clear().roundRect(42 + i * span, 22, span - 2.5, 9, 2.5)
          .fill(i < drive.damage ? colors.aqua : 0x273752).stroke({ color: 0x42738a, width: .7 });
      }
      lastDamage = drive.damage;
    }
    const level = drive.heat ?? (drive.patrol ? 1 : 0);
    if (lastHeat !== level) {
      for (const [i, shape] of stars.entries()) {
        const span = Math.min(18, (meterW - 47) / 5);
        shape.clear().star(48 + i * span, 26, 5, Math.min(6, span * .45), Math.min(3, span * .23))
          .fill(i < level ? colors.pink : 0x22314d).stroke({ color: i < level ? 0xffb7d8 : 0x7585a2, width: .85 });
      }
      lastHeat = level;
    }
    drawControls?.(held);
  }
  return { draw, presented };
}
