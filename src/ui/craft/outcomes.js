import { initPreviews } from "../card-previews.js";

export function installOutcomes(group) {
  if (!group) return;
  const slides = [...group.querySelectorAll("article")];
  const status = group.querySelector("[role=status]");
  const error = group.querySelector("[role=alert]");
  const stop = initPreviews(group, () => { error.textContent = ""; }, message => { error.textContent = message; });
  let current = 0;

  function move(step) {
    stop();
    error.textContent = "";
    slides[current].hidden = true;
    current = (current + step + slides.length) % slides.length;
    const slide = slides[current];
    slide.hidden = false;
    status.textContent = (current + 1) + " / " + slides.length;
    group.querySelector("h2").textContent = slide.dataset.name;
  }

  group.querySelector("[data-prev]").onclick = () => move(-1);
  group.querySelector("[data-next-slide]").onclick = () => move(1);
  group.addEventListener("keydown", event => {
    if (event.target.matches("input") || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const forward = event.key === "ArrowRight";
    group.querySelector(forward ? "[data-next-slide]" : "[data-prev]").focus({ preventScroll: true });
    move(forward ? 1 : -1);
  });

  // A drag on the photo belongs to the comparison slider.
  let start;
  group.addEventListener("touchstart", event => {
    start = event.touches.length === 1 && !event.target.closest("input,button,a") ? event.touches[0] : null;
  }, { passive: true });
  group.addEventListener("touchcancel", () => { start = null; });
  group.addEventListener("touchend", event => {
    if (!start) return;
    const end = event.changedTouches[0];
    const dx = end.clientX - start.clientX;
    if (Math.abs(dx) > Math.max(45, Math.abs(end.clientY - start.clientY) * 1.5)) move(dx < 0 ? 1 : -1);
    start = null;
  }, { passive: true });
}
