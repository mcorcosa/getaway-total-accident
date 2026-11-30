import { bodyFits, canalContact } from './world.mjs';

export const CANAL_FLIGHT_TICKS = 87;
const minimumSpeed = 96;
const headingLimit = Math.PI / 18;
const stepSeconds = 1 / 60;
const geometryTolerance = 1e-9;
const angularDelta = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

function takeoff(canal, crossing, side, from, to, motion) {
  const { takeoffX } = crossing[side];
  const direction = side === 'west' ? 1 : -1;
  const dx = to.x - from.x;
  if (direction * dx <= 0 || direction * (from.x - takeoffX) > 0 ||
      direction * (to.x - takeoffX) < 0) return null;

  const time = (takeoffX - from.x) / dx;
  const pose = {
    x: takeoffX,
    y: from.y + (to.y - from.y) * time,
    heading: angularDelta(from.heading + angularDelta(to.heading - from.heading) * time),
  };
  const forward = side === 'west' ? 0 : Math.PI;
  if (!Number.isFinite(pose.heading) || Math.abs(pose.y - crossing.y) > crossing.approachHalfWidth + geometryTolerance ||
      Math.abs(angularDelta(pose.heading - forward)) > headingLimit + geometryTolerance ||
      Math.abs(angularDelta(motion.travelHeading - forward)) > headingLimit + geometryTolerance) return null;

  const { speed, travelHeading } = motion;
  const flight = {
    canalId: canal.id, crossingId: crossing.id, side, tick: 0, origin: pose,
    landing: crossing[side].landing, speed, travelHeading,
    vx: Math.cos(travelHeading) * speed, vy: Math.sin(travelHeading) * speed,
  };
  return { kind: 'launch', time, pose, height: 0, flight };
}

// Use the intended movement and its existing oriented sweep before applying either result.
export function canalGroundEvent(map, vehicle, from, to, sweep, motion) {
  if (!map.canals?.length) return null;
  const contact = canalContact(map, sweep.contact);
  // A solid is never bypassed by the jump handoff. Only a matching open mouth can yield to takeoff.
  if (sweep.contact && contact?.kind !== 'mouth') return null;

  let launch = null;
  if (Number.isFinite(motion.speed) && motion.speed >= minimumSpeed && Number.isFinite(motion.travelHeading)) {
    for (const canal of map.canals) {
      for (const crossing of canal.crossings) {
        for (const side of ['west', 'east']) {
          if (contact && (contact.canal !== canal || contact.crossing !== crossing || contact.side !== side)) continue;
          const candidate = takeoff(canal, crossing, side, from, to, motion);
          if (!candidate || (launch && candidate.time >= launch.time) ||
              (sweep.contact && candidate.time >= sweep.time) || !bodyFits(map, vehicle, candidate.pose)) continue;
          launch = candidate;
        }
      }
    }
  }
  if (launch || !contact) return launch;
  return { kind: 'water', reason: 'water', source: 'mouth', time: sweep.time, pose: sweep.pose,
    canalId: contact.canal.id, crossingId: contact.crossing.id, side: contact.side };
}

// A solid prevents Rapier reaching this plane; open mouths deliberately have no ground collider.
export function solvedCanalEvent(map, vehicle, from, player) {
  const launch = canalGroundEvent(map, vehicle, from, player, { pose: player, time: 1 }, player);
  if (launch) return launch;
  const cos = Math.abs(Math.cos(player.heading));
  const sin = Math.abs(Math.sin(player.heading));
  const halfX = (cos * vehicle.length + sin * vehicle.width) / 2;
  const halfY = (sin * vehicle.length + cos * vehicle.width) / 2;
  for (const canal of map.canals ?? []) {
    const { x, width } = canal.water;
    const side = player.x < x + width / 2 ? 'west' : 'east';
    const nose = side === 'west' ? player.x + halfX - x : x + width - (player.x - halfX);
    if (nose <= .08 || !canal.crossings.some(crossing => {
      const mouth = crossing[side].mouth;
      return player.y - halfY >= mouth.y && player.y + halfY <= mouth.y + mouth.height;
    })) continue;
    return { kind: 'water', reason: 'water', source: 'mouth', pose: player, height: 0 };
  }
  return null;
}

// A live attempt supplies the horizontal pose solved by Rapier. Preflight may sample analytically.
export function advanceCanalFlight(map, vehicle, flight, solvedPose) {
  const tick = flight.tick + 1;
  const seconds = tick * stepSeconds;
  const { origin, vx, vy, speed, travelHeading } = flight;
  const pose = solvedPose ?? { x: origin.x + vx * seconds, y: origin.y + vy * seconds, heading: origin.heading };
  if (tick < CANAL_FLIGHT_TICKS) {
    const progress = tick / CANAL_FLIGHT_TICKS;
    return { kind: 'airborne', pose, speed, travelHeading, height: 64 * progress * (1 - progress),
      flight: { ...flight, tick } };
  }

  const landingSurface = { roads: [flight.landing], obstacles: [] };
  if (!bodyFits(landingSurface, vehicle, pose) || !bodyFits(map, vehicle, pose)) {
    return { kind: 'water', reason: 'water', source: 'landing', pose, height: 0, flight: null,
      canalId: flight.canalId, crossingId: flight.crossingId, side: flight.side };
  }
  return { kind: 'landed', pose, speed, travelHeading, height: 0, flight: null,
    canalId: flight.canalId, crossingId: flight.crossingId, side: flight.side };
}
