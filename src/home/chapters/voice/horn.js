// The megaphone, held by its handle. Somebody is carrying it, shouting through it and leaning in with it, though you never see them.
import { megaphone } from '../../engine/kit/index.js';
import { V3, PI } from '../../engine/forms.js';

const HAND = { x: -.52, y: -.62 };   // the handle, in the megaphone's own units
const RIM = { x: .96, r: 1.075 };    // the orange ring around its mouth
const AROUND = 72;                   // points on that ring, to find its edge

export const makeHorn = S => {
  const o = megaphone(), { body, act } = o.userData;
  // Turns it around the hand that holds it, and pushes it back along its own axis.
  const hold = (angle, back = 0) => {
    const c = Math.cos(angle), s = Math.sin(angle);
    body.rotation.z = angle; body.position.set(HAND.x - (HAND.x * c - HAND.y * s) - back, HAND.y - (HAND.x * s + HAND.y * c), 0);
  };
  // The outermost point of the rim in one direction on the screen (dx to the right, dy down), in px of the chapter, when the megaphone is held in this pose.
  // The lens looks at the middle of the screen, so whatever is further back sits a little closer to the middle. Only for measuring: the next frame puts it back.
  const rim = (f, pose, dx, dy) => {
    o.position.set(pose.x, -pose.y, pose.z); o.scale.setScalar(pose.s); o.rotation.set(pose.rx, pose.ry, pose.rz); hold(pose.tip); o.updateMatrix(); body.updateMatrix();
    const p = new V3(), midX = S.cw / 2 - f.c.x, midY = S.ch / 2; let far = -Infinity, best = null;
    for (let i = 0; i < AROUND; i++) {
      const a = i / AROUND * 2 * PI; p.set(RIM.x, Math.cos(a) * RIM.r, Math.sin(a) * RIM.r).applyMatrix4(body.matrix).applyMatrix4(o.matrix);
      const near = S.D / (S.D - p.z), x = midX + (p.x - midX) * near, y = midY + (-p.y - midY) * near; if (x * dx + y * dy > far) { far = x * dx + y * dy; best = { x, y }; }
    }
    return best;
  };
  return { o, act, hold, rim };
};
