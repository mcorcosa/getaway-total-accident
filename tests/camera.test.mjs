import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advanceLossClock, advanceSpeedZoom, dampedSlipLead, driveFrame, driveShot, impactCameraOffset,
  lossCameraShot, markLossHeadline } from '../src/renderer.mjs';
import { vehicles } from '../src/vehicles.mjs';

const phone = { width: 320, height: 568, hudBottom: 100, footerTop: 496 };

test('changing the objective and ring radius at the same car pose leaves the camera in place', () => {
  const car = { x: 318, y: 1660, heading: Math.PI };
  const pickup = { x: 300, y: 1660, radius: 18 };
  const destination = { x: 128, y: 1520, radius: 24 };
  const frame = goal => driveFrame(phone.width, phone.height, car, goal, phone);
  assert.deepEqual(frame(pickup).view, frame(destination).view);
  assert.deepEqual(frame(pickup).view, frame({ ...pickup, radius: 36 }).view);
});

test('at a constant heading each northbound driving step moves the camera by the car displacement', () => {
  const goal = { x: 128, y: 224, radius: 24 };
  const rows = [phone, { width: 390, height: 600, hudBottom: 100, footerTop: 528 },
    { width: 1200, height: 800, hudBottom: 61, footerTop: 709 }];
  for (const { width, height, ...overlay } of rows) {
    const frame = y => driveFrame(width, height, { x: 128, y, heading: -Math.PI / 2 }, goal, overlay);
    for (let y = 540; y > goal.y + goal.radius; y -= 2) {
      const previous = frame(y);
      const current = frame(y - 2);
      assert.ok(Math.abs(current.view.y - previous.view.y + 2) < 1e-9,
        `${width}×${height} at y=${y}: camera moved ${(current.view.y - previous.view.y) * current.zoom} px`);
    }
  }
});

test('hard contact offsets the camera in the normal direction and settles to the base view', () => {
  const hit = { nx: -1, ny: 0, force: 116, age: 0 };
  for (const width of [320, 390, 1200]) {
    const first = impactCameraOffset(hit, width);
    const peak = -first.x;
    assert.ok(width < 500 ? peak >= 3 && peak <= 5 : peak > 5 && peak < 7);
    assert.equal(Math.abs(first.y), 0);
    assert.ok(impactCameraOffset({ ...hit, age: .05 }, width).x > 0);
    assert.ok(Math.hypot(...Object.values(impactCameraOffset({ ...hit, age: .18 }, width))) < .25);
    assert.deepEqual(impactCameraOffset({ ...hit, age: .22 }, width), { x: 0, y: 0 });
    assert.deepEqual(impactCameraOffset(hit, width, true), { x: 0, y: 0 });
    assert.deepEqual(impactCameraOffset(null, width), { x: 0, y: 0 });
  }
  assert.ok(impactCameraOffset({ ...hit, nx: 0, ny: 1 }, 390).y > 3);
});

test('the loss holds for a full second after the actual headline is painted', () => {
  const clock = { progress: 0, hold: 0 };
  assert.equal(advanceLossClock(clock, 10), false);
  assert.equal(advanceLossClock(clock, 220), false);
  assert.equal(clock.progress, .5);
  assert.equal(advanceLossClock(clock, 5000), false, 'a long frame cannot skip the headline');
  assert.equal(clock.progress, 1);
  markLossHeadline(clock, 5012);
  assert.equal(advanceLossClock(clock, 5812), false);
  clock.last = undefined;
  assert.equal(advanceLossClock(clock, 25000), false, 'background time cannot consume the hold');
  assert.equal(advanceLossClock(clock, 25199), false);
  markLossHeadline(clock, 25199);
  assert.equal(advanceLossClock(clock, 25200), true);
  const reduced = { progress: 0, hold: 0 };
  markLossHeadline(reduced, 15);
  assert.equal(reduced.progress, 1);
  assert.equal(advanceLossClock(reduced, 1014), false);
  assert.equal(advanceLossClock(reduced, 1015), true);
});

test('the loss shot eases from the driving frame to a centered, desaturated close-up', () => {
  const vehicle = vehicles['city-hatchback'];
  const player = { x: 128, y: 1410, heading: -Math.PI / 2, speed: 16 };
  const drive = { player, vehicle, elapsed: 3 };
  const goal = { x: 128, y: 224, radius: 24 };
  const frame = driveShot(phone.width, phone.height, drive, goal, phone, { x: 0, y: 0 });
  const shot = progress => lossCameraShot(phone.width, phone.height, player, frame, progress);
  assert.equal(shot(0).zoom, frame.zoom);
  assert.equal(shot(0).desaturation, 0);
  assert.equal(shot(.5).desaturation, .5);
  const settled = shot(1);
  assert.equal(settled.zoom / frame.base.zoom, 1.8);
  assert.equal(settled.desaturation, 1);
  assert.ok(Math.abs((player.x - settled.view.x) * settled.zoom - phone.width / 2) < 1e-8);
  assert.ok(Math.abs((player.y - settled.view.y) * settled.zoom - phone.height / 2) < 1e-8);
  assert.ok(shot(.5).zoom > frame.zoom && shot(.5).zoom < settled.zoom);
});

test('the first stopped frame starts close without moving the camera center', () => {
  const player = { x: 128, y: 1410, heading: -Math.PI / 2 };
  const vehicle = vehicles['city-hatchback'];
  const goal = { x: 128, y: 224, radius: 24 };
  const neutralLead = { x: 0, y: 0 };
  const shot = (speed, reducedMotion = false) => driveShot(phone.width, phone.height,
    { player: { ...player, speed }, vehicle, elapsed: 0 }, goal, phone, neutralLead, reducedMotion);
  const close = shot(0);
  const cruise = shot(vehicle.speed);
  assert.equal(close.zoom / cruise.zoom, 1.24);
  assert.ok(Math.abs(shot(vehicle.speed * .5).zoom / cruise.zoom - 1.12) < 1e-9);
  assert.ok(close.safe.left > cruise.safe.left, 'the world marker uses the adjusted projected radius');
  assert.deepEqual(close.base, cruise.base, 'world and edge mode uses the unanimated frame');
  assert.deepEqual(close.reveal, cruise.reveal);
  for (const key of ['x', 'y']) {
    const extent = key === 'x' ? 'width' : 'height';
    assert.ok(Math.abs(close.view[key] + close.view[extent] / 2 - cruise.view[key] - cruise.view[extent] / 2) < 1e-9);
  }
  const reduced = shot(0, true);
  assert.deepEqual(reduced.view, cruise.view);
  assert.equal(reduced.zoom, cruise.zoom);
  assert.deepEqual(reduced.reveal, cruise.base.safe);
});

test('speed zoom responds to the selected car and a fixed step without jumping the camera center', () => {
  const target = { x: 128, y: 224, radius: 24 };
  const lead = { x: 0, y: 0 };
  const makeDrive = vehicle => ({ vehicle, elapsed: 1, player: { x: 128, y: 1410, heading: -Math.PI / 2, speed: 0 } });
  const step = drive => {
    drive.elapsed += 1 / 60;
    return advanceSpeedZoom(drive);
  };
  const frame = (drive, reduced = false, goal = target) => driveShot(phone.width, phone.height, drive, goal, phone, lead, reduced);
  const hatch = makeDrive(vehicles['city-hatchback']);
  const coupe = makeDrive(vehicles['street-coupe']);
  for (const drive of [hatch, coupe]) {
    drive.player.speed = drive.vehicle.speed * .5;
    for (let i = 0; i < 60; i += 1) step(drive);
  }
  assert.equal(frame(hatch).zoom, frame(coupe).zoom);
  assert.ok(Math.abs(frame(hatch).zoom / frame(hatch).base.zoom - 1.12) < .001);

  const prior = frame(hatch).zoom / frame(hatch).base.zoom;
  hatch.player.speed = 0;
  const first = step(hatch);
  assert.ok(first > prior && first < 1.17);
  const frozen = frame(hatch);
  assert.equal(advanceSpeedZoom(hatch), first);
  assert.deepEqual(frame(hatch), frozen);
  for (let i = 0; i < 60; i += 1) step(hatch);
  const close = frame(hatch);
  assert.equal(close.zoom / close.base.zoom, 1.24);
  assert.ok(close.safe.left > close.base.safe.left);
  assert.deepEqual(close.view, frame(hatch, false, { ...target, x: 650, radius: 42 }).view);
  assert.deepEqual(frame(hatch, true).view, close.base.view);
  for (const [key, extent] of [['x', 'width'], ['y', 'height']]) {
    assert.ok(Math.abs(close.view[key] + close.view[extent] / 2 - close.base.view[key] - close.base.view[extent] / 2) < 1e-9);
  }
  hatch.player.speed = hatch.vehicle.speed;
  assert.ok(step(hatch) > 1.17);
  for (let i = 0; i < 60; i += 1) step(hatch);
  assert.equal(frame(hatch).zoom, close.base.zoom);
  assert.equal(frame(makeDrive(hatch.vehicle)).zoom / close.base.zoom, 1.24);
});

test('a neutral launch pulls back monotonically to cruise framing in every vehicle', () => {
  for (const vehicle of Object.values(vehicles)) {
    const drive = { vehicle, elapsed: 0, player: { speed: 0 } };
    let last = advanceSpeedZoom(drive);
    assert.equal(last, 1.24);
    for (let i = 1; i <= 90; i += 1) {
      drive.elapsed = i / 60;
      drive.player.speed = Math.min(vehicle.speed, drive.elapsed * vehicle.acceleration);
      const scale = advanceSpeedZoom(drive);
      assert.ok(scale <= last && scale >= 1 && last - scale < .014, `${vehicle.name} at ${drive.elapsed}s`);
      last = scale;
    }
    assert.equal(last, 1);
  }
});

test('world markers wait for safety at the closest zoom without changing follow or moving the road target', () => {
  const size = { width: 390, height: 600, hudBottom: 100, footerTop: 528 };
  const vehicle = vehicles['city-hatchback'];
  const drive = { elapsed: 1, vehicle, player: { x: 128, y: 363.14, heading: -Math.PI / 2, speed: vehicle.speed } };
  const goal = { x: 128, y: 224, radius: 24 };
  const frame = (reduced = false) => driveShot(size.width, size.height, drive, goal, size, { x: 0, y: 0 }, reduced);
  const wide = frame();
  drive.player.speed = 0;
  for (let i = 0; i < 70; i += 1) {
    drive.elapsed += 1 / 60;
    advanceSpeedZoom(drive);
  }
  const close = frame();
  const baseY = (goal.y - close.base.view.y) * close.base.zoom;
  assert.deepEqual(close.reveal, wide.reveal);
  assert.ok(baseY >= close.base.safe.top && baseY < close.reveal.top);
  assert.ok((goal.y - close.view.y) * close.zoom < close.safe.top);
  assert.ok(baseY >= frame(true).reveal.top, 'Reduced Motion uses the ordinary 1× clearance');
  const edgeY = size.height / 2 + (close.edge.top - size.height / 2) * close.edgeScale;
  assert.ok(Math.abs(edgeY - close.safe.top) < 1e-9, 'the cue meets the nearest safe world projection');
  drive.player.y -= 24;
  const nearer = frame();
  assert.ok((goal.y - nearer.base.view.y) * nearer.base.zoom >= nearer.reveal.top);
  assert.ok((goal.y - nearer.view.y) * nearer.zoom >= nearer.safe.top);
});

test('travel lead is bounded and damped for committed slip and stays exact for gentle input', () => {
  const drive = {
    elapsed: 0,
    gripLoss: 0,
    vehicle: { speed: 116 },
    player: { heading: -.8, travelHeading: -1.15, speed: 82 },
  };
  let lead = dampedSlipLead(undefined, drive);
  const step = () => {
    drive.elapsed += 1 / 60;
    lead = dampedSlipLead(lead, drive);
    return Math.hypot(lead.x, lead.y);
  };
  assert.equal(step(), 0, 'no committed grip loss');
  drive.gripLoss = .7;
  drive.player.speed = 15;
  assert.equal(step(), 0, 'low-speed steering has no travel lead');
  drive.player.speed = 82;
  const first = step();
  for (let i = 0; i < 16; i += 1) step();
  const active = Math.hypot(lead.x, lead.y);
  assert.ok(active > first && active > 2 && active <= 4.3);
  assert.ok(lead.x < 0 && lead.y < 0, 'look partway from body heading toward actual travel');
  assert.equal(dampedSlipLead(lead, drive), lead, 'no draw advances the lead on a paused clock');
  assert.deepEqual(dampedSlipLead(lead, drive, true), { x: 0, y: 0, elapsed: drive.elapsed });
  drive.gripLoss = 0;
  const recovering = step();
  assert.ok(recovering > active * .70 && recovering < active, 'recover without a camera snap');
  for (let i = 0; i < 40; i += 1) step();
  assert.deepEqual([lead.x, lead.y], [0, 0]);
});
