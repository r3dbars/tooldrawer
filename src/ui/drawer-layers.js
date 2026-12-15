import { camera, tilePoseInto } from "./intro-drawer.js";

export const restingDrawer = { size: 4.33, stem: 0, compact: 0, waveTime: 1180, angle: 1, flat: 0 };
const { ca, sa, sp, cp, project } = camera(restingDrawer.angle);
const sasp = sa * sp, casp = ca * sp;
const handleScaleX = Math.hypot(ca, sasp), handleAngle = Math.atan2(sasp, ca);
const TILE_ORDER = [-1, 1, 0];
const _tp = { u: 0, v: 0, side: 0, lift: 0, tilt: 0 };

export function closePose(progress) {
  const time = Math.max(1440, 1334 + progress * (2150 - 1334));
  const slide = Math.min(1, Math.max(0, (time - 1690) / 460));
  return { time, open: 1 - slide * slide * (3 - 2 * slide) };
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
const detFlat = -ca * casp - sasp * sa, detSide = -cp * sa;
function depthScale(side, open) {
  const a = side ? 0 : ca, b = side ? cp : sasp;
  const m = ((.6 + 68 * open) / 68.6 - 1) / (side ? detSide : detFlat);
  return `matrix(${1 - m * sa * b},${m * casp * b},${m * sa * a},${1 - m * casp * a},0,0)`;
}

// The camera is fixed on the home page. Paint the parts just once and let the
// browser animate their transforms, even during an asynchronous Safari swipe.
export function drawerLayers(ctx, width, paint, range) {
  const canvas = ctx.canvas, scale = width / canvas.width;
  const unit = width * restingDrawer.size / 840, half = width / 2;
  const stack = document.createElement("div");
  const sliding = document.createElement("div");
  const inserts = document.createElement("div");
  stack.className = "drawer-layers";
  sliding.append(inserts);
  const parts = new Map();
  function capture(name) {
    const tile = typeof name === "number";
    const [x, y, right, bottom] = bounds[tile ? "tile" : name];
    const px = n => (half + n * unit) / scale;
    const left = Math.floor(px(x)), top = Math.floor(px(y));
    const part = document.createElement("canvas");
    part.dataset.part = name;
    part.width = Math.ceil(px(right)) - left;
    part.height = Math.ceil(px(bottom)) - top;
    part.getContext("2d").drawImage(canvas, -left, -top);
    ctx.clearRect(-100, -100, 200, 200);
    const [u, v] = tile ? [0, 0] : project(name === "left" ? -63.8 : 68.4, name === "floor" ? 34 : 3, 5.15);
    part.style.cssText =
      `left:${left * scale}px;top:${top * scale}px;width:${part.width * scale}px;height:${part.height * scale}px;transform-origin:${(px(u) - left) * scale}px ${(px(v) - top) * scale}px`;
    (tile ? inserts : name === "front" ? sliding : stack).append(part);
    parts.set(name, part);
  }
  paint({ ...restingDrawer, ...closePose(0), capture });
  stack.append(sliding);
  stack.setAttribute("aria-hidden", "true");
  // Clip inserts to the same diagonal lip as the live canvas.
  const [x, y] = project(-70, 1, -64);
  const toPx = n => half + n * unit + "px";
  const left = toPx(x - 35), right = toPx(x + 175 * ca);
  inserts.style.clipPath = `polygon(${left} 0,${left} ${toPx(y + 2 - 35 * sasp)},${right} ${toPx(y + 2 + 175 * sasp)},${right} 0)`;
  const options = {
    timeline: range.timeline, rangeStart: range.start + "px",
    rangeEnd: range.start + range.closeDistance + "px", fill: "both",
  };
  const floorFrames = new Array(41), sideFrames = new Array(41), slideFrames = new Array(41), times = new Float64Array(41);
  for (let i = 0; i < 41; i++) {
    const { time, open } = closePose(i / 40);
    times[i] = time;
    floorFrames[i] = { transform: depthScale(false, open) };
    sideFrames[i] = { transform: depthScale(true, open) };
    const dz = 68 * (1 - open);
    slideFrames[i] = { transform: `translate3d(${dz * sa * unit}px,${-dz * casp * unit}px,0)` };
  }
  parts.get("floor").animate(floorFrames, options);
  parts.get("rails").animate(floorFrames, options);
  parts.get("left").animate(sideFrames, options);
  parts.get("right").animate(sideFrames, options);
  sliding.animate(slideFrames, options);
  for (const idx of TILE_ORDER) {
    const tileFrames = new Array(41);
    for (let f = 0; f < 41; f++) {
      const tp = tilePoseInto(_tp, idx, times[f], -68, ca, sa, cp, sasp, casp);
      tileFrames[f] = {
        transform: `translate3d(${tp.u * unit}px,${tp.v * unit}px,0) rotate(${tp.tilt}rad) scale(${tp.side / 40})`,
        opacity: Number(tp.lift > .001),
      };
    }
    parts.get(idx).animate(tileFrames, options);
  }
  canvas.after(stack);
  return stack;
}

// Match the button positions to the resting geometry without DOMMatrix overhead.
export function projectTargets(width, place, time, open) {
  const unit = width * restingDrawer.size / 840, half = width / 2, z = -68 * open;
  for (const i of TILE_ORDER) {
    const tp = tilePoseInto(_tp, i, time, z, ca, sa, cp, sasp, casp);
    if (tp.lift <= .6) continue;
    const k = tp.side / 40;
    place(i + 1, half + (tp.u + 19 * k * Math.sin(tp.tilt)) * unit - 22, half + (tp.v - 19 * k * Math.cos(tp.tilt)) * unit - 22,
      tp.tilt, Math.max(1, tp.side * unit / 44), Math.max(1, 38 * k * unit / 44));
  }
  const hz = z - 5;
  place(3, half + hz * sa * unit - 22, half + (19.35 * cp - hz * casp) * unit - 22,
    handleAngle, Math.max(1, handleScaleX * unit), Math.max(1, 17 * cp * unit / 44));
}
