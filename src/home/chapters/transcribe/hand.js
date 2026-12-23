// How the pencil is held: how big it is, how it leans, sways and rolls, where it lies down, and how it comes and goes. The route says where the point is.
import { pencil } from '../../engine/kit/index.js';
import { PI, THREE, V3, mesh } from '../../engine/forms.js';
import { clamp, easeInOut, easeOut, hump, mix, smooth, span } from '../../engine/ease.js';

// It writes the way it does in a right hand: point up and to the left, the rest running off at the lower right. So it only ever covers sound that isn't
// written yet. Its slope is 0 when it lies flat and PI/2 when it stands with its point up. In the first row it starts with the slope `first`, in the last one
// with `last`, and `across` units further to the right it stands up by `more`. Near the right edge of a tall screen it stands up by `brim` on top of that, or
// only its point would be left in the picture. It stays off the button wherever it can: on a wide screen it passes under it, and for that it stands up as far
// as `limit`. On a tall one it passes over it, and lies down as far as `limit`. `size` is px for one of its units. Lengths are in poster units.
const WIDE = { size: 36.1, first: .63, last: .3, more: .3, across: 60, brim: 0, limit: 1.45 };
const TALL = { size: 60, first: .76, last: .76, more: .5, across: 75, brim: .35, limit: .44 };
// While it is out its barrel is longer than in the drawer, or its other end shows in the corner of a tall screen. HALF is half its thickness, LONG its whole
// length, and CONE the angle between its middle and the edge of the sharpened part.
const LONGER = 1.1, BARREL = 1.75, HALF = .256, LONG = 3.01 + LONGER, THIN = 2 * HALF / LONG, CONE = .355;
// A thin black edge all around it, because its white would melt into the white button and its blue into the sound. It is the far side of a slightly
// thicker pencil, and it runs out to nothing at the point.
const black = new THREE.MeshBasicMaterial({ color: 0, side: THREE.BackSide }), sleeve = (low, long) => new THREE.CylinderGeometry(HALF, low, long, 6, 1, true);
// The part of the chapter's way in during which it comes out of the T. How long it takes to get to a line somebody wants to hear and how long to get back, in
// seconds. And how far behind the point it is held while it writes, and when it lies at home and looks round. That is near its other end, which would swing
// into the button.
const LEAVES = .56, TO = .62, GRIP = 1.15, HINGE = 3.3;
export const LANDED = .94, BACK = 1.1;

export const makeHand = (S, c) => {
  const it = pencil(), { body, tip } = it.userData; body.rotation.z = 0;
  // The parts in the order of kit/pencil.js: barrel, wood, lead, and everything at the other end.
  const [barrel, wood, , ...end] = body.children.filter(o => o.isMesh), barrelY = barrel.position.y, endY = end.map(o => o.position.y);
  mesh(barrel, sleeve(HALF, BARREL), black); mesh(wood, sleeve(.002, .63), black, 0, -.065);
  // It writes in front of the page. With reduced motion it never leaves its home, and passes behind the header like everything else.
  c.group.add(S.still ? it : S.toFront(it));
  const stretch = k => { const more = LONGER * k; barrel.scale.y = 1 + more / BARREL; barrel.position.y = barrelY + more / 2; end.forEach((o, i) => { o.position.y = endY[i] + more; }); };
  const now = { x: 0, y: 0, turn: 0, roll: 0, size: 0 }, was = { ...now }, pose = { x: 0, y: 0, s: 1, rz: 0 }, off = new V3(), corner = { x: 0, y: 0 };
  let hold = WIDE, unit = 1, brim = 0, round = 0, base = 0, past = 0, lane = 0, blend = 1, travel = TO;
  // From the middle of the pencil to its point, in px.
  const toPoint = () => off.copy(tip.position).multiplyScalar(it.scale.x).applyEuler(it.rotation);

  // The way out of the T and back, for the point. `k` is how far out it is.
  const fly = (f, k) => {
    const hx = S.home.x - f.c.x, hy = S.home.y + S.scroll - f.y0, { tall, v } = f; let x, y;
    if (f.enter < 1) {
      // It turns round while it is still small, and after that it only comes closer. It goes round the end of the headline.
      it.rotation.z = now.turn + 3.3 * (1 - smooth(span(k, .04, .5))); it.scale.setScalar(mix(Math.max(8, .83 * v), now.size, smooth(span(k, .02, 1)) ** (tall ? 1.8 : 1.3)));
      x = mix(hx, now.x, smooth(span(k, 0, .75))) + round * hump(span(k, .3, 1)); y = mix(hy, now.y, smooth(span(k, .3, .97))) + 9 * v * hump(k);
    } else {
      // Point first, under the last line. It moves up with the page, and into the T when that line has gone. From beside the lines it first
      // goes round their ends, and by then it lies flat, above the button.
      const left = 1 - k, down = span(left, 0, .34), low = mix(now.y, lane, smooth(down)); it.rotation.z = mix(now.turn, -1.55, smooth(down)); it.scale.setScalar(mix(now.size, Math.max(6, .42 * v), smooth(left) ** .55));
      x = mix(now.x, hx, smooth(span(left, .1, 1))) + Math.max(0, past - now.x) * hump(down); y = mix(hy, low, smooth((low - hy) / (lane - base)));
    }
    toPoint(); it.position.set(x - off.x, -y - off.y, 0);
  };

  const hand = {
    // Its size while it writes. And its home: where its point is when it lies at rest, how it leans, how big it is there, and how far to the right it swings on its way there.
    size: 1, home: { x: 0, y: 0, lean: 0, size: 1, round: 0 },
    // `head` and `button` are the boxes of the headline and the button.
    measure(f, page, head, button) {
      const { tall, v, vw } = f, { rows, em } = page, { home } = hand, last = rows.at(-1), edge = rows[0].x, air = em * .36; hold = tall ? TALL : WIDE; hand.size = hold.size * v; unit = v; brim = vw - 5 * v;
      // The lower the row, the more it lies down at the left, to stay off the link in the foot.
      rows.forEach((r, i) => { r.slope = mix(hold.first, hold.last, easeOut(i / (rows.length - 1), 1.6)); });
      // The corner of the button it has to pass, and how far to the right of the first line it has to stay on its way in.
      corner.x = tall ? button.x + button.w + air : button.x - air; corner.y = tall ? button.y - air : button.y + button.h + air; round = head.x + head.w + (tall ? air : 2 * em) - edge;
      // Home is the free space beside the lines, from the second one down to the button, or on a tall screen the space under them. All of it can be seen there, and
      // it is as large as it can be. Beside the lines it is as steep as it must be to stay clear of every word.
      const right = vw - edge, wide = right - edge, top = tall ? last.base + em * .3 + air : rows[1].base - em * .55, low = button.y - (tall ? air : em * .7), high = low - top;
      const lay = slope => {
        const a = Math.cos(slope), b = Math.sin(slope), long = Math.min(wide / (a + THIN * b), high / (b + THIN * a)), x = right - long * (a + THIN / 2 * b), y = (top + low - long * b) / 2, free = long * THIN / 2 + em * .35;
        Object.assign(home, { x, y, lean: -slope - PI / 2, size: long / LONG });
        return rows.every(r => (x - r.end) * b + (r.base - em * .75 - y) * a > free || (r.end - x) * a + (r.base + em * .05 - y) * b < em * -.4);
      };
      if (tall) lay(clamp(Math.atan(high / wide - THIN), .05, .6)); else for (let slope = .61; !lay(slope) && slope < 1.1;) slope += .02;
      // Beside the lines, all its ways go round the end of the last line but one, which is the longest.
      base = last.base; past = tall ? 0 : rows.at(-2).end + em * .7; home.round = tall ? 0 : Math.max(0, past - last.end) + em * 4.3;
      // The height of its way back.
      lane = Math.max(home.y, base + em * 1.1);
    },
    // How it leans when it writes this row and its point is at x and y. At the left margin it lies down, and it stands up on its way to the right.
    wrist(row, x, y) {
      const slope = row.slope + hold.more * smooth(span(x, row.x, row.x + hold.across * unit)) + hold.brim * smooth(span(x, brim - 23 * unit, brim));
      const px = corner.x - x, py = corner.y - y, half = Math.min(CONE, Math.asin(Math.min(1, HALF * hand.size / Math.hypot(px, py)))), to = Math.atan2(py, px);
      return -PI / 2 - (hold === TALL ? Math.min(slope, Math.max(to - half, hold.limit)) : Math.max(slope, Math.min(to + half, hold.limit)));
    },
    // The angle it has to turn by, at home, to look at a line. Beside the lines it can turn to each of them, and under them it only lifts its point.
    look: line => hold === WIDE ? line * .105 - .26 : -.07,
    // Call this when something else starts to move the pencil. It then travels there from where it is.
    release(seconds = TO) { Object.assign(was, now); blend = 0; travel = seconds; },
    // `em` is the size of the type. `nod` is a small angle: below 0 the point goes up, above 0 down.
    move(f, at, em, nod) {
      // Writing makes it sway, roll and hop a little. All of it hangs on the place on the page, so it stops when you stop.
      const { lean } = at, letters = at.x / em, busy = 1 - at.away, grip = mix(GRIP, HINGE, at.away) * at.size;
      now.turn = lean + Math.sin(letters * .9) * .03 * busy + nod; now.roll = Math.sin(letters * .45) * .22; now.size = at.size;
      now.x = at.x + grip * (Math.sin(lean + nod) - Math.sin(lean)); now.y = at.y + grip * (Math.cos(lean + nod) - Math.cos(lean)) - Math.abs(Math.sin(letters * 1.3)) * em * .07 * busy;
      if (blend < 1) {
        blend = Math.min(1, blend + f.dt / travel); const k = easeInOut(blend), far = Math.min(1, Math.hypot(now.x - was.x, now.y - was.y) / em / 6);
        for (const q in now) now[q] = mix(was[q], now[q], k); now.y -= hump(k) * far * em * busy; if (was.y > base - em) now.x += hump(k) * .75 * Math.max(0, past - was.x) * at.away;
      }
      it.scale.setScalar(now.size); it.rotation.set(0, 0, now.turn); body.rotation.y = now.roll; toPoint();
      pose.x = now.x - off.x; pose.y = now.y + off.y; pose.s = now.size; pose.rz = now.turn;
      // It sets off for the T before the page has carried it up to the header.
      const gone = (lane - S.home.y) / f.vh, away = Math.min(gone - .44, (hand.home.y - S.home.y) / f.vh - .3), out = S.carry(f, it, pose, { from: LEAVES, to: LANDED, spin: 0, away, gone }); stretch(out); if (out < 1) fly(f, out); return out;
    },
  };
  return hand;
};
