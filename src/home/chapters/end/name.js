// The big name along the bottom. While its drawer is open it tips toward you and is made of dots. Shut, it lies flat and is solid white.
// Everything here is measured in logo units, and 0, 0, 0 is the middle of the drawer's front.
import { M, THREE, mesh } from '../../engine/forms.js';
import { OX, OY, makeWord } from '../../engine/word.js';
import { hump, mix, span } from '../../engine/ease.js';

// Places in the drawer: the middle of its floor, and the same spot at the height of its rim.
export const FLOOR = [0, -12, -68], RIM = [0, 11, -68];
const DEEP = 126; // from the front of the drawer to its back
const HEAD = OY + 2; // from the top of the picture of the name down to the middle of the T's bar
const ROOM = 60; // on two lines "Drawer" makes that much room for every radian the name leans, or it would stand on the toes of the T

export const makeName = (S, parent) => {
  const word = makeWord(S.letters), g = word.g;
  parent.add(g);

  // This drawer can go dark, so it has an orange of its own.
  const tray = M.tray.clone();
  word.T.traverse(o => { if (o.material === M.tray) o.material = tray; });

  // A drawer is not deep enough for a pair of scissors. This sheet lies on its floor, can't be seen, and hides everything under it, so a
  // tool drops in and is gone. It has to be drawn after the name and before the tools, hence the drawing order.
  const sheet = mesh(word.drawer, new THREE.PlaneGeometry(1400, 1400), new THREE.MeshBasicMaterial({ colorWrite: false }), ...FLOOR);
  sheet.rotation.x = -Math.PI / 2;
  sheet.renderOrder = 1;

  return {
    g,
    // The size of one logo unit in px. b is the box of the flat name.
    unit: b => b.w / word.wide,
    // How bright the letters are, 0 to 1. The inside of the drawer keeps its colour.
    dim: k => word.ink.color.setScalar(k),
    // How dark it is inside the drawer, 0 to 1.
    shade(k) {
      tray.color.copy(M.tray.color).multiplyScalar(1 - k);
      tray.emissiveIntensity = M.tray.emissiveIntensity * (1 - k);
    },
    // rx and ry: how it leans. lie: 0 is dots with depth, 1 is flat and white. sag: how far a landing tool pushes the drawer down.
    pose(b, tall, door, { rx, ry, lie, sag }) {
      if (word.two !== tall) word.layout(tall);
      const unit = b.w / word.wide, y = b.y + HEAD * unit, low = b.h - HEAD * unit, eye = S.ch / 2;
      // Leaning would lift its feet off the ground, so it moves down by as much as they rise.
      const feet = (y + low - eye) * (S.D + low * Math.sin(rx)) / S.D + eye - y - low * Math.cos(rx);
      g.position.set(b.x + OX * unit, -y - feet, 0);
      g.rotation.set(rx, ry, 0);
      g.scale.setScalar(unit);
      word.open(door.k);
      // On their way down the letters lose their depth and get whiter, the T first, because it is nearest to the lamp.
      // The engine starts to whiten them at .72, and at .84 there are no dots left.
      word.flat(mix(.72, .84, span(lie, .4, .9)), 1 - span(lie, 0, .85));
      // The drawer hangs by its back, so only the front goes down.
      word.drawer.position.y = -sag;
      word.drawer.rotation.x = sag / DEEP;
      // The knock runs through the letters from left to right, and is over in .4 s.
      const { since } = door, jolt = door.force / unit;
      word.T.position.y = -5 * jolt * Math.exp(-9 * since) * Math.sin(38 * since);
      word.spelling.forEach((letter, i) => {
        const hop = 6 * jolt * hump(span(since, .02 + i * .02, .22 + i * .02));
        letter.position.y = tall && i > 2 ? hop - rx * ROOM : hop;
      });
      g.updateMatrixWorld(true);
    },
    // Where a point in the drawer is, in the chapter's px, y down.
    inside([x, y, z], into) {
      word.drawer.localToWorld(into.set(x, y, z)).sub(parent.position);
      into.y *= -1;
      return into;
    },
  };
};
