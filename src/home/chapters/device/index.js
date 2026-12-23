// A photo fills the screen. The camera backs away, and the photo was on the screen of a small computer all along. It never moved off it.
import tall from './assets/selfie-tall.webp';
import wide from './assets/selfie-wide.webp';
import { group } from '../../engine/forms.js';
import { makeCamera } from './camera.js';
import { makeKnock } from './knock.js';
import { laptop, phone, pool } from './machine.js';
import { makePicture } from './picture.js';
import { once, smooth, span } from './small.js';
import { makeTake } from './take.js';
import { makeVisit } from './visit.js';

// When things happen, as shares of the scroll. The camera moves first, see AWAY in camera.js.
const WORDS = [['h2', .385, .445], ['.lead', .43, .48], ['.dare', .715, .745], ['.small', .73, .76]]; // each of these appears from here to there
const TRIP = [.475, .71]; // a tool comes out of the header and goes into the machine
const REST = .77; // from here on everything is in its place

// What the visitor turns out to be holding: on a wide window, on a phone, and on a tablet held upright.
const upright = { url: tall, shape: .47, view: [.04, 0, .96, .84], pitch: .4, yaw: -.38, bezel: 5, lamp: { left: 260, up: 100, front: 240, power: 2.2 } };
const machines = () => [
  {
    m: laptop(),
    pool: pool(262, { middle: 1, edge: .16, wide: 300, deep: 204, soft: 26 }),
    url: wide, shape: 1.5, // the photo on the glass, and its width over its height
    view: [0, .08, .8, .92], // the part of the glass that has to be in the window at the start, with both faces in it: left, top, right, bottom, 0 to 1
    end: .08, // the final size of one of the machine's units, in poster units, which are f.v px each
    pitch: .44, yaw: -.42, // how it stands in the end
    reach: 10, // how far the photo can be pulled, in poster units
    tiles: [24, 16], // how many pieces the photo is made of, so that it can be stretched
    round: 4, bezel: 5.5, // how round its corners are and how wide the black edge around it is, in the machine's units
    lamp: { left: 220, up: 160, front: 160, power: 1.6 }, // where the lamp stands, seen from the photo, in the machine's units, and how bright it is
  },
  {
    ...upright,
    m: phone(138, .47),
    pool: pool(184, { middle: 1, edge: .12, wide: 164, deep: 26, soft: 64 }),
    sky: .05, // this much more sky above the photo, as a share of its height. Without it the sun would be behind the button in the header
    end: .25, reach: 20, tiles: [14, 24], round: 15,
  },
  {
    ...upright,
    m: phone(210, .7),
    pool: pool(300, { middle: 1, edge: .12, wide: 236, deep: 26, soft: 70 }),
    end: .2, reach: 18, tiles: [16, 20], round: 14,
  },
];

export default (S, c) => {
  const all = machines(), pick = tall => all[!tall ? 0 : S.phone ? 1 : 2], text = c.$('.t'), photo = c.$('.photo');
  for (const it of all) {
    it.set = group(c.group);
    it.set.add(it.m.o, it.pool.o);
    it.picture = makePicture(S, it);
  }
  let glass; // where the glass of the machine is in the window
  const camera = makeCamera(S, text), knock = makeKnock(S), take = makeTake(S, { photo, button: c.$('.dare'), knock, where: () => glass });
  const visit = makeVisit(S, c, () => knock.hit(.85, -1, .35, 1.15));

  // The photo is read now, long before anybody gets here.
  if (!S.vw) S.measure(); // built alone, this chapter is made before the stage has looked at the window
  pick(S.tall).picture.load();

  // Until it is their turn the words can't be seen, but they are on the page all the time, so a screen reader finds the message and not only the photo.
  const words = WORDS.map(([q, from, to]) => {
    const el = c.$(q), wait = once(on => el.classList.toggle('wait', on));
    return s => {
      const k = span(s, from, to);
      wait(k < .02);
      if (k >= .02) S.dissolve(el, k);
    };
  });
  // Somebody who gets here with the Tab key is taken to the place where the words can be seen. Where the page is now is what counts. c.f only knows where it
  // was when this chapter was last near the window.
  text.addEventListener('focusin', e => {
    const s = (scrollY - c.top) / c.run;
    if (!S.still && (s < REST || s > 1.05) && e.target.matches(':focus-visible')) scrollTo({ top: c.top + c.run, behavior: 'instant' });
  });

  // Somebody pulls at the photo and the machine leans after it. Then the photo snaps back and the machine takes the knock.
  const grabbable = once(on => photo.classList.toggle('grabbable', on));
  let rest = 0;
  const toy = (f, it, at) => {
    take.canPull = !f.still && at.k >= 1 && f.leave < .5;
    grabbable(take.canPull);
    take.step(f.dt, it.reach * f.v);
    // When everything has been in its place for a moment, a corner of the photo comes loose by itself. That is what the line is about.
    rest = f.s > REST ? rest + f.dt : 0;
    if (rest > 1.2) take.tease();
    knock.step(f.dt);
    it.m.o.position.y = knock.hop;
    it.m.o.rotation.set(take.dy * .0011 + knock.nod * 1.2, take.dx * .0011, -take.dx * .0007);
    if (take.canPull) S.print(f, photo, it.m.screen, it.m.w);
  };

  // One lamp, up and to the left, and nothing else in the room. It keeps its place beside the machine, so the light stays the same however far away that is.
  const shine = (f, { lamp }, at) => {
    // Before the camera moves there is nothing to light, and once the machine is under the header the light is the next chapter's.
    if (!at.k || Math.abs(S.scroll - f.y0) > f.vh * .6) return;
    S.ambient(.05);
    S.sky(0);
    S.lampTo(at.x - lamp.left * at.size, f.y0 + at.y - lamp.up * at.size, lamp.front * at.size, 1, lamp.power * at.size / f.u);
  };

  let seen = -9;
  return f => {
    const it = pick(f.tall), at = camera(f, it), go = span(f.s, ...TRIP), far = smooth(span(at.k, .6, .98));
    // Somebody came back, or jumped right into the middle. Everything is where it would have been.
    if (f.t - seen > .5) {
      take.reset();
      visit.settle(go);
    }
    seen = f.t;

    for (const o of all) o.set.visible = o === it;
    it.m.near(smooth(span(Math.log(at.size / at.end), .6, 1.05)));
    toy(f, it, at);
    it.pool.draw(far, -Math.round((S.scroll - f.y0) / f.cell), knock.ring, knock.glow);
    // While a tool is out, the machine is in front of the page together with it, because it has to hide what has gone in.
    const out = visit.step(f, it.m, at.end, go);
    it.m.layer(at.over > 1 ? 2 : out ? 1 : 0);
    it.picture.load();
    glass = it.picture.draw(f, at, take, out);
    shine(f, it, at);
    for (const show of words) show(f.s);
  };
};
