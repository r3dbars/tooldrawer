// Justin: where he looks, what his face does, and how he is drawn.
// He is a drawing of 124 by 154 pixels, and everything he does happens in whole pixels of that drawing.
import { back, clamp, damp, hash, mix } from '../../engine/ease.js';
import { dot, onChange } from './page.js';
import { ARMS } from './wave.js';

export const ROWS = 154;                      // how tall he is
const STAND = 4;                              // how many of his rows are down in the drawer while he stands in it
const NOSE = { x: 62.5, y: 69.5 };            // the point between his eyes
const OPEN = 0, HALF = 1, SHUT = 2, OUCH = 3; // the four drawings of his eyes
const SMILE = 0, TALK = 1, OH = 2;            // the three drawings of his mouth
const FLINCH = .4;                            // seconds
// While the page pushes him down he pulls his raised arm in, by so many pixels until he is so many rows down. And from this row on his hand stays where it is, for so many rows at most.
const PULL = { most: 20, until: 84 }, REACH = { from: 40, most: 64 };

// How many rows are still down in the drawer while he pops up, k from 0 to 1. He goes four rows too far, which is all he has, and settles.
export const pop = k => Math.round(mix(ROWS, STAND, back(k, .85)));

// Every five to eight seconds. It depends on nothing but the clock.
const blink = t => {
  const beat = 6.5, n = Math.floor(t / beat), at = t - n * beat - hash(n) * 1.5;
  if (at < 0 || at > .17) return OPEN;
  return at < .04 || at > .12 ? HALF : SHUT;
};

// Two pixels at most, and only when the thing he looks at is clearly somewhere else, so that his eyes don't flicker between two places.
const toward = (was, distance, reach) => {
  const want = 2 * clamp(distance / reach, -1, 1);
  return Math.abs(want - was) > .62 ? Math.round(want) : was;
};

// The portrait is one picture. On it lie the fans of the card, his face (cheeks and mouth), his eyes and the arm he waves with, each a strip of drawings.
// In the portrait both hands hold the card. So under that arm lies a small picture of what you see when one of them lets go.
export const makeHim = (S, c) => {
  const hole = c.$('.hole'), him = c.$('.him'), fans = c.$('.fans'), face = c.$('.face'), eyes = c.$('.eyes'), arm = c.$('.arm'), set = onChange();
  let x = 0, y = 0;                    // where his eyes are
  let met = 0;                         // when he last had something else to do. After that he looks at you, until something moves.
  let flinch = 0;                      // until then he flinches
  let glad = false;                    // you are about to write to him
  let rest = 0;                        // for how long the page has been still
  let spin = 0, turn = 0;              // the fans: drawings a second, and drawings so far
  const tap = { x: 0, y: 0, at: -99 }; // the last tap

  // A finger that scrolls isn't pointing at anything, and it never gets here: the browser cancels it.
  document.addEventListener('pointerup', e => {
    if (e.pointerType !== 'mouse') Object.assign(tap, { x: e.clientX, y: e.clientY, at: S.t });
  });
  // Something comes at his face: a finger, or a mouse button that goes down.
  c.$('.poke').addEventListener('pointerdown', () => { flinch = S.t + FLINCH; });
  const mail = c.$('.links a'), cheer = on => () => { glad = on; S.redraw?.(); };
  for (const event of ['pointerenter', 'focus']) mail.addEventListener(event, cheer(true));
  for (const event of ['pointerleave', 'blur']) mail.addEventListener(event, cheer(false));

  // Where he looks: at the pointer, or on a touch screen at the place you tapped. After a while without either, at you, and while you scroll, at what comes.
  const watch = (f, px, left, brow) => {
    const m = f.mouse, idle = m.touch ? f.t - tap.at : m.idle;
    if (idle > 4 || f.t - idle < met) {
      x = 0;
      y = Math.abs(f.vel) > 160 ? 2 * Math.sign(f.vel) : 0;
      return;
    }
    x = toward(x, (m.touch ? tap.x - f.c.x : m.x) - left - NOSE.x * px, 95 * px);
    y = toward(y, (m.touch ? tap.y + f.scroll - f.y0 : m.y) - brow, 80 * px);
  };

  // The fans turn with the page: as fast as you scroll, and a moment longer.
  const blow = f => {
    const want = 18 * clamp(f.vel / 900, -1, 1);
    spin = damp(spin, want, Math.abs(want) > Math.abs(spin) ? 9 : 1.8, f.dt);
    turn += spin * f.dt;
    return Math.abs(spin) < 1 ? 0 : (Math.floor(turn) % 3 + 3) % 3;
  };

  return {
    // down: how many of his rows are in the drawer, over: how many there is no room for. foot: where he is cut off, in px. px and left: the size of one of his pixels,
    // and his left side. act: what a poke does to him. hand: what the wave does. greets: he is just coming up. talks: his mouth is open. warned: he sees the header coming.
    draw(f, { down, over, foot, px, left, act, hand, greets, talks, warned }) {
      down = Math.max(down + hand.dip, over);
      rest = Math.abs(f.vel) < 20 ? rest + f.dt : 0;
      if (rest > .7 || f.still) warned = false; // it isn't coming any closer
      const shy = f.t < flinch && !act.busy;
      if (shy) down += 2;

      if (act.busy || greets || warned || f.still) {
        x = act.look;
        y = warned ? -2 : 0;
        met = f.t;
      } else watch(f, px, left, foot - (ROWS - down - NOSE.y) * px);

      const at = (a, b) => `${dot(a * px)}px ${dot(b * px)}px`;
      const show = (name, el, i, of) => set(name, i, () => { el.style.backgroundPositionY = i * 100 / (of - 1) + '%'; });
      // The button in the hole has to stay there while a poke lasts, or somebody who pressed it with a key is thrown out of it.
      set('there', down < ROWS || act.busy, on => { hole.style.visibility = on ? '' : 'hidden'; });
      set('him', at(act.sway, down), v => { him.style.translate = v; });
      // His eyes go twice as far as his cheeks and his mouth, so it looks as if his head turns.
      set('eyes', at(x, y), v => { eyes.style.translate = v; });
      set('face', at(Math.trunc(x / 2), Math.trunc(y / 2)), v => { face.style.translate = v; });
      show('lids', eyes, act.ouch ? OUCH : f.still ? OPEN : shy ? HALF : blink(f.t), 4);
      show('mouth', face, warned ? OH : talks || act.talks || hand.talks || glad ? TALK : SMILE, 3);
      show('fan', fans, f.still ? 0 : blow(f), 3);
      show('arm', arm, hand.arm, ARMS);
      set('holds', hand.holds, on => { hole.classList.toggle('holds', on); });
      // Without the pull his arm would come up from beside the drawer. And his hand is the last of him that goes.
      const pull = Math.round(PULL.most * clamp((over - STAND) / (PULL.until - STAND)));
      set('reach', at(pull, -clamp(over - REACH.from, 0, REACH.most)), v => { arm.style.translate = v; });
    },
  };
};
