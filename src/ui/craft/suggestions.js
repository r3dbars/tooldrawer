// Example searches for the home search box, one per featured card, in card order.
// Each query ranks its tool first in rank.client.js against the live catalog.
export const suggestions = [
  { id: "voice", label: "Read my text out loud", query: "Read my text out loud" },
  { id: "transcribe", label: "Turn a meeting into text", query: "Turn a meeting into text" },
  { id: "cutout", label: "Remove a photo background", query: "Remove a photo background" },
  { id: "clean-audio", label: "Clean up a noisy recording", query: "Clean up a noisy recording" },
  { id: "upscale", label: "Sharpen a small photo", query: "Sharpen a small photo" },
];
