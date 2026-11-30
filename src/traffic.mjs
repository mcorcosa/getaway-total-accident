import { vehicles } from './vehicles.mjs';
import { bodyFits, roadLine, sweepBody } from './world.mjs';

const empty = Object.freeze([]);
const roadClearance = .025;
const angleStep = Math.PI / 36;
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

function check(condition, path, message) {
  if (!condition) throw new Error(`${path}: ${message}`);
}

function line(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  return { from, dx, dy, length, heading: Math.atan2(dy, dx) };
}

function corner(at, incoming, outgoing, vehicle, path) {
  const turn = wrap(outgoing.heading - incoming.heading);
  const angle = Math.abs(turn);
  check(angle < Math.PI - 1e-8, path, 'use a bend with room to turn instead of reversing along the same edge');
  if (angle < 1e-8) return { entry: at, exit: at, arc: null };

  const tangent = Math.tan(angle / 2);
  const trim = Math.min(vehicle.width / 2 * tangent, incoming.length / 4, outgoing.length / 4);
  const radius = trim / tangent;
  const entry = { x: at.x - incoming.dx / incoming.length * trim, y: at.y - incoming.dy / incoming.length * trim };
  const exit = { x: at.x + outgoing.dx / outgoing.length * trim, y: at.y + outgoing.dy / outgoing.length * trim };
  const heading = incoming.heading;
  const radial = heading - Math.sign(turn) * Math.PI / 2;
  const center = { x: entry.x - Math.cos(radial) * radius, y: entry.y - Math.sin(radial) * radius };
  return { entry, exit, arc: { center, radius, turn, radial, heading, length: radius * angle } };
}

function pointAt(part, fraction) {
  if (!part.center) {
    return { x: part.from.x + part.dx * fraction, y: part.from.y + part.dy * fraction, heading: part.heading };
  }
  const angle = part.radial + part.turn * fraction;
  return {
    x: part.center.x + Math.cos(angle) * part.radius,
    y: part.center.y + Math.sin(angle) * part.radius,
    heading: wrap(part.heading + part.turn * fraction),
  };
}

function verifyPart(part, surface, vehicle, path) {
  const steps = part.center ? Math.ceil(Math.abs(part.turn) / angleStep) : 1;
  let previous = pointAt(part, 0);
  check(bodyFits(surface, vehicle, previous, roadClearance), path, 'vehicle footprint leaves the selected roads or hits a solid');
  // With radius at most half the car width, a 5° arc chord's deviation fits inside the sweep's skin.
  for (let i = 1; i <= steps; i += 1) {
    const current = pointAt(part, i / steps);
    check(roadLine(surface, previous, current) && !sweepBody(surface, vehicle, previous, current).contact,
      path, 'vehicle footprint leaves the selected roads or hits a solid');
    previous = current;
  }
}

function prepareLoop(record, surface, path) {
  const vehicle = vehicles[record.vehicleId];
  const route = Array.from(record.route, (point, index) => {
    check(Number.isFinite(point?.x) && Number.isFinite(point?.y), `${path}.route[${index}]`, 'expected finite x and y');
    return Object.freeze({ x: point.x, y: point.y });
  });
  const edges = route.map((point, index) => {
    const edge = line(point, route[(index + 1) % route.length]);
    check(Number.isFinite(edge.length) && edge.length > 0, `${path}.route[${index}]`,
      'each leg, including the closing leg, needs a distinct next point');
    check(roadLine(surface, point, route[(index + 1) % route.length]), `${path}.route[${index}]`,
      'leg leaves the selected roads');
    return edge;
  });
  const turns = route.map((point, index) => corner(point, edges.at(index - 1), edges[index], vehicle,
    `${path}.route[${index}]`));
  const parts = [];
  let length = 0;
  function append(part, index) {
    verifyPart(part, surface, vehicle, `${path}.route[${index}]`);
    if (part.center) Object.freeze(part.center);
    else Object.freeze(part.from);
    parts.push(Object.freeze({ ...part, start: length, end: length + part.length }));
    length += part.length;
  }
  for (const [index, bend] of turns.entries()) {
    if (bend.arc) append(bend.arc, index);
    append(line(bend.exit, turns[(index + 1) % turns.length].entry), index);
  }
  const startOffset = record.startOffset ?? 0;
  const period = length / record.speed;
  check(Number.isFinite(period) && period > 0, path, 'loop must have a finite traversal time');
  check((record.startOffset === undefined || Number.isFinite(record.startOffset)) && startOffset >= 0 && startOffset < length,
    `${path}.startOffset`, 'expected a distance inside the compiled loop');
  // When the first waypoint is a bend, start at its arc midpoint rather than jumping from the sharp vertex.
  const origin = (turns[0].arc?.length ?? 0) / 2;
  return Object.freeze({
    id: record.id, vehicleId: record.vehicleId, speed: record.speed, length, period,
    start: origin + startOffset, parts: Object.freeze(parts),
  });
}

/** Compile implicitly closed routes against only the selected authored roads and solids. */
export function prepareTraffic(records = empty, map) {
  check(Array.isArray(records), 'traffic', 'expected an array');
  if (!records.length) return empty;
  check(Array.isArray(map?.roads) && Array.isArray(map.obstacles), 'traffic', 'expected a selected road map');
  const surface = {
    roads: map.roads,
    obstacles: [...map.obstacles, ...(map.treeTrunks ?? []), ...(map.parkedCars ?? []).map(car => car.footprint)],
  };
  const ids = new Set();
  return Object.freeze(Array.from(records, (record, index) => {
    const path = `traffic[${index}]`;
    check(typeof record?.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(record.id),
      `${path}.id`, 'expected a stable ID');
    check(!ids.has(record.id), `${path}.id`, 'duplicate traffic ID');
    ids.add(record.id);
    check(Object.hasOwn(vehicles, record.vehicleId), `${path}.vehicleId`, 'unknown vehicle ID');
    check(Number.isFinite(record.speed) && record.speed > 0, `${path}.speed`, 'expected a finite positive speed');
    check(Array.isArray(record.route) && record.route.length >= 3, `${path}.route`, 'expected at least three waypoints');
    return prepareLoop(record, surface, path);
  }));
}

/** Sample an exact pose by fixed-step elapsed time. Heading follows the rounded path tangent. */
export function trafficPoseAt(loop, elapsed) {
  check(Number.isFinite(elapsed) && elapsed >= 0, 'traffic elapsed', 'expected finite nonnegative seconds');
  const distance = (loop.start + (elapsed % loop.period) * loop.speed) % loop.length;
  const part = loop.parts.find(candidate => distance < candidate.end) ?? loop.parts[0];
  return pointAt(part, (distance - part.start) / part.length);
}

export function trafficFrame(loops, elapsed, previousElapsed = elapsed) {
  check(previousElapsed <= elapsed, 'traffic previous elapsed', 'cannot follow the current sample');
  return loops.length ? loops.map(loop => {
    const current = trafficPoseAt(loop, elapsed);
    const previous = previousElapsed === elapsed ? { ...current } : trafficPoseAt(loop, previousElapsed);
    return { id: loop.id, vehicleId: loop.vehicleId, speed: loop.speed, previous, current };
  }) : empty;
}
