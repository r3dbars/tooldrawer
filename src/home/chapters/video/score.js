// When things happen, in shares of the held part (f.s). One list, so that words, tools, picture and sounds can't drift apart.
// markup.mjs reads it too. So nothing in here may need a browser.
import take from './assets/take.json' with { type: 'json' };

export const HOLD = 6.3;                                        // how many screens of scrolling the three acts take
export const START = [.0249, .383, .6557, .954];                // where a link to one of the three tools lands: a little into its act. And the finished clip
export const ACTS = [[-1, .3326], [.3627, .601], [.6076, 2]];   // when each of the three headings, and its foot, is there
export const SECOND = { wide: .3555, tall: ACTS[0][1] };        // the second heading comes sooner: when the picture has shrunk out of its way. On an upright screen that is at once

/* ---------- 1. Take out the ums ---------- */
const FIRST = .0497, EACH = .0276;
// Six cuts, one after another. Every moment inside a cut is a pair [from, to].
//   go    the magnet travels there        shake  the um trembles
//   jump  it flies to the magnet          shut   the line closes up        hit  something lands or meets
export const CUTS = take.messy.cutKinds.map((kind, i) => {
  const at = k => FIRST + (i + k) * EACH, um = kind === 'um';
  return { kind, go: [at(0), at(.42)], shake: [at(.2), at(.56)], jump: [at(.54), at(.72)], shut: um ? [at(.72), at(.98)] : [at(.46), at(.96)], hit: at(um ? .72 : .76) };
});
// What the label says at the start and after every cut. The real lengths of the real recordings. Only a wide screen has room for the pauses too.
export const COUNTS = [take.messy.seconds, ...take.messy.lengthAfterEachCut].map((seconds, cuts) => {
  const left = (kind, name) => { const n = CUTS.slice(cuts).filter(q => q.kind === kind).length; return `, ${n || 'no'} ${name}${n === 1 ? '' : 's'}`; };
  const ums = seconds.toFixed(1) + ' seconds' + left('um', 'um'), end = cuts === CUTS.length ? '.' : '';
  return { short: ums + end, long: ums + left('silence', 'long pause') + end };
});
// With nothing in between any more, every sentence gets a line of its own: when the first one starts, when the next one follows, and how long its words take to go
// sideways and up. Meanwhile the ums slide down the magnet and hang from its ends. Then half a screen of rest, to read it and to hear it.
export const TIDY = { at: .2173, next: .0014, x: .0028, y: .0138 }, HANG = [.2127, .2274];
export const LINES_OUT = [.3194, .3309], MAGNET_HOME = [.3227, .3466];

/* ---------- 2. Make it tall ---------- */
export const PULL = [.325, .3728];                              // the camera moves back, and there is somebody else at the table
export const FRAME_IN = [.3912, .4225], CLOSE = [.4299, .4833], GROW = [.4902, .5404], FRAME_HOME = [.5765, .601];

/* ---------- 3. Put captions on it ---------- */
export const STAMP_IN = [.6041, .6189];
export const TITLE = [.6225, .6308, .6391];                     // the stamp prints its own heading first, in three quick blows
export const HITS = [0, 1, 2, 3, 4.32].map(n => .6671 + n * .0414); // then the captions, on a calm beat. The last one keeps people waiting
export const COLOR = [.8546, .8895], STAMP_HOME = [.8693, .8969];
export const END = .8969;                                       // from here on it is a finished clip that people can play with
