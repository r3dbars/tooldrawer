// What you see through the lens: the same bird as on the small photo next to it, big. He looks back at you.
import { damp, hash } from '../../engine/ease.js';
import { FACE } from './parrot.js';

const REACH = .0165, SWING = .5; // how far his pupil can go, as a share of the photo, and how much the picture moves when the lens does
const THINKS = 3.7, BLINK = .14; // in seconds: he blinks about this often, and for this long

// The first is the lens, as tools.js has it. The second is the bird.
export const makeLook = ({ o, does }, { big, look, lid, middle }) => {
  const lean = o.children[0].rotation.z + does.handle.rotation.z; does.glass.visible = false; does.eye.add(big); big.scale.setScalar(does.radius * 1.1);
  return (f, up) => {
    if (up < .02) return;
    big.rotation.z = -(o.rotation.z + lean + does.body.rotation.z); // He stays upright, however the lens is held.
    middle.set(FACE.x + does.body.position.x * SWING, FACE.y);

    // He looks at the pointer. If there is none, his eye wanders.
    const { mouse, t, dt, still } = f, { x, y } = o.position, watches = !still && mouse.idle < 3 && !mouse.touch, dx = watches ? mouse.x - x : Math.sin(t * .9) * 60, dy = watches ? -mouse.y - y - 1.3 * o.scale.y : Math.sin(t * .63 + 1) * 40;
    const far = Math.max(140, Math.hypot(dx, dy)); look.set(still ? 0 : damp(look.x, dx / far * REACH, 9, dt), still ? 0 : damp(look.y, dy / far * REACH, 9, dt));
    const n = Math.floor(t / THINKS), since = t - (n + .3 + .6 * hash(n)) * THINKS; lid.value = !still && since > 0 && since < BLINK ? 1 : 0;
  };
};
