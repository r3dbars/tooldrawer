// How a heavy thing hangs from a cord: a stiff slab, a cord that can pull but never push, and gravity.
// Lengths are in widths of the tag, so it moves the same on every screen. y points down, and 0,0 is where the cord is tied.
const GRAVITY = 7.2;
const STIFF = 4200, DEAD = 64; // how hard the cord is to stretch, and how quickly it stops bouncing
const AIR = 2, SWAY = 1.5;     // what slows the swing, and the wobble of the tag against its cord
const STEP = 1 / 480;          // seconds. The cord is so stiff that it would blow up in bigger steps.

// below: from where the cord holds the slab to the middle of the slab. spread: how far its weight is from its middle, squared.
export const createSwing = (below, spread) => {
  // The middle of the slab, its tilt, and how fast all of that changes.
  // taut: the cord is tight. jerk: how fast the slab was still falling when the cord went tight in this frame, or 0.
  const s = { x: 0, y: 0, tilt: 0, vx: 0, vy: 0, vt: 0, taut: false, jerk: 0 };
  let owed = 0;

  // Hangs from a tight cord, still and straight down, or at an angle and swinging, with some wobble of its own. up: how far the place where it is tied has been lifted.
  s.hang = (cord, up, angle = 0, speed = 0, wobble = 0) => {
    const long = cord + GRAVITY / STIFF + below, across = Math.sin(angle) * long, down = Math.cos(angle) * long;
    s.x = across; s.y = down - up; s.tilt = angle;
    s.vx = down * speed; s.vy = -across * speed; s.vt = speed + wobble; s.taut = true; s.jerk = 0;
  };

  // wind: a push from the side. hand: { x, y, rx, ry }, a finger at x, y that holds the slab at rx, ry from its middle, or null.
  const step = (cord, up, wind, hand) => {
    const sin = Math.sin(s.tilt), cos = Math.cos(s.tilt);
    // The cord: from where it is tied to where it holds the slab, how fast that spot moves away, and how hard the cord pulls it back.
    const px = s.x - below * sin, py = s.y - below * cos + up, long = Math.hypot(px, py) || 1e-6, nx = px / long, ny = py / long;
    const away = nx * (s.vx - below * cos * s.vt) + ny * (s.vy + below * sin * s.vt), over = py > 0 ? long - cord : 0;
    const pull = over > 0 ? Math.max(0, over * STIFF + away * DEAD) : 0;
    s.taut = over > 0;
    if (s.taut) s.jerk = Math.max(s.jerk, away);

    let fx = wind - pull * nx, fy = GRAVITY - pull * ny, turn = below * pull * (nx * cos - ny * sin);
    if (hand) {
      const hx = (hand.x - s.x - hand.rx) * 34 - s.vx * 6, hy = (hand.y - s.y - hand.ry) * 34 - s.vy * 6;
      fx += hx; fy += hy; turn += hx * hand.ry - hy * hand.rx;
    }
    s.vx += (fx - AIR * s.vx) * STEP; s.vy += (fy - AIR * s.vy) * STEP; s.vt += (turn / spread - SWAY * s.vt) * STEP;
    s.x += s.vx * STEP; s.y += s.vy * STEP; s.tilt += s.vt * STEP;
  };
  s.run = (dt, { cord, up, wind, hand }) => {
    s.jerk = 0;
    for (owed += dt; owed > STEP; owed -= STEP) step(cord, up, wind, hand);
    // Once nobody could see it move any more, it stops.
    const moving = Math.abs(s.x) + Math.abs(s.tilt) + Math.abs(s.vx) + Math.abs(s.vy) + Math.abs(s.vt);
    if (!hand && Math.abs(wind) < .002 && moving < .003) s.hang(cord, up);
  };

  // Where the cord holds the slab.
  s.ring = out => { out.x = s.x - below * Math.sin(s.tilt); out.y = s.y - below * Math.cos(s.tilt); return out; };
  return s;
};
