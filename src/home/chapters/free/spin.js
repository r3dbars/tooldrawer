// How hands turn the tag round on its cord. at is how far, in radians, on top of what the scroll does.
// Gently, and it goes on to the next side. Harder, and it winds up its doubled cord, which stops it and whirls it back to the front.
import { clamp } from '../../engine/ease.js';

const PI = Math.PI;
const GRIP = 3.4;       // a hand that goes the width of the tag takes it a little more than half way round
const QUICK = .8;       // this many widths a second turns it over, however short the way was
const HARD = 4.2;       // and this many wind up the cord
const HOLDS = 2.5 * PI; // wound up further than this, the cord never stays like that
// How hard it is pulled to its goal, and what slows it.
const HELD = [400, 36], TURNS = [14, 4.4], WINDS = [7, .8], UNWINDS = [25, 8.5];

export const createSpin = () => {
  // wound: the cord is winding up or unwinding.
  const s = { at: 0, speed: 0, wound: false };
  let goal = 0;    // where it goes
  let way = 0;     // which way it is winding up, 1 or -1. 0 when it isn't
  let from = null; // where it was when a hand took hold of it

  s.set = (at, speed) => { s.at = at; s.speed = speed; s.wound = false; goal = way = 0; };

  // The cord is a spring: the further it has to be wound up, the faster it has to start.
  const wind = (to, turns) => {
    way = to; s.wound = true;
    s.speed = to * Math.sqrt(WINDS[0] * Math.max(4, (2 * PI * turns) ** 2 - s.at ** 2));
  };
  // A press turns it over. to is 1 or -1.
  s.press = to => {
    goal += to * PI;
    if (Math.abs(goal) > HOLDS) wind(to, 2); else s.speed += to * 6;
  };
  // A hand lets go of it, at v widths a second. If that was slow it still goes on to the next side once it is a third of the way there. Before that it falls back.
  s.fling = v => {
    const to = Math.sign(v), sides = s.at / PI;
    if (Math.abs(v) > HARD) { wind(to, clamp(Math.abs(v) / 3, 1.5, 2.8)); return; }
    s.speed = v * GRIP;
    goal = PI * (Math.abs(v) > QUICK ? to * Math.ceil(to * sides + .05) : Math.round(sides + Math.sign(s.at - from) / 6)); // .05, because it may hang a hair before the side it was on
    s.wound = Math.abs(goal) > HOLDS;
  };

  // pulled: how many widths a hand has pulled it since it took hold, or null when nothing holds it. scrolled: how far round the scroll has it.
  s.run = (dt, pulled, scrolled) => {
    if (pulled === null) from = null;
    else { from ??= s.at; goal = from + pulled * GRIP; way = 0; s.wound = false; }
    if (s.speed * way < 1) way = 0; // wound up as far as it goes
    if (s.wound) {
      goal = s.at > 0 && scrolled > PI / 2 ? 2 * PI - scrolled : -scrolled; // where the front shows, coming from this side
      if (!way && Math.abs(s.at - goal) < .5 && Math.abs(s.speed) < 1.5) { s.wound = false; goal = Math.round(goal / PI) * PI; }
    }
    const [pull, brake] = pulled !== null ? HELD : way ? WINDS : s.wound ? UNWINDS : TURNS;
    for (let n = Math.ceil(dt / .004), h = dt / n; n > 0; n--) { s.speed += ((goal - s.at) * pull - s.speed * brake) * h; s.at += s.speed * h; }
  };
  return s;
};
