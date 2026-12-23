// Text to Speech. "Write it." is small, and under it a few lines type themselves. A megaphone throws the same words out, enormous, and last of all "Hear it."
// That film runs by itself and has no voice, see clock.js. Press "Hear it" and a voice reads the lines, and now the giant words follow the voice, see voices.js.
import { clamp, damp, hump, mix, smooth, span } from '../../engine/ease.js';
import { CLEAR, makeClock } from './clock.js';
import { HEAR, LOUD, PICK, THAT, TYPING, lettersAt, pieceAt } from './film.js';
import { makeFlight } from './flight.js';
import { makeHorn } from './horn.js';
import { makePoster } from './poster.js';
import { makeShout } from './shout.js';
import { makeTypist } from './typist.js';
import { makeVoices } from './voices.js';

const OUT = .95, ALONE = .7; // the megaphone is out when this much of the chapter has slid in. For somebody who stops earlier it comes the rest of the way by itself, in seconds.
const GLANCE = [.3, 1];      // "Hear it." and its button rise once by themselves: from when to when after it has landed, in seconds
const POINTED = 1.5;         // a pointer that has moved this lately may be on its way to a button, in seconds

// Switches a class, and only touches the page when something changes.
const flip = (el, name) => { let was = false; return on => { if (on !== was) { was = on; el.classList.toggle(name, on); } }; };

export default (S, c) => {
  const horn = makeHorn(S), shouts = c.$$('.shout').map(makeShout), flight = makeFlight(shouts), poster = makePoster(S, c, horn, shouts); c.group.add(horn.o);
  const clock = makeClock(), typist = makeTypist(c), voices = makeVoices(S, c, () => S.redraw?.());
  const lines = c.$('.words'), lights = c.$$('.words span').map(el => flip(el, 'on')), glance = flip(c.pin, 'glance'), foot = c.$('.foot'), names = [c.$('#voice-pick'), ...c.$$('.who')];
  const held = {}; let stage = null, room = null, word = -1, loud = 0, size = 1, tilt = 0, alone = 0, landed = 0, came = 0, here = false;
  let known = false, quiet = false; // `known`: the names in the foot are there. `quiet`: the film has run once, so it makes no more small sounds. Both until somebody comes back.
  c.onsize = () => { stage = null; };

  return f => {
    if (!S.cw) return; // the stage has no size yet on its very first frame
    const { dt, still } = f, { weight } = voices.who; if (!stage || f.cell !== stage.air.cell) { stage = poster(f, weight); typist.measure(); }

    /* ---------- the time ---------- */
    // Whoever scrolls away leaves the voice behind. But the button still works while the chapter slides out, so only passing the line counts.
    const was = here, keys = !!foot.querySelector(':focus-visible'); here = f.enter > .6 && f.leave < .35; if (was && !here && !still) voices.stop();
    clock.step(f, { busy: f.mouse.idle < POINTED || keys, taken: !!voices.kind });
    const live = voices.on && !still, reel = live ? voices.reel : TYPING, T = live ? voices.T : clock.T, now = still || clock.fresh, piece = pieceAt(reel, T);

    /* ---------- the giant words ---------- */
    if (clock.fresh) { flight.clear(); word = -1; known = quiet = false; }
    // Before the first word, and until a voice begins that somebody has just asked for, whatever is there stays there.
    const waits = voices.kind && !voices.on && !still, next = waits ? flight.standing : T >= reel.over ? HEAR : piece ? piece.id : flight.standing, shot = next !== word;
    // The names come when the megaphone says "pick a voice", or with a voice, or for a keyboard. On a phone they take room from the giant words, so they wait for a new one.
    known ||= keys || (shot && (next >= PICK || !!voices.kind));
    const free = known ? stage.space : stage.roomy; if (next >= 0 && (shot || free !== room)) shouts[next].fit(free, weight); room = free;
    loud = damp(loud, live ? voices.loud : 0, 24, dt); size = damp(size, live ? mix(1 / (1 + stage.swell), 1, voices.loud) : 1, 24, dt);
    flight.step(next, { now, dt }); flight.draw(stage.air, i => i === HEAR ? 1 : size); word = next;
    if (shot && next >= 0 && !now && !live && !quiet) S.sound.ui('tok', next === HEAR ? { v: .5, pan: .3 } : { v: .14, pan: .3, k: 1.5 });
    if (next === HEAR) quiet = true;

    /* ---------- the small ones: typed, lit while they are said, and wiped off before it all starts again ---------- */
    const wiping = T < CLEAR[1] && !voices.kind; S.dissolve(lines, wiping ? mix(.04, 1, span(T, CLEAR[1], CLEAR[0])) : 1);
    typist.show(still || voices.kind || wiping ? typist.all : lettersAt(T), dt, now);
    const said = still && voices.on ? pieceAt(voices.reel, voices.T) : piece; // reduced motion shows the finished picture, but these still follow the voice
    // What is being typed is lit up to the caret, what is being read only as long as it lasts. A voice that introduces itself lights nothing, until it says "to read that": then it means all of them.
    const all = said?.id === THAT || (T < 0 && !wiping), from = voices.kind === 'hello' ? Infinity : said?.first ?? Infinity, to = voices.on ? said?.end : Infinity;
    lights.forEach((light, n) => light(all || (n >= from && n < to)));

    /* ---------- the megaphone ---------- */
    Object.assign(held, stage.rest); tilt = damp(tilt, live ? voices.who.tilt * stage.tilt : 0, 14, dt);
    if (!still) { held.ry += f.mouse.nx * .07; held.tip -= f.mouse.ny * .05; } // it turns a little toward the pointer
    // The scroll brings it. But once the film runs it is there and stays, wherever the page has stopped.
    alone = clamp(alone + (clock.runs ? dt : -dt) / ALONE); const rest = smooth(alone) * Math.max(0, OUT - f.enter);
    const out = S.carry(f, horn.o, held, { from: stage.from - rest, to: OUT - rest, away: .15, gone: .62, spin: .25 }), swing = Math.cos(out * 8) * (1 - out) * .9, kick = still ? 0 : flight.kick();
    horn.o.position.x += hump(out) ** 2 * stage.arc; // it flies around the small words, never over them
    horn.hold(held.tip + swing + tilt + stage.jolt * kick + f.lean * .05, kick * .045 + Math.max(0, -tilt) * .42); // a voice that tips the bell down holds it further back, or the rim would touch the letters
    horn.act(Math.max(kick, loud) * stage.puff);

    /* ---------- the light ---------- */
    // One lamp at the upper left, and hardly anything else in the room. It comes on while the megaphone comes out and goes again with it, because the chapters above and below have lights of their own.
    const lit = smooth(span(f.enter, .3, .8)) * (1 - smooth(span(f.leave, .15, .5)));
    if (lit > 0) { const { x, y, s } = stage.rest, [right, down, near] = stage.lamp; S.lampTo(x + right * s, f.y0 + y + down * s, near * s, lit, 1.2 * s / 142 / f.u); S.ambient(mix(.32, .22, lit)); S.sky(mix(1, .42, lit)); }

    /* ---------- the foot ---------- */
    // Clear the controls before the incoming pencil passes. Keep them available for keyboard navigation.
    S.dissolve(foot, keys || f.leave >= 1 ? 1 : 1 - span(f.leave, .46, .60));
    came = !known ? 0 : now || keys ? 9 : came + dt; names.forEach((el, i) => S.dissolve(el, span(came, .1 + i * .05, .45 + i * .05)));
    landed = next === HEAR && flight.out(HEAR) > .7 ? landed + dt : 0; const calls = !live && (next === LOUD || next === LOUD + 1);
    glance(!still && (calls || (landed >= GLANCE[0] && landed < GLANCE[1])));
  };
};
