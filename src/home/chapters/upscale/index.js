// A photo the size of a stamp. The lens comes out of the T, reads the words right under it, goes over to the stamp, and then comes straight at you until
// its ring has gone past your face. What is left is the real enlargement, four times as wide, and the lens is yours to look through.
import { hump, mix, smooth, span } from '../../engine/ease.js';
import { css } from './css.js';
import { makeHand } from './hand.js';
import { GRIP, INNER, OUTER, holeOf, makeLens } from './hole.js';

// When things happen, in f.s. The lens
const OUT = .1;     // starts out of the T
const READ = .155;  // is at the words
const GO = .25;     // leaves them
const OVER = .37;   // lies on the stamp
const COME = .39;   // begins to come at you
const HANG = .61;   // hangs in front of you
const RING = .7;    // passes you, with a low note
const PAST = .775;  // is off the screen
const SAY = .835;   // and the answer is there

// How wide its opening is, from the middle, as a share of the finished picture: on the stamp, and in front of you on a wide and on a tall screen.
const ON_STAMP = .112, AT_YOU = .43, AT_YOU_TALL = .36;
const LOW = .95;                    // how far its handle points to the left then on a tall screen, at least, in radians from straight down
const TOO = .24, SMALL = .645;      // the middles of the two words it reads, as shares of their line
const FITS = 3.8;                   // how wide that line is through the lens when "small" just fits into it, in openings
const TIMES = 4;                    // how much wider the finished picture is than the stamp. The same as in the stylesheet, and the same as in the tool
const RESTING = 1.5, CLOSER = 1.6;  // how much the lens enlarges the stamp it lies on, and the finished picture
const EYE = [.52, .335];            // where the parrot's eye is in the picture, as shares of it. Once the lens has it, it never lets go of it

export default (S, c) => {
  const [small, loud, stamp, bird, glass, words, view, line, dusk, foot, print] =
    ['h2 small', 'h2 span', '.stamp', '.bird', '.glass', '.words', '.view', '.line', '.dusk', '.foot', '.foot .small'].map(c.$);
  // What you see through the lens: the same two pictures again. They are copied here so that the page carries each file only once.
  const paper = stamp.querySelector('.paper').cloneNode(true), now = bird.querySelector('img').cloneNode(), then = stamp.querySelector('img').cloneNode();
  now.alt = then.alt = ''; then.className = 'then'; view.append(paper, now, then);

  const it = makeLens(S, c.group), hand = makeHand(S, c), pose = { x: 0, y: 0, z: 0, s: 1, rx: 0, ry: 0, rz: 0 };
  // S.carry brings a tool out of the T while its chapter arrives. This one waits until you have seen the stamp, so it gets a clock of its own.
  const trip = { c, enter: 0, leave: 0, y0: 0 };
  let before = 0;

  // On a tall screen the parrot ends where the small print begins, and how high that is depends on the letters.
  const fit = () => c.el.style.setProperty('--print', foot.offsetHeight + 14 + 'px');
  c.onsize = fit; fit();

  const see = (el, on) => css(el, 'visibility', on ? 'inherit' : 'hidden');
  // Shows something of the page through the lens: what is at x, y looks `times` as big, enlarged away from the middle of the lens.
  // `scale` is for the picture, which is not as big as the stamp to begin with.
  const enlarge = (el, x, y, times, scale = times) => {
    const midX = it.position.x, midY = -it.position.y;
    css(el, 'transform', `translate(${(midX + (x - midX) * times).toFixed(1)}px,${(midY + (y - midY) * times).toFixed(1)}px) scale(${scale.toFixed(4)})`);
  };

  // The next two place the lens and what is seen through it, and say whether anything is.

  // `near` goes from 0, on the stamp, to 1, right in front of you.
  const coming = (f, b, near) => {
    const { s, vw, vh, tall } = f, text = f.box(small), at = f.box(stamp), under = f.box(print), over = smooth(span(s, GO, OVER)), gone = span(s, HANG, PAST) ** 2.6;

    // Its way: from the first word to the second, in a curve to the eye on the stamp, which it reaches from the lower left, and from there to the big eye.
    const wordX = text.x + text.w * mix(TOO, SMALL, smooth(span(s, OUT + .02, READ + .025))), wordY = text.cy;
    const tinyX = at.x + at.w * EYE[0], tinyY = at.y + at.h * EYE[1], bigX = b.x + b.w * EYE[0], bigY = b.y + b.h * EYE[1];
    const curve = (from, by, to) => mix(mix(from, by, over), mix(by, to, over), over);
    pose.x = mix(curve(wordX, tinyX - b.w * .35, tinyX), bigX, near);
    pose.y = mix(curve(wordY, tinyY + b.w * .35, tinyY), bigY, near);

    // How wide it opens: just little enough to stay off the header, as wide as the stamp needs it, nearly as wide as the screen, past its furthest corner.
    // On a tall screen all of it stays off the small print while it hangs there.
    const little = (wordY - (S.phone ? 44 : 52)) * INNER / OUTER, first = b.w * ON_STAMP;
    const room = under.y - 10 - bigY, key = tall ? Math.min(b.w * AT_YOU_TALL, room * INNER / OUTER) : b.w * AT_YOU;
    const last = Math.hypot(Math.max(bigX, vw - bigX), Math.max(bigY, vh - bigY)) * 1.06;
    pose.s = mix(little, first, over) * (key / first) ** near * (last / key) ** gone / INNER;

    pose.rx = -.1 * (1 - near) - .35 * hump(over);
    pose.ry = .1 * (1 - near) + .4 * hump(over);
    // On a wide screen the handle comes in right over the small print, so that nothing but black is left around it. On a tall one it comes in just above it.
    const low = tall ? Math.max(LOW, Math.atan2(bigX, room) + Math.asin(key / INNER * GRIP / Math.hypot(bigX, room))) : Math.atan2(bigX - under.cx, room + 20);
    pose.rz = mix(.5, -low, over) + f.lean * .05 * (1 - near);
    trip.enter = span(s, OUT, READ); trip.y0 = f.y0;
    const out = S.carry(trip, it, pose, { from: 0 });

    // The copy of the words has no question mark, because that would stick out of the ring.
    enlarge(words, text.x, text.y, little * FITS / text.w);
    // First you see what lies under the lens. When it comes at you, the eye stays in its middle. The picture grows faster than the ring to begin with,
    // so you are going in. Then the ring opens.
    const times = RESTING * (.93 * TIMES / RESTING) ** smooth(span(s, COME, mix(COME, HANG, .55))) * (1 / .93) ** gone;
    const left = near ? it.position.x - at.w * EYE[0] : at.x, top = near ? -it.position.y - at.h * EYE[1] : at.y;
    enlarge(view, left, top, times, times / TIMES); see(paper, !near);
    return out > 0;
  };

  // It has gone past you, so now you are holding it. The T stays open a crack until the chapter leaves and the lens goes back into it.
  const yours = (f, b) => {
    if (!hand.out && f.leave < .001) { it.visible = false; if (!f.still) S.homeOpen = Math.max(S.homeOpen, .16); return false; }
    S.carry(f, it, hand.pose, { away: .16, gone: .54, spin: .3 });
    const midX = it.position.x;
    enlarge(view, b.x, b.y, CLOSER); see(paper, false);
    css(line, 'transform', `translateX(${midX.toFixed(1)}px)`);
    css(then, 'clipPath', `inset(0 ${(100 - (midX - b.x) / b.w * 100).toFixed(2)}% 0 0)`);
    return f.leave < .5;
  };

  // One lamp, up and to the left in front of the ring. It comes along at the ring's own scale, so the light stays the same while the lens grows. The stage
  // makes every lamp stronger by f.u on a bigger screen. That is taken back here, because this lens is measured by the picture and not by f.u.
  // The room is darker than usual, or the handle would be flat orange. As the chapter leaves, the next one gets it back as it was.
  const light = f => {
    const { x, y } = it.position, size = it.scale.x, mine = 1 - span(f.leave, .1, .4);
    S.lampTo(x + c.x - size * 1.1, f.y0 - y - size * 1.2, size * 1.3, 1, size / (400 * f.u));
    S.ambient(mix(.32, .23, mine)); S.sky(mix(1, .45, mine));
    it.userData.fine.visible = size > 400;
  };

  // While the glass is in front of everything, the header's shade has to be too. Not while it comes out of the T or goes back in, or the shade would hide it.
  const header = document.querySelector('.hd'); let over = false;
  S.always.push(() => header.classList.toggle('over', over && c.group.visible));

  return f => {
    const { s, still, tall } = f, b = f.box(bird), past = s >= PAST, near = smooth(span(s, COME, HANG));
    hand.step(f, b, s > SAY - .02 && f.leave < .3);
    const seen = past ? yours(f, b) : coming(f, b, near);
    if (it.visible) light(f);
    over = seen && s > GO && f.leave < .1;
    see(glass, seen); if (seen) css(glass, 'clipPath', holeOf(S, f, it));
    glass.classList.toggle('reads', s < OVER); glass.classList.toggle('yours', past);

    // The stamp stays where it is until the ring covers it. Without movement both pictures stay, one under the other.
    see(stamp, still || !past && pose.s * OUTER < b.w * .24); see(bird, past);
    S.dissolve(loud, span(s, PAST, SAY));
    css(dusk, 'transform', still || tall ? '' : `translateY(${(12 * f.cell * (1 - span(f.leave, 0, .04))).toFixed(1)}px)`);

    // Only for somebody who scrolls past it, not for a jump.
    if (before < RING && s >= RING && s - before < .1 && f.p - s < .1) S.sound.ui('note', { n: 0, v: .2 });
    before = s;
  };
};
