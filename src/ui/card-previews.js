import { control, reportError } from "./metrics.js";

// The tool ID comes from the card's developer-set data-app; metrics drops anything else.
const cardTool = node => node?.closest?.(".app-card")?.dataset.app;

// The link opens the tool. A preview plays only the bundled example, on demand.
export function initPreviews(group, stopDemo, toast) {
  let active, activeFrame;
  function stop() {
    if (!active) return;
    const { button, audio, label } = active;
    active = null;
    audio.pause();
    button.parentElement.removeAttribute("data-next");
    cancelAnimationFrame(activeFrame);
    button.removeAttribute("data-playing");
    button.style.removeProperty("--played");
    button.setAttribute("aria-label", label);
  }

  function play(button) {
    const previous = active?.button;
    stop();
    control("library.preview_play", { tool: cardTool(button), on: previous !== button });
    if (previous === button) return;
    stopDemo();
    const audio = new Audio(button.dataset.clip);
    const label = button.getAttribute("aria-label");
    active = { audio, label, button };
    button.dataset.playing = "";
    button.setAttribute("aria-label", label.replace(/^Play /, "Stop "));
    const fail = err => {
      if (audio !== active?.audio) return;
      // A media error event has no error object; report the element's MediaError.
      reportError("playback", err instanceof Error ? err : audio.error || err, { tool: cardTool(button), err_site: "card_preview" });
      stop();
      toast("Couldn’t play this example. Try again.");
    };
    audio.onended = () => { if (audio === active?.audio) stop(); };
    audio.onerror = fail;
    // Match the first sentence boundary in the bundled Heart sample (24 kHz).
    const secondLine = button.closest("[data-app=voice]") ? 69000 / 24000 : 3;
    const paint = () => {
      if (audio !== active?.audio) return;
      if (audio.duration) {
        button.style.setProperty("--played", 100 * audio.currentTime / audio.duration + "%");
        button.parentElement.toggleAttribute("data-next", audio.currentTime >= secondLine);
      }
      activeFrame = requestAnimationFrame(paint);
    };
    audio.onplaying = () => {
      if (active?.audio !== audio) return;
      cancelAnimationFrame(activeFrame);
      paint();
    };
    audio.play().catch(fail);
  }

  function updateSplit(target) {
    target.parentElement.style.setProperty("--amount", target.value);
    target.setAttribute("aria-valuetext", target.value + "% original");
  }
  // One comparison drag = one event, sent when the gesture ends.
  let drag;
  group.addEventListener("input", ({ target }) => {
    if (target.type !== "range") return;
    target.dataset.manual = "";
    updateSplit(target);
    if (!drag || drag.target !== target) drag = { target, start: performance.now() };
  });
  group.addEventListener("change", ({ target }) => {
    if (target.type !== "range" || !drag || drag.target !== target) return;
    control("library.preview_compare", { tool: cardTool(target), drag: true, drag_ms: performance.now() - drag.start });
    drag = null;
  });
  document.addEventListener("click", ({ target }) => {
    const clip = target.closest("[data-clip]");
    if (clip && group.contains(clip)) return play(clip);
    if (target.closest("a, [data-open-add], [data-how], #story")) stop();
  });
  window.addEventListener("pagehide", stop);
  document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); });
  const zoom = group.querySelector(".zoom");
  zoom?.addEventListener("click", () => {
    const panel = zoom.parentElement;
    panel.querySelector("input").dataset.manual = "";
    const enlarged = panel.toggleAttribute("data-zoom");
    control("library.preview_zoom", { tool: cardTool(zoom), on: enlarged });
    zoom.querySelector("b").textContent = enlarged ? "Full photo" : "Close-up";
  });
  // Demonstrate the split once on entry. Never interfere with a manual comparison.
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  if ("IntersectionObserver" in window) {
    const enter = new IntersectionObserver(entries => {
      for (const { target, intersectionRatio } of entries) {
        if (intersectionRatio < .42) continue;
        enter.unobserve(target);
        if (reduced.matches) continue;
        const start = performance.now();
        function sweep(now) {
          if (target.hasAttribute("data-manual")) return;
          const t = reduced.matches || !target.getClientRects().length ? 1 : Math.min(1, (now - start) / 1700);
          target.value = Math.round(50 - 31 * Math.sin(2 * Math.PI * t) * Math.sin(Math.PI * t));
          updateSplit(target);
          if (t < 1) requestAnimationFrame(sweep);
        }
        requestAnimationFrame(sweep);
      }
    }, { threshold: .42 });
    for (const input of group.querySelectorAll(".comparison input")) {
      const manual = () => { input.dataset.manual = ""; enter.unobserve(input); };
      input.addEventListener("pointerdown", manual, { once: true });
      input.addEventListener("focus", manual, { once: true });
      enter.observe(input);
    }
  }
  // Keep the app link usable if a browser cannot load the sample photos.
  for (const image of group.querySelectorAll(".comparison img")) {
    const unavailable = () => {
      const card = image.closest(".app-card");
      reportError("network", new Error("Preview image failed to load"), { tool: cardTool(image), err_site: "preview_image" });
      card.querySelector(".card-preview").hidden = true;
      card.classList.remove("feature");
    };
    if (image.complete && !image.naturalWidth) unavailable();
    else image.addEventListener("error", unavailable);
  }
  group.dataset.previews = "";
  return stop;
}
