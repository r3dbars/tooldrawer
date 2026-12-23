// When everything happens. The scroll moves the show, in shares of the held part, as far as SHUT. Then the drawer bangs and the rest
// plays by itself. Nothing comes after this chapter, so it can finish on its own once the page has stopped.

// Seven tools land between .27 and .54, as evenly as a slow drum.
export const FIRST = .04, STEP = .044, TAKES = .25;
// The frame comes last, and it comes wide. At STUCK it lies across the opening. At HOP it jumps, turns tall up there on the black
// where everybody can see it, and at IN it drops straight in.
export const STUCK = FIRST + 7 * STEP + TAKES, HOP = [.66, .695], TURN = [.675, .715], IN = [.75, .78];
export const SHUT = .8;

// A flick of the finger would be over before anyone saw a thing. So this is the least number of seconds each part takes.
const PARTS = [
  { until: STUCK, seconds: .95 },  // eight tools come down
  { until: HOP[0], seconds: .55 }, // the last one rocks on the edge of the drawer
  { until: IN[0], seconds: .6 },   // it turns tall
  { until: SHUT, seconds: .3 },    // and drops in
];
const WAITING = 1.5; // that much faster for somebody who is at the end already, and waits for the button
export const REWIND = 1.5; // scrolling back, at most so many shares per second

// The most the show can move at this point, in shares per second.
export const pace = (s, waiting) => {
  let from = 0;
  for (const { until, seconds } of PARTS) {
    if (s < until) return (until - from) / seconds * (waiting ? WAITING : 1);
    from = until;
  }
  return 9; // after the bang nothing depends on it any more
};
