import { vehicles } from './vehicles.mjs';
import { compileRoadStrip, makePolygonSurface, rectangleRegion, regionContains, regionOverlapsRect, splitLine } from './road-strips.mjs';

export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export const propFootprints = {
  tree: [1.25, 1.25], bush: [9, 7], mailbox: [5, 4], 'trash-can': [5, 5],
};

export function inside(rect, point) {
  return point.x >= rect.x && point.x <= rect.x + rect.width &&
    point.y >= rect.y && point.y <= rect.y + rect.height;
}

export function onRoad(map, point) {
  if (map.regions) return polygonFor(map).contains(point);
  return map.roads.some(road => inside(road, point)) &&
    !map.obstacles.some(obstacle => inside(obstacle, point));
}

export function behind(spawn, gap) {
  return {
    x: spawn.x - Math.cos(spawn.heading) * gap,
    y: spawn.y - Math.sin(spawn.heading) * gap,
  };
}

// Find the portion of a segment inside an axis-aligned rectangle.
function interval(rect, from, to) {
  let low = 0;
  let high = 1;
  for (const [axis, size] of [['x', 'width'], ['y', 'height']]) {
    const start = from[axis];
    const delta = to[axis] - start;
    const min = rect[axis];
    const max = min + rect[size];
    if (!delta) {
      if (start < min || start > max) return null;
      continue;
    }
    const a = (min - start) / delta;
    const b = (max - start) / delta;
    low = Math.max(low, Math.min(a, b));
    high = Math.min(high, Math.max(a, b));
    if (low > high) return null;
  }
  return [low, high];
}

export function roadLine(map, from, to) {
  if (map.regions) return polygonFor(map).line(from, to);
  if (map.obstacles.some(obstacle => interval(obstacle, from, to))) return false;
  const spans = map.roads.map(road => interval(road, from, to)).filter(Boolean);
  spans.sort((a, b) => a[0] - b[0]);
  let end = 0;
  for (const [start, stop] of spans) {
    if (start > end + 1e-9) return false;
    end = Math.max(end, stop);
    if (end >= 1) return true;
  }
  return false;
}

const bodySkin = .025;
const wallsByMap = new WeakMap();
const polygonsByMap = new WeakMap();

function polygonFor(map) {
  if (!polygonsByMap.has(map)) polygonsByMap.set(map, makePolygonSurface({
    ...map.regions, solid: map.obstacles.map(rectangleRegion),
  }));
  return polygonsByMap.get(map);
}

function exposedWalls(map) {
  if (wallsByMap.has(map)) return wallsByMap.get(map);
  const regions = [...map.roads, ...map.obstacles];
  const cuts = axis => [...new Set(regions.flatMap(rect => edges(rect, axis)))].sort((a, b) => a - b);
  const xs = cuts('x');
  const ys = cuts('y');
  const xIndex = new Map(xs.map((x, i) => [x, i]));
  const yIndex = new Map(ys.map((y, i) => [y, i]));
  const open = xs.slice(1).map(() => new Uint8Array(ys.length - 1));
  function mark(rect, value) {
    const [left, right] = edges(rect, 'x').map(x => xIndex.get(x));
    const [top, bottom] = edges(rect, 'y').map(y => yIndex.get(y));
    for (let i = left; i < right; i += 1) open[i].fill(value, top, bottom);
  }
  for (const road of map.roads) mark(road, 1);
  for (const obstacle of map.obstacles) mark(obstacle, 0);
  const walls = [];
  function addWall(wall, axis, radius) {
    const previous = walls.at(-1);
    if (previous && previous.nx === wall.nx && previous.ny === wall.ny &&
        previous[axis] + previous[radius] === wall[axis] - wall[radius] &&
        (axis === 'y' ? previous.x === wall.x : previous.y === wall.y)) {
      const start = previous[axis] - previous[radius];
      const end = wall[axis] + wall[radius];
      previous[axis] = (start + end) / 2;
      previous[radius] = (end - start) / 2;
    } else walls.push(wall);
  }
  for (const [i, x] of xs.entries()) {
    for (let j = 0; j < ys.length - 1; j += 1) {
      const left = open[i - 1]?.[j] ?? 0;
      const right = open[i]?.[j] ?? 0;
      if (left !== right) addWall({
        x, y: (ys[j] + ys[j + 1]) / 2, rx: 0, ry: (ys[j + 1] - ys[j]) / 2, nx: right ? 1 : -1, ny: 0,
      }, 'y', 'ry');
    }
  }
  for (const [j, y] of ys.entries()) {
    for (let i = 0; i < xs.length - 1; i += 1) {
      const above = open[i]?.[j - 1] ?? 0;
      const below = open[i]?.[j] ?? 0;
      if (above !== below) addWall({
        x: (xs[i] + xs[i + 1]) / 2, y, rx: (xs[i + 1] - xs[i]) / 2, ry: 0, nx: 0, ny: below ? 1 : -1,
      }, 'x', 'rx');
    }
  }
  wallsByMap.set(map, walls);
  return walls;
}

function bodyWalls(map, from, to, radius) {
  const xMin = Math.min(from.x, to.x) - radius;
  const xMax = Math.max(from.x, to.x) + radius;
  const yMin = Math.min(from.y, to.y) - radius;
  const yMax = Math.max(from.y, to.y) + radius;
  const walls = map.regions ? polygonWalls(map) : exposedWalls(map);
  return walls.filter(wall => wall.x + wall.rx >= xMin && wall.x - wall.rx <= xMax &&
    wall.y + wall.ry >= yMin && wall.y - wall.ry <= yMax);
}

function polygonWalls(map) {
  if (!wallsByMap.has(map)) wallsByMap.set(map, polygonFor(map).boundary().map(edge => {
    const { from, to } = edge;
    return { ...edge, x: (from.x + to.x) / 2, y: (from.y + to.y) / 2,
      rx: Math.abs(to.x - from.x) / 2, ry: Math.abs(to.y - from.y) / 2 };
  }));
  return wallsByMap.get(map);
}

// An oriented rectangle swept along a straight segment is a convex polygon.
// Enlarge its half extents by the maximum turn arc to also bound body rotation.
function touchingWall(wall, pose, halfLength, halfWidth, dx, dy) {
  const ux = Math.cos(pose.heading);
  const uy = Math.sin(pose.heading);
  const x = wall.x - pose.x;
  const y = wall.y - pose.y;
  const extent = (ax, ay) => wall.from
    ? Math.abs((wall.to.x - wall.from.x) * ax + (wall.to.y - wall.from.y) * ay) / 2
    : wall.rx * Math.abs(ax) + wall.ry * Math.abs(ay);
  const overlapsOn = (ax, ay) => Math.abs(x * ax + y * ay) <=
    halfLength * Math.abs(ux * ax + uy * ay) + halfWidth * Math.abs(ux * ay - uy * ax) +
    Math.abs(dx * ax + dy * ay) + extent(ax, ay);
  return overlapsOn(wall.nx, wall.ny) && (wall.from || !wall.rx || !wall.ry || overlapsOn(-wall.ny, wall.nx)) &&
    overlapsOn(ux, uy) && overlapsOn(-uy, ux) &&
    ((!dx && !dy) || overlapsOn(-dy, dx));
}

export function bodyFits(map, vehicle, pose, clearance = 0) {
  const halfLength = vehicle.length / 2 + clearance;
  const halfWidth = vehicle.width / 2 + clearance;
  const surface = map.bodySurface ?? map.playerSurface ?? map;
  return onRoad(surface, pose) && !bodyWalls(surface, pose, pose, Math.hypot(halfLength, halfWidth))
    .some(wall => touchingWall(wall, pose, halfLength, halfWidth, 0, 0));
}

function wallContact(wall, pose, vehicle) {
  const ux = Math.cos(pose.heading);
  const uy = Math.sin(pose.heading);
  const support = value => Math.abs(value) < .028 ? 0 : -Math.sign(value);
  const length = vehicle.length / 2 * support(wall.nx * ux + wall.ny * uy);
  const width = vehicle.width / 2 * support(wall.ny * ux - wall.nx * uy);
  if (wall.from) {
    const sx = wall.to.x - wall.from.x;
    const sy = wall.to.y - wall.from.y;
    const dx = pose.x + ux * length - uy * width - wall.from.x;
    const dy = pose.y + uy * length + ux * width - wall.from.y;
    const t = Math.max(0, Math.min(1, (dx * sx + dy * sy) / (sx * sx + sy * sy)));
    return { x: wall.from.x + sx * t, y: wall.from.y + sy * t, nx: wall.nx, ny: wall.ny, fullFace: false };
  }
  const clamp = (value, center, extent) => Math.min(center + extent, Math.max(center - extent, value));
  const along = wall.nx ? pose.y - wall.y : pose.x - wall.x;
  const halfSpan = wall.nx ? (Math.abs(uy) * vehicle.length + Math.abs(ux) * vehicle.width) / 2 :
    (Math.abs(ux) * vehicle.length + Math.abs(uy) * vehicle.width) / 2;
  return {
    x: clamp(pose.x + ux * length - uy * width, wall.x, wall.rx),
    y: clamp(pose.y + uy * length + ux * width, wall.y, wall.ry),
    nx: wall.nx, ny: wall.ny,
    fullFace: Math.abs(along) + halfSpan <= wall.rx + wall.ry,
  };
}

export function sweepBody(map, vehicle, from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const turn = Math.atan2(Math.sin(to.heading - from.heading), Math.cos(to.heading - from.heading));
  if (!dx && !dy && !turn) return { pose: to, time: 1 };
  const halfLength = vehicle.length / 2 + bodySkin;
  const halfWidth = vehicle.width / 2 + bodySkin;
  const radius = Math.hypot(halfLength, halfWidth);
  const travel = Math.hypot(dx, dy) + radius * Math.abs(turn);
  const at = t => ({ x: from.x + dx * t, y: from.y + dy * t, heading: from.heading + turn * t });
  const nearby = bodyWalls(map.bodySurface ?? map.playerSurface ?? map, from, to, radius);

  function firstContact(low, high, candidates) {
    const half = (high - low) / 2;
    const middle = low + half;
    const pose = at(middle);
    const arc = radius * Math.abs(turn) * half;
    const walls = candidates.filter(wall =>
      touchingWall(wall, pose, halfLength + arc, halfWidth + arc, dx * half, dy * half));
    if (!walls.length) return null;
    if ((high - low) * travel < .004) {
      const rank = wall => {
        const contact = wallContact(wall, pose, vehicle);
        const pointDX = dx - turn * (contact.y - pose.y);
        const pointDY = dy + turn * (contact.x - pose.x);
        return -(pointDX * wall.nx + pointDY * wall.ny);
      };
      return { time: low, wall: walls.reduce((best, wall) => rank(best) >= rank(wall) ? best : wall) };
    }
    return firstContact(low, middle, walls) ?? firstContact(middle, high, walls);
  }

  const hit = firstContact(0, 1, nearby);
  if (!hit) return { pose: to, time: 1 };
  const pose = at(hit.time);
  return { pose, time: hit.time, contact: wallContact(hit.wall, pose, vehicle) };
}

export function recoverBody(map, vehicle, spawn) {
  const clearance = bodySkin * 2;
  if (bodyFits(map, vehicle, spawn, clearance)) return spawn;
  const directions = Array.from({ length: 16 }, (_, i) => {
    const angle = i * Math.PI / 8;
    return { x: Math.cos(angle), y: Math.sin(angle) };
  });
  for (let offset = .25; offset <= vehicle.length * 2; offset += .25) {
    for (const dir of directions) {
      const pose = { x: spawn.x + dir.x * offset, y: spawn.y + dir.y * offset, heading: spawn.heading };
      if (bodyFits(map, vehicle, pose, clearance)) return pose;
    }
  }
  return spawn;
}

// Transform the actual swept body into the prop's oriented ground footprint.
export function sweepsProp(vehicle, from, to, prop) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const turn = Math.atan2(Math.sin(to.heading - from.heading), Math.cos(to.heading - from.heading));
  if (!dx && !dy && !turn) return false;
  const halfLength = vehicle.length / 2 + bodySkin;
  const halfWidth = vehicle.width / 2 + bodySkin;
  const radius = Math.hypot(halfLength, halfWidth);
  const [width, height] = propFootprints[prop.kind];
  const reach = radius + Math.hypot(width, height) / 2;
  if (prop.x < Math.min(from.x, to.x) - reach || prop.x > Math.max(from.x, to.x) + reach ||
      prop.y < Math.min(from.y, to.y) - reach || prop.y > Math.max(from.y, to.y) + reach) return false;
  const heading = prop.heading ?? 0;
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  const local = point => ({ x: (point.x - prop.x) * cos + (point.y - prop.y) * sin,
    y: (point.y - prop.y) * cos - (point.x - prop.x) * sin });
  const start = local(from);
  const end = local(to);
  const localDX = end.x - start.x;
  const localDY = end.y - start.y;
  const box = { x: 0, y: 0, rx: width / 2, ry: height / 2, nx: 1, ny: 0 };
  const travel = Math.hypot(dx, dy) + radius * Math.abs(turn);

  function hits(low, high) {
    const half = (high - low) / 2;
    const middle = low + half;
    const pose = { x: start.x + localDX * middle, y: start.y + localDY * middle, heading: from.heading - heading + turn * middle };
    const arc = radius * Math.abs(turn) * half;
    return touchingWall(box, pose, halfLength + arc, halfWidth + arc, localDX * half, localDY * half) &&
      ((high - low) * travel < .004 || hits(low, middle) || hits(middle, high));
  }

  return hits(0, 1);
}

const neighborhoodReach = 360;

function near(a, b, margin) {
  return a.x <= b.x + b.width + margin && a.x + a.width + margin >= b.x &&
    a.y <= b.y + b.height + margin && a.y + a.height + margin >= b.y;
}

function edges(rect, axis) {
  const size = axis === 'x' ? 'width' : 'height';
  return [rect[axis], rect[axis] + rect[size]];
}

function closureSpans(road, activeRoads) {
  const axis = road.width >= road.height ? 'x' : 'y';
  const across = axis === 'x' ? 'y' : 'x';
  const [start, end] = edges(road, axis);
  const [low, high] = edges(road, across);
  const crossCuts = new Set([low, high]);
  const nearbyRoads = [];
  for (const active of activeRoads) {
    const [from, to] = edges(active, axis);
    const [left, right] = edges(active, across);
    if (from > end || to < start || left >= high || right <= low) continue;
    crossCuts.add(Math.max(left, low));
    crossCuts.add(Math.min(right, high));
    nearbyRoads.push({ from, to, left, right });
  }

  const cuts = [...crossCuts].sort((a, b) => a - b);
  const spans = new Map();
  for (let i = 1; i < cuts.length; i += 1) {
    const left = cuts[i - 1];
    const right = cuts[i];
    const center = (left + right) / 2;
    const strips = nearbyRoads.filter(road => center > road.left && center < road.right);
    const boundaries = [...new Set(strips.flatMap(({ from, to }) => [from, to]))].sort((a, b) => a - b);
    for (const [index, coordinate] of boundaries.entries()) {
      if (coordinate < start || coordinate > end) continue;
      const openBefore = strips.some(({ from, to }) => from < coordinate && to >= coordinate);
      const openAfter = strips.some(({ from, to }) => from <= coordinate && to > coordinate);
      if (openBefore === openAfter) continue;
      const direction = openBefore ? 1 : -1;
      const space = direction > 0 ? Math.min(end, boundaries[index + 1] ?? end) - coordinate :
        coordinate - Math.max(start, boundaries[index - 1] ?? start);
      const thickness = Math.min(12, space);
      if (thickness <= 0) continue;

      // Put the barrier entirely on the closed side of the active road union.
      const along = direction > 0 ? coordinate : coordinate - thickness;
      const key = `${along}/${thickness}`;
      const spansAtEdge = spans.get(key) ?? [];
      const previous = spansAtEdge.at(-1);
      if (previous?.right === left) previous.right = right;
      else spansAtEdge.push({ along, thickness, left, right });
      spans.set(key, spansAtEdge);
    }
  }
  return [...spans.values()].flatMap(spansAtEdge => spansAtEdge.map(({ along, thickness, left, right }) =>
    axis === 'x' ? { x: along, y: left, width: thickness, height: right - left, axis } :
      { x: left, y: along, width: right - left, height: thickness, axis }));
}

export function overlaps(a, b, margin) {
  return a.x + a.width + margin > b.x && a.x - margin < b.x + b.width &&
    a.y + a.height + margin > b.y && a.y - margin < b.y + b.height;
}

function blocksFor(roads, obstacles, reserved, stripReservations = []) {
  const blocks = [...obstacles];
  for (const road of roads) {
    const horizontal = road.width >= road.height;
    const length = horizontal ? road.width : road.height;
    const step = Math.max(8, Math.floor(length / 500));
    for (const side of [-1, 1]) {
      let offset = 10;
      while (offset + 28 < length) {
        const lot = Math.floor(offset / 40);
        const depth = 29 + (lot * 7 % 20);
        const frontage = Math.min(49 + (lot * 11 % 18), length - offset - 7);
        let spacing = step;
        for (const width of [frontage, 28]) {
          if (width < 28 || offset + width + 7 > length) continue;
          const block = horizontal ?
            { x: road.x + offset, y: side < 0 ? road.y - depth - 12 : road.y + road.height + 12, width, height: depth } :
            { x: side < 0 ? road.x - depth - 12 : road.x + road.width + 12, y: road.y + offset, width: depth, height: width };
          if (roads.some(other => overlaps(block, other, 8)) || blocks.some(other => overlaps(block, other, 8)) ||
              reserved.some(other => overlaps(block, other, 8)) ||
              stripReservations.some(strip => regionOverlapsRect(strip.sidewalk, expand(block, 8)))) continue;
          blocks.push(block);
          spacing = width + 12;
          break;
        }
        offset += spacing;
      }
    }
  }
  return blocks;
}

function expand({ x, y, width, height }, by) {
  return { x: x - by, y: y - by, width: width + 2 * by, height: height + 2 * by };
}

function continuousStreets(roads) {
  const lines = new Map();
  for (const road of roads) {
    const horizontal = road.width >= road.height;
    const axis = horizontal ? 'x' : 'y';
    const size = horizontal ? 'width' : 'height';
    const across = horizontal ? 'y' : 'x';
    const span = horizontal ? 'height' : 'width';
    const key = `${axis}/${road[across]}/${road[span]}`;
    const line = lines.get(key) ?? { axis, size, roads: [] };
    line.roads.push(road);
    lines.set(key, line);
  }
  const streets = [];
  for (const { axis, size, roads } of lines.values()) {
    let current;
    for (const road of roads.sort((a, b) => a[axis] - b[axis])) {
      if (current && road[axis] <= current[axis] + current[size]) {
        current[size] = Math.max(current[size], road[axis] + road[size] - current[axis]);
      } else {
        current = { ...road };
        streets.push(current);
      }
    }
  }
  return streets;
}

const geometryByScenery = new WeakMap();

export const garageWallThickness = 8;

export function garageGeometry(garage) {
  const { id, x, y, width, height, entrance, openingWidth } = garage;
  const thickness = garageWallThickness;
  const eastWest = entrance === 'east' || entrance === 'west';
  const length = eastWest ? width : height;
  const span = eastWest ? height : width;
  const frontAtStart = entrance === 'west' || entrance === 'north';
  const front = frontAtStart ? 0 : length - thickness;
  const rear = frontAtStart ? length - thickness : 0;
  const jambWidth = (span - openingWidth) / 2;
  const rect = (along, across, depth, breadth) => eastWest ?
    { x: x + along, y: y + across, width: depth, height: breadth } :
    { x: x + across, y: y + along, width: breadth, height: depth };
  const floor = rect(thickness, thickness, length - 2 * thickness, span - 2 * thickness);
  const threshold = rect(front, jambWidth, thickness, openingWidth);
  const walls = [
    rect(rear, 0, thickness, span),
    rect(thickness, 0, length - 2 * thickness, thickness),
    rect(thickness, span - thickness, length - 2 * thickness, thickness),
  ];
  if (jambWidth > 0) {
    walls.push(rect(front, 0, thickness, jambWidth), rect(front, span - jambWidth, thickness, jambWidth));
  }
  return { id, entrance, footprint: { x, y, width, height }, floor, threshold, walls };
}

export function cityGeometry(scenery) {
  if (!geometryByScenery.has(scenery)) {
    const streets = continuousStreets(scenery.roads);
    const water = (scenery.canals ?? []).map(canal => canal.water);
    const ground = cutRects(streets.map(street => expand(street, 59)), water);
    const reserved = [...scenery.trainingWalls, ...scenery.garages.map(garage => garage.footprint), ...water];
    const blocks = blocksFor(streets, scenery.obstacles, reserved, scenery.roadStrips);
    geometryByScenery.set(scenery, { streets, ground, blocks });
  }
  return geometryByScenery.get(scenery);
}

export function closureBody({ x, y, width, height, axis }) {
  return axis === 'x' ? { x: x + width * .27, y, width: width * .49, height } :
    { x, y: y + height * .27, width, height: height * .49 };
}

function cutRect(rect, cut) {
  if (!overlaps(rect, cut, 0)) return [rect];
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const x = Math.max(rect.x, cut.x);
  const y = Math.max(rect.y, cut.y);
  const endX = Math.min(right, cut.x + cut.width);
  const endY = Math.min(bottom, cut.y + cut.height);
  return [
    { x: rect.x, y: rect.y, width: x - rect.x, height: rect.height },
    { x: endX, y: rect.y, width: right - endX, height: rect.height },
    { x, y: rect.y, width: endX - x, height: y - rect.y },
    { x, y: endY, width: endX - x, height: bottom - endY },
  ].filter(part => part.width > 0 && part.height > 0);
}

function cutRects(rects, cuts) {
  return cuts.reduce((parts, cut) => parts.flatMap(part => cutRect(part, cut)), rects);
}

const seawallDepth = 3.6;

function canalPortal(x, crossing, { takeoffX, landing }, arrival) {
  const { y, approachHalfWidth } = crossing;
  return {
    takeoffX, landing,
    mouth: { x, y: arrival.y, height: arrival.height },
    approach: { x: Math.min(x, takeoffX), y: y - approachHalfWidth,
      width: Math.abs(x - takeoffX), height: approachHalfWidth * 2 },
  };
}

export function canalGeometry({ id, x, y, width, height, crossings }) {
  const water = { x, y, width, height };
  const eastX = x + width;
  // Each portal names the departure bank. Its opening also serves arrivals from the other bank.
  const portals = crossings.map(crossing => ({
    ...crossing,
    west: canalPortal(x, crossing, crossing.west, crossing.east.landing),
    east: canalPortal(eastX, crossing, crossing.east, crossing.west.landing),
  }));
  function bank(side, bankX, nx) {
    const band = { x: bankX + Math.min(0, nx) * seawallDepth, y, width: seawallDepth, height };
    const openings = portals.map(({ [side]: { mouth } }) => ({ ...band, y: mouth.y, height: mouth.height }));
    const shore = cutRects([band], openings).map(({ y, height }) => ({ ...band, y, height }));
    return { x: bankX, nx, band, shore };
  }
  return { id, water, crossings: portals, banks: { west: bank('west', x, -1), east: bank('east', eastX, 1) } };
}

export function canalContact(map, contact) {
  if (!contact) return null;
  for (const canal of map.canals ?? []) {
    for (const [side, bank] of Object.entries(canal.banks)) {
      if (bank.shore.some(rect => inside(rect, contact))) return { kind: 'shore', canal, side };
      if (contact.x !== bank.x || contact.nx !== bank.nx) continue;
      const crossing = canal.crossings.find(({ [side]: { mouth } }) =>
        contact.y > mouth.y && contact.y < mouth.y + mouth.height);
      if (crossing) return { kind: 'mouth', canal, side, crossing };
    }
  }
  return null;
}

function insideWallStrip({ x, y, nx, ny, rx, ry }, depth) {
  return nx ? { x: x + Math.min(0, nx * depth), y: y - ry, width: depth, height: 2 * ry } :
    { x: x - rx, y: y + Math.min(0, ny * depth), width: 2 * rx, height: depth };
}

function exposedFence(wall, covers) {
  // The rail sits inside the closed ground, with its street-facing edge at contact.
  const rail = insideWallStrip(wall, 1.2);
  const axis = wall.nx ? 'y' : 'x';
  const across = wall.nx ? 'x' : 'y';
  const size = wall.nx ? 'height' : 'width';
  const [start, end] = edges(rail, axis);
  const [low, high] = edges(rail, across);
  let spans = [[start, end]];
  for (const cover of covers) {
    const [from, to] = edges(cover, across);
    if (from > high || to < low) continue;
    const [left, right] = edges(cover, axis);
    spans = spans.flatMap(([a, b]) => left >= b || right <= a ? [[a, b]] :
      [[a, Math.min(left, b)], [Math.max(a, right), b]].filter(([s, e]) => e > s));
  }
  return spans.map(([a, b]) => ({ ...rail, [axis]: a, [size]: b - a, axis }));
}

function makePlayerSurface(scenery, activeRoads, canalShore) {
  const { ground, blocks } = cityGeometry(scenery);
  const hardStructures = scenery.garages.flatMap(garage => garage.walls).concat(scenery.trainingWalls);
  const openings = [...activeRoads, ...scenery.closures];
  const closed = cutRects(scenery.surroundings, openings);
  const barriers = scenery.closures.map(closureBody);
  const fences = exposedWalls({ roads: closed, obstacles: [] }).flatMap(wall =>
    exposedFence(wall, [...blocks, ...hardStructures, ...scenery.closures]));
  const banks = (scenery.canals ?? []).flatMap(canal => Object.values(canal.banks));
  const perimeter = exposedWalls({ roads: ground, obstacles: [] }).map(wall => insideWallStrip(wall, seawallDepth));
  const seawalls = cutRects(perimeter, banks.map(bank => bank.band));
  scenery.fences = fences;
  if (scenery.roadStrips) {
    const sidewalks = scenery.roadStrips.map(strip => strip.sidewalk);
    return {
      roads: ground,
      obstacles: [...blocks, ...hardStructures, ...barriers, ...canalShore],
      regions: {
        ground: [...ground.map(rectangleRegion), ...sidewalks],
        closed: scenery.surroundings.map(rectangleRegion),
        openings: [...openings.map(rectangleRegion), ...sidewalks],
      },
    };
  }
  return { roads: ground, obstacles: [...blocks, ...hardStructures, ...barriers, ...closed, ...seawalls, ...canalShore] };
}

function dryProps(pieces, water) {
  const props = pieces.flatMap(piece => piece.props ?? []);
  return water.length ? props.filter(prop => !water.some(rect => inside(rect, prop))) : props;
}

function makeScenery(world, pieces, roads, garages, canals, water, roadStrips) {
  const vicinity = world.pieces.filter(piece => pieces.includes(piece) ||
    (!piece.activeOnly && pieces.some(active => near(piece.bounds, active.bounds, neighborhoodReach))));
  const inactive = vicinity.filter(piece => !pieces.includes(piece));
  const surroundings = cutRects(inactive.flatMap(piece => piece.roads), water);
  const wallOnly = piece => piece.activeOnly && piece.roads.length === 0 && !piece.roadStrips?.length;
  const trainingWalls = pieces.filter(wallOnly).flatMap(piece => piece.obstacles ?? []);
  const obstacles = vicinity.filter(piece => !wallOnly(piece)).flatMap(piece => (piece.obstacles ?? []).filter(obstacle =>
    pieces.includes(piece) || !roads.some(road => near(obstacle, road, 5))));
  const closures = surroundings.flatMap(road => closureSpans(road, roads))
    .filter(closure => !roadStrips.some(strip => regionOverlapsRect(strip.sidewalk, closure)));
  return {
    roads: cutRects(vicinity.flatMap(piece => piece.roads), water),
    surroundings,
    obstacles: cutRects(obstacles, water),
    garages,
    trainingWalls: cutRects(trainingWalls, water),
    props: dryProps(vicinity, water).filter(prop => !roadStrips.some(({ asphalt }) => {
      const [width, height] = propFootprints[prop.kind];
      const diameter = Math.hypot(width, height);
      return regionOverlapsRect(asphalt, expand({ ...prop, width: 0, height: 0 }, diameter / 2));
    })),
    closures,
    ...(roadStrips.length && { roadStrips }),
    ...(canals.length && { canals }),
  };
}

const compiledStrips = new WeakMap();

function compiledStrip(strip) {
  if (!compiledStrips.has(strip)) compiledStrips.set(strip, compileRoadStrip(strip));
  return compiledStrips.get(strip);
}

export function makeMap(world, pieceIds, { driveOnLand = false } = {}) {
  const pieces = pieceIds.map(id => world.pieces.find(piece => piece.id === id));
  const minX = Math.min(...pieces.map(piece => piece.bounds.x));
  const minY = Math.min(...pieces.map(piece => piece.bounds.y));
  const maxX = Math.max(...pieces.map(piece => piece.bounds.x + piece.bounds.width));
  const maxY = Math.max(...pieces.map(piece => piece.bounds.y + piece.bounds.height));
  const nodes = pieces.flatMap(piece => piece.navNodes ?? []);
  const canals = pieces.flatMap(piece => (piece.canals ?? []).map(canalGeometry));
  const water = canals.map(canal => canal.water);
  const roads = cutRects(pieces.flatMap(piece => piece.roads), water);
  const roadStrips = pieces.flatMap(piece => (piece.roadStrips ?? []).map(compiledStrip));
  const neighbors = new Map(nodes.map(node => [node.id, new Set()]));
  for (const [a, b] of pieces.flatMap(piece => piece.navLinks ?? [])) {
    if (neighbors.has(a) && neighbors.has(b)) {
      neighbors.get(a).add(b);
      neighbors.get(b).add(a);
    }
  }
  const garages = pieces.flatMap(piece => (piece.garages ?? []).map(garageGeometry));
  const scenery = makeScenery(world, pieces, roads, garages, canals, water, roadStrips);
  const canalShore = canals.flatMap(({ banks }) => [...banks.west.shore, ...banks.east.shore]);
  const obstacles = cutRects(pieces.flatMap(piece => piece.obstacles ?? [])
    .concat(garages.flatMap(garage => garage.walls)), water).concat(canalShore);
  const props = dryProps(pieces, water).filter(prop => scenery.props.includes(prop));
  const treeTrunks = props.filter(prop => prop.kind === 'tree').flatMap(prop => {
    const [width, height] = propFootprints.tree;
    return cutRects([{ x: prop.x - width / 2, y: prop.y - height / 2, width, height }], water)
      .map(rect => ({ ...rect, prop }));
  });
  const playerSurface = driveOnLand ? makePlayerSurface(scenery, roads, canalShore) : null;
  // Only the player's body sees trunks. Patrol paths and point checks keep their original surface.
  const regions = roadStrips.length ? { ground: [...roads.map(rectangleRegion), ...roadStrips.map(strip => strip.asphalt)] } : null;
  const surface = playerSurface ?? { roads, obstacles, ...(regions && { regions }) };
  return {
    pieces,
    roads,
    obstacles,
    ...(regions && { regions }),
    bounds: { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
    nodes,
    neighbors,
    scenery,
    ...(canals.length && { canals }),
    ...(playerSurface && { playerSurface }),
    ...(treeTrunks.length && { bodySurface: { ...surface, obstacles: [...surface.obstacles, ...treeTrunks] } }),
    treeTrunks,
    softProps: props.filter(prop => prop.kind !== 'tree'),
  };
}

export function withParkedCars(map, parkedCars = []) {
  if (!parkedCars.length) return map;
  const cars = parkedCars.map(car => {
    const { length, width } = vehicles[car.vehicleId];
    const vertical = Math.round(car.heading / (Math.PI / 2)) % 2 !== 0;
    const widthX = vertical ? width : length;
    const heightY = vertical ? length : width;
    return {
      ...car,
      footprint: { x: car.x - widthX / 2, y: car.y - heightY / 2, width: widthX, height: heightY },
    };
  });
  const surface = map.bodySurface ?? map.playerSurface ?? map;
  return {
    ...map,
    parkedCars: cars,
    bodySurface: {
      roads: surface.roads, ...(surface.regions && { regions: surface.regions }),
      obstacles: [...surface.obstacles, ...cars.map(car => car.footprint)],
    },
  };
}

const physicsWallsByMap = new WeakMap();

// Keep authored solids and exposed terrain boundaries in the fixed Rapier world.
export function physicsWalls(map) {
  const known = physicsWallsByMap.get(map);
  if (known) return known;
  const movingFootprints = new Set(map.parkedCars?.map(car => car.footprint));
  const surface = map.bodySurface ?? map.playerSurface ?? map;
  const obstacles = surface.obstacles.filter(rect => !movingFootprints.has(rect));
  if (surface.regions) {
    const openings = (map.canals ?? []).flatMap(canal => canal.crossings.flatMap(crossing =>
      [crossing.west.mouth, crossing.east.mouth].map(mouth => rectangleRegion({
        x: mouth.x - .01, y: mouth.y, width: .02, height: mouth.height,
      }))));
    const polygon = polygonFor({ ...surface, obstacles });
    const boundary = [];
    for (const edge of polygon.boundary()) {
      for (const [from, to] of splitLine(edge.from, edge.to, openings)) {
        const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
        if (obstacles.some(rect => inside(rect, { x: middle.x - edge.nx * .001, y: middle.y - edge.ny * .001 }))) continue;
        if (openings.some(opening => regionContains(opening, middle))) continue;
        boundary.push({ ...edge, from, to });
      }
    }
    obstacles.push(...boundary);
  } else if (!map.playerSurface) {
    const depth = 3.6;
    const perimeter = exposedWalls({ roads: surface.roads, obstacles: [] }).map(wall =>
      insideWallStrip({ ...wall, nx: -wall.nx, ny: -wall.ny }, depth));
    const openings = (map.canals ?? []).flatMap(canal => canal.crossings.flatMap(crossing =>
      [crossing.west.mouth, crossing.east.mouth].map(mouth => ({
        x: mouth.x - depth, width: 2 * depth, y: mouth.y, height: mouth.height,
      }))));
    obstacles.push(...cutRects(perimeter, openings));
  }
  physicsWallsByMap.set(map, obstacles);
  return obstacles;
}
