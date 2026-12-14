// A single press owns its return. Keep the minimum travel for taps, but
// never schedule a return until the finger or keyboard key actually lifts.
import { keySound } from "./sfx.js";

const selector = '[data-panel="voice"] :is(button,summary), #voiceModes button, #sound';
const pitches = { "v-playBtn": .85, "v-wavBtn": 1.05, "v-audition": .94 };

export function setupTapeKeys({ useThock = () => true } = {}) {
  const held = new Map();
  const pending = new Map();
  function press(key, input) {
    if (!key || key.disabled || held.has(input) || key.hasAttribute("data-down")) return;
    const pitch = pitches[key.id] ?? (key.matches(".skip") ? 1.14 : 1);
    const audible = useThock(key) && key.id !== "sound" && document.documentElement.dataset.sound === "on";
    const start = performance.now();
    held.set(input, { key, start, pitch, audible });
    key.setAttribute("data-down", "");
    if (audible) keySound(pitch);
  }
  function lift(input, cancel = false) {
    const stroke = held.get(input);
    if (!stroke) return;
    held.delete(input);
    const { key, start, pitch, audible } = stroke;
    function finish() {
      pending.delete(key);
      key.removeAttribute("data-down");
      if (audible && !cancel) keySound(pitch, true, performance.now() - start < 165);
    }
    const wait = 110 - (performance.now() - start);
    if (cancel || wait <= 0) finish();
    else pending.set(key, setTimeout(finish, wait));
  }
  function begin(key, input) {
    if (pending.has(key)) {
      clearTimeout(pending.get(key));
      pending.delete(key);
      key.removeAttribute("data-down");
    }
    press(key, input);
  }
  document.addEventListener("pointerdown", e => {
    if (e.button === 0) begin(e.target.closest(selector), e.pointerId);
  }, true);
  window.addEventListener("pointerup", e => lift(e.pointerId), true);
  window.addEventListener("pointercancel", e => lift(e.pointerId, true), true);
  window.addEventListener("blur", () => {
    for (const input of held.keys()) lift(input, true);
  });
  document.addEventListener("keydown", e => {
    if (!e.repeat && (e.key === " " || e.key === "Enter")) begin(e.target.closest(selector), e.key);
  }, true);
  document.addEventListener("keyup", e => lift(e.key), true);
  document.addEventListener("contextmenu", e => {
    if (e.pointerType === "touch" && e.target.closest(selector)) e.preventDefault();
  });
}
