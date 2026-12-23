// What does it cost? A price tag on a string. Everybody who reads "$0" turns the tag over to look for the catch, so scrolling does it for them.
// Lengths are in widths of the tag, unless they say px. y points down, as in CSS.
import { makeTag, hangs, BELOW, HIGH } from './tag.js';
import { createSwing } from './swing.js';
import { createArrival } from './arrive.js';
import { createTurn } from './turn.js';
import { watchHand } from './hand.js';
import { hangBoth } from './still.js';
import { Spring, clamp, damp, hump, mix, smooth, span } from '../../engine/ease.js';

const OVER = .25;   // the cord is tied this far above the screen
const CLIMB = .015; // and every turn it is wound up makes it this much shorter

export default (S, c) => {
  if (S.still) return hangBoth(S, c);
  const face = c.$('.face'), back = c.$('.back'), over = c.$('.over'), title = c.$('h2'), words = title.textContent;
  const tag = makeTag(c.group), swing = createSwing(BELOW, (1 + HIGH * HIGH) / 12), arrival = createArrival(), turn = createTurn();
  const nod = new Spring(0, 42, 4.5), ring = { x: 0, y: 0 }; // the tag rocking away from the reader, and where the cord holds it

  // What one frame has to remember for the next.
  let middle = 0, w = 1;        // px. Where on the screen the tag's middle comes to rest, and how wide it is
  let long = 0, lifted = 0;     // how long the cord is, and how far it was pulled up
  let grip = null;              // where a hand has hold of the tag
  let air = 0, mouse = 0;       // the wind a passing mouse makes, and where that mouse was
  let near = 0;                 // how far the lamp leans in, from 0 to 1
  let asked = false;            // somebody pressed it, and wants to hear what it says now
  let struck = -9, rustles = 2; // when the cord last went tight, and how many rustles of paper there are left
  let said = words, placed = '', inFront = null;

  const hand = watchHand(over, {
    // The half you press goes away from you. A keyboard turns it over and back again.
    press(x) {
      turn.spin.press(x === null ? (turn.spin.at > 1 ? -1 : 1) : x < middle ? -1 : 1);
      nod.v -= .35; asked = true;
    },
    fling(v) { turn.spin.fling(v / w); },
  });
  const say = text => { if (text !== said) title.textContent = said = text; };
  const place = css => { if (css !== placed) over.style.cssText = placed = css; };
  // Reading the words off the page takes a moment, so that happens after the frame.
  const tell = el => setTimeout(() => S.tell(el.innerText.replace(/\s+/g, ' ')));
  // On a wide screen the cord comes down in front of the header, so that you see it come from above the window. On a small one there is no room between the words up there.
  const bringForward = on => { if (on !== inFront) { inFront = tag.upper.visible = on; S.toFront(tag.upper, on); } };

  // Where a hand has hold of it: x, y, and rx, ry measured from the tag's own middle. Null when nobody has.
  const takeHold = (f, tied) => {
    if (!hand.held || arrival.away || f.leave) return null;
    const x = (hand.x - middle) / w, y = (hand.y + f.scroll - f.y0 - tied) / w;
    const g = grip || { from: x, rx: x - swing.x, ry: y - swing.y };
    g.pulled = x - g.from;
    // The spot that was taken hold of stays under the finger. On a tall screen there is no room for that: a finger turns the tag there, and moves it only a little.
    g.x = g.from + g.pulled * (f.tall ? .15 : 1);
    g.y = y;
    return g;
  };
  // A mouse that goes past close by takes some air with it.
  const blow = (f, x, y) => {
    const m = f.mouse, dx = Math.abs(m.x - x) - w / 2, dy = Math.abs(m.y - y) - w * HIGH / 2;
    const close = 1 - clamp(Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) / 110);
    air = damp(air, grip || m.touch || m.idle > .1 ? 0 : close * clamp((m.x - mouse) / f.dt / 1600, -1, 1), 8, f.dt);
    mouse = m.x;
  };

  return f => {
    const { tall, dt } = f, { facing, lean } = hangs(tall), speed = Math.abs(f.vel) / f.vh;
    const rest = f.box(over), x = rest.cx, y = rest.cy; // px, in this chapter
    w = f.box(face).w;
    middle = f.c.x + x;
    // px. The top of the screen, also while the page is still arriving, and where the cord is tied.
    const edge = -(1 - f.enter) * S.vh, tied = edge - OVER * w;

    /* ---------- the cord ---------- */
    const was = long;
    long = y / w + OVER - BELOW;
    swing.y += long - was; // the window has another size now, and the tag has to stay on its cord
    const cord = long - CLIMB * Math.min(3, Math.abs(turn.spin.at) / 2 / Math.PI);
    // The chapter above is out of sight once its chat box has gone under the header. On a tall screen it ends with a card, and that goes a little sooner.
    const clear = .9 - (tall ? 135 : 70) / S.vh, top = y / w + .85;
    const { up, away, jumped, dropped } = arrival.run(f, { clear, top, screen: f.vh / w });
    if (away || jumped) {
      swing.hang(cord, up);
      turn.reset(f.s, jumped);
      say(words); asked = false;
    } else if (dropped) {
      // It comes in at the speed of the page. The faster that is, the straighter it falls: there is less time to swing.
      const sway = mix(1, .3, clamp(speed)) * (tall ? -.22 : 1);
      swing.hang(cord, top, .15 * sway, -.2 * sway, .3 * sway);
      swing.vy += clamp(f.vel / w, 1.2, 3.2);
      turn.spin.set(-.4, 1.2);
    } else if (up > lifted) swing.y -= up - lifted; // pulled up, it is carried by its cord. Let down, it has to fall
    lifted = up;

    /* ---------- what pushes it ---------- */
    grip = takeHold(f, tied);
    blow(f, x, y);
    if (!away) swing.run(dt, { cord, up, wind: air * 1.6 + f.lean * (tall ? .2 : .9), hand: grip });
    if (swing.jerk > 1.5 && f.t - struck > .3) { // the cord went tight
      struck = f.t;
      nod.v += swing.jerk * .09;
      S.sound.ui('tok', { v: Math.min(.6, swing.jerk * .12), k: .8 });
    }

    /* ---------- how far round it is ---------- */
    turn.spin.speed += air * 5 * dt;
    turn.run(f, swing.taut && !away, grip && grip.pulled);
    const showsBack = turn.side & 1;
    rustles = Math.min(2, rustles + dt * .8); // never more than two in a row
    if (turn.flipped) {
      if (showsBack && turn.spin.wound) say('Still free.'); // while the back is showing, so that nobody sees the words change
      if (rustles >= 1 && !away && f.leave < .5) { rustles--; S.sound.ui('paper', { v: .5, pan: x / f.vw - .5 }); }
    }
    if (asked && turn.rests()) { asked = false; tell(showsBack ? back : face); }

    /* ---------- put it there ---------- */
    swing.ring(ring);
    const taken = Math.hypot(ring.x, ring.y + up), spare = Math.max(0, cord - taken); // how much of the cord it takes to get there, and what is left
    tag.o.visible = !away; // or it flashes under the header while it waits
    tag.o.position.set(x, up * w - tied, 0);
    tag.o.scale.setScalar(w);
    tag.hang({
      x: ring.x, y: ring.y + up, slack: Math.min(.12, .64 * Math.sqrt(taken * spare)),
      yaw: facing + turn.angle + swing.tilt * .5, lean: lean * Math.cos(turn.angle),
      // Hauled up at the end, its foot trails behind.
      tilt: swing.tilt - .1 * hump(span(f.leave, 0, .6)),
      rock: nod.to((hand.down ? .05 : 0) - .07 * f.lean, dt) + .3 * smooth(span(f.leave, 0, .45)),
    });
    S.print(f, face, tag.face, 1);
    S.print(f, back, tag.back, 1);
    // While the tag is away the button lies where the tag will hang, so that the browser brings that place into view for somebody who comes by keyboard.
    place(away ? 'pointer-events:none' : `transform:translate(${(ring.x * w).toFixed(1)}px,${(tied + (ring.y + BELOW) * w - y).toFixed(1)}px) rotate(${(-swing.tilt - lean).toFixed(4)}rad)`);

    // The card's own lamp moves a little with the pointer, and leans in while somebody presses. The stage's lamp is for the ring and the cord, and only while the chapters above and below are out of sight.
    near = damp(near, hand.down ? 1 : 0, 12, dt);
    tag.shine(middle, -(f.y0 + edge + y), w, f.mouse.nx * .15, f.mouse.ny * -.1, near);
    const mine = span(f.enter, clear, (1 + clear) / 2) * (1 - span(f.leave, 0, .4));
    if (mine) {
      S.lampTo(middle + .1 * w, f.y0 + edge + y - .9 * w, .9 * w, mine, 3 * (w / 522) / f.u);
      S.ambient(mix(.32, .12, mine)); S.sky(1 - mine);
    }
    // On the way out the header covers the cord again, from the top down, before it covers the tag.
    bringForward(!tall && f.vw > 1000 && f.leave < .06);
    if (inFront) tag.cover(f.leave / .06);
  };
};
