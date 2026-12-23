// One lamp, up and to the left of the name, so the T is pale and the letters sink into blue. When the tools are out it moves up to them,
// and the letters step back.
import { damp, mix, smooth, span } from '../../engine/ease.js';

// x, y and z are shares of the name's width, from its top left corner, and y goes up. fill and sky are the light that comes from
// everywhere and from above. ink is how white the letters are.
const LAMPS = {
  wide: {
    name: { x: -.09, y: .17, z: .35, power: 1.9, fill: .15, sky: 1, ink: 1 },
    row: { x: .28, y: .36, z: .4, power: 1.5, fill: .26, sky: .8, ink: .42 },
  },
  tall: {
    name: { x: -.05, y: .4, z: .9, power: 1.9, fill: .05, sky: 1, ink: 1 },
    row: { x: .3, y: 1.1, z: .8, power: 1.9, fill: .26, sky: .8, ink: .45 },
  },
};

export const makeLight = (S, name, row) => {
  let gaze = 0;
  // b is the box of the flat name.
  return (f, b) => {
    // Until this poster fills most of the screen, the light belongs to the chapter before it.
    const mine = smooth(span(f.enter, .4, .9));
    if (!mine) return;
    const { name: low, row: high } = LAMPS[f.tall ? 'tall' : 'wide'], k = row.light;
    const at = q => mix(low[q], high[q], k);
    // It leans a little toward the pointer, and all the way to a tool you point at.
    gaze = damp(gaze, row.pointed ? (f.box(row.pointed).cx - b.x) / b.w - high.x : 0, 5, f.dt);
    const x = mix(low.x + f.mouse.nx * .1, high.x + gaze * .6, k), z = at('z') * b.w;
    // The stage dims its lamp on small screens. Here it has to be as bright as its distance asks for.
    S.lampTo(b.x + x * b.w, f.y0 + b.y - at('y') * b.w + 60, z, mine, at('power') * z / 460 / f.u);
    S.ambient(mix(.32, at('fill'), mine));
    S.sky(mix(1, at('sky'), mine));
    name.dim(at('ink'));
  };
};
