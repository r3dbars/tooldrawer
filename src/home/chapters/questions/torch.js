// The torch: where it points, how bright a spot is, and the sums every material on the wall shares.
// The light is worked out for every pixel, so its pool is round, it catches the edge of each front, and it ends in real black.
import { THREE } from '../../engine/forms.js';
import { damp, mix, smooth, span } from '../../engine/ease.js';

// The dither pass in stage.js picks a colour by brightness. ink(.5) comes out of it at exactly brightness .5, and hot(.5) does the same
// on the orange scale, so the steps of the pool can be put where they look best. `open` is how open the drawer is that a pixel is on.
// An open drawer is never quite dark, or only its handle would be left hanging there.
export const TORCH = `uniform vec3 torch; uniform float reach, power, hush, ember; varying vec3 at;
vec3 ink(float l) { float v = pow(max(l, 0.), 2.2); return vec3(v / (1. - .32 * v)); }
vec3 hot(float l) { return ink(l / .8) * vec3(1., .04, .01); }
float pool(vec2 p, float open) { return max(1. - pow(min(distance(p, torch.xy) / max(reach * (1. - hush * (1. - open)), 1.), 1.), 1.5), .3 * open); }
`;

// `title` is the drawer with the headline, `first` the one with the first question, and `last`, which is Justin's, hangs in the lowest row.
// `bulb` is another light, { on, x, y }: see bulb.js.
export const makeTorch = (title, first, last, bulb) => {
  const uniforms = {
    torch: { value: new THREE.Vector3(0, 0, 300) }, reach: { value: 400 }, power: { value: 0 },
    hush: { value: 0 }, // narrows the light, until it is only on the open drawer
    ember: { value: 0 }, // lets the trays glow a little in the dark while the wall comes in
  };
  const at = { x: 0, y: 0, z: 0, reach: 0 }, aim = { ...at };
  let still = false, was = 0;

  // It is on what you are reading, on the drawer the keyboard is on, in your hand, or on its way down the wall with the scroll. Returns how much
  // of the scrolling it does not follow: none while it is on a drawer, all while it is in your hand. Until then it follows half way, so
  // that the wall slides through it.
  const choose = (f, shift, { open, held, moved }) => {
    const { v, tall, mouse } = f;
    const point = (x, y, loose) => {
      aim.x = x;
      aim.y = y;
      return loose;
    };
    if (bulb.on) { // it reaches the farthest corner
      aim.reach = 1.15 * Math.hypot(Math.max(bulb.x, f.vw - bulb.x), Math.max(bulb.y, f.vh - bulb.y));
      aim.z = aim.reach * .3;
      return point(bulb.x, bulb.y, 0);
    }
    aim.z = (tall ? 28 : 11) * v;
    aim.reach = (tall ? 56 : 26.5) * v;
    if (open && (open.calm || !moved)) return point(open.pose.x - open.pose.w * .25, open.pose.y - open.pose.h * .1, 0);
    if (held) return point(held.x, held.y, 0);
    if (moved) return point(mouse.x, mouse.y, 1);
    if (!tall && !mouse.touch) return point(mix(title.x, first.x, .55), f.vh * .325 + shift / 2, .5);
    const walk = smooth(span(f.s, .1, .9)); // to and fro, once per row or so, and it ends at Justin's drawer
    return point(f.vw * (.5 + .2 * Math.sin(walk * 7.85)), mix(first.y, last.y - last.h * .5, walk) + Math.min(shift, 0) / 2, shift < 0 ? .5 : 0);
  };

  return {
    uniforms,
    // How bright a spot on the wall is, from 0 to 1. The same sum as pool() above. Of a thing that reaches w px to both sides and h px up and
    // down, it takes the brightest spot.
    on(x, y, open = 0, w = 0, h = 0) {
      const narrow = 1 - uniforms.hush.value * (1 - open);
      if (still) return narrow;
      const away = Math.hypot(Math.max(0, Math.abs(x - at.x) - w), Math.max(0, Math.abs(y - at.y) - h));
      return Math.max(1 - Math.min(1, away / Math.max(at.reach * narrow, 1)) ** 1.5, .3 * open);
    },

    // `rise` is how far an open drawer has come toward the reader. The torch keeps its distance.
    follow(f, hands, rise, jump) {
      const { t, dt, v } = f, { torch, reach, power, hush, ember } = uniforms, { open, moved } = hands, calm = !!open?.calm;
      const shift = f.scroll - f.y0; // how far the wall still is, or already is, from its place
      at.y += (shift - was) * choose(f, shift, hands);
      was = shift;
      for (const key in at) at[key] = jump ? aim[key] : damp(at[key], aim[key], moved && !open ? 14 : 8, dt);
      // It only narrows once it is there. A light that shrinks on the way looks like a ball.
      const there = hush.value > .5 || Math.hypot(at.x - aim.x, at.y - aim.y) < (f.tall ? 30 : 15) * v;
      hush.value = jump ? +calm : damp(hush.value, +(calm && there), 12, dt);

      still = f.still;
      if (still && bulb.on) { // the light of the bulb, which stands still by itself
        torch.value.set(aim.x, -aim.y, aim.z + rise);
        reach.value = aim.reach;
        power.value = .82;
        return;
      }
      if (still) { // one even light from far above
        torch.value.set(f.vw / 2, f.vh * 2, f.vh * 5);
        reach.value = 9999;
        power.value = calm ? .5 : .2;
        return;
      }
      const sway = open ? 0 : 3 * f.u, swing = open ? 0 : f.lean * 6 * v; // nobody holds a torch quite still, least of all while scrolling
      torch.value.set(at.x + Math.sin(t * 1.1) * sway, -at.y + Math.sin(t * .83 + 1) * sway - swing, at.z + rise);
      reach.value = at.reach;
      power.value = .82;
      ember.value = (f.tall ? .42 : .3) * (1 - smooth(span(f.enter, .9, 1)));
    },
  };
};
