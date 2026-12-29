// Small parts of the Find Video Moments panel that need nothing of its state:
// picture drops, icons, and the marks on its timeline.
import { el } from "../controls.js";

export function isImageFile(file) {
  return Boolean(
    file &&
      (String(file.type || "").startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(file.name || "")),
  );
}

export function hasDraggedImage(event) {
  const items = Array.from(event.dataTransfer?.items || []);
  if (items.some((item) => item.kind === "file" && String(item.type || "").startsWith("image/"))) {
    return true;
  }
  const files = Array.from(event.dataTransfer?.files || []);
  return files.some(isImageFile);
}

export const PLAY_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6.5 5.4a1.6 1.6 0 0 1 2.4-1.4l11 6.6a1.6 1.6 0 0 1 0 2.8l-11 6.6a1.6 1.6 0 0 1-2.4-1.4Z"/></svg>';
export const PAUSE_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.5" height="14" rx="1.2"/><rect x="13.5" y="5" width="4.5" height="14" rx="1.2"/></svg>';
export const PHOTO_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m21 16-5-5-6 6-3-3-4 4"/></svg>';

// Puts one moment's stretch on the track and says when it starts.
export function placeMarker(span, pin, m, duration, clipTime) {
  const startPct = Math.max(0, Math.min(100, (m.start / duration) * 100));
  const endPct = Math.max(startPct + 0.8, Math.min(100, (m.end / duration) * 100));
  span.style.left = `${startPct.toFixed(2)}%`;
  span.style.width = `${Math.max(0.8, endPct - startPct).toFixed(2)}%`;
  pin.setAttribute("aria-label", `Jump to moment ${m.rank} at ${clipTime(m.start)} (${m.reason})`);
  pin.title = `Moment ${m.rank}, ${clipTime(m.start)}`;
}

/** Draws a stretch and a pin for every moment. Returns them in the same order. `pick` gets the index of a pressed pin. */
export function drawMarkers(spansLayer, pinsLayer, moments, selectedIndex, duration, clipTime, pick) {
  spansLayer.replaceChildren();
  pinsLayer.replaceChildren();
  if (!(duration > 0)) return [];
  return moments.map((m, idx) => {
    const selected = idx === selectedIndex;
    const span = el("div", selected ? "fm-span is-active" : "fm-span");
    spansLayer.append(span);

    const pinPct = Math.max(1, Math.min(99, (m.peakSec / duration) * 100));
    const pin = el("button", selected ? "fm-pin is-active" : "fm-pin");
    pin.type = "button";
    pin.style.left = `${pinPct.toFixed(2)}%`;
    pin.setAttribute("aria-pressed", selected ? "true" : "false");
    placeMarker(span, pin, m, duration, clipTime);
    pin.onclick = (event) => {
      event.stopPropagation();
      pick(idx);
    };
    pinsLayer.append(pin);
    return { span, pin };
  });
}
