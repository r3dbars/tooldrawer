// A single press owns its return. Keep the minimum travel for taps, but
// never schedule a return until the finger or keyboard key actually lifts.
import { keySound } from "./sfx.js";
import { closest } from "./closest.js";

const selector = '[data-key], .tx-actions button, [data-panel="voice"] :is(button,summary), #sound';
const pitches = { file: .85, play: .85, speed: 1.14, save: 1.05 };

export function setupTapeKeys() {
  const held = new Map();
  const pending = new Map();
  // A finger on a key may be the start of a scroll: its press sound waits until it lifts as a
  // tap, so a touch the browser takes for a scroll (pointercancel) makes no sound and starts no
  // audio. A mouse or a key sounds at once.
  function press(key, input, touch = false) {
    if (!key || key.disabled || held.has(input) || key.hasAttribute("data-down")) return;
    const pitch = pitches[key.dataset.key] ?? 1;
    // With permission already granted, the mic can start before a press sound ends.
    const audible = key.hasAttribute("data-key") && key.dataset.key !== "record" &&
      !key.closest(".recording") && document.documentElement.dataset.sound === "on";
    const start = performance.now();
    held.set(input, { key, start, pitch, audible, touch });
    key.setAttribute("data-down", "");
    if (audible && !touch) keySound(pitch);
  }
  function lift(input, cancel = false) {
    const stroke = held.get(input);
    if (!stroke) return;
    held.delete(input);
    const { key, start, pitch, audible, touch } = stroke;
    if (audible && touch && !cancel) keySound(pitch);
    function finish() {
      pending.delete(key);
      key.removeAttribute("data-down");
      if (audible && !cancel && !key.closest(".recording")) keySound(pitch, true, performance.now() - start < 165);
    }
    // a tap's press and release sound one after the other, a short stroke apart
    const wait = touch && audible && !cancel ? 80 : 110 - (performance.now() - start);
    if (cancel || wait <= 0) finish();
    else pending.set(key, setTimeout(finish, wait));
  }
  function begin(key, input, touch) {
    if (pending.has(key)) {
      clearTimeout(pending.get(key));
      pending.delete(key);
      key.removeAttribute("data-down");
    }
    press(key, input, touch);
  }
  document.addEventListener("pointerdown", e => {
    if (e.button === 0) begin(closest(e.target, selector), e.pointerId, e.pointerType === "touch");
  }, true);
  window.addEventListener("pointerup", e => {
    const key = held.get(e.pointerId)?.key;
    if (key) lift(e.pointerId, !key.contains(document.elementFromPoint(e.clientX, e.clientY)));
  }, true);
  window.addEventListener("pointercancel", e => lift(e.pointerId, true), true);
  window.addEventListener("blur", () => {
    for (const input of held.keys()) lift(input, true);
  });
  document.addEventListener("keydown", e => {
    const key = closest(e.target, selector);
    if (!key || (e.key !== " " && e.key !== "Enter")) return;
    if (e.repeat) {
      if (key.hasAttribute("data-key")) e.preventDefault();
    } else begin(key, e.key);
  }, true);
  document.addEventListener("keyup", e => lift(e.key), true);
  document.addEventListener("contextmenu", e => {
    if (e.pointerType === "touch" && closest(e.target, selector)) e.preventDefault();
  });
}

// The speed to play and save at. Text to Speech stretches the sound to match.
export function setupSpeedKey(button) {
  const rates = [1, 1.25, 1.5, .8];
  function setRate(rate) {
    button.value = rate;
    button.firstChild.textContent = rate + "×";
    button.setAttribute("aria-label", "Playback speed: " + rate + "×");
  }
  setRate(1);
  button.onclick = () => {
    setRate(rates[(rates.indexOf(+button.value) + 1) % rates.length]);
    button.dispatchEvent(new Event("change"));
  };
}
