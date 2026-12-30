// The before and after view of a photo, with its styles. Loaded with import() when a photo's job
// starts, so no page and no chat panel carries it before that. A panel fetches it as one file
// (scripts/copy-check-asset.mjs): keep it free of imports.
const CSS = `
.image-compare { position: relative; min-width: 0 }
.compare-frame {
  position: relative;
  width: min(100%, calc(var(--tall, 52vh) * var(--ratio)));
  aspect-ratio: var(--ratio);
  margin-inline: auto;
  isolation: isolate;
  overflow: hidden;
  border-radius: 14px;
  background: var(--well);
  touch-action: none;
  user-select: none;
  cursor: ew-resize;
}
.compare-frame.still { touch-action: pan-y pinch-zoom }
.compare-frame.waiting .compare-side { clip-path: none }
.slim .compare-frame { overflow: visible; margin-block: 8px }
.slim .compare-side { overflow: hidden; border-radius: inherit }
.slim .compare-labels { position: relative; height: 36px }
.compare-frame.magnified { cursor: grab }
.compare-frame.magnified:active { cursor: grabbing }
.compare-side { position: absolute; inset: 0; pointer-events: none }
.compare-side:first-child { clip-path: inset(0 calc(100% - var(--split)) 0 0) }
.compare-side:nth-child(2) { clip-path: inset(0 0 0 var(--split)) }
.studio .compare-side canvas { display: block; width: 100%; height: 100%; max-height: none; object-fit: fill; transform: var(--view) }
.compare-labels {
  position: absolute;
  top: 0;
  left: 50%;
  width: min(100%, calc(var(--tall, 52vh) * var(--ratio)));
  transform: translateX(-50%);
  pointer-events: none;
}
.compare-label {
  position: absolute;
  top: 10px;
  left: 10px;
  border-radius: 8px;
  padding: 5px 9px;
  font: 560 12px/1.3 var(--sans);
  color: white;
  background: #101013bf;
}
.compare-label:nth-child(2) { left: auto; right: 10px }
.image-compare.low { padding-top: 36px }
.low .compare-label { top: 0 }
:is(.low, .beside) .compare-label { background: var(--card-2); color: var(--text) }
.compare-frame.thin { overflow: visible }
.compare-labels.beside .compare-label { left: auto; right: calc(100% + 10px) }
.compare-labels.beside .compare-label:nth-child(2) { left: calc(100% + 10px); right: auto }
/* No room beside it either: one word under the other. */
.compare-labels.stacked .compare-label:nth-child(2) { top: 42px }
.compare-divider {
  position: absolute;
  inset-block: 0;
  /* The circle stays whole inside the picture. The line goes all the way. */
  left: clamp(21px, var(--split), calc(100% - 21px));
  z-index: 1;
  width: 48px;
  transform: translateX(-50%);
  display: grid;
  place-content: center;
  cursor: ew-resize;
}
.compare-frame::after { content:""; position:absolute; inset-block:0; left:calc(var(--split) - 1px); width:2px; pointer-events:none; background:white; box-shadow:0 0 4px #0009 }
.compare-divider span {
  position: relative;
  background: var(--blue);
  color: white;
  border-radius: 50%;
  width: 34px;
  height: 34px;
  box-shadow: 0 1px 6px #0005;
}
.compare-divider svg { display: block; pointer-events: none }
.compare-divider:focus-visible { outline: 0 }
.compare-divider:focus-visible span { outline: 3px solid white; box-shadow: 0 0 0 5px #161616 }

/* Under a compared picture: its zoom keys, and the size to save it at. Chat has neither. */
.compare-tools { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 14px 6px; margin-top: 10px }
.compare-tools output { font: 560 14px var(--sans); min-width: 44px; text-align: center }
.studio .compare-tools button.studio-btn { flex: none; min-width: 44px; min-height: 44px; padding: 0 12px; font-size: 20px }
.studio .compare-tools button:last-of-type { margin-left: 6px; font-size: 14px }
.compare-tools .photo-range { flex: 1 0 100% }
@media (min-width: 560px) {
  .compare-tools .photo-range { flex: 1 0 auto; order: -1 }
}
/* A lower picture on a laptop, so the Save key is on screen with it. */
@media (min-width: 560px) and (min-height: 640px) {
  .image-compare:has(.photo-range) { --tall: min(52vh, 100vh - 396px) }
}
`;
let styled;
function style() {
  if (styled) return;
  styled = el("style");
  styled.textContent = CSS;
  document.head?.append(styled);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
function button(label, onclick) {
  return Object.assign(el("button", "studio-btn", label), { type: "button", onclick });
}

// Put light squares behind a picture that would vanish on dark ones. Look at it in small blocks,
// so a dark name beside a bright mark counts too, however thin its letters. A block that is all
// dark is lost on dark squares, and one that is all white is lost on light ones.
export function showDark(frame, picture) {
  try {
    const pen = el("canvas").getContext("2d");
    pen.drawImage(picture, 0, 0, 300, 150);
    const { data } = pen.getImageData(0, 0, 300, 150), solid = Array(450).fill(0), tone = [...solid];
    for (let i = 0; i < data.length; i += 4) {
      const n = i / 4, block = Math.floor(n / 3000) * 30 + Math.floor(n % 300 / 10);
      const light = data[i] * .3 + data[i + 1] * .6 + data[i + 2] * .1;
      solid[block] += data[i + 3];
      tone[block] += data[i + 3] * (light < 64 ? 1 : light > 191 ? -1 : 0);
    }
    let seen = 0, lost = 0;
    solid.forEach((all, block) => {
      if (all < 500) return;
      seen++;
      if (Math.abs(tone[block]) > all * .9) lost += Math.sign(tone[block]);
    });
    frame.classList.toggle("inky", lost > seen / 5);
  } catch { /* Pixels that cannot be read say nothing about the picture. */ }
}

// Clip the two view layers, never the export canvas. Positions are fractions
// of the frame so rotation and resizing keep the same point in view.
// `onZoom` adds the zoom buttons. `names` are the words on the two sides, `start` is where
// the divider begins, in percent, and `label` names it for a screen reader.
// Leave `original` out to load it later: `onReveal` hears every move, and `setOriginal`
// puts the picture in. Until then the finished picture stays whole.
// The frame has a `value` and sends `change` when a move ends, like a slider.
export function imageCompare(original, enhanced, alpha, onZoom, {
  names = ["Original", "Enhanced"], start = 50, label: sliderLabel = "Compare original and enhanced", onReveal,
} = {}) {
  style();
  const root = el("div", "image-compare");
  const frame = el("div", "compare-frame" + (alpha ? " alpha" : ""));
  root.style.setProperty("--ratio", enhanced.width / enhanced.height);
  frame.setAttribute("data-focus-result", "");
  frame.setAttribute("role", "group");
  frame.setAttribute("aria-label", "Image comparison");
  frame.tabIndex = -1;
  const divider = el("div", "compare-divider");
  divider.tabIndex = 0;
  divider.setAttribute("role", "slider");
  divider.setAttribute("aria-label", sliderLabel);
  divider.setAttribute("aria-description", "Use the arrow keys to move the divider." + (onZoom ? " When zoomed in, hold Shift and use the arrow keys to pan." : ""));
  divider.setAttribute("aria-valuemin", "0");
  divider.setAttribute("aria-valuemax", "100");
  const handle = el("span");
  handle.innerHTML = `<svg viewBox="0 0 34 34" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 11-6 6 6 6M22 11l6 6-6 6"/></svg>`;
  divider.append(handle);
  // The words sit over the picture, beside it when it is too narrow for both, or above it when it is too low.
  const labels = [], words = el("div", "compare-labels"), layers = [], images = [original, enhanced];
  names.forEach((name, i) => {
    const layer = el("div", "compare-side");
    const label = el("span", "compare-label", name);
    labels.push(label);
    layers.push(layer);
    words.append(label);
    if (images[i]) layer.append(images[i]);
    frame.append(layer);
  });
  frame.append(divider);
  frame.classList.toggle("waiting", !original);
  if (alpha) showDark(frame, enhanced);
  const toolbar = el("div", "compare-tools");
  const minus = button("−", () => zoomTo(scale / 2));
  const plus = button("+", () => zoomTo(scale * 2));
  const reset = button("Fit", () => zoomTo(1));
  minus.setAttribute("aria-label", "Zoom out");
  plus.setAttribute("aria-label", "Zoom in");
  reset.setAttribute("aria-label", "Fit image");
  const level = el("output");
  level.setAttribute("aria-label", "Zoom level");
  toolbar.append(minus, level, plus, reset);
  root.append(frame, words);
  // Watching the panel too: turning a phone changes the room beside the picture.
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => {
      const width = frame.offsetWidth, height = frame.offsetHeight, room = (root.clientWidth - width) / 2;
      const beside = width > 0 && width < 220 && room >= 92;
      words.classList.toggle("beside", beside);
      words.classList.toggle("stacked", !beside && width > 0 && width < 170);
      // On a low picture the words move out: above one with zoom, below one without.
      root.classList.toggle("low", !!onZoom && height > 0 && height < 120);
      root.classList.toggle("slim", !onZoom && height > 0 && height < 60);
      // Too small to hold the round handle, so let it stick out.
      frame.classList.toggle("thin", height > 0 && (height < 34 || width < 42));
    });
    observer.observe(root);
    observer.observe(frame);
  }
  if (onZoom) root.append(toolbar);
  // Without zoom, an upright swipe over the picture scrolls the page.
  else frame.classList.add("still");
  let scale = 1, x = 0, y = 0, split = start, held = start;
  const clamp = (v, bound) => Math.max(-bound, Math.min(bound, v));
  function paint() {
    x = clamp(x, (scale - 1) / 2);
    y = clamp(y, (scale - 1) / 2);
    frame.style.setProperty("--view", `translate(${100*x}%,${100*y}%) scale(${scale})`);
    frame.classList.toggle("magnified", scale > 1);
    level.textContent = Number(scale.toFixed(1)) + "×";
    minus.disabled = reset.disabled = scale === 1;
    plus.disabled = scale === 8;
  }
  function zoomTo(next, cx = 0, cy = 0, report = true) {
    next = Math.min(8, Math.max(1, next));
    x = cx + (x - cx) * next / scale;
    y = cy + (y - cy) * next / scale;
    scale = next;
    // Disabling the pressed zoom button can drop focus to the page body.
    const active = document.activeElement;
    paint();
    if (active?.disabled && toolbar.contains(active) && document.hasFocus()) divider.focus();
    if (report) onZoom?.(scale > 1);
  }
  function reveal(value) {
    frame.value = split = Math.round(Math.max(0, Math.min(100, value)));
    frame.style.setProperty("--split", split + "%");
    labels[0].hidden = split < 32;
    labels[1].hidden = split > 62;
    divider.setAttribute("aria-valuenow", split);
    divider.setAttribute("aria-valuetext", split + "% " + names[0].toLowerCase() + ", " + (100-split) + "% " + names[1].toLowerCase());
    onReveal?.(split);
  }
  const settled = () => frame.dispatchEvent(new Event("change"));
  divider.onkeydown = event => {
    if (event.shiftKey && scale > 1 && event.key.startsWith("Arrow")) {
      event.preventDefault();
      if (event.key === "ArrowLeft") x += .1;
      if (event.key === "ArrowRight") x -= .1;
      if (event.key === "ArrowUp") y += .1;
      if (event.key === "ArrowDown") y -= .1;
      paint();
      return;
    }
    const keys = { ArrowLeft: split-2, ArrowRight: split+2, ArrowDown: split-2,
      ArrowUp: split+2, Home: 0, End: 100, PageUp: split+10, PageDown: split-10 };
    if (!Object.hasOwn(keys,event.key)) return;
    event.preventDefault();
    reveal(keys[event.key]);
    settled();
  };
  divider.onblur = () => frame.dispatchEvent(new Event("blur"));
  const points = new Map();
  let mode, tapped;
  const distance = ([a,b]) => Math.hypot(a.x-b.x, a.y-b.y);
  const point = e => ({x:e.clientX, y:e.clientY});
  frame.onpointerdown = e => {
    if (e.button !== 0 || points.size >= (onZoom ? 2 : 1)) return;
    frame.setPointerCapture(e.pointerId);
    if (!points.size) held = split;
    points.set(e.pointerId, point(e));
    // The handle jumps to a tap when the finger lifts: until then it may be a scroll, a pan or a pinch.
    tapped = points.size === 1 && e.target !== divider.firstChild && point(e);
    if (points.size === 2 && onZoom) mode = "pinch";
    else if (divider.contains(e.target) || scale === 1) {
      mode = "split";
      divider.focus({preventScroll:true});
    } else mode = "pan";
  };
  frame.onpointermove = e => {
    const prev = points.get(e.pointerId);
    if (!prev) return;
    const rect = frame.getBoundingClientRect();
    const before = [...points.values()];
    points.set(e.pointerId, point(e));
    if (tapped && distance([tapped, point(e)]) > 6) tapped = false;
    if (mode === "split") reveal(100*(e.clientX-rect.left)/rect.width);
    if (mode === "pinch") {
      const cx = ((before[0].x+before[1].x)/2-rect.left)/rect.width-.5;
      const cy = ((before[0].y+before[1].y)/2-rect.top)/rect.height-.5;
      zoomTo(scale*distance([...points.values()])/Math.max(1,distance(before)),cx,cy,false);
    }
    if (mode === "pan" || mode === "pinch") {
      x += (e.clientX-prev.x)/rect.width/points.size;
      y += (e.clientY-prev.y)/rect.height/points.size;
      paint();
    }
  };
  frame.onlostpointercapture = frame.onpointercancel = frame.onpointerup = e => {
    if (!points.delete(e.pointerId)) return;
    const tap = tapped;
    tapped = false;
    if (e.type !== "pointerup") {
      // A scroll or rotation can interrupt either finger of a pinch.
      points.clear();
      mode = null;
      if (split !== held) reveal(held);
      return;
    }
    if (tap) {
      const rect = frame.getBoundingClientRect();
      reveal(100*(e.clientX-rect.left)/rect.width);
      // A click also puts the focus on the picture. The arrow keys move the handle.
      divider.focus({preventScroll:true});
    }
    if (mode === "pinch") onZoom?.(scale > 1);
    if (tap || mode === "split") settled();
    mode = points.size ? "pan" : null;
  };
  paint();
  reveal(start);
  root.setOriginal = image => {
    layers[0].append(image);
    frame.classList.remove("waiting");
  };
  // `x` and `y` name the spot to bring to the middle, as fractions from the center.
  const zoomIn = (next, [x, y]) => zoomTo(next, x * next / (next - 1), y * next / (next - 1), false);
  return Object.assign(root, { frame, reveal, tools: toolbar, zoomIn });
}
