import { metric } from "./metrics.js";
import { initLogo } from "./minimal.js";
import { initStory } from "./story.js";
import { setupSound } from "./sfx.js";

export function initShowcase() {
  const root = document.documentElement;
  const stage = document.getElementById("story");
  const welcomeHeading = document.querySelector(".welcome h1");
  let demo, settle;
  setupSound();

  function remember() {
    try { localStorage.setItem("td-intro-seen", "1"); } catch {}
  }

  function startTour(target = stage) {
    metric("action_taken", demo ? "tour_replay" : "tour_start");
    root.dataset.arrival = "tour";
    window.scrollTo({ top: 0, behavior: "instant" });
    if (!demo) demo = initStory(remember);
    else demo.replay();
    if (target !== stage) {
      demo.selectExample(target);
      target.scrollIntoView({ behavior: "instant" });
    }
  }

  function stopDemo() {
    settle?.();
    demo?.pause();
  }

  function home() {
    settle?.();
    demo?.stop();
    delete root.dataset.arrival;
    delete root.dataset.atTools;
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function finishTour(focus = true) {
    remember();
    home();
    if (focus) {
      if (location.hash) history.replaceState(null, "", location.pathname + location.search);
      welcomeHeading.focus({ preventScroll: true });
    }
  }
  for (const link of document.querySelectorAll('.skip, .home-mark, #story a[href="#drawer"]')) {
    link.onclick = event => {
      if (!root.dataset.arrival || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      finishTour();
    };
  }
  document.addEventListener("keydown", event => {
    if (!root.dataset.arrival || event.defaultPrevented || event.target.matches("input,select")) return;
    if (event.key === "Escape" && !document.querySelector("dialog[open], #addModal.is-open")) finishTour();
  });

  function followLink() {
    settle?.();
    const target = document.getElementById(location.hash.slice(1));
    if (target?.closest("#story") && target.tagName !== "DIALOG") {
      startTour(target);
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
    } else if (root.dataset.arrival) {
      home();
      if (target?.matches("#drawer, #faq")) target.scrollIntoView({ behavior: "instant" });
    }
  }
  document.querySelector(".home-mark").addEventListener("click", event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    window.scrollTo({ top: 0 });
  });
  // The same Tour link also appears when the visitor scrolls into the catalog.
  document.querySelector(".tour").onclick = event => {
    if (location.hash !== "#story" || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    followLink();
  };
  window.addEventListener("hashchange", followLink, { passive: true });
  if (root.dataset.arrival) {
    // Assemble the hidden tour up front. A swipe can then uncover it without
    // constructing a chat thread or resetting the native scroll position.
    demo = initStory(remember);
    settle = initLogo(demo.start);
  } else if (location.hash) followLink();
  // A reload after the tour can restore a scroll offset longer than the whole catalog.
  // Let Back/Forward restore the visitor’s place in a list of results.
  if ((!location.hash || location.hash === "#drawer") &&
      performance.getEntriesByType("navigation")[0]?.type === "reload") {
    window.addEventListener("pageshow", () => {
      requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "instant" }));
    }, { once: true });
  }
  clearTimeout(window.tdIntroTimeout);
  return { finishTour, stopDemo };
}
