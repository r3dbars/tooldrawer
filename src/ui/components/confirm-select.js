// A closed menu changes on every letter, and on Windows on every arrow key. Where a
// choice edits the result, hold that change until Enter. Escape or leaving drops it.
// A choice made in the open menu, by touch, mouse or keyboard, counts at once.
//
// choose(value) makes the edit. waiting(value) hears what is held, or "" when it is dropped.
export function confirmSelect(select, choose, waiting) {
  const rest = select.value;
  let typed = false, held = "";
  const drop = () => {
    if (!held) return;
    held = "";
    select.value = rest;
    waiting("");
  };
  // An opened menu reports only a change from the value it opened with, so choosing
  // the held name there would do nothing. Put the menu back before it opens.
  const opens = e => e.key === " " || e.key === "F4" ||
    /^Arrow/.test(e.key) && (e.altKey || /^(Mac|iP)/.test(globalThis.navigator?.platform));
  const key = e => {
    if (e.type === "keydown" && held) {
      if (e.key === "Enter" || e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        const value = held;
        if (e.key === "Escape") return drop();
        held = "";
        return choose(value);
      }
      if (opens(e)) drop();
    }
    // The browser applies the key before this timer. An open menu answers later.
    typed = true;
    setTimeout(() => { typed = false; });
  };
  select.addEventListener("keydown", key);
  select.addEventListener("keypress", key);
  select.addEventListener("pointerdown", drop);
  select.addEventListener("blur", drop);
  select.onchange = () => {
    const value = select.value;
    if (!typed) {
      held = "";
      if (value && value !== rest) choose(value);
    } else if (value && value !== rest) waiting(held = value);
    else drop();
  };
}
