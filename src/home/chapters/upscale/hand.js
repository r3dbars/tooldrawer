// The lens once it is yours. A mouse on the parrot carries it, with some weight. A finger puts it down where it presses, carries it when it moves sideways,
// and can take it by its orange handle and pull it anywhere. The arrow keys take it across his face. Whoever does none of that sees it as the page moves on.
import { Spring, clamp, damp, mix, smooth, span } from '../../engine/ease.js';
import { css } from './css.js';
import { GRIP, LENGTH, OUTER } from './hole.js';

// The way across his face, as shares of the picture, and what is there. The slider moves the lens along it.
const WAY = [[.19, .6], [.3, .38], [.52, .335], [.84, .56]];
const SEEN = ['On the beak', 'On the stripes', 'On the eye', 'On the feathers'];

const LEAN = .62;    // how far the handle points to the right, in radians from straight down
const SLIP = 7;      // px a finger moves sideways until it carries the lens
const HOLD = 150;    // ms a finger stays put until the lens comes to it
const STAYS = 4000;  // ms the lens stays where a finger has left it

export const makeHand = (S, c) => {
  const [toy, held, grip, slider, foot] = ['.toy', '.held', '.grip', '.slide', '.foot'].map(c.$);
  // What the rest of the chapter needs: how much the lens is in somebody's hand, 0 to 1, and where it is then.
  const hand = { out: 0, pose: { x: 0, y: 0, z: 0, s: 1, rx: 0, ry: 0, rz: 0 } };
  const x = new Spring(0, 140, 19), y = new Spring(0, 140, 19);

  let who = '';                  // who has it: the 'mouse', a 'finger', or the 'keys'. Whoever moved last
  let goalX = 0, goalY = 0;      // where they want the middle of the ring
  let lean = LEAN, turn = LEAN;  // where the handle should point, and where it points
  let touch = null;              // where a finger came down that hasn't moved sideways yet. It may still turn out to be scrolling
  let reach = 0;                 // how far from the middle of the ring a finger carries it
  let timer = 0;                 // runs until a finger gets the lens, and until the lens goes when the finger has left it
  let side = 1;                  // 1 if it comes from the right, -1 if it comes from the left
  let size = 1, end = 1;         // how big the lens is, in px for one of its own units, and where the parrot ends at the bottom

  // With reduced motion nothing is drawn unless somebody asks. Once per screen refresh is enough, and by then the stage knows where the pointer is.
  let asked = 0;
  const redraw = () => { if (S.redraw && !asked) asked = requestAnimationFrame(() => { asked = 0; S.redraw(); }); };
  const give = to => { if (who !== to) toy.dataset.who = who = to; redraw(); };
  const drop = from => { if (who === from) give(slider.matches(':focus-visible') ? 'keys' : ''); };

  // How far the handle has to point to the side so that all of it stays on the screen and off the small print.
  // `at` is the height of the middle of the ring, or of the point on the handle that is `far` away from it.
  const flat = (at, far = 0) => Math.max(LEAN, Math.acos(clamp((end - at - size * GRIP) / (size * (LENGTH - GRIP) - far))));

  // A finger that presses gets the lens right there. The handle points to where there is more room. How far, aim says.
  const put = () => {
    if (!touch) return;
    goalX = touch.x; goalY = touch.y; lean = touch.x > S.vw / 2 ? -1 : 1; give('finger');
  };
  // A finger that carries it has it by the handle, wherever it has touched that. If it only began on the parrot, it gets hold of it just below the ring, the
  // way you would: with the right hand on the right of the screen, with the left hand on the left. So what you look at is never under your finger.
  const take = () => {
    const right = touch.x - x.x, down = touch.y - y.x;
    reach = touch.grip ? Math.hypot(right, down) : size * OUTER * 1.15;
    lean = touch.grip ? Math.atan2(right, down) : (touch.x > S.vw / 2 ? 1 : -1) * flat(touch.y, reach);
    touch = null; give('finger');
  };
  const lift = e => {
    if (e.pointerType === 'mouse') return;
    if (e.type === 'pointerup') put();
    touch = null; clearTimeout(timer); timer = setTimeout(() => drop('finger'), STAYS);
  };

  toy.addEventListener('pointerdown', e => {
    if (e.pointerType === 'mouse') return;
    clearTimeout(timer);
    if (!e.isPrimary) { touch = null; drop('finger'); return; }  // two fingers are zooming
    touch = { x: e.clientX - c.x, y: e.clientY + S.scroll - c.y0, grip: e.target === grip };
    if (touch.grip) take(); else timer = setTimeout(put, HOLD);
  });
  toy.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse') { if (touch && Math.abs(e.clientX - c.x - touch.x) > SLIP) take(); redraw(); return; }
    // A mouse that lies still while the page scrolls under it doesn't count: the finished picture gets a moment to itself first.
    if (e.movementX || e.movementY) give('mouse');
  });
  toy.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') drop('mouse'); });
  toy.addEventListener('pointerup', lift);
  toy.addEventListener('pointercancel', lift);

  const say = () => slider.setAttribute('aria-valuetext', SEEN[Math.round(slider.value / 100 * (SEEN.length - 1))]);
  const focus = () => { if (slider.matches(':focus-visible')) give('keys'); };
  slider.addEventListener('focus', focus);
  focus(); // The keyboard may have reached the slider before the lens was drawn.
  slider.addEventListener('blur', () => { if (who === 'keys') give(''); });
  slider.addEventListener('input', () => { say(); give('keys'); });
  say();

  const along = b => {
    const at = slider.value / 100 * (WAY.length - 1), i = Math.min(WAY.length - 2, Math.floor(at)), part = smooth(at - i);
    goalX = b.x + b.w * mix(WAY[i][0], WAY[i + 1][0], part); goalY = b.y + b.h * mix(WAY[i][1], WAY[i + 1][1], part);
  };
  const aim = (f, b) => {
    const m = f.mouse, edge = size * OUTER, carried = who === 'finger' && m.down && !touch;
    if (carried) { goalX = m.x - Math.sin(lean) * reach; goalY = m.y - Math.cos(lean) * reach; }
    if (who === 'mouse') { goalX = m.x; goalY = m.y; }
    if (who === 'keys') along(b);
    // It stays off the header, the headline and the small print.
    goalX = clamp(goalX, b.x + (f.tall ? size * .45 : b.w * .03 + edge), f.vw - size * .24);
    goalY = clamp(goalY, Math.max(76, b.y + 10) + edge, end - (f.tall ? edge : size * .36));
    if (!carried) lean = (who === 'finger' ? Math.sign(lean) : 1) * flat(goalY);
  };

  const move = (f, on) => {
    const show = on && who !== '', { dt, still } = f;
    if (hand.out < .01 || still) {
      x.x = goalX; y.x = goalY; x.v = y.v = 0; turn = lean; side = f.tall && lean < 0 ? -1 : 1;
    } else if (show) {
      x.to(goalX, dt); y.to(goalY, dt); turn = damp(turn, lean, 9, dt);
    }
    hand.out = still ? +show : damp(hand.out, +show, show ? 6.5 : on ? 8 : 20, dt);
    if (hand.out < .004 && !show) hand.out = 0;
    css(toy, 'cursor', who === 'mouse' && hand.out > .5 ? 'none' : '');  // with the lens in your hand, the arrow would only be in the way
  };

  const draw = (f, b) => {
    // When nobody has it, it waits off the right edge, or on a tall screen off the edge its handle points to, so that the handle comes last there.
    // As the page moves on it comes in by itself, shows on his cheek what it does, and goes home.
    const near = smooth(span(hand.out, 0, .97)), came = smooth(span(f.leave, 0, .17)), { pose } = hand;
    const waits = side < 0 ? size * -1.15 : f.vw + size * 1.15, height = b.y + b.h * (f.tall ? .42 : .5);
    // It tips into the direction it is pulled.
    const pullX = clamp(x.v / 1500, -1, 1), pullY = clamp(y.v / 1500, -1, 1);
    pose.x = mix(mix(waits, b.x + b.w * .45, came), x.x, near);
    pose.y = mix(height, y.x, near);
    pose.s = size * (1.22 - .22 * Math.max(hand.out, came));
    pose.rx = -.1 - pullY * .4; pose.ry = -.12 + pullX * .5; pose.rz = mix(side * flat(height), turn, near) - pullX * .16;
    if (!hand.out) return;
    css(held, 'width', (2 * size * OUTER).toFixed(1) + 'px');
    css(held, 'transform', `translate(${pose.x.toFixed(1)}px,${pose.y.toFixed(1)}px) translate(-50%,-50%) rotate(${(-pose.rz).toFixed(3)}rad)`);
  };

  // b: where the finished picture is. on: whether he can be looked at now.
  hand.step = (f, b, on) => {
    size = b.w * (f.tall ? .273 : .207); end = f.tall ? f.box(foot).y - 8 : Math.min(f.vh, b.y + b.h);
    css(toy, 'visibility', on ? '' : 'hidden');
    if (!on && who && who !== 'keys') give('');
    aim(f, b); move(f, on); draw(f, b);
  };
  return hand;
};
