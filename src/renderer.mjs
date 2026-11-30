const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const markerGlowRadius = 23;
export const markerRingWidth = 1.35;

const stillCamera = Object.freeze({ x: 0, y: 0 });
const speedZoomByDrive = new WeakMap();
const presentationByDrive = new WeakMap();
const stoppedScale = 1.24;
const smoothstep = value => {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
};

export function advanceSpeedZoom(drive) {
  const { elapsed, player, vehicle } = drive;
  const previous = speedZoomByDrive.get(drive);
  if (previous && elapsed <= previous.elapsed) return previous.scale;
  const slow = 1 - smoothstep(player.speed / vehicle.speed);
  const target = 1 + (stoppedScale - 1) * slow;
  if (!previous) {
    speedZoomByDrive.set(drive, { scale: target, elapsed });
    return target;
  }
  const move = 1 - Math.exp(-8 * (elapsed - previous.elapsed));
  const next = previous.scale + (target - previous.scale) * move;
  const settled = (target === 1 || target === stoppedScale) && Math.abs(next - target) < .0001;
  const scale = settled ? target : next;
  speedZoomByDrive.set(drive, { scale, elapsed });
  return scale;
}

export function dampedSlipLead(previous, drive, reducedMotion = false) {
  const { elapsed, vehicle, player, gripLoss } = drive;
  if (reducedMotion || !previous) return { ...stillCamera, elapsed };
  if (elapsed <= previous.elapsed) return previous;
  const pace = player.speed / vehicle.speed;
  const x = Math.cos(player.travelHeading) - Math.cos(player.heading);
  const y = Math.sin(player.travelHeading) - Math.sin(player.heading);
  const slip = Math.hypot(x, y);
  const weight = smoothstep((pace - .49) / .20) * smoothstep((gripLoss - .08) / .42);
  const reach = Math.min(4.3, Math.max(0, slip - .13) * 24 * weight);
  const move = 1 - Math.exp(-14 * (elapsed - previous.elapsed));
  const next = {
    x: previous.x + (x * reach / (slip || 1) - previous.x) * move,
    y: previous.y + (y * reach / (slip || 1) - previous.y) * move,
    elapsed,
  };
  return reach === 0 && Math.hypot(next.x, next.y) < .008 ? { ...stillCamera, elapsed } : next;
}

export function advanceDrivePresentation(drive) {
  const record = presentationByDrive.get(drive);
  if (record?.current.elapsed === drive.elapsed) return;
  const vehicleChanged = record && record.vehicle !== drive.vehicle;
  const current = {
    elapsed: drive.elapsed, player: { ...drive.player }, patrol: drive.patrol && { ...drive.patrol },
    zoom: advanceSpeedZoom(drive), lead: dampedSlipLead(vehicleChanged ? undefined : record?.current.lead, drive),
    ...(drive.traffic && { traffic: drive.traffic }),
    ...(drive.parkedPoses && { parked: drive.parkedPoses }),
    ...(drive.propPoses && { props: drive.propPoses }),
    ...(drive.flightHeight !== undefined && { flightHeight: drive.flightHeight }),
  };
  // A wall sweep can contain several contact segments. Use the legal end pose
  // directly on that tick so the rendered body stays aligned with the hit.
  const previous = vehicleChanged ? current : record?.current ?? current;
  presentationByDrive.set(drive, { previous, current, fraction: 0, vehicle: drive.vehicle });
}

export function setDrivePresentationFraction(drive, fraction) {
  const frame = presentationByDrive.get(drive);
  if (frame) frame.fraction = Math.max(frame.fraction, clamp(fraction, 0, 1));
}

function mix(from, to, fraction) {
  return from + (to - from) * fraction;
}

function mixAngle(from, to, fraction) {
  const delta = to - from;
  return from + Math.atan2(Math.sin(delta), Math.cos(delta)) * fraction;
}

export function drivePresentation(drive) {
  const frame = presentationByDrive.get(drive);
  if (!frame) return undefined;
  const { previous, current, fraction } = frame;
  if (previous === current || drive.outcome || fraction === 1) return current;
  if (fraction === 0) return previous;
  const blend = (from, to) => mix(from, to, fraction);
  const blendPose = (from, to) => ({
    x: blend(from.x, to.x), y: blend(from.y, to.y), heading: mixAngle(from.heading, to.heading, fraction),
  });
  const blendActors = (from, to) => new Map([...to].map(([id, point]) =>
    [id, from?.has(id) ? blendPose(from.get(id), point) : point]));
  return {
    player: {
      ...blendPose(previous.player, current.player), speed: blend(previous.player.speed, current.player.speed),
      travelHeading: mixAngle(previous.player.travelHeading, current.player.travelHeading, fraction),
    },
    patrol: current.patrol && previous.patrol ? blendPose(previous.patrol, current.patrol) : current.patrol,
    ...(current.traffic && { traffic: current.traffic.map(actor => ({
      ...actor, current: blendPose(actor.previous, actor.current),
    })) }),
    ...(current.parked && { parked: blendActors(previous.parked, current.parked) }),
    ...(current.props && { props: blendActors(previous.props, current.props) }),
    ...(current.flightHeight !== undefined && { flightHeight: blend(previous.flightHeight, current.flightHeight) }),
    zoom: blend(previous.zoom, current.zoom),
    lead: { x: blend(previous.lead.x, current.lead.x), y: blend(previous.lead.y, current.lead.y) },
  };
}

export function impactCameraOffset(impact, width, reducedMotion = false) {
  const duration = .22;
  if (!impact || reducedMotion || impact.age >= duration) return stillCamera;
  const { nx, ny, force, age } = impact;
  const intensity = clamp((force - 70) / 60, 0, 1);
  const reach = width < 500 ? 4.8 : 6.7;
  const falloff = (1 - age / duration) ** 2;
  const amplitude = reach * (.78 + .22 * intensity) * falloff;
  const along = amplitude * Math.cos(54 * age);
  const across = amplitude * .2 * Math.sin(54 * age);
  return { x: nx * along - ny * across, y: ny * along + nx * across };
}

export function driveFrame(width, height, player, goal, { hudBottom, footerTop }) {
  const zoom = Math.max(1.2, Math.min(2.25, Math.min(width * 1.6, height) / 365));
  const side = Math.min(28, width * .16);
  const car = {
    left: side,
    right: width - side,
    top: Math.min(hudBottom + 24, height * .44),
    bottom: Math.max(footerTop - 24, height * .56),
  };
  const lead = 39 * zoom;
  const x = clamp(width / 2 - Math.cos(player.heading) * lead, car.left, car.right);
  const y = clamp((car.top + car.bottom) / 2 - Math.sin(player.heading) * lead, car.top, car.bottom);
  const view = { x: player.x - x / zoom, y: player.y - y / zoom, width: width / zoom, height: height / zoom };

  const safe = markerArea(width, zoom, goal, { hudBottom, footerTop });
  const edge = safe.left < safe.right && safe.top < safe.bottom ? safe : car;
  return { zoom, safe, edge, view };
}

function markerArea(width, zoom, goal, { hudBottom, footerTop }) {
  const radius = Math.max(markerGlowRadius, goal.radius + markerRingWidth / 2);
  const padding = radius * zoom + 4;
  return { left: padding, right: width - padding, top: hudBottom + padding, bottom: footerTop - padding };
}

function revealBounds(width, height, base, goal, overlays, reducedMotion) {
  if (reducedMotion) return base.safe;
  const closest = markerArea(width, base.zoom * stoppedScale, goal, overlays);
  const unzoom = (edge, middle) => middle + (edge - middle) / stoppedScale;
  return {
    left: Math.max(base.safe.left, unzoom(closest.left, width / 2)),
    right: Math.min(base.safe.right, unzoom(closest.right, width / 2)),
    top: Math.max(base.safe.top, unzoom(closest.top, height / 2)),
    bottom: Math.min(base.safe.bottom, unzoom(closest.bottom, height / 2)),
  };
}

export function driveShot(width, height, drive, goal, overlays, lead, reducedMotion = false, presentation) {
  const base = driveFrame(width, height, presentation?.player ?? drive.player, goal, overlays);
  const zoom = base.zoom * (reducedMotion ? 1 : presentation?.zoom ?? advanceSpeedZoom(drive));
  const view = zoom === base.zoom && lead.x === 0 && lead.y === 0 ? base.view : {
    x: base.view.x + (base.view.width - width / zoom) / 2 + lead.x,
    y: base.view.y + (base.view.height - height / zoom) / 2 + lead.y,
    width: width / zoom,
    height: height / zoom,
  };
  const safe = zoom === base.zoom ? base.safe : markerArea(width, zoom, goal, overlays);
  const reveal = revealBounds(width, height, base, goal, overlays, reducedMotion);
  const hasRevealArea = reveal.left < reveal.right && reveal.top < reveal.bottom;
  const edge = hasRevealArea ? reveal : base.edge;
  const edgeScale = hasRevealArea ? zoom / base.zoom : 1;
  return { base, zoom, safe, view, reveal, edge, edgeScale };
}

export function advanceLossClock(clock, now) {
  if (clock.last !== undefined && now >= clock.last) {
    const delta = now - clock.last;
    if (clock.headlineShown) clock.hold += delta;
    else clock.progress = Math.min(1, clock.progress + delta / 420);
  }
  clock.last = Math.max(clock.last ?? now, now);
  return clock.hold >= 1000;
}

export function markLossHeadline(clock, now) {
  if (clock.headlineShown) return;
  clock.headlineShown = true;
  clock.progress = 1;
  clock.last = now;
}

export function lossCameraShot(width, height, player, shot, progress) {
  const blend = smoothstep(progress);
  const mix = (from, to) => from + (to - from) * blend;
  const zoom = mix(shot.zoom, shot.base.zoom * 1.8);
  const x = mix((player.x - shot.view.x) * shot.zoom, width / 2);
  const y = mix((player.y - shot.view.y) * shot.zoom, height / 2);
  const view = { x: player.x - x / zoom, y: player.y - y / zoom, width: width / zoom, height: height / zoom };
  return { zoom, view, desaturation: blend };
}
