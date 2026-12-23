// What there is to see at any moment. A reel is one run of the film: which giant word is out, and from when, in seconds.
// Every recording has its own, so the words follow the real voice. The one that runs by itself makes no sound, and there a typist sets the pace.
import { GREETING, PIECES, SHOUTS, VOICES } from './words.mjs';
import times from './assets/times.json'; // for every recording when each of its words starts, and last when it is over, in seconds

export const HEAR = SHOUTS.length - 1;               // "Hear it." stands there whenever nobody is typing or talking
export const LOUD = PIECES.indexOf('is reading');    // from here to the end of the sentence the white button rises, because this film is silent and the button is not
export const PICK = PIECES.indexOf('pick a voice,'); // here the names in the foot come
export const THAT = SHOUTS.indexOf('to read that');  // and here the lines on the left light up, because they are what is meant

const LEAD = .03;  // the picture is a blink ahead of the sound
const STAND = .3;  // a giant word is out at least this long. If a voice is quicker, the next word comes a little late.

// `first` and `end` say which words of the recording a piece is: from the first one up to the one before `end`.
const listen = (ids, starts) => {
  let word = 0, from = -STAND;
  const pieces = ids.map(id => { const first = word; word += SHOUTS[id].split(' ').length; from = Math.max(from + STAND, starts[first] - LEAD); return { id, first, end: word, from }; });
  return { pieces, over: starts.at(-1) + .05 };
};
const script = PIECES.map((_, i) => i), greeting = script.length, names = greeting + GREETING.length;
export const REELS = Object.fromEntries(VOICES.map(({ id }, i) => [id, {
  read: listen(script, times[id].read),
  hello: listen([greeting, names + i, greeting + 1, greeting + 2, greeting + 3], times[id].hello),
}]));

/* ---------- the film that runs by itself ---------- */
// A piece is thrown out at the moment its last letter has been typed. The first one comes out at 0, so its typing begins a little earlier.
const KEY = .042;                          // one letter, in seconds
const PAUSE = { '.': .3, ',': .12 };       // a typist takes a breath after these
const GLANCE = .36;                        // the shortest time between two pieces, so that each one can be read
const STAY = { 'ToolDrawer,': .85, 'Text to Speech': .85, 'pick a voice,': .75, 'It’s free,': .75 }; // what a stranger should remember stays longer, and the typist waits for it
export const TYPING = (() => {
  let word = 0, typed = 0, from = 0, last = '';
  const pieces = PIECES.map((says, id) => {
    const first = word, before = typed, keys = says.length + (id ? 1 : 0); word += says.split(' ').length; typed += keys; // every piece but the first starts with a space
    if (id) from += Math.max(STAY[last] ?? GLANCE, (PAUSE[last.at(-1)] ?? 0) + keys * KEY); last = says;
    return { id, first, end: word, from, before, typed };
  });
  return { pieces, over: from + .6 };
})();
// How many letters have been typed, spaces included.
export const lettersAt = T => {
  const p = TYPING.pieces.find(p => T < p.from); return p ? Math.max(p.before, p.typed - Math.ceil((p.from - T) / KEY)) : TYPING.pieces.at(-1).typed;
};

// The piece that is out, if one is.
export const pieceAt = (reel, T) => T < reel.over ? reel.pieces.findLast(p => T >= p.from) : undefined;
