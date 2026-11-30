import { Sprite } from '../../vendor/pixi.mjs';
import { getRoadsidePropTexture, roadsidePropArt } from './assets.mjs';
import { graphics, group } from './primitives.mjs';

const pixelsPerUnit = 4;
const reactions = {
  tree: { duration: .67, count: 14, colors: [0xbdaf76, 0x88a758, 0x866048] },
  bush: { duration: .64, count: 13, colors: [0xb7bc66, 0x86af51, 0x6c853d] },
  mailbox: { duration: 1.03, count: 11, slide: 14, spin: 2.5, colors: [0xfff3d3, 0xf5e1b8, 0xffffff] },
  'trash-can': { duration: .74, count: 9, slide: 10, spin: 3.7, colors: [0xb3c2be, 0xe0d4ba, 0x9c9384] },
};

function fragment(art, x, y, angle, length, width, color, alpha, envelope) {
  const ux = Math.cos(angle) * length / 2;
  const uy = Math.sin(angle) * length / 2;
  const vx = -Math.sin(angle) * width / 2;
  const vy = Math.cos(angle) * width / 2;
  if (envelope) {
    art.poly([x - ux - vx, y - uy - vy, x + ux - vx, y + uy - vy, x + ux + vx, y + uy + vy, x - ux + vx, y - uy + vy])
      .fill({ color, alpha });
    art.moveTo(x - ux - vx, y - uy - vy).lineTo(x, y).lineTo(x + ux - vx, y + uy - vy)
      .stroke({ color: 0x887359, width: .32, alpha });
  } else {
    art.poly([x - ux, y - uy, x + vx, y + vy, x + ux, y + uy, x - vx, y - vy]).fill({ color, alpha });
  }
}

function burst(art, prop, hit, reaction, progress) {
  const alpha = Math.min(1, (1 - progress) * 2.8);
  const travel = progress * (2 - progress);
  const envelope = prop.kind === 'mailbox';
  for (let i = 0; i < reaction.count; i += 1) {
    const ray = Math.atan2(hit.dy, hit.dx) + (i % 2 ? 1 : -1) * (.26 + i * .16);
    const distance = travel * (9 + (i * 7 % 17));
    const lift = Math.sin(Math.PI * progress) * (3 + i % 4 * 1.8);
    const x = prop.x + Math.cos(ray) * distance;
    const y = prop.y + Math.sin(ray) * distance - lift;
    const angle = ray + progress * (i % 2 ? 7 : -9);
    const length = envelope ? 3.1 + i % 3 * .4 : 2.3 + i % 3 * .4;
    fragment(art, x, y, angle, length, envelope ? 2 : 1.2, reaction.colors[i % 3], alpha, envelope);
  }
}

function shadow(parent, kind) {
  const shape = graphics(parent, 'prop-shadow');
  if (kind === 'tree') shape.ellipse(1.7, -6.5, 7.8, 6.8);
  else if (kind === 'bush') shape.ellipse(.7, 1, 5.1, 3.7);
  else shape.ellipse(.6, .8, 2.8, 2.2);
  shape.fill({ color: 0x081014, alpha: .48 });
}

function fallback(parent, kind) {
  const art = graphics(parent, 'prop-fallback');
  if (kind === 'tree') {
    art.moveTo(0, 0).lineTo(-.5, -11).stroke({ color: 0x7a5637, width: 1.25 });
    for (const angle of [-2.9, -2.1, -1.2, -.3, .6, 1.4, 2.3]) {
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      art.moveTo(-.5, -11).quadraticCurveTo(dx * 5, -11 + dy * 7, dx * 8.4, -9 + dy * 8.4)
        .stroke({ color: 0x4a6a3b, width: 1.8 });
    }
    art.circle(-.5, -11, 1.9).fill(0x344c29);
  } else if (kind === 'bush') {
    for (const [x, y, r, fill] of [[-2.5, 0, 2.5, 0x49532e], [1.8, .6, 2.9, 0x3a482c], [0, -1.2, 2.6, 0x617041]]) {
      art.circle(x, y, r).fill(fill).circle(x - .45, y - .45, r * .35).fill({ color: 0xadb263, alpha: .5 });
    }
  } else if (kind === 'mailbox') {
    art.roundRect(-2.5, -2, 5, 4.5, .7).fill(0x385775).stroke({ color: 0x192e41, width: .45 });
    art.rect(-1.5, .8, 3, .55).fill(0xb1c0c5);
  } else {
    art.circle(0, 0, 2.55).fill(0x586268).stroke({ color: 0xb6b6a3, width: .6 });
    art.rect(-.65, -.3, 1.3, .6).fill(0xc7c6b5);
  }
  return art;
}

export function roadsideProps(parent, props) {
  const layer = group(parent, 'roadside-props');
  const loading = new Set();
  const entries = [];
  for (const { id, kind, x, y, heading = 0 } of props) {
    if (!Object.hasOwn(roadsidePropArt, kind)) continue;
    const view = group(layer, `roadside-prop:${id}`, x, y);
    view.rotation = heading;
    shadow(view, kind);
    const entry = { id, kind, x, y, heading, view, placeholder: fallback(view, kind) };
    loading.add(entry);
    entries.push(entry);
  }
  const particles = graphics(layer, 'roadside-impact-particles');
  particles.visible = false;

  function update(hits, elapsed) {
    for (const entry of loading) {
      const texture = getRoadsidePropTexture(entry.kind);
      if (!texture) continue;
      const { width, height, pivotX, pivotY } = roadsidePropArt[entry.kind];
      const image = new Sprite({ texture, label: `roadside-art:${entry.kind}`, eventMode: 'none' });
      image.anchor.set(pivotX / width, pivotY / height);
      image.scale.set(1 / pixelsPerUnit);
      entry.view.addChild(image);
      entry.placeholder.visible = false;
      loading.delete(entry);
    }
    if (!hits?.size) return;
    if (particles.visible) particles.clear();
    particles.visible = false;
    for (const prop of entries) {
      const hit = hits.get(prop.id);
      if (!hit) continue;
      const reaction = reactions[prop.kind];
      const age = Math.max(0, elapsed - hit.time);
      const progress = Math.min(1, age / reaction.duration);
      const settle = 1 - (1 - progress) ** 3;
      if (reaction.slide) {
        const drift = reaction.slide * settle;
        prop.view.position.set(prop.x + hit.dx * drift, prop.y + hit.dy * drift);
        prop.view.rotation = prop.heading + hit.side * reaction.spin * settle;
        prop.view.scale.y = 1 - .25 * settle;
      } else if (prop.kind === 'bush') {
        const sway = Math.sin(progress * Math.PI * 4) * (1 - progress);
        prop.view.rotation = prop.heading + hit.side * sway * .48;
        prop.view.scale.y = 1 - Math.abs(sway) * .19;
      }
      if (progress < 1) {
        particles.visible = true;
        burst(particles, prop, hit, reaction, progress);
      }
    }
  }

  update();
  return update;
}
