// The last steps on a finished photo, as source text for the worker programs in
// inference.js. A chat panel is one HTML file with a size limit, so it downloads
// this module when it loads a model (scripts/copy-check-asset.mjs).
import { cleanEdges } from "./cutout-edges.js";
import { solidArtwork } from "./cutout-flat.js";
import { keepColor } from "./real-upscale.js";

// For a cutout of a photo with no transparency of its own. Flat artwork is decided
// by its color. A photo goes through the steps in `first`, then gets clean edges.
// Mixed colors can land outside 0 to 255, so they are clamped instead of wrapping.
export const finishScript = (...first) => `((data, width, height) => {
    const px = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
    if ((${solidArtwork.toString()})(px, width, height)) return;
    ${first.map(step => `(${step.toString()})(px, width, height);`).join("\n    ")}
    (${cleanEdges.toString()})(px, width, height);
  })`;

// For an enlargement.
export const colorScript = () => keepColor.toString();
