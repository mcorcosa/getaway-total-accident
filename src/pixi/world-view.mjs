import { ColorMatrixFilter, Container, Matrix, Rectangle, Texture } from '../../vendor/pixi.mjs';
import { readCarMotion } from '../car-motion.mjs';
import { drivePresentation, driveShot, impactCameraOffset, lossCameraShot, markerGlowRadius, markerRingWidth } from '../renderer.mjs';
import { STEP } from '../simulation.mjs';
import { makePolygonSurface, rectangleRegion, regionContains, regionOverlapsRect, splitLine } from '../road-strips.mjs';
import { vehicles } from '../vehicles.mjs';
import { cityGeometry, closureBody, inside, overlaps, physicsWalls } from '../world.mjs';
import { getCityHatchbackTexture } from './assets.mjs';
import { colors, graphics, group, icon } from './primitives.mjs';
import { building, castShadow, grain } from './world-buildings.mjs';
import { light, materials, sprite, waterColor, waterSurface } from './world-materials.mjs';
import { roadsideProps } from './roadside-props.mjs';

const patrolCar = { length: 25, width: 13, color: '#b9d7ef' };
const cityHatchbackPixelsPerUnit = 4;
const animation = new WeakMap();
const edges = [
  { axis: 'x', across: 'y', length: 'width', depth: 'height', sign: -1 },
  { axis: 'y', across: 'x', length: 'height', depth: 'width', sign: 1 },
  { axis: 'x', across: 'y', length: 'width', depth: 'height', sign: 1 },
  { axis: 'y', across: 'x', length: 'height', depth: 'width', sign: -1 },
];

function box(g, { x, y, width, height }, color, grow = 0) {
  if (width + grow * 2 > 0 && height + grow * 2 > 0) {
    g.rect(x - grow, y - grow, width + grow * 2, height + grow * 2).fill(color);
  }
}

function stone(color) {
  return { texture: materials().pavers, textureSpace: 'global', matrix: new Matrix().scale(.53, .53), color };
}

function glow(g, x, y, radius, tint, opacity) {
  for (let step = 4; step >= 1; step -= 1) {
    g.circle(x, y, radius * (.32 + step * .17)).fill({ color: tint, alpha: opacity * (5 - step) / 10 });
  }
}

function edgeRect(edge, from, to, outward, thickness) {
  const { axis, across, length, depth, line, sign } = edge;
  return { [axis]: from, [across]: line + sign * outward - (sign < 0 ? thickness : 0),
    [length]: to - from, [depth]: thickness };
}

function perimeter(rectangles) {
  return rectangles.flatMap((rect, index) => edges.flatMap((side, direction) => {
    const { axis, across, length, depth, sign } = side;
    const from = rect[axis];
    const to = from + rect[length];
    const line = rect[across] + (sign > 0 ? rect[depth] : 0);
    const outside = line + sign * .01;
    const blocked = rectangles.filter((other, i) => i !== index && other[axis] < to && other[axis] + other[length] > from &&
      (other[across] < outside && other[across] + other[depth] > outside ||
        i < index && (sign < 0 ? other[across] : other[across] + other[depth]) === line));
    const cuts = [...new Set([from, to, ...blocked.flatMap(other => [Math.max(from, other[axis]),
      Math.min(to, other[axis] + other[length])])])].sort((a, b) => a - b);
    return cuts.slice(1).flatMap((end, i) => {
      const start = cuts[i];
      const center = (start + end) / 2;
      return blocked.some(other => other[axis] < center && other[axis] + other[length] > center) ? [] :
        [{ ...side, from: start, to: end, line, direction }];
    });
  }));
}

function bankOpenings(edge, portals) {
  if (edge.axis !== 'y') return [];
  return portals.filter(({ mouth, takeoffX }) =>
    mouth.x === edge.line && Math.sign(mouth.x - takeoffX) === edge.sign)
    .map(({ mouth }) => ({ from: mouth.y, to: mouth.y + mouth.height }));
}

function solidBankEdges(edge, openings) {
  let spans = [edge];
  for (const { from, to } of openings) {
    spans = spans.flatMap(span => from >= span.to || to <= span.from ? [span] : [
      { ...span, to: Math.min(from, span.to) },
      { ...span, from: Math.max(to, span.from) },
    ].filter(part => part.from < part.to));
  }
  return spans;
}

function streetVerge(g, road, color, portals) {
  const padding = 7.3;
  if (!portals.length) {
    box(g, road, color, padding);
    return;
  }
  let strips = [{ x: road.x - padding, y: road.y - padding,
    width: road.width + 2 * padding, height: road.height + 2 * padding }];
  for (const { mouth, takeoffX } of portals) {
    const west = takeoffX < mouth.x;
    strips = strips.flatMap(strip => {
      const right = strip.x + strip.width;
      const bottom = strip.y + strip.height;
      const from = Math.max(strip.y, mouth.y);
      const to = Math.min(bottom, mouth.y + mouth.height);
      if (from >= to || strip.x >= mouth.x || right <= mouth.x) return [strip];
      return [
        { ...strip, height: from - strip.y },
        { x: west ? strip.x : mouth.x, y: from, width: west ? mouth.x - strip.x : right - mouth.x, height: to - from },
        { ...strip, y: to, height: bottom - to },
      ];
    });
  }
  for (const strip of strips) box(g, strip, color);
}

function takeoffMarks(parent, portal) {
  const { id, side, mouth, takeoffX, approach } = portal;
  const dir = Math.sign(mouth.x - takeoffX);
  const halfWidth = approach.height / 2;
  const center = approach.y + halfWidth;
  const node = group(parent, `takeoff-line:${id}:${side}`, takeoffX, center);
  const g = graphics(node);
  const yellow = 0xffd478;
  for (const edge of [-1, 1]) {
    const y = edge * (halfWidth - 1);
    g.moveTo(-dir * 31, y).lineTo(dir * (approach.width - 2), y)
      .stroke({ color: yellow, alpha: .58, width: 1.35 });
  }
  for (const scale of [-.72, -.24, .24, .72]) {
    g.roundRect(-1.35, scale * halfWidth - 1.45, 2.7, 2.9, .62)
      .fill({ color: 0xffe4a4, alpha: .95 });
  }
  for (const distance of [12, 25]) {
    const tip = -dir * distance;
    const tail = tip - dir * 6;
    g.moveTo(tail, -6.4).lineTo(tip, 0).lineTo(tail, 6.4)
      .stroke({ color: yellow, alpha: .94, width: 2, cap: 'round', join: 'round' });
  }
}

function seawall(g, edge) {
  const { from, to } = edge;
  box(g, edgeRect(edge, from, to, -.1, 8), { color: 0x051015, alpha: .44 });
  box(g, edgeRect(edge, from, to, -.1, 4.9), { color: 0x050e13, alpha: .72 });
  box(g, edgeRect(edge, from, to, -1.4, 4.6), 0x23343a);
  box(g, edgeRect(edge, from, to, .1, 1.6), 0x16282f);
  box(g, edgeRect(edge, from, to, -3.1, 3.1), 0x68716b);
  box(g, edgeRect(edge, from, to, -3.6, .75), 0x8a8878);
  for (let along = Math.ceil(from / 8) * 8; along < to - .5; along += 8) {
    box(g, edgeRect(edge, along, along + .54, -3.05, 3.1), 0x333a39);
  }
}

function curb(g, edge) {
  const { from, to } = edge;
  box(g, edgeRect(edge, from, to, -1.5, 2.3), 0x111a20);
  box(g, edgeRect(edge, from, to, .04, 1.2), 0x7a786d);
  box(g, edgeRect(edge, from, to, 1.2, 1.15), 0x595b56);
  for (let along = Math.ceil(from / 8) * 8; along < to - .5; along += 8) {
    box(g, edgeRect(edge, along, along + .5, .04, 2.3), 0x303738);
  }
}

function lamp(lights, poles, relief, x, y, direction, shore = false) {
  const { axis, sign } = direction;
  const dx = axis === 'y' ? sign : 0;
  const dy = axis === 'x' ? sign : 0;
  light(lights, x + dx * 9, y + dy * 9, dx ? 57 : 38, dx ? 38 : 57, 0xe49143, shore ? .48 : .53);
  light(lights, x + dx * 2, y + dy * 2, 23, 23, 0xffad58, .52);
  sprite(lights, materials().wet, x + dx * 12, y + dy * 12, dx ? 37 : 19, dx ? 19 : 37,
    { tint: 0xffb765, alpha: .56 });
  const { shadows, spill } = relief;
  light(spill, x + .35, y + 1.5, 31, 27, 0xffac5c, .53);
  if (!shore) {
    light(spill, x - dx * 6.5, y - dy * 6.5, dx ? 34 : 41, dx ? 41 : 34, 0xf5a452, .58);
    light(spill, x - dx * 3.9, y - dy * 3.9, dx ? 19 : 24, dx ? 24 : 19, 0xffba74, .47);
    light(spill, x + dx * 12, y + dy * 12, dx ? 47 : 24, dx ? 24 : 47, 0xdd9855, .16);
    sprite(spill, materials().wet, x + dx * 15, y + dy * 15, dx ? 39 : 16, dx ? 16 : 39,
      { tint: 0xffbe71, alpha: .86 });
  }
  castShadow(shadows, { x: x - .34, y: y + 3, width: 1.3, height: 1.25 }, 3.2, .70);
  poles.ellipse(x + .65, y + 3.5, 1.93, 1.24).fill(0x161e23)
    .ellipse(x + .42, y + 3.21, 1.25, .66).fill(0x4b4940);
  poles.moveTo(x + .56, y + 3.15).lineTo(x, y).stroke({ color: 0x262625, width: 1.25 });
  poles.moveTo(x + .19, y + 2.97).lineTo(x - .27, y).stroke({ color: 0xa77b50, width: .44 });
  poles.circle(x, y, 2.34).fill(0x7f5332).circle(x, y, 1.82).fill(0xffcf76)
    .circle(x - .26, y - .32, 1.05).fill(0xffebc6);
}

function shoreLights(edge, reflections, lights, poles, lamps, relief, openings) {
  const { from, to, line, axis, across, direction, sign } = edge;
  for (let along = Math.ceil((from + 13) / 96) * 96; along < to - 13; along += 96) {
    if (openings.some(opening => along >= opening.from && along < opening.to)) continue;
    const { x, y } = { [axis]: along, [across]: line - sign * 7 };
    lamp(lights, poles, relief, x, y, { ...edge, sign: -sign }, true);
    lamps.push({ x, y });
    const texture = materials().reflections[direction][Math.abs(along / 96) % 2];
    const waterEdge = { [axis]: along, [across]: line + sign * 2.5 };
    const reflection = sprite(reflections, texture, waterEdge.x, waterEdge.y, 112, 113, { alpha: .87 });
    const flicker = sprite(reflections, texture, waterEdge.x, waterEdge.y, 108, 106, { alpha: .34 });
    reflection.label = 'shore-lamp-reflection';
    flicker.label = 'shore-lamp-shimmer';
  }
}

function facing(block, streets) {
  let distance = Infinity;
  let nearest = edges[2];
  for (const edge of edges) {
    const { axis, across, length, depth, sign } = edge;
    const center = block[axis] + block[length] / 2;
    const wall = block[across] + (sign > 0 ? block[depth] : 0);
    for (const street of streets) {
      const gap = sign * (street[across] + (sign < 0 ? street[depth] : 0) - wall);
      if (gap >= 0 && gap < distance && center > street[axis] && center < street[axis] + street[length]) {
        nearest = edge;
        distance = gap;
      }
    }
  }
  return { ...nearest, line: block[nearest.across] + (nearest.sign > 0 ? block[nearest.depth] : 0) };
}

function plants(parent, details, shadows, block, edge, index, streets, blocks, ground, lamps) {
  const { axis, across, length, line, sign } = edge;
  const from = block[axis] + 5;
  const to = block[axis] + block[length] - 5;
  const fits = (point, radius, clearance = radius) => {
    const area = { x: point.x - radius, y: point.y - radius, width: radius * 2, height: radius * 2 };
    return ground.some(rect => area.x >= rect.x + 2 && area.y >= rect.y + 2 &&
      area.x + area.width <= rect.x + rect.width - 2 && area.y + area.height <= rect.y + rect.height - 2) &&
      !streets.some(road => overlaps(area, road, .5)) &&
      !blocks.some(other => overlaps({ x: point.x, y: point.y, width: 0, height: 0 }, other, clearance)) &&
      !lamps.some(lamp => Math.hypot(lamp.x - point.x, lamp.y - point.y) < radius + 3);
  };
  for (const along of [from + 2, to - 2]) {
    const point = { [axis]: along, [across]: line + sign * 5.9 };
    if (!fits(point, 3)) continue;
    const { x, y } = point;
    details.ellipse(x + .65, y + .9, 4.2, 2.8).fill(0x192721);
    for (const [dx, dy, tint] of [[-2, 0, 0x4b5a33], [0, -.6, 0x54643b], [2, .6, 0x394c32]]) {
      details.circle(x + dx, y + dy, 1.65).fill(tint).circle(x + dx - .2, y + dy - .45, .62).fill(0x777848);
    }
  }
  if (index % 3 === 1) return;
  const point = { [axis]: index % 2 ? to + 9 : from - 9, [across]: line - sign * 10 };
  if (!fits(point, 9, 4)) return;
  const { x, y } = point;
  castShadow(shadows, { x: x - 2, y: y - 3, width: 4, height: 5 }, 4.2, .58);
  light(parent, x + 2, y + 2.8, 31, 31, 0x070f12, .8);
  sprite(parent, materials().palms[index % 3], x, y, 32 + index % 4, 32 + index % 4,
    { rotation: index * .78 });
}

function drawStreet(g, road, crossings, strips = []) {
  const { x, y, width, height } = road;
  const horizontal = width >= height;
  const span = horizontal ? width : height;
  for (let along = 8; along < span - 3; along += 25) {
    const length = Math.min(10, span - along);
    const dash = horizontal ? { x: x + along, y: y + height / 2, width: length, height: 1 } :
      { x: x + width / 2, y: y + along, width: 1, height: length };
    if (!crossings.some(other => overlaps(dash, other, 5)) &&
        !strips.some(strip => regionOverlapsRect(strip.asphalt, dash))) box(g, dash, grain(0x7b786c));
  }
}

function roadClosure(parent, closure, index) {
  const { x, y, width, height, axis } = closure;
  const g = graphics(parent, `road-closure:${index}`);
  const across = axis === 'x' ? height : width;
  const depth = axis === 'x' ? width : height;
  const strip = (along, offset, thickness, length, color) => {
    if (axis === 'x') g.rect(x + along, y + offset, thickness, length).fill(color);
    else g.rect(x + offset, y + along, length, thickness).fill(color);
  };
  strip(depth * .10, 0, depth * .83, across, { color: 0x0b1118, alpha: .8 });
  const panels = Math.max(1, Math.ceil(across / 18));
  const spacing = across / panels;
  box(g, closureBody(closure), 0x2e2826);
  strip(depth * .27, 0, depth * .35, across, 0x966644);
  for (let i = 0; i < panels; i += 1) {
    const edge = (i + .12) * spacing;
    strip(depth * .18, edge, depth * .67, spacing * .19, 0x4c4841);
    strip(depth * .25, edge, depth * .42, spacing * .78, 0xe6a75a);
    strip(depth * .25, edge, depth * .14, spacing * .78, 0xffc27d);
    const points = [[.25, .29], [.25, .52], [.67, .70], [.67, .48]].flatMap(([along, across]) =>
      axis === 'x' ? [x + depth * along, y + edge + spacing * across] : [x + edge + spacing * across, y + depth * along]);
    g.poly(points).fill(0x51382d);
    strip(depth * .29, edge + spacing * .08, depth * .22, spacing * .07, 0xffdb9d);
  }
}

function closureFences(parent, fences) {
  if (!fences?.length) return;
  const g = graphics(parent, 'closure-sidewalk-fences');
  for (const { x, y, width, height, axis } of fences) {
    box(g, { x, y, width, height }, 0x363835);
    box(g, { x, y, width: axis === 'y' ? .65 : width, height: axis === 'x' ? .65 : height }, 0xb48961);
    const start = axis === 'x' ? x : y;
    const end = start + (axis === 'x' ? width : height);
    for (let along = start + 1; along + 1 < end; along += 17) {
      const post = axis === 'x' ? { x: along, y: y - .44, width: 1.8, height: 2.1 } :
        { x: x - .44, y: along, width: 2.1, height: 1.8 };
      box(g, post, 0x8f785f);
    }
  }
}

const center = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const midIn = (shapes, a, b) => shapes.some(shape => regionContains(shape, center(a, b)));
const strokeEdge = (graphics, from, to, style) => graphics.moveTo(from.x, from.y).lineTo(to.x, to.y).stroke(style);

function trimStreetEdges(edges, shapes) {
  if (!shapes.length) return edges;
  return edges.flatMap(({ edge, openings }) => {
    const { axis, across, from, to, line } = edge;
    return splitLine({ [axis]: from, [across]: line }, { [axis]: to, [across]: line }, shapes)
      .filter(([a, b]) => !midIn(shapes, a, b))
      .map(([a, b]) => ({ edge: { ...edge, from: a[axis], to: b[axis] }, openings }));
  });
}

function trimFences(fences, shapes) {
  if (!fences || !shapes.length) return fences;
  return fences.flatMap(fence => {
    const { axis } = fence;
    const size = axis === 'x' ? 'width' : 'height';
    const end = { ...fence, [axis]: fence[axis] + fence[size] };
    return splitLine(fence, end, shapes).filter(([a, b]) => !midIn(shapes, a, b))
      .map(([a, b]) => ({ ...fence, [axis]: a[axis], [size]: b[axis] - a[axis] }));
  });
}

function fillRegion(g, { points }, style) {
  g.poly(points.flatMap(({ x, y }) => [x, y])).fill(style);
}

function paintStripDetails(parent, map, strips, sidewalks) {
  const pavement = map.roads.map(rectangleRegion);
  const asphalt = strips.map(strip => strip.asphalt);
  const curb = graphics(parent, 'road-strip-curbs');
  const union = makePolygonSurface({ ground: [...pavement, ...asphalt] });
  for (const { from, to } of union.boundary()) {
    if (midIn(asphalt, from, to)) strokeEdge(curb, from, to, { color: 0x92918a, width: 1.65 });
  }
  const lines = graphics(parent, 'road-strip-lane-markings');
  for (const strip of strips) {
    const mergeAreas = strip.stations.length === 2 ? pavement : [];
    let distance = 0;
    for (let i = 1; i < strip.stations.length; i += 1) {
      const a = strip.stations[i - 1].center;
      const b = strip.stations[i].center;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const length = Math.hypot(dx, dy);
      const at = along => ({ x: a.x + dx * along / length, y: a.y + dy * along / length });
      for (let start = Math.floor(distance / 25) * 25 + 8; start < distance + length; start += 25) {
        const low = Math.max(start - distance, 0);
        const high = Math.min(start + 10 - distance, length);
        if (high <= low) continue;
        for (const [from, to] of splitLine(at(low), at(high), mergeAreas)) {
          if (!midIn(mergeAreas, from, to)) strokeEdge(lines, from, to, { width: 1, color: 0x9a8b71 });
        }
      }
      distance += length;
    }
  }
  const barriers = graphics(parent, 'road-strip-boundaries');
  for (const edge of physicsWalls(map)) {
    if (!edge.from || !midIn(sidewalks, edge.from, edge.to)) continue;
    const { from, to, nx, ny } = edge;
    const middle = center(from, to);
    const outside = { x: middle.x - nx * .02, y: middle.y - ny * .02 };
    const closesStreet = map.scenery.surroundings.some(road => inside(road, outside));
    strokeEdge(barriers, from, to, { color: 0x292f32, width: 3 });
    strokeEdge(barriers, from, to, { color: closesStreet ? 0xeca762 : 0x747470, width: 1.2 });
  }
}

function paintTrainingWall(g, wall, body, cap) {
  box(g, wall, body);
  const inset = Math.min(1.2, wall.width / 4, wall.height / 4);
  box(g, wall, cap, -inset);
  box(g, { ...wall, height: inset }, 0xb09b7b);
}

function paintWorksiteStock(g, wall, index) {
  const horizontal = wall.width >= wall.height;
  const x = wall.x + wall.width * (horizontal ? .37 + index * .11 : .5);
  const y = wall.y + wall.height * (horizontal ? .5 : .41 + index * .08);
  const stack = (along, across, length, depth, color) => box(g, horizontal ?
    { x: x + along, y: y + across, width: length, height: depth } :
    { x: x + across, y: y + along, width: depth, height: length }, color);
  stack(-10, -6, 23, 15, { color: 0x221f1c, alpha: .68 });
  if (index === 0) {
    for (const offset of [-6.4, -1.6, 3.2]) {
      stack(-11, offset, 21, 4, 0x384146);
      stack(-10.4, offset + .34, 18.4, 1.04, 0x83908f);
      stack(7.5, offset + .7, 2.45, 2.7, 0x222b2e);
    }
    for (const strap of [-5, 3]) stack(strap, -6.8, 1.2, 14.5, 0x5a4b3c);
  } else {
    stack(-11, -7, 21, 14.5, 0x393128);
    for (const offset of [-6.2, -2.7, .8, 4.3]) {
      stack(-10.3, offset, 19.5, 2.65, 0x8c704e);
      stack(-10.3, offset, 19.5, .52, 0xb49565);
    }
    if (index === 1) {
      for (const [along, across, length, depth] of [[-8.8, -5.3, 8.5, 9.5], [1.4, -3.2, 6.4, 7.5]]) {
        stack(along, across, length, depth, 0x534132);
        stack(along + .7, across + .6, length - 1.4, depth - 1.2, 0xaa8a5d);
        stack(along + 1.4, across + 2.5, length - 2.8, .72, 0x756144);
      }
    } else {
      stack(-8, -5, 14.5, 8.2, 0x6a5039);
      for (const offset of [-4.7, -2, .7]) stack(-8, offset, 14.5, .92, 0xc3a77a);
      for (const strap of [-5.3, 3.1]) stack(strap, -5.3, 1.28, 8.8, 0x474549);
    }
  }
}

function paintWorksite(g, wall, index, map) {
  box(g, wall, 0x302a26);
  const inset = Math.min(1.5, wall.width / 5, wall.height / 5);
  box(g, wall, grain([0x806950, 0x75624f, 0x6b5c4d][index % 3]), -inset);
  if (Math.min(wall.width, wall.height) < 28) return;

  const patch = [[.12, .61], [.50, .42], [.85, .60], [.77, .77], [.34, .82]];
  g.poly(patch.flatMap(([x, y]) => [wall.x + x * wall.width, wall.y + y * wall.height]))
    .fill({ color: index % 2 ? 0x393631 : 0x443a31, alpha: .41 });
  paintWorksiteStock(g, wall, index % 3);

  for (const { axis, across, length, depth, sign } of edges) {
    const from = wall[axis] + 1.5;
    const to = wall[axis] + wall[length] - 1.5;
    const line = wall[across] + (sign > 0 ? wall[depth] : 0);
    const edge = { axis, across, length, depth, sign, line };
    const band = (start, end, inset, thickness, color) =>
      box(g, edgeRect(edge, start, end, -inset - thickness, thickness), color);
    band(from, to, .6, 5.4, 0x403831);
    band(from, to, .6, 3.6, sign < 0 ? 0x847b6c : 0x6e665b);
    band(from, to, .6, .75, sign < 0 ? 0xa69b85 : 0x898171);
    for (let start = from + 5.5, panel = 0; start + 9 < to - 3; start += 18, panel += 1) {
      const lane = { [axis]: start + 4.5, [across]: line + sign * 2 };
      if ((panel + index) % 4 === 3 || !map.roads.some(road => inside(road, lane)) ||
          map.scenery.trainingWalls.some(other => inside(other, lane))) continue;
      band(start - .5, start + 9.5, 1.05, 2.8, 0x504035);
      band(start, start + 9, 1.12, 2.45, 0xe6a75a);
      const stripe = [[2.3, 1.12], [4.1, 1.12], [6.8, 3.57], [5, 3.57]];
      g.poly(stripe.flatMap(([offset, depth]) => {
        const point = { [axis]: start + offset, [across]: line - sign * depth };
        return [point.x, point.y];
      })).fill(0x51382d);
    }
  }
}

function paintGarage(parent, { id, entrance, floor, threshold, walls }) {
  const garage = group(parent, `garage:${id}`);
  const surface = graphics(garage, `garage-floor:${id}`);
  box(surface, floor, stone(0x4b5255));
  box(surface, threshold, stone(0x6c6660));
  const eastWest = entrance === 'east' || entrance === 'west';
  const { x, y, width, height } = floor;
  for (const side of [6, -6]) {
    const horizontal = side > 0 ? y + side : y + height + side;
    const vertical = side > 0 ? x + side : x + width + side;
    if (eastWest) surface.moveTo(x + 4, horizontal).lineTo(x + width - 4, horizontal);
    else surface.moveTo(vertical, y + 4).lineTo(vertical, y + height - 4);
  }
  surface.stroke({ color: 0xd3ba7d, width: .85, alpha: .72 });
  const shell = graphics(garage, `garage-walls:${id}`);
  for (const wall of walls) paintTrainingWall(shell, wall, 0x2e3539, 0x6f7472);
  const opening = graphics(garage, `garage-entrance:${id}`);
  const cross = eastWest ? threshold.height : threshold.width;
  const strip = eastWest ? { ...threshold, height: 1.6 } : { ...threshold, width: 1.6 };
  box(opening, strip, 0xdbad67);
  box(opening, eastWest ? { ...strip, y: strip.y + cross - 1.6 } : { ...strip, x: strip.x + cross - 1.6 }, 0xdbad67);
}

function world(parent, map) {
  const scene = group(parent, 'world-geometry');
  const drawWater = waterSurface(scene);
  const reflections = group(scene, 'canal-reflections');
  const { scenery } = map;
  const { streets, ground, blocks } = cityGeometry(scenery);
  const strips = scenery.roadStrips ?? [];
  const sidewalks = strips.map(strip => strip.sidewalk);
  const garageLots = scenery.garages.map(garage => garage.footprint);
  const occupiedLots = [...blocks, ...scenery.trainingWalls, ...garageLots];
  const portals = (map.canals ?? []).flatMap(canal => canal.crossings.flatMap(crossing => [
    { ...crossing.west, id: crossing.id, side: 'west' },
    { ...crossing.east, id: crossing.id, side: 'east' },
  ]));
  const banks = rectangles => perimeter(rectangles).map(edge => ({ edge, openings: bankOpenings(edge, portals) }));
  const shore = trimStreetEdges(banks(ground), sidewalks);
  const roadside = trimStreetEdges(banks(streets), sidewalks);
  const lots = graphics(scene, 'canal-blocks');
  // Paint the union so an intersecting street can never leave a seam across a lot.
  const paving = stone(0x4d5250);
  for (const lot of ground) box(lots, lot, paving);
  for (const sidewalk of sidewalks) fillRegion(lots, sidewalk, paving);
  for (const { edge, openings } of shore) {
    for (const solid of solidBankEdges(edge, openings)) seawall(lots, solid);
  }
  const roads = graphics(scene, 'roads-and-lighting');
  const verge = stone(0x646662);
  for (const road of streets) streetVerge(roads, road, verge, portals);
  for (const { edge, openings } of roadside) {
    for (const solid of solidBankEdges(edge, openings)) curb(roads, solid);
  }
  const context = graphics(scene, 'context-streets');
  const closed = grain(0x2a3742);
  for (const road of streets) box(context, road, closed);
  const pavement = graphics(scene, 'active-streets');
  const asphalt = grain(0x222b34);
  for (const road of map.roads) box(pavement, road, asphalt);
  for (const strip of strips) fillRegion(graphics(pavement, `road-strip:${strip.id}`), strip.asphalt, asphalt);
  const details = graphics(scene, 'street-details');
  for (const street of streets) {
    drawStreet(details, street, streets.filter(other => other !== street && overlaps(street, other, 6)), strips);
  }
  if (strips.length) paintStripDetails(scene, map, strips, sidewalks);
  for (const portal of portals) takeoffMarks(scene, portal);
  const landMask = graphics(scene, 'land-lighting-mask');
  for (const lot of ground) landMask.rect(lot.x, lot.y, lot.width, lot.height);
  for (const sidewalk of sidewalks) landMask.poly(sidewalk.points.flatMap(({ x, y }) => [x, y]));
  landMask.fill(0xffffff);
  const landLighting = group(scene, 'land-lighting');
  landLighting.mask = landMask;
  const shadows = graphics(landLighting, 'canal-cast-shadows');
  const spill = group(landLighting, 'local-light-spill');
  const relief = { shadows, spill };
  const lights = group(scene, 'street-lamp-spill');
  const poles = graphics(scene, 'street-lamp-fixtures');
  const lamps = [];
  for (const { edge, openings } of shore) shoreLights(edge, reflections, lights, poles, lamps, relief, openings);
  for (const { edge, openings } of roadside) {
    const { axis, across, from, to, line, sign } = edge;
    const offset = sign > 0 ? 46 : 0;
    for (let along = Math.ceil((from + 12 - offset) / 94) * 94 + offset; along < to - 12; along += 94) {
      if (openings.some(opening => along >= opening.from && along < opening.to)) continue;
      const { x, y } = { [axis]: along, [across]: line + sign * 5.2 };
      if (garageLots.some(lot => inside(lot, { x, y }))) continue;
      lamp(lights, poles, relief, x, y, { ...edge, sign: -sign });
      lamps.push({ x, y });
    }
  }
  const buildings = graphics(scene, 'canal-buildings');
  const foliage = group(scene, 'canal-foliage');
  const planters = graphics(foliage, 'canal-planters');
  blocks.forEach((block, index) => {
    const edge = facing(block, streets);
    building(buildings, shadows, spill, block, edge, lamps);
    plants(foliage, planters, shadows, block, edge, index, streets, occupiedLots, ground, lamps);
  });
  if (scenery.garages.length || scenery.trainingWalls.length) {
    const structures = group(scene, 'training-structures');
    for (const [index, wall] of scenery.trainingWalls.entries()) {
      paintWorksite(graphics(structures, `training-wall:${index}`), wall, index, map);
    }
    for (const garage of scenery.garages) paintGarage(structures, garage);
  }
  const closures = group(scene, 'road-closures');
  closureFences(closures, trimFences(scenery.fences, sidewalks));
  scenery.closures.forEach((closure, index) => roadClosure(closures, closure, index));
  const glints = reflections.children.filter(child => child.label === 'shore-lamp-shimmer');
  return (view, time = 0) => {
    drawWater(view, time);
    for (const [index, glint] of glints.entries()) glint.alpha = .33 + .12 * Math.sin(time * 2.3 + index * 2.1);
  };
}

export function car(parent, vehicle, label, police = false) {
  const node = group(parent, label);
  const g = graphics(node);
  const { width, length, color } = vehicle;
  glow(g, length * .67, 0, length * .91, 0xffd59a, .13);
  if (police) glow(g, 0, 0, length, 0x34a9e5, .23);
  g.roundRect(-length / 2 - 1, -width / 2 + 1.5, length + 3, width + 2, 4)
    .fill({ color: 0x080e1c, alpha: .8 });
  g.roundRect(-length / 2, -width / 2, length, width, 3).fill(color)
    .stroke({ color: 0xffffff, alpha: .4, width: .65 });
  g.rect(-length * .18, -width * .39, length * .42, width * .78).fill(0x132537);
  g.rect(-length * .12, -width * .36, length * .26, width * .72).fill(0x41516a);
  g.rect(length * .39, -width * .37, 2, 2).rect(length * .39, width * .2, 2, 2).fill(0xfff1b2);
  g.rect(-length * .46, -width * .35, 1.5, 1.8).rect(-length * .46, width * .2, 1.5, 1.8).fill(0xff7669);
  if (police) {
    g.rect(-1.9, -width * .35, 3.8, width * .35).fill(colors.pink);
    g.rect(-1.9, 0, 3.8, width * .35).fill(colors.aqua);
  }
  return node;
}

function liveCar(parent, vehicle, label, police = false, { flight = false, parkedPatrol = false, vehicleId } = {}) {
  const node = group(parent, label);
  const lamps = parkedPatrol || flight ? group(node, 'car-lights') : node;
  const { width, length } = vehicle;
  const head = length * .45;
  for (const side of [-1, 1]) {
    const y = side * width * .29;
    light(lamps, head + length * .50, y * 1.26, length * 1.86, width * .96, 0xca9a62, .24, side * .16);
    light(lamps, head + length * .22, y, length * .85, width * .55, 0xffd292, .43, side * .12);
    light(lamps, -head - 2.5, y, length * .48, width * .69, 0xce492f, .23);
  }
  if (police) {
    light(lamps, 0, -width * .80, length * 2.8, width * 2.4, 0xe12572, .53, -.19);
    light(lamps, 0, width * .80, length * 2.8, width * 2.4, 0x268cff, .59, .19);
    light(lamps, -length * .35, -width * 1.06, length * 1.55, width * 1.23, 0xfe3872, .28);
    light(lamps, length * .35, width * 1.06, length * 1.55, width * 1.23, 0x409cff, .32);
    sprite(lamps, materials().wet, 0, -width * .88, length * 1.87, width * 1.8, { tint: 0xff4d8d, alpha: .48 });
    sprite(lamps, materials().wet, 0, width * .88, length * 1.87, width * 1.8, { tint: 0x4eafff, alpha: .53 });
  }
  const shadow = light(node, -.9, 1.5, length * 1.60, width * 1.75, 0x070c13, .84);
  if (flight) {
    shadow.label = 'airborne-ground-shadow';
    const silhouette = graphics(node, 'airborne-shadow-silhouette');
    silhouette.ellipse(-.9, 1.5, length * .62, width * .65).fill({ color: 0x030812, alpha: .42 })
      .ellipse(-.9, 1.5, length * .48, width * .48).fill({ color: 0x030812, alpha: .52 });
    silhouette.alpha = 0;
  }
  const body = flight ? group(node, 'airborne-car-body') : node;
  if (vehicleId) catalogBody(body, vehicle, vehicleId, 'traffic-car-body');
  else paintProceduralCar(graphics(body, 'procedural-car-body'), vehicle, police, 0, !parkedPatrol);
  return node;
}

function paintProceduralCar(g, { width, length, color }, police, wear = 0, siren = true) {
  const head = length * .45;
  const nose = length * (.47 - .13 * wear);
  const buckle = length * (.04 + .13 * wear);
  g.clear();
  if (wear) {
    g.poly([-length * .50, -width * .34, -length * .38, -width * .52, length * .22, -width * .52,
      nose - buckle * .5, -width * .42, nose, -width * .11, nose - buckle, width * .12,
      nose - buckle * .35, width * .31, length * .20, width * .51,
      -length * .39, width * .52, -length * .50, width * .34])
      .fill(color).stroke({ color: 0x141820, alpha: .94, width: 1.2 });
  } else {
    g.roundRect(-length * .51, -width * .53, length * 1.02, width * 1.11, 3.1).fill(0x141820);
    g.roundRect(-length / 2, -width / 2, length, width, 3).fill(color)
      .stroke({ color: 0xffffff, alpha: .36, width: .55 });
    g.roundRect(-length * .38, -width * .43, length * .71, width * .86, 2).fill(police ? 0xa2bec7 : color);
  }
  g.poly([-length * .29, -width * .39, -length * .32, width * .39, -length * .15, width * .33,
    length * .12, width * .33, length * .27, width * .40, length * .30, -width * .40, length * .11, -width * .33,
    -length * .16, -width * .33]).fill(0x132735);
  g.poly([-length * .15, -width * .29, length * .12, -width * .28, length * .13, width * .30,
    -length * .15, width * .30]).fill(police ? 0x42637f : 0x364854);
  g.moveTo(-length * .32, -width * .44).lineTo(wear ? length * .19 : length * .33, -width * .44)
    .stroke({ color: 0xffffff, alpha: .46, width: .48 });
  g.moveTo(-length * .11, -width * .26).lineTo(length * .12, -width * .24)
    .stroke({ color: 0x9faeb6, alpha: .47, width: .55 });
  for (const side of [-1, 1]) {
    const y = side * width * .29;
    if (!wear) g.roundRect(head - 2.1, y - .88, 2.6, 1.76, .6).fill(0xffe5a8);
    g.roundRect(-head - .65, y - .85, 1.5, 1.7, .42).fill(0xfa714f);
  }
  if (wear) {
    g.poly([length * .23, -width * .35, nose - buckle * .32, -width * .35,
      nose - buckle * .12, -width * .13, nose - buckle * .88, width * .1,
      length * .24, width * .30, length * .30, width * .03]).fill({ color: 0x222631, alpha: .59 + .30 * wear });
    g.moveTo(length * .24, -width * .34).lineTo(nose - buckle * .59, -width * .10)
      .lineTo(length * .28, width * .13).stroke({ color: 0xb4b5af, alpha: .60, width: .55 });
    g.moveTo(nose - buckle * .48, -width * .36).lineTo(nose - buckle * .12, -width * .18)
      .stroke({ color: 0xffd49a, alpha: .68 - .34 * wear, width: 1.12 });
  }
  if (police) {
    g.roundRect(-2.2, -width * .41, 4.4, width * .82, 1).fill(0x26323b);
    g.rect(-1.55, -width * .38, 3.1, width * .36).fill(siren ? 0xff6799 : 0x774a61)
      .rect(-1.55, width * .02, 3.1, width * .36).fill(siren ? 0x5ac4ff : 0x48697b);
    g.rect(-1.15, -width * .34, .55, width * .67).fill({ color: 0xffffff, alpha: .75 });
  }
}

function damageAppearance(player, vehicle) {
  let procedural = player.getChildByLabel('procedural-car-body');
  const underside = group(player, 'car-lean-underside');
  player.setChildIndex(underside, player.getChildIndex(procedural));
  underside.visible = false;
  const contactShade = light(underside, 0, 0, vehicle.length, 1, 0x050913, 0);
  const sill = graphics(underside);
  let bodySprite;
  let previousDamage;
  let previousTexture;
  return (damage, motion) => {
    const stage = damage === vehicle.maxDamage ? 'healthy' : damage <= 1 ? 'critical' : 'damaged';
    const texture = vehicle === vehicles['city-hatchback'] ? getCityHatchbackTexture(stage) : undefined;
    if (damage !== previousDamage || texture !== previousTexture) {
      if (texture) {
        procedural?.destroy();
        procedural = undefined;
        const label = stage === 'healthy' ? 'city-hatchback-body' : `city-hatchback-${stage}-body`;
        if (!bodySprite) {
          bodySprite = sprite(player, texture, 0, 0, texture.width / cityHatchbackPixelsPerUnit,
            texture.height / cityHatchbackPixelsPerUnit, { label });
        } else {
          bodySprite.texture = texture;
          bodySprite.label = label;
        }
      } else {
        bodySprite?.destroy();
        bodySprite = undefined;
        procedural ??= graphics(player, 'procedural-car-body');
        procedural.label = stage === 'healthy' ? 'procedural-car-body' : `procedural-car-body-${stage}`;
        const wear = 1 - Math.max(0, damage) / vehicle.maxDamage;
        paintProceduralCar(procedural, vehicle, false, wear);
      }
      previousDamage = damage;
      previousTexture = texture;
    }
    const body = bodySprite ?? procedural;
    const scale = bodySprite ? 1 / cityHatchbackPixelsPerUnit : 1;
    body.position.set(motion.x, motion.y);
    body.scale.set(scale, scale * motion.scaleY);
    underside.visible = Math.abs(motion.lean) > .04;
    if (!underside.visible) return;

    // A narrow underside is exposed beside the lifted sill, above its separated contact shade.
    const strength = Math.abs(motion.lean);
    const side = Math.sign(motion.lean);
    const liftedEdge = motion.y + side * vehicle.width * .48 * motion.scaleY;
    contactShade.y = side * vehicle.width * .46;
    contactShade.height = 2 + 2.5 * strength;
    contactShade.alpha = .92 * strength;
    const step = .9 * strength;
    const top = Math.min(liftedEdge, liftedEdge + side * step);
    sill.clear().roundRect(-vehicle.length * .32, top, vehicle.length * .64, step, Math.min(.4, step / 2))
      .fill({ color: 0x141c25, alpha: strength * .94 });
    sill.moveTo(-vehicle.length * .25, liftedEdge + side * step * .56)
      .lineTo(vehicle.length * .26, liftedEdge + side * step * .56)
      .stroke({ color: 0x7d8a94, width: .38, alpha: strength * .54, cap: 'round' });
  };
}

let smokeTexture;
function hoodSmokeTexture() {
  if (smokeTexture) return smokeTexture;
  const tile = document.createElement('canvas');
  tile.width = tile.height = 48;
  const ctx = tile.getContext('2d');
  const pixels = ctx.createImageData(tile.width, tile.height);
  for (let y = 0; y < tile.height; y += 1) {
    for (let x = 0; x < tile.width; x += 1) {
      const u = (x + .5) / 24 - 1;
      const v = (y + .5) / 24 - 1;
      const cloud = Math.min(Math.hypot(u + .13, v - .10), .07 + Math.hypot(u - .16, v + .17));
      const grain = Math.sin(u * 13 + v * 3) * Math.cos(v * 11 - u * 4);
      const soft = Math.max(0, 1 - (cloud + grain * .049) / .80);
      const offset = (y * tile.width + x) * 4;
      pixels.data.set([255, 255, 255, 248 * soft ** .82 * (.92 + grain * .08)], offset);
    }
  }
  ctx.putImageData(pixels, 0, 0);
  smokeTexture = Texture.from(tile);
  return smokeTexture;
}

function engineSmoke(parent) {
  const cloud = group(parent, 'engine-smoke');
  cloud.visible = false;
  const puffs = Array.from({ length: 6 }, (_, index) =>
    sprite(cloud, hoodSmokeTexture(), 0, 0, 1, 1, { tint: 0x9ba5ad, label: `engine-smoke:${index}` }));
  return ({ elapsed, damage, vehicle }, player) => {
    const lost = vehicle.maxDamage - damage;
    cloud.visible = lost > 0;
    if (!cloud.visible) return;
    const strength = Math.min(1, lost / (vehicle.maxDamage - 1));
    const hood = vehicle.length * .42;
    const forwardX = Math.cos(player.heading);
    const forwardY = Math.sin(player.heading);
    const hoodX = player.x + forwardX * hood;
    const hoodY = player.y + forwardY * hood;
    const pace = Math.min(1, player.speed / vehicle.speed);
    const driftX = 4 + forwardX * (1 - pace) * 6 - Math.cos(player.travelHeading) * pace * 40;
    const driftY = -9 + forwardY * (1 - pace) * 6 - Math.sin(player.travelHeading) * pace * 40;
    const count = Math.ceil(2 + 4 * strength);
    for (const [index, puff] of puffs.entries()) {
      puff.visible = index < count;
      if (!puff.visible) continue;
      const age = (elapsed / (1.06 + .22 * strength) + index / count) % 1;
      const eddy = Math.sin(index * 2.4 + age * 3.8) * age * (4 + 3 * strength);
      const size = 6 + strength * 6 + age * (10 + strength * 12);
      puff.position.set(hoodX + age * driftX + eddy, hoodY + age * driftY + eddy * .32);
      puff.width = size * 1.18;
      puff.height = size;
      puff.alpha = (.76 + strength * .16) * Math.min(1, age * 10) * (1 - age) ** .75;
    }
  };
}

function tireSmoke(parent) {
  const cloud = group(parent, 'tire-smoke');
  const sprites = [];
  return puffs => {
    cloud.visible = puffs.length > 0;
    if (!cloud.visible) return;
    while (sprites.length < puffs.length) {
      sprites.push(sprite(cloud, hoodSmokeTexture(), 0, 0, 1, 1, {
        tint: 0xe1ebf0, label: `tire-smoke:${sprites.length}`,
      }));
    }
    for (const [index, particle] of sprites.entries()) {
      const puff = puffs[index];
      particle.visible = Boolean(puff);
      if (!puff) continue;
      particle.position.set(puff.x, puff.y);
      particle.width = puff.size * 1.08;
      particle.height = puff.size;
      particle.alpha = puff.alpha;
    }
  };
}

function worldTime(drive) {
  // The UI recreates the scene on pause and resize. Use simulation progress so repainting
  // the same drive state keeps the exact same reflection and wave phase.
  const { clearOfWall, incidentTime, player: { x, y, speed, heading }, patrol } = drive;
  const previous = animation.get(drive);
  let time = previous?.time ?? 0;
  if (previous) {
    const clearDelta = clearOfWall - previous.clearOfWall;
    if (clearDelta > 0) time += clearDelta;
    else if (clearDelta < 0 || incidentTime !== previous.incidentTime || x !== previous.x || y !== previous.y ||
      speed !== previous.speed || heading !== previous.heading || patrol?.x !== previous.patrolX || patrol?.y !== previous.patrolY) time += STEP;
  }
  animation.set(drive, { time, clearOfWall, incidentTime, x, y, speed, heading, patrolX: patrol?.x, patrolY: patrol?.y });
  return time;
}

function pose(node, point) {
  node.position.set(point.x, point.y);
  node.rotation = point.heading;
}

function paintTireMarks(surface, marks) {
  surface.clear();
  for (const [index, { tracks, strength }] of marks.entries()) {
    const alpha = (.44 + .39 * strength) * (.56 + .44 * (index + 1) / marks.length);
    for (const { start, end } of tracks) {
      surface.moveTo(start.x, start.y).lineTo(end.x, end.y)
        .stroke({ width: 1.75, color: 0x05080c, alpha, cap: 'round' });
    }
  }
}

function paintImpact(surface, impact) {
  surface.clear();
  surface.visible = Boolean(impact);
  if (!impact) return;
  const { x, y, age, duration, sparks } = impact;
  const fade = 1 - age / duration;
  surface.circle(x, y, 4 + age * 15).fill({ color: 0xff9f42, alpha: fade * fade * .32 });
  for (const [index, { vx, vy }] of sparks.entries()) {
    const travel = age + .015;
    const tail = Math.max(0, travel - .055);
    const headX = x + vx * travel;
    const headY = y + vy * travel;
    const tailX = x + vx * tail;
    const tailY = y + vy * tail;
    surface.moveTo(tailX, tailY).lineTo(headX, headY)
      .stroke({ width: 2.4, color: 0xff8c32, alpha: fade * .7, cap: 'round' });
    surface.moveTo(tailX, tailY).lineTo(headX, headY)
      .stroke({ width: 1.05, color: index % 2 ? 0xffcb63 : 0xfff0b0, alpha: fade, cap: 'round' });
  }
}

function paintBodyChips(surface, impact, paint) {
  surface.clear();
  surface.visible = Boolean(impact);
  if (!impact) return;
  const { x, y, nx, ny, age, duration, force } = impact;
  const energy = .82 + Math.min(1, (force - 70) / 60) * .30;
  for (let i = 0; i < 12; i += 1) {
    const lifetime = duration * (.76 + (i % 4) * .08);
    if (age >= lifetime) continue;
    const progress = age / lifetime;
    const travel = age + .012 + (i % 3) * .006;
    const spread = ((i * 7) % 12 - 5.5) / 5.5;
    const out = (34 + (i % 5) * 11) * travel * energy;
    const side = spread * (35 + (i % 3) * 13) * travel * energy;
    const groundX = x + nx * out - ny * side;
    const groundY = y + ny * out + nx * side;
    const hop = Math.sin(progress * Math.PI) * (3.8 + (i % 4) * 1.4);
    const accent = i % 3 === 1;
    const fade = (1 - progress) ** (accent ? .53 : .68);
    const size = (1.15 + i % 4 * .39) * (1 - progress * .32) * (accent ? 1.17 : 1);
    const spin = i * 2.4 + travel * (i % 2 ? -20 : 17);
    const ux = Math.cos(spin) * size;
    const uy = Math.sin(spin) * size;
    const screenY = groundY - hop;
    surface.ellipse(groundX, groundY, size, size * .48).fill({ color: 0x060a10, alpha: fade * .27 });
    surface.poly([
      groundX - ux, screenY - uy,
      groundX + ux * .7 + uy * .7, screenY + uy * .7 - ux * .7,
      groundX + ux * 1.15 - uy * .1, screenY + uy * 1.15 + ux * .1,
      groundX - uy * .78, screenY + ux * .78,
    ]).fill({ color: paint[i % paint.length], alpha: fade * .98 });
  }
}

export const markerTints = {
  pickup: colors.gold, wrench: 0x8cf3a4, paint: 0xff91cc, takeover: 0xbce4ff, destination: colors.aqua,
};

export function primaryGuidance(drive) {
  const { objective } = drive.segment;
  if (!drive.pickedUp && (objective.pickups || objective.pickup)) return 'pickup';
  if (objective.paintShop && !drive.paintVisited) return 'paint';
  if (objective.takeover && !drive.takeover) return 'takeover';
  return 'destination';
}

function marker(parent, point, kind, label) {
  const node = group(parent, label, point.x, point.y);
  const tint = markerTints[kind];
  const g = graphics(node);
  glow(g, 0, 0, markerGlowRadius, tint, .23);
  g.circle(0, 0, point.radius).stroke({ color: tint, alpha: .77, width: markerRingWidth });
  g.circle(0, 0, 10).fill(tint);
  if (kind === 'wrench') {
    graphics(node, 'icon:wrench').poly([-5, 3.5, -.7, -.8, -1.1, -3.3, 1.2, -5.3, 3.1, -5.1,
      1.2, -3.2, 2.9, -1.5, 5, -3.5, 5.1, -.9, 3.1, 1, .7, .5, -3.5, 5]).fill(colors.night);
  } else {
    const symbol = kind === 'paint' ? 'garage' : kind === 'takeover' ? 'damage' : kind;
    icon(node, symbol, 0, 0, 15, colors.night);
  }
  return node;
}

function catalogBody(parent, vehicle, vehicleId, label) {
  const texture = vehicleId === 'city-hatchback' && getCityHatchbackTexture('healthy');
  if (texture) sprite(parent, texture, 0, 0, vehicle.length, vehicle.width, { label });
  else paintProceduralCar(graphics(parent, label), vehicle, false);
}

function drawParkedCars(parent, cars) {
  if (!cars?.length) return undefined;
  const nodes = new Map();
  for (const parked of cars) {
    const vehicle = vehicles[parked.vehicleId];
    const node = group(parent, `parked-car:${parked.id}`);
    node.eventMode = 'none';
    light(node, -.9, 1.5, vehicle.length * 1.6, vehicle.width * 1.75, 0x070c13, .84);
    catalogBody(node, vehicle, parked.vehicleId, 'parked-car-body');
    pose(node, parked);
    nodes.set(parked.id, node);
  }
  return nodes;
}

function objectiveMarkers(parent, camera, drive, { width, height, overlays }) {
  const { objective } = drive.segment;
  const entries = [{ kind: 'destination', goal: objective.destination, suffix: 'destination' }];
  if (objective.pickups) {
    for (const goal of objective.pickups) entries.push({ kind: 'pickup', goal, suffix: `pickup:${goal.id}`, id: goal.id });
  } else if (objective.pickup) entries.push({ kind: 'pickup', goal: objective.pickup, suffix: 'pickup' });
  if (objective.wrench) entries.push({ kind: 'wrench', goal: objective.wrench, suffix: `wrench:${objective.wrench.id}` });
  if (objective.paintShop) entries.push({ kind: 'paint', goal: objective.paintShop, suffix: `paint:${objective.paintShop.id}` });
  const targetCar = objective.takeover && drive.map.parkedCars?.find(car => car.id === objective.takeover.parkedCarId);
  if (targetCar) entries.push({
    kind: 'takeover', goal: { ...targetCar, radius: objective.takeover.radius }, suffix: `takeover:${targetCar.id}`,
  });
  for (const entry of entries) {
    const { kind, goal, suffix } = entry;
    entry.mark = marker(camera, goal, kind, `world-${suffix}`);
    if (kind === 'wrench') continue;
    entry.cue = marker(parent, { x: 0, y: 0, radius: 12 }, kind, `edge-${suffix}`);
    entry.direction = graphics(entry.cue).poly([22, 0, 15, -5, 15, 5]).fill(markerTints[kind]);
  }
  let guided;
  return (shot, lead, reducedMotion, player, shake) => {
    const mandatory = primaryGuidance(drive);
    const presentation = { player, zoom: shot.zoom / shot.base.zoom };
    let next;
    let retained;
    for (const entry of entries) {
      const { kind, goal, mark, cue, id } = entry;
      const active = kind === 'wrench' ? !drive.wrenchUsed :
        kind === mandatory && (kind !== 'pickup' || id === undefined || !drive.collectedPickupIds.has(id));
      if (!active) {
        mark.visible = false;
        continue;
      }
      const { base, safe, reveal, view, zoom, edge, edgeScale } =
        driveShot(width, height, drive, goal, overlays, lead, reducedMotion, presentation);
      const x = (goal.x - base.view.x) * base.zoom;
      const y = (goal.y - base.view.y) * base.zoom;
      const inView = x >= reveal.left && x <= reveal.right && y >= reveal.top && y <= reveal.bottom;
      mark.visible = inView;
      if (inView) {
        const projectedX = (goal.x - view.x) * zoom + shake.x;
        const projectedY = (goal.y - view.y) * zoom + shake.y;
        mark.position.set(goal.x + (Math.min(safe.right, Math.max(safe.left, projectedX)) - projectedX) / zoom,
          goal.y + (Math.min(safe.bottom, Math.max(safe.top, projectedY)) - projectedY) / zoom);
      } else if (cue) {
        const candidate = { entry, edge, edgeScale, x, y };
        next ??= candidate;
        if (entry === guided) retained = candidate;
      }
    }
    const selected = retained ?? next;
    guided = selected?.entry;
    for (const entry of entries) if (entry.cue) entry.cue.visible = entry === guided;
    if (!selected) return;
    const { entry, edge: { left, right, top, bottom }, edgeScale, x, y } = selected;
    const centerX = (left + right) / 2;
    const centerY = (top + bottom) / 2;
    const dx = x - centerX;
    const dy = y - centerY;
    const trim = Math.min((right - centerX) / (Math.abs(dx) || .001), (bottom - centerY) / (Math.abs(dy) || .001));
    entry.cue.position.set(width / 2 + (centerX + dx * trim - width / 2) * edgeScale,
      height / 2 + (centerY + dy * trim - height / 2) * edgeScale);
    entry.direction.rotation = Math.atan2(dy, dx);
  };
}

export function liveWorld(parent, drive, width, height, overlays, loss = false) {
  graphics(parent, 'water-background').rect(0, 0, width, height).fill(waterColor);
  const grayscale = loss ? new ColorMatrixFilter() : null;
  if (grayscale) {
    grayscale.desaturate();
    parent.filters = [grayscale];
    parent.filterArea = new Rectangle(0, 0, width, height);
    parent.once('destroyed', () => grayscale.destroy());
  }
  const camera = group(parent, 'world-camera');
  const drawWater = world(camera, drive.map);
  const skid = graphics(camera, 'skid-marks');
  const drawTireSmoke = tireSmoke(camera);
  const drawProps = roadsideProps(camera, drive.map.scenery.props);
  const parkedCars = drawParkedCars(camera, drive.map.parkedCars);
  const traffic = drive.traffic && new Map(drive.traffic.map(({ id, vehicleId }) => [
    id, liveCar(camera, vehicles[vehicleId], `traffic:${id}`, false, { vehicleId }),
  ]));
  let lastMark;
  const drawSmoke = engineSmoke(camera);
  const { objective } = drive.segment;
  const showsMarkers = !loss;
  const drawMarkers = showsMarkers && (objective.pickups || objective.wrench || objective.paintShop || objective.takeover) &&
    objectiveMarkers(parent, camera, drive, { width, height, overlays });
  const kinds = !showsMarkers || drawMarkers ? [] : ['destination', ...(objective.pickup ? ['pickup'] : [])];
  const marks = Object.fromEntries(kinds.map(kind => [kind, marker(camera, objective[kind], kind, `world-${kind}`)]));
  const flight = drive.flightHeight !== undefined;
  let vehicle = drive.vehicle;
  let player;
  let liftedBody;
  let groundLights;
  let flightShadow;
  let drawBody;
  function addPlayer() {
    player = liveCar(camera, vehicle, 'player-car', false, { flight });
    liftedBody = flight && player.getChildByLabel('airborne-car-body');
    groundLights = flight && player.getChildByLabel('car-lights');
    flightShadow = flight && player.getChildByLabel('airborne-shadow-silhouette');
    drawBody = damageAppearance(liftedBody || player, vehicle);
  }
  addPlayer();
  const parkedPatrol = Boolean(drive.segment.patrol?.activation);
  const police = drive.patrol && liveCar(camera, patrolCar, 'patrol-car', true, { parkedPatrol });
  const patrolLights = parkedPatrol && police && police.getChildByLabel('car-lights');
  let lastPatrolActive;
  if (loss && police) camera.setChildIndex(player, camera.getChildIndex(police));
  const impact = graphics(camera, 'impact-sparks');
  impact.visible = false;
  const chips = graphics(camera, 'impact-body-chips');
  chips.visible = false;
  const hatchbackPaint = [0xde5812, 0xff6b25, 0xe25b13];
  let chipPaint = vehicle === vehicles['city-hatchback'] ? hatchbackPaint : [vehicle.color];
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const arrows = Object.fromEntries(kinds.map(kind => {
    const node = marker(parent, { x: 0, y: 0, radius: 12 }, kind, `edge-${kind}`);
    const direction = graphics(node).poly([22, 0, 15, -5, 15, 5]).fill(kind === 'pickup' ? colors.gold : colors.aqua);
    return [kind, { node, direction }];
  }));

  return (progress = 0) => {
    if (vehicle !== drive.vehicle) {
      const index = camera.getChildIndex(player);
      player.destroy({ children: true });
      vehicle = drive.vehicle;
      addPlayer();
      camera.setChildIndex(player, index);
      chipPaint = vehicle === vehicles['city-hatchback'] ? hatchbackPaint : [vehicle.color];
    }
    const taken = drive.takeover?.parkedCarId;
    if (taken && parkedCars?.has(taken)) {
      parkedCars.get(taken).destroy({ children: true });
      parkedCars.delete(taken);
    }
    const kind = primaryGuidance(drive);
    const goal = kind === 'pickup' ? objective.pickup ?? objective.destination : objective.destination;
    const presentation = drivePresentation(drive);
    const lead = !reducedMotion.matches && presentation ? presentation.lead : { x: 0, y: 0 };
    const shot = driveShot(width, height, drive, goal, overlays, lead, reducedMotion.matches, presentation);
    const { base, safe, reveal, edge, edgeScale } = shot;
    const frame = loss ? lossCameraShot(width, height, drive.player, shot, progress) : shot;
    const { zoom, view } = frame;
    if (grayscale) grayscale.alpha = frame.desaturation;
    const shake = impactCameraOffset(loss || drive.outcome ? null : drive.impact, width, reducedMotion.matches);
    camera.position.set(-view.x * zoom + shake.x, -view.y * zoom + shake.y);
    camera.scale.set(zoom);
    drawWater({ ...view, x: view.x - shake.x / zoom, y: view.y - shake.y / zoom }, worldTime(drive));
    drawProps(drive.propHits, drive.elapsed);
    for (const [id, point] of presentation?.props ?? drive.propPoses ?? []) {
      const view = camera.getChildByLabel(`roadside-prop:${id}`, true);
      if (view) pose(view, point);
    }
    const newestMark = drive.skidMarks.at(-1);
    if (newestMark !== lastMark) {
      paintTireMarks(skid, drive.skidMarks);
      lastMark = newestMark;
    }
    if (drive.impact || impact.visible) paintImpact(impact, drive.impact);
    if (drive.impact || chips.visible) paintBodyChips(chips, drive.impact, chipPaint);
    const motion = readCarMotion(drive, reducedMotion.matches);
    drawTireSmoke(motion.puffs);
    const playerPose = presentation?.player ?? drive.player;
    pose(player, playerPose);
    const lift = presentation?.flightHeight ?? drive.flightHeight ?? 0;
    if (liftedBody) {
      // Keep the camera and shadow on the ground pose while only the car lifts.
      liftedBody.position.set(-Math.sin(playerPose.heading) * lift, -Math.cos(playerPose.heading) * lift);
      groundLights.alpha = Math.max(0, 1 - lift / 16);
      flightShadow.alpha = Math.min(1, lift / 8);
    }
    drawSmoke(drive, lift ? { ...playerPose, y: playerPose.y - lift } : playerPose);
    drawBody(drive.damage, motion);
    if (traffic) {
      for (const actor of presentation?.traffic ?? drive.traffic) pose(traffic.get(actor.id), actor.current);
    }
    for (const [id, point] of presentation?.parked ?? drive.parkedPoses ?? []) {
      const view = parkedCars?.get(id);
      if (view) pose(view, point);
    }
    if (police) {
      police.visible = Boolean(drive.patrol);
      if (drive.patrol) pose(police, presentation?.patrol ?? drive.patrol);
      if (patrolLights && lastPatrolActive !== drive.patrolActive) {
        patrolLights.visible = drive.patrolActive;
        paintProceduralCar(police.getChildByLabel('procedural-car-body'), patrolCar, true, 0, drive.patrolActive);
        lastPatrolActive = drive.patrolActive;
      }
    }
    if (!showsMarkers) return;
    if (drawMarkers) {
      drawMarkers(shot, lead, reducedMotion.matches, playerPose, shake);
      return;
    }
    for (const entry of kinds) {
      marks[entry].visible = entry === kind;
      arrows[entry].node.visible = false;
    }
    const x = (goal.x - base.view.x) * base.zoom;
    const y = (goal.y - base.view.y) * base.zoom;
    if (x >= reveal.left && x <= reveal.right && y >= reveal.top && y <= reveal.bottom) {
      // The reveal accounts for the closest zoom. Only transient lead and shake can move beyond this clearance.
      const projectedX = (goal.x - view.x) * zoom + shake.x;
      const projectedY = (goal.y - view.y) * zoom + shake.y;
      const shiftX = Math.min(safe.right, Math.max(safe.left, projectedX)) - projectedX;
      const shiftY = Math.min(safe.bottom, Math.max(safe.top, projectedY)) - projectedY;
      marks[kind].position.set(goal.x + shiftX / zoom, goal.y + shiftY / zoom);
      return;
    }
    marks[kind].visible = false;
    const { left, right, top, bottom } = edge;
    const centerX = (left + right) / 2;
    const centerY = (top + bottom) / 2;
    const dx = x - centerX;
    const dy = y - centerY;
    const trim = Math.min((right - centerX) / (Math.abs(dx) || .001), (bottom - centerY) / (Math.abs(dy) || .001));
    const { node, direction } = arrows[kind];
    node.visible = true;
    // Project the edge cue into the current zoom so it meets the road marker as the goal enters the reveal area.
    node.position.set(width / 2 + (centerX + dx * trim - width / 2) * edgeScale,
      height / 2 + (centerY + dy * trim - height / 2) * edgeScale);
    direction.rotation = Math.atan2(dy, dx);
  };
}

export function teachingView(parent, map, segment, vehicle, x, y, size) {
  const inset = group(parent, 'teaching-inset', x, y);
  const crop = graphics(inset).roundRect(0, 0, size, size, 6).fill(0xffffff);
  const image = inset.addChild(new Container({ label: 'lesson-world' }));
  image.mask = crop;
  graphics(image).rect(0, 0, size, size).fill(waterColor);
  const camera = group(image, 'lesson-camera');
  const { spawn, objective } = segment;
  const focus = objective.pickups?.[0] ?? objective.pickup ?? objective.destination;
  const zoom = Math.min(size / (Math.abs(spawn.x - focus.x) + 100), size / (Math.abs(spawn.y - focus.y) + 86), 1.15);
  const view = {
    x: (spawn.x + focus.x) / 2 - size / (zoom * 2),
    y: (spawn.y + focus.y) / 2 - size / (zoom * 2),
    width: size / zoom, height: size / zoom,
  };
  camera.scale.set(zoom);
  camera.position.set(-view.x * zoom, -view.y * zoom);
  world(camera, map)(view);
  marker(camera, focus, focus === objective.destination ? 'destination' : 'pickup', 'lesson-goal');
  if (segment.patrol) {
    const { startGap, activation } = segment.patrol;
    const patrol = liveCar(camera, patrolCar, 'lesson-patrol', true, { parkedPatrol: Boolean(activation) });
    if (activation) patrol.getChildByLabel('car-lights').visible = false;
    pose(patrol, activation?.spawn ?? {
      x: spawn.x - Math.cos(spawn.heading) * startGap,
      y: spawn.y - Math.sin(spawn.heading) * startGap, heading: spawn.heading,
    });
  }
  pose(liveCar(camera, vehicle, 'lesson-car'), spawn);
}
