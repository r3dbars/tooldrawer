import { initLogo, initPlayer } from "./minimal.js";
import { initStory } from "./story.js";

export function initShowcase() {
  initPlayer();
  const settle = initLogo(initStory);
  const audio = document.querySelectorAll("audio");
  document.addEventListener("play", e => {
    settle();
    for (const clip of audio) if (clip !== e.target) clip.pause();
  }, true);
  const error = document.querySelector("#playbackError");

  function pauseSamples() {
    for (const clip of audio) clip.pause();
  }

  for (const clip of document.querySelectorAll(".sample audio")) {
    const button = clip.previousElementSibling;
    const name = button.querySelector(".track").textContent.trim();
    function sync() {
      button.classList.toggle("playing", !clip.paused);
      button.setAttribute("aria-label", (clip.paused ? "Play " : "Pause ") + name);
      button.style.setProperty("--progress", (clip.currentTime / clip.duration || 0) * 100 + "%");
    }
    function reportError() {
      clip.pause();
      sync();
      error.classList.remove("sr");
      error.textContent = "Couldn’t play this sample. Try again or open the tool below it.";
    }
    clip.addEventListener("error", reportError);
    for (const event of ["playing", "timeupdate", "pause"]) clip.addEventListener(event, sync);
    button.addEventListener("click", () => {
      error.textContent = "";
      error.classList.add("sr");
      const start = clip.paused;
      settle();
      pauseSamples();
      if (clip.error) clip.load();
      if (start) clip.play().catch(e => {
        if (e.name !== "AbortError") reportError();
      });
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pauseSamples();
  });

  const slider = document.querySelector(".wipe input");
  slider.addEventListener("input", () => {
    slider.parentElement.style.setProperty("--split", slider.value + "%");
    slider.setAttribute("aria-valuetext", slider.value + "% original");
  });

  return function stopDemo() {
    settle();
    pauseSamples();
  };
}
