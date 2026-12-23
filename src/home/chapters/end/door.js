// The drawer of the big name. It goes where it is asked to go, but when it is told to shut it runs home by itself, faster and faster,
// and bangs. That is the full stop of the whole page, so it doesn't wait for the scroll.
import { clamp, damp } from '../../engine/ease.js';

const PULL = 42; // drawer lengths per second, per second: shut in .22 s, which is when the knock comes in the sound "shut"

export const makeDoor = () => {
  let speed = 0;
  const door = {
    k: 1, // 0 is shut, 1 is open
    since: 9, // seconds since it last banged
    force: 0, // how hard that was, 0 to 1
    set(k) {
      door.k = k;
      door.since = 9;
      speed = 0;
    },
    // One step on its way. Returns true in the moment it starts running home.
    to(want, dt) {
      door.since += dt;
      if (want > .02) {
        speed = 0;
        door.k = damp(door.k, want, 9, dt);
        return false;
      }
      if (!door.k) return false;
      const starts = !speed;
      speed += PULL * dt;
      door.k -= speed * dt;
      if (door.k <= 0) {
        door.force = clamp((speed / 9) ** 2);
        door.k = door.since = speed = 0;
      }
      return starts;
    },
  };
  return door;
};
