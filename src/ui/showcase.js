import { initLogo, initPlayer } from "./minimal.js";
import { initStory } from "./story.js";

function initCarousel(pauseSamples, error) {
  const carousel = document.querySelector(".examples");
  const tabs = [...carousel.querySelectorAll('[role="tab"]')];
  const slides = tabs.map(tab => document.getElementById(tab.getAttribute("aria-controls")));
  let index = 0;
  function select(next, focus = false, automatic = false) {
    if (index === next) return;
    if (!automatic) pauseSamples();
    error.textContent = "";
    error.classList.add("sr");
    const moveFocus = focus || (!automatic && carousel.contains(document.activeElement));
    slides[index].hidden = true;
    tabs[index].setAttribute("aria-selected", "false");
    tabs[index].tabIndex = -1;
    index = next;
    slides[index].hidden = false;
    tabs[index].setAttribute("aria-selected", "true");
    tabs[index].tabIndex = 0;
    if (moveFocus) tabs[index].focus({ preventScroll: true });
  }
  // The progress animation is the clock. Pausing it preserves the time left.
  const toggle = carousel.querySelector(".demo-timer");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  function setAuto(enabled) {
    carousel.toggleAttribute("data-auto", enabled);
    toggle.setAttribute("aria-label", enabled ? "Pause automatic rotation" : "Start automatic rotation");
  }
  setAuto(!motion.matches);
  toggle.hidden = false;
  toggle.onclick = () => setAuto(!carousel.hasAttribute("data-auto"));
  motion.addEventListener("change", () => { if (motion.matches) setAuto(false); });
  let inView = false;
  function updateVisibility() {
    carousel.toggleAttribute("data-visible", inView && !document.hidden);
  }
  new IntersectionObserver(([entry]) => {
    inView = entry.intersectionRatio >= .5;
    updateVisibility();
  }, { threshold: .5 }).observe(carousel);
  document.addEventListener("visibilitychange", updateVisibility);
  carousel.addEventListener("animationend", event => {
    if (event.animationName === "demoTimer" && event.target === tabs[index])
      select((index + 1) % slides.length, false, true);
  });
  tabs.forEach((tab, i) => tab.onclick = () => select(i, true));
  carousel.addEventListener("keydown", event => {
    if (event.target.matches("input") || event.altKey || event.ctrlKey || event.metaKey) return;
    let next;
    if (event.key === "ArrowRight") next = (index + 1) % slides.length;
    else if (event.key === "ArrowLeft") next = (index + slides.length - 1) % slides.length;
    else if (event.key === "Home" && tabs.includes(event.target)) next = 0;
    else if (event.key === "End" && tabs.includes(event.target)) next = slides.length - 1;
    else return;
    event.preventDefault();
    select(next, true);
  });
  // Keep the photo slider's horizontal drag and native vertical scrolling.
  let start;
  carousel.addEventListener("touchstart", event => {
    start = event.touches.length === 1 && !event.target.closest(".wipe") ? event.touches[0] : null;
  }, { passive: true });
  carousel.addEventListener("touchend", event => {
    if (!start) return;
    const dx = event.changedTouches[0].clientX - start.clientX;
    const dy = event.changedTouches[0].clientY - start.clientY;
    start = null;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (event.cancelable) event.preventDefault();
    select((index + (dx < 0 ? 1 : -1) + slides.length) % slides.length);
  });
}

export function initShowcase() {
  let settle;
  function startTour() {
    if (settle) return;
    initPlayer();
    settle = initLogo(initStory);
  }
  if (!document.documentElement.hasAttribute("data-catalog")) startTour();
  const film = document.querySelector("#film");
  const video = film.querySelector("video");
  const audio = document.querySelectorAll("audio");
  document.addEventListener("play", e => {
    settle?.();
    for (const clip of audio) if (clip !== e.target) clip.pause();
  }, true);
  const error = document.querySelector("#playbackError");

  function pauseSamples() {
    for (const clip of audio) clip.pause();
  }
  initCarousel(pauseSamples, error);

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
      error.textContent = "Couldn’t play this sample. Try again or open the tool.";
    }
    clip.addEventListener("error", reportError);
    for (const event of ["playing", "timeupdate", "pause"]) clip.addEventListener(event, sync);
    button.addEventListener("click", () => {
      error.textContent = "";
      error.classList.add("sr");
      const start = clip.paused;
      settle?.();
      pauseSamples();
      if (clip.error) clip.load();
      if (start) clip.play().catch(e => {
        if (e.name !== "AbortError") reportError();
      });
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      pauseSamples();
      video.pause();
    }
  });

  const slider = document.querySelector(".wipe input");
  slider.addEventListener("input", () => {
    slider.parentElement.style.setProperty("--split", slider.value + "%");
    slider.setAttribute("aria-valuetext", slider.value + "% original");
  });
  document.querySelector("#watch").addEventListener("click", () => {
    settle?.();
    pauseSamples();
    film.showModal();
    video.play().catch(() => {}); // Native controls remain available.
  });
  film.addEventListener("close", () => {
    video.pause();
    video.currentTime = 0;
  });
  film.addEventListener("click", event => {
    if (event.target === film) film.close();
  });

  function stopDemo() {
    settle?.();
    pauseSamples();
    if (film.open) film.close();
  }
  return { startTour, stopDemo };
}
