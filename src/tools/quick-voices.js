import { KOKORO_VOICES } from "./kokoro-voices.js";

// The small voices for phones and slow computers. The document reader and
// restricted speech frame support the original bank.
// Luna and Jasper share one Kitten TTS Nano model, Rosie and Bruno another. The
// two files each needs (pinned in kitten.js) come to 27.6 MB and 23.8 MB.
export const QUICK_DOWNLOAD_SIZE = "24–28 MB";
export const QUICK_VOICES = [
  ["Luna", "Bright", "kitten08", "3-f", 2],
  ["Jasper", "Relaxed", "kitten08", "2-m", 4],
  ["Rosie", "Warm", "kitten", "4-f", 0],
  ["Bruno", "Direct", "kitten", "3-m", 5],
].map(([name, tone, quick, speaker, shape]) => ({
  ...KOKORO_VOICES[shape], name, tone, quick, speaker, id: "quick_" + name.toLowerCase(),
  // Rosie and Bruno's first name clips lost their last word. A new file name gets past saved copies.
  ...(quick === "kitten" && { sample: name.toLowerCase() + "-2" }),
}));
