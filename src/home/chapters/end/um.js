// The one "um" the magnet never let go of. Two heavy letters, drawn here because the logo has no u and no m.
import { THREE, extrude, group, mesh, shapesOf } from '../../engine/forms.js';

// One flat colour with no shine on it, wide open letters with level tops and feet, and hardly any depth, so that it reads as a word even
// when it is a few dots high.
const FLAT = new THREE.MeshBasicMaterial({ color: '#ff4a1c', toneMapped: false });

const HIGH = 100, WIDE = 292;
const LETTERS = [
  'M0 0H30V55Q30 74 50 74Q71 74 71 53V0H101V100H72V87Q62 100 41 100Q0 100 0 60Z',
  'M124 0H153V13Q163 0 184 0Q208 0 217 17Q229 0 253 0Q292 0 292 38V100H262V44Q262 26 245 26Q223 26 223 48V100H193V44'
    + 'Q193 26 176 26Q154 26 154 48V100H124Z',
];

// Hangs under the point it is added at, `high` units tall, with its top edge at 0.
export const makeUm = (parent, high) => {
  const g = group(parent);
  g.scale.setScalar(high / HIGH);
  for (const shape of LETTERS.flatMap(shapesOf)) mesh(g, extrude(shape, 6, 1), FLAT, -WIDE / 2);
  return g;
};
