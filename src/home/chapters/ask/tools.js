// The tools in the drawer: how each one stands, the file next to it, and the movement it was made for.
import { THREE, group } from '../../engine/forms.js';
import { TOOLS } from '../../engine/kit/index.js';
import { easeInOut, hump, mix, smooth, span } from '../../engine/ease.js';
import { VIDEO } from './files.js';

// rx, ry, rz: how it is turned. cut: where the edge of the drawer crosses it, as a share of its height from below. fill: how much of the room
// it takes: the brush swings up and the stamp jumps. dx: how far it stands from the middle of the drawer, in heights. file: what it works on, and
// that one's place and size, measured the same way.
const STAND = {
  clean: { rx: .1, ry: -.4, rz: Math.PI - .16, cut: .24, fill: .93, dx: -.3, file: { kind: 'sound', dx: .5, size: .62 } },
  voice: { rx: .1, ry: -.5, rz: .5, cut: .16, dx: .22, file: { kind: 'text', dx: -.62, size: .62 } },
  upscale: { rx: 0, ry: -.1, rz: -.34, cut: .25, dx: .32, file: { kind: 'photo', dx: -.52, size: .54 } },
  captions: { rx: .3, ry: -.4, rz: .14, cut: .06, fill: .88, dx: -.46, file: { kind: 'video', dx: .5, size: .62 } },
  reframe: { rx: 0, ry: 0, rz: 0, cut: .069, fill: .888, dx: 0, file: { kind: 'video', dx: 0, size: .92 } },
  transcribe: { rx: .1, ry: -.3, rz: -.08, cut: .06, dx: -.36, file: { kind: 'sound', dx: .44, size: .62 } },
  cutout: { rx: -.1, ry: -.18, rz: Math.PI - .12, cut: .3, dx: -.44, file: { kind: 'person', dx: .46, size: .62 } },
  fillers: { rx: .1, ry: -.35, rz: -.2, cut: .14, fill: .86, dx: -.48, file: { kind: 'video', dx: .52, size: .62 } },
};
// The opening of the frame, in its own units. It starts round the whole picture of the video, and ends 9 to 16. UNIT: the frame's unit, in the video's.
const HIGH = 2.05, TALL = HIGH * 9 / 16, UNIT = VIDEO.high / HIGH, WIDE = VIDEO.wide / UNIT;

// How far a tool comes forward to pass in front of its file, in heights.
const NEAR = .36;
// In seconds. ROUND: from one time a tool does its work to the next. GESTURE: one movement on the spot. HOP: one hop of the stamp.
const ROUND = 5, GESTURE = 1.5, HOP = .46;
// Where the stamp comes down, in heights from its own place: on the three words of the video, and back home.
const HOPS = [0, .66, .89, 1.12, 0];
// People who asked for less movement see this moment, when the work is done.
const DONE = 2.4;

// Each returns how much of its work is done, 0 to 1. it.x, it.y, it.z: how far it has gone from its place, in heights. it.does: its own movements.
// s: seconds since it began. file: what it works on.
const sweep = (it, s) => { const at = s % ROUND; it.does.act(at < GESTURE ? hump(at / GESTURE) : 0, at); return span(at, .1, GESTURE); };
const WORK = {
  // It goes over to the recording, wipes across it and goes back. What it has passed is clean.
  clean(it, s) {
    const at = s % ROUND, wiped = easeInOut(span(at, .3, 1.05)), away = smooth(span(at, 0, .36)) - smooth(span(at, 1.02, 1.55));
    it.x = mix(.36, .88, wiped) * away; it.y = -.3 * away; it.z = NEAR * away; it.does.bend(.7 * hump(span(at, .3, 1.05))); return wiped;
  },
  // It hops along the video, and each time it comes down it leaves a word behind.
  captions(it, s) {
    const at = s % ROUND / HOP, n = Math.floor(at), up = span(at - n, .22, 1); if (n > 3) return 1;
    it.x = mix(HOPS[n], HOPS[n + 1], easeInOut(up)); it.y = .17 * (1 - ((up - .62) / (up < .62 ? .62 : .38)) ** 2); it.z = NEAR * (n ? n > 2 ? 1 - up : 1 : up); return n / 3;
  },
  // It closes on the middle of the video, and then goes along with whoever is talking.
  reframe(it, s, file) {
    const closed = easeInOut(span(s, .15, 1)), wide = mix(WIDE, TALL, closed), walk = t => closed * Math.sin(Math.max(0, t - DONE) * 1.1) * .42, x = walk(s);
    file.speaker.position.x = walk(s + .16) * UNIT;
    it.does.size(wide, HIGH); it.does.body.position.x = x; file.crop((x - wide / 2) * UNIT, (x + wide / 2) * UNIT, closed); return closed;
  },
  upscale(it, s) { it.does.act(.5 * Math.min(1, s), s * .55); return 0; },
};

export const standing = parent => {
  const all = {}, size = new THREE.Box3();
  for (const [id, { rx, ry, rz, cut, fill = 1, dx, file }] of Object.entries(STAND)) {
    const o = group(parent), tool = TOOLS[id](), does = tool.userData; o.add(tool); if (id === 'reframe') { does.size(WIDE, HIGH); does.body.rotation.z = 0; }
    tool.rotation.set(rx, ry, rz); o.updateMatrixWorld(true);
    const { min, max } = size.setFromObject(tool), line = mix(min.y, max.y, cut); tool.position.set(-(max.x + min.x) / 2, -line, 0); o.visible = false;
    all[id] = { o, does, dx, file, tall: (max.y - line) / fill, x: 0, y: 0, z: 0, since: 0, done: 0 };
  }
  return {
    all, ids: Object.keys(all),
    // Puts one tool at x, z, with the edge of the drawer at y, so tall that it fills the room above the edge. up: 0 is inside, 1 is standing.
    // near: how close together a tool and its file stand. On a phone they have less room.
    stand(id, up, { x, y, z, room, near, lean }) {
      const it = all[id], { o, tall, dx } = it; o.visible = up > .02; if (!o.visible) return;
      o.scale.setScalar(room / tall * mix(.5, 1, Math.min(1, up))); o.rotation.z = lean;
      o.position.set(x + (dx + it.x) * near * room, -y + room * (it.y - (1 - up) * .64), z + it.z * room);
    },
    // Once there is something to do a tool does it, and again every few seconds for as long as nobody goes on.
    // In a still picture the brush is only half way through, or nobody would know what it did.
    work(id, on, still, dt, file) {
      const it = all[id]; it.since = !on ? 0 : still ? DONE : it.since + dt; it.x = it.y = it.z = 0;
      it.done = (WORK[id] ?? sweep)(it, it.since, file); if (still && id === 'clean') it.done = .5;
    },
  };
};
