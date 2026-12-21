import { control, metric, reportError } from "./metrics.js";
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
    try { localStorage.setItem("td-intro-seen", "1"); } catch (err) { reportError("storage", err, { err_site: "intro_seen" }); }
  }

  let completed = false;
  function complete() {
    remember();
    if (!completed) metric("action_taken", "tour_complete");
    completed = true;
  }
  function startTour(target = stage) {
    completed = false;
    metric("action_taken", demo ? "tour_replay" : "tour_start");
    root.dataset.arrival = "tour";
    window.scrollTo({ top: 0, behavior: "instant" });
    if (!demo) demo = initStory(complete);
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

  // Leaving the tour opens the compact homepage unless ?classic=1 asks to
  // stay on this page. Other query parameters carry over.
  function leave(hash) {
    const url = new URL(location.href);
    if (url.searchParams.get("classic") === "1") return false;
    remember();
    settle?.();
    demo?.stop();
    // The inline bootstrap already dropped tour=1 from the address. Put it back
    // so that replacing it with the homepage URL loads a new document instead
    // of only changing the hash.
    url.searchParams.set("tour", "1");
    url.hash = "";
    history.replaceState(null, "", url);
    url.searchParams.delete("tour");
    url.hash = hash;
    location.replace(url);
    return true;
  }

  function finishTour(focus = true, hash = "drawer") {
    if (leave(hash)) return true;
    remember();
    home();
    if (focus) {
      if (location.hash) history.replaceState(null, "", location.pathname + location.search);
      welcomeHeading.focus({ preventScroll: true });
    }
    return false;
  }
  for (const link of document.querySelectorAll('.skip, .home-mark, #story a[href="#drawer"]')) {
    // The home mark is recorded once by its own listener below.
    const label = link.matches(".skip") ? "extras.tour_skip" : link.matches(".home-mark") ? "" : "extras.tour_to_drawer";
    link.onclick = event => {
      if (label) control(label);
      if (!root.dataset.arrival || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      finishTour(true, link.matches(".home-mark") ? "" : "drawer");
    };
  }
  document.addEventListener("keydown", event => {
    if (!root.dataset.arrival || event.defaultPrevented || event.target.matches("input,select")) return;
    if (event.key === "Escape" && !document.querySelector("dialog[open], #addModal.is-open")) {
      control("extras.tour_escape");
      finishTour();
    }
  });

  function followLink() {
    settle?.();
    const target = document.getElementById(location.hash.slice(1));
    if (target?.closest("#story") && target.tagName !== "DIALOG") {
      startTour(target);
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
    } else if (root.dataset.arrival) {
      if (target?.matches("#drawer, #faq") && leave(target.id)) return;
      home();
      if (target?.matches("#drawer, #faq")) target.scrollIntoView({ behavior: "instant" });
    }
  }
  document.querySelector(".home-mark").addEventListener("click", event => {
    control("extras.home_mark");
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    window.scrollTo({ top: 0 });
  });
  // The same Tour link also appears when the visitor scrolls into the catalog.
  document.querySelector(".tour").onclick = event => {
    control("extras.tour_link");
    if (location.hash !== "#story" || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    followLink();
  };
  window.addEventListener("hashchange", followLink, { passive: true });
  if (root.dataset.arrival) {
    metric("action_taken", "tour_start");
    // Assemble the hidden tour up front. A swipe can then uncover it without
    // constructing a chat thread or resetting the native scroll position.
    demo = initStory(complete);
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
