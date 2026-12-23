// The way down. Each tool drops out of the little T in the header, in a straight line, into the drawer of the big one.
import { Spring, clamp, easeIn, easeOut, hump, mix, smooth, span } from '../../engine/ease.js';
import { V3 } from '../../engine/forms.js';
import { FLOOR, RIM } from './name.js';
import { FIRST, HOP, IN, STEP, STUCK, TAKES, TURN } from './show.js';

const FRAME = 7; // the last one

// How each tool holds itself. rz stands it upright, because the kit makes them lean, so it goes in without touching the sides.
// ry shows its best side. size makes them look equally big.
export const HANG = [
  { rz: -.28, ry: -.5, size: .8 }, // megaphone
  { rz: .5, ry: .3, size: 1.04 }, // pencil
  { rz: .42, ry: .35, size: 1 }, // brush
  { rz: Math.PI, ry: .3, size: .96 }, // scissors, blades down
  { rz: -.5, ry: .3, size: 1 }, // lens
  { rz: -.3, ry: -.25, size: .92 }, // magnet
  { rz: .16, ry: .4, size: .98 }, // stamp
  { rz: .1, ry: 0, size: 1.42 }, // frame: too wide for the drawer, and tall it only just fits
];
// How big they are at the drawer, in logo units. On a phone the drawer is small and the way down is long, so there they are bigger, most
// of all halfway, and the rails of the frame are thicker, or they would be a row of single dots.
const BIG = { hand: 59, swell: 1, rail: 1 }, PHONE = { hand: 74, swell: .5, rail: 1.6 };
const CROWD = .092; // on a low screen the way is short. This share of it keeps them from touching each other

const SIDE = 74; // from the middle of the drawer to its wall, in logo units
const LEAP = 120; // how high the frame jumps, in logo units: clear of the lid behind it, with black all around it
const CORNERS = .48; // how much the frame's corners add to its opening, in its own units
const SHADE = 110; // px under the little T where the shade of the header still lies over things

// Something wide that lands on two edges rocks from one to the other, faster and smaller, until it lies still. t is in seconds.
const ROCKS = .55, KNOCKS = [0, .14, .24, .32, .38];
const rocking = t => {
  const left = 1 - t / ROCKS;
  return left > 0 ? .16 * left * left * Math.sin(11 * Math.log(left)) : 0;
};

// x, y and z in px, y down. size is the size in px of one of the tool's own units.
export const put = (o, x, y, z, size, rx, ry, rz) => {
  o.position.set(x, -y, z);
  o.scale.setScalar(size);
  o.rotation.set(rx, ry, rz);
};

// In front of the page, or behind it again. The stage has to visit every part of a thing for that, so only when it changes.
export const inFront = (S, o, on) => {
  if (o.userData.inFront === on) return;
  o.userData.inFront = on;
  S.toFront(o, on);
};

export const makeFall = (S, tools, name) => {
  const home = new V3(), floor = new V3(), rim = new V3(); // the little T, the floor of the drawer, and the height of its rim
  const sag = new Spring(0, 900, 26);
  let unit = 1, hand = 1, swell = 0; // px per logo unit, and the size of the tools at the drawer and halfway
  let lying = 9, busy = 0; // seconds since the frame landed, and until the next note may sound

  const sizeAt = n => mix(.07, 1, n ** .64); // a speck that fits inside the little T, full size in the drawer
  const line = n => mix(home.x, floor.x, smooth(span(n, 0, .13))); // out of the little T and over the drawer at once, then straight down

  // One of the first seven. k goes from 0 in the header to 1 on the floor of the drawer.
  const drop = (i, k) => {
    const o = tools[i], hang = HANG[i], n = Math.min(1, k * k); // faster and faster
    // Past the floor it goes on at the speed it landed with. The floor hides it, see name.js. Once it has sunk by its own length it is
    // gone, or it would come out from under the name.
    const past = Math.max(0, k - 1) * 2;
    o.visible = k > 0 && past * (floor.y - home.y) < hand * 2;
    if (!o.visible) return;
    const size = hand * hang.size * sizeAt(n) * (1 + swell * hump(n ** 1.3)), wiggle = Math.sin(k * 6 + i) * .22 * (1 - n);
    put(o, line(n), mix(home.y, floor.y, n + past), mix(0, floor.z, n), size, .15, hang.ry * mix(-.4, 1, n), hang.rz + wiggle);
  };

  const dropFrame = (s, k) => {
    const o = tools[FRAME], hang = HANG[FRAME], n = clamp(k) ** 2, up = easeOut(span(s, ...HOP), 2), go = easeIn(span(s, ...IN), 2);
    // It lies on the drawer like a lid, so the drawer goes dark. Orange on orange, nobody would see what is stuck there.
    name.shade(.92 * smooth(span(k, .85, .98)) * (1 - up));
    o.visible = k > 0 && go < 1;
    if (!o.visible) return;
    // It goes a little further than tall and snaps back, like anything that slides until it clicks.
    o.userData.shape(smooth(span(s, ...TURN)) + .08 * hump(span(s, TURN[1] - .006, TURN[1] + .02)));
    const full = BIG.hand * unit * hang.size, half = (o.userData.h + CORNERS) * full / 2, tip = rocking(lying) * (1 - up);
    const across = rim.y - half - (up * LEAP + Math.abs(Math.sin(tip)) * SIDE) * unit, y = mix(across, floor.y + half, go);
    const size = full * sizeAt(n) * mix(Math.min(1, hand / unit / BIG.hand), 1, n), wiggle = Math.sin(k * 7) * .3 * (1 - n);
    put(o, line(n), mix(home.y, y, n), mix(0, rim.z, n), size, .1, mix(-.5, 0, n), hang.rz + tip + wiggle);
  };

  // What is heard and felt on the way: a note for each tool that lands, lower every time, and the drawer sags a little under it.
  // The frame clatters. It pushes the drawer down when it jumps, clicks when it is tall, and its note comes when it is in.
  const note = n => {
    S.sound.ui('note', { n, v: .1, pan: -.6, delay: busy });
    busy += .06; // after a flick they land faster than anyone can hear, so then the notes wait for each other
  };
  const clatter = () => {
    lying = 0;
    KNOCKS.forEach((delay, i) => {
      const right = i % 2;
      S.sound.ui('tok', { v: .4 * .66 ** i, k: 1.25 + right * .2, pan: -.7 + right * .15, delay });
    });
  };
  const click = () => S.sound.ui('tok', { v: .3, k: 1.8, pan: -.6 });
  const STEPS = [
    ...HANG.slice(0, FRAME).map((_, i) => ({ at: FIRST + i * STEP + .93 * TAKES, push: 300, play: () => note(11 - i) })),
    { at: STUCK - .005, push: 460, play: clatter },
    { at: HOP[0], push: 340 },
    { at: TURN[1], play: click },
    { at: mix(...IN, .7), push: 460, play: () => note(4) },
  ];

  return {
    // The size of the tools at the drawer, in px of one of their own units.
    get hand() { return hand; },
    // How far the front of the drawer is pushed down right now, in logo units.
    sag: dt => sag.to(0, dt),
    // Where the two Ts are, and how big everything is between them. b is the box of the flat name.
    measure(f, b) {
      const { hand: most, swell: more, rail } = f.phone && f.tall ? PHONE : BIG;
      unit = name.unit(b);
      name.inside(FLOOR, floor);
      name.inside(RIM, rim);
      home.set(S.home.x - f.c.x, S.home.y + S.scroll - f.y0, 0);
      const room = (floor.y - home.y) * CROWD;
      hand = Math.min(most * unit, room);
      swell = clamp(room / hand - 1, 0, more);
      for (const q of tools[FRAME].userData.rails) q.scale.x = q.scale.z = rail;
    },
    // s: how far the show is, and where it was in the frame before. Only on the way forward something lands.
    pose(s, before, dt) {
      lying += dt;
      busy = Math.max(0, busy - dt);
      for (const { at, push, play } of STEPS) {
        if (s < at || before >= at) continue;
        if (push) sag.v = push;
        play?.();
      }
      tools.forEach((o, i) => {
        const k = (s - FIRST - i * STEP) / TAKES;
        if (i === FRAME) dropFrame(s, k); else drop(i, k);
        inFront(S, o, o.visible && -o.position.y < home.y + SHADE);
      });
    },
  };
};
