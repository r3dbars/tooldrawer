// When the tag comes and goes, told as one number: how far its cord has been pulled up, in widths of the tag.
// It waits above the screen until the chapter above is out of sight. Then it is let go, and falls all the way, even if the reader stops right there.
// Going back up pulls it up again before that chapter returns. At the other end the cord hauls it out, a little faster than the page.
import { smooth, span } from '../../engine/ease.js';

const LATE = .04; // it is let go this much later than it has to be gone again, so there is always some way to pull it up

export const createArrival = () => {
  const a = { up: 0, away: true, jumped: false, dropped: false };
  let deepest = 0;       // how far in the page has been since the tag was let go
  let last = -9, at = 0; // when we last looked, and where the page was then

  // clear: how far in this chapter is when the one above is out of sight. top: this far up, the tag is out of sight. screen: how high the screen is, in widths.
  a.run = (f, { clear, top, screen }) => {
    // Somebody who jumps in finds the tag hanging there: this chapter was nowhere near the screen a moment ago, or the page went further than a screen at once.
    a.jumped = f.t - last > .25 || Math.abs(f.scroll - at) > f.vh;
    last = f.t; at = f.scroll;
    const wasThere = !a.away || a.jumped, isThere = f.enter > (wasThere ? clear : clear + LATE);
    a.dropped = isThere && !wasThere; a.away = !isThere;
    deepest = a.away ? 0 : Math.max(a.jumped ? 0 : deepest, Math.min(f.enter, .98));
    a.up = a.away ? top : top * smooth(span(f.enter, deepest, clear)) + .55 * f.leave ** 1.6 * screen;
    return a;
  };
  return a;
};
