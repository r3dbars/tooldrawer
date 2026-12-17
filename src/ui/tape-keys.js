// A single press owns its return. Keep the minimum travel for taps, but
// never schedule a return until the finger or keyboard key actually lifts.
import { keySound } from "./sfx.js";

const selector = '[data-key], .tx-actions button, [data-panel="voice"] :is(button,summary), #voiceModes button, #sound';
const pitches = { record: 1.12, file: .85, play: .85, speed: 1.14, save: 1.05 };

export function setupTapeKeys() {
  const held = new Map();
  const pending = new Map();
  function press(key, input) {
    if (!key || key.disabled || held.has(input) || key.hasAttribute("data-down")) return;
    const pitch = pitches[key.dataset.key] ?? 1;
    const audible = key.hasAttribute("data-key") && !key.closest(".recording") && document.documentElement.dataset.sound === "on";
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
      if (audible && !cancel && !key.closest(".recording")) keySound(pitch, true, performance.now() - start < 165);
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
  window.addEventListener("pointerup", e => {
    const key = held.get(e.pointerId)?.key;
    if (key) lift(e.pointerId, !key.contains(document.elementFromPoint(e.clientX, e.clientY)));
  }, true);
  window.addEventListener("pointercancel", e => lift(e.pointerId, true), true);
  window.addEventListener("blur", () => {
    for (const input of held.keys()) lift(input, true);
  });
  document.addEventListener("keydown", e => {
    const key = e.target.closest(selector);
    if (!key || (e.key !== " " && e.key !== "Enter")) return;
    if (e.repeat) {
      if (key.hasAttribute("data-key")) e.preventDefault();
    } else begin(key, e.key);
  }, true);
  document.addEventListener("keyup", e => lift(e.key), true);
  document.addEventListener("contextmenu", e => {
    if (e.pointerType === "touch" && e.target.closest(selector)) e.preventDefault();
  });
}

// A playback preference only. The exported WAV keeps the original rate.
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
