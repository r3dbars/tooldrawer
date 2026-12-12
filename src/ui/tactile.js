let audio;
const sounds = {
  tick: [[0, 970, 0.045]],
  click: [[0, 510, 0.08], [0.013, 330, 0.04]],
  open: [[0, 380, 0.065], [0.043, 660, 0.055]],
  close: [[0, 540, 0.05], [0.034, 270, 0.085]],
};

// A short contact transient followed by two damped resonances.
export function cue(kind) {
  if (document.documentElement.dataset.sound !== "on" || !Object.hasOwn(sounds, kind)) return;
  try {
    if (!audio || audio.state === "closed") {
      const Context = window.AudioContext || window.webkitAudioContext;
      audio = new Context();
    }
    if (audio.state !== "running") audio.resume().catch(() => {});
    const now = audio.currentTime;
    for (const [delay, hz, level] of sounds[kind]) {
      const rate = audio.sampleRate;
      const buffer = audio.createBuffer(1, Math.ceil(rate * 0.065), rate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        const t = i / rate;
        const phase = 2 * Math.PI * hz * t;
        const attack = (Math.random() - 0.5) * Math.exp(-850 * t);
        const body = Math.sin(phase) + 0.32 * Math.sin(2.68 * phase);
        data[i] = level * (attack + body * Math.exp(-125 * t));
      }
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.connect(audio.destination);
      source.start(now + delay);
    }
  } catch {
    // Audio may be unavailable in an embedded browser.
  }
}

const dials = new WeakMap();

export function attachDial(select) {
  if (dials.has(select)) return dials.get(select);
  const dial = document.createElement("span");
  dial.className = "speed-dial";
  dial.setAttribute("role", "slider");
  const face = document.createElement("span");
  face.setAttribute("aria-hidden", "true");
  dial.append(face);

  const choices = () => Array.from(select.options).filter(o =>
    !o.disabled && !o.hidden && !o.closest("optgroup:disabled, optgroup[hidden]"));
  function sync() {
    const options = choices();
    const selected = select.selectedOptions[0];
    const disabled = select.matches(":disabled") || options.length < 2;
    const label = selected?.label || "–";
    face.textContent = label;
    face.style.fontSize = (label.length <= 2 ? 32 : label.length <= 4 ? 25 : 21) + "cqi";
    // Keep normal speed at twelve o'clock, even for unevenly spaced rates.
    const normal = options.findIndex(o => Number(o.value) === 1);
    const center = normal < 0 ? (options.length - 1) / 2 : normal;
    const offset = Math.max(0, options.indexOf(selected)) - center;
    const step = Math.min(60, 135 / Math.max(1, center, options.length - 1 - center));
    dial.style.setProperty("--dial-angle", offset * step + "deg");
    dial.tabIndex = disabled ? -1 : 0;
    dial.setAttribute("aria-disabled", String(disabled));
    dial.setAttribute("aria-label", select.getAttribute("aria-label") || select.labels?.[0]?.innerText || "Playback speed");
    dial.setAttribute("aria-valuemin", options[0]?.value || "0");
    dial.setAttribute("aria-valuemax", options.at(-1)?.value || "0");
    dial.setAttribute("aria-valuenow", selected?.value || "0");
    dial.setAttribute("aria-valuetext", label);
    const hint = "Drag up or right to increase speed, down or left to decrease. Tap to cycle.";
    dial.title = select.title ? select.title + " · " + hint : hint;
  }

  function choose(option) {
    if (!option || option.selected || select.matches(":disabled")) return;
    select.selectedIndex = option.index;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
    cue("tick");
  }

  function cycle() {
    const options = choices();
    choose(options[(options.indexOf(select.selectedOptions[0]) + 1) % options.length]);
  }

  dial.addEventListener("keydown", e => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const options = choices();
    const i = options.indexOf(select.selectedOptions[0]);
    const target = {
      ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1, ArrowUp: i + 1,
      Home: 0, End: options.length - 1, PageDown: Math.max(0, i - 2), PageUp: Math.min(options.length - 1, i + 2),
    }[e.key];
    if (target === undefined && e.key !== " " && e.key !== "Enter") return;
    e.preventDefault();
    e.stopPropagation();
    if (target !== undefined) choose(options[target]);
    else if (!e.repeat) cycle();
  });

  let drag;
  dial.addEventListener("pointerdown", e => {
    if (drag || e.button !== 0 || !e.isPrimary || select.matches(":disabled")) return;
    dial.setPointerCapture(e.pointerId);
    dial.focus({ preventScroll: true });
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, start: choices().indexOf(select.selectedOptions[0]) };
  });
  dial.addEventListener("pointermove", e => {
    if (drag?.id !== e.pointerId) return;
    const dx = e.clientX - drag.x;
    const dy = drag.y - e.clientY;
    if (!drag.axis && Math.max(Math.abs(dx), Math.abs(dy)) < 5) return;
    drag.axis ||= Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    const delta = Math.round((drag.axis === "x" ? dx : dy) / 18);
    const options = choices();
    choose(options[Math.max(0, Math.min(options.length - 1, drag.start + delta))]);
  });
  dial.addEventListener("pointerup", e => {
    if (drag?.id !== e.pointerId) return;
    if (!drag.axis) cycle();
    drag = null;
  });
  dial.addEventListener("lostpointercapture", () => { drag = null; });
  dial.addEventListener("click", e => {
    if (e.detail === 0) cycle(); // Assistive technology activation without a pointer.
  });

  select.addEventListener("input", sync);
  select.addEventListener("change", sync);
  new MutationObserver(sync).observe(select, {
    attributes: true, childList: true, subtree: true, characterData: true,
    attributeFilter: ["disabled", "hidden", "label", "selected", "value", "aria-label", "title"],
  });
  sync();
  select.after(dial);
  select.classList.add("speed-dial-source");
  dials.set(select, dial);
  return dial;
}

// Embedded chat views can deny storage. Keep the controls usable in memory.
export function setupFinish(root = document) {
  const page = document.documentElement;
  const sound = root.querySelector("#sound");
  const switches = [...root.querySelectorAll("[data-mode]")];
  function apply(feel, enabled) {
    page.dataset.feel = feel;
    page.dataset.sound = enabled ? "on" : "off";
    switches.forEach(el => el.setAttribute("aria-pressed", el.dataset.mode === feel));
    if (sound) {
      sound.setAttribute("aria-pressed", enabled);
      sound.title = enabled ? "Turn off sound effects" : "Turn on sound effects";
    }
  }
  function change(feel, enabled) {
    apply(feel, enabled);
    try { localStorage.setItem("td-finish", JSON.stringify([feel, enabled])); } catch {}
    cue("click");
  }
  apply("minimal", false);
  try {
    const [feel, enabled] = JSON.parse(localStorage.getItem("td-finish") || "[]");
    if (feel === "minimal" || feel === "tactile") apply(feel, enabled === true);
  } catch {}
  for (const el of switches) el.addEventListener("click", () => change(el.dataset.mode, page.dataset.sound === "on"));
  sound?.addEventListener("click", () => change(page.dataset.feel, page.dataset.sound !== "on"));
}
