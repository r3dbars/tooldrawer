// The brush on its way out of the T in the header, and home again. The heading is never covered, so it flies past it: small, through the gap above it, and round its end.
import { clamp, mix, smooth, span } from '../../engine/ease.js';
import { SWEPT, WALL } from './film.js';
import { toward } from './moves.js';

const LONG = .2; // how much of a screen the way back into the T takes

export const makeTrip = (S, c, g) => {
  const trip = { c, enter: 0, leave: 0, y0: 0 }; // this is what S.carry wants to know

  // It leaves the T when the words of the chapter before have gone under the header, so it never flies across them. That is a short piece of scroll, so it takes
  // at least half a second for it. But when there is something to sweep, it is there. It also needs a quarter of a second to get home, however hard the page is
  // scrolled, and it doesn't go before its work is done.
  const step = (f, at, dt) => {
    trip.enter = Math.max(Math.min(span(f.enter, .84, 1), trip.enter + dt * 2), clamp(at.sweep - WALL));
    trip.leave = toward(trip.leave, !at.mine && at.sweep < SWEPT ? 0 : f.leave, dt * .8); trip.y0 = f.y0;
  };
  // Who comes back from the chapter below finds it in the T.
  const wake = f => { trip.enter = 0; trip.leave = f.leave; };

  // Puts the brush where it is on that way. `pose` is where its work wants it. Returns how far out it is, 0 to 1.
  const carry = (f, o, pose) => {
    // While the page goes up, it stays under the header and gets smaller, and it doesn't leave before the heading is out of its way.
    const away = Math.max(.02, (g.title.y + g.title.h - g.header) / f.vh), high = .55 + .85 * Math.abs(Math.cos(pose.rz)); // how far it reaches up from its middle
    if (f.leave > 0) { pose.s *= 1 - .35 * smooth(span(trip.leave, 0, away)); pose.y = Math.max(pose.y, f.leave * f.vh + g.header + pose.s * high); }
    const out = S.carry(trip, o, pose, { from: 0, away, gone: away + LONG, spin: .35 }); if (trip.leave > 0 || out >= 1 || out <= 0) return out;
    // On the way in, S.carry would take it straight across the heading.
    const { lane } = g, first = smooth(span(trip.enter, 0, .56)), then = span(trip.enter, .36, 1), over = smooth(span(then, 0, .8)), down = smooth(span(then, .2, 1));
    o.position.set(mix(mix(S.home.x - c.x, lane.x, first), pose.x, over), -mix(mix(S.home.y + S.scroll - f.y0, lane.y, first), pose.y, down), mix(0, pose.z, down));
    o.scale.setScalar(mix(mix(6 * f.u, lane.size, first), pose.s, down)); o.rotation.z += (Math.PI / 2 - pose.rz) * (1 - down); return out;
  };
  return { step, wake, carry, arrived: () => trip.enter > .97 };
};
