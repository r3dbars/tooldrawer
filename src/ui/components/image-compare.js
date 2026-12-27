import { el, button } from "../../tools/controls.js";

// Clip the two view layers, never the export canvas. Positions are fractions
// of the frame so rotation and resizing keep the same point in view.
export function imageCompare(original, enhanced, alpha, onZoom) {
  const root = el("div", "image-compare");
  const frame = el("div", "compare-frame" + (alpha ? " alpha" : ""));
  frame.style.setProperty("--ratio", original.width / original.height);
  frame.setAttribute("data-focus-result", "");
  frame.setAttribute("role", "group");
  frame.setAttribute("aria-label", "Image comparison");
  frame.tabIndex = -1;
  const divider = el("div", "compare-divider");
  divider.tabIndex = 0;
  divider.setAttribute("role", "slider");
  divider.setAttribute("aria-label", "Compare original and enhanced");
  divider.setAttribute("aria-description", "Use the arrow keys to move the divider. When zoomed in, hold Shift and use the arrow keys to pan.");
  divider.setAttribute("aria-valuemin", "0");
  divider.setAttribute("aria-valuemax", "100");
  divider.append(el("span", "", "‹ ›"));
  const labels = [];
  for (const [image, name] of [[original,"Original"],[enhanced,"Enhanced"]]) {
    const layer = el("div", "compare-side");
    const label = el("span", "compare-label", name);
    labels.push(label);
    layer.append(image, label);
    frame.append(layer);
  }
  frame.append(divider);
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
  root.append(frame, toolbar);
  let scale = 1, x = 0, y = 0, split = 50;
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
    if (report) onZoom(scale > 1);
  }
  function reveal(value) {
    split = Math.round(Math.max(0, Math.min(100, value)));
    frame.style.setProperty("--split", split + "%");
    labels[0].hidden = split < 32;
    labels[1].hidden = split > 62;
    divider.setAttribute("aria-valuenow", split);
    divider.setAttribute("aria-valuetext", split + "% original, " + (100-split) + "% enhanced");
  }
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
  };
  const points = new Map();
  let mode;
  const distance = ([a,b]) => Math.hypot(a.x-b.x, a.y-b.y);
  const point = e => ({x:e.clientX, y:e.clientY});
  frame.onpointerdown = e => {
    if (e.button !== 0 || points.size >= 2) return;
    frame.setPointerCapture(e.pointerId);
    points.set(e.pointerId, point(e));
    if (points.size === 2) mode = "pinch";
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
    if (mode === "pinch") onZoom(scale > 1);
    mode = points.size ? "pan" : null;
  };
  paint();
  reveal(50);
  return root;
}
