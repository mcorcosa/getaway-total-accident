import { once } from 'node:events';
import { readFile } from 'node:fs/promises';

const installedChapter = JSON.parse(await readFile(new URL('../fixtures/chapter1-legacy.json', import.meta.url), 'utf8'));

export function legacyChapter(chapter) {
  return chapter.missions.length === 25 ? installedChapter : chapter;
}

const legacyRoutes = {
  'C1-10': {
    flavour: 'There’s another stop around the corner.',
    instructions: 'Head north, then turn right onto the cross street and reach the marker.',
    spawn: { x: 128, y: 1502, heading: -Math.PI / 2 },
    objective: { kind: 'delivery', destination: { x: 438, y: 1160, radius: 24 } },
    payout: 75,
  },
  'C1-15': {
    flavour: 'There’s a package on your way to the next garage.',
    instructions: 'Collect the package on the east street, then keep straight to the marker.',
    spawn: { x: 448, y: 308, heading: Math.PI / 2 },
    objective: {
      kind: 'pickup-delivery', pickup: { x: 448, y: 600, radius: 18 },
      destination: { x: 448, y: 1050, radius: 24 },
    },
    payout: 100,
  },
};

export function legacyBonusChapter(chapter) {
  const staged = structuredClone(legacyChapter(chapter));
  for (const mission of staged.missions) {
    if (Object.hasOwn(legacyRoutes, mission.id)) mission.bonus = structuredClone(legacyRoutes[mission.id]);
    else delete mission.bonus;
  }
  return staged;
}

export function openLegacyBonusFixture(chapter, gameServer) {
  return openChapterFixture(legacyBonusChapter(chapter), gameServer);
}

export async function openChapterFixture(staged, gameServer) {
  const server = gameServer();
  const [serve] = server.listeners('request');
  server.removeListener('request', serve);
  server.on('request', (request, response) => {
    if (request.method === 'GET' && request.url === '/src/content/chapter1.json') {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(staged));
    } else serve(request, response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    chapter: staged,
    origin: `http://127.0.0.1:${server.address().port}/?observe=1`,
    async close() {
      const stopped = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await stopped;
    },
  };
}
