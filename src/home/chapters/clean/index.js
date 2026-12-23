// Clean Up Audio: a recording as a wave across the whole screen, traffic all over it, and a big brush that wipes it off, so that only the voice is left.
import { mix, span } from '../../engine/ease.js';
import { makeBrush } from './brush.js';
import { makeEnding } from './ending.js';
import { along, broadAt, strokeAt } from './film.js';
import { makeGrains } from './grains.js';
import { makeLabels } from './labels.js';
import { makeLying } from './lying.js';
import { makePlaces } from './places.js';
import { makeSounds } from './sounds.js';
import { makeStatic } from './static.js';
import { makeToy } from './toy.js';
import { makeTrip } from './trip.js';
import { makeWave } from './wave.js';

export default (S, c) => {
  const { g, place, at: placeOf } = makePlaces(S, c), brush = makeBrush(S), noise = makeStatic(S, g), grains = makeGrains(S, g), trip = makeTrip(S, c, g), wave = makeWave(c, g), labels = makeLabels(S, c);
  const toy = makeToy(S, c, g, placeOf), { at, voice } = toy, ending = makeEnding(), lying = makeLying(), sounds = makeSounds(S);
  const held = { x: 0, y: 0, size: 1, aim: 0, roll: 0, lift: 0, sway: 0, spread: 0 }, last = { ...held }; // the brush, now and in the frame before. See film.js.
  for (const o of [noise.o, grains.o, brush.o]) { S.toFront(o); c.group.add(o); }

  const grip = c.$('.grip');
  let seen = -1, home = null, tried = false;

  // Puts the brush where its stroke is, in the film (0) or in the visitor's hands (1). The noise ends where the bristles do, also while the brush itself is still on its way there.
  const sweep = (f, who) => { who ? broadAt(at, g, held) : strokeAt(at.sweep, g, held); brush.hold(held); noise.sweep(who, at, brush.ends(f), f.cell); };

  return f => {
    const dt = f.still ? 9 : f.dt; // with reduced motion everything arrives at once
    place(f); Object.assign(last, held);
    const asleep = f.t - seen > f.dt + .001; seen = f.t; if (asleep) { toy.wake(f); trip.wake(f); }
    toy.step(f, last, dt); trip.step(f, at, dt);

    const who = at.mine ? 1 : 0; if (at.share !== who) sweep(f, 1 - who); sweep(f, who);
    const share = toy.share(), right = at.mine && at.right, edge = held.x;
    if (at.mine) held.x = along(at.brush, right, g); // it can go back from there, over what is clean, and the noise doesn't follow it
    const x = at.mine && at.home ? null : held.x;
    const rest = ending(at, g, held, last, dt); lying(at, held, rest, trip.arrived(), dt);
    if (home !== rest > .5) grip.classList.toggle('home', home = rest > .5); // then it can be picked up there, too
    const out = trip.carry(f, brush.o, brush.hold(held));
    // The lamp travels with it, above it when it lies and to the left when it stands, and as far away as it is big. Its power makes up for that, so the brush is as
    // bright on every screen. The stage hangs every lamp 60px higher than you say, and lets it come after slowly. `late` is how many frames it would be behind.
    const { size } = held, upright = span(Math.sin(held.aim), .4, 1), late = 1 / (1 - Math.exp(-5 * dt)) - 1;
    if (out > 0) {
      S.lampTo(held.x - size * (.2 * Math.cos(held.aim) + .35 * upright) + (held.x - last.x) * late, f.y0 + held.y + 60 - size * mix(1.1, .75, upright) + (held.y - last.y) * late, size * 1.4, out, size / (210 * f.u));
      S.sky(mix(1, .7, out));
    }

    const time = voice.time(), line = time < 0 || f.still ? -1 : placeOf(time);
    noise.step(f, at, brush, rest, line); grains.step(f, at);
    if (!f.still) wave(at.after > 0 ? held.x : share > 0 ? x : null, line < 0 ? null : line, share <= 0 ? [0, 0] : share >= 1 ? [0, f.vw] : right ? [0, edge] : [edge, f.vw], dt);
    tried ||= toy.byHand(); labels(share, right, !tried && !voice.playing() && (f.still || rest > .9 && trip.arrived()), asleep ? 1 : dt);
    sounds(at, x / f.vw, toy.byHand());
  };
};
