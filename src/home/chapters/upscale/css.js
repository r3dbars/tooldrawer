// Writes a style only when it has changed, so a frame in which nothing moves costs the browser nothing.
export const css = (el, name, value) => {
  const last = '__' + name;
  if (el[last] === value) return;
  el[last] = value; el.style[name] = value;
};
