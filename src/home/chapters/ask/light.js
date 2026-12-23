// The light on what stands in the drawer: one lamp, up and to the left of it, and not much else.
export const makeLight = S => {
  let was = 0, asked = false;
  // x, y: the foot of what is lit, in page coordinates. size: how tall it is. The lamp's place and power go by that, so it looks the same on every screen.
  return (x, y, size) => {
    const left = x - 1.15 * size, top = y - 1.25 * size, { position } = S.lamp;
    S.ambient(.22); S.sky(.35); S.lampTo(left, top, 1.7 * size, 1, .0024 * size / S.u);
    // With reduced motion nothing is drawn unless somebody asks for it. The lamp needs a few frames to get here, so this asks for as long as it moves.
    const far = Math.hypot(position.x - left, 60 - position.y - top), moves = Math.abs(far - was) > .5; was = far;
    if (S.redraw && moves && !asked) { asked = true; requestAnimationFrame(() => { asked = false; S.redraw(); }); }
  };
};
