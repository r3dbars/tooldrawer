// Sets one CSS property of an element, but only when the value is new. Writing the same value again would make the browser lay out the page for nothing.
const last = new WeakMap();
export const write = (el, name, value) => {
  let was = last.get(el); if (!was) last.set(el, was = {});
  if (was[name] === value) return;
  was[name] = value; el.style.setProperty(name, value);
};
