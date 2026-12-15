import { createDrawer } from "./intro-drawer.js";
import { closePose, drawerLayers, projectTargets, restingDrawer } from "./drawer-layers.js";

const clamp = value => Math.max(0, Math.min(1, value));

export function initDrawerPlay(artwork, reduced, schedule) {
  const canvas = artwork.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx?.roundRect) return;

  const artBox = canvas.parentElement;
  const controls = [...artwork.querySelectorAll("button")];
  const canHover = matchMedia("(any-hover: hover)");
  const effects = controls.map(() => ({ hover: false, focus: false, level: 0, start: null, pulse: 0, lift: 0 }));
  const drawState = { ...restingDrawer, open: 1, time: 1440, effects, target: null };
  const lastPose = new Float64Array(controls.length * 5).fill(NaN);
  let paint, width, pxScale = 0, last = 0, playing = false, lastTime;
  let layout, layers, range;
  let isLayered = artBox.hasAttribute("data-layered");
  let visibleMask = 0;
  let lastVisibleMask = 0;
  for (let i = 0; i < controls.length; i++) if (!controls[i].hidden) lastVisibleMask |= 1 << i;

  function placeControl(i, tx, ty, a, sx, sy) {
    visibleMask |= 1 << i;
    const b = i * 5;
    if (lastPose[b] === tx && lastPose[b + 1] === ty && lastPose[b + 2] === a && lastPose[b + 3] === sx && lastPose[b + 4] === sy) return;
    lastPose[b] = tx; lastPose[b + 1] = ty; lastPose[b + 2] = a; lastPose[b + 3] = sx; lastPose[b + 4] = sy;
    controls[i].style.transform = `translate3d(${tx}px,${ty}px,0) rotate(${a}rad) scale(${sx},${sy})`;
  }

  // The transparent buttons share the camera with the art. Translate their
  // 44px hit areas without laying out four new boxes on every scroll tick.
  function target(index, x, y, w, h) {
    const matrix = ctx.getTransform();
    const point = matrix.transformPoint({ x, y });
    const scaleX = Math.max(1, w * Math.hypot(matrix.a, matrix.b) * pxScale / 44);
    const scaleY = Math.max(1, h * Math.hypot(matrix.c, matrix.d) * pxScale / 44);
    const angle = Math.atan2(matrix.b, matrix.a);
    placeControl(index, point.x * pxScale - 22, point.y * pxScale - 22, angle, scaleX, scaleY);
  }

  function wake() {
    if (reduced.matches || playing) return;
    playing = true;
    last = performance.now();
    schedule();
  }

  reduced.addEventListener("change", () => {
    // The current frame may be resting on a hover, with no more ticks due.
    // Never leave that hover or half a tap frozen on the canvas.
    lastTime = undefined;
    for (const effect of effects) {
      effect.start = null;
      effect.level = 0;
    }
    schedule();
  });

  controls.forEach((button, i) => {
    const effect = effects[i];
    button.onpointerenter = event => {
      // A touch browser can send a compatibility mouse event when the last
      // tapped tile moves under the same point again during a return swipe.
      if (event.pointerType === "touch" || !canHover.matches) return;
      effect.hover = true;
      wake();
    };
    button.onpointerleave = () => {
      if (!effect.hover) return;
      effect.hover = false;
      wake();
    };
    button.onfocus = () => {
      effect.focus = button.matches(":focus-visible");
      if (effect.focus) wake();
    };
    button.onblur = () => {
      if (!effect.focus) return;
      effect.focus = false;
      wake();
    };
    button.onclick = () => {
      if (reduced.matches) {
        button.animate([{ background: "#ffffff66" }, { background: "transparent" }], 200);
        return;
      }
      effect.start = performance.now();
      wake();
    };
  });

  // Reserve the CSS box up front. On the tour the artwork starts well below
  // the fold, so wait to allocate a surface until the user approaches it.
  let closing = 0;
  const resize = new ResizeObserver(([entry]) => {
    const side = entry.contentRect.width;
    if (!side || width === side) return;
    width = side;
    paint = createDrawer(ctx, width, { fit: true });
    pxScale = width / canvas.width;
    lastPose.fill(NaN);
    range = undefined;
    lastTime = undefined;
    draw(closing, performance.now(), layout);
    canvas.dataset.painted = "";
  });
  artwork.closest(".welcome").dataset.drawer = "";
  if (document.documentElement.dataset.arrival && "IntersectionObserver" in window) {
    const near = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      near.disconnect();
      resize.observe(canvas);
    }, { rootMargin: "900px 0px" });
    near.observe(canvas);
  } else resize.observe(canvas);

  // Scroll, focus, taps and hover share one animation frame. The first tile
  // starts descending at 1440. Before then every pixel is identical.
  function draw(progress, now, next = layout) {
    closing = progress;
    layout = next;
    if (!paint) return;
    const native = layout?.timeline ? layout : null;
    if (native?.start !== range?.start || native?.closeDistance !== range?.closeDistance || range === undefined) {
      if (layers) {
        for (const animation of layers.getAnimations({ subtree: true })) animation.cancel();
        layers.remove();
      }
      layers = null;
      range = native;
      if (native) {
        try {
          layers = drawerLayers(ctx, width, paint, native);
        } catch {
          // Some webviews expose a timeline but reject it on canvas layers.
          paint = createDrawer(ctx, width, { fit: true });
          pxScale = width / canvas.width;
        }
      }
      lastTime = undefined;
    }
    const { time, open } = closePose(closing);
    const moved = time !== lastTime;
    if (!moved && !playing) return;
    lastTime = time;
    const step = clamp((now - last) / 110);
    last = now;
    playing = false;
    if (moved) visibleMask = 0;
    const isReduced = reduced.matches;
    let hasEffect = false;
    for (let i = 0; i < effects.length; i++) {
      const effect = effects[i];
      const level = Number(!isReduced && (effect.hover || effect.focus));
      effect.level += Math.sign(level - effect.level) * Math.min(step, Math.abs(level - effect.level));
      const pulse = effect.start === null || isReduced ? 1 : clamp((now - effect.start) / 580);
      if (pulse === 1) effect.start = null;
      effect.pulse = pulse === 1 ? 0 : pulse;
      const hop = Math.sin(Math.PI * Math.min(1, pulse * 1.6)) ** 2;
      effect.lift = 2.2 * effect.level + 4.5 * hop;
      if (effect.level !== level || effect.start !== null) playing = true;
      if (effect.level || effect.start !== null) hasEffect = true;
    }

    // Use the original live illustration for hover, focus and tap feedback.
    // During ordinary scrolling only the browser's layer transforms change.
    const layered = Boolean(layers && !hasEffect);
    if (layered !== isLayered) {
      isLayered = layered;
      artBox.toggleAttribute("data-layered", layered);
    }
    if (layered) {
      if (moved) projectTargets(width, placeControl, time, open);
    } else {
      const handle = effects[3];
      const nudge = Math.sin(handle.pulse * Math.PI) ** 2;
      drawState.open = open + .026 * handle.level + .075 * nudge * (1 - 2 * open);
      drawState.time = time;
      drawState.target = moved ? target : null;
      paint(drawState);
    }
    if (moved && visibleMask !== lastVisibleMask) {
      const diff = visibleMask ^ lastVisibleMask;
      lastVisibleMask = visibleMask;
      for (let i = 0; i < controls.length; i++) {
        if (diff & (1 << i)) controls[i].hidden = !(visibleMask & (1 << i));
      }
    }
    if (playing) schedule();
  }
  return draw;
}
