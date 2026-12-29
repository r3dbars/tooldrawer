// The two posters: one for wide screens, one for upright ones.
// Places are in photo units: 0 to 1, x to the right, y down. Angles are in radians.
//
//   hook   what the headphones hang by
//   low    how far below the hook their weight is
//   lift   how far above the headline they start, so that they can come down on it
//   size   how big the scissors are
//   rest   where the scissors lie before and after the cut: the place of their tips, and which way they point
//   way    how the cut runs in, from the edge of the photo to the outline
//   ahead  how far the dashes run ahead of the scissors
//   home   when the scissors leave, as shares of the held part
//   show   how the sheet hangs for a moment before it drops, so that the hole can be seen whole: how far back it is, and how it is turned

export const WIDE = {
  hook: [.498, .148],
  low: .355,
  lift: .0225,
  size: .178,
  rest: { x: .012, y: .43, turn: -.82 },
  way: { from: [0, .43], bend: [.1, .42], join: [.17, .34] },
  ahead: .217,
  home: [.735, .782],
  show: { z: -1.25, tilt: .38, turn: -.25 },              // it hangs on the headline, so sheet.js finds the place
};

// A phone on its side. The photo is small and stands high, so the scissors wait further down, clear of the words.
export const LOW = { ...WIDE, rest: { x: -.018, y: .725, turn: -.82 } };

export const TALL = {
  hook: [.5, .06],
  low: .43,
  lift: .02,
  size: .165,
  rest: { x: .5, y: .99, turn: -2.97 },
  way: { from: [.5, 1], bend: [.36, .985], join: [.3, .8] },
  ahead: .3,
  home: [.413, .45],                                      // there is no room beside the photo to wait in, so they go before the sheet comes off
  show: { z: -1.2, tilt: .2, turn: 0, x: .78, y: .875 },  // its upper right corner is caught behind the right ear cup, near (x, y)
};
