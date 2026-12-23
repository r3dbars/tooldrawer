// Who has the brush. The film does, until a hand, the switch, the arrow keys or the recording takes it. When the visitor scrolls, the film gets it back.
//
// The film has three strokes. In the visitor's hands there is only one: behind the brush it is clean, in front of it there is noise.
import { clamp, damp, mix, span } from '../../engine/ease.js';
import { END, STRAIGHT } from './ending.js';
import { along, byScroll, glide, LAST, MIDDLE, OVER, SWEPT, WALL } from './film.js';
import { makeHand } from './hand.js';
import { toward } from './moves.js';
import { makeVoice, PAUSE } from './voice.js';

const SCROLLED = 60;      // px, up or down. Scroll this far, and the film goes on.
const READY = .5;         // the brush gets into position this many seconds before he makes his pause
const RETURN = .3;        // and the noise needs this many to roll back in
const swish = glide(.3, .25);

export const makeToy = (S, c, g, placeOf) => {
  const at = {
    sweep: WALL,  // the place in the film
    mine: false,  // does the visitor have the brush?
    share: 0,     // and how much of that shows already, 0 to 1. The noise changes over from one to the other.
    right: false, // does the visitor's stroke go to the right?
    brush: 0,     // how far across the visitor's brush is, 0 to 1
    wiped: 0,     // and how far the noise is gone
    kept: WALL,   // where the film was when the visitor took over. What it had cleaned by then stays clean.
    pull: 0,      // how hard the brush is pulled, -1 to 1
    home: true,   // is the visitor's brush where it belongs, or on the wave?
    hops: false,  // it has to be somewhere else at once, see ending.js
    after: 0,     // seconds since the last stroke
    strokes: 0,   // how many strokes the brush has made by itself, for the sound of them
    near: 0,      // how close a hand is to the brush, 0 to 1
    side: 0,      // and at which end of it, -1 for the bristles and 1 for the handle
    lean: 0,      // how hard the page is scrolled
  };

  // 'film', 'hand', 'held' (it stays where the hand has left it) or 'stroke' (it wipes by itself)
  let who = 'film', goal = 0, reach = 0, from = 0, clock = 0, scrolled = 0; // where the brush is going, how far it has been, where its stroke started and how long ago
  const share = () => at.mine ? at.wiped : clamp(at.sweep - MIDDLE); // how much of the voice is clean
  const redraw = () => { if (S.still) S.redraw(); };
  // The visitor gets it from the film just as it is.
  const take = by => {
    if (!at.mine) { at.brush = at.wiped = reach = goal = share(); at.right = false; at.kept = at.sweep; at.home = at.wiped <= 0 || at.wiped >= 1; at.hops = at.mine = true; }
    who = by; scrolled = S.scroll;
  };
  // It always comes onto the wave from the side.
  const brushAt = home => { if (at.home !== home) { at.home = home; at.hops = true; at.brush = goal = 0; } };
  // It can only change sides while there is noise everywhere, or nowhere. When there is none, the next stroke begins all over again.
  const turn = right => { const clean = at.wiped > .96; if (clean) at.kept = WALL; if (clean || at.wiped < .04) at.right = right; };

  // One stroke takes off everything that is left. And the noise rolls back in from the left, like traffic.
  const wipe = right => { if (share() < 1) { take('stroke'); turn(right); brushAt(false); from = at.brush; goal = 1; clock = 0; at.strokes++; } redraw(); };
  const cover = () => { take('held'); turn(false); brushAt(true); at.brush = goal = reach = 0; at.kept = WALL; redraw(); };

  const hand = makeHand(S, c, {
    // On a clean wave a stroke begins again: the noise comes back, as far as the brush.
    grab: right => { voice.alone(); take('hand'); turn(right); if (at.wiped > .96) { reach = 0; at.home = true; } brushAt(false); },
    push: x => { goal = at.right ? x : 1 - x; redraw(); },
    // A flick lets the brush fly on to the end, and so does a hand that has almost got it there.
    letGo: flick => { who = 'held'; if (flick && flick > 0 === at.right || goal > .86) wipe(at.right); else if (at.wiped < .06) cover(); },
    tap: () => { voice.alone(); share() < 1 ? wipe(false) : cover(); },
    // The arrow keys say how much is to be wiped. So with them the noise follows the brush both ways.
    keys: k => {
      voice.alone(); take('held'); turn(true); if (at.home || Math.abs(at.brush - at.wiped) > .1) { at.home = false; at.hops = true; at.brush = at.wiped; }
      reach = Math.min(at.wiped, k); goal = k; redraw();
    },
  });
  const voice = makeVoice(S, c, {
    // He starts with all of the noise. Only when somebody has left the brush in the middle, he plays exactly what is there.
    begin: () => { const asItIs = at.mine && who === 'held' && at.wiped > .04 && at.wiped < .96; if (!asItIs) cover(); return !asItIs; },
    pause: () => wipe(false), choose: clean => { clean ? wipe(false) : cover(); }, share,
    // Is the noise gone at the place that is being played? You hear what you see.
    heard: time => at.wiped <= 0 || at.wiped >= 1 ? at.wiped : clamp((placeOf(time) - along(at.wiped, at.right, g)) * (at.right ? -8 : 8) / g.size + .5),
  });

  // Is the pointer close to the brush? Its middle is 1.3 of its size away from the ends of its bristles.
  const feel = (f, held, dt) => {
    const x = (f.mouse.x - held.x) / held.size / 1.3 * Math.sign(Math.cos(held.aim)) - 1, y = (f.mouse.y - held.y) / held.size / 1.3, away = f.mouse.touch || f.mouse.idle > 4;
    at.near = damp(at.near, hand.down() ? 1 : away ? 0 : clamp(2 - Math.hypot(x, y)), 8, dt); at.side = damp(at.side, away ? 0 : clamp(x, -1, 1), 8, dt);
  };

  // `last` is the brush in the frame before.
  const step = (f, last, dt) => {
    const film = at.sweep = byScroll(f.s), was = at.brush; clock += dt; at.lean = f.lean;
    // The film has the brush again when the page is scrolled, but not before he is quiet.
    if (at.mine && who === 'held' && !voice.playing() && !f.still && (f.leave > .02 || Math.abs(S.scroll - scrolled) > SCROLLED)) { who = 'film'; at.mine = false; at.hops = true; voice.alone(); }

    if (who === 'stroke') { const k = Math.min(1, clock / (.16 + .3 * (1 - from))); at.brush = mix(from, 1, swish(k)); if (k === 1) who = 'held'; }
    else { at.brush = damp(at.brush, goal, who === 'hand' ? 24 : 12, dt); if (Math.abs(goal - at.brush) < .003) at.brush = goal; }
    at.pull = damp(at.pull, clamp((at.brush - was) / dt / 1.2, -1, 1), 9, dt);
    // Where the brush has been it stays clean, also when it goes back.
    if (at.brush > was) reach = Math.max(reach, at.brush);
    at.wiped = Math.max(reach, at.wiped - dt / RETURN);
    // Nothing is wiped: then the brush is at home, unless he is about to make his pause.
    if (who === 'held' && at.wiped <= 0) brushAt(!voice.waiting(READY));
    at.share = toward(at.share, at.mine ? 1 : 0, dt / .22);

    // The way home has a clock of its own. The scroll can only push it on, up to eight times as fast, so nobody gets past it before it has happened.
    const clean = at.mine ? at.wiped >= 1 && who !== 'hand' : film >= SWEPT, pushed = at.mine ? 0 : END * span(f.s, LAST, OVER);
    if (!clean && at.after > 0) at.hops = true;
    if (clean && !at.after && at.mine && (at.right || at.brush < 1)) { at.after = STRAIGHT; at.hops = true; } // it only goes back along the wave from the left end
    at.after = clean ? Math.min(END, Math.max(at.after + dt, Math.min(pushed, at.after + dt * 8))) : 0; if (at.after > 0) at.home = true;
    feel(f, last, dt); hand.tell(at.mine ? Math.max(reach, goal) : share()); voice.step(dt);
  };
  // Every visit starts afresh: the film has the brush, and what it is past already is done. With reduced motion the brush stands in the middle of its work, where he
  // makes his pause: that one picture shows before and after, and it also plays like that.
  const wake = f => {
    at.sweep = byScroll(f.s); at.mine = f.still; at.share = f.still ? 1 : 0; who = f.still ? 'held' : 'film'; at.home = !f.still; at.right = at.hops = false; at.kept = WALL; voice.alone();
    at.brush = at.wiped = reach = goal = f.still ? (g.right - placeOf((PAUSE[0] + PAUSE[1]) / 2)) / (g.right - g.left) : 0; at.after = !f.still && at.sweep >= SWEPT ? END : 0;
  };
  return { at, step, wake, share, voice, byHand: hand.down };
};
