// The opening. A scene plays over the page once per visit, the header's own T
// flies home, the rest of the name is written out from it, then the page
// arrives. The flying T is the real header element moved with a transform, so
// the landing cannot miss. A scene defined before this block supplies
//   scene.duration (ms) and scene.frame(ctx, t, view) -> {
//     t: null (the scene draws the T itself) | "home" | {x, y, h} (CSS px box),
//     letters: 0..1, page: 0..1 }
{
  const root = document.documentElement;
  const button = document.querySelector("button.brand");
  const name = button.querySelector(".atelier-name");
  const initial = name.firstElementChild;
  const rest = name.lastElementChild;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const SEEN = "td:opening";
  let canvas, ctx, ratio, start, home, raf, skippedAt = -Infinity;

  function measure() {
    initial.style.transform = "";
    const r = initial.getBoundingClientRect();
    home = { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  function size() {
    ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(innerWidth * ratio);
    canvas.height = Math.round(innerHeight * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    measure();
  }

  // Apply one frame of the header: where the T is, how much of the name shows.
  function header(state) {
    const t = state.t;
    initial.style.visibility = t === null ? "hidden" : "visible";
    if (t && t !== "home") {
      const s = t.h / home.h;
      initial.style.transformOrigin = "0 0";
      initial.style.transform = `translate(${t.x - home.x}px,${t.y - home.y}px) scale(${s})`;
    } else initial.style.transform = "";
    const p = Math.max(0, Math.min(1, state.letters));
    rest.style.clipPath = p >= 1 ? "none" : `inset(-20% ${(100 * (1 - p)).toFixed(2)}% -20% 0)`;
    rest.style.transform = p >= 1 ? "none" : `translateX(${(-0.18 * (1 - p)).toFixed(3)}em)`;
    if (state.page > 0 && root.dataset.opening === "play") root.dataset.opening = "done";
  }

  function render(t) {
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    header(scene.frame(ctx, Math.min(t, scene.duration), { w: innerWidth, h: innerHeight, home, ratio }));
  }

  function finish() {
    cancelAnimationFrame(raf);
    raf = 0;
    if (canvas) canvas.remove();
    canvas = ctx = null;
    scene.release();
    initial.style.cssText = "";
    rest.style.clipPath = rest.style.transform = "";
    root.dataset.opening = "done";
    removeEventListener("resize", size);
    for (const type of SKIPS) removeEventListener(type, skip, true);
  }

  // Any input during the opening ends it at once and is not swallowed.
  const SKIPS = ["pointerdown", "keydown", "wheel", "touchmove"];
  function skip(event) {
    if (event.type === "keydown" && ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
    skippedAt = performance.now();
    finish();
  }

  function play() {
    finish();
    canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    canvas.className = "td-opening";
    ctx = canvas.getContext("2d");
    if (!ctx) return;
    document.body.append(canvas);
    root.dataset.opening = "play";
    size();
    addEventListener("resize", size);
    for (const type of SKIPS) addEventListener(type, skip, { capture: true, passive: true });
    start = 0;
    const tick = now => {
      start ||= now;
      const t = now - start;
      try { render(t); }
      catch (error) {
        finish();
        throw error;
      }
      if (t < scene.duration) raf = requestAnimationFrame(tick);
      else finish();
    };
    raf = requestAnimationFrame(tick);
  }

  // Play on the first visit of a session, at the top of a fresh page load.
  const navigation = performance.getEntriesByType("navigation")[0];
  let seen = false;
  try { seen = sessionStorage.getItem(SEEN) === "1"; sessionStorage.setItem(SEEN, "1"); } catch {}
  const fresh = !seen && !location.hash && scrollY === 0 && navigation?.type !== "back_forward";

  function canvasSupported() {
    return typeof Path2D === "function" && !!Path2D.prototype.roundRect && !!document.createElement("canvas").getContext?.("2d")?.roundRect;
  }

  function syncMotion() {
    button.disabled = motion.matches || !canvasSupported();
    button.setAttribute("aria-label", button.disabled ? "ToolDrawer" : "Replay the ToolDrawer opening");
    if (button.disabled) finish();
  }
  syncMotion();
  if (fresh && !button.disabled && !document.hidden) play();
  else finish();
  button.addEventListener("click", () => {
    if (button.disabled || performance.now() - skippedAt < 500) return;
    play();
  });
  motion.addEventListener("change", syncMotion);
  addEventListener("hashchange", finish);
  addEventListener("pagehide", finish);
}
