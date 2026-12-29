// The line under a video in Remove Fillers & Pauses and Add Captions. Blue is
// what has played. Browsers draw a range input differently, so editor.css draws
// this one and needs to know how far along it is.
export function videoLine(seek) {
  const fill = fraction => seek.style.setProperty("--at", Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : 0);
  seek.classList.add("video-line");
  seek.addEventListener("input", () => fill(seek.valueAsNumber / 1000));
  return fill;
}
