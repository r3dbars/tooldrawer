import { initialX, wordWidth } from "../brand.js";
import { createDrawer } from "./intro-drawer.js";

// The drawer becomes the first letter, then the title fades in place.
export function initLogo(startStory) {
  const root = document.documentElement;
  const word = document.querySelector(".word");
  if (root.dataset.arrival !== "splash") {
    startStory();
    return () => {};
  }

  const cover = word.closest(".hero");
  clearTimeout(window.tdIntroTimeout);
  const canvas = word.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const letters = word.querySelectorAll(".spelling path");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let raf, resume, finished = false;
  // A suspended frame or a drawing failure must never strand the cover.
  const timeout = setTimeout(settle, 8000);
  const events = new AbortController();
  const options = { signal: events.signal };
  function settle() {
    if (finished) return;
    finished = true;
    events.abort();
    clearTimeout(timeout);
    clearTimeout(resume);
    cancelAnimationFrame(raf);
    root.dataset.arrival = "tour";
    word.classList.remove("running");
    cover.style.removeProperty("background-color");
    root.style.removeProperty("--intro-controls");
    word.style.removeProperty("opacity");
    canvas.removeAttribute("style");
    canvas.width = canvas.height = 0;
    for (const el of letters) el.removeAttribute("style");
    startStory();
  }
  // Using the sound switch should not interrupt the title.
  window.addEventListener("keydown", e => {
    if (e.key === "Escape" || e.metaKey || e.ctrlKey) settle();
  }, options);
  window.addEventListener("hashchange", settle, options);
  window.addEventListener("pagehide", settle, options);
  window.addEventListener("wheel", settle, { ...options, passive:true });
  window.addEventListener("touchmove", settle, { ...options, passive:true });
  window.addEventListener("scroll", () => { if (scrollY > 0) settle(); }, { ...options, passive:true });
  document.addEventListener("focusin", event => {
    if (!event.target.closest(".nav")) settle();
  }, options);
  document.addEventListener("visibilitychange", () => { if (document.hidden) settle(); }, options);
  reduced.addEventListener("change", settle, options);
  if (!ctx?.roundRect || getComputedStyle(cover).position !== "absolute" || reduced.matches || location.hash || scrollY > 0 || document.hidden) {
    settle();
    return settle;
  }

  word.classList.add("running");
  const bounds = word.getBoundingClientRect();
  // Use the same coordinate system for both the drawer and the type.
  const unit = bounds.width / wordWidth;
  const draw = createDrawer(ctx, bounds.width);
  const ease = t => t*t*t*(10+t*(-15+t*6));
  const mix = (a,b,t) => a+(b-a)*t;
  const start = performance.now();
  const playbackRate = 0.85;
  const motionDuration = 2850;
  // Together with the still frames around the pause, the tagline stays
  // fully visible for about 1.7 seconds at this playback rate.
  const titleHold = 1200;
  let titleDrawn = false;
  function render(now) {
    const time = Math.max(0, now - start);
    // Stretch the 500 ms drawer reveal to 800 ms, then linger with all three
    // icons up. Keep the waveform moving and the closing sequence at its old pace.
    const reveal = Math.max(0, Math.min(1, (time - 90) / 800));
    const iconHold = Math.min(500, Math.max(0, time - 920));
    const elapsed = (time - reveal * 300 - iconHold) * playbackRate;
    // Hold the complete title before the transition to the first question.
    const held = Math.min(titleHold, Math.max(0, elapsed - 2150));
    const ms = (elapsed - held) * (5620 / motionDuration);
    if (ms >= 5620) return settle();
    const span = (from,to) => Math.max(0, Math.min(1, (ms-from)/(to-from)));
    const open = ease(span(150,765)) * (1-ease(span(1690,2150)));
    const stem = 1-(1-span(2170,2740))**3.6;
    const slide = ease(span(2620,3560));
    const size = mix(4.19+.14*(1-(1-span(0,300))**3)-1.54*stem, 1, slide);
    const flat = ease(span(2780,3450));
    if (!titleDrawn) {
      draw({ size, open, stem, time:ms, waveTime:time*playbackRate*(5620/motionDuration), angle:1-ease(span(2530,3470)), flat });
      titleDrawn = slide === 1;
    }

    // Turn face-on and align the top and baseline with the capital D.
    const left = mix(wordWidth/2-13-8*stem, initialX, slide);
    const top = mix((-6-7*open-39*stem)*size, -67.05, slide) - 21*Math.sin(Math.PI*slide);
    const y = (top + mix(71,82,flat)*stem*size) * unit;
    canvas.style.transform = `translate(${left*unit}px,${y}px)`;
    letters.forEach((el,i) => {
      const appear = span(3390+i*42,3850+i*42);
      const offset = (1-appear)**3;
      el.style.opacity = ease(Math.min(1,appear*1.5));
      el.style.transform = `translate(${9*offset}%,${15*offset}%)`;
    });
    word.style.setProperty("--tagline", ease(span(3520,4050)));
    if (ms > 4490) {
      word.style.opacity = 1 - ease(span(4490,5300));
      const blend = ease(span(4780,5620));
      cover.style.backgroundColor = `rgb(${84+157*blend} ${33+203*blend} ${226+29*blend})`;
      if (blend > .4) root.style.setProperty("--intro-controls", "var(--signal-ink)");
    }
    // Once the title is still, leave it alone for the reading pause. A swipe
    // or Skip can still settle immediately and cancel the pending resume.
    if (held > 0 && held < titleHold) {
      resume = setTimeout(() => {
        raf = requestAnimationFrame(render);
      }, (titleHold - held) / playbackRate);
    } else raf = requestAnimationFrame(render);
  }
  // The address bar changes the available height without resizing the logo.
  const width = innerWidth;
  window.addEventListener("resize", () => {
    if (innerWidth !== width) settle();
  }, options);
  render(start);
  return settle;
}
