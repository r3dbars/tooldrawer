import "../craft/pages.js";
import { formatTime } from "../components/clock.js";
import { makeArt } from "./sample-art.js";
import { makeComparison } from "./comparison.js";
import comparison from "./comparison.json" with { type: "json" };
import waves from "./waves.json" with { type: "json" };
const one = (selector, parent = document) => parent.querySelector(selector);
const many = (selector, parent = document) => [...parent.querySelectorAll(selector)];
const views = many(".picture"),
  choices = many(".sequence button"),
  links = choices.map((b) => one('#drawer [data-tool="' + b.dataset.sample + '"]'));
const stage = one(".stage"),
  chooser = one("#chooser"),
  browse = one(".browse"),
  rotate = one(".rotate");
const play = one(".listen"),
  bar = one(".rail input"),
  clock = one("time"),
  text = one(".subtitle");
const cleanBar = one(".sound input"),
  switches = many(".variants button");
const mixPlayer = makeComparison(comparison, () => {
  if (track === mixPlayer) reflectSound();
});
const previewAudio = location.hash === "#clean-audio";
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const descriptions = [
  {
    sound: "voice",
    seconds: 6.475,
    split: 2.875,
    lines: ["A tiny radio sat on the windowsill.", "Every morning at seven, it played the sound of the sea."],
  },
  { sound: "transcribe", seconds: 4.575, split: 3, lines: ["We started this podcast in a closet.", "Now we have a studio."] },
  { image: "Before / After" },
  { sound: "cleaned" },
  { image: "1× / 3×" },
  { image: "Crossed-out parts are cut" },
];
let index = 0,
  track = null,
  playbackFrame,
  cleanSource = "cleaned";
let stopped = motion.matches || previewAudio,
  visible = true,
  hover = false,
  cycle;
const art = makeArt(comparison, mixPlayer, motion, views, descriptions, chooser, {
  get track() {
    return track;
  },
  get visible() {
    return visible;
  },
  get stopped() {
    return stopped;
  },
  get cleanSource() {
    return cleanSource;
  },
});
const transcript = one(".words");
const scriptWords = transcript.textContent.split(" ");
transcript.replaceChildren(
  ...scriptWords.map((word) => {
    const span = document.createElement("span");
    span.textContent = word + " ";
    return span;
  }),
);
const cues = [0, 0.36, 0.93, 1.14, 1.78, 1.93, 2.03, 3, 3.36, 3.51, 3.71, 3.81];
const rotationDuration = 8300;
// Each timer segment is also a button that can jump directly to its example.
function syncRotation() {
  rotate.classList.toggle("halt", stopped);
  rotate.setAttribute("aria-label", stopped ? "Resume automatic previews" : "Pause automatic previews");
  art.animate();
  const freeze =
    stopped ||
    hover ||
    !visible ||
    document.hidden ||
    chooser.open ||
    one(".dock").matches(":focus-within") ||
    one(".showcase").matches(":focus-within") ||
    (track && !track.paused);
  if (!cycle) return;
  if (freeze) cycle.pause();
  else if (cycle.playState !== "running") cycle.play();
}
function beginRotation() {
  if (cycle) {
    cycle.onfinish = null;
    cycle.cancel();
  }
  const progress = one("i span", choices[index]);
  if (motion.matches && stopped) {
    cycle = null;
    syncRotation();
    return;
  }
  cycle = progress.animate([{ transform: "scaleX(.02)" }, { transform: "scaleX(1)" }], {
    duration: rotationDuration,
    easing: motion.matches ? "steps(1,end)" : "linear",
    fill: "forwards",
  });
  cycle.onfinish = () => show((index + 1) % choices.length);
  syncRotation();
}
function pauseRotation() {
  stopped = true;
  syncRotation();
}
const unavailable = "Open the tool to listen to this sample.";
function shortTime(s) {
  const tenths = Math.round(s * 10);
  return formatTime(tenths / 10) + "." + (tenths % 10);
}
function reflectTime() {
  if (!track) return;
  const pos = track.currentTime,
    total = track.duration || descriptions[index].seconds || 0;
  const range = index === 3 ? cleanBar : bar;
  range.max = total || 1;
  range.value = pos;
  range.setAttribute(
    "aria-valuetext",
    index === 3
      ? pos.toFixed(1) + " of " + total.toFixed(1) + " seconds"
      : formatTime(pos) + " of " + formatTime(total),
  );
  const display = index === 3 ? shortTime(pos) + " / " + shortTime(total) : formatTime(Math.max(0, total - pos));
  if (clock.textContent !== display) clock.textContent = display;
  stage.style.setProperty("--pos", total ? (100 * pos) / total + "%" : "0%");
  stage.classList.toggle("located", pos > 0 || !track.paused);
  const demo = descriptions[index];
  if (index === 1) {
    const spoken = pos > 0 || !track.paused ? cues.filter((t) => pos >= t).length : -1;
    if (String(spoken) !== transcript.dataset.n) {
      transcript.dataset.n = spoken;
      Array.from(transcript.children).forEach((word, i) => {
        word.className = spoken < 0 ? "" : i < spoken ? "spoken" : "later";
      });
    }
  }
  const caption = track.error
    ? unavailable
    : index === 0 && (pos > 0 || !track.paused)
      ? demo.lines[Number(pos >= demo.split)]
      : "";
  if (text.textContent !== caption) text.textContent = caption;
}
function progressPlayback() {
  reflectTime();
  if (track && !track.paused && (index === 3 || !motion.matches))
    playbackFrame = requestAnimationFrame(progressPlayback);
}
function reflectSound() {
  cancelAnimationFrame(playbackFrame);
  const running = track && !track.paused;
  play.classList.toggle("playing", !!running);
  play.setAttribute("aria-label", (running ? "Pause " : "Play ") + links[index].textContent + " sample");
  syncRotation();
  progressPlayback();
}
function runAudio() {
  const audio = track;
  text.textContent = "";
  // A failed download would otherwise stay failed after the connection returns.
  if (audio.error) audio.load();
  audio.play().catch((err) => {
    if (audio !== track || err.name === "AbortError") return;
    reflectSound();
    text.textContent = unavailable;
  });
}
function useTrack(id) {
  track = index === 3 ? mixPlayer : one("#" + id);
  track.currentTime = 0;
  if (index !== 3) {
    const peaks = waves[track.getAttribute("src")];
    track.dataset.levels = peaks.join("");
    const shape = peaks
      .map((v, i) => "M" + ((i + 0.5) * 264) / peaks.length + " " + (15 - 2 * v) + "V" + (17 + 2 * v))
      .join("");
    many(".wave path").forEach((path) => path.setAttribute("d", shape));
  }
  reflectSound();
}
function show(newIndex, initial = false) {
  if (newIndex === index && !initial) return;
  if (track) track.pause();
  cancelAnimationFrame(playbackFrame);
  track = null;
  const previous = index;
  index = newIndex;
  const demo = descriptions[index],
    current = links[index];
  views.forEach((view, i) => {
    view.inert = i !== index;
    view.setAttribute("aria-hidden", String(i !== index));
    view.classList.toggle("current", i === index);
    view.classList.toggle("arrive", i === index && !initial);
    view.classList.toggle("leaving", i === previous && !initial);
  });
  for (const choice of choices) choice.removeAttribute("aria-current");
  choices[index].setAttribute("aria-current", "true");
  stage.classList.toggle("clean", index === 3);
  stage.classList.toggle("image", !!demo.image);
  one(".audio-demo").hidden = !!demo.image;
  one(".image-demo").hidden = !demo.image;
  one(".variants").hidden = index !== 3;
  text.textContent = "";
  const action = one(demo.image ? ".image-demo .open" : ".audio-demo .open");
  action.href = current.href;
  one("span", action).textContent = current.textContent;
  if (!motion.matches && !initial) {
    one(".dock").animate(
      [
        { opacity: 0.4, transform: "translateY(5px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 410, easing: "ease-out" },
    );
    one("span", action).animate(
      [
        { transform: "translateY(35%)", opacity: 0 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 430, easing: "cubic-bezier(.2,.75,.3,1)" },
    );
  }
  if (demo.image) {
    one(".image-demo small").textContent = demo.image;
  } else useTrack(demo.sound);
  art.select(index);
  beginRotation();
}

for (const [i, choice] of choices.entries()) {
  choice.onclick = () => {
    if (i !== index) show(i);
    else beginRotation();
  };
  choice.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const n =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? choices.length - 1
          : (i + (e.key === "ArrowLeft" ? -1 : 1) + choices.length) % choices.length;
    show(n);
    choices[n].focus({ preventScroll: true });
  };
}
const dock = one(".dock");
dock.addEventListener("pointerenter", (e) => {
  if (e.pointerType === "mouse") {
    hover = true;
    syncRotation();
  }
});
dock.addEventListener("pointerleave", () => {
  hover = false;
  syncRotation();
});
dock.addEventListener("focusin", syncRotation);
dock.addEventListener("focusout", () => setTimeout(syncRotation, 0));
function openDrawer() {
  track?.pause();
  chooser.showModal();
  browse.setAttribute("aria-expanded", "true");
  syncRotation();
}
function checkDrawer() {
  if (location.hash === "#drawer" && !chooser.open) openDrawer();
}
window.addEventListener("hashchange", checkDrawer);
browse.onclick = (e) => {
  if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !chooser.showModal) return;
  e.preventDefault();
  openDrawer();
};
chooser.querySelector("button").onclick = () => chooser.close();
chooser.addEventListener("click", (e) => {
  if (e.target === chooser) chooser.close();
});
chooser.onclose = () => {
  if (location.hash === "#drawer") history.replaceState(null, "", location.pathname + location.search);
  browse.setAttribute("aria-expanded", "false");
  browse.focus({ preventScroll: true });
  syncRotation();
};
new ResizeObserver(() => art.resize()).observe(stage);
rotate.onclick = () => {
  stopped = !stopped;
  if (!cycle && !stopped) beginRotation();
  syncRotation();
};
motion.addEventListener("change", () => {
  if (motion.matches) {
    stopped = true;
    for (const item of stage.getAnimations({ subtree: true })) item.cancel();
  }
  beginRotation();
});
document.addEventListener("visibilitychange", syncRotation);
new IntersectionObserver(
  ([item]) => {
    visible = item.isIntersecting;
    syncRotation();
  },
  { threshold: 0.1 },
).observe(stage);
for (const audio of many("audio")) {
  for (const event of ["play", "pause", "playing", "ended", "loadedmetadata", "seeked"]) {
    audio.addEventListener(event, () => {
      if (audio === track) reflectSound();
    });
  }
  audio.addEventListener("timeupdate", () => {
    if (audio === track) reflectTime();
  });
}
// Recordings download when someone reaches for the player, not with the page.
const fetchTrack = () => {
  if (track !== mixPlayer) track.preload = "auto";
};
one(".audio-demo").addEventListener("pointerover", fetchTrack);
one(".audio-demo").addEventListener("focusin", fetchTrack);
play.onclick = () => {
  pauseRotation();
  if (track.paused) runAudio();
  else track.pause();
};
for (const range of [bar, cleanBar]) {
  range.oninput = () => {
    pauseRotation();
    track.currentTime = Number(range.value);
    reflectSound();
  };
}
cleanBar.onpointerdown = pauseRotation;
cleanBar.onpointermove = (e) => {
  if (e.pointerType !== "mouse") return;
  const box = cleanBar.getBoundingClientRect();
  cleanBar.parentElement.style.setProperty(
    "--aim",
    Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * 100 + "%",
  );
};
one(".showcase").addEventListener("focusin", syncRotation);
one(".showcase").addEventListener("focusout", () => setTimeout(syncRotation, 0));
cleanBar.onkeydown = (e) => {
  if (["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(e.key)) {
    e.preventDefault();
    cleanBar.valueAsNumber += ["ArrowRight", "ArrowUp"].includes(e.key) ? 0.1 : -0.1;
    cleanBar.oninput();
  }
};
for (const button of switches) {
  button.onclick = () => {
    pauseRotation();
    if (button.dataset.sound === cleanSource) return;
    cleanSource = button.dataset.sound;
    mixPlayer.select(cleanSource);
    stage.classList.toggle("original", cleanSource === "raw");
    for (const b of switches) b.setAttribute("aria-pressed", String(b === button));
    art.changeMix();
  };
  button.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const next = switches[Number(e.key === "ArrowRight" || e.key === "End")];
    next.focus({ preventScroll: true });
    next.click();
  };
}
for (const slider of many(".compare input")) {
  const compare = slider.parentElement;
  const update = () => {
    compare.style.setProperty("--split", slider.value + "%");
    slider.setAttribute("aria-valuetext", slider.value + "% original");
  };
  slider.oninput = () => {
    pauseRotation();
    update();
  };
  slider.onpointerdown = pauseRotation;
  update();
}
// A swipe changes samples. The comparison and playback sliders keep their gestures.
let swipe = null;
const photos = stage;
photos.addEventListener(
  "touchstart",
  (e) => {
    swipe = e.touches.length === 1 && !e.target.closest("input,button,a") ? e.touches[0] : null;
  },
  { passive: true },
);
photos.addEventListener(
  "touchend",
  (e) => {
    if (!swipe) return;
    const dx = e.changedTouches[0].clientX - swipe.clientX,
      dy = e.changedTouches[0].clientY - swipe.clientY;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5)
      show((index + (dx < 0 ? 1 : -1) + choices.length) % choices.length);
    swipe = null;
  },
  { passive: true },
);
show(previewAudio ? 3 : 0, true);
syncRotation();
window.addEventListener("hashchange", () => {
  if (location.hash !== "#clean-audio") return;
  pauseRotation();
  show(3);
  stage.scrollIntoView({ block: "nearest" });
});

checkDrawer();
// Native labels and a single shared result keep the three entry points comparable.
const paths = many(".paths button");
const ways = one(".ways"),
  result = one(".window"),
  statusText = one(".window [role=status]");
const hints = {
  web: "Choose a recording in your browser to clean it.",
  chat: "Attach memo.wav and ask your AI to clean it up.",
  agent: "Your coding agent can run ToolDrawer from the terminal.",
};
const miniWave = one(".mini-wave path");
let miniPath = "";
for (let i = 0; i < 42; i++) {
  const levels = comparison.levels[1];
  const n = levels.length / 2;
  let peak = 0;
  for (let j = Math.floor((i * n) / 42); j < ((i + 1) * n) / 42; j++) peak = Math.max(peak, levels[j * 2]);
  const height = 0.28 + 14 * (peak / 600) ** 0.73;
  miniPath += "M" + (1.5 + 3 * i) + " " + (16 - height).toFixed(1) + "V" + (16 + height).toFixed(1);
}
miniWave.setAttribute("d", miniPath);
function showWay(tab) {
  const id = tab.dataset.way;
  if (ways.dataset.active === id) return;
  ways.classList.add("changed");
  ways.dataset.active = id;
  for (const candidate of paths) {
    candidate.tabIndex = candidate === tab ? 0 : -1;
    candidate.setAttribute("aria-selected", String(candidate === tab));
  }
  for (const scene of many(".scene", ways)) scene.hidden = scene.dataset.scene !== id;
  result.setAttribute("aria-labelledby", tab.id);
  statusText.textContent = hints[id];
  const wave = one(".output .mini-wave");
  wave.classList.remove("reveal");
  wave.getBoundingClientRect();
  if (!motion.matches) wave.classList.add("reveal");
}
paths.forEach((tab, i) => {
  tab.onclick = () => showWay(tab);
  tab.onkeydown = (e) => {
    if (!["Home", "End", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const n =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? paths.length - 1
          : (i + (e.key === "ArrowLeft" ? -1 : 1) + paths.length) % paths.length;
    paths[n].focus({ preventScroll: true });
    showWay(paths[n]);
  };
});
