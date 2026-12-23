// What the chest shows at any point of the film. `q` runs from 0 to 1. Nothing here remembers anything, so every place is right on its own,
// also backwards. clock.js says where in the film we are.
import { back, easeInOut, hump, mix, smooth, span } from '../../engine/ease.js';

// George gets more room so there is time to press Play. The first request uses absolute times,
// the others use a fraction of the distance between their two stops.
const AT = [0, .38, .58, .673, .767, .86], LAST = AT.length - 2, OVER = AT.at(-1);
const FIRST = { type: [.05, .155], press: [.157, .174], open: [.166, .226], rise: [.198, .252], answer: [.262, .284], file: [.296, .342], out: [.372, AT[1]] };
const NEXT = { type: [.02, .18], press: [.18, .24], sink: [.2, .34], rise: [.24, .42], answer: [.28, .4], file: [.44, .62], out: [.95, 1] };
const turns = f => AT.slice(1, -1).flatMap((start, i) => f(k => mix(start, AT[i + 2], k), i + 1));

// The picture for people who asked for less movement: the first request and its answer, with the brush and the recording in the drawer.
export const POSTER = .355;

// Things go a little past their place and settle.
const rise = k => (k <= 0 ? 0 : k >= 1 ? 1 : back(k, 1.15));

const now = {};
// letters: how many letters each request has.
export const film = (q, letters) => {
  const over = q >= OVER, n = Math.min(LAST, AT.findLastIndex(t => t <= q));
  const at = n ? NEXT : FIRST, k = n ? span(q, AT[n], AT[n + 1]) : q, s = name => span(k, ...at[name]);
  now.turn = n; now.over = over; now.empty = q < FIRST.type[0];
  // The box: letters typed so far, the button going in, the request making way for the answer.
  now.typed = over ? 0 : Math.round(s('type') * letters[n]); now.press = over ? 0 : hump(s('press'));
  now.big = over ? smooth(span(q, OVER + .004, OVER + .024)) : 1 - span(k, at.answer[0], mix(...at.answer, .55));
  now.answer = over ? 0 : span(k, mix(...at.answer, .4), at.answer[1]) * (1 - s('out'));
  // The drawer behind it.
  now.open = rise(easeInOut(span(q, ...FIRST.open)));
  // How high this tool stands, and the one before it. file: how far this one's file has fallen. The drawer stands empty when it is your turn.
  now.up = over ? 1 - smooth(span(q, OVER, OVER + .03)) : rise(s('rise')); now.file = over ? 1 : s('file');
  now.old = n && !over ? n - 1 : -1; now.oldUp = now.old < 0 ? 0 : 1 - smooth(s('sink'));
  return now;
};

// Small sounds: [where in the film, name, options].
export const CUES = [
  [FIRST.press[0], 'tick', { v: .5 }],
  [FIRST.open[0], 'open', { v: .4 }],
  [.242, 'tok', { v: .35 }], // the brush stands
  [.33, 'paper', { v: .5, pan: .3 }], // the recording lands
  ...turns((at, n) => [[at(.19), 'tick', { v: .4 }], [at(.37), 'tok', { v: .3 }], ...(n < LAST ? [[at(.57), 'paper', { v: .35, pan: n < 3 ? -.3 : .3 }]] : [])]), // from the side it comes from. The last two share one video.
];

// From here on it says "Your turn."
export const YOURS = OVER + .05;

/* ---------- for when it plays by itself ---------- */
// Where the film may stand still: the empty box, each answer, and "Your turn." [from, to]
export const RESTS = [[0, FIRST.type[0]], [.345, FIRST.out[0]], ...turns(at => [[at(.64), at(.95)]]), [YOURS, 1.001]];
// How long each part takes: [up to this point, seconds].
export const PLAYS = [
  [.05, .2], [.155, 1.5], [.174, .3], [.226, .6], [.252, .5], [.262, .3], [.284, .6], [.296, .5], [.345, .9], [AT[1], 1.6],
  ...turns((at, n) => [[at(.18), 1.2], [at(.25), .35], [at(.44), 1.05], [at(.64), .8], [at(.95), n === 1 ? 3 : 1], [at(1), .2]]),
  [YOURS, .9], [1, 6],
];
