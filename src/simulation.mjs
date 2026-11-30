import { advanceCanalFlight, solvedCanalEvent } from './canal-flight.mjs';
import { createPhysics, PHYSICS_STEP } from './rapier-physics.mjs';
import { prepareTraffic } from './traffic.mjs';
import { vehicles } from './vehicles.mjs';
import { behind, bodyFits, distance, inside, onRoad, recoverBody, roadLine } from './world.mjs';

export const STEP = PHYSICS_STEP;
export const NEUTRAL_INPUT = Object.freeze({ left: false, right: false, brake: false });

const touchFullAuthorityPace = .35;
const touchTopAuthority = .80;
const steeringReductionStartPace = .40;
const steeringReductionEndPace = .67;
const maxSteeringReduction = .08;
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

export function startDrive(segment, map, vehicle, damage = vehicle.maxDamage, checkpoint) {
  const { x, y, heading } = checkpoint?.player ?? recoverBody(map, vehicle, segment.spawn);
  const { patrol: rule, objective } = segment;
  const traffic = segment.traffic?.length ? prepareTraffic(segment.traffic, map) : null;
  const awardFloor = segment.awardVehicleId &&
    map.scenery?.garages?.find(garage => inside(garage.floor, objective.destination))?.floor;
  const drive = {
    segment, map, vehicle, damage,
    player: checkpoint ? { ...checkpoint.player } : { x, y, heading, travelHeading: heading, speed: 0 },
    powertrain: vehicle.powertrain?.kind === 'combustion'
      ? { gear: 1, rpm: vehicle.powertrain.idleRpm, shiftRemaining: 0 }
      : null,
    patrol: rule?.activation ? { ...rule.activation.spawn } : rule ? { ...behind(segment.spawn, rule.startGap), heading } : null,
    patrolActive: Boolean(rule && !rule.activation),
    heat: rule && !rule.activation ? 1 : 0,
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
  const physicsCheckpoint = checkpoint && {
    ...checkpoint.physics,
    player: checkpoint.physics?.player ?? {
      pose: checkpoint.player,
      motion: { x: Math.cos(checkpoint.player.travelHeading) * checkpoint.player.speed,
        y: Math.sin(checkpoint.player.travelHeading) * checkpoint.player.speed, angular: 0 },
    },
  };
  drive.groundPhysics = createPhysics(map, drive.player, vehicle, { traffic: traffic ?? [], patrol: drive.patrol, checkpoint: physicsCheckpoint });
  const initial = drive.groundPhysics.view();
  if (checkpoint?.physics && drive.patrol && initial.patrol) drive.patrol = initial.patrol;
  if (traffic) drive.traffic = initial.traffic;
  if (initial.parked.size) drive.parkedPoses = initial.parked;
  if (initial.props.size) drive.propPoses = initial.props;
  return drive;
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

function applyPose(player, pose) {
  player.x = pose.x;
  player.y = pose.y;
  player.heading = wrappedAngle(pose.heading);
}

function driveCar(drive, input, dt) {
  const { player, vehicle } = drive;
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
  const yaw = steering * turn * authority * steeringYawGain;
  const heading = wrappedAngle(player.heading + yaw * dt);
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
  const solved = solveDrive(drive, {
    velocity: { x: vx, y: vy }, yaw, acceleration: input.brake ? 220 : Math.max(450, rate),
    pursuit: pursuitInput(drive, dt), elapsed: drive.elapsed,
  });
  if (drive.damage === 0) drive.outcome = { kind: 'failure', reason: 'wrecked' };
  leaveTireMarks(drive, from, wrappedAngle(player.heading - player.travelHeading));
  return solved;
}

function solveDrive(drive, input) {
  const solved = drive.groundPhysics.step(input);
  const { player, vehicle } = drive;
  applyPose(player, solved.player);
  const { x, y } = solved.velocity;
  const speed = Math.hypot(x, y);
  player.speed = speed < .0001 ? 0 : Math.abs(speed - vehicle.speed) < .001 ? vehicle.speed : speed;
  if (speed > .15 && x * Math.cos(player.heading) + y * Math.sin(player.heading) > 0) {
    player.travelHeading = Math.atan2(y, x);
  } else if (solved.touching || player.speed === 0) {
    player.travelHeading = player.heading;
  }
  if (drive.patrol && solved.patrol) Object.assign(drive.patrol, solved.patrol);
  if (drive.traffic) drive.traffic = solved.traffic;
  drive.trafficContact = solved.trafficContact;
  if (drive.parkedPoses) drive.parkedPoses = solved.parked;
  if (drive.propPoses) drive.propPoses = solved.props;
  drive.clearOfWall = solved.touching ? 0 : drive.clearOfWall + STEP;
  drive.contact = drive.clearOfWall < .18;
  for (const { id, dx, dy } of solved.propContacts) {
    if (!drive.propHits.has(id)) drive.propHits.set(id, { time: drive.elapsed, dx, dy, side: dx < 0 ? -1 : 1 });
  }
  if (solved.impact) {
    const { vx, vy, force, civilian } = solved.impact;
    drive.damage -= 1;
    setIncident(drive, civilian ? 'Civilian impact. Condition dropped.' : 'Hard impact. Car condition dropped.');
    showImpact(drive, solved.impact, vx, vy, force);
  }
  return solved;
}

function applyFlightEvent(drive, event) {
  drive.flight = event.flight ?? null;
  drive.flightHeight = event.height;
  if (event.kind !== 'airborne') drive.flightEvent = event.kind;
  if (event.kind === 'launch') drive.groundPhysics.air(true);
  if (event.kind === 'landed') drive.groundPhysics.air(false);
  if (event.kind === 'water') drive.outcome = { kind: 'failure', reason: 'water' };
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
  const parkedPose = car && drive.parkedPoses?.get(car.id);
  if (!parkedPose || firstTouch(from, to, { ...parkedPose, radius: objective.radius }) === null) return false;
  const newPose = drive.groundPhysics.takeOver(car.id);
  if (!newPose) return false;
  const { map } = drive;
  const parkedCars = map.parkedCars.filter(item => item !== car);
  const bodySurface = { ...map.bodySurface, obstacles: map.bodySurface.obstacles.filter(item => item !== car.footprint) };
  drive.map = { ...map, parkedCars, bodySurface };
  drive.takeover = { parkedCarId: car.id, vehicleId: car.vehicleId };
  drive.vehicle = vehicles[car.vehicleId];
  drive.damage = drive.vehicle.maxDamage;
  drive.parkedPoses.delete(car.id);
  const { x, y, heading } = newPose;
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

function pursuitInput(drive, dt) {
  const { map, patrol, player, segment } = drive;
  if (!patrol || !drive.patrolActive) return null;
  drive.nextRoute -= dt;
  if (drive.nextRoute <= 0 && !drive.flight) {
    const waypoint = pursuitWaypoint(map, patrol, player);
    drive.patrolWaypoint = waypoint && { ...waypoint };
    drive.nextRoute = .12;
  }
  const target = drive.patrolWaypoint;
  const gap = target ? distance(patrol, target) : 0;
  if (gap <= .1) return { x: 0, y: 0 };
  // When capture is possible, stop within its radius instead of pushing the player indefinitely.
  const stopGap = gap <= segment.patrol.captureRadius && roadLine(map.playerSurface ?? map, patrol, player)
    ? (25 + drive.vehicle.length) / 2 + 2 : 0;
  const fraction = Math.min(segment.patrol.speed, Math.max(0, gap - stopGap) / dt) / gap;
  const velocity = { x: (target.x - patrol.x) * fraction, y: (target.y - patrol.y) * fraction };
  const next = { x: patrol.x + velocity.x * dt, y: patrol.y + velocity.y * dt };
  return roadLine(map, patrol, next) || !onRoad(map, patrol) ? velocity : { x: 0, y: 0 };
}

function checkCapture(drive, dt) {
  const { map, patrol, player, segment } = drive;
  if (!patrol || !drive.patrolActive) return;
  const rule = segment.patrol;
  const close = !drive.flight && distance(patrol, player) <= rule.captureRadius && roadLine(map.playerSurface ?? map, patrol, player);
  drive.capture = close ? drive.capture + dt : 0;
  if (drive.capture >= rule.captureSeconds) drive.outcome = { kind: 'failure', reason: 'busted' };
}

export function stepDrive(drive, input = NEUTRAL_INPUT) {
  if (drive.outcome) return drive.outcome;
  const dt = STEP;
  drive.elapsed += dt;
  const { segment: { objective }, player } = drive;
  drive.incidentTime = Math.max(0, drive.incidentTime - dt);
  if (drive.impact) {
    drive.impact.age += dt;
    if (drive.impact.age >= drive.impact.duration) drive.impact = null;
  }
  if (drive.flight) {
    solveDrive(drive, { flight: true, pursuit: pursuitInput(drive, dt), elapsed: drive.elapsed });
    applyFlightEvent(drive, advanceCanalFlight(drive.map, drive.vehicle, drive.flight, player));
    drive.capture = 0;
    return drive.outcome;
  }
  const from = { x: player.x, y: player.y, heading: player.heading };
  const solved = driveCar(drive, input, dt);
  followEngine(drive, input.brake, dt);
  if (drive.outcome) return drive.outcome;
  if (drive.map.canals?.length && !solved.fixedTouching) {
    const event = solvedCanalEvent(drive.map, drive.vehicle, from, player);
    if (event) {
      applyFlightEvent(drive, event);
      drive.capture = 0;
      return drive.outcome;
    }
  }
  activatePatrol(drive, from, player);
  if (takeOver(drive, from, player)) {
    checkCapture(drive, dt);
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
    drive.groundPhysics.retirePatrol();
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
  checkCapture(drive, dt);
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
