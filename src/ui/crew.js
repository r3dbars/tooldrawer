// The last frame doubles as the setup menu. Keep it usable if autoplay fails.
export function initCrew() {
  const crew = document.querySelector(".crew");
  const video = crew.querySelector("video");
  const control = crew.querySelector("#intro");
  const names = crew.querySelector("#names");
  names.addEventListener("click", () => {
    settle();
    const show = crew.classList.toggle("named");
    names.setAttribute("aria-pressed", String(show));
    names.querySelector("span").textContent = show ? "Hide names" : "Show names";
  });
  const label = control.querySelector("span");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let timeout;
  let run = 0;
  let active = false;

  function settle() {
    ++run;
    active = false;
    clearTimeout(timeout);
    video.pause();
    crew.classList.remove("running");
    label.textContent = "Replay";
    control.setAttribute("aria-label", "Replay intro");
  }

  function play() {
    const id = ++run;
    active = true;
    label.textContent = "Skip intro";
    control.removeAttribute("aria-label");
    video.muted = true;
    if (!video.src || video.error) {
      video.poster = video.dataset.poster;
      video.src = video.dataset.src;
    } else {
      video.currentTime = 0;
    }
    // Keep setup available while the first frame buffers. Stop waiting on a
    // slow connection, independently of the five seconds of actual playback.
    timeout = setTimeout(settle, 4000);
    video.play().then(() => {
      if (run !== id) return;
      clearTimeout(timeout);
      crew.classList.add("running");
      timeout = setTimeout(settle, 8000);
    }).catch(() => { if (run === id) settle(); });
  }

  crew.querySelector(".faces").addEventListener("focusin", settle);
  video.addEventListener("ended", settle);
  video.addEventListener("error", settle);
  control.addEventListener("click", () => {
    if (active) settle();
    else play();
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) settle(); });
  new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) settle();
  }).observe(crew);

  const update = initScenes(motion);
  motion.addEventListener("change", () => { settle(); update(); });
  settle();
  if (!motion.matches && !navigator.connection?.saveData && !document.hidden && !location.hash) play();
  return settle;
}

function initScenes(motion) {
  // Each sheet contains 24 poses in six columns. Scroll brings the pair into
  // view. Playback and the wipe control take over the final poses.
  const scenes = Array.from(document.querySelectorAll(".scene"), (box, index) => ({
    box, index, image: box.querySelector("img"), frame: -1,
    tracks: Array.from(box.parentElement.querySelectorAll("audio")),
    slider: box.parentElement.querySelector("input"),
  }));
  let pending = false;
  function schedule() {
    if (!pending) requestAnimationFrame(draw);
    pending = true;
  }

  function draw() {
    pending = false;
    for (const scene of scenes) {
      const { top, bottom, height } = scene.box.getBoundingClientRect();
      if (bottom < 0 || top > innerHeight || !height) continue;
      const track = scene.tracks.find(clip => !clip.paused);
      let frame = 23;
      if (!motion.matches) {
        // Duck back behind the player as the card leaves the top edge.
        const enter = (innerHeight - top) / Math.min(innerHeight * 0.56, height * 1.8);
        const exit = bottom / (height * 1.75);
        const progress = Math.min(enter, exit);
        const delay = innerWidth > 860 ? scene.index * 0.09 : 0;
        frame = Math.round(23 * Math.max(0, Math.min(1, (progress - delay) / (1 - delay))));
        if (track && track.readyState >= 3 && !document.hidden) {
          frame = 18 + Math.round(5 * Math.cos(track.currentTime * 7));
          schedule();
        } else if (scene.slider?.dataset.moved) {
          frame = 9 + Math.round(14 * (1 - scene.slider.valueAsNumber / 100));
        }
      }
      if (scene.frame === frame) continue;
      scene.frame = frame;
      const column = frame % 6;
      const row = Math.floor(frame / 6);
      scene.image.style.transform = `translate(${column * -100 / 6}%, ${row * -25}%)`;
    }
  }

  for (const { tracks, slider } of scenes) {
    for (const clip of tracks) {
      clip.addEventListener("playing", schedule);
      clip.addEventListener("pause", schedule);
    }
    slider?.addEventListener("input", () => { slider.dataset.moved = "true"; schedule(); });
  }
  addEventListener("scroll", schedule, { passive: true, capture: true });
  addEventListener("resize", schedule);
  new ResizeObserver(schedule).observe(document.querySelector(".demos"));
  schedule();
  return schedule;
}
