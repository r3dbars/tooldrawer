// What the Attention, Grab and Takes panels do with a model's raw output. Pure and DOM free, so
// the panels (visual.js) and the quality benchmark share it.
const clamp = (v) => Math.max(0, Math.min(1, v));

// Attention: the strongest cell of UniSal's 256 by 256 map and the ninth of the image it falls in.
export const PLACES = ["top left", "top center", "top right", "left", "center", "right",
  "bottom left", "bottom center", "bottom right"];
export function focusPeak(values) {
  const max = values.reduce((a, b) => Math.max(a, b), -Infinity);
  const peak = values.indexOf(max);
  return { max, peak, place: PLACES[Math.floor((peak * 3) / 65536) * 3 + Math.floor(((peak % 256) * 3) / 256)] };
}

// Grab: EdgeTAM's probability becomes the saved PNG's alpha; over one half counts as selected.
export const grabAlpha = (v) => 255 * clamp((v - 0.25) * 2);
export const grabSelected = (v) => v > 0.5;

// Takes: frames every quarter second; a Thumb_Up score from 0.55 marks a frame. Marked frames
// up to 0.75 s apart are one marker, and each take runs from the end of one marker to the
// start of the next.
export const TAKE_STEP = 0.25;
export const THUMB_SCORE = 0.55;
export function addMarker(markers, t, score) {
  if (score < THUMB_SCORE) return;
  const last = markers.at(-1);
  if (last && t - last.last <= 0.75) last.last = t;
  else markers.push({ start: t, last: t });
}
export function takeRanges(markers) {
  const ranges = [];
  let from = 0;
  for (const mark of markers) {
    if (mark.start - from >= 0.25) ranges.push([from, mark.start]);
    from = mark.last + 0.25;
  }
  return ranges;
}
