// Where everything is on this screen, in px of the chapter, y down. Worked out once, and again when the screen changes.
import { seconds } from './assets/recording.json';

export const makePlaces = (S, c) => {
  const title = c.$('h2'), wave = c.$('.wave'), bars = c.$$('.wave i'), tags = c.$('.tags'), sound = c.$('.sound'), grip = c.$('.grip');
  const g = {
    size: 0,                     // of the brush in the last stroke, which is about 2.5 times as long as this
    header: 0, title: null,      // where the header ends, and the box of the heading
    from: 0, length: 0, every: 1, // the recording: where it starts, how long it is, and which bars are there: all of them, or every second one
    mid: 0, half: 0,             // the row in its middle, and half its height
    top: 0, bottom: 0,           // the noise on it
    above: 0, below: 0,          // the strip in the middle that is left for the last stroke
    ground: 0,                   // the words under it. Nothing falls further down than this.
    left: 0, right: 0,           // where the strokes start and end, just outside the window
    first: null, second: null,   // the brush in the first and in the second stroke, small enough for the band it sweeps
    home: null,                  // the brush before the first stroke and after the last one
    brow: 0,                     // the row along which it comes back
    lane: null,                  // the end of the gap between the header and the heading, where it can fly without crossing either
  };

  let seen = null;
  const place = f => {
    const box = f.box(wave); if (box === seen) return; seen = box;
    const one = f.box(bars[0]), last = f.box(bars[S.tall ? bars.length - 2 : bars.length - 1]), many = S.tall ? bars.length / 2 : bars.length, step = (last.x - one.x) / (many - 1);
    g.every = S.tall ? 2 : 1; g.from = one.x; g.length = step * many; g.header = f.phone ? 64 : 76; g.title = f.box(title);
    g.mid = box.cy; const half = g.half = box.h / 2, size = g.size = Math.min(f.v * (f.tall ? 40 : 19.6), half * 1.38), strip = half * (f.tall ? .42 : .34);
    g.top = g.mid - half * 1.08; g.bottom = g.mid + half * 1.08; g.above = g.mid - strip; g.below = g.mid + strip; g.ground = f.box(tags).y + 4;
    g.left = -.1 * size; g.right = f.vw + .1 * size;
    grip.style.top = g.top - f.box(sound).y + 'px'; grip.style.height = g.bottom - g.top + 'px';

    // The first two strokes may lap over the strip a little, but not over the heading or the labels. Seen on its edge, the head reaches further down than up.
    const a = (size + g.above - g.top) / 2, b = (size + g.bottom - g.below) / 2;
    g.first = { y: g.top + a * .43, size: a }; g.second = { y: g.bottom - b * .6, size: b };

    // At home it is beside the heading and rests on the wave a little. There it lies on a wide screen, and stands on a tall one.
    const edge = g.title.x, room = f.vw - g.title.w - edge * 2, low = g.top + half * .28;
    const small = f.tall ? Math.min(size * .72, room / 1.1, (low - g.header) / 2.75) : Math.min(size * .85, (room - edge * .8) / 2.6, (low - g.header) / 1.32);
    g.home = { x: f.vw - (f.tall ? edge * .6 + small * .55 : edge + small * .2), y: low - (f.tall ? 0 : small * .56), size: small, aim: f.tall ? Math.PI / 2 + .12 : Math.PI - .1, roll: .3, lift: .35, sway: 0, spread: .1 };
    // It can be picked up there too: this is how far that place reaches in from the right and up from the wave.
    grip.style.setProperty('--in', f.vw - g.home.x + small * (f.tall ? .55 : 2.6) + 'px'); grip.style.setProperty('--up', g.top - g.home.y + small * (f.tall ? 2.6 : .55) + 'px');
    g.brow = Math.max(g.mid - half * .42, g.title.y + g.title.h + small * .74);
    const cap = g.title.y + g.title.h * .08, under = f.phone ? 46 : 54; g.lane = { x: edge + g.title.w, y: (under + cap) / 2, size: Math.min(46, (cap - under) * .8) };
  };
  // Where a moment of the recording is, in px.
  const at = time => g.from + time / seconds * g.length;
  return { g, place, at };
};
