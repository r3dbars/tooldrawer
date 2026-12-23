// Something lands on the machine. It hops and nods, and a ring runs out through the pool of light under it.
import { Spring } from './small.js';

export const makeKnock = S => {
  const hop = new Spring(0, 380, 12), nod = new Spring(0, 260, 9);
  let age = 9, force = 0;
  // hop: how high the machine is off the floor, in its own units. nod: how far it is tipped. ring and glow go to the pool.
  const me = { hop: 0, nod: 0, ring: 0, glow: 0 };

  // hard: 0 to 1. tilt: which way it nods. loud and pitch: the one small sound of this chapter.
  me.hit = (hard, tilt, loud, pitch) => {
    hop.v += 330 * hard;
    nod.v += 1.1 * tilt * hard;
    age = 0;
    force = hard;
    S.sound.ui('tok', { v: loud, k: pitch });
  };
  me.step = dt => {
    age += dt;
    me.hop = Math.max(0, hop.to(0, dt));
    me.nod = nod.to(0, dt);
    me.ring = 110 + 420 * age;
    me.glow = 1.3 * force * Math.max(0, 1 - age / .8);
  };
  return me;
};
