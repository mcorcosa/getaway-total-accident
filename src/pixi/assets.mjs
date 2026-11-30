import { Assets } from '../../vendor/pixi.mjs';

const images = {
  map: '../../assets/ui/palmera-bay.jpg',
  'first-job': '../../assets/ui/postcards/first-job.jpg',
  'canal-ward': '../../assets/ui/postcards/canal-ward.jpg',
  success: '../../assets/ui/postcards/success.jpg',
  bonus: '../../assets/ui/postcards/bonus.jpg',
};

const cityHatchbackFiles = {
  healthy: 'city-hatchback.png',
  damaged: 'city-hatchback-damaged.png',
  critical: 'city-hatchback-critical.png',
};
const requestedBodies = new Set();
const bodyTextures = new Map();

export function getCityHatchbackTexture(stage = 'healthy') {
  if (!requestedBodies.has(stage)) {
    requestedBodies.add(stage);
    const url = new URL(`../../assets/gameplay/canal-ward/cars/${cityHatchbackFiles[stage]}`, import.meta.url).href;
    Assets.load(url).then(texture => {
      if (stage === 'healthy' || (texture.width === 90 && texture.height === 54)) bodyTextures.set(stage, texture);
    }).catch(() => {
      // The driving renderer keeps its procedural body when the optional image fails.
    });
  }
  return bodyTextures.get(stage);
}

export function prewarmCityHatchbackDamage() {
  getCityHatchbackTexture('damaged');
  getCityHatchbackTexture('critical');
}

export const roadsidePropArt = {
  tree: { file: 'canal-palm.png', width: 86, height: 84, pivotX: 41.942, pivotY: 78.958 },
  bush: { file: 'roadside-bush.png', width: 46, height: 38, pivotX: 23, pivotY: 19 },
  mailbox: { file: 'mailbox.png', width: 26, height: 30, pivotX: 13, pivotY: 15 },
  'trash-can': { file: 'trash-can.png', width: 26, height: 26, pivotX: 13, pivotY: 13 },
};
const requestedProps = new Set();
const propTextures = new Map();

export function getRoadsidePropTexture(kind) {
  if (!requestedProps.has(kind) && Object.hasOwn(roadsidePropArt, kind)) {
    requestedProps.add(kind);
    const { file, width, height } = roadsidePropArt[kind];
    const url = new URL(`../../assets/gameplay/canal-ward/props/${file}`, import.meta.url).href;
    Assets.load(url).then(texture => {
      if (texture.width === width && texture.height === height) propTextures.set(kind, texture);
    }).catch(() => {
      // The prop keeps its procedural artwork when an optional sprite is unavailable.
    });
  }
  return propTextures.get(kind);
}

const storyAtlas = new URL('../../assets/ui/story/canal-ward-route.json', import.meta.url);
const storyTileFiles = ['01', '02', '03', '04'].map(number => `canal-ward-${number}.webp`);

async function loadStoryTiles() {
  const response = await fetch(storyAtlas);
  if (!response.ok) throw new Error(`Story guide request failed (${response.status})`);
  const { tiles } = await response.json();
  if (!Array.isArray(tiles) || tiles.length !== storyTileFiles.length ||
    new Set(tiles.map(tile => tile.id)).size !== tiles.length) {
    throw new Error('Story guide must list the four distinct Canal Ward tiles from top to bottom');
  }

  const stops = [];
  for (const [index, tile] of tiles.entries()) {
    const { id, file, width, height, road } = tile;
    const validRoad = Array.isArray(road) && road.length >= 2 && road.every(({ x, y, stop }) =>
      Number.isInteger(x) && x >= 0 && x <= width &&
      Number.isInteger(y) && y >= 0 && y <= height &&
      (stop === undefined || stop === 'district' || stop === 'mission'));
    if (typeof id !== 'string' || !id || (file !== undefined && file !== storyTileFiles[index]) ||
      width !== 960 || !Number.isInteger(height) || height <= 0 || !validRoad) {
      throw new Error(`Invalid calibration for Story tile ${index + 1}`);
    }
    if (index) {
      const previous = tiles[index - 1];
      const exit = previous.road.at(-1);
      if (road[0].x !== exit.x || road[0].y !== 0 || exit.y !== previous.height || road[0].stop || exit.stop) {
        throw new Error(`Story road edges do not match at ${id}`);
      }
    }
    stops.push(...road.flatMap(point => point.stop ? [point.stop] : []));
  }
  if (stops[0] !== 'district' || stops.length < 26 || stops.slice(1).some(stop => stop !== 'mission')) {
    throw new Error('Story calibration requires the district followed by at least 25 mission road stops');
  }

  return Promise.all(tiles.map(async (tile, index) => {
    const texture = await Assets.load(new URL(storyTileFiles[index], storyAtlas).href);
    if (texture.width !== tile.width || texture.height !== tile.height) {
      throw new Error(`Story artwork dimensions do not match the calibration for ${tile.id}`);
    }
    return { ...tile, texture };
  }));
}

export async function loadImages() {
  const [entries, storyTiles] = await Promise.all([
    Promise.all(Object.entries(images).map(async ([id, src]) => {
      return [id, await Assets.load(new URL(src, import.meta.url).href)];
    })),
    // Use one complete map for the session, even if the calibrated artwork cannot load.
    loadStoryTiles().catch(() => undefined),
  ]);
  return { ...Object.fromEntries(entries), storyTiles };
}
