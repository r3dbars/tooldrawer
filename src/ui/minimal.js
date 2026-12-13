import { initialX, tileSize, wordWidth } from "../brand.js";
import { createDrawer } from "./intro-drawer.js";

// The drawer and wordmark share one layer. After the title holds, the same
// canvas travels to the real header mark, leaving the document in place.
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
  const dock = document.querySelector(".home-mark > svg");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let raf, landing, finished = false;
  // A suspended frame or a drawing failure must never strand the cover.
  const timeout = setTimeout(settle, 8000);
  const events = new AbortController();
  const options = { signal: events.signal };
  function settle() {
    if (finished) return;
    finished = true;
    events.abort();
    clearTimeout(timeout);
    cancelAnimationFrame(raf);
    root.dataset.arrival = "tour";
    word.classList.remove("running");
    cover.style.removeProperty("background-color");
    landing?.remove();
    canvas.removeAttribute("style");
    canvas.width = canvas.height = 0;
    for (const el of letters) el.removeAttribute("style");
    startStory();
  }
  // The first Tab exposes navigation. Native scroll always wins over playback.
  window.addEventListener("keydown", e => {
    if (e.key === "Tab" || e.key === "Escape" || e.metaKey || e.ctrlKey) settle();
  }, options);
  window.addEventListener("hashchange", settle, options);
  window.addEventListener("pagehide", settle, options);
  window.addEventListener("wheel", settle, { ...options, passive:true });
  window.addEventListener("touchmove", settle, { ...options, passive:true });
  window.addEventListener("scroll", () => { if (scrollY > 0) settle(); }, { ...options, passive:true });
  document.addEventListener("focusin", settle, options);
  document.addEventListener("visibilitychange", () => { if (document.hidden) settle(); }, options);
  reduced.addEventListener("change", settle, options);
  if (!ctx?.roundRect || getComputedStyle(cover).position !== "absolute" || reduced.matches || location.hash || scrollY > 0 || document.hidden) {
    settle();
    return settle;
  }

  word.classList.add("running");
  const bounds = word.getBoundingClientRect();
  const target = dock.getBoundingClientRect();
  // Use the same coordinate system for both the drawer and the type.
  const unit = bounds.width / wordWidth;
  const dx = target.left + target.width / 2 - bounds.left;
  const dy = target.top + target.height / 2 - (bounds.top + bounds.height / 2);
  const draw = createDrawer(ctx, bounds.width);
  const ease = t => t*t*t*(10+t*(-15+t*6));
  const mix = (a,b,t) => a+(b-a)*t;
  const start = performance.now();
  const playbackRate = 0.85;
  const motionDuration = 2850;
  // Together with the still frames around the pause, the tagline stays
  // fully visible for about 1.7 seconds at this playback rate.
  const titleHold = 1200;
  let lastCompact;
  function render(now) {
    const time = Math.max(0, now - start);
    // Stretch the 500 ms drawer reveal to 800 ms, then linger with all three
    // icons up. Keep the waveform moving and the closing sequence at its old pace.
    const reveal = Math.max(0, Math.min(1, (time - 90) / 800));
    const iconHold = Math.min(500, Math.max(0, time - 920));
    const elapsed = (time - reveal * 300 - iconHold) * playbackRate;
    // Pause once every letter is still, before the T flies to the header.
    const held = Math.min(titleHold, Math.max(0, elapsed - 2150));
    const ms = (elapsed - held) * (5620 / motionDuration);
    if (ms >= 5620) return settle();
    const span = (from,to) => Math.max(0, Math.min(1, (ms-from)/(to-from)));
    const open = ease(span(150,765)) * (1-ease(span(1690,2150)));
    const stem = 1-(1-span(2170,2740))**3.6;
    const slide = ease(span(2620,3560));
    const size = mix(4.19+.14*(1-(1-span(0,300))**3)-1.54*stem, 1, slide);
    const flat = ease(span(2780,3450));
    // Adjust the weight and optical centre as the T leaves the title.
    const compact = ease(span(4780,5180));
    if (slide < 1 || compact !== lastCompact) {
      draw({ size, open, stem, compact, time:ms, waveTime:time*playbackRate*(5620/motionDuration), angle:1-ease(span(2530,3470)), flat });
      if (slide === 1) lastCompact = compact;
    }

    // Turn face-on and align the top and baseline with the capital D.
    const left = mix(wordWidth/2-13-8*stem, initialX, slide);
    const top = mix((-6-7*open-39*stem)*size, -67.05, slide) - 21*Math.sin(Math.PI*slide);
    const fly = ease(span(4780,5620));
    const x = mix(left*unit, dx, fly);
    const y = mix((top+mix(71,82,flat)*stem*size)*unit, dy, fly) - 22*Math.sin(fly*Math.PI);
    const dockScale = target.width/(tileSize*unit);
    const scale = mix(1, dockScale, fly);
    canvas.style.transform = `translate(${x}px,${y}px) scale(${scale})`;
    letters.forEach((el,i) => {
      const appear = span(3390+i*42,3850+i*42);
      const offset = (1-appear)**3;
      const at = 4490+(letters.length-1-i)*24;
      const fade = ease(span(at,at+275));
      el.style.opacity = ease(Math.min(1,appear*1.5))*(1-fade);
      el.style.transform = `translate(${9*offset}%,${15*offset-14*fade}%)`;
    });
    word.style.setProperty("--tagline", ease(span(3520,4050)) * (1-ease(span(4490,4800))));
    if (fly > 0) {
      cover.style.backgroundColor = `rgb(${84+157*fly} ${33+203*fly} ${226+29*fly})`;
      // Match the real header artwork before the cover disappears.
      if (!landing) {
        landing = dock.cloneNode(true);
        landing.classList.add("landing-mark");
        word.append(landing);
      }
      const blend = ease(span(5180,5500));
      landing.style.transform = `translate(${x}px,${y}px) scale(${scale/dockScale})`;
      landing.style.opacity = blend;
      // The tile covers the matching T. Crossfading both layers would dim the cream.
      canvas.style.opacity = blend === 1 ? 0 : 1;
    }
    raf = requestAnimationFrame(render);
  }
  // Mobile browsers can report the initial viewport after the first frame.
  const width = innerWidth, height = innerHeight;
  window.addEventListener("resize", () => {
    if (innerWidth !== width || innerHeight !== height) settle();
  }, options);
  render(start);
  return settle;
}
