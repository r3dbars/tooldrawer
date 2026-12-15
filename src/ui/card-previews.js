// The link opens the tool. A preview plays only the bundled example, on demand.
export function initPreviews(group, stopDemo, toast) {
  let active;
  function stop() {
    if (!active) return;
    const { button, audio, label } = active;
    active = null;
    audio.pause();
    button.removeAttribute("data-playing");
    button.style.removeProperty("--played");
    button.setAttribute("aria-label", label);
  }

  function play(button) {
    const previous = active?.button;
    stop();
    if (previous === button) return;
    stopDemo();
    const audio = new Audio(button.dataset.clip);
    const label = button.getAttribute("aria-label");
    active = { audio, label, button };
    button.dataset.playing = "";
    button.setAttribute("aria-label", label.replace(/^Play /, "Stop "));
    const fail = () => {
      if (audio !== active?.audio) return;
      stop();
      toast("Couldn’t play this example. Try again.");
    };
    audio.onended = () => { if (audio === active?.audio) stop(); };
    audio.onerror = fail;
    audio.ontimeupdate = () => {
      if (audio === active?.audio && audio.duration)
        button.style.setProperty("--played", 100 * audio.currentTime / audio.duration + "%");
    };
    audio.play().catch(fail);
  }

  group.addEventListener("input", ({ target }) => {
    if (target.type !== "range") return;
    target.parentElement.style.setProperty("--amount", target.value);
    target.setAttribute("aria-valuetext", target.value + "% original");
  });
  document.addEventListener("click", ({ target }) => {
    const clip = target.closest("[data-clip]");
    if (clip && group.contains(clip)) return play(clip);
    const toggle = target.closest(".preview-toggle");
    if (toggle) toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
    if (toggle || target.closest("a, [data-open-add], [data-how], #story")) stop();
  });
  window.addEventListener("pagehide", stop);
  document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); });
  matchMedia("(max-width:700px)").addEventListener("change", stop);
  // Keep the app link usable if a browser cannot load the sample photos.
  for (const image of group.querySelectorAll(".comparison img")) {
    const unavailable = () => {
      const card = image.closest(".app-card");
      card.querySelector(".card-preview").hidden = true;
      card.querySelector(".preview-toggle").hidden = true;
    };
    if (image.complete && !image.naturalWidth) unavailable();
    else image.addEventListener("error", unavailable);
  }
  group.dataset.previews = "";
  return stop;
}
