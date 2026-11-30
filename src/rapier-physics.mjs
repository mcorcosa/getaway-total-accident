import { trafficPoseAt } from './traffic.mjs';
import { vehicles } from './vehicles.mjs';
import { physicsWalls, propFootprints } from './world.mjs';

export const PHYSICS_STEP = 1 / 60;

let api;
let initializing;
export function initializePhysics() {
  if (api) return Promise.resolve();
  initializing ??= (async () => {
    const { default: module } = typeof window === 'undefined'
      ? await import('@dimforge/rapier2d-compat')
      : await import('../vendor/rapier2d-compat-0.21.0.mjs');
    await module.init();
    api = module;
  })().catch(error => {
    initializing = undefined;
    throw error;
  });
  return initializing;
}

if (typeof window === 'undefined') await initializePhysics();

const units = 20;
const contactGap = .18;
const rescale = (vector, scale) => ({ x: vector.x * scale, y: vector.y * scale });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
const stopped = { x: 0, y: 0 };
// A one-way membership distinction keeps non-jumping vehicles behind the canal lip.
const playerGroups = 0x0001ffff;
const bankGroups = 0x00080004;

function bounded(vector, limit) {
  const length = Math.hypot(vector.x, vector.y);
  return length > limit ? rescale(vector, limit / length) : vector;
}

function control(body, velocity, yawRate, acceleration, angularAcceleration) {
  const now = body.linvel();
  const delta = bounded({ x: velocity.x / units - now.x, y: velocity.y / units - now.y },
    acceleration * PHYSICS_STEP / units);
  if (delta.x || delta.y) body.applyImpulse(rescale(delta, body.mass()), true);
  const maxTurn = angularAcceleration * PHYSICS_STEP;
  const turn = Math.max(-maxTurn, Math.min(maxTurn, yawRate - body.angvel()));
  if (turn) body.applyTorqueImpulse(turn * body.effectiveAngularInertia(), true);
}

function pose(body) {
  return { ...rescale(body.translation(), units), heading: wrap(body.rotation()) };
}

function motion(body) {
  return { ...rescale(body.linvel(), units), angular: body.angvel() };
}

export function createPhysics(map, playerStart, vehicle, { traffic = [], patrol, checkpoint } = {}) {
  if (!api) throw new Error('Rapier physics has not initialized.');
  const world = new api.World(stopped);
  const queue = new api.EventQueue(true);
  const names = new Map();
  const fixed = new Map();
  const props = new Map();
  const parked = new Map();
  const contacts = new Map();
  const shore = new Set((map.canals ?? []).flatMap(canal =>
    Object.values(canal.banks).flatMap(bank => bank.shore)));
  let lastPlayerDamage = checkpoint?.lastPlayerDamage ?? -1;
  let fixedContact;
  let recovery;
  let shoreStop;
  let sleepingSnapshot;
  world.timestep = PHYSICS_STEP;
  world.maxCcdSubsteps = 8;
  world.numSolverIterations = 8;
  world.integrationParameters.normalizedAllowedLinearError = .0004;
  world.integrationParameters.normalizedPredictionDistance = .065;
  world.integrationParameters.contact_natural_frequency = 90;

  const savedActors = new Map(checkpoint?.actors?.map(actor => [actor.id, actor]));
  function addActor(id, kind, start, model, weight) {
    const saved = kind === 'player' ? checkpoint?.player : savedActors.get(id);
    const initial = saved?.pose ?? start;
    const velocity = saved?.motion ?? stopped;
    const free = kind === 'parked' || kind === 'prop';
    const desc = api.RigidBodyDesc.dynamic().setTranslation(initial.x / units, initial.y / units)
      .setRotation(initial.heading).setCcdEnabled(true).setSoftCcdPrediction(.15)
      .setLinearDamping(kind === 'prop' ? 3 : free ? 1.5 : 0).setAngularDamping(free ? 3 : 0)
      .setCanSleep(free).setSleeping(saved?.sleeping ?? free)
      .setLinvel(velocity.x / units, velocity.y / units).setAngvel(velocity.angular ?? 0);
    const body = world.createRigidBody(desc);
    const collider = world.createCollider(api.ColliderDesc.cuboid(model.length / (2 * units), model.width / (2 * units))
      .setMass(weight).setFriction(kind === 'prop' ? .025 : .22).setRestitution(kind === 'prop' ? .35 : .15)
      .setActiveEvents(api.ActiveEvents.CONTACT_FORCE_EVENTS), body);
    const actor = { id, kind, vehicleId: start.vehicleId, body, collider, model, yieldUntil: saved?.yieldUntil ?? 0 };
    if (kind === 'player') collider.setCollisionGroups(playerGroups);
    names.set(collider.handle, actor);
    return actor;
  }

  let player = addActor('player', 'player', playerStart, vehicle, 1.2);
  const moving = traffic.map(loop => ({
    loop,
    actor: addActor(loop.id, 'moving', { ...trafficPoseAt(loop, 0), vehicleId: loop.vehicleId }, vehicles[loop.vehicleId], .9),
  }));
  for (const car of map.parkedCars ?? []) parked.set(car.id, addActor(car.id, 'parked', car, vehicles[car.vehicleId], 1.08));
  let police = patrol && addActor('police', 'patrol', patrol, { length: 25, width: 13 }, 1.1);
  for (const prop of map.softProps ?? []) {
    const [length, width] = propFootprints[prop.kind];
    props.set(prop.id, addActor(prop.id, 'prop', { ...prop, heading: prop.heading ?? 0 }, { length, width },
      prop.kind === 'bush' ? .009 : .014));
  }
  for (const wall of physicsWalls(map)) {
    const shape = wall.from ? api.ColliderDesc.segment(rescale(wall.from, 1 / units), rescale(wall.to, 1 / units)) :
      api.ColliderDesc.cuboid(wall.width / (2 * units), wall.height / (2 * units))
      .setTranslation((wall.x + wall.width / 2) / units, (wall.y + wall.height / 2) / units)
    const collider = world.createCollider(shape.setFriction(.06).setRestitution(0).setContactSkin(.023));
    fixed.set(collider.handle, wall);
    if (wall.prop) names.set(collider.handle, { id: wall.prop.id, kind: 'tree', collider });
  }
  for (const canal of map.canals ?? []) {
    for (const crossing of canal.crossings) {
      for (const side of ['west', 'east']) {
        const { x, y, height } = crossing[side].mouth;
        const offset = side === 'west' ? 1 : -1;
        world.createCollider(api.ColliderDesc.cuboid(1 / units, height / (2 * units))
          .setTranslation((x + offset) / units, (y + height / 2) / units)
          .setCollisionGroups(bankGroups));
      }
    }
  }

  const trafficFrame = (previous = []) => moving.map(({ actor }, index) => {
    const current = pose(actor.body);
    return { id: actor.id, vehicleId: actor.vehicleId, current, previous: previous[index] ?? current };
  });

  function view(previous) {
    return {
      player: pose(player.body), velocity: motion(player.body), patrol: police && pose(police.body),
      traffic: trafficFrame(previous),
      parked: new Map([...parked].map(([id, actor]) => [id, pose(actor.body)])),
      props: new Map([...props].map(([id, actor]) => [id, pose(actor.body)])),
    };
  }

  function contactPoint(other, direction, playerPose) {
    let point;
    const collider = world.getCollider(other);
    if (collider) world.contactPair(player.collider, collider, manifold => {
      if (!point && manifold.numSolverContacts()) point = manifold.solverContactPoint(0);
    });
    if (point) {
      const worldPoint = rescale(point, units);
      const wall = fixed.get(other);
      if (wall && !wall.from && Math.abs(direction.x) > .99) worldPoint.x = direction.x < 0 ? wall.x : wall.x + wall.width;
      if (wall && !wall.from && Math.abs(direction.y) > .99) worldPoint.y = direction.y < 0 ? wall.y : wall.y + wall.height;
      return worldPoint;
    }
    const cosine = Math.cos(playerPose.heading);
    const sine = Math.sin(playerPose.heading);
    const support = (Math.abs(cosine * direction.x + sine * direction.y) * player.model.length +
      Math.abs(-sine * direction.x + cosine * direction.y) * player.model.width) / 2;
    return { x: playerPose.x - direction.x * support, y: playerPose.y - direction.y * support };
  }

  function step({ velocity, yaw, elapsed, acceleration, flight, pursuit }) {
    const previous = moving.map(({ actor }) => pose(actor.body));
    if (!flight) {
      if (recovery) {
        // Let the tires regain drive after clearing the impact, without surging into the same corner.
        const now = pose(player.body);
        const away = { x: now.x - recovery.x, y: now.y - recovery.y };
        if (dot(away, recovery.normal) > 4 || Math.hypot(away.x, away.y) > 18) recovery = undefined;
        else velocity = bounded(velocity, 54);
      }
      if (shoreStop) {
        const now = pose(player.body);
        if (yaw || Math.hypot(now.x - shoreStop.x, now.y - shoreStop.y) > 2) shoreStop = undefined;
        else velocity = stopped;
      }
      // Ease propulsion into the wall while the steering torque pivots the car clear.
      if (fixedContact && elapsed - fixedContact.time < .14 && yaw && dot(velocity, fixedContact.normal) < 0) {
        const { x, y } = player.body.linvel();
        velocity = rescale(velocity, .10);
        yaw *= 1 + Math.max(0, 1 - Math.hypot(x, y) * units / 55);
      }
      control(player.body, velocity, yaw, acceleration, 300);
    }
    for (const { loop, actor } of moving) {
      if (elapsed < actor.yieldUntil) continue;
      const target = trafficPoseAt(loop, elapsed);
      const now = pose(actor.body);
      const desired = bounded({ x: (target.x - now.x) / PHYSICS_STEP, y: (target.y - now.y) / PHYSICS_STEP },
        loop.speed * 1.14);
      control(actor.body, desired, wrap(target.heading - now.heading) / PHYSICS_STEP, 180, 100);
    }
    if (police) {
      const heading = police.body.rotation();
      if (pursuit && elapsed >= police.yieldUntil) {
        const target = Math.atan2(pursuit.y, pursuit.x);
        control(police.body, pursuit, Math.hypot(pursuit.x, pursuit.y) > .01 ? wrap(target - heading) * 7 : 0, 420, 90);
      } else if (pursuit && Math.hypot(pursuit.x, pursuit.y) === 0) {
        control(police.body, stopped, 0, 220, 80);
      } else if (!pursuit && police.body.isMoving()) {
        control(police.body, stopped, 0, 120, 60);
      }
    }
    const incoming = new Map([...names.values()].filter(actor => actor.body).map(actor => [actor, motion(actor.body)]));
    world.step(queue);
    const result = view(previous);
    let impact;
    let touching = false;
    let fixedTouching = false;
    let trafficContact = null;
    const propContacts = [];
    queue.drainContactForceEvents(event => {
      const first = event.collider1();
      const second = event.collider2();
      const a = names.get(first);
      const b = names.get(second);
      const strength = event.totalForceMagnitude() * PHYSICS_STEP * units;
      if (strength > 12) {
        if (a?.kind === 'moving' || a?.kind === 'patrol') a.yieldUntil = Math.max(a.yieldUntil, elapsed + .22);
        if (b?.kind === 'moving' || b?.kind === 'patrol') b.yieldUntil = Math.max(b.yieldUntil, elapsed + .22);
      }
      const playerIsFirst = a === player;
      if (!playerIsFirst && b !== player) return;
      const other = playerIsFirst ? b : a;
      const otherHandle = playerIsFirst ? second : first;
      const key = other?.id ?? otherHandle;
      const last = contacts.get(key);
      contacts.set(key, elapsed);
      touching ||= other?.kind !== 'prop';
      if (other?.kind === 'moving') trafficContact = other.id;
      const relative = incoming.get(player);
      const opponent = incoming.get(other) ?? stopped;
      const closing = { x: relative.x - opponent.x, y: relative.y - opponent.y };
      const force = event.maxForceDirection();
      const direction = dot(force, closing) > 0 ? rescale(force, -1) : force;
      const closingSpeed = -dot(direction, closing);
      const wall = fixed.get(otherHandle);
      fixedTouching ||= Boolean(wall);
      if (wall && strength > .02 && closingSpeed > .01) {
        fixedContact = { normal: direction, time: elapsed };
      }
      if (!yaw && strength >= 19 && closingSpeed >= 70 && shore.has(wall)) {
        // Hold throttle at a solid canal shoulder until the driver steers off the bank.
        shoreStop = result.player;
      }
      if (other?.kind === 'prop' || other?.kind === 'tree') {
        if (strength > .01) propContacts.push({ id: other.id, kind: other.kind, dx: -direction.x, dy: -direction.y });
        if (other.kind === 'prop') return;
      }
      if (strength < 19 || closingSpeed < 70 || elapsed - lastPlayerDamage < contactGap ||
          (last !== undefined && elapsed - last < contactGap) || (impact && impact.force >= closingSpeed)) return;
      impact = { ...contactPoint(otherHandle, direction, result.player), nx: direction.x, ny: direction.y,
        vx: relative.x, vy: relative.y, force: closingSpeed, civilian: Boolean(other?.vehicleId) };
      if (wall) recovery = { ...result.player, normal: direction };
    });

    if (impact) lastPlayerDamage = elapsed;
    for (const [key, last] of contacts) if (elapsed - last >= contactGap) contacts.delete(key);
    return { ...result, touching, fixedTouching, trafficContact, impact, propContacts };
  }

  function remove(actor) {
    names.delete(actor.collider.handle);
    world.removeRigidBody(actor.body);
  }

  function takeOver(id) {
    const actor = parked.get(id);
    if (!actor) return null;
    parked.delete(id);
    remove(player);
    player = actor;
    player.kind = 'player';
    player.body.setLinearDamping(0);
    player.body.setAngularDamping(0);
    player.body.setLinvel(stopped, true);
    player.body.setAngvel(0, true);
    player.collider.setMass(1.2);
    player.collider.setCollisionGroups(playerGroups);
    contacts.clear();
    fixedContact = undefined;
    recovery = undefined;
    shoreStop = undefined;
    return pose(player.body);
  }

  function actorCheckpoint(actor) {
    return { id: actor.id, pose: pose(actor.body), motion: motion(actor.body),
      sleeping: actor.body.isSleeping(), yieldUntil: actor.yieldUntil };
  }

  return {
    view, step, takeOver,
    air(enabled) {
      player.collider.setCollisionGroups(enabled ? 0 : playerGroups);
      if (enabled) player.body.setAngvel(0, true);
    },
    retirePatrol() {
      if (police) remove(police);
      police = undefined;
    },
    snapshot() {
      if (sleepingSnapshot) return sleepingSnapshot;
      return {
        player: actorCheckpoint(player),
        actors: [...names.values()].filter(actor => actor.body && actor !== player).map(actorCheckpoint),
        lastPlayerDamage,
      };
    },
    dispose() {
      if (sleepingSnapshot) return;
      sleepingSnapshot = this.snapshot();
      queue.free();
      world.free();
    },
  };
}
