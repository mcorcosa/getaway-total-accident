import { advanceCanalFlight, canalGroundEvent } from './canal-flight.mjs';
import { prepareTraffic, trafficFrame } from './traffic.mjs';
import { vehicles } from './vehicles.mjs';
import { behind, bodyFits, distance, inside, onRoad, recoverBody, roadLine, sweepBody, sweepsProp } from './world.mjs';

export const STEP = 1 / 60;
export const NEUTRAL_INPUT = Object.freeze({ left: false, right: false, brake: false });

const touchFullAuthorityPace = .35;
const touchTopAuthority = .80;
const steeringReductionStartPace = .40;
const steeringReductionEndPace = .67;
const maxSteeringReduction = .08;
const hardImpactSpeed = 70;
const impactDuration = .24;
const sparkSpread = [-.8, -.5, -.24, .1, .35, .7];
const wrappedAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

function patrolWaypoint(map, patrol, player) {
  if (roadLine(map, patrol, player)) return player;
  const costs = new Map();
  const nodesById = new Map(map.nodes.map(node => [node.id, node]));
  const remaining = new Set(map.nodes.map(node => node.id));
  for (const node of map.nodes) {
    if (roadLine(map, node, player)) costs.set(node.id, distance(node, player));
  }
  while (remaining.size) {
    let best;
    let cost = Infinity;
    for (const id of remaining) {
      if (costs.get(id) < cost) {
        best = id;
        cost = costs.get(id);
      }
    }
    if (best === undefined) break;
    remaining.delete(best);
    const node = nodesById.get(best);
    for (const id of map.neighbors.get(best)) {
      const neighbor = nodesById.get(id);
      if (!remaining.has(id) || !roadLine(map, node, neighbor)) continue;
      const nextCost = cost + distance(node, neighbor);
      if (nextCost < (costs.get(id) ?? Infinity)) costs.set(id, nextCost);
    }
  }
  let target;
  let cost = Infinity;
  for (const node of map.nodes) {
    const gap = distance(node, patrol);
    const toPlayer = costs.get(node.id) ?? Infinity;
    if (gap > .5 && toPlayer + gap < cost && roadLine(map, patrol, node)) {
      cost = toPlayer + gap;
      target = node;
    }
  }
  return target;
}

function pursuitWaypoint(map, patrol, player) {
  if (!map.playerSurface || onRoad(map, player)) return patrolWaypoint(map, patrol, player);
  const nearest = map.roads.map(road => ({
    x: Math.max(road.x, Math.min(road.x + road.width, player.x)),
    y: Math.max(road.y, Math.min(road.y + road.height, player.y)),
  })).filter(point => onRoad(map, point) && roadLine(map.playerSurface, point, player));
  nearest.sort((a, b) => distance(a, player) - distance(b, player));
  for (const point of nearest) {
    const reachable = patrolWaypoint(map, patrol, point);
    if (reachable) return reachable;
  }
}

function approach(speed, target, by) {
  return speed < target ? Math.min(target, speed + by) : Math.max(target, speed - by);
}

function forwardPull(drive, pace, target, brake, dt) {
  const { powertrain: engine, vehicle } = drive;
  if (brake) {
    if (engine) engine.shiftRemaining = 0;
    return 0;
  }
  const profile = vehicle.powertrain;
  if (!engine) {
    return profile?.kind === 'electric'
      ? vehicle.acceleration * (1 - .25 * Math.min(1, pace) ** 2)
      : vehicle.acceleration;
  }

  const upshift = profile.upshiftPace[engine.gear - 1];
  if (upshift !== undefined && !engine.shiftRemaining && pace >= upshift && drive.player.speed < target &&
      target / vehicle.speed >= upshift + profile.shiftHeadroom) {
    engine.gear += 1;
    engine.shiftRemaining = profile.shiftSeconds;
  }

  const launchBlend = engine.gear === 1 ? Math.min(1, pace / .14) : 1;
  const gearPull = 1 + (profile.gearPull[engine.gear - 1] - 1) * launchBlend;
  let engagement = 1;
  if (engine.shiftRemaining > 0) {
    const progress = 1 - engine.shiftRemaining / profile.shiftSeconds;
    engagement = .16 + .40 * progress;
    engine.shiftRemaining = engine.shiftRemaining <= dt + 1e-9 ? 0 : engine.shiftRemaining - dt;
  }
  return vehicle.acceleration * gearPull * engagement;
}

function followEngine(drive, brake, dt) {
  const { powertrain: engine, player, vehicle } = drive;
  if (!engine) return;
  const profile = vehicle.powertrain;
  const pace = player.speed / vehicle.speed;
  // Use speed after sweeping the body so contact can select a lower gear immediately.
  while (engine.gear > 1 && pace <= profile.downshiftPace[engine.gear - 2]) {
    engine.gear -= 1;
    engine.shiftRemaining = 0;
  }
  const linkedRpm = pace * profile.cruiseRpm * profile.gearRatios[engine.gear - 1];
  const clutchRpm = profile.idleRpm + (brake ? 0 : 400 * Math.min(1, pace / .10));
  const target = Math.min(profile.maxRpm, Math.max(clutchRpm, linkedRpm));
  engine.rpm = approach(engine.rpm, target, profile.rpmResponse * dt);
}

export function startDrive(segment, map, vehicle, damage = vehicle.maxDamage) {
  const { x, y, heading } = recoverBody(map, vehicle, segment.spawn);
  const { patrol: rule, objective } = segment;
  const traffic = segment.traffic?.length ? prepareTraffic(segment.traffic, map) : null;
  const awardFloor = segment.awardVehicleId &&
    map.scenery?.garages?.find(garage => inside(garage.floor, objective.destination))?.floor;
  return {
    segment, map, vehicle, damage,
    player: { x, y, heading, travelHeading: heading, speed: 0 },
    powertrain: vehicle.powertrain?.kind === 'combustion'
      ? { gear: 1, rpm: vehicle.powertrain.idleRpm, shiftRemaining: 0 }
      : null,
    patrol: rule?.activation ? { ...rule.activation.spawn } : rule ? { ...behind(segment.spawn, rule.startGap), heading } : null,
    patrolActive: Boolean(rule && !rule.activation),
    heat: rule && !rule.activation ? 1 : 0,
    ...(traffic && { trafficLoops: traffic, traffic: trafficFrame(traffic, 0), trafficContact: null }),
    ...(map.canals?.length && { flight: null, flightHeight: 0, flightEvent: null }),
    ...(objective.paintShop && { paintVisited: false }),
    ...(objective.takeover && { takeover: null }),
    ...(awardFloor && { awardSurface: { roads: [awardFloor], obstacles: [] } }),
    patrolWaypoint: null,
    nextRoute: 0,
    capture: 0,
    clearOfWall: .2,
    contact: false,
    impactTurn: 0,
    pickedUp: false,
    ...(segment.objective.pickups && { collectedPickupIds: new Set() }),
    ...(segment.objective.wrench && { wrenchUsed: false }),
    gripLoss: 0,
    skidMarks: [],
    propHits: new Map(),
    impact: null,
    elapsed: 0,
    incident: '',
    incidentTime: 0,
    outcome: null,
  };
}

function setIncident(drive, message) {
  drive.incident = message;
  drive.incidentTime = 1.15;
}

function rearTire(point, vehicle, side) {
  const rear = vehicle.length * .29;
  const track = side * vehicle.width * .34;
  const cos = Math.cos(point.heading);
  const sin = Math.sin(point.heading);
  return { x: point.x - rear * cos - track * sin, y: point.y - rear * sin + track * cos };
}

function leaveTireMarks(drive, from, slip) {
  const { map, player, vehicle, skidMarks } = drive;
  const lateralSpeed = Math.abs(Math.sin(slip)) * player.speed;
  if (lateralSpeed < 13 || player.speed < vehicle.speed * .47) return;
  const tracks = [];
  for (const side of [-1, 1]) {
    const start = rearTire(from, vehicle, side);
    const end = rearTire(player, vehicle, side);
    if (roadLine(map.playerSurface ?? map, start, end)) tracks.push({ start, end });
  }
  if (!tracks.length) return;
  skidMarks.push({ tracks, strength: Math.min(1, (lateralSpeed - 13) / 22) });
  if (skidMarks.length > 90) skidMarks.shift();
}

function showImpact(drive, { x, y, nx, ny }, vx, vy, speed) {
  const along = -vx * ny + vy * nx;
  const sparks = sparkSpread.map((spread, index) => {
    const away = speed * (.44 + .08 * (index % 3));
    const tangent = along * .3 + spread * speed * .64;
    return { vx: nx * away - ny * tangent, vy: ny * away + nx * tangent };
  });
  drive.impact = { x, y, nx, ny, force: speed, age: 0, duration: impactDuration, sparks };
}

function impactTurn(contact, pose, vehicle) {
  const { nx, ny } = contact;
  const arm = (contact.x - pose.x) * ny - (contact.y - pose.y) * nx;
  if (Math.abs(arm) <= .6) return 0;
  let blend = 1;
  if (contact.fullFace) {
    const angle = Math.abs(Math.cos(pose.heading) * ny - Math.sin(pose.heading) * nx);
    const offSquare = Math.max(0, Math.min(1, (angle - .028) / .155));
    blend = offSquare ** 2 * (3 - 2 * offSquare);
  }
  return Math.sign(arm) * (.087 + .122 * Math.min(1, Math.abs(arm) / (vehicle.width / 2))) * blend;
}

function applyPose(player, pose) {
  player.x = pose.x;
  player.y = pose.y;
  player.heading = wrappedAngle(pose.heading);
}

function brushProps(drive, from, to) {
  const { map, vehicle, propHits, elapsed } = drive;
  for (const prop of map.softProps ?? []) {
    if (propHits.has(prop.id) || !sweepsProp(vehicle, from, to, prop)) continue;
    const forwardX = Math.cos(from.heading);
    const forwardY = Math.sin(from.heading);
    const side = Math.sign((prop.y - from.y) * forwardX - (prop.x - from.x) * forwardY) || 1;
    const x = to.x - from.x;
    const y = to.y - from.y;
    const length = Math.hypot(x, y);
    const pushX = (length ? x / length : forwardX) - forwardY * side * .65;
    const pushY = (length ? y / length : forwardY) + forwardX * side * .65;
    const push = Math.hypot(pushX, pushY);
    propHits.set(prop.id, { time: elapsed, dx: pushX / push, dy: pushY / push, side });
  }
}

function hitTree(drive, { x, y, nx, ny }, speed) {
  if (speed < 10) return;
  const trunk = drive.map.treeTrunks?.find(box => x >= box.x - .006 && x <= box.x + box.width + .006 &&
    y >= box.y - .006 && y <= box.y + box.height + .006);
  if (trunk && !drive.propHits.has(trunk.prop.id)) {
    drive.propHits.set(trunk.prop.id, { time: drive.elapsed, dx: nx, dy: ny, side: nx || ny });
  }
}

// A square stop can make either initial turn grow the forward support of the
// body. Allow a small, swept inward shift to turn clear at walking speed.
function turnAtWall(map, vehicle, from, heading, allowPivot, trace) {
  if (Math.abs(wrappedAngle(heading - from.heading)) < 1e-8) return from;
  const turn = sweepBody(map, vehicle, from, { ...from, heading });
  trace(from, turn.pose);
  if (!turn.contact || !allowPivot) return turn.pose;
  const { pose, contact: { nx, ny, fullFace } } = turn;
  const arc = Math.hypot(vehicle.length, vehicle.width) / 2 * Math.abs(wrappedAngle(heading - pose.heading));
  const limit = arc + .045;
  const turnWithInset = (x, y, inset) => {
    const move = sweepBody(map, vehicle, pose, { ...pose, x: pose.x + x * inset, y: pose.y + y * inset });
    if (move.contact) return move;
    return { ...sweepBody(map, vehicle, move.pose, { ...move.pose, heading }), via: move.pose };
  };
  const finish = turn => {
    trace(pose, turn.via);
    trace(turn.via, turn.pose);
    return turn.pose;
  };
  for (const fraction of [.25, .5, 1]) {
    const inset = limit * fraction;
    const attempt = turnWithInset(nx, ny, inset);
    if (!attempt.contact) return finish(attempt);
    if (nx * attempt.contact.nx + ny * attempt.contact.ny === 0) {
      const corner = turnWithInset(nx + attempt.contact.nx, ny + attempt.contact.ny, inset);
      if (!corner.contact) return finish(corner);
    }
    if (!fullFace) {
      // The ranked edge of a convex corner can face away from the actual gap.
      // Try the other small offsets only if both the shift and the turn sweep clear.
      for (const normal of [1, 0, -1]) {
        for (const side of [-1, 1]) {
          const corner = turnWithInset(nx * normal - ny * side, ny * normal + nx * side, inset);
          if (!corner.contact) return finish(corner);
        }
      }
    }
  }
  return pose;
}

function driveCar(drive, input, dt) {
  const { player, vehicle, map } = drive;
  const from = { x: player.x, y: player.y, heading: player.heading };
  const steering = Number.isFinite(input.steering)
    ? Math.max(-1, Math.min(1, input.steering))
    : Number(Boolean(input.right)) - Number(Boolean(input.left));
  const pace = player.speed / vehicle.speed;
  const turn = vehicle.turn * (.35 + .65 * Math.min(1, pace * 2)) * (1 - .25 * pace);
  const authority = input.touchSteering && player.speed > 0
    ? 1 - (1 - touchTopAuthority) * Math.max(0, (Math.min(1, pace) - touchFullAuthorityPace) / (1 - touchFullAuthorityPace))
    : 1;
  const reductionProgress = Math.max(0, Math.min(1,
    (pace - steeringReductionStartPace) / (steeringReductionEndPace - steeringReductionStartPace)));
  const steeringYawGain = 1 - maxSteeringReduction * reductionProgress ** 2 * (3 - 2 * reductionProgress);
  const steeringSpeed = 1 - (1 - .67) * Math.abs(steering);
  const target = input.brake ? 0 : vehicle.speed * steeringSpeed;
  const pull = forwardPull(drive, pace, target, input.brake, dt);
  const rate = input.brake ? 220 : player.speed > target ? vehicle.acceleration : pull;
  player.speed = approach(player.speed, target, rate * dt);
  const deflection = drive.impactTurn * (1 - Math.exp(-16 * dt));
  drive.impactTurn -= deflection;
  if (Math.abs(drive.impactTurn) < .001) drive.impactTurn = 0;
  const heading = wrappedAngle(player.heading + steering * turn * authority * steeringYawGain * dt + deflection);
  const slip = wrappedAngle(heading - player.travelHeading);
  // Large steering inputs at pace briefly trade tire grip for momentum along the old path.
  const steeringLoad = Math.max(0, (Math.abs(steering) - .56) / .44);
  const speedLoad = Math.max(0, Math.min(1, (pace - .50) / .29));
  const load = slip * steering > 0 ? steeringLoad * speedLoad : 0;
  drive.gripLoss = approach(drive.gripLoss, load, dt * (load > drive.gripLoss ? 7 : 5.5));
  const grip = vehicle.grip * (1 - .45 * pace) * (1 - .66 * drive.gripLoss);
  player.travelHeading = wrappedAngle(player.travelHeading +
    slip * Math.min(1, dt * grip));
  const vx = Math.cos(player.travelHeading) * player.speed;
  const vy = Math.sin(player.travelHeading) * player.speed;
  const next = { x: player.x + vx * dt, y: player.y + vy * dt, heading };
  const ground = sweepBody(map, vehicle, from, next);
  const moving = drive.traffic && sweepTraffic(vehicle, from, next, drive.traffic, dt);
  const sweep = moving && moving.time < ground.time ? moving : ground;
  const canal = map.canals?.length && canalGroundEvent(map, vehicle, from, next, ground, player);
  if (canal && (!moving || canal.time < moving.time)) {
    brushProps(drive, from, canal.pose);
    applyFlightEvent(drive, canal);
    return;
  }
  brushProps(drive, from, sweep.pose);
  if (!sweep.contact) {
    applyPose(player, sweep.pose);
    if (!drive.contact || (bodyFits(map, vehicle, player, .65) && !touchesTraffic(vehicle, player, drive.traffic, .65))) {
      drive.clearOfWall += dt;
    }
    else drive.clearOfWall = 0;
    if (drive.clearOfWall >= .18) drive.contact = false;
    leaveTireMarks(drive, from, wrappedAngle(player.heading - player.travelHeading));
    return;
  }
  const { nx, ny } = sweep.contact;
  if (sweep.actor) drive.trafficContact = sweep.actor;
  const relativeX = vx - (sweep.actorVX ?? 0);
  const relativeY = vy - (sweep.actorVY ?? 0);
  const normal = Math.max(0, -(relativeX * nx + relativeY * ny));
  hitTree(drive, sweep.contact, normal);
  const hard = normal >= hardImpactSpeed;
  if (!drive.contact && hard) {
    drive.damage -= 1;
    drive.contact = true;
    setIncident(drive, 'Hard impact. Car condition dropped.');
    showImpact(drive, sweep.contact, vx, vy, normal);
    drive.impactTurn = impactTurn(sweep.contact, sweep.pose, vehicle);
  }
  drive.clearOfWall = 0;
  const tx = relativeX + normal * nx;
  const ty = relativeY + normal * ny;
  const retention = hard ? .54 : normal ? .965 : 1;
  const remaining = (1 - sweep.time) * dt * retention;
  // Clear the requested turn before spending the remaining motion along the wall.
  // Tangential speed can be high even when the curb has blocked the steering.
  const steeringAtContact = steering !== 0 && !hard && !sweep.actor;
  const trace = (start, end) => brushProps(drive, start, end);
  const fromWall = steeringAtContact ? turnAtWall(map, vehicle, sweep.pose, heading, true, trace) : sweep.pose;
  const slideTarget = {
    ...fromWall,
    x: fromWall.x + tx * remaining + (sweep.actorVX ?? 0) * (1 - sweep.time) * dt,
    y: fromWall.y + ty * remaining + (sweep.actorVY ?? 0) * (1 - sweep.time) * dt,
  };
  const slideGround = sweepBody(map, vehicle, fromWall, slideTarget);
  const slideMoving = drive.traffic && sweepTraffic(vehicle, fromWall, slideTarget, drive.traffic, dt, sweep.time, sweep.actor);
  const slide = slideMoving && slideMoving.time < slideGround.time ? slideMoving : slideGround;
  if (slide.actor) drive.trafficContact = slide.actor;
  trace(fromWall, slide.pose);
  player.speed = slide.contact ? 0 : Math.hypot(tx, ty) * retention;
  const pose = steeringAtContact || sweep.actor || slideMoving === slide ? slide.pose :
    turnAtWall(map, vehicle, slide.pose, heading, player.speed < 24, trace);
  applyPose(player, pose);
  if (player.speed > 6) player.travelHeading = Math.atan2(ty, tx);
  drive.gripLoss = 0;
  if (drive.damage === 0) drive.outcome = { kind: 'failure', reason: 'wrecked' };
}

const actorSurfaces = new WeakMap();

function actorSurface(vehicle) {
  if (!actorSurfaces.has(vehicle)) {
    actorSurfaces.set(vehicle, {
      roads: [{ x: -1e6, y: -1e6, width: 2e6, height: 2e6 }],
      obstacles: [{ x: -vehicle.length / 2, y: -vehicle.width / 2, width: vehicle.length, height: vehicle.width }],
    });
  }
  return actorSurfaces.get(vehicle);
}

function localPose(pose, origin) {
  const dx = pose.x - origin.x;
  const dy = pose.y - origin.y;
  const cos = Math.cos(origin.heading);
  const sin = Math.sin(origin.heading);
  return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos, heading: pose.heading - origin.heading };
}

function betweenPoses(from, to, fraction) {
  return {
    x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction,
    heading: from.heading + wrappedAngle(to.heading - from.heading) * fraction,
  };
}

function touchesTraffic(vehicle, pose, actors, clearance) {
  return actors?.some(({ vehicleId, current }) => {
    const other = vehicles[vehicleId];
    return distance(pose, current) <= (Math.hypot(vehicle.length, vehicle.width) + Math.hypot(other.length, other.width)) / 2 + 2 &&
      !bodyFits(actorSurface(other), vehicle, localPose(pose, current), clearance);
  });
}

function sweepTraffic(vehicle, from, to, actors, dt, start = 0, exclude) {
  let earliest;
  for (const actor of actors) {
    if (actor.id === exclude) continue;
    const { previous, current } = actor;
    const other = vehicles[actor.vehicleId];
    const actorFrom = start ? betweenPoses(previous, current, start) : previous;
    const reach = (Math.hypot(vehicle.length, vehicle.width) + Math.hypot(other.length, other.width)) / 2;
    if (distance(from, actorFrom) > reach + distance(from, to) + distance(actorFrom, current) + .02) continue;
    const hit = sweepBody(actorSurface(other), vehicle, localPose(from, actorFrom), localPose(to, current));
    if (!hit.contact || (earliest && hit.time >= earliest.time)) continue;
    const origin = betweenPoses(actorFrom, current, hit.time);
    const cos = Math.cos(origin.heading);
    const sin = Math.sin(origin.heading);
    const { x, y, nx, ny, fullFace } = hit.contact;
    earliest = {
      time: hit.time, pose: betweenPoses(from, to, hit.time), actor: actor.id,
      actorVX: (current.x - previous.x) / dt, actorVY: (current.y - previous.y) / dt,
      contact: { x: origin.x + x * cos - y * sin, y: origin.y + x * sin + y * cos,
        nx: nx * cos - ny * sin, ny: nx * sin + ny * cos, fullFace },
    };
  }
  return earliest;
}

function applyFlightEvent(drive, event) {
  applyPose(drive.player, event.pose);
  drive.flight = event.flight ?? null;
  drive.flightHeight = event.height;
  if (event.kind !== 'airborne') drive.flightEvent = event.kind;
  if (event.kind === 'water') {
    drive.outcome = { kind: 'failure', reason: 'water' };
    return;
  }
  if (event.kind !== 'launch') {
    drive.player.speed = event.speed;
    drive.player.travelHeading = event.travelHeading;
  }
}

function activatePatrol(drive, from, to) {
  const pass = drive.segment.patrol?.activation;
  if (!pass || drive.patrolActive || !drive.patrol) return;
  const start = (from[pass.axis] - pass.coordinate) * pass.direction;
  const end = (to[pass.axis] - pass.coordinate) * pass.direction;
  if (start > 0 || end <= 0) return;
  const side = pass.axis === 'x' ? 'y' : 'x';
  const across = from[side] + (to[side] - from[side]) * (-start / (end - start));
  if (across < pass.span[0] || across > pass.span[1]) return;
  drive.patrolActive = true;
  drive.heat = 1;
}

function takeOver(drive, from, to) {
  const objective = drive.segment.objective.takeover;
  if (!objective || drive.takeover) return false;
  const car = drive.map.parkedCars?.find(item => item.id === objective.parkedCarId);
  if (!car || firstTouch(from, to, { ...car, radius: objective.radius }) === null) return false;
  const { map } = drive;
  const parkedCars = map.parkedCars.filter(item => item !== car);
  const bodySurface = { ...map.bodySurface, obstacles: map.bodySurface.obstacles.filter(item => item !== car.footprint) };
  drive.map = { ...map, parkedCars, bodySurface };
  drive.takeover = { parkedCarId: car.id, vehicleId: car.vehicleId };
  drive.vehicle = vehicles[car.vehicleId];
  drive.damage = drive.vehicle.maxDamage;
  const { x, y, heading } = car;
  drive.player = { x, y, heading, travelHeading: heading, speed: 0 };
  drive.powertrain = drive.vehicle.powertrain?.kind === 'combustion'
    ? { gear: 1, rpm: drive.vehicle.powertrain.idleRpm, shiftRemaining: 0 } : null;
  drive.contact = false;
  drive.clearOfWall = .2;
  drive.gripLoss = 0;
  drive.impactTurn = 0;
  drive.impact = null;
  drive.skidMarks = [];
  setIncident(drive, 'Street Sedan taken.');
  return true;
}

function updatePatrol(drive, dt) {
  const { map, patrol, player, segment } = drive;
  if (!patrol || !drive.patrolActive) return;
  const rule = segment.patrol;
  drive.nextRoute -= dt;
  if (drive.nextRoute <= 0 && !drive.flight) {
    drive.patrolWaypoint = pursuitWaypoint(map, patrol, player);
    drive.nextRoute = .12;
  }
  const target = drive.patrolWaypoint;
  if (target) {
    const gap = distance(patrol, target);
    if (gap > .1) {
      const fraction = Math.min(1, rule.speed * dt / gap);
      const next = { x: patrol.x + (target.x - patrol.x) * fraction, y: patrol.y + (target.y - patrol.y) * fraction };
      if (roadLine(map, patrol, next)) {
        patrol.heading = Math.atan2(target.y - patrol.y, target.x - patrol.x);
        Object.assign(patrol, next);
      }
    }
  }
  const close = !drive.flight && distance(patrol, player) <= rule.captureRadius && roadLine(map.playerSurface ?? map, patrol, player);
  drive.capture = close ? drive.capture + dt : 0;
  if (drive.capture >= rule.captureSeconds) drive.outcome = { kind: 'failure', reason: 'busted' };
}

export function stepDrive(drive, input = NEUTRAL_INPUT, dt = STEP) {
  if (drive.outcome) return drive.outcome;
  const previousElapsed = drive.elapsed;
  drive.elapsed += dt;
  if (drive.trafficLoops) {
    drive.traffic = trafficFrame(drive.trafficLoops, drive.elapsed, previousElapsed);
    drive.trafficContact = null;
  }
  const { segment: { objective }, player } = drive;
  drive.incidentTime = Math.max(0, drive.incidentTime - dt);
  if (drive.impact) {
    drive.impact.age += dt;
    if (drive.impact.age >= drive.impact.duration) drive.impact = null;
  }
  if (drive.flight) {
    applyFlightEvent(drive, advanceCanalFlight(drive.map, drive.vehicle, drive.flight));
    if (!drive.outcome) updatePatrol(drive, dt);
    return drive.outcome;
  }
  const from = { x: player.x, y: player.y };
  driveCar(drive, input, dt);
  followEngine(drive, input.brake, dt);
  if (drive.outcome) return drive.outcome;
  activatePatrol(drive, from, player);
  if (drive.flight || takeOver(drive, from, player)) {
    updatePatrol(drive, dt);
    return drive.outcome;
  }
  let pickupAt = 0;
  if (!drive.pickedUp && objective.pickups) {
    const collected = drive.collectedPickupIds;
    for (const pickup of objective.pickups) {
      if (collected.has(pickup.id)) continue;
      const touched = firstTouch(from, player, pickup);
      if (touched === null) continue;
      collected.add(pickup.id);
      pickupAt = Math.max(pickupAt, touched);
      setIncident(drive, 'Package collected.');
    }
    drive.pickedUp = collected.size === objective.pickups.length;
  } else if (!drive.pickedUp && objective.pickup) {
    pickupAt = firstTouch(from, player, objective.pickup);
    if (pickupAt !== null) {
      drive.pickedUp = true;
      setIncident(drive, 'Package collected.');
    }
  }
  const { destination, wrench } = objective;
  let finishAt = null;
  if (objective.paintShop && !drive.paintVisited && drive.patrolActive &&
      firstTouch(from, player, objective.paintShop) !== null) {
    drive.paintVisited = true;
    drive.patrol = null;
    drive.patrolWaypoint = null;
    drive.patrolActive = false;
    drive.capture = 0;
    drive.heat = 0;
    setIncident(drive, 'Heat lost.');
  }
  if (((!objective.pickup && !objective.pickups) || drive.pickedUp) &&
      (!objective.paintShop || drive.paintVisited) && (!objective.takeover || drive.takeover) &&
      (!drive.segment.awardVehicleId || drive.awardSurface && bodyFits(drive.awardSurface, drive.vehicle, player))) {
    const afterPickup = {
      x: from.x + (player.x - from.x) * pickupAt,
      y: from.y + (player.y - from.y) * pickupAt,
    };
    const touched = firstTouch(afterPickup, player, destination);
    if (touched !== null) finishAt = pickupAt + (1 - pickupAt) * touched;
  }
  if (wrench && !drive.wrenchUsed && drive.damage < drive.vehicle.maxDamage) {
    const touched = firstTouch(from, player, wrench);
    if (touched !== null && (finishAt === null || touched <= finishAt)) {
      drive.damage += 1;
      drive.wrenchUsed = true;
      setIncident(drive, 'Condition restored.');
    }
  }
  if (finishAt !== null) {
    drive.outcome = { kind: 'success' };
    return drive.outcome;
  }
  updatePatrol(drive, dt);
  return drive.outcome;
}

function firstTouch(from, to, target) {
  const x = from.x - target.x;
  const y = from.y - target.y;
  const outside = x * x + y * y - target.radius ** 2;
  if (outside <= 0) return 0;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const travel = dx * dx + dy * dy;
  const toward = x * dx + y * dy;
  const discriminant = toward * toward - travel * outside;
  if (!travel || toward >= 0 || discriminant < 0) return null;
  const time = (-toward - Math.sqrt(discriminant)) / travel;
  return time <= 1 ? time : null;
}
