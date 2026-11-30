import { vehicles } from './vehicles.mjs';
import { prepareTraffic } from './traffic.mjs';
import { compileRoadStrip, regionOverlapsRect } from './road-strips.mjs';
import { behind, bodyFits, canalGeometry, garageGeometry, inside, makeMap, onRoad, propFootprints, roadLine, withParkedCars } from './world.mjs';

function check(condition, path, message) {
  if (!condition) throw new Error(`${path}: ${message}`);
}

function object(value, path) {
  check(value && typeof value === 'object' && !Array.isArray(value), path, 'expected an object');
}

function array(value, path, min = 0) {
  check(Array.isArray(value) && value.length >= min, path, `expected an array with at least ${min} entries`);
}

function string(value, path) {
  check(typeof value === 'string' && value.trim().length > 0, path, 'expected nonempty text');
}

function id(value, path) {
  check(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value),
    path, 'expected an ID using letters, numbers, dots, hyphens or underscores');
}

function unique(value, alreadySeen, path) {
  check(!alreadySeen.has(value), path, `duplicate ID "${value}"`);
  alreadySeen.add(value);
}

function number(value, path) {
  check(Number.isFinite(value), path, 'expected a finite number');
}

function positive(value, path) {
  number(value, path);
  check(value > 0, path, 'expected a positive number');
}

function integer(value, path, min) {
  check(Number.isSafeInteger(value) && value >= min, path, `expected a whole number of at least ${min}`);
}

function point(value, path) {
  object(value, path);
  number(value.x, `${path}.x`);
  number(value.y, `${path}.y`);
}

function rectangle(value, path) {
  point(value, path);
  positive(value.width, `${path}.width`);
  positive(value.height, `${path}.height`);
  number(value.x + value.width, `${path} right edge`);
  number(value.y + value.height, `${path} bottom edge`);
}

function optionalArray(value, path) {
  if (value === undefined) return [];
  array(value, path);
  return value;
}

function validateGarage(garage, path, garageIds) {
  rectangle(garage, path);
  id(garage.id, `${path}.id`);
  unique(garage.id, garageIds, `${path}.id`);
  check(['north', 'east', 'south', 'west'].includes(garage.entrance), `${path}.entrance`,
    'expected north, east, south or west');
  positive(garage.openingWidth, `${path}.openingWidth`);
  const entranceSpan = garage.entrance === 'east' || garage.entrance === 'west' ? garage.height : garage.width;
  check(garage.openingWidth <= entranceSpan, `${path}.openingWidth`, 'must fit on the entrance side');
  const { floor } = garageGeometry(garage);
  check(floor.width > 0 && floor.height > 0, path, 'garage walls must leave a positive interior and opening');
}

function validateCanalPortal(portal, path, canal, crossing, side) {
  object(portal, path);
  number(portal.takeoffX, `${path}.takeoffX`);
  const west = side === 'west';
  const eastBank = canal.x + canal.width;
  const run = west ? canal.x - portal.takeoffX : portal.takeoffX - eastBank;
  check(Number.isFinite(run) && run > 0, `${path}.takeoffX`, `place takeoff on the dry ${side} bank`);

  const { landing } = portal;
  const landingPath = `${path}.landing`;
  rectangle(landing, landingPath);
  const right = landing.x + landing.width;
  const touchesOppositeBank = west ? landing.x === eastBank && right > eastBank :
    right === canal.x && landing.x < canal.x;
  check(touchesOppositeBank, landingPath, 'place the dry landing flush with the opposite bank');
  check(landing.y <= crossing.y - crossing.approachHalfWidth &&
    landing.y + landing.height >= crossing.y + crossing.approachHalfWidth, landingPath,
    'landing must cover the full approach width');
}

function validateCanal(canal, path, canalIds, crossingIds) {
  rectangle(canal, path);
  const bottom = canal.y + canal.height;
  check(canal.x + canal.width > canal.x && bottom > canal.y, path, 'canal must span a positive area');
  id(canal.id, `${path}.id`);
  unique(canal.id, canalIds, `${path}.id`);
  array(canal.crossings, `${path}.crossings`);
  canal.crossings.forEach((crossing, index) => {
    const crossingPath = `${path}.crossings[${index}]`;
    object(crossing, crossingPath);
    id(crossing.id, `${crossingPath}.id`);
    unique(crossing.id, crossingIds, `${crossingPath}.id`);
    number(crossing.y, `${crossingPath}.y`);
    check(crossing.y > canal.y && crossing.y < bottom, `${crossingPath}.y`, 'place the crossing axis inside the canal');
    positive(crossing.approachHalfWidth, `${crossingPath}.approachHalfWidth`);
    const north = crossing.y - crossing.approachHalfWidth;
    const south = crossing.y + crossing.approachHalfWidth;
    check(north > canal.y && north < crossing.y && south > crossing.y && south < bottom,
      `${crossingPath}.approachHalfWidth`, 'the approach must fit inside the canal ends');
    validateCanalPortal(crossing.west, `${crossingPath}.west`, canal, crossing, 'west');
    validateCanalPortal(crossing.east, `${crossingPath}.east`, canal, crossing, 'east');
  });
  const { banks } = canalGeometry(canal);
  for (const [side, bank] of Object.entries(banks)) {
    check(bank.shore.length === canal.crossings.length + 1, `${path}.crossings`,
      `leave solid ${side} shore between the openings and at both canal ends`);
  }
}

export function validateWorld(world) {
  const root = 'world.json';
  object(world, root);
  check(world.version === 1, `${root}.version`, 'expected version 1');
  array(world.pieces, `${root}.pieces`, 1);
  const pieceIds = new Set();
  const wallOnlyIds = new Set();
  const stripPieceIds = new Set();
  const stripIds = new Set();
  const nodes = new Map();
  const propIds = new Set();
  const garageIds = new Set();
  const canalIds = new Set();
  const crossingIds = new Set();
  const links = [];
  world.pieces.forEach((piece, index) => {
    const path = `${root}.pieces[${index}]`;
    object(piece, path);
    id(piece.id, `${path}.id`);
    unique(piece.id, pieceIds, `${path}.id`);
    rectangle(piece.bounds, `${path}.bounds`);
    if (piece.activeOnly !== undefined) {
      check(typeof piece.activeOnly === 'boolean', `${path}.activeOnly`, 'expected true or false');
    }
    array(piece.roads, `${path}.roads`, piece.activeOnly === true ? 0 : 1);
    piece.roads.forEach((road, i) => rectangle(road, `${path}.roads[${i}]`));
    const strips = optionalArray(piece.roadStrips, `${path}.roadStrips`);
    if (strips.length) {
      check(piece.activeOnly === true, `${path}.activeOnly`, 'pieces with road strips must be active-only');
      stripPieceIds.add(piece.id);
    }
    strips.forEach((strip, i) => {
      const field = `${path}.roadStrips[${i}]`;
      object(strip, field);
      id(strip.id, `${field}.id`);
      unique(strip.id, stripIds, `${field}.id`);
      positive(strip.width, `${field}.width`);
      array(strip.centerline, `${field}.centerline`, 4);
      check(strip.centerline.length === 4, `${field}.centerline`, 'expected four cubic control points');
      strip.centerline.forEach((control, j) => point(control, `${field}.centerline[${j}]`));
      let geometry;
      try {
        geometry = compileRoadStrip(strip);
      } catch (error) {
        throw new Error(`${field}: ${error.message}`, { cause: error });
      }
      check(geometry.asphalt.points.every(p => inside(piece.bounds, p)), field, 'asphalt outline must fit the piece bounds');
    });
    const obstacles = optionalArray(piece.obstacles, `${path}.obstacles`);
    if (piece.roads.length === 0 && !strips.length) {
      check(obstacles.length > 0, `${path}.obstacles`, 'an active-only piece without roads needs at least one obstacle');
      wallOnlyIds.add(piece.id);
    }
    obstacles.forEach((obstacle, i) => rectangle(obstacle, `${path}.obstacles[${i}]`));
    optionalArray(piece.garages, `${path}.garages`).forEach((garage, i) =>
      validateGarage(garage, `${path}.garages[${i}]`, garageIds));
    const canalsPath = `${path}.canals`;
    const canals = optionalArray(piece.canals, canalsPath);
    check(canals.length === 0 || (piece.activeOnly === true && piece.roads.length > 0), canalsPath,
      'a canal requires an active-only piece with roads');
    canals.forEach((canal, i) => validateCanal(canal, `${canalsPath}[${i}]`, canalIds, crossingIds));
    optionalArray(piece.props, `${path}.props`).forEach((prop, i) => {
      const propPath = `${path}.props[${i}]`;
      point(prop, propPath);
      check(typeof prop.id === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(prop.id), `${propPath}.id`,
        'expected a lowercase ID using letters, digits and single hyphens');
      unique(prop.id, propIds, `${propPath}.id`);
      check(Object.hasOwn(propFootprints, prop.kind), `${propPath}.kind`, 'expected tree, bush, mailbox or trash-can');
      if (prop.heading !== undefined) number(prop.heading, `${propPath}.heading`);
    });
    optionalArray(piece.navNodes, `${path}.navNodes`).forEach((node, i) => {
      const nodePath = `${path}.navNodes[${i}]`;
      point(node, nodePath);
      id(node.id, `${nodePath}.id`);
      check(!nodes.has(node.id), `${nodePath}.id`, `duplicate ID "${node.id}"`);
      nodes.set(node.id, { node, pieceId: piece.id });
    });
    optionalArray(piece.navLinks, `${path}.navLinks`).forEach((link, i) => {
      const linkPath = `${path}.navLinks[${i}]`;
      check(Array.isArray(link) && link.length === 2, linkPath, 'expected two navigation node IDs');
      link.forEach(value => id(value, linkPath));
      check(link[0] !== link[1], linkPath, 'link must connect two different nodes');
      links.push({ link, path: linkPath, pieceId: piece.id });
    });
  });
  // A mission-only wall can close a shared link. Include it for graph entries that require that piece.
  const sharedPieceIds = [...pieceIds].filter(pieceId => !wallOnlyIds.has(pieceId) && !stripPieceIds.has(pieceId));
  const sharedMap = makeMap(world, sharedPieceIds);
  const navigationMaps = new Map();
  function navigationMap(...owners) {
    const extras = [...new Set(owners.filter(pieceId => wallOnlyIds.has(pieceId) || stripPieceIds.has(pieceId)))].sort();
    if (!extras.length) return sharedMap;
    const key = extras.join('/');
    if (!navigationMaps.has(key)) navigationMaps.set(key, makeMap(world, [...sharedPieceIds, ...extras]));
    return navigationMaps.get(key);
  }
  for (const { node, pieceId } of nodes.values()) {
    check(onRoad(navigationMap(pieceId), node), `${root} navigation node "${node.id}"`, 'place the node on drivable road');
  }
  for (const { link: [a, b], path, pieceId } of links) {
    const from = nodes.get(a);
    const to = nodes.get(b);
    check(from && to, path, `unknown navigation node in "${a}" → "${b}"`);
    const map = navigationMap(pieceId, from.pieceId, to.pieceId);
    check(roadLine(map, from.node, to.node), path, `"${a}" → "${b}" leaves drivable road`);
  }
  return world;
}

function target(value, path, map) {
  point(value, path);
  positive(value.radius, `${path}.radius`);
  check(onRoad(map, value), path, 'place the target center on drivable road');
}

function namedTarget(value, path, map, ids) {
  target(value, path, map);
  id(value.id, `${path}.id`);
  unique(value.id, ids, `${path}.id`);
}

function validateBriefingAndPayout(segment, path) {
  string(segment.flavour, `${path}.flavour`);
  string(segment.instructions, `${path}.instructions`);
  integer(segment.payout, `${path}.payout`, 1);
}

function validateSegment(segment, path, map) {
  object(segment, path);
  validateBriefingAndPayout(segment, path);
  point(segment.spawn, `${path}.spawn`);
  number(segment.spawn.heading, `${path}.spawn.heading`);
  check(onRoad(map, segment.spawn), `${path}.spawn`, 'place the spawn on drivable road');
  const objective = segment.objective;
  object(objective, `${path}.objective`);
  check(objective.kind === 'delivery' || objective.kind === 'pickup-delivery',
    `${path}.objective.kind`, 'expected "delivery" or "pickup-delivery"');
  target(objective.destination, `${path}.objective.destination`, map);
  const targetIds = new Set();
  if (objective.kind === 'pickup-delivery') {
    if (objective.pickups === undefined) {
      target(objective.pickup, `${path}.objective.pickup`, map);
    } else {
      const pickupsPath = `${path}.objective.pickups`;
      check(objective.pickup === undefined, pickupsPath, 'use pickup or pickups');
      array(objective.pickups, pickupsPath, 1);
      objective.pickups.forEach((pickup, i) => namedTarget(pickup, `${pickupsPath}[${i}]`, map, targetIds));
    }
  } else {
    check(objective.pickup === undefined, `${path}.objective.pickup`, 'only pickup-delivery can have a pickup');
    check(objective.pickups === undefined, `${path}.objective.pickups`, 'only pickup-delivery can have pickups');
  }
  if (objective.wrench !== undefined) namedTarget(objective.wrench, `${path}.objective.wrench`, map, targetIds);
  if (objective.paintShop !== undefined) {
    check(segment.patrol !== undefined, `${path}.objective.paintShop`, 'a paint shop requires a pursuit');
    namedTarget(objective.paintShop, `${path}.objective.paintShop`, map, targetIds);
  }
  if (segment.patrol !== undefined) {
    const patrolPath = `${path}.patrol`;
    object(segment.patrol, patrolPath);
    for (const key of ['speed', 'captureRadius', 'captureSeconds']) {
      positive(segment.patrol[key], `${patrolPath}.${key}`);
    }
    const { activation } = segment.patrol;
    if (activation !== undefined) {
      validatePatrolPass(activation, `${patrolPath}.activation`, map);
      check(segment.patrol.startGap === undefined, `${patrolPath}.startGap`, 'use a pass spawn or a starting gap');
      return;
    }
    positive(segment.patrol.startGap, `${patrolPath}.startGap`);
    check(segment.patrol.startGap > segment.patrol.captureRadius, patrolPath, 'spawn gap must exceed capture radius');
    const patrolSpawn = behind(segment.spawn, segment.patrol.startGap);
    check(roadLine(map, patrolSpawn, segment.spawn), patrolPath,
      'provide continuous drivable road behind the player for the patrol starting gap');
  }
}

function validatePatrolPass(pass, path, map) {
  object(pass, path);
  check(pass.kind === 'pass', `${path}.kind`, 'expected "pass"');
  point(pass.spawn, `${path}.spawn`);
  number(pass.spawn.heading, `${path}.spawn.heading`);
  check(onRoad(map, pass.spawn), `${path}.spawn`, 'place the parked patrol on drivable road');
  check(['x', 'y'].includes(pass.axis), `${path}.axis`, 'expected x or y');
  number(pass.coordinate, `${path}.coordinate`);
  check(pass.direction === -1 || pass.direction === 1, `${path}.direction`, 'expected -1 or 1');
  check(Array.isArray(pass.span) && pass.span.length === 2 && pass.span.every(Number.isFinite) &&
    pass.span[0] < pass.span[1], `${path}.span`, 'expected two increasing finite coordinates');
  const lateral = pass.spawn[pass.axis === 'x' ? 'y' : 'x'];
  check(pass.spawn[pass.axis] === pass.coordinate && lateral >= pass.span[0] && lateral <= pass.span[1],
    `${path}.spawn`, 'place the parked patrol on the pass line within its span');
}

function validateBonus(mission, path, map) {
  const { bonus } = mission;
  if (bonus?.resumeFrom === undefined) {
    validateSegment(bonus, path, map);
    check(bonus.parkedCars === undefined, `${path}.parkedCars`, 'author parked cars on the mission');
    return;
  }
  object(bonus, path);
  check(bonus.resumeFrom === 'main-finish', `${path}.resumeFrom`, 'expected "main-finish"');
  check(mission.id === 'C1-11' && mission.patrol === undefined, `${path}.resumeFrom`,
    'main-finish is available only for the C1-11 job without pursuit');
  const keys = ['resumeFrom', 'flavour', 'instructions', 'payout', 'pickup'];
  for (const key of Object.keys(bonus)) check(keys.includes(key), `${path}.${key}`, 'field is outside the main-finish bonus shape');
  validateBriefingAndPayout(bonus, path);
  namedTarget(bonus.pickup, `${path}.pickup`, map, new Set());
}

function validateParkedCars(mission, world, path) {
  const cars = optionalArray(mission.parkedCars, `${path}.parkedCars`);
  if (!cars.length) return;
  const base = makeMap(world, mission.mapPieceIds, { driveOnLand: true });
  const ids = new Set();
  for (const [index, car] of cars.entries()) {
    const carPath = `${path}.parkedCars[${index}]`;
    point(car, carPath);
    id(car.id, `${carPath}.id`);
    unique(car.id, ids, `${carPath}.id`);
    check(Object.hasOwn(vehicles, car.vehicleId), `${carPath}.vehicleId`, 'unknown vehicle ID');
    number(car.heading, `${carPath}.heading`);
    const turn = Math.round(car.heading / (Math.PI / 2));
    check(Number.isSafeInteger(turn) && Math.abs(car.heading - turn * Math.PI / 2) <= 1e-8 &&
      Math.abs(Math.sin(2 * car.heading)) <= 2e-8, `${carPath}.heading`, 'expected cardinal heading in radians');
    check(bodyFits(base, vehicles[car.vehicleId], car, .02), carPath,
      'place the whole parked car on drivable ground clear of solids');
  }
  const occupied = withParkedCars(base, cars);
  for (const [index, { footprint }] of occupied.parkedCars.entries()) {
    const clear = occupied.parkedCars.slice(0, index).every(({ footprint: other }) =>
      other.x + other.width < footprint.x || footprint.x + footprint.width < other.x ||
      other.y + other.height < footprint.y || footprint.y + footprint.height < other.y);
    check(clear, `${path}.parkedCars[${index}]`, 'leave clearance between parked cars');
  }
  for (const [segment, segmentPath] of [[mission, path], [mission.bonus, `${path}.bonus`]]) {
    if (!segment) continue;
    if (segment.spawn) {
      const vehicle = vehicles[mission.stolenVehicleId ?? mission.defaultVehicleId];
      check(bodyFits(occupied, vehicle, segment.spawn, .02), `${segmentPath}.spawn`,
        'leave the whole spawning car clear of parked cars and other solids');
    }
    const objective = segment.objective;
    const markers = objective ? [
      ['objective.destination', objective.destination], ['objective.pickup', objective.pickup],
      ['objective.wrench', objective.wrench], ['objective.paintShop', objective.paintShop],
      ...(objective.pickups ?? []).map((pickup, i) => [`objective.pickups[${i}]`, pickup]),
    ] : [['pickup', segment.pickup]];
    for (const [key, marker] of markers) {
      if (!marker) continue;
      check(occupied.parkedCars.every(({ footprint }) => !inside(footprint, marker)), `${segmentPath}.${key}`,
        'leave the marker center clear of parked cars');
    }
  }
}

export function validateChapter(chapter, world) {
  const root = 'chapter1.json';
  object(chapter, root);
  check(chapter.version === 1, `${root}.version`, 'expected version 1');
  id(chapter.id, `${root}.id`);
  string(chapter.title, `${root}.title`);
  array(chapter.missions, `${root}.missions`, 1);
  const ids = new Set();
  const worldIds = new Set(world.pieces.map(piece => piece.id));
  chapter.missions.forEach((mission, index) => {
    const path = `${root}.missions[${index}]`;
    object(mission, path);
    id(mission.id, `${path}.id`);
    unique(mission.id, ids, `${path}.id`);
    string(mission.title, `${path}.title`);
    integer(mission.minTier, `${path}.minTier`, 1);
    for (const key of ['defaultVehicleId', 'stolenVehicleId']) {
      if (key === 'stolenVehicleId' && mission[key] === undefined) continue;
      check(Object.hasOwn(vehicles, mission[key]), `${path}.${key}`, 'unknown vehicle ID');
      check(vehicles[mission[key]].tier >= mission.minTier, `${path}.${key}`, 'vehicle fails the mission tier requirement');
    }
    check(typeof mission.allowVehicleSelection === 'boolean', `${path}.allowVehicleSelection`, 'expected true or false');
    array(mission.mapPieceIds, `${path}.mapPieceIds`, 1);
    const pieces = new Set();
    for (const pieceId of mission.mapPieceIds) {
      check(worldIds.has(pieceId), `${path}.mapPieceIds`, `unknown piece "${pieceId}"`);
      unique(pieceId, pieces, `${path}.mapPieceIds`);
    }
    const map = makeMap(world, mission.mapPieceIds);
    for (const strip of map.scenery.roadStrips ?? []) {
      const field = `${path}.mapPieceIds strip "${strip.id}"`;
      check(strip.ends.every(end => map.roads.some(road => inside(road, end))), field,
        'both endpoints must join selected paved roads');
      const hard = [...map.scenery.obstacles, ...map.scenery.trainingWalls,
        ...map.scenery.garages.flatMap(garage => garage.walls)];
      check(!hard.some(rect => regionOverlapsRect(strip.asphalt, rect)), field,
        'asphalt intersects a solid structure');
      check(!(map.canals ?? []).some(canal => regionOverlapsRect(strip.sidewalk, canal.water)), field,
        'strip and sidewalk must stay clear of water');
    }
    validateSegment(mission, path, map);
    if (mission.bonus !== undefined) {
      validateBonus(mission, `${path}.bonus`, map);
      integer(mission.payout + mission.bonus.payout, `${path} combined payout`, 2);
    }
    if (mission.parkedCars !== undefined) validateParkedCars(mission, world, path);
    if (mission.traffic !== undefined) {
      try {
        prepareTraffic(mission.traffic, withParkedCars(map, mission.parkedCars));
      } catch (error) {
        throw new Error(`${path}.${error.message}`, { cause: error });
      }
    }
    const { takeover } = mission.objective;
    if (takeover !== undefined) {
      const field = `${path}.objective.takeover`;
      object(takeover, field);
      id(takeover.parkedCarId, `${field}.parkedCarId`);
      positive(takeover.radius, `${field}.radius`);
      check(mission.parkedCars?.some(car => car.id === takeover.parkedCarId),
        `${field}.parkedCarId`, 'must refer to a parked car on the mission');
      check(mission.stolenVehicleId === undefined, field, 'start in the ordinary mission car for an in-world takeover');
    }
    if (mission.awardVehicleId !== undefined) {
      check(Object.hasOwn(vehicles, mission.awardVehicleId), `${path}.awardVehicleId`, 'unknown vehicle ID');
      check(map.scenery.garages.some(garage => inside(garage.floor, mission.objective.destination)),
        `${path}.objective.destination`, 'put the vehicle award destination inside an active garage');
    }
  });
  return chapter;
}

function patrolSignature(patrol) {
  return patrol && [patrol.startGap, patrol.speed, patrol.captureRadius, patrol.captureSeconds].join(',');
}

function openingApproach(mission, world) {
  const { spawn, objective: { destination } } = mission;
  const x = destination.x - spawn.x;
  const y = destination.y - spawn.y;
  const cos = Math.cos(spawn.heading);
  const sin = Math.sin(spawn.heading);
  const ahead = x * cos + y * sin;
  const lateral = y * cos - x * sin;
  const closest = behind(spawn, -ahead);
  const map = makeMap(world, mission.mapPieceIds);
  return {
    ahead, lateral, radius: destination.radius,
    straight: roadLine(map, spawn, closest),
    direct: roadLine(map, spawn, destination),
    across: roadLine(map, closest, destination),
  };
}

export function validateChapterOneProgression(chapter, world) {
  const root = 'chapter1.json.missions';
  if (chapter.missions.length === 25) return validateRedesign(chapter, world, root);
  check(chapter.missions.length === 21, root, 'Chapter 1 requires exactly 21 missions');
  const firstPatrol = chapter.missions[13].patrol;
  const opening = chapter.missions.slice(0, 3).map(mission => openingApproach(mission, world));
  // Installed builds may still load the two straight jobs and the original house approach.
  const earlierOpening = Math.abs(opening[1].lateral) < opening[1].radius || opening[2].direct;
  chapter.missions.forEach((mission, index) => {
    const order = index + 1;
    const path = `${root}[${index}] (${mission.id})`;
    const hasPickup = (order >= 9 && order <= 13) || order >= 20;
    const hasPatrol = (order >= 14 && order <= 18) || order === 21;
    check(mission.objective.kind === (hasPickup ? 'pickup-delivery' : 'delivery'),
      `${path}.objective.kind`, `does not match the approved objective for mission ${order}`);
    check(Boolean(mission.patrol) === hasPatrol, `${path}.patrol`, `does not match the approved pursuit for mission ${order}`);
    if (hasPatrol) {
      check(patrolSignature(mission.patrol) === patrolSignature(firstPatrol),
        `${path}.patrol`, 'use identical pursuit tuning for missions 14–18 and 21');
    }
    const { bonus } = mission;
    for (const segment of bonus ? [mission, bonus] : [mission]) {
      const segmentPath = segment === mission ? path : `${path}.bonus`;
      const requiresRedesign = 'requires the redesigned Chapter 1 campaign';
      check(segment.parkedCars === undefined, `${segmentPath}.parkedCars`, requiresRedesign);
      check(segment.objective?.pickups === undefined, `${segmentPath}.objective.pickups`, requiresRedesign);
      check(segment.objective?.wrench === undefined, `${segmentPath}.objective.wrench`, requiresRedesign);
      check(segment.objective?.paintShop === undefined, `${segmentPath}.objective.paintShop`, requiresRedesign);
      check(segment.objective?.takeover === undefined, `${segmentPath}.objective.takeover`, requiresRedesign);
      check(segment.awardVehicleId === undefined, `${segmentPath}.awardVehicleId`, requiresRedesign);
      check(segment.patrol?.activation === undefined, `${segmentPath}.patrol.activation`, requiresRedesign);
      check(segment.resumeFrom === undefined, `${segmentPath}.resumeFrom`, requiresRedesign);
    }
    if (bonus) {
      check(order >= 9 || bonus.objective.kind === 'delivery', `${path}.bonus.objective.kind`,
        'pickup can first appear in mission 9');
      if (bonus.patrol) {
        check(order >= 14 && patrolSignature(bonus.patrol) === patrolSignature(firstPatrol),
          `${path}.bonus.patrol`, 'patrols can first appear in mission 14 and use the learned tuning');
      }
    }
    for (const segment of bonus ? [mission, bonus] : [mission]) {
      for (const key of ['traffic', 'timer', 'duration', 'water', 'jumps', 'bridge']) {
        check(segment[key] === undefined, segment === mission ? path : `${path}.bonus`,
          `"${key}" is outside the Chapter 1 rules`);
      }
    }
    if (order > 3) return;
    const { ahead, lateral, radius, straight, direct, across } = opening[index];
    const destinationPath = `${path}.objective.destination`;
    check(ahead > radius, destinationPath, 'put the target ahead of the starting car');
    if (order === 1 || (earlierOpening && order === 2)) {
      check(Math.abs(lateral) < radius && straight, destinationPath, earlierOpening ?
        'missions 1–2 must be reachable by driving straight from spawn' : 'mission 1 must be reachable by driving straight from spawn');
    } else if (earlierOpening) {
      check(Math.abs(lateral) > radius && straight && across, destinationPath,
        'mission 3 must require steering off its straight approach on drivable road');
    } else if (order === 2) {
      check(lateral > radius && straight && across && direct, destinationPath,
        'mission 2 must require a right correction along the starting street');
    } else {
      check(lateral > radius && straight && across && !direct, destinationPath,
        'mission 3 must require a right turn onto a connecting street');
    }
  });
  return chapter;
}

function validateRedesign(chapter, world, root) {
  const pickupCounts = new Map([[9, 1], [10, 2], [11, 2], [12, 2], [14, 2], [16, 2], [20, 2], [24, 6]]);
  const trafficJobs = new Set([15, 16, 18, 19, 20, 22, 23]);
  const pursuitJobs = new Set([17, 18, 21, 22, 23]);
  const payouts = new Map([[22, 225], [23, 250], [24, 250], [25, 200]]);
  chapter.missions.forEach((mission, index) => {
    const order = index + 1;
    const path = `${root}[${index}] (${mission.id})`;
    const { objective, bonus, patrol } = mission;
    check(mission.id === `C1-${String(order).padStart(2, '0')}`, `${path}.id`, 'use the approved mission order');
    const pickups = pickupCounts.get(order) ?? 0;
    check(objective.kind === (pickups ? 'pickup-delivery' : 'delivery') &&
      objective.pickup === undefined && (objective.pickups?.length ?? 0) === pickups,
      `${path}.objective`, 'use the approved package count and objective type');
    check(Boolean(bonus) === (order === 11) && (!bonus || bonus.resumeFrom === 'main-finish' && bonus.payout === 75),
      `${path}.bonus`, 'only C1-11 offers the $75 continuation');
    check(Boolean(mission.parkedCars?.length) === [13, 14, 23].includes(order), `${path}.parkedCars`,
      'use the approved parked-car jobs');
    check(Boolean(objective.wrench) === [13, 14].includes(order), `${path}.objective.wrench`, 'use the approved repair jobs');
    check(Boolean(mission.traffic?.length) === trafficJobs.has(order), `${path}.traffic`, 'use the approved traffic jobs');
    check(Boolean(patrol) === pursuitJobs.has(order), `${path}.patrol`, 'use the approved pursuit jobs');
    if (patrol) {
      const pass = patrol.activation;
      check(patrol.captureRadius === 29 && patrol.captureSeconds === 1.4 &&
        pass?.kind === 'pass' && pass.axis === 'y' && pass.coordinate === 1320 && pass.direction === -1 &&
        pass.span[0] === 238 && pass.span[1] === 338 &&
        pass.spawn.x === 312 && pass.spawn.y === 1320 && pass.spawn.heading === -Math.PI / 2,
        `${path}.patrol`, 'use the approved parked northbound pass patrol');
    }
    check(Boolean(objective.paintShop) === (order === 22), `${path}.objective.paintShop`, 'paint is required only on C1-22');
    check(Boolean(objective.takeover) === (order === 23), `${path}.objective.takeover`, 'takeover is required only on C1-23');
    if (objective.takeover) {
      const target = mission.parkedCars.find(car => car.id === objective.takeover.parkedCarId);
      check(target?.vehicleId === 'street-sedan' && target.x === 596 && target.y === 1305 &&
        target.heading === Math.PI / 2 && objective.takeover.radius === 18,
        `${path}.objective.takeover`, 'use the approved parked Street Sedan and approach radius');
    }
    check(mission.awardVehicleId === (order === 25 ? 'street-sedan' : undefined),
      `${path}.awardVehicleId`, 'award the Street Sedan only on C1-25');
    if (payouts.has(order)) check(mission.payout === payouts.get(order), `${path}.payout`, 'use the approved payout');
    for (const key of ['timer', 'duration', 'water', 'jumps', 'bridge', 'stolenVehicleId']) {
      check(mission[key] === undefined, `${path}.${key}`, 'field is outside the approved redesign');
    }
    const map = makeMap(world, mission.mapPieceIds);
    check(Boolean(map.canals?.length) === (order >= 19 && order <= 23), `${path}.mapPieceIds`,
      'use the approved canal jobs');
    if ([7, 10, 25].includes(order)) {
      check(map.scenery.garages.some(garage => inside(garage.floor, objective.destination)),
        `${path}.objective.destination`, 'place the finish inside an active garage');
    }
  });
  const [straight, correction, bend] = chapter.missions.slice(0, 3).map(mission => openingApproach(mission, world));
  check(straight.ahead > straight.radius && Math.abs(straight.lateral) < straight.radius && straight.straight,
    `${root}[0].objective.destination`, 'keep the hands-off opener');
  check(correction.lateral > correction.radius && correction.straight && correction.across && correction.direct,
    `${root}[1].objective.destination`, 'require a small right correction along the starting street');
  check(bend.lateral > bend.radius && bend.straight && bend.across && !bend.direct,
    `${root}[2].objective.destination`, 'require a right turn onto a connecting street');
  return chapter;
}
