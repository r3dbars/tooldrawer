import { initLogo } from "./minimal.js";
import { initStory } from "./story.js";
import { cue, setupSound } from "./sfx.js";

export function initShowcase() {
  const root = document.documentElement;
  const stage = document.getElementById("story");
  const scenes = [...stage.querySelectorAll(".scenes > section")];
  const forward = stage.querySelector(".forward");
  const finish = stage.querySelector(".finish");
  const explore = stage.querySelector(".explore");
  const skip = document.querySelector(".skip");
  const labels = ["Welcome", "Voice", "Cutout", "Spreadsheet", "Connect"];
  const actions = ["Start the demo", "Try a photo", "Try receipts", "Finish tour"];
  const dots = labels.map((name, i) => {
    const dot = document.createElement("button");
    dot.setAttribute("aria-label", `${i + 1} of ${scenes.length}, ${name}`);
    dot.onclick = () => show(i, true);
    stage.querySelector(".steps-tour").append(dot);
    return dot;
  });
  let demo, settle, current;
  setupSound();

  function remember() {
    try { localStorage.setItem("td-intro-seen", "1"); } catch {}
  }

  function show(index, focus = false) {
    demo.pause();
    current = index;
    scenes.forEach((scene, i) => {
      scene.hidden = i !== index;
      if (i === index) dots[i].setAttribute("aria-current", "step");
      else dots[i].removeAttribute("aria-current");
    });
    if (scenes[index].id === "lemon") demo.prepareLemon();
    const last = index === scenes.length - 1;
    forward.hidden = last;
    if (!last) forward.querySelector("span").textContent = actions[index];
    finish.hidden = explore.hidden = !last;
    skip.textContent = last ? "Home" : "Skip tour";
    if (last) remember();
    window.scrollTo({ top: 0, behavior: "instant" });
    if (focus) {
      cue("tick");
      const heading = scenes[index].querySelector("h1,h2");
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }
  forward.onclick = () => show(current + 1, true);

  function startTour(index = 0, focus = false) {
    if (!demo) demo = initStory(stage);
    else demo.reset();
    root.dataset.arrival = "tour";
    show(index, focus);
  }

  function stopDemo() {
    settle?.();
    demo?.pause();
  }

  function home() {
    stopDemo();
    delete root.dataset.arrival;
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function finishTour(focus = true) {
    remember();
    home();
    if (focus) {
      if (location.hash) history.replaceState(null, "", location.pathname + location.search);
      document.querySelector(".browse h1").focus({ preventScroll: true });
    }
  }
  for (const link of [skip, explore, document.querySelector(".home-mark")]) {
    link.onclick = event => {
      if (!root.dataset.arrival || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      finishTour();
    };
  }
  document.addEventListener("keydown", event => {
    if (!root.dataset.arrival || event.defaultPrevented || event.target.matches("input,select")) return;
    if (event.key === "Escape") finishTour();
  });

  // Older shared links land on their corresponding demo, bypassing the logo.
  function followLink() {
    settle?.();
    const target = location.hash === "#again" ? "#voice" : location.hash;
    const index = scenes.findIndex(scene => target === "#" + (scene.id || "story"));
    if (index >= 0) startTour(index, true);
    else if (root.dataset.arrival) home();
  }
  window.addEventListener("hashchange", followLink);
  if (root.dataset.arrival) settle = initLogo(() => startTour());
  else if (location.hash) followLink();
  clearTimeout(window.tdIntroTimeout);
  return { finishTour, stopDemo };
}
