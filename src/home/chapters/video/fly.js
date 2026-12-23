// Takes a tool out of the T in the header and puts it back. It is the same flight as S.carry, but tied to a number,
// because the three tools of this chapter come and go in the middle of it.
import { hump, mix, span } from '../../engine/ease.js';

// A tool of this chapter, upright and still in the drawer.
export const pickUp = (c, tool) => { tool.userData.body.rotation.z = 0; tool.visible = false; c.group.add(tool); return tool; };

// Puts o at height z so that it appears exactly at x, y (px, y down). Without this the lens would push high things outward.
export const hover = (S, f, o, x, y, z) => {
  const near = 1 - z / S.D, midX = S.cw / 2 - f.c.x, midY = S.ch / 2 + S.scroll - f.y0;
  o.position.set(midX + (x - midX) * near, -(midY + (y - midY) * near), z);
};

// pose: { x, y, z, s, rx, ry, rz }, s is the size in px of one unit. k: 0 in the drawer, 1 out. spin: -1 turns the other way, for going home.
// A tool with a z below 0 flies behind the picture.
export const fly = (S, f, o, pose, k, spin = 1) => {
  o.visible = k > .004; if (!o.visible) return;
  const homeX = S.home.x - f.c.x, homeY = S.home.y + S.scroll - f.y0, arc = hump(k), turn = (1 - k) * spin;
  hover(S, f, o, mix(homeX, pose.x, k) + arc * 90 * f.u, mix(homeY, pose.y, k) + arc * 30 * f.u, pose.z < 0 ? pose.z : pose.z * k + arc * 150 * f.u);
  o.scale.setScalar(mix(6 * f.u, pose.s, k) * (1 - o.position.z / S.D));
  o.rotation.set(pose.rx + turn * .9, pose.ry - turn * 3.4, pose.rz + turn * 1.1);
  S.homeOpen = Math.max(S.homeOpen, hump(span(k, 0, .22)), f.still ? 0 : .4 * k);
};

// Tools work in front of the page, but on their way past the heading they go behind its words. Has this one come out from there?
export const isClear = (f, o, k) => { const h = f.box('h2'); return k > .995 || -o.position.y - o.scale.y * 1.4 > h.y + h.h; };
// In front of the page or behind its words. This walks through the whole object, so only when it changes.
export const putInFront = (S, o, front) => { if (o.userData.front !== front) { o.userData.front = front; S.toFront(o, front); } };
