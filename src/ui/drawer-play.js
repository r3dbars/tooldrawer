import { createDrawer } from "./intro-drawer.js";

const clamp = value => Math.max(0, Math.min(1, value));

export function initDrawerPlay(artwork, reduced) {
  const canvas = artwork.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const paint = createDrawer(ctx, 1100);
  canvas.style.removeProperty("width");

  const controls = [...artwork.querySelectorAll("button")];
  const effects = controls.map(() => ({ hover: false, focus: false, level: 0, start: null, pulse: 0, lift: 0 }));
  let closing = -1, frame = 0, last = 0;
  const visible = new Set();

  // Project native buttons through the same camera as their painted faces.
  // Move the targets only on scroll, so a hover lift cannot cancel itself.
  function target(index, x, y, w, h) {
    const matrix = ctx.getTransform();
    const point = matrix.transformPoint({ x, y });
    const percent = value => 100 * value / canvas.width + "%";
    const button = controls[index];
    visible.add(button);
    button.style.left = percent(point.x);
    button.style.top = percent(point.y);
    button.style.width = percent(w * Math.hypot(matrix.a, matrix.b));
    button.style.height = percent(h * Math.hypot(matrix.c, matrix.d));
    button.style.setProperty("--tilt", Math.atan2(matrix.b, matrix.a) + "rad");
  }

  function draw(positionTargets) {
    // Scrub through the closing beats of the opening animation.
    const time = 1334 + closing * (2150 - 1334);
    const slide = clamp((time - 1690) / 460);
    const handle = effects[3];
    const nudge = Math.sin(handle.pulse * Math.PI) ** 2;
    const open = 1 - slide * slide * (3 - 2 * slide);
    const travel = positionTargets ? open : open + .026 * handle.level + .075 * nudge * (1 - 2 * open);
    paint({
      size: 4.33, open: travel,
      stem: 0, compact: 0, time, waveTime: 1180, angle: 1, flat: 0, effects,
      target: positionTargets ? target : null,
    });
  }

  function animate(now) {
    frame = 0;
    const step = Math.min(1, (now - last) / 110);
    last = now;
    let playing = false;
    for (const effect of effects) {
      const level = Number(!reduced.matches && (effect.hover || effect.focus));
      effect.level += Math.sign(level - effect.level) * Math.min(step, Math.abs(level - effect.level));
      const progress = effect.start === null || reduced.matches ? 1 : clamp((now - effect.start) / 580);
      if (progress === 1) effect.start = null;
      effect.pulse = progress === 1 ? 0 : progress;
      const hop = Math.sin(Math.PI * Math.min(1, progress * 1.6)) ** 2;
      effect.lift = 2.2 * effect.level + 4.5 * hop;
      playing ||= effect.level !== level || effect.start !== null;
    }
    draw(false);
    if (playing) frame = requestAnimationFrame(animate);
  }

  function wake() {
    if (frame || reduced.matches) return;
    last = performance.now();
    frame = requestAnimationFrame(animate);
  }

  controls.forEach((button, i) => {
    const effect = effects[i];
    button.onpointerenter = event => {
      if (event.pointerType === "touch") return;
      effect.hover = true;
      wake();
    };
    button.onpointerleave = () => { effect.hover = false; wake(); };
    button.onfocus = () => { effect.focus = button.matches(":focus-visible"); wake(); };
    button.onblur = () => { effect.focus = false; wake(); };
    button.onclick = () => {
      if (reduced.matches) {
        button.animate([{ background: "#ffffff66" }, { background: "transparent" }], 200);
        return;
      }
      effect.start = performance.now();
      wake();
    };
  });

  function scroll(progress) {
    if (progress === closing) return;
    closing = progress;
    cancelAnimationFrame(frame);
    frame = 0;
    for (const effect of effects) {
      effect.start = null;
      effect.level = effect.lift = effect.pulse = 0;
    }
    visible.clear();
    draw(true);
    for (const button of controls) button.hidden = !visible.has(button);
  }
  reduced.addEventListener("change", () => {
    closing = -1;
    scroll(0);
  });
  scroll(0);
  canvas.dataset.painted = "";
  return scroll;
}
