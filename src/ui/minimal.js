import { initialX, tileSize, wordWidth } from "../brand.js";
import { createDrawer } from "./intro-drawer.js";
import { cue, setupSound } from "./sfx.js";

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
  const timeout = setTimeout(() => skip(), 8000);
  const events = new AbortController();
  const options = { signal: events.signal };
  function settle() {
    if (finished) return;
    finished = true;
    events.abort();
    clearTimeout(timeout);
    cancelAnimationFrame(raf);
    root.dataset.arrival = "chat";
    word.classList.remove("running");
    cover.style.removeProperty("background-color");
    landing?.remove();
    canvas.removeAttribute("style");
    canvas.width = canvas.height = 0;
    for (const el of letters) el.removeAttribute("style");
    try { localStorage.setItem("td-intro-seen", "1"); } catch {}
    startStory();
  }
  const skip = () => {
    settle();
    root.dataset.arrival = "explore";
  };
  // The first Tab exposes navigation. Native scroll always wins over playback.
  window.addEventListener("keydown", e => {
    if (e.key === "Tab" || e.key === "Escape" || e.metaKey || e.ctrlKey) skip();
  }, options);
  window.addEventListener("hashchange", skip, options);
  window.addEventListener("pagehide", settle, options);
  window.addEventListener("scroll", () => { if (scrollY > 0) settle(); }, { ...options, passive:true });
  document.addEventListener("focusin", settle, options);
  document.addEventListener("visibilitychange", () => { if (document.hidden) settle(); }, options);
  reduced.addEventListener("change", skip, options);
  if (!ctx?.roundRect || getComputedStyle(cover).position !== "absolute" || reduced.matches || location.hash || scrollY > 0 || document.hidden) {
    skip();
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
  let lastCompact;
  function render(now) {
    const ms = Math.max(0, now - start);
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
      draw({ size, open, stem, compact, time:ms, angle:1-ease(span(2530,3470)), flat });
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
  window.addEventListener("resize", settle, options);
  render(start);
  return settle;
}

export function initPlayer() {
  setupSound();
  const panel = document.querySelector(".instrument");
  const tracks = [...panel.querySelectorAll("audio")];
  const keys = [...panel.querySelectorAll("[data-take]")];
  const rate = panel.querySelector("select");
  const range = panel.querySelector("input");
  const save = panel.querySelector("a");
  const play = panel.querySelector("#listen");
  const bars = [...panel.querySelectorAll("i")];
  const heights = [bars.map(b=>b.style.height), [4,4,4,4,4,4,76,86,68,100,98,49,16,29,40,77,66,44,6,45,49,65,74,71,71,59,66,31,48,61,26,70,81,63,33,28,33,38,42,17,4,4,4,4,4,4,4,4].map(n=>n+"%")];
  const error = document.querySelector(".sample-error");
  let active = tracks[0], raf;
  rate.onchange = () => { active.playbackRate = Number(rate.value); };
  const length = () => active.duration || (active === tracks[0] ? 2.975 : 2.475);
  function sync() {
    cancelAnimationFrame(raf);
    const duration = length();
    const fraction = active.ended ? 0 : active.currentTime / duration;
    const playing = !active.paused && !active.ended;
    range.value = Math.round(1000*fraction);
    range.setAttribute("aria-valuetext", Math.round(100*fraction)+"%");
    panel.querySelector("time").textContent = "0:0"+Math.ceil(duration*(1-fraction));
    bars.forEach((bar,i)=>bar.classList.toggle("heard",i/bars.length < fraction));
    play.setAttribute("aria-label",playing?"Pause sample":"Play sample");
    panel.classList.toggle("playing", playing);
    if (playing && active.readyState >= 3) raf=requestAnimationFrame(sync);
  }
  async function start() {
    error.textContent = "";
    const track = active;
    if (track.error) track.load();
    rate.onchange();
    try { await track.play(); } catch (e) {
      if (e.name !== "AbortError" && active === track) error.textContent = "Can’t play here. Save the MP3 to listen.";
    }
    sync();
  }
  keys.forEach((key,i)=>{
    const clip = tracks[i];
    for(const event of ["playing","pause","ended","seeked","waiting","error","timeupdate","loadedmetadata"]) clip.addEventListener(event,sync);
    key.onclick = () => {
      cue("click");
      if (active === clip) return;
      const resume = !active.paused;
      active.pause();
      active = clip;
      active.currentTime = 0;
      save.href = active.src;
      save.download = key.dataset.take+".mp3";
      keys.forEach(k=>k.setAttribute("aria-pressed",k===key));
      bars.forEach((bar,j)=>bar.style.height=heights[i][j]);
      error.textContent="";
      sync();
      if(resume) start();
    };
  });
  play.onclick=()=>{ cue("click"); if(active.paused) start(); else active.pause(); };
  // Before metadata loads, currentTime sets the browser's initial playback position.
  range.oninput = () => {
    active.currentTime = length() * range.value / 1000;
    sync();
  };
  sync();
}
