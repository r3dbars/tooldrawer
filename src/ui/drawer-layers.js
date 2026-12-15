import { camera, tilePose } from "./intro-drawer.js";

// Use the opening half of the title animation in both directions. Leave
// enough space between the three rises to read each icon in the banner.
export const openingDuration = 1180; // 455 ms lead + 2 × 150 ms stagger + 425 ms rise
export const restingDrawer = { size: 4.33, stem: 0, compact: 0, waveTime: openingDuration, stagger: 150, angle: 1, flat: 0 };
const { ca, sa, sp, cp, project } = camera(restingDrawer.angle);

export function closePose(progress) {
  const time = (1 - progress) * openingDuration;
  const slide = Math.min(1, Math.max(0, (time - 60) / 540));
  return { time, open: slide * slide * (3 - 2 * slide) };
}

// Bounds in drawer coordinates, including the highlights and outer edges.
// Crop each surface so the GPU doesn't need nine full-size textures.
const bounds = {
  cabinet: [-71, -40, 90, 44],
  floor: [-84, 20, 70, 66],
  left: [-80, -8, -58, 54],
  right: [48, 3, 71, 67],
  rails: [-85, -10, 71, 38],
  front: [-87, 15, 56, 71],
  tile: [-22, -40, 26, 10],
};

// Contract a wall towards its rear edge along the projected depth axis.
// The edge itself stays put, so both rails meet the front throughout the slide.
function depthScale(side, open) {
  const [a, b] = side ? [0, cp] : [ca, sa * sp];
  const [c, d] = project(0, 0, 1);
  const k = (.6 + 68 * open) / 68.6;
  const m = (k - 1) / (a * d - b * c);
  return `matrix(${1 - m * c * b},${-m * d * b},${m * c * a},${1 + m * d * a},0,0)`;
}

// The camera is fixed on the home page. Paint the parts just once and let the
// browser animate their transforms, even during an asynchronous Safari swipe.
export function drawerLayers(ctx, width, paint, range) {
  const canvas = ctx.canvas;
  const scale = width / canvas.width;
  const unit = width * restingDrawer.size / 840;
  const stack = document.createElement("div");
  const sliding = document.createElement("div");
  const inserts = document.createElement("div");
  stack.className = "drawer-layers";
  sliding.append(inserts);
  const parts = new Map();
  function capture(name) {
    const tile = typeof name === "number";
    const [x, y, right, bottom] = bounds[tile ? "tile" : name];
    const px = n => (width / 2 + n * unit) / scale;
    const left = Math.floor(px(x)), top = Math.floor(px(y));
    const part = document.createElement("canvas");
    part.dataset.part = name;
    part.width = Math.ceil(px(right)) - left;
    part.height = Math.ceil(px(bottom)) - top;
    part.getContext("2d").drawImage(canvas, -left, -top);
    ctx.clearRect(-100, -100, 200, 200);
    const [u, v] = tile ? [0, 0] : project(name === "left" ? -63.8 : 68.4, name === "floor" ? 34 : 3, 5.15);
    Object.assign(part.style, {
      left: left * scale + "px", top: top * scale + "px",
      width: part.width * scale + "px", height: part.height * scale + "px",
      transformOrigin: (px(u) - left) * scale + "px " + (px(v) - top) * scale + "px",
    });
    (tile ? inserts : name === "front" ? sliding : stack).append(part);
    parts.set(name, part);
  }
  paint({ ...restingDrawer, ...closePose(0), capture });
  stack.append(sliding);
  stack.setAttribute("aria-hidden", "true");
  // Clip inserts to the same diagonal lip as the live canvas.
  const [x, y] = project(-70, 1, -64);
  const toPx = n => width / 2 + n * unit + "px";
  const left = toPx(x - 35), right = toPx(x + 175 * ca);
  inserts.style.clipPath = `polygon(${left} 0,${left} ${toPx(y + 2 - 35 * sa * sp)},${right} ${toPx(y + 2 + 175 * sa * sp)},${right} 0)`;
  const frames = Array.from({ length: 41 }, (_, i) => closePose(i / 40));
  const options = {
    timeline: range.timeline, rangeStart: range.start + "px",
    rangeEnd: range.start + range.closeDistance + "px", fill: "both",
  };
  for (const name of ["floor", "left", "right", "rails"]) {
    parts.get(name).animate(frames.map(({ open }) => ({
      transform: depthScale(name === "left" || name === "right", open),
    })), options);
  }
  sliding.animate(frames.map(({ open }) => {
    const [dx, dy] = project(0, 0, 68 * (1 - open));
    return { transform: `translate3d(${dx * unit}px,${dy * unit}px,0)` };
  }), options);
  for (const i of [-1, 1, 0]) {
    parts.get(i).animate(frames.map(({ time }) => {
      const { u, v, side, tilt, lift } = tilePose(i, time, -68, project, restingDrawer.stagger);
      return {
        transform: `translate3d(${u * unit}px,${v * unit}px,0) rotate(${tilt}rad) scale(${side / 40})`,
        opacity: Number(lift > .001),
      };
    }), options);
  }
  canvas.after(stack);
  return stack;
}

// Match the button positions to the resting geometry, without rasterizing it.
export function placeTargets(ctx, target, time, open) {
  const z = -68 * open;
  ctx.save();
  ctx.scale(restingDrawer.size, restingDrawer.size);
  for (const i of [-1, 1, 0]) {
    const { u, v, tilt, side, lift } = tilePose(i, time, z, project, restingDrawer.stagger);
    if (lift <= .6) continue;
    ctx.save();
    ctx.translate(u, v);
    ctx.rotate(tilt);
    ctx.scale(side / 40, side / 40);
    target(i + 1, 0, -19, 40, 38);
    ctx.restore();
  }
  const [x, y] = project(0, 19.35, z - 5);
  ctx.transform(ca, sa * sp, 0, cp, x, y);
  target(3, 0, 0, 44, 17);
  ctx.restore();
}
