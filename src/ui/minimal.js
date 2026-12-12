import { cue, setupSound } from "./sfx.js";

// One transparent atlas, 6 by 6. Cells 0–19 open the drawer, 20–35 extend the T.
export function initLogo() {
  const word = document.querySelector(".word");
  const initial = word.querySelector(".initial");
  const fallback = () => word.classList.add("no-art");
  initial.addEventListener("error", fallback);
  if (initial.complete && !initial.naturalWidth) fallback();
  const canvas = word.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const letters = word.querySelectorAll(".spelling span");
  const spelling = word.querySelector(".spelling");
  function fit() {
    if (spelling.offsetWidth) spelling.style.transform = "scaleX(" + (.824 * word.clientWidth / spelling.offsetWidth) + ")";
  }
  const size = new ResizeObserver(fit);
  size.observe(spelling);
  size.observe(word);
  fit();
  const replay = document.getElementById("intro");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const image = new Image();
  let raf, generation = 0;
  const ease = t => t*t*t*(10+t*(-15+t*6));
  const out = t => 1-(1-t)**3;
  function settle() {
    generation++;
    cancelAnimationFrame(raf);
    word.classList.remove("running");
    for (const el of letters) el.removeAttribute("style");
    canvas.removeAttribute("style");
  }
  async function play() {
    settle();
    const token = generation;
    if (!ctx) return;
    if (!image.src) image.src = canvas.dataset.frames;
    try { await image.decode(); } catch {
      if (token === generation) image.removeAttribute("src");
      return;
    }
    if (token !== generation || document.hidden || scrollY > 40) return;
    word.classList.add("running");
    let start, current = -1, last = -1;
    function render(now) {
      start ??= now;
      const ms = now - start;
      if (ms >= 3710) return settle();
      const span = (at,duration) => Math.max(0, Math.min(1, (ms-at)/duration));
      const open = ease(span(405,685)) * (1-ease(span(1430,570)));
      const extend = out(span(2120,436));
      const frame = extend ? 19 + Math.max(1, Math.round(extend*16)) : Math.round(19*open);
      if (current !== frame) {
        const cell = image.width / 6;
        ctx.clearRect(0,0,432,432);
        ctx.drawImage(image, (frame%6)*cell, Math.floor(frame/6)*cell,cell,cell,0,0,432,432);
        current = frame;
      }
      for (const [at,sound] of [[430,"open"],[1900,"close"],[2380,"click"],[3280,"tick"]])
        if (last < at && ms >= at) cue(sound);
      last = ms;
      const move = ease(span(2590,780));
      const scale = 1 + (1-move) * (0.56 + .15*out(span(0,400)) - .06*Math.sin(Math.PI*span(1960,175)));
      const y = (1-extend) * (.209-.085*open) * 100 * scale;
      canvas.style.transform = "translate(" + (222*(1-move)) + "%," + y + "%) scale("+scale+")";
      letters.forEach((el,i) => {
        const value = out(span(3090+i*36,330));
        el.style.opacity = value;
        el.style.transform = "translateY("+((1-value)*24)+"%)";
      });
      raf = requestAnimationFrame(render);
    }
    render(performance.now());
  }
  replay.onclick = () => {
    window.scrollTo({top: 0, behavior: "instant"});
    play();
  };
  window.addEventListener("scroll", () => { if (scrollY > 40 && word.classList.contains("running")) settle(); }, {passive:true});
  reduced.addEventListener("change", settle);
  document.addEventListener("visibilitychange", () => { if (document.hidden) settle(); });
  if (!location.hash && !reduced.matches && scrollY < 2) play();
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
