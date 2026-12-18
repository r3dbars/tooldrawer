import { createDrawer } from "./intro-drawer.js";
import { control, reportError } from "./metrics.js";
import { closePose, drawerLayers, openingDuration, placeTargets, restingDrawer } from "./drawer-layers.js";

const clamp = value => Math.max(0, Math.min(1, value));

export function initDrawerPlay(artwork, reduced, schedule) {
  const canvas = artwork.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx?.roundRect) return;

  const controls = [...artwork.querySelectorAll("button")];
  const canHover = matchMedia("(any-hover: hover)");
  const effects = controls.map(() => ({ hover: false, focus: false, level: 0, start: null, pulse: 0, lift: 0 }));
  let paint, width, last = 0, playing = false, lastTime;
  let layout, layers, range;
  const visible = new Set();
  const root = document.documentElement;
  let opening = !root.dataset.arrival && !location.hash && !reduced.matches &&
    performance.getEntriesByType("navigation")[0]?.type !== "back_forward";
  let started;

  // The transparent buttons share the camera with the art. Translate their
  // 44px hit areas without laying out four new boxes on every scroll tick.
  function target(index, x, y, w, h) {
    const matrix = ctx.getTransform();
    const point = matrix.transformPoint({ x, y });
    const px = width / canvas.width;
    const scaleX = Math.max(1, w * Math.hypot(matrix.a, matrix.b) * px / 44);
    const scaleY = Math.max(1, h * Math.hypot(matrix.c, matrix.d) * px / 44);
    const angle = Math.atan2(matrix.b, matrix.a);
    visible.add(index);
    controls[index].style.transform =
      `translate3d(${point.x * px - 22}px,${point.y * px - 22}px,0) rotate(${angle}rad) scale(${scaleX},${scaleY})`;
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
    opening = false;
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
      control("extras.drawer_play", { index: i });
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

  // Scroll, focus, taps and hover share one animation frame.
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
        } catch (err) {
          // Some webviews expose a timeline but reject it on canvas layers.
          reportError("ui", err);
          paint = createDrawer(ctx, width, { fit: true });
        }
      }
      lastTime = undefined;
    }
    // Start with the first paint. A swipe can catch the drawer mid-rise
    // and take over at exactly the same pose, without delaying the scroll.
    let progressToPaint = closing;
    if (opening) {
      started ??= now;
      const remaining = 1 - clamp((now - started) / openingDuration);
      if (remaining <= closing || root.dataset.arrival || location.hash || document.hidden) {
        opening = false;
        lastTime = undefined;
      } else {
        progressToPaint = remaining;
        schedule();
      }
    }
    const { time, open } = closePose(progressToPaint);
    const moved = time !== lastTime;
    if (!moved && !playing) return;
    lastTime = time;
    const step = clamp((now - last) / 110);
    last = now;
    playing = false;
    if (moved) visible.clear();
    for (const effect of effects) {
      const level = Number(!reduced.matches && (effect.hover || effect.focus));
      effect.level += Math.sign(level - effect.level) * Math.min(step, Math.abs(level - effect.level));
      const pulse = effect.start === null || reduced.matches ? 1 : clamp((now - effect.start) / 580);
      if (pulse === 1) effect.start = null;
      effect.pulse = pulse === 1 ? 0 : pulse;
      const hop = Math.sin(Math.PI * Math.min(1, pulse * 1.6)) ** 2;
      effect.lift = 2.2 * effect.level + 4.5 * hop;
      playing ||= effect.level !== level || effect.start !== null;
    }

    // Use the original live illustration for hover, focus and tap feedback.
    // During ordinary scrolling only the browser's layer transforms change.
    const layered = layers && !opening && !effects.some(e => e.level || e.start !== null);
    canvas.parentElement.toggleAttribute("data-layered", !!layered);
    if (layered) {
      if (moved) placeTargets(ctx, target, time, open);
    } else {
      const handle = effects[3];
      const nudge = Math.sin(handle.pulse * Math.PI) ** 2;
      const travel = open + .026 * handle.level + .075 * nudge * (1 - 2 * open);
      paint({ ...restingDrawer, open: travel, time,
        effects, target: moved ? target : null });
    }
    if (moved) controls.forEach((button, i) => {
      const hidden = !visible.has(i);
      if (button.hidden !== hidden) button.hidden = hidden;
    });
    if (playing) schedule();
  }
  return draw;
}
