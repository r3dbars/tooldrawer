import { cue, setupSound } from "./sfx.js";

// The drawer and wordmark share one layer. After the title holds, the same
// canvas travels to the real header mark, leaving the document in place.
export function initLogo(startStory) {
  const root = document.documentElement;
  const word = document.querySelector(".word");
  const initial = word.querySelector(".initial");
  const fallback = () => word.classList.add("no-art");
  initial.addEventListener("error", fallback);
  if (initial.complete && !initial.naturalWidth) fallback();
  const spelling = word.querySelector(".spelling");
  function fit() {
    if (spelling.offsetWidth) spelling.style.transform = "scaleX(" + (.824 * word.clientWidth / spelling.offsetWidth) + ")";
  }
  const size = new ResizeObserver(fit);
  size.observe(spelling);
  size.observe(word);
  fit();
  if (root.dataset.arrival !== "splash") {
    startStory();
    return () => {};
  }

  const cover = word.closest(".hero");
  // The head timeout covers a missing bundle. From here the artwork has its own deadline.
  clearTimeout(window.tdIntroTimeout);
  const canvas = word.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const letters = [...spelling.children];
  const dock = document.querySelector(".home-mark svg");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const image = new Image();
  let raf, timeout, finished = false;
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
    canvas.removeAttribute("style");
    for (const el of letters) el.removeAttribute("style");
    size.disconnect();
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
  if (!ctx || getComputedStyle(cover).position !== "absolute" || reduced.matches || location.hash || scrollY > 0 || document.hidden) {
    skip();
    return settle;
  }

  function animate() {
    if (finished) return;
    clearTimeout(timeout);
    const bounds = word.getBoundingClientRect();
    const target = dock.getBoundingClientRect();
    const side = canvas.getBoundingClientRect().width;
    const dx = target.left + target.width / 2 - (bounds.left + side / 2);
    const dy = target.top + target.height / 2 - (bounds.top + bounds.height / 2);
    const cell = image.width / 6;
    const ease = t => t*t*t*(10+t*(-15+t*6));
    const out = t => 1-(1-t)**3;
    let current = -1;
    const start = performance.now();
    word.classList.add("running");
    function render(now) {
      const ms = now - start;
      if (ms >= 4540) return settle();
      const span = (at,duration) => Math.max(0, Math.min(1, (ms-at)/duration));
      const open = ease(span(235,570)) * (1-ease(span(1090,465)));
      const extend = out(span(1640,395));
      const frame = extend ? 19 + Math.max(1, Math.round(extend*16)) : Math.round(19*open);
      if (current !== frame) {
        ctx.clearRect(0,0,432,432);
        ctx.drawImage(image, (frame%6)*cell, Math.floor(frame/6)*cell,cell,cell,0,0,432,432);
        current = frame;
      }
      const move = ease(span(2040,710));
      const fly = ease(span(3700,840));
      const scale = 1 + (1-move)*(.60 + .11*out(span(0,240))) + fly*(target.width/side-1);
      const x = (bounds.width-side)/2*(1-move) + dx*fly;
      const y = (1-extend)*(.209-.085*open)*side*scale + dy*fly - 22*Math.sin(fly*Math.PI);
      canvas.style.transform = "translate("+x+"px,"+y+"px) scale("+scale+")";
      letters.forEach((el,i) => {
        const appear = out(span(2440+i*33,330));
        const fade = ease(span(3370+(letters.length-1-i)*24,275));
        el.style.opacity = appear*(1-fade);
        el.style.transform = "translateY("+((1-appear)*24-fade*14)+"%)";
      });
      if (fly > 0) cover.style.backgroundColor = "rgb(" + (84+157*fly) + " " + (33+203*fly) + " " + (226+29*fly) + ")";
      raf = requestAnimationFrame(render);
    }
    window.addEventListener("resize", settle, options);
    render(start);
  }
  timeout = setTimeout(skip, 1800);
  image.src = canvas.dataset.frames;
  image.decode().then(animate).catch(() => { if (!finished) skip(); });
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
