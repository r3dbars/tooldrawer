const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const demos = [
  {
    id: "voice",
    caption: "Voice",
    format: "WAV",
    line: "Turn a script into a voiceover.",
    clip: "speech/v1/af_heart-radio",
    seconds: 6.475,
    text: ["A tiny radio sat on the windowsill.", "Every morning at seven, it played the sound of the sea."],
    split: 2.875,
  },
  {
    id: "transcribe",
    caption: "Transcript",
    format: "TXT",
    line: "Turn a recording into editable text.",
    clip: "podcast",
    seconds: 4.575,
    text: ["We started this podcast in a closet.", "Now we have a studio."],
    split: 3,
  },
  {
    id: "cutout",
    caption: "Cutout",
    labels: ["Scene", "Cutout"],
    subject: "daisy",
    format: "PNG",
    line: "Keep the subject and remove the background.",
  },
  {
    id: "clean-audio",
    caption: "Clean audio",
    format: "WAV",
    line: "Reduce background noise in a recording.",
    clip: "original",
    seconds: 4.735,
  },
  {
    id: "upscale",
    caption: "Upscale",
    labels: ["1×", "3×"],
    subject: "butterfly",
    format: "PNG",
    line: "Enlarge a small image to three times its size.",
  },
].map((d) => ({ ...tools.find((t) => t.id === d.id), ...d }));
const demo = $("#demo");
const play = '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 4.8v14.4l12-7.2Z"/></svg>';
const pause = '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14" stroke-width="4"/></svg>';
let index = -1,
  stop = () => {},
  timer;
function notify(message) {
  clearTimeout(timer);
  $("#notice").textContent = message;
  timer = setTimeout(() => ($("#notice").textContent = ""), 3200);
}

$("#collection").innerHTML = demos
  .map(
    (d) => `
  <a class="item" href="${d.path}">${icons[d.id]}<span>${d.name}<small>${d.line}</small></span>
  <span class="format">${d.format}</span><span class="launch">↗</span></a>`,
  )
  .join("");
$("#chooser").innerHTML = demos
  .map(
    (d, i) => `
  <button type="button" data-index="${i}" aria-label="Preview ${d.name}">
    ${icons[d.id]}<span>${d.caption}</span>
  </button>`,
  )
  .join("");
$("#chooser").addEventListener("click", (e) => {
  const button = e.target.closest("button");
  if (button) select(+button.dataset.index);
});
$("#chooser").addEventListener("keydown", (e) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const next =
    e.key === "Home" ? 0 : e.key === "End" ? demos.length - 1 : index + (e.key === "ArrowRight" ? 1 : -1);
  select(next);
  $("#chooser [aria-pressed=true]").focus({ preventScroll: true });
});
for (const button of $$("[data-step]")) button.onclick = () => select(index + Number(button.dataset.step));

// Leave horizontal drags on the comparison and waveform to their range inputs.
let swipe;
demo.addEventListener(
  "touchstart",
  (e) => {
    swipe = e.touches.length === 1 && e.target.matches(".art canvas") ? e.touches[0] : null;
  },
  { passive: true },
);
demo.addEventListener(
  "touchend",
  (e) => {
    if (!swipe) return;
    const finger = e.changedTouches[0],
      dx = finger.clientX - swipe.clientX,
      dy = finger.clientY - swipe.clientY;
    swipe = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > 2 * Math.abs(dy)) select(index + Math.sign(-dx));
  },
  { passive: true },
);

function select(n, fromHash = false) {
  n = (n + demos.length) % demos.length;
  if (!fromHash && location.hash.startsWith("#show-")) history.replaceState(null, "", "#show-" + demos[n].id);
  if (n === index) return;
  stop();
  index = n;
  const d = demos[n];
  $("#position").textContent = n + 1 + " / " + demos.length;
  for (const button of $$("[data-index]")) button.setAttribute("aria-pressed", +button.dataset.index === n);
  const art = d.labels
    ? `<div class="compare ${d.id}" style="--cut:50%">
     <canvas aria-hidden="true"></canvas><div class="original"><canvas aria-hidden="true"></canvas></div>
     <span class="divide" aria-hidden="true"></span>
     <input type="range" min="0" max="100" value="50" aria-label="Compare ${d.subject} illustration before and after" aria-valuetext="50% original">
   </div>`
    : `<button class="art" aria-label="Play ${d.name} illustration" tabindex="-1"><canvas aria-hidden="true"></canvas></button>`;
  demo.innerHTML = `<article>
    ${art}
    <div class="description">
      <h3 aria-live="polite"><a href="${d.path}">${d.name} <span class="launch">↗</span></a></h3>
      ${
        d.labels
          ? `<p>Drag to compare the ${d.subject} illustration.</p><div class="legend">${d.labels[0]}<span>⟷</span>${d.labels[1]}</div>
        <button class="secondary" id="zoom" aria-pressed="false">Close-up</button>`
          : `
        ${
          d.text
            ? `<p class="lines">${d.text.map((line) => `<span>${line}</span>`).join(" ")}</p>`
            : '<div class="options"><button aria-pressed="true">Original</button><button aria-pressed="false">Cleaned</button></div>'
        }
        <div class="player">
          <button class="listen" aria-label="Play ${d.name} sample">${play}</button>
          <div class="track"><canvas aria-hidden="true"></canvas>
            <input type="range" min="0" max="1000" step="1" value="0" aria-label="Seek in ${d.name} sample">
          </div>
          <time></time>
        </div>`
      }
    </div>
  </article>`;
  stop = d.labels ? comparison(d) : audioDemo(d);
}

function comparison(d) {
  const box = $(".compare"),
    range = $(".compare input"),
    zoom = $("#zoom");
  range.oninput = () => {
    box.style.setProperty("--cut", range.value + "%");
    range.setAttribute("aria-valuetext", range.value + "% original");
  };
  zoom.onclick = () => {
    const on = box.classList.toggle("enlarged");
    zoom.setAttribute("aria-pressed", on);
    zoom.textContent = on ? "Zoom out" : "Close-up";
  };
  return compareArt(box, d);
}

function audioDemo(d) {
  const button = $(".listen"),
    seek = $(".track input"),
    clock = $(".player time");
  const canvas = $(".track canvas"),
    ctx = canvas.getContext("2d");
  const scene = audioArt($(".art canvas"), d);
  $(".art").onclick = () => button.click();
  const lines = $$(".lines span"),
    choices = $$(".options button");
  let audio,
    frame,
    lastColumn,
    elapsed = 0,
    duration = d.seconds,
    cleaned = false,
    disposed = false;
  const url = () => "/examples/" + (cleaned ? "clean" : d.clip) + ".mp3";
  const offset = () => (cleaned ? 0.01 : 0);
  const mode = matchMedia("(prefers-color-scheme: dark)");
  function draw() {
    const data = waves[url()];
    const color = getComputedStyle(canvas);
    const w = canvas.width / 64,
      h = canvas.height / 7;
    const gap = Math.max(1, w * 0.24);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const position = (64 * elapsed) / duration;
    for (let x = 0; x < 64; x++) {
      const cursor = elapsed > 0 && x === Math.floor(position);
      ctx.fillStyle = cursor ? color.getPropertyValue("--cursor") : color.color;
      for (let y = 0; y < 7; y++) {
        const level = data[x] - Math.abs(3 - y) * 2;

        ctx.globalAlpha = cursor ? 1 : level < 1 ? 0.085 : x < position ? 0.96 : 0.32 + 0.065 * level;
        ctx.beginPath();
        ctx.roundRect(x * w + gap / 2, y * h + gap / 2, w - gap, h - gap, Math.min(w, h) * 0.21);
        ctx.fill();
      }
    }
  }
  const resize = new ResizeObserver(() => {
    canvas.width = Math.max(128, Math.round(canvas.clientWidth * devicePixelRatio));
    canvas.height = Math.max(28, Math.round(canvas.clientHeight * devicePixelRatio));
    draw();
  });
  resize.observe(canvas);
  mode.addEventListener("change", draw);
  function paint() {
    const playing = audio && !audio.paused;
    const label = playing ? "Pause" : "Play";
    if (button.dataset.action !== label) {
      button.dataset.action = label;
      $(".art").setAttribute("aria-label", label + " " + d.name + " illustration");
      button.innerHTML = playing ? pause : play;
      button.setAttribute("aria-label", label + " " + d.name + " sample");
    }
    if (audio) {
      if (isFinite(audio.duration)) duration = audio.duration;
      elapsed = Math.max(0, audio.currentTime - offset());
    }
    scene.update(elapsed, playing, waves[url()], cleaned);
    seek.value = (1000 * elapsed) / duration;
    seek.setAttribute("aria-valuetext", elapsed.toFixed(1) + " seconds of " + duration.toFixed(1));
    clock.textContent = "0:" + String(Math.max(0, Math.round(duration - elapsed))).padStart(2, "0");
    lines.forEach((line, i) =>
      line.classList.toggle("lit", elapsed > 0 && (elapsed >= d.split ? 1 : 0) === i),
    );
    const column = Math.ceil((64 * elapsed) / duration);
    if (column !== lastColumn) draw();
    lastColumn = column;
    cancelAnimationFrame(frame);
    if (playing) frame = requestAnimationFrame(paint);
  }
  function clear() {
    cancelAnimationFrame(frame);
    if (!audio) return;
    const old = audio;
    audio = null;
    old.onended = old.onerror = null;
    old.pause();
    old.removeAttribute("src");
    old.load();
  }
  function start() {
    if (!audio) {
      audio = new Audio(url());
      audio.currentTime = elapsed + offset();
      audio.onended = () => {
        clear();
        elapsed = 0;
        paint();
      };
    }
    const active = audio;
    active.play().catch((error) => {
      if (active !== audio || disposed || error.name === "AbortError") return;
      clear();
      paint();
      notify("Couldn’t play that sample. Try again.");
    });
    paint();
  }
  button.onclick = () => {
    if (!audio || audio.paused) start();
    else {
      audio.pause();
      paint();
    }
  };
  seek.oninput = () => {
    elapsed = (duration * seek.value) / 1000;
    if (elapsed >= duration && !audio) elapsed = duration - 0.01;
    if (audio) audio.currentTime = elapsed + offset();
    paint();
  };
  choices.forEach(
    (choice, i) =>
      (choice.onclick = () => {
        if (cleaned === !!i) return;
        const resume = audio && !audio.paused;
        clear();
        cleaned = !!i;
        lastColumn = null;
        choices.forEach((btn) => btn.setAttribute("aria-pressed", btn === choice));
        if (resume) start();
        else paint();
      }),
  );
  paint();
  const suspend = () => {
    if (audio) {
      audio.pause();
      paint();
    }
  };
  window.addEventListener("pagehide", suspend);
  return () => {
    scene.destroy();
    disposed = true;
    clear();
    resize.disconnect();
    mode.removeEventListener("change", draw);
    window.removeEventListener("pagehide", suspend);
  };
}
const find = $("#find"),
  input = $("#find input"),
  results = $("#results"),
  modal = $("#addModal");
let current = 0;
function displayResults() {
  current = 0;
  const list = rank(tools, input.value);
  results.replaceChildren(
    ...list.map((tool) => {
      const link = document.createElement("a");
      link.href = tool.path;
      const img = new Image(24, 24);
      img.alt = "";
      img.src = "/art/flat/" + tool.id + ".svg";
      link.append(img, tool.name);
      const category = document.createElement("small");
      category.textContent = tool.category;
      link.append(category);
      return link;
    }),
  );
  if (!list.length) results.textContent = "No matching tools. Try “audio” or “image”.";
  results.scrollTop = 0;
  highlight(0);
}
function highlight(n) {
  const rows = results.children;
  if (!rows.length) return;
  rows[current]?.classList.remove("active");
  current = (n + rows.length) % rows.length;
  rows[current].classList.add("active");
  rows[current].scrollIntoView({ block: "nearest" });
}
input.oninput = displayResults;
input.onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Enter") results.children[current]?.click();
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    highlight(current + (e.key === "ArrowDown" ? 1 : -1));
  }
};
function showFind() {
  input.value = "";
  find.showModal();
  displayResults();
  input.focus();
}
$("[data-search]").onclick = showFind;
document.addEventListener("keydown", (e) => {
  if (e.isComposing || $("dialog[open]") || e.target.matches("input,textarea,[contenteditable]")) return;
  if (((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") || e.key === "/") {
    e.preventDefault();
    showFind();
  }
});
for (const dialog of $$("dialog")) {
  dialog.querySelector("[data-close]").onclick = () => dialog.close();
  dialog.onclick = (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close();
  };
}

const tabs = $$("[data-host]");
function choose(host) {
  tabs.forEach((btn) => {
    const on = btn.dataset.host === host;
    btn.setAttribute("aria-selected", on);
    btn.tabIndex = on ? 0 : -1;
  });
  $$("#addModal [data-panel]").forEach((panel) => (panel.hidden = panel.dataset.panel !== host));
  $(".first-prompt").hidden = host !== "chatgpt";
  modal.scrollTop = 0;
  history.replaceState(null, "", "#add-" + host);
}
tabs.forEach((tab, i) => {
  tab.onclick = () => choose(tab.dataset.host);
  tab.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    next.click();
    next.focus();
  };
});
modal.onclose = () => {
  if (location.hash.startsWith("#add")) history.replaceState(null, "", location.pathname + location.search);
};
$("[data-switch-chatgpt]").onclick = () => choose("chatgpt");
$("[data-all-code]").onclick = () => choose("code");
const urlText = $("[data-mcp-text]").textContent;
for (const b of $$("[data-copy],[data-copy-on-open],[data-copy-prompt],[data-snippet]")) {
  b.onclick = async () => {
    const text =
      b.dataset.snippet ||
      (b.hasAttribute("data-copy-prompt")
        ? $(".first-prompt blockquote").textContent
        : b.closest(".cli-row")?.querySelector("code").textContent || urlText);
    try {
      await navigator.clipboard.writeText(text);
      if (b.hasAttribute("data-copy-on-open")) return;
      const label = b.querySelector("[data-label]") || b;
      if (label.dataset.busy) return;
      const old = label.textContent;
      label.dataset.busy = "true";
      label.textContent = "Copied";
      setTimeout(() => {
        label.textContent = old;
        delete label.dataset.busy;
      }, 1400);
    } catch {
      window.prompt("Select and copy", text);
    }
  };
}
function navigate() {
  const hash = location.hash.slice(1);
  if (/^add(?:-(claude|agents|code|chatgpt))?$/.test(hash)) {
    if (!modal.open) modal.showModal();
    choose(hash.slice(4) || "claude");
    return;
  }
  if (modal.open) modal.close();
  if (hash.startsWith("show-")) {
    const selected = demos.findIndex((d) => hash === "show-" + d.id);
    if (selected >= 0) {
      select(selected, true);
      $("#stage").scrollIntoView({ block: "nearest" });
    }
  }
  if (["how", "explainer"].includes(hash)) $("#faq").scrollIntoView();
  if (hash === "story" || hash.startsWith("story-")) location.replace("/?tour=1#" + hash);
}
select(0, true);
navigate();
addEventListener("hashchange", navigate);
const device = $("#device");
device.addEventListener("toggle", () => {
  if (!device.matches(":popover-open")) return;
  const anchor = $("[popovertarget]").getBoundingClientRect();
  device.style.left = Math.max(12, Math.min(innerWidth - device.offsetWidth - 12, anchor.left - 16)) + "px";
  device.style.top =
    (anchor.bottom + device.offsetHeight + 16 < innerHeight
      ? anchor.bottom + 8
      : Math.max(12, anchor.top - device.offsetHeight - 8)) + "px";
});
function stash(file) {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("no idb"));
      return;
    }
    const token = crypto.randomUUID();
    let expired = false,
      tx;
    const timer = setTimeout(() => {
      expired = true;
      try {
        tx?.abort();
      } catch {}
      reject(new Error("Storage timed out"));
    }, 30000);
    const req = indexedDB.open("tooldrawer-handoff", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("files");
    req.onerror = () => {
      clearTimeout(timer);
      reject(req.error);
    };
    req.onsuccess = () => {
      const db = req.result;
      try {
        if (expired) {
          db.close();
          return;
        }
        tx = db.transaction("files", "readwrite");
        tx.objectStore("files").put(
          { token, file, name: file.name, type: file.type, savedAt: Date.now() },
          "audio",
        );
        tx.oncomplete = () => {
          clearTimeout(timer);
          db.close();
          resolve(token);
        };
        tx.onabort = () => {
          clearTimeout(timer);
          db.close();
          reject(tx.error);
        };
      } catch (err) {
        clearTimeout(timer);
        db.close();
        reject(err);
      }
    };
  });
}
const drop = $("#drop");
window.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  if (!$("dialog[open]")) drop.classList.add("show");
});
window.addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) drop.classList.remove("show");
});
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  drop.classList.remove("show");
  if ($("dialog[open]")) return;
  const file = [...e.dataTransfer.files].find(
    (f) => /^(audio|video)\//.test(f.type) || /\.(mp3|mp4|m4a|wav|aac|ogg|webm|opus|flac|mov)$/i.test(f.name),
  );
  if (!file) return notify("Drop an audio or video file to transcribe.");
  try {
    location.href = "/transcribe#handoff=" + (await stash(file));
  } catch {
    notify("Open Speech to Text and choose your file directly.");
  }
});
