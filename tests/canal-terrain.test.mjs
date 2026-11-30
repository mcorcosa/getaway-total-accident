import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { vehicles } from '../src/vehicles.mjs';
import { bodyFits, canalContact, cityGeometry, makeMap, onRoad, overlaps, roadLine, sweepBody } from '../src/world.mjs';

const rect = (x, y, width, height) => ({ x, y, width, height });
const water = rect(716, -120, 104, 2170);
const crossings = [1160, 1660].map(y => ({
  id: `crossing-${y}`, y, approachHalfWidth: 16,
  west: { takeoffX: 702, landing: rect(820, y - 62, 140, 124) },
  east: { takeoffX: 834, landing: rect(576, y - 62, 140, 124) },
}));
const terrain = {
  id: 'canal-near-bank-runways-probe', activeOnly: true, bounds: rect(558, -60, 420, 2050),
  roads: [rect(580, -60, 76, 2050), rect(880, -60, 76, 2050), ...crossings.flatMap(({ y }) => [
    rect(576, y - 72, 140, 144), rect(820, y - 72, 140, 144),
  ])],
  canals: [{ id: 'canal-probe', ...water, crossings }],
};
const car = vehicles['street-coupe'];
const east = { from: 680, across: 856, heading: 0, side: 'west', toSide: 'east', nx: -1 };
const west = { from: 856, across: 680, heading: Math.PI, side: 'east', toSide: 'west', nx: 1 };

test('unselected terrain leaves every existing authored mission map unchanged', async () => {
  const [world, chapter] = await Promise.all(['world', 'chapter1'].map(async name =>
    JSON.parse(await readFile(new URL(`../src/content/${name}.json`, import.meta.url), 'utf8'))));
  const extended = { ...world, pieces: [...world.pieces, terrain] };
  for (const { id, mapPieceIds } of chapter.missions) {
    for (const driveOnLand of [false, true]) {
      assert.deepEqual(makeMap(extended, mapPieceIds, { driveOnLand }),
        makeMap(world, mapPieceIds, { driveOnLand }), id);
    }
  }
});

test('selected water cuts roads, expanded land and solids without a land path between banks', () => {
  const intrudingRoad = rect(694, 1410, 160, 40);
  const intrusion = { id: 'in-water-probe', bounds: intrudingRoad, roads: [intrudingRoad],
    obstacles: [rect(712, 1420, 20, 12)], props: [{ id: 'flooded-tree', kind: 'tree', x: 750, y: 1420 }] };
  const world = { pieces: [terrain, intrusion] };
  for (const driveOnLand of [false, true]) {
    for (const includeIntrusion of [false, true]) {
      const map = makeMap(world, includeIntrusion ? [terrain.id, intrusion.id] : [terrain.id], { driveOnLand });
      const { streets, ground, blocks } = cityGeometry(map.scenery);
      const surface = map.playerSurface ?? map;
      assert.equal(map.canals, map.scenery.canals);
      assert.deepEqual(map.canals[0].water, water);
      for (const parts of [map.roads, map.scenery.roads, map.scenery.surroundings, streets, ground, blocks, surface.obstacles]) {
        assert.equal(parts.some(part => overlaps(part, water, 0)), false);
      }
      assert.equal(map.scenery.props.some(prop => prop.id === 'flooded-tree'), false);
      assert.equal(map.treeTrunks.length, 0);
      for (const y of [-120, -110, 1098, 1160, 1430, 1660, 2040, 2050]) {
        const wet = { x: 768, y, heading: 0 };
        assert.equal(onRoad(surface, wet), false);
        assert.equal(bodyFits(map, car, wet), false);
        assert.equal(roadLine(surface, { x: 612, y }, { x: 918, y }), false);
      }
    }
  }
});

test('both crossings expose exact solid banks, bidirectional mouth contacts, and full-hull landing zones', () => {
  for (const driveOnLand of [false, true]) {
    const map = makeMap({ pieces: [terrain] }, [terrain.id], { driveOnLand });
    const [canal] = map.canals;
    for (const { from, across, heading, side, toSide, nx } of [east, west]) {
      const bank = canal.banks[side];
      assert.deepEqual(bank.shore.map(({ y, height }) => [y, y + height]), [[-120, 1098], [1222, 1598], [1722, 2050]]);
      for (const crossing of canal.crossings) {
        const { y } = crossing;
        const portal = crossing[side];
        assert.deepEqual(portal.mouth, { x: bank.x, y: y - 62, height: 124 });
        assert.deepEqual(portal.approach, rect(Math.min(portal.takeoffX, bank.x), y - 16, 14, 32));
        const contactAt = pointY => sweepBody(map, car,
          { x: from, y: pointY, heading }, { x: across, y: pointY, heading }).contact;
        const mouth = contactAt(y);
        assert.equal(mouth.x, bank.x);
        assert.equal(mouth.nx, nx);
        assert.deepEqual(canalContact(map, mouth), { kind: 'mouth', canal, side, crossing });
        assert.equal(canalContact(map, { ...mouth, nx: -nx }), null);
        assert.equal(canalContact(map, contactAt(y + 40)).kind, 'mouth');
        const shore = contactAt(y + 65);
        assert.notEqual(shore.x, bank.x);
        assert.deepEqual(canalContact(map, shore), { kind: 'shore', canal, side });

        const landing = portal.landing;
        const landingSurface = { roads: [landing], obstacles: [] };
        const targetBank = canal.banks[toSide].x;
        const x = crossing[toSide].takeoffX;
        assert.deepEqual(landing, crossings.find(entry => entry.y === y)[side].landing);
        assert.equal(bodyFits(landingSurface, car, { x: (x + targetBank) / 2, y, heading }), false);
        assert.equal(bodyFits(landingSurface, car, { x, y: y + 56, heading }), false);
        assert.equal(bodyFits(landingSurface, car, { x, y, heading }), true);
        assert.equal(bodyFits(map, car, { x, y, heading }), true);
      }
    }
    assert.equal(canalContact(map, null), null);
  }
});
