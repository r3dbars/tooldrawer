// He waves: one hand lets go of the card, goes up, swings out three times without hurry, and takes hold of the card again.
import { clamp } from '../../engine/ease.js';

const TIMES = 3, BEAT = .66;                // how many times, and in seconds: once out and back …
const RAISE = .28, REST = .12, LOWER = .24; // … the way up, how long his hand stays out the last time, and the way down
const GIVE = .09;                           // for so long his body answers when his hand arrives
// The drawings of his arm: 0 to 4 swing from left to right. Then his hand has just let go of the card, is low, and is half way up.
const MIDDLE = 2, FREE = 5, LOW = 6, HALF = 7;
export const ARMS = 8;

export const makeWave = () => {
  // holds: both hands are on the card, as in the portrait. arm: which drawing, if they are not. dip: rows he is further down. talks: his mouth is open.
  const now = { holds: true, arm: MIDDLE, dip: 0, talks: false };
  let up = 0, swung = 0, end = 0; // how far up his hand is, for how many seconds it has been swinging, and for how many it will
  let held = GIVE;                // for how many seconds he has had the card in both hands
  return {
    // Three times from here, also if he is still at it. The last time he stays out there for a moment.
    start() { end = (Math.round(swung / BEAT) + TIMES - .75) * BEAT + REST; },

    // may: can he wave at all? If not, his hand goes back to the card. far: how many drawings it swings to each side, 1 or 2.
    step(f, may, far) {
      if (f.still) return Object.assign(now, { holds: false, arm: MIDDLE, dip: 0, talks: false }); // where nothing may move, his hand is simply up
      if (!may) end = swung;
      const rises = swung < end;
      if (up === 1 && rises) swung = Math.min(end, swung + f.dt);
      else up = clamp(up + (rises ? f.dt / RAISE : -f.dt / LOWER));
      if (!up) swung = end = 0;
      held = up ? 0 : held + f.dt;

      now.holds = !up;
      // He says hi, or bye, the first time.
      now.talks = swung > 0 && swung < Math.min(end, BEAT);
      if (up === 1) {
        now.arm = MIDDLE - Math.round(far * Math.sin(2 * Math.PI * Math.min(swung, end - REST) / BEAT));
        now.dip = swung < GIVE ? -1 : 0; // the arm pulls him up a little when it gets there
      } else {
        now.arm = up < .22 ? FREE : up < .5 ? LOW : HALF;
        now.dip = (up ? rises && now.arm === FREE : held < GIVE) ? 1 : 0; // he gives a little when he lets go, and when he has the card again
      }
      return now;
    },
  };
};
