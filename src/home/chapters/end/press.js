// What answers to a pointer, a finger and the keys: the button, and the big name, which does the same for whoever has a pointer.

const TWICE = .4; // seconds in which a second press is only the other half of a double click

export const makePress = (S, c, row, page) => {
  const button = c.$('.toggle'), logo = c.$('.logo'), list = c.$('ul');
  const press = {
    curious: false, // somebody points at the button or at the name, so the drawer comes out a little
    hurry: false, // somebody is taken straight to the end of the show
  };

  // A press can also happen before the show is over.
  const finish = () => {
    press.hurry = true;
    // In the next frame, because the browser scrolls to the button first.
    if (scrollY < page.end - 1) requestAnimationFrame(() => page.toEnd('smooth'));
  };
  const actions = c.$('.do');
  const focused = e => {
    const fromRow = list.contains(e?.relatedTarget ?? null); // the drawer shut, and the tool that had the focus gave it back
    const control = actions.querySelector(':focus-visible');
    if (fromRow || !control) return;
    // The directory link comes before the toggle in Tab order. Reveal both
    // now so the person can see where the keyboard has taken them.
    press.hurry = true;
    requestAnimationFrame(() => {
      if (control !== document.activeElement) return;
      if (scrollY < page.end - 1) page.toEnd('instant');
      control.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    });
  };
  actions.addEventListener('focusin', focused);
  focused(); // the Tab key can get here before this code does

  // After a press the drawer stays as it is until the pointer has been away, or it would creep open again under the hand that just shut
  // it. The page also often comes to rest under a pointer that isn't moving. That doesn't count as pointing either.
  let pressed = false;
  const point = e => { if (!pressed && e.pointerType === 'mouse' && S.mouse.idle < .3) press.curious = true; };
  const leave = () => { press.curious = pressed = false; };
  const toggle = e => {
    e.preventDefault();
    if (row.out && row.clock < TWICE) return;
    pressed = true;
    press.curious = false;
    row.toggle(!row.out);
    if (!row.out) return;
    if (page.ended) page.pullBack(); else finish();
  };
  for (const e of [button, logo]) {
    e.addEventListener('pointerenter', point);
    e.addEventListener('pointermove', point);
    e.addEventListener('pointerleave', leave);
    e.addEventListener('click', toggle);
  }
  logo.addEventListener('mousedown', e => e.preventDefault()); // the name is only a shortcut, so it doesn't take the focus
  c.el.addEventListener('keydown', e => { if (e.key === 'Escape') row.toggle(false); });
  return press;
};
