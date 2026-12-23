// Small helpers for reading from the page and writing to it.

// Writes only when a value has changed: set('press', 4, n => { … })
export const onChange = () => {
  const was = {};
  return (name, value, write) => {
    if (was[name] === value) return;
    was[name] = value;
    write(value);
  };
};

// Where an element is in the chapter, to a fraction of a pixel. (f.box is quicker, but it rounds.)
export const within = (pin, el) => {
  const p = pin.getBoundingClientRect(), r = el.getBoundingClientRect();
  return { x: r.left - p.left, y: r.top - p.top, w: r.width, h: r.height };
};

// To the nearest real pixel of the screen. What is made of big pixels has to start and end on one, or its edges are soft.
export const dot = v => {
  const d = devicePixelRatio || 1;
  return Math.round(v * d) / d;
};

// How many of these times have gone by.
export const passed = (t, times) => {
  let n = 0;
  for (const at of times) if (t >= at) n++;
  return n;
};
