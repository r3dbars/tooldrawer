// What the brush does while it is at home, before the first stroke and after the last one: it arrives with some weight, it wakes up when a hand comes near, so
// you can see that it can be picked up, and it answers to the scroll.
const DROP = .13;   // seconds
const MIDDLE = 1.3; // how far its middle is from the ends of the bristles, counted in its size

export const makeLying = () => {
  let landed = 0; // seconds since it came out of the T
  // `rest` says how much it is at home, 0 to 1.
  return (at, held, rest, arrived, dt) => {
    landed = arrived ? landed + dt : 0; if (!rest) return;
    // It drops the last bit of the way, and its bristles take the blow.
    const t = landed - DROP, blow = t < 0 ? 0 : Math.exp(-t * 12) * Math.cos(t * 18);
    held.y += held.size * (.03 * blow - .1 * (1 - Math.min(1, landed / DROP) ** 2)) * rest; held.spread += .9 * Math.max(0, blow) * rest;

    // The end that is closest to the hand rises most, like a seesaw. Which way that turns it depends on where the handle points.
    const near = at.near * rest, way = Math.sign(Math.cos(held.aim)), tilt = way * near * at.side * .09 + rest * at.lean * .05, r = MIDDLE * held.size;
    held.x += r * (Math.cos(held.aim) - Math.cos(held.aim + tilt)); held.y += r * (Math.sin(held.aim + tilt) - Math.sin(held.aim)) - near * held.size * .07;
    held.aim += tilt; held.spread += near * .35;
  };
};
