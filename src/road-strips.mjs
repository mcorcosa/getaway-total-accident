const epsilon = 1e-8;
const edgeError = .08;
export const sidewalkWidth = 12;

const delta = (a, b) => ({ x: b.x - a.x, y: b.y - a.y });
const mix = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const cross = (a, b) => a.x * b.y - a.y * b.x;
const dot = (a, b) => a.x * b.x + a.y * b.y;
const magnitude = a => Math.hypot(a.x, a.y);
const scale = (a, k) => ({ x: a.x * k, y: a.y * k });

export function rectangleRegion({ x, y, width, height }) {
  return region([{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }]);
}

function box(points) {
  return {
    minX: Math.min(...points.map(p => p.x)), maxX: Math.max(...points.map(p => p.x)),
    minY: Math.min(...points.map(p => p.y)), maxY: Math.max(...points.map(p => p.y)),
  };
}

function boxesTouch(a, b) {
  return a.minX <= b.maxX + epsilon && a.maxX + epsilon >= b.minX &&
    a.minY <= b.maxY + epsilon && a.maxY + epsilon >= b.minY;
}

function inBox(bounds, p) {
  return p.x >= bounds.minX - epsilon && p.x <= bounds.maxX + epsilon &&
    p.y >= bounds.minY - epsilon && p.y <= bounds.maxY + epsilon;
}

function region(points) {
  const edges = points.map((a, i) => {
    const b = points[(i + 1) % points.length];
    return { a, b, bounds: box([a, b]) };
  });
  return { points, edges, bounds: box(points) };
}

export function regionContains(shape, p) {
  if (!inBox(shape.bounds, p)) return false;
  let inside = false;
  for (const { a, b, bounds } of shape.edges) {
    if (inBox(bounds, p) && Math.abs(cross(delta(a, b), delta(a, p))) <= epsilon) return true;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}

function intersectionParameters(a, b, c, d) {
  const ab = delta(a, b);
  const cd = delta(c, d);
  const offset = delta(a, c);
  const determinant = cross(ab, cd);
  if (Math.abs(determinant) > epsilon) {
    const t = cross(offset, cd) / determinant;
    const u = cross(offset, ab) / determinant;
    return t >= -epsilon && t <= 1 + epsilon && u >= -epsilon && u <= 1 + epsilon ? [t] : [];
  }
  if (Math.abs(cross(offset, ab)) > epsilon || dot(ab, ab) < epsilon) return [];
  return [dot(offset, ab), dot(delta(a, d), ab)].map(value => value / dot(ab, ab));
}

function fractions(a, b, shapes) {
  const bounds = box([a, b]);
  const hits = [0, 1];
  for (const shape of shapes) {
    if (!boxesTouch(bounds, shape.bounds)) continue;
    for (const edge of shape.edges) {
      if (boxesTouch(bounds, edge.bounds)) hits.push(...intersectionParameters(a, b, edge.a, edge.b));
    }
  }
  return hits.filter(t => t >= 0 && t <= 1).sort((a, b) => a - b)
    .filter((t, i, sorted) => !i || t - sorted[i - 1] > epsilon);
}

export function splitLine(a, b, shapes) {
  return fractions(a, b, shapes).slice(1).map((t, i, ends) =>
    [mix(a, b, ends[i - 1] ?? 0), mix(a, b, t)]);
}

export function regionOverlapsRect(shape, rect) {
  const other = rectangleRegion(rect);
  return boxesTouch(shape.bounds, other.bounds) &&
    (shape.points.some(p => inBox(other.bounds, p)) ||
     other.points.some(p => regionContains(shape, p)) ||
     shape.edges.some(({ a, b, bounds }) => other.edges.some(edge =>
       boxesTouch(bounds, edge.bounds) && intersectionParameters(a, b, edge.a, edge.b).length)));
}

function simple(shape) {
  return shape.edges.every(({ a, b, bounds }, index) => shape.edges.slice(index + 2).every((edge, offset) =>
    (index === 0 && offset === shape.edges.length - 3) || !boxesTouch(bounds, edge.bounds) ||
    !intersectionParameters(a, b, edge.a, edge.b).some(t => t >= -epsilon && t <= 1 + epsilon)));
}

// Evaluate the actual cubic and its offset. Subdivision bounds the chord error of both curb lines.
export function compileRoadStrip({ id, width, centerline: [a, b, c, d] }) {
  const velocity = [delta(a, b), delta(b, c), delta(c, d)].map(v => scale(v, 3));
  const [v0, v1, v2] = velocity;
  const h0 = scale(delta(v0, v1), 2);
  const h1 = scale(delta(v1, v2), 2);
  const acceleration = Math.max(magnitude(h0), magnitude(h1));
  const jerk = magnitude(delta(h0, h1));
  const halfWidth = width / 2;
  const outerWidth = halfWidth + sidewalkWidth;
  const atVelocity = t => mix(mix(v0, v1, t), mix(v1, v2, t), t);
  function at(t) {
    const center = mix(mix(mix(a, b, t), mix(b, c, t), t), mix(mix(b, c, t), mix(c, d, t), t), t);
    const v = atVelocity(t);
    const speed = magnitude(v);
    if (speed <= epsilon) throw new Error('the centerline must have nonzero tangents');
    return { center, normal: { x: -v.y / speed, y: v.x / speed } };
  }
  const stations = [at(0)];
  function sample(low, high, depth) {
    const span = high - low;
    const mid = (low + high) / 2;
    const minSpeed = magnitude(atVelocity(mid)) - acceleration * span / 2;
    const maxTurn = acceleration / minSpeed ** 2;
    const offsetAcceleration = acceleration + outerWidth * (jerk / minSpeed + 4 * maxTurn * acceleration);
    const safeOffset = minSpeed > epsilon && maxTurn * outerWidth < .98;
    if (safeOffset && offsetAcceleration * span ** 2 / 8 <= edgeError) {
      stations.push(at(high));
    } else {
      if (depth >= 10) throw new Error('the curve is too tight or has a degenerate tangent');
      sample(low, mid, depth + 1);
      sample(mid, high, depth + 1);
    }
  }
  sample(0, 1, 0);
  function outline(offset) {
    const side = side => stations.map(({ center, normal }) =>
      ({ x: center.x + normal.x * offset * side, y: center.y + normal.y * offset * side }));
    return region([...side(-1), ...side(1).reverse()]);
  }
  const asphalt = outline(halfWidth);
  const sidewalk = outline(outerWidth);
  if (!simple(sidewalk)) throw new Error('the strip crosses itself');
  return { id, stations, asphalt, sidewalk, ends: [a, d] };
}

export function makePolygonSurface({ ground, solid = [], closed = [], openings = [] }) {
  const shapes = [...ground, ...solid, ...closed, ...openings];
  const has = (regions, p) => regions.some(shape => regionContains(shape, p));
  const contains = p => has(ground, p) && !has(solid, p) && (!has(closed, p) || has(openings, p));
  let edges;
  function boundary() {
    if (edges) return edges;
    const seen = new Set();
    edges = [];
    for (const shape of shapes) {
      for (const edge of shape.edges) {
        const { a, b } = edge;
        const direction = delta(a, b);
        const length = magnitude(direction);
        if (length <= epsilon) continue;
        const normal = { x: -direction.y / length, y: direction.x / length };
        for (const [from, to] of splitLine(a, b, shapes)) {
          if (magnitude(delta(from, to)) < epsilon) continue;
          const middle = mix(from, to, .5);
          const inward = contains({ x: middle.x + normal.x * .0001, y: middle.y + normal.y * .0001 });
          const outward = contains({ x: middle.x - normal.x * .0001, y: middle.y - normal.y * .0001 });
          if (inward === outward) continue;
          const key = [from, to].map(p => `${p.x.toFixed(7)},${p.y.toFixed(7)}`).sort().join('/');
          if (seen.has(key)) continue;
          seen.add(key);
          edges.push({ from, to, nx: inward ? normal.x : -normal.x, ny: inward ? normal.y : -normal.y });
        }
      }
    }
    return edges;
  }
  return {
    contains, boundary,
    line(from, to) {
      return contains(from) && contains(to) &&
        splitLine(from, to, shapes).every(([a, b]) => contains(b) && contains(mix(a, b, .5)));
    },
  };
}
